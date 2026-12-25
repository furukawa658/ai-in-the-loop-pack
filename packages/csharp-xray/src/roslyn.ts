import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface RoslynSourcePatch {
  start: number;
  end: number;
  replacement: string;
  description: string;
}

export interface RoslynFinding {
  code: string;
  severity: "error" | "warning" | "info";
  start: number;
  end: number;
  message: string;
  remediationHint: string;
  suggestedPatch?: RoslynSourcePatch;
  evidence?: Record<string, string>;
}

export interface RoslynDiRegistration {
  serviceType: string;
  implementationType: string;
  lifetime: "Singleton" | "Scoped" | "Transient";
  line: number;
}

export interface RoslynConstructorParameter {
  type: string;
  name: string;
  line: number;
  offset: number;
}

export interface RoslynClassNode {
  name: string;
  interfaces: string[];
  constructorParameters: RoslynConstructorParameter[];
  line: number;
  offset: number;
}

export interface RoslynFileAnalysis {
  filePath: string;
  findings: RoslynFinding[];
  registrations: RoslynDiRegistration[];
  classes: RoslynClassNode[];
}

export interface RoslynCompilerDiagnostic {
  id: string;
  severity: string;
  message: string;
  filePath: string;
  line: number;
  column: number;
}

export interface RoslynAnalysisResult {
  version: string;
  files: RoslynFileAnalysis[];
  diagnostics: RoslynCompilerDiagnostic[];
}

export function resolvedPathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  const canonical = (() => {
    try {
      const fs = requireNode("node:fs");
      return fs.realpathSync.native(resolved);
    } catch {
      return resolved;
    }
  })();
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function runtimeDirectory(): string {
  if (typeof __dirname === "string") return __dirname;
  return path.resolve(process.cwd(), "packages/csharp-xray/dist-ts/src");
}

export function resolveRoslynAssembly(): string | undefined {
  const configured = process.env.CSHARP_XRAY_ROSLYN_DLL;
  if (configured) return path.resolve(configured);
  const directory = runtimeDirectory();
  return [
    path.resolve(directory, "roslyn/csharp-xray-roslyn.dll"),
    path.resolve(directory, "../dist/roslyn/csharp-xray-roslyn.dll"),
    path.resolve(directory, "../../dist/roslyn/csharp-xray-roslyn.dll"),
    path.resolve(process.cwd(), "dist/roslyn/csharp-xray-roslyn.dll")
  ].find((candidate) => {
    try {
      return Boolean(requireResolvedFile(candidate));
    } catch {
      return false;
    }
  });
}

function requireResolvedFile(filePath: string): string | undefined {
  try {
    const fs = requireNode("node:fs");
    return fs.statSync(filePath).isFile() ? filePath : undefined;
  } catch {
    return undefined;
  }
}

function requireNode(name: string): typeof import("node:fs") {
  return (globalThis as unknown as { process: NodeJS.Process }).process.getBuiltinModule(name) as typeof import("node:fs");
}

export async function analyzeWithRoslyn(mode: "analyze-file" | "analyze-project" | "compile-project", target: string, limits: { maxFiles?: number; maxBytes?: number } = {}): Promise<RoslynAnalysisResult | undefined> {
  const assembly = resolveRoslynAssembly();
  const required = process.env.CSHARP_XRAY_ROSLYN_REQUIRED === "1";
  if (!assembly) {
    if (required) throw new Error(`Roslyn assembly was not found. cwd=${process.cwd()}`);
    return undefined;
  }
  try {
    const args = [assembly, mode, path.resolve(target)];
    if (mode !== "analyze-file") args.push(String(limits.maxFiles ?? 1000), String(limits.maxBytes ?? 4 * 1024 * 1024));
    const { stdout } = await execFileAsync("dotnet", args, {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        DOTNET_CLI_TELEMETRY_OPTOUT: "1",
        DOTNET_NOLOGO: "1"
      }
    });
    return JSON.parse(stdout) as RoslynAnalysisResult;
  } catch (error: unknown) {
    if (required) {
      const failed = error as { message?: string; stderr?: string };
      throw new Error(`Roslyn analysis failed for ${assembly}: ${failed.stderr?.trim() || failed.message || String(error)}`);
    }
    return undefined;
  }
}
