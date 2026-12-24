import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const MAX_FILES = 4000;
const MAX_BYTES = 2 * 1024 * 1024;
const BUILD_OUTPUT = new Set(["dist", "dist-ts", "build", "out", "coverage", "target", "vendor"]);
const SOURCE = /\.(?:ts|tsx|mts|cts)$/i;
const DECLARATION = /\.d(?:\.[^./]+)?\.[mc]?ts$/i;
const TEST = /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec|e2e)\.[mc]?tsx?$/i;

export interface SourceEntry {
  file: string;
  relative: string;
  text: string;
  hash: string;
  writable: boolean;
  isTest: boolean;
  packageName?: string;
  options: ts.CompilerOptions;
}

export interface PackageInfo {
  name: string;
  dir: string;
  manifest: Record<string, unknown>;
}

export interface PackageScope {
  dir: string;
  manifest: Record<string, unknown>;
}

export interface Project {
  root: string;
  files: Map<string, SourceEntry>;
  packages: PackageInfo[];
  packageScopes: PackageScope[];
  service: ts.LanguageService;
  program: ts.Program;
  checker: ts.TypeChecker;
  limitations: string[];
  hash: string;
  resolve(specifier: string, from: string): string | undefined;
  isAlias(specifier: string, from: string): boolean;
}

export const posix = (value: string): string => value.replaceAll("\\", "/");
export const sha256 = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");

export function packageFor(packages: PackageInfo[], specifier: string): { info: PackageInfo; subpath: string } | undefined {
  const info = packages
    .filter((item) => specifier === item.name || specifier.startsWith(`${item.name}/`))
    .sort((left, right) => right.name.length - left.name.length)[0];
  return info ? { info, subpath: specifier === info.name ? "." : `.${specifier.slice(info.name.length)}` } : undefined;
}

function leaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(leaves);
  return [];
}

function targetCount(value: unknown): number {
  if (typeof value !== "object" || value === null) return 1;
  return Object.values(value).reduce((total, item) => total + targetCount(item), 0);
}

function mappedTarget(map: Record<string, unknown>, specifier: string): { value: unknown; match?: string } | undefined {
  if (specifier in map) return { value: map[specifier] };
  const patterns = Object.keys(map).filter((key) => key.includes("*"))
    .sort((left, right) => right.indexOf("*") - left.indexOf("*") || right.length - left.length);
  for (const key of patterns) {
    const [prefix = "", suffix = ""] = key.split("*");
    if (specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      return { value: map[key], match: specifier.slice(prefix.length, specifier.length - suffix.length) };
    }
  }
  return undefined;
}

function mappedStrings(target: { value: unknown; match?: string } | undefined): string[] | undefined {
  if (!target || target.value === null) return undefined;
  const values = leaves(target.value);
  return target.match === undefined ? values : values.map((value) => value.replaceAll("*", target.match as string));
}

function exportMap(manifest: Record<string, unknown>): Record<string, unknown> | undefined {
  const declared = manifest.exports;
  if (declared === undefined || declared === null) return undefined;
  const conditional = typeof declared !== "object" || Array.isArray(declared) || !Object.keys(declared).some((key) => key.startsWith("."));
  return (conditional ? { ".": declared } : declared) as Record<string, unknown>;
}

/** Returns the declared targets of a subpath, or undefined when `exports` does not expose it. */
export function exportTargets(manifest: Record<string, unknown>, subpath: string): string[] | undefined {
  const map = exportMap(manifest);
  if (!map) {
    if (subpath !== ".") return [subpath];
    const entries = [manifest.types, manifest.typings, manifest.module, manifest.main].filter((item): item is string => typeof item === "string");
    return [...entries, "src/index", "index"];
  }
  return mappedStrings(mappedTarget(map, subpath));
}

export function exportTargetCount(manifest: Record<string, unknown>, subpath: string): number {
  const map = exportMap(manifest);
  if (!map) return exportTargets(manifest, subpath)?.length ?? 0;
  const target = mappedTarget(map, subpath);
  return target ? targetCount(target.value) : 0;
}

export function importTargets(manifest: Record<string, unknown>, specifier: string): string[] | undefined {
  const declared = manifest.imports;
  if (!declared || typeof declared !== "object" || Array.isArray(declared)) return undefined;
  return mappedStrings(mappedTarget(declared as Record<string, unknown>, specifier));
}

export function importTargetCount(manifest: Record<string, unknown>, specifier: string): number {
  const declared = manifest.imports;
  if (!declared || typeof declared !== "object" || Array.isArray(declared)) return 0;
  const target = mappedTarget(declared as Record<string, unknown>, specifier);
  return target ? targetCount(target.value) : 0;
}

export function sourceForTarget(files: ReadonlyMap<string, unknown>, directory: string, target: string): string | undefined {
  const clean = target.replace(/^\.\//, "");
  const built = /^(?:dist|dist-ts|build|lib|out)\//;
  const format = /^(?:dist|dist-ts|build|lib|out)\/(?:esm|cjs|es|mjs|types)\//;
  for (const base of [clean, clean.replace(built, "src/"), clean.replace(built, ""), clean.replace(format, "src/"), clean.replace(format, "")]) {
    const stem = base.replace(/(?:\.d)?\.[mc]?[jt]sx?$/i, "");
    for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`, `${stem}/index.ts`, `${stem}/index.tsx`]) {
      const file = posix(path.join(directory, candidate));
      if (files.has(file)) return file;
    }
  }
  return undefined;
}

function walk(root: string): { sources: string[]; manifests: string[]; configs: string[]; skipped: string[] } {
  const sources: string[] = [];
  const manifests: string[] = [];
  const configs: string[] = [];
  const skipped: string[] = [];
  const visit = (directory: string): void => {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name < right.name ? -1 : 1);
    // Names such as `build` are output only next to a project manifest; deeper down they are ordinary source folders.
    const projectRoot = directory === root || entries.some((entry) => entry.name === "package.json" || entry.name === "tsconfig.json");
    for (const entry of entries) {
      const full = posix(path.join(directory, entry.name));
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        if (projectRoot && BUILD_OUTPUT.has(entry.name)) skipped.push(path.posix.relative(root, full));
        else visit(full);
      } else if (entry.isFile()) {
        if (entry.name === "package.json") manifests.push(full);
        else if (/^tsconfig(?:\.[\w-]+)*\.json$/.test(entry.name)) configs.push(full);
        else if (SOURCE.test(entry.name) && !DECLARATION.test(entry.name)) {
          sources.push(full);
          if (sources.length > MAX_FILES) throw new Error(`TSX_LIMIT: more than ${MAX_FILES} TypeScript files. Point the tool at a narrower directory.`);
        }
      }
    }
  };
  visit(root);
  return { sources, manifests, configs, skipped };
}

function ancestor<T>(map: ReadonlyMap<string, T>, file: string, root: string): T | undefined {
  let directory = path.posix.dirname(file);
  while (directory.length >= root.length) {
    const found = map.get(directory);
    if (found !== undefined) return found;
    const parent = path.posix.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

export function loadProject(target: string): Project {
  const root = posix(path.resolve(target));
  if (!statSync(root).isDirectory()) throw new Error("TSX_TARGET: the target must be a project directory.");
  const found = walk(root);
  const limitations: string[] = found.skipped.map((directory) => `Skipped build output directory: ${directory}`);
  const digest: string[] = [];

  const packages: PackageInfo[] = [];
  const packageScopes: PackageScope[] = [];
  const owners = new Map<string, PackageInfo>();
  for (const file of found.manifests) {
    const text = readFileSync(file, "utf8");
    digest.push(`${path.posix.relative(root, file)}:${sha256(text)}`);
    try {
      const manifest = JSON.parse(text.replace(/^\uFEFF/, "")) as Record<string, unknown>;
      const dir = path.posix.dirname(file);
      packageScopes.push({ dir, manifest });
      if (typeof manifest.name !== "string" || !manifest.name) continue;
      const info = { name: manifest.name, dir, manifest };
      packages.push(info);
      owners.set(info.dir, info);
    } catch {
      limitations.push(`Unreadable manifest: ${path.posix.relative(root, file)}`);
    }
  }

  const configs = new Map<string, ts.CompilerOptions>();
  // tsconfig.json goes first; siblings such as tsconfig.app.json only contribute missing path aliases.
  const ordered = [...found.configs].sort((left, right) => Number(right.endsWith("/tsconfig.json")) - Number(left.endsWith("/tsconfig.json")));
  for (const file of ordered) {
    digest.push(`${path.posix.relative(root, file)}:${sha256(readFileSync(file))}`);
    const read = ts.readConfigFile(file, ts.sys.readFile);
    if (read.error) {
      limitations.push(`Unreadable tsconfig: ${path.posix.relative(root, file)}`);
      continue;
    }
    const parsed = ts.parseJsonConfigFileContent(read.config, { ...ts.sys, readDirectory: () => [] }, path.posix.dirname(file), undefined, file);
    for (const diagnostic of parsed.errors) {
      if (diagnostic.code === 18003) continue;
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").replaceAll(root, ".");
      limitations.push(`Invalid tsconfig ${path.posix.relative(root, file)}: ${message}`);
    }
    const directory = path.posix.dirname(file);
    const current = configs.get(directory);
    if (!current) configs.set(directory, parsed.options);
    else if (!current.paths && parsed.options.paths) {
      const { paths, pathsBasePath, baseUrl } = parsed.options;
      configs.set(directory, { ...current, paths, pathsBasePath, baseUrl });
    }
    // Resolved options catch changes in files reached through `extends`.
    digest.push(`${path.posix.relative(root, file)}:options:${sha256(JSON.stringify(parsed.options).replaceAll(root, "."))}`);
  }

  const files = new Map<string, SourceEntry>();
  for (const file of found.sources) {
    const relative = path.posix.relative(root, file);
    if (statSync(file).size > MAX_BYTES) {
      limitations.push(`Skipped oversized file: ${relative}`);
      continue;
    }
    const bytes = readFileSync(file);
    const text = bytes.toString("utf8");
    const writable = Buffer.from(text, "utf8").equals(bytes);
    if (!writable) limitations.push(`Not valid UTF-8, never repaired: ${relative}`);
    const hash = sha256(bytes);
    digest.push(`${relative}:${hash}`);
    files.set(file, {
      file,
      relative,
      text,
      hash,
      writable,
      isTest: TEST.test(relative),
      packageName: ancestor(owners, file, root)?.name,
      options: ancestor(configs, file, root) ?? {}
    });
  }

  const isAlias = (specifier: string, from: string): boolean =>
    Object.keys(files.get(from)?.options.paths ?? {}).some((key) => {
      if (key === "*") return false;
      const [prefix = "", suffix] = key.split("*");
      return suffix === undefined ? specifier === key : specifier.startsWith(prefix) && specifier.endsWith(suffix);
    });

  const cache = new Map<string, string | undefined>();
  const resolveUncached = (specifier: string, from: string): string | undefined => {
    if (!specifier.startsWith(".") && !isAlias(specifier, from)) {
      const match = packageFor(packages, specifier);
      if (match) {
        for (const item of exportTargets(match.info.manifest, match.subpath) ?? []) {
          const source = sourceForTarget(files, match.info.dir, item);
          if (source) return source;
        }
        if (!/\.(?!(?:[mc]?[jt]sx?)$)[a-z0-9]+$/i.test(match.subpath)) {
          const note = `Workspace import not mapped to a source file, so its references are missing: ${specifier}`;
          if (!limitations.includes(note)) limitations.push(note);
        }
        return undefined;
      }
    }
    const options = { ...files.get(from)?.options, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, allowImportingTsExtensions: true };
    const resolved = ts.resolveModuleName(specifier, from, options, ts.sys).resolvedModule?.resolvedFileName;
    return resolved && files.has(posix(resolved)) ? posix(resolved) : undefined;
  };
  const resolve = (specifier: string, from: string): string | undefined => {
    const key = `${from}\n${specifier}`;
    if (!cache.has(key)) cache.set(key, resolveUncached(specifier, from));
    return cache.get(key);
  };

  const settings: ts.CompilerOptions = {
    noLib: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    experimentalDecorators: true,
    allowImportingTsExtensions: true,
    noEmit: true
  };
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: () => "1",
    getScriptSnapshot: (file) => {
      const entry = files.get(file);
      return entry ? ts.ScriptSnapshot.fromString(entry.text) : undefined;
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => settings,
    getDefaultLibFileName: () => "lib.d.ts",
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    fileExists: (file) => files.has(file),
    readFile: (file) => files.get(file)?.text,
    resolveModuleNameLiterals: (literals, from) => literals.map((literal) => {
      const to = resolve(literal.text, from);
      return { resolvedModule: to ? { resolvedFileName: to, extension: path.posix.extname(to) as ts.Extension, isExternalLibraryImport: false } : undefined };
    })
  };
  const service = ts.createLanguageService(host);
  const program = service.getProgram();
  if (!program) throw new Error("TSX_PROGRAM: the TypeScript program could not be created.");

  return { root, files, packages, packageScopes, service, program, checker: program.getTypeChecker(), limitations, hash: sha256(digest.sort().join("\n")), resolve, isAlias };
}
