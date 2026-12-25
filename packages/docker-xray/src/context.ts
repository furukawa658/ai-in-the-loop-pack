import { readdir } from "node:fs/promises";
import path from "node:path";

export interface IgnoreRule {
  pattern: string;
  normalized: string;
  negated: boolean;
  matcher: RegExp;
}

export type SourceStatus = "found" | "missing" | "outside" | "ignored" | "skipped";

export interface SourceResolution {
  status: SourceStatus;
  normalized: string;
  matches: string[];
  caseMismatch?: string;
  ignoredBy?: string;
}

const MAX_MATCHES = 2000;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globBody(pattern: string, allowDoubleStar: boolean): string {
  let output = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index] ?? "";
    if (character === "*") {
      if (allowDoubleStar && pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          output += "(?:.*/)?";
        } else {
          output += ".*";
        }
      } else {
        output += "[^/]*";
      }
    } else if (character === "?") {
      output += "[^/]";
    } else if (character === "[") {
      const close = pattern.indexOf("]", index + 2);
      if (close < 0) {
        output += "\\[";
      } else {
        const body = pattern.slice(index + 1, close);
        const negated = body.startsWith("^") || body.startsWith("!");
        output += `[${negated ? "^" : ""}${(negated ? body.slice(1) : body).replace(/[\\\][^]/g, "\\$&")}]`;
        index = close;
      }
    } else if (character === "\\" && index + 1 < pattern.length) {
      index += 1;
      output += escapeRegExp(pattern[index] ?? "");
    } else {
      output += escapeRegExp(character);
    }
  }
  return output;
}

function compile(pattern: string, allowDoubleStar: boolean): RegExp | undefined {
  try {
    return new RegExp(`^${globBody(pattern, allowDoubleStar)}$`);
  } catch {
    // An invalid character class matches nothing in the builder either.
    return undefined;
  }
}

export function parseIgnoreFile(source: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of source.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    if (negated) line = line.slice(1).trim();
    const pattern = path.posix.normalize(line).replace(/^\/+/, "").replace(/\/+$/, "");
    if (!pattern || pattern === ".") continue;
    const matcher = compile(pattern, true);
    if (matcher) rules.push({ pattern: rawLine.trim(), normalized: pattern, negated, matcher });
  }
  return rules;
}

/** Mirrors the builder's last-match-wins evaluation, where a pattern also covers everything below a matched directory. */
export function ignoredBy(rules: IgnoreRule[], relativePath: string): string | undefined {
  const segments = relativePath.split("/").filter(Boolean);
  const candidates = segments.map((_segment, index) => segments.slice(0, index + 1).join("/"));
  let winnerIndex = -1;
  rules.forEach((rule, index) => {
    if (candidates.some((candidate) => rule.matcher.test(candidate))) winnerIndex = index;
  });
  const winner = rules[winnerIndex];
  if (!winner || winner.negated) return undefined;
  // A later exception can re-include children of an excluded directory, so the source still exists in the context.
  const reincluded = rules.slice(winnerIndex + 1).some((rule) => rule.negated
    && (rule.normalized.startsWith(`${relativePath}/`) || rule.normalized.startsWith("*") || rule.normalized.includes("**")));
  return reincluded ? undefined : winner.pattern;
}

export class BuildContext {
  private readonly listings = new Map<string, Promise<string[] | undefined>>();
  readonly root: string;
  readonly ignoreRules: IgnoreRule[];

  constructor(root: string, ignoreRules: IgnoreRule[]) {
    this.root = root;
    this.ignoreRules = ignoreRules;
  }

  private entries(relativeDirectory: string): Promise<string[] | undefined> {
    let listing = this.listings.get(relativeDirectory);
    if (!listing) {
      listing = readdir(path.join(this.root, ...relativeDirectory.split("/").filter(Boolean))).catch(() => undefined);
      this.listings.set(relativeDirectory, listing);
    }
    return listing;
  }

  /** Resolves a COPY/ADD source by exact directory listings so that case mismatches fail on every host OS. */
  async resolve(source: string): Promise<SourceResolution> {
    // Backslash paths and recursive wildcards (COPY --parents) are outside the supported matching rules.
    if (source.includes("\\") || source.includes("**")) return { status: "skipped", normalized: source, matches: [] };
    const normalized = path.posix.normalize(source.replace(/^\/+/, "") || ".").replace(/\/+$/, "") || ".";
    if (normalized === ".." || normalized.startsWith("../")) return { status: "outside", normalized, matches: [] };
    if (normalized === ".") return { status: "found", normalized, matches: ["."] };
    let candidates = [""];
    let caseMismatch: string | undefined;
    for (const segment of normalized.split("/")) {
      const matcher = /[*?[]/.test(segment) ? compile(segment, false) : undefined;
      const next: string[] = [];
      for (const candidate of candidates) {
        const names = await this.entries(candidate);
        if (!names) continue;
        const prefix = candidate ? `${candidate}/` : "";
        if (matcher) {
          for (const name of names) if (matcher.test(name) && next.length < MAX_MATCHES) next.push(`${prefix}${name}`);
        } else if (names.includes(segment)) {
          next.push(`${prefix}${segment}`);
        } else {
          const similar = names.find((name) => name.toLowerCase() === segment.toLowerCase());
          if (similar) caseMismatch ??= `${prefix}${similar}`;
        }
      }
      candidates = next;
      if (candidates.length === 0) break;
    }
    if (candidates.length === 0) return { status: "missing", normalized, matches: [], caseMismatch };
    let rule: string | undefined;
    const kept = candidates.filter((candidate) => {
      const matched = ignoredBy(this.ignoreRules, candidate);
      rule ??= matched;
      return !matched;
    });
    if (kept.length === 0) return { status: "ignored", normalized, matches: candidates, ignoredBy: rule };
    return { status: "found", normalized, matches: kept };
  }
}
