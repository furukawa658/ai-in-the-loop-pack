import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { parseJavaSource } from "./parser.js";
import { evaluateJavaRules } from "./rules.js";
import type { JavaStructureSnapshot } from "./types.js";
import { discoverJavaFiles, evaluateCrossFileRules } from "./workspace.js";

export interface JavaScanOptions {
  maxBytes?: number;
  maxFiles?: number;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILES = 200;

function createUnit(snapshot: JavaStructureSnapshot, unitIndex: number): ArtifactUnit {
  return {
    index: unitIndex,
    name: path.basename(snapshot.filePath),
    hidden: false,
    sourcePath: snapshot.filePath,
    shapes: snapshot.classes.map((classSummary, classIndex) => ({
      id: `java-class-${unitIndex}-${classIndex}`,
      name: classSummary.name,
      kind: "other" as const,
      unitIndex,
      box: { x: 0, y: classIndex, w: 1, h: 1 },
      metrics: {
        packageName: classSummary.packageName,
        stereotype: classSummary.stereotype,
        line: classSummary.line,
        fieldCount: classSummary.fields.length,
        methodCount: classSummary.methods.length
      }
    }))
  };
}

export async function scanJava(targetPath: string, options: JavaScanOptions = {}): Promise<ScanResult> {
  const absoluteTarget = path.resolve(targetPath);
  const { files, limited } = await discoverJavaFiles(absoluteTarget, options.maxFiles ?? DEFAULT_MAX_FILES);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const snapshots: JavaStructureSnapshot[] = [];
  const sources = new Map<string, string>();
  const anomalies: XrayAnomaly[] = [];
  const digest = createHash("sha256");
  for (let unitIndex = 0; unitIndex < files.length; unitIndex += 1) {
    const filePath = files[unitIndex];
    if (!filePath) continue;
    const bytes = await readFile(filePath);
    if (bytes.byteLength > maxBytes) {
      throw new Error(`Java file size ${bytes.byteLength} exceeds the ${maxBytes}-byte limit: ${filePath}`);
    }
    const source = bytes.toString("utf8");
    let snapshot: JavaStructureSnapshot;
    try {
      snapshot = parseJavaSource(filePath, source).snapshot;
      anomalies.push(...evaluateJavaRules(source, snapshot, unitIndex).findings);
    } catch (error: unknown) {
      snapshot = {
        filePath,
        packageName: "",
        imports: [],
        classes: [],
        lineCount: source.split(/\r?\n/).length
      };
      anomalies.push({
        id: `java-java-000-parse-${unitIndex}`,
        code: "JAVA-000",
        severity: "error",
        unitIndex,
        targetIds: [filePath],
        message: `Java source could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
        evidence: { file: filePath },
        location: { line: 1, column: 1 },
        remediationHint: "Correct the syntax or confirm that the Java language level is within the supported Java 17/21 scope."
      });
    }
    snapshots.push(snapshot);
    sources.set(filePath, source);
    digest.update(path.relative(absoluteTarget, filePath)).update("\0").update(bytes).update("\0");
  }
  anomalies.push(...evaluateCrossFileRules(absoluteTarget, snapshots, sources));
  if (limited) {
    anomalies.push({
      id: "java-java-000-limit",
      code: "JAVA-000",
      severity: "warning",
      unitIndex: 0,
      targetIds: [absoluteTarget],
      message: `Directory scan was truncated at ${options.maxFiles ?? DEFAULT_MAX_FILES} Java files or the traversal depth limit.`,
      evidence: { maxFiles: options.maxFiles ?? DEFAULT_MAX_FILES, scannedCount: snapshots.length },
      remediationHint: "Increase javaXray.maxFiles or narrow the scan root; JAVA-X-RAY repair refuses truncated directory scans."
    });
  }
  return {
    schemaVersion: "1.0.0",
    scanId: randomUUID(),
    domain: "java",
    provider: "JAVA-X-RAY",
    targetPath: absoluteTarget,
    targetHash: digest.digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: snapshots.length,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units: snapshots.map(createUnit),
    anomalies
  };
}

export async function scanJavaFile(filePath: string, options: JavaScanOptions = {}): Promise<ScanResult> {
  return scanJava(filePath, options);
}
