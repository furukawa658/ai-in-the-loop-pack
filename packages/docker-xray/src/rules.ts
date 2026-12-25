import type { XrayAnomaly, XrayReview, XraySeverity } from "@ai-in-the-loop/xray-core";
import type { BuildContext } from "./context.js";
import { expandVariables, splitLeadingFlags, splitOperands, splitWords, type DockerInstruction, type ParsedDockerfile } from "./parser.js";

export interface RuleExplanation {
  ruleId: string;
  title: string;
  rationale: string;
  remediation: string;
  repair: string;
}

const REPORT_ONLY = "Report only. DOCKER-X-RAY never rewrites a Dockerfile.";

export const RULES: Record<string, RuleExplanation> = {
  "DOCKERX-000": { ruleId: "DOCKERX-000", title: "Unreadable Dockerfile structure", rationale: "A missing FROM, an instruction before the first FROM, an unterminated heredoc, or a COPY/ADD without a destination stops the build before any layer is produced.", remediation: "Restore a valid instruction order and operands, then rescan.", repair: REPORT_ONLY },
  "DOCKERX-PIN-001": { ruleId: "DOCKERX-PIN-001", title: "Unpinned image", rationale: "An image without a tag, or with the latest tag, resolves to a different image over time, so the same Dockerfile stops being reproducible.", remediation: "Pin the image to an explicit version tag, preferably with a digest taken from the registry.", repair: REPORT_ONLY },
  "DOCKERX-PIN-002": { ruleId: "DOCKERX-PIN-002", title: "Tag without digest", rationale: "A version tag can be republished with different content. Only a digest identifies one immutable image.", remediation: "Append the digest that the registry reports for the reviewed tag when byte-level reproducibility is required.", repair: REPORT_ONLY },
  "DOCKERX-PIN-003": { ruleId: "DOCKERX-PIN-003", title: "Image chosen by a build argument without default", rationale: "The image reference depends on an ARG that has no default, so the Dockerfile alone cannot show which image is built and a build without that argument fails.", remediation: "Give the ARG a pinned default, or document the required build argument where the build is invoked.", repair: REPORT_ONLY },
  "DOCKERX-PIN-004": { ruleId: "DOCKERX-PIN-004", title: "Unpinned package install", rationale: "apt-get, apk, pip, and global npm installs without a version take whatever the repository serves on the build day.", remediation: "Pin each package to a version, or install from a lock or requirements file that pins versions.", repair: REPORT_ONLY },
  "DOCKERX-COPY-001": { ruleId: "DOCKERX-COPY-001", title: "COPY/ADD source missing from the build context", rationale: "The builder fails when a source path, including its letter case, matches nothing in the build context.", remediation: "Correct the path relative to the build context, create the file, or scan with the build context that the real build uses.", repair: REPORT_ONLY },
  "DOCKERX-COPY-002": { ruleId: "DOCKERX-COPY-002", title: "COPY/ADD source outside the build context", rationale: "A source that climbs above the build context cannot be sent to the builder.", remediation: "Move the file into the build context or build from a parent directory.", repair: REPORT_ONLY },
  "DOCKERX-COPY-003": { ruleId: "DOCKERX-COPY-003", title: "COPY/ADD source excluded by .dockerignore", rationale: "The file exists on disk, but the ignore file removes it from the build context, so the builder reports it as not found.", remediation: "Add an exception to the ignore file or copy a path that is part of the context.", repair: REPORT_ONLY },
  "DOCKERX-STAGE-001": { ruleId: "DOCKERX-STAGE-001", title: "Unresolved stage reference", rationale: "COPY --from and RUN --mount from= must name an earlier stage, an earlier stage index, or an external image. A misspelled stage name is silently treated as an image to pull.", remediation: "Reference a stage that is defined earlier in the same Dockerfile, or use a fully qualified, pinned image reference.", repair: REPORT_ONLY },
  "DOCKERX-STAGE-002": { ruleId: "DOCKERX-STAGE-002", title: "FROM uses a stage defined later", rationale: "A stage can only build on stages declared above it. A later alias is resolved as an external image name instead.", remediation: "Move the referenced stage above its first use.", repair: REPORT_ONLY },
  "DOCKERX-STAGE-003": { ruleId: "DOCKERX-STAGE-003", title: "Duplicate stage name", rationale: "Two stages with the same alias make later references ambiguous and are rejected by the builder.", remediation: "Give each stage a unique alias.", repair: REPORT_ONLY }
};

export interface StageSummary {
  index: number;
  alias?: string;
  line: number;
  base: string;
  resolvedBase: string;
  baseKind: "scratch" | "stage" | "image" | "dynamic";
  pin: "digest" | "tag" | "latest" | "none" | "n/a";
  instructionCount: number;
}

export interface RuleEvaluation {
  anomalies: XrayAnomaly[];
  stages: StageSummary[];
}

const PIN_REVIEW: XrayReview = { disposition: "ai_review", reason: "Take the version or digest from the registry, a lock file, or repository policy. Never invent one." };
const REFERENCE_REVIEW: XrayReview = { disposition: "ai_review", reason: "Confirm the intended path or stage against the repository before editing." };
const HUMAN_REVIEW: XrayReview = { disposition: "human_review", reason: "The effective value is decided where the build is invoked." };

function imagePin(reference: string): { pin: "digest" | "tag" | "latest" | "none"; tag?: string } {
  if (reference.includes("@")) return { pin: "digest" };
  const name = reference.slice(reference.lastIndexOf("/") + 1);
  const colon = name.indexOf(":");
  if (colon < 0) return { pin: "none" };
  const tag = name.slice(colon + 1);
  return tag.toLowerCase() === "latest" ? { pin: "latest", tag } : { pin: "tag", tag };
}

function distance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_value, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(
        (previous[column] ?? 0) + 1,
        (current[column - 1] ?? 0) + 1,
        (previous[column - 1] ?? 0) + (left[row - 1] === right[column - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

function parseFrom(args: string): { image: string; alias?: string } {
  const words = splitWords(splitLeadingFlags(args).rest);
  return { image: words[0] ?? "", alias: words[1]?.toUpperCase() === "AS" && words[2] ? words[2].toLowerCase() : undefined };
}

interface UnpinnedInstall {
  manager: string;
  packages: string[];
}

const PIP_VALUE_FLAGS = new Set(["-r", "--requirement", "-c", "--constraint", "-e", "--editable", "-i", "--index-url", "--extra-index-url", "-f", "--find-links", "-t", "--target", "--prefix", "--root", "--python-version", "--platform", "--trusted-host", "--cache-dir"]);
const APK_VALUE_FLAGS = new Set(["-t", "--virtual", "-X", "--repository", "--repositories-file", "-p", "--root", "--arch", "--cache-dir"]);
const APT_VALUE_FLAGS = new Set(["-o", "--option", "-t", "--target-release", "-c", "--config-file"]);

function operands(tokens: string[], valueFlags: Set<string>): string[] {
  const output: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (valueFlags.has(token)) {
      index += 1;
      continue;
    }
    if (token.startsWith("-") || token.includes("$") || /[<>(){}]/.test(token)) continue;
    output.push(token);
  }
  return output;
}

function isLocalArtifact(token: string): boolean {
  return token === "." || token.startsWith(".") || token.startsWith("/") || token.includes("://") || /\.(?:deb|apk|whl|tgz|zip|tar(?:\.\w+)?)$/i.test(token);
}

export function unpinnedInstalls(command: string): UnpinnedInstall[] {
  const output: UnpinnedInstall[] = [];
  for (const segment of command.split(/&&|\|\||;|\|/)) {
    const tokens = splitWords(segment.trim());
    while (tokens.length > 0 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? "") || tokens[0] === "sudo")) tokens.shift();
    const program = (tokens[0] ?? "").split("/").at(-1) ?? "";
    let manager = "";
    let packages: string[] = [];
    if (program === "apt-get" || program === "apt") {
      const install = tokens.indexOf("install");
      if (install < 0) continue;
      manager = "apt";
      packages = operands(tokens.slice(install + 1), APT_VALUE_FLAGS).filter((token) => !isLocalArtifact(token) && !token.includes("="));
    } else if (program === "apk") {
      const add = tokens.indexOf("add");
      if (add < 0) continue;
      manager = "apk";
      packages = operands(tokens.slice(add + 1), APK_VALUE_FLAGS).filter((token) => !isLocalArtifact(token) && !/[=~]/.test(token));
    } else if (/^pip[\d.]*$/.test(program) || (/^python[\d.]*$/.test(program) && tokens[1] === "-m" && tokens[2] === "pip")) {
      const install = tokens.indexOf("install");
      if (install < 0) continue;
      manager = "pip";
      packages = operands(tokens.slice(install + 1), PIP_VALUE_FLAGS).filter((token) => !isLocalArtifact(token) && !token.includes("/") && !/==|@/.test(token));
    } else if (program === "npm") {
      if (!["install", "i", "add"].includes(tokens[1] ?? "") || !tokens.some((token) => token === "-g" || token === "--global")) continue;
      manager = "npm";
      packages = operands(tokens.slice(2), new Set<string>()).filter((token) => !isLocalArtifact(token) && (token.lastIndexOf("@") <= 0 || /@(?:latest|next)$/.test(token)));
    } else {
      continue;
    }
    if (packages.length > 0) output.push({ manager, packages });
  }
  return output;
}

export async function evaluateDockerfile(filePath: string, parsed: ParsedDockerfile, context: BuildContext): Promise<RuleEvaluation> {
  const anomalies: XrayAnomaly[] = [];
  const stages: StageSummary[] = [];

  function locate(instruction: DockerInstruction | undefined, token: string): XrayAnomaly["location"] {
    if (!instruction) return { line: 1, column: 1 };
    for (let line = instruction.startLine; line <= instruction.endLine; line += 1) {
      const column = token ? (parsed.lines[line - 1] ?? "").indexOf(token) : -1;
      if (column >= 0) return { line, column: column + 1, endLine: line, endColumn: column + 1 + token.length };
    }
    const first = parsed.lines[instruction.startLine - 1] ?? "";
    const column = first.length - first.trimStart().length;
    return { line: instruction.startLine, column: column + 1, endLine: instruction.startLine, endColumn: Math.max(column + 2, first.trimEnd().length + 1) };
  }

  function add(
    code: string,
    severity: XraySeverity,
    instruction: DockerInstruction | undefined,
    token: string,
    stageIndex: number,
    target: string,
    message: string,
    review: XrayReview,
    evidence: XrayAnomaly["evidence"] = {}
  ): void {
    if (instruction?.suppressed.has(code) || instruction?.suppressed.has("ALL")) return;
    anomalies.push({
      id: `dockerx-${code.toLowerCase()}-${anomalies.length + 1}`,
      code,
      severity,
      unitIndex: 0,
      targetIds: [stageIndex >= 0 ? `stage-${stageIndex}` : "dockerfile", target],
      message,
      evidence: { file: filePath, target, instruction: instruction?.keyword ?? null, ...evidence },
      location: locate(instruction, token),
      remediationHint: RULES[code]?.remediation,
      review
    });
  }

  function reportImagePin(reference: string, instruction: DockerInstruction, token: string, stageIndex: number, role: string): StageSummary["pin"] {
    const { pin, tag } = imagePin(reference);
    if (pin === "none" || pin === "latest") {
      add("DOCKERX-PIN-001", "warning", instruction, token, stageIndex, `image:${reference}`, `${role} '${reference}' ${pin === "none" ? "has no tag and resolves to latest" : "uses the latest tag"}.`, PIN_REVIEW, { image: reference, pin });
    } else if (pin === "tag") {
      add("DOCKERX-PIN-002", "info", instruction, token, stageIndex, `image:${reference}`, `${role} '${reference}' is pinned by tag only; the tag can be republished.`, PIN_REVIEW, { image: reference, pin, tag: tag ?? null });
    }
    return pin;
  }

  const fromInstructions = parsed.instructions.filter((instruction) => instruction.keyword === "FROM");
  const allAliases = new Map<string, { index: number; line: number }>();
  fromInstructions.forEach((instruction, index) => {
    const alias = parseFrom(instruction.args).alias;
    if (alias && !allAliases.has(alias)) allAliases.set(alias, { index, line: instruction.startLine });
  });

  for (const issue of parsed.issues) {
    const owner = parsed.instructions.find((instruction) => instruction.startLine === issue.line);
    add("DOCKERX-000", "error", owner, "", -1, `line:${issue.line}`, issue.message, REFERENCE_REVIEW);
  }
  if (fromInstructions.length === 0) {
    add("DOCKERX-000", "error", parsed.instructions[0], "", -1, "from", "The Dockerfile has no FROM instruction.", REFERENCE_REVIEW);
  }

  const globalArguments = new Map<string, string>();
  const definedAliases = new Map<string, number>();
  let current = -1;

  function checkStageReference(reference: string, instruction: DockerInstruction, token: string, origin: string): void {
    if (!reference || reference.includes("$")) return;
    const target = `ref:${reference}`;
    if (/^\d+$/.test(reference)) {
      const index = Number(reference);
      if (index >= current) {
        add("DOCKERX-STAGE-001", "error", instruction, token, current, target, `${origin} index ${index} must point to an earlier stage; the current stage index is ${current}.`, REFERENCE_REVIEW, { reference, stageCount: fromInstructions.length });
      }
      return;
    }
    const lower = reference.toLowerCase();
    const defined = definedAliases.get(lower);
    if (defined !== undefined && defined < current) return;
    if (defined === current) {
      add("DOCKERX-STAGE-001", "error", instruction, token, current, target, `${origin} '${reference}' refers to the stage that is being built.`, REFERENCE_REVIEW, { reference });
      return;
    }
    const later = allAliases.get(lower);
    if (later) {
      add("DOCKERX-STAGE-001", "error", instruction, token, current, target, `${origin} '${reference}' refers to a stage that is defined later at line ${later.line}.`, REFERENCE_REVIEW, { reference, definedAtLine: later.line });
      return;
    }
    if (/[/:@.]/.test(reference)) {
      reportImagePin(reference, instruction, token, current, "External image");
      return;
    }
    const suggestion = [...definedAliases.keys()]
      .map((alias) => ({ alias, score: distance(alias, lower) }))
      .filter((candidate) => candidate.score <= 2)
      .sort((left, right) => left.score - right.score)[0]?.alias;
    add("DOCKERX-STAGE-001", "warning", instruction, token, current, target, `${origin} '${reference}' is not a stage in this Dockerfile, so the builder pulls an image named '${reference}'.${suggestion ? ` Did you mean '${suggestion}'?` : ""}`, REFERENCE_REVIEW, { reference, suggestion: suggestion ?? null, definedStages: [...definedAliases.keys()] });
  }

  for (const instruction of parsed.instructions) {
    const { keyword } = instruction;
    if (keyword === "FROM") {
      current += 1;
      const { image, alias } = parseFrom(instruction.args);
      const expanded = expandVariables(image, globalArguments);
      const resolved = expanded.value;
      const stage: StageSummary = { index: current, alias, line: instruction.startLine, base: image, resolvedBase: resolved, baseKind: "image", pin: "n/a", instructionCount: 0 };
      stages.push(stage);
      const lower = resolved.toLowerCase();
      const later = allAliases.get(lower);
      if (!image) {
        add("DOCKERX-000", "error", instruction, "", current, "from", "FROM requires an image or stage name.", REFERENCE_REVIEW);
      } else if (expanded.unresolved.length > 0) {
        stage.baseKind = "dynamic";
        add("DOCKERX-PIN-003", "info", instruction, image, current, `image:${image}`, `Base image '${image}' depends on build argument ${expanded.unresolved.map((name) => `'${name}'`).join(", ")} without a default.`, HUMAN_REVIEW, { image, unresolved: expanded.unresolved });
      } else if (lower === "scratch") {
        stage.baseKind = "scratch";
      } else if (definedAliases.has(lower)) {
        stage.baseKind = "stage";
      } else if (later && later.index > current) {
        stage.baseKind = "stage";
        add("DOCKERX-STAGE-002", "error", instruction, image, current, `ref:${resolved}`, `FROM '${resolved}' uses a stage that is defined later at line ${later.line}.`, REFERENCE_REVIEW, { reference: resolved, definedAtLine: later.line });
      } else {
        stage.pin = reportImagePin(resolved, instruction, image, current, "Base image");
      }
      if (alias) {
        if (definedAliases.has(alias)) {
          add("DOCKERX-STAGE-003", "error", instruction, alias, current, `alias:${alias}`, `Stage name '${alias}' is already used by stage ${definedAliases.get(alias)}.`, REFERENCE_REVIEW, { alias, firstStage: definedAliases.get(alias) ?? null });
        } else {
          definedAliases.set(alias, current);
        }
      }
      continue;
    }
    if (current < 0) {
      if (keyword === "ARG") {
        for (const word of splitWords(instruction.args)) {
          const equals = word.indexOf("=");
          if (equals > 0) globalArguments.set(word.slice(0, equals), expandVariables(word.slice(equals + 1), globalArguments).value);
        }
      } else if (fromInstructions.length > 0) {
        add("DOCKERX-000", "error", instruction, "", -1, `line:${instruction.startLine}`, `${keyword} appears before the first FROM; only ARG is allowed there.`, REFERENCE_REVIEW);
      }
      continue;
    }
    const stage = stages[current];
    if (stage) stage.instructionCount += 1;

    if (keyword === "COPY" || keyword === "ADD") {
      const { flags, rest } = splitLeadingFlags(instruction.args);
      const from = keyword === "COPY" ? flags.find((flag) => flag.name === "from") : undefined;
      if (from) {
        checkStageReference(from.value, instruction, `--from=${from.value}`, "COPY --from");
        continue;
      }
      if (instruction.hasHeredoc) continue;
      const paths = splitOperands(rest);
      if (paths.length < 2) {
        add("DOCKERX-000", "error", instruction, "", current, `line:${instruction.startLine}`, `${keyword} requires at least one source and a destination.`, REFERENCE_REVIEW);
        continue;
      }
      for (const source of paths.slice(0, -1)) {
        if (source.includes("$")) continue;
        if (keyword === "ADD" && (/^[a-z][a-z0-9+.-]*:\/\//i.test(source) || source.startsWith("git@"))) continue;
        const resolution = await context.resolve(source);
        const evidence = { source, normalized: resolution.normalized, contextRoot: context.root };
        if (resolution.status === "missing") {
          add("DOCKERX-COPY-001", "error", instruction, source, current, `source:${resolution.normalized}`, `${keyword} source '${source}' matches nothing in the build context.${resolution.caseMismatch ? ` A path with different letter case exists: '${resolution.caseMismatch}'.` : ""}`, REFERENCE_REVIEW, { ...evidence, caseMismatch: resolution.caseMismatch ?? null });
        } else if (resolution.status === "outside") {
          add("DOCKERX-COPY-002", "error", instruction, source, current, `source:${resolution.normalized}`, `${keyword} source '${source}' points outside the build context.`, REFERENCE_REVIEW, evidence);
        } else if (resolution.status === "ignored") {
          add("DOCKERX-COPY-003", "error", instruction, source, current, `source:${resolution.normalized}`, `${keyword} source '${source}' exists but is excluded from the build context by the ignore pattern '${resolution.ignoredBy ?? ""}'.`, REFERENCE_REVIEW, { ...evidence, ignoredBy: resolution.ignoredBy ?? null });
        }
      }
      continue;
    }

    if (keyword === "RUN") {
      const { flags, rest } = splitLeadingFlags(instruction.args);
      for (const flag of flags) {
        if (flag.name !== "mount") continue;
        const from = flag.value.split(",").map((part) => part.trim()).find((part) => /^from=/i.test(part));
        if (from) checkStageReference(from.slice(5), instruction, from, "RUN --mount from");
      }
      // A heredoc script body is opaque to this scanner.
      if (instruction.hasHeredoc && rest.trimStart().startsWith("<<")) continue;
      const command = rest.trimStart().startsWith("[") ? splitOperands(rest).join(" ") : rest;
      for (const install of unpinnedInstalls(command)) {
        add("DOCKERX-PIN-004", "warning", instruction, install.packages[0] ?? "", current, `packages:${install.manager}:${install.packages.join(",")}`, `${install.manager} installs ${install.packages.map((name) => `'${name}'`).join(", ")} without a version.`, PIN_REVIEW, { manager: install.manager, packages: install.packages });
      }
    }
  }
  return { anomalies, stages };
}
