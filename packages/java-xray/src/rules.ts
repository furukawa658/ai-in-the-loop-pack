import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { JavaStructureSnapshot, JavaTextEdit } from "./types.js";

export interface JavaRuleResult {
  findings: XrayAnomaly[];
  edits: JavaTextEdit[];
}

const RESOURCE_PATTERNS = [
  /\bnew\s+(FileInputStream|FileOutputStream|BufferedReader|BufferedWriter|InputStreamReader|OutputStreamWriter|Scanner|Socket|ServerSocket)\s*\(/g,
  /\bFiles\.(lines|walk|list|find)\s*\(/g
];
const SENSITIVE_FIELD_PATTERN = /(password|passwd|secret|token|apiKey|credential|privateKey)/i;
const SPRING_SINGLETON_STEREOTYPES = new Set(["Service", "Component", "Controller", "RestController", "Repository"]);

function lineAndColumn(source: string, offset: number): { line: number; column: number } {
  const before = source.slice(0, Math.max(0, offset));
  const lines = before.split("\n");
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

function addFinding(
  findings: XrayAnomaly[],
  snapshot: JavaStructureSnapshot,
  unitIndex: number,
  source: string,
  code: string,
  severity: XrayAnomaly["severity"],
  offset: number,
  message: string,
  remediationHint: string,
  evidence: XrayAnomaly["evidence"] = {}
): string {
  const location = lineAndColumn(source, offset);
  const id = `java-${code.toLowerCase()}-${location.line}-${location.column}-${findings.length + 1}`;
  findings.push({
    id,
    code,
    severity,
    unitIndex,
    targetIds: [snapshot.filePath],
    message,
    evidence: { file: snapshot.filePath, ...evidence },
    location,
    remediationHint
  });
  return id;
}

function inTryResourcesHeader(source: string, offset: number): boolean {
  const prefix = source.slice(Math.max(0, offset - 600), offset);
  const tryOffset = prefix.lastIndexOf("try");
  if (tryOffset < 0) return false;
  const afterTry = prefix.slice(tryOffset + 3).trimStart();
  if (!afterTry.startsWith("(")) return false;
  return !afterTry.includes(")");
}

function fieldAnnotationInsertion(source: string, fieldOffset: number): { offset: number; indent: string } {
  let lineStart = source.lastIndexOf("\n", fieldOffset);
  lineStart = lineStart < 0 ? 0 : lineStart + 1;
  let probe = lineStart;
  while (probe > 0) {
    const previousEnd = probe - 1;
    const previousBreak = source.lastIndexOf("\n", previousEnd - 1);
    const previousStart = previousBreak < 0 ? 0 : previousBreak + 1;
    const previousLine = source.slice(previousStart, previousEnd).trim();
    if (!previousLine.startsWith("@")) break;
    probe = previousStart;
  }
  const lineEnd = source.indexOf("\n", probe);
  const line = source.slice(probe, lineEnd < 0 ? source.length : lineEnd);
  return { offset: probe, indent: line.match(/^\s*/)?.[0] ?? "" };
}

function lombokImportEdit(source: string): JavaTextEdit | undefined {
  if (/^\s*import\s+lombok\.(?:ToString|\*)\s*;/m.test(source)) return undefined;
  const imports = [...source.matchAll(/^\s*import\s+[^;]+;\r?\n/gm)];
  const last = imports.at(-1);
  if (last) {
    const offset = (last.index ?? 0) + last[0].length;
    return {
      startOffset: offset,
      endOffset: offset,
      replacement: "import lombok.ToString;\n",
      description: "JAVA-006: Add missing lombok.ToString import",
      anomalyId: ""
    };
  }
  const packageMatch = source.match(/^\s*package\s+[^;]+;\r?\n/m);
  if (packageMatch) {
    const offset = (packageMatch.index ?? 0) + packageMatch[0].length;
    return {
      startOffset: offset,
      endOffset: offset,
      replacement: "\nimport lombok.ToString;\n",
      description: "JAVA-006: Add missing lombok.ToString import",
      anomalyId: ""
    };
  }
  return undefined;
}

function simpleAnnotation(annotation: string): string {
  return annotation.split(".").at(-1) ?? annotation;
}

function codeOnly(source: string): string {
  const output = source.split("");
  let state: "code" | "lineComment" | "blockComment" | "string" | "char" | "textBlock" = "code";
  for (let index = 0; index < source.length; index += 1) {
    const current = source[index] ?? "";
    const next = source[index + 1] ?? "";
    const third = source[index + 2] ?? "";
    if (state === "code") {
      if (current === "/" && next === "/") {
        output[index] = " ";
        output[index + 1] = " ";
        index += 1;
        state = "lineComment";
      } else if (current === "/" && next === "*") {
        output[index] = " ";
        output[index + 1] = " ";
        index += 1;
        state = "blockComment";
      } else if (current === '"' && next === '"' && third === '"') {
        output[index] = " ";
        output[index + 1] = " ";
        output[index + 2] = " ";
        index += 2;
        state = "textBlock";
      } else if (current === '"') {
        output[index] = " ";
        state = "string";
      } else if (current === "'") {
        output[index] = " ";
        state = "char";
      }
      continue;
    }
    if (state === "lineComment") {
      if (current === "\n") state = "code";
      else output[index] = " ";
      continue;
    }
    if (state === "blockComment") {
      output[index] = current === "\n" ? "\n" : " ";
      if (current === "*" && next === "/") {
        output[index + 1] = " ";
        index += 1;
        state = "code";
      }
      continue;
    }
    if (state === "textBlock") {
      output[index] = current === "\n" ? "\n" : " ";
      if (current === '"' && next === '"' && third === '"') {
        output[index + 1] = " ";
        output[index + 2] = " ";
        index += 2;
        state = "code";
      }
      continue;
    }
    if (state === "string" || state === "char") {
      const delimiter = state === "string" ? '"' : "'";
      output[index] = current === "\n" ? "\n" : " ";
      if (current === "\\") {
        if (index + 1 < output.length) {
          output[index + 1] = source[index + 1] === "\n" ? "\n" : " ";
          index += 1;
        }
      } else if (current === delimiter) {
        state = "code";
      }
    }
  }
  return output.join("");
}

export function evaluateJavaRules(
  source: string,
  snapshot: JavaStructureSnapshot,
  unitIndex = 0
): JavaRuleResult {
  const findings: XrayAnomaly[] = [];
  const edits: JavaTextEdit[] = [];
  const scannedSource = codeOnly(source);

  for (const pattern of RESOURCE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of scannedSource.matchAll(pattern)) {
      const offset = match.index ?? 0;
      const lineStart = scannedSource.lastIndexOf("\n", offset) + 1;
      const line = scannedSource.slice(lineStart, scannedSource.indexOf("\n", offset) < 0 ? scannedSource.length : scannedSource.indexOf("\n", offset));
      if (inTryResourcesHeader(scannedSource, offset) || /\breturn\s+/.test(line.slice(0, offset - lineStart))) continue;
      addFinding(
        findings,
        snapshot,
        unitIndex,
        source,
        "JAVA-001",
        "error",
        offset,
        `Resource '${match[1] ?? match[0]}' is created outside try-with-resources.`,
        "Wrap the resource declaration in try-with-resources, or transfer ownership with an explicit contract.",
        { resource: match[1] ?? match[0] }
      );
    }
  }

  const catchPattern = /catch\s*\(\s*[\w.$|<> ,?]+\s+(\w+)\s*\)\s*\{([^{}]*)\}/g;
  for (const match of scannedSource.matchAll(catchPattern)) {
    const variable = match[1] ?? "e";
    const maskedBody = match[2] ?? "";
    const offset = match.index ?? 0;
    const bodyStart = offset + match[0].indexOf("{") + 1;
    const body = source.slice(bodyStart, bodyStart + maskedBody.length);
    const strippedBody = maskedBody.trim();
    if (!strippedBody) {
      addFinding(
        findings,
        snapshot,
        unitIndex,
        source,
        "JAVA-002",
        "error",
        offset,
        `Empty catch block swallows exception '${variable}'.`,
        `Log '${variable}' with context or rethrow it with the original exception as cause.`
      );
      continue;
    }
    const printOffset = body.search(new RegExp(`\\b${variable}\\.printStackTrace\\s*\\(`));
    if (printOffset >= 0) {
      addFinding(
        findings,
        snapshot,
        unitIndex,
        source,
        "JAVA-002",
        "warning",
        offset + (match[0].indexOf(body) + printOffset),
        `Direct '${variable}.printStackTrace()' bypasses structured logging.`,
        `Send '${variable}' to the project's structured logger with operation context.`
      );
    }
    const throwPattern = /throw\s+new\s+([\w.$]+)\s*\(([^()]*)\)\s*;/g;
    for (const throwMatch of body.matchAll(throwPattern)) {
      const argumentsText = throwMatch[2]?.trim() ?? "";
      if (!argumentsText || new RegExp(`\\b${variable}\\b`).test(argumentsText)) continue;
      const throwOffset = bodyStart + (throwMatch.index ?? 0);
      const closeOffset = throwOffset + throwMatch[0].lastIndexOf(")");
      const anomalyId = addFinding(
        findings,
        snapshot,
        unitIndex,
        source,
        "JAVA-002",
        "error",
        throwOffset,
        `Exception is rethrown without preserving cause '${variable}'.`,
        `Pass '${variable}' as the cause argument to preserve the original stack trace.`,
        { catchVariable: variable, exceptionType: throwMatch[1] ?? "" }
      );
      edits.push({
        startOffset: closeOffset,
        endOffset: closeOffset,
        replacement: `, ${variable}`,
        description: `JAVA-002: Preserve '${variable}' as exception cause`,
        anomalyId
      });
    }
  }

  for (const classSummary of snapshot.classes) {
    const springSingleton = SPRING_SINGLETON_STEREOTYPES.has(classSummary.stereotype);
    const transactionalMethods = new Set(
      classSummary.methods.filter((method) => method.annotations.some((value) => simpleAnnotation(value) === "Transactional")).map((method) => method.name)
    );

    for (const field of classSummary.fields) {
      const hasSpringValue = field.annotations.some((value) => ["Value", "Autowired"].includes(simpleAnnotation(value)));
      if (springSingleton && !field.modifiers.includes("static") && !field.modifiers.includes("final") && !hasSpringValue) {
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-004",
          "error",
          field.startOffset,
          `Mutable field '${field.name}' is held by Spring singleton @${classSummary.stereotype}.`,
          "Use a constructor-injected final dependency or move request state into a method-local variable.",
          { className: classSummary.name, field: field.name }
        );
      }
      if (field.type.includes("SimpleDateFormat")) {
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-004",
          "error",
          field.startOffset,
          `Non-thread-safe SimpleDateFormat is retained as field '${field.name}'.`,
          "Replace SimpleDateFormat with immutable java.time.format.DateTimeFormatter.",
          { className: classSummary.name, field: field.name }
        );
      }
      if (/^Optional\s*</.test(field.type)) {
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-005",
          "warning",
          field.startOffset,
          `Field '${field.name}' stores Optional<T>.`,
          "Store a nullable value or use an explicit optional boundary outside the DTO/entity field.",
          { className: classSummary.name, field: field.name }
        );
      }
      if (
        (classSummary.stereotype === "RestController" || classSummary.stereotype === "Controller")
        && /Repository(?:<|$)/.test(field.type)
      ) {
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-007",
          "warning",
          field.startOffset,
          `Controller '${classSummary.name}' injects Repository '${field.type}' directly.`,
          "Route persistence access and transaction boundaries through an application service.",
          { className: classSummary.name, dependency: field.type }
        );
      }
    }

    if (classSummary.stereotype === "Entity" && classSummary.annotations.some((value) => ["Data", "ToString"].includes(simpleAnnotation(value)))) {
      let needsImport = false;
      for (const field of classSummary.fields) {
        const annotationNames = field.annotations.map(simpleAnnotation);
        const relation = annotationNames.some((value) => ["OneToMany", "ManyToOne", "ManyToMany", "OneToOne"].includes(value));
        const sensitive = SENSITIVE_FIELD_PATTERN.test(field.name);
        const excluded = field.annotations.some((value) => ["ToString.Exclude", "Exclude"].includes(value));
        if ((!relation && !sensitive) || excluded) continue;
        const reason = sensitive ? "sensitive" : "JPA relation";
        const anomalyId = addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-006",
          "error",
          field.startOffset,
          `@Entity '${classSummary.name}' exposes ${reason} field '${field.name}' through generated toString().`,
          `Add @ToString.Exclude to '${field.name}' or replace broad Lombok generation with explicit methods.`,
          { className: classSummary.name, field: field.name, reason }
        );
        const insertion = fieldAnnotationInsertion(source, field.startOffset);
        edits.push({
          startOffset: insertion.offset,
          endOffset: insertion.offset,
          replacement: `${insertion.indent}@ToString.Exclude\n`,
          description: `JAVA-006: Exclude '${field.name}' from Lombok toString`,
          anomalyId
        });
        needsImport = true;
      }
      if (needsImport) {
        const importEdit = lombokImportEdit(source);
        if (importEdit) edits.push({ ...importEdit, anomalyId: findings.find((item) => item.code === "JAVA-006")?.id ?? "" });
      }
    }

    if (snapshot.packageName.includes(".domain") || snapshot.packageName.includes(".model")) {
      for (const imported of snapshot.imports) {
        if (!/\.(controller|web|infrastructure|repository)\./.test(imported)) continue;
        const offset = source.indexOf(imported);
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-007",
          "error",
          Math.max(0, offset),
          `Domain class '${classSummary.name}' depends on outer-layer import '${imported}'.`,
          "Invert the dependency through a domain port and implement it in the outer layer.",
          { className: classSummary.name, imported }
        );
      }
    }

    for (const method of classSummary.methods) {
      const body = scannedSource.slice(method.startOffset, Math.min(scannedSource.length, method.endOffset + 1));
      const optionalVariables = new Set([
        ...classSummary.fields.filter((field) => /^Optional\s*</.test(field.type)).map((field) => field.name),
        ...method.parameters.filter((parameter) => /^Optional\s*</.test(parameter.type)).map((parameter) => parameter.name)
      ]);
      const transactional = method.annotations.some((value) => simpleAnnotation(value) === "Transactional");
      if (transactional && (method.modifiers.includes("private") || method.modifiers.includes("protected") || method.modifiers.includes("final"))) {
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-003",
          "error",
          method.startOffset,
          `@Transactional on '${classSummary.name}.${method.name}()' cannot be intercepted because the method is non-public or final.`,
          "Remove final and use a public bean method, or move the transaction boundary to another Spring bean.",
          { className: classSummary.name, method: method.name }
        );
      }
      if (!transactional) {
        for (const targetMethod of transactionalMethods) {
          if (!new RegExp(`\\b(?:this\\.)?${targetMethod}\\s*\\(`).test(body)) continue;
          addFinding(
            findings,
            snapshot,
            unitIndex,
            source,
            "JAVA-003",
            "warning",
            method.startOffset,
            `Self-invocation of @Transactional '${targetMethod}()' from '${method.name}()' bypasses the Spring proxy.`,
            `Move '${targetMethod}()' to a separate Spring bean so proxy interception applies.`,
            { className: classSummary.name, method: method.name, targetMethod }
          );
        }
      }
      if (/\b(?:for|while)\s*\([^)]*\)\s*\{[\s\S]*?\b\w+Repository\.(?:find|get|save|delete)\w*\s*\(/.test(body)) {
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-003",
          "warning",
          method.startOffset,
          `Potential N+1 repository access occurs inside a loop in '${method.name}()'.`,
          "Move repository access outside the loop and use batch methods such as findAllById or saveAll.",
          { className: classSummary.name, method: method.name }
        );
      }
      for (const parameter of method.parameters) {
        if (!/^Optional\s*</.test(parameter.type)) continue;
        addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-005",
          "warning",
          method.startOffset,
          `Parameter '${parameter.name}' in '${method.name}()' uses Optional<T>.`,
          "Use a nullable parameter, overload, or explicit request DTO; reserve Optional for return types.",
          { className: classSummary.name, method: method.name, parameter: parameter.name }
        );
      }
      for (const match of body.matchAll(/(\b\w+)\.get\s*\(\s*\)/g)) {
        const variable = match[1] ?? "optional";
        const relativeOffset = match.index ?? 0;
        if ((!optionalVariables.has(variable) && !/(?:opt|optional)/i.test(variable)) || new RegExp(`\\b${variable}\\.(?:isPresent|isEmpty)\\s*\\(`).test(body)) continue;
        const absoluteOffset = method.startOffset + relativeOffset;
        const anomalyId = addFinding(
          findings,
          snapshot,
          unitIndex,
          source,
          "JAVA-005",
          "warning",
          absoluteOffset,
          `Unchecked '${variable}.get()' can throw NoSuchElementException.`,
          `Use '${variable}.orElseThrow()' or an explicit functional mapping chain.`,
          { className: classSummary.name, method: method.name, variable }
        );
        edits.push({
          startOffset: absoluteOffset + variable.length,
          endOffset: absoluteOffset + variable.length + ".get()".length,
          replacement: ".orElseThrow()",
          description: `JAVA-005: Replace '${variable}.get()' with orElseThrow()`,
          anomalyId
        });
      }
    }
  }

  for (const match of source.matchAll(/\b(?:createQuery|createNativeQuery|queryForObject|queryForList|query|execute)\s*\(\s*"[^"]*"\s*\+/g)) {
    const offset = match.index ?? 0;
    if (!scannedSource[offset]?.trim()) continue;
    addFinding(
      findings,
      snapshot,
      unitIndex,
      source,
      "JAVA-006",
      "error",
      offset,
      "SQL or JPQL is assembled by string concatenation.",
      "Use a parameterized query and bind every variable with setParameter or the repository API.",
      { methodCall: match[0] }
    );
  }
  for (const match of source.matchAll(/@Query\s*\(\s*"[^"]*"\s*\+/g)) {
    const offset = match.index ?? 0;
    if (!scannedSource[offset]?.trim()) continue;
    addFinding(
      findings,
      snapshot,
      unitIndex,
      source,
      "JAVA-006",
      "error",
      offset,
      "An @Query value is assembled by string concatenation.",
      "Use fixed query text with named parameters and pass values separately.",
      { annotation: "Query" }
    );
  }

  return { findings, edits };
}
