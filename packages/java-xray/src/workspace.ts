import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { JavaStructureSnapshot } from "./types.js";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".gradle",
  ".idea",
  "bin",
  "build",
  "dist",
  "dist-ts",
  "node_modules",
  "out",
  "target"
]);

export interface JavaFileDiscovery {
  files: string[];
  isDirectory: boolean;
  limited: boolean;
}

export async function discoverJavaFiles(targetPath: string, maxFiles = 200): Promise<JavaFileDiscovery> {
  const resolved = path.resolve(targetPath);
  const target = await stat(resolved);
  if (!target.isDirectory()) {
    if (path.extname(resolved).toLowerCase() !== ".java") throw new Error("JAVA-X-RAY requires a .java file or directory.");
    return { files: [resolved], isDirectory: false, limited: false };
  }
  const files: string[] = [];
  let limited = false;
  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > 12) {
      limited = true;
      return;
    }
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue;
        if (files.length >= maxFiles) {
          limited = true;
          return;
        }
        await visit(path.join(directory, entry.name), depth + 1);
      } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".java") {
        if (files.length >= maxFiles) {
          limited = true;
          return;
        }
        files.push(path.join(directory, entry.name));
      }
    }
  }
  await visit(resolved, 0);
  return { files: files.sort(), isDirectory: true, limited };
}

export function packageCycles(graph: Map<string, Set<string>>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const components: string[][] = [];
  function connect(node: string): void {
    indices.set(node, index);
    lowLinks.set(node, index);
    index += 1;
    stack.push(node);
    active.add(node);
    for (const neighbor of [...(graph.get(node) ?? [])].sort()) {
      if (!indices.has(neighbor)) {
        connect(neighbor);
        lowLinks.set(node, Math.min(lowLinks.get(node) ?? index, lowLinks.get(neighbor) ?? index));
      } else if (active.has(neighbor)) {
        lowLinks.set(node, Math.min(lowLinks.get(node) ?? index, indices.get(neighbor) ?? index));
      }
    }
    if (lowLinks.get(node) !== indices.get(node)) return;
    const component: string[] = [];
    let current = "";
    do {
      current = stack.pop() ?? "";
      active.delete(current);
      if (current) component.push(current);
    } while (current !== node);
    if (component.length > 1) components.push(component.sort());
  }
  for (const node of [...graph.keys()].sort()) if (!indices.has(node)) connect(node);
  return components.sort((left, right) => left.join("\u0000").localeCompare(right.join("\u0000")));
}

interface ClassIndexEntry {
  className: string;
  packageName: string;
  stereotype: string;
}

function packageOfImport(imported: string): string {
  const normalized = imported.endsWith(".*") ? imported.slice(0, -2) : imported;
  const lastDot = normalized.lastIndexOf(".");
  return lastDot >= 0 ? normalized.slice(0, lastDot) : "";
}

function location(source: string, token: string): { line: number; column: number } {
  const offset = Math.max(0, source.indexOf(token));
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

export function evaluateCrossFileRules(
  rootPath: string,
  snapshots: JavaStructureSnapshot[],
  sources: Map<string, string>
): XrayAnomaly[] {
  const findings: XrayAnomaly[] = [];
  const knownPackages = new Set(snapshots.map((snapshot) => snapshot.packageName).filter(Boolean));
  const entities = new Set<string>();
  const classIndex = new Map<string, ClassIndexEntry>();
  const graph = new Map<string, Set<string>>();
  for (const packageName of knownPackages) graph.set(packageName, new Set());
  for (const snapshot of snapshots) {
    for (const classSummary of snapshot.classes) {
      if (classSummary.stereotype === "Entity") entities.add(classSummary.name);
      if (snapshot.packageName) {
        classIndex.set(`${snapshot.packageName}.${classSummary.name}`, {
          className: classSummary.name,
          packageName: snapshot.packageName,
          stereotype: classSummary.stereotype
        });
      }
    }
  }
  let sequence = 0;
  function add(
    snapshot: JavaStructureSnapshot,
    unitIndex: number,
    message: string,
    severity: XrayAnomaly["severity"],
    token: string,
    remediationHint: string,
    evidence: XrayAnomaly["evidence"]
  ): void {
    const id = `java-java-007-${++sequence}`;
    findings.push({
      id,
      code: "JAVA-007",
      severity,
      unitIndex,
      targetIds: [snapshot.filePath],
      message,
      evidence: { file: snapshot.filePath, ...evidence },
      location: location(sources.get(snapshot.filePath) ?? "", token),
      remediationHint
    });
  }

  for (let unitIndex = 0; unitIndex < snapshots.length; unitIndex += 1) {
    const snapshot = snapshots[unitIndex];
    if (!snapshot) continue;
    for (const imported of snapshot.imports) {
      const targetPackage = packageOfImport(imported);
      if (snapshot.packageName && targetPackage && targetPackage !== snapshot.packageName && knownPackages.has(targetPackage)) {
        graph.get(snapshot.packageName)?.add(targetPackage);
      }
      const target = classIndex.get(imported);
      if (!target) continue;
      for (const classSummary of snapshot.classes) {
        if (classSummary.stereotype === "Repository" && ["Service", "Controller", "RestController"].includes(target.stereotype)) {
          add(
            snapshot,
            unitIndex,
            `Repository '${classSummary.name}' depends on upper-layer @${target.stereotype} '${target.className}'.`,
            "error",
            imported,
            "Remove the upper-layer dependency and pass plain domain values or a domain port.",
            { sourceStereotype: classSummary.stereotype, targetStereotype: target.stereotype, imported }
          );
        }
        if (classSummary.stereotype === "Service" && ["Controller", "RestController"].includes(target.stereotype)) {
          add(
            snapshot,
            unitIndex,
            `Service '${classSummary.name}' depends on presentation-layer @${target.stereotype} '${target.className}'.`,
            "error",
            imported,
            "Extract shared values into an application DTO or domain type below the presentation layer.",
            { sourceStereotype: classSummary.stereotype, targetStereotype: target.stereotype, imported }
          );
        }
      }
    }
    for (const classSummary of snapshot.classes) {
      if (!["Controller", "RestController"].includes(classSummary.stereotype)) continue;
      for (const method of classSummary.methods) {
        if (!method.modifiers.includes("public")) continue;
        for (const entity of entities) {
          const reference = new RegExp(`\\b${entity}\\b`).test(method.returnType);
          if (reference) {
            add(
              snapshot,
              unitIndex,
              `Controller '${classSummary.name}.${method.name}()' exposes @Entity '${entity}' directly.`,
              "warning",
              method.name,
              `Map '${entity}' to a dedicated response DTO or record.`,
              { className: classSummary.name, method: method.name, entity, direction: "return" }
            );
          }
          for (const parameter of method.parameters) {
            if (!new RegExp(`\\b${entity}\\b`).test(parameter.type)) continue;
            add(
              snapshot,
              unitIndex,
              `Controller '${classSummary.name}.${method.name}()' accepts @Entity '${entity}' directly as '${parameter.name}'.`,
              "warning",
              parameter.name,
              `Bind the request to a dedicated DTO or record instead of the JPA entity '${entity}'.`,
              { className: classSummary.name, method: method.name, entity, parameter: parameter.name, direction: "parameter" }
            );
          }
        }
      }
    }
  }

  for (const cycle of packageCycles(graph)) {
    const cyclePath = [...cycle, cycle[0]].join(" -> ");
    const sourceSnapshot = snapshots.find((snapshot) => cycle.includes(snapshot.packageName));
    if (!sourceSnapshot) continue;
    const source = sources.get(sourceSnapshot.filePath) ?? "";
    findings.push({
      id: `java-java-007-${++sequence}`,
      code: "JAVA-007",
      severity: "error",
      unitIndex: Math.max(0, snapshots.indexOf(sourceSnapshot)),
      targetIds: cycle,
      message: `Cyclic package dependency detected: ${cyclePath}`,
      evidence: { rootPath, cycle },
      location: location(source, "import"),
      remediationHint: "Break the cycle by moving shared contracts or events to a lower-level package."
    });
  }
  return findings;
}
