export interface DockerInstruction {
  keyword: string;
  args: string;
  startLine: number;
  endLine: number;
  hasHeredoc: boolean;
  suppressed: Set<string>;
}

export interface DockerParseIssue {
  line: number;
  message: string;
}

export interface ParsedDockerfile {
  lines: string[];
  instructions: DockerInstruction[];
  issues: DockerParseIssue[];
}

export interface InstructionFlag {
  name: string;
  value: string;
}

const HEREDOC_KEYWORDS = new Set(["RUN", "COPY", "ADD"]);

export function parseDockerfile(source: string): ParsedDockerfile {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const instructions: DockerInstruction[] = [];
  const issues: DockerParseIssue[] = [];
  let escape = "\\";
  let directivesOpen = true;
  let suppressed = new Set<string>();
  let index = 0;
  while (index < lines.length) {
    const trimmed = (lines[index] ?? "").trim();
    if (!trimmed) {
      index += 1;
      continue;
    }
    if (trimmed.startsWith("#")) {
      const directive = /^#\s*([A-Za-z]+)\s*=\s*(\S+)\s*$/.exec(trimmed);
      if (directivesOpen && directive) {
        if (directive[1]?.toLowerCase() === "escape" && (directive[2] === "`" || directive[2] === "\\")) escape = directive[2];
      } else {
        directivesOpen = false;
        const ignore = /^#\s*dockerx-ignore\b[:\s]*(.*)$/i.exec(trimmed);
        if (ignore) {
          for (const code of (ignore[1] ?? "").split(/[\s,]+/)) if (code) suppressed.add(code.toUpperCase());
        }
      }
      index += 1;
      continue;
    }
    directivesOpen = false;
    const startLine = index + 1;
    const parts: string[] = [];
    let continued = true;
    while (continued && index < lines.length) {
      const current = (lines[index] ?? "").trimEnd();
      index += 1;
      // Comment and blank lines inside a continued instruction are dropped by the builder.
      if (parts.length > 0 && (current.trim() === "" || current.trimStart().startsWith("#"))) continue;
      // A doubled escape character is a literal, not a continuation.
      if (current.endsWith(escape) && !current.endsWith(escape + escape)) {
        parts.push(current.slice(0, -1));
      } else {
        parts.push(current);
        continued = false;
      }
    }
    const text = parts.map((part) => part.trim()).join(" ").trim();
    const match = /^(\S+)\s*([\s\S]*)$/.exec(text);
    const keyword = (match?.[1] ?? "").toUpperCase();
    const args = match?.[2] ?? "";
    let hasHeredoc = false;
    if (HEREDOC_KEYWORDS.has(keyword)) {
      // Quoted text is not a redirection, except for a quoted delimiter directly after the operator.
      const unquoted = args.replace(/(?<!<<-?\s*)("(?:[^"\\]|\\.)*"|'[^']*')/g, (quoted) => " ".repeat(quoted.length));
      for (const heredoc of unquoted.matchAll(/(?<!<)<<(?!<)(-?)\s*(["']?)([A-Za-z_][A-Za-z0-9_]*)\2/g)) {
        hasHeredoc = true;
        const delimiter = heredoc[3] ?? "";
        let closed = false;
        while (index < lines.length) {
          const body = lines[index] ?? "";
          index += 1;
          if ((heredoc[1] ? body.replace(/^\t+/, "") : body).trimEnd() === delimiter) {
            closed = true;
            break;
          }
        }
        if (!closed) issues.push({ line: startLine, message: `Heredoc '${delimiter}' is not terminated.` });
      }
    }
    instructions.push({ keyword, args, startLine, endLine: index, hasHeredoc, suppressed });
    suppressed = new Set<string>();
  }
  return { lines, instructions, issues };
}

export function splitWords(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote = "";
  let active = false;
  for (const character of text) {
    if (quote) {
      if (character === quote) quote = "";
      else current += character;
      continue;
    }
    if (character === "\"" || character === "'") {
      quote = character;
      active = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (active) {
        words.push(current);
        current = "";
        active = false;
      }
      continue;
    }
    current += character;
    active = true;
  }
  if (active) words.push(current);
  return words;
}

export function splitLeadingFlags(args: string): { flags: InstructionFlag[]; rest: string } {
  const flags: InstructionFlag[] = [];
  let rest = args.trimStart();
  for (;;) {
    const match = /^--([A-Za-z][\w-]*)(?:=(\S*))?(?:\s+|$)/.exec(rest);
    if (!match) break;
    flags.push({ name: match[1]?.toLowerCase() ?? "", value: (match[2] ?? "").replace(/^(["'])(.*)\1$/, "$2") });
    rest = rest.slice(match[0].length);
  }
  return { flags, rest };
}

/** Splits exec-form (JSON array) or shell-form operands. */
export function splitOperands(rest: string): string[] {
  const trimmed = rest.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) return parsed as string[];
    } catch {
      // Not valid JSON: the builder falls back to shell form.
    }
  }
  return splitWords(trimmed);
}

export function expandVariables(text: string, variables: Map<string, string>): { value: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const value = text.replace(
    /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)(?::?([-+])([^}]*))?\}|([A-Za-z_][A-Za-z0-9_]*))/g,
    (_match, braced: string | undefined, operator: string | undefined, operand: string | undefined, bare: string | undefined) => {
      const name = braced ?? bare ?? "";
      const current = variables.get(name);
      if (operator === "-") return current || (operand ?? "");
      if (operator === "+") return current ? (operand ?? "") : "";
      if (current === undefined) {
        unresolved.push(name);
        return "";
      }
      return current;
    }
  );
  return { value, unresolved };
}
