import { createHash } from "node:crypto";
import path from "node:path";
import type { ArtifactShape, EvidenceValue, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { readBoundedDocument, scanDocument } from "./scanner.js";

const REREAD_MAX_BYTES = 5 * 1024 * 1024;

interface HandoffChoice {
  id: string;
  label: string;
  agentInstruction: string;
}

const MAX_HANDOFF_ITEMS = 200;
const MAX_HANDOFF_VALUES = 100;
const MAX_HANDOFF_DEPTH = 4;

function previewResult(value: string, limit: number): { value: string; truncated: boolean } {
  const characters = Array.from(value);
  return { value: characters.slice(0, limit).join(""), truncated: characters.length > limit };
}

function boundedValue(value: EvidenceValue, depth = 0): { value: EvidenceValue; truncated: boolean } {
  if (typeof value === "string") return previewResult(value, 256);
  if (Array.isArray(value)) {
    const values = value.slice(0, MAX_HANDOFF_VALUES).map((item) => boundedValue(item, depth + 1));
    return {
      value: values.map((item) => item.value),
      truncated: value.length > MAX_HANDOFF_VALUES || values.some((item) => item.truncated)
    };
  }
  if (value !== null && typeof value === "object") {
    if (depth >= MAX_HANDOFF_DEPTH) return { value: "[truncated]", truncated: true };
    const entries = Object.entries(value).slice(0, MAX_HANDOFF_VALUES).map(([key, item]) => {
      const bounded = boundedValue(item, depth + 1);
      return { key, bounded };
    });
    return {
      value: Object.fromEntries(entries.map(({ key, bounded }) => [key, bounded.value])),
      truncated: Object.keys(value).length > MAX_HANDOFF_VALUES || entries.some(({ bounded }) => bounded.truncated)
    };
  }
  return { value, truncated: false };
}

function boundedMetrics(metrics: ArtifactShape["metrics"] | undefined): { value: ArtifactShape["metrics"] | undefined; truncated: boolean } {
  if (metrics === undefined) return { value: undefined, truncated: false };
  const bounded = boundedValue(metrics as EvidenceValue);
  return { value: bounded.value as ArtifactShape["metrics"], truncated: bounded.truncated };
}

interface HandoffItem {
  anomalyId: string;
  code: string;
  severity: XrayAnomaly["severity"];
  message: string;
  question: string;
  choices: HandoffChoice[];
  targetBlocks: Pick<ArtifactShape, "id" | "name" | "text" | "metrics">[];
  evidence: XrayAnomaly["evidence"];
}

export interface HumanHandoffPacket {
  schemaVersion: "1.0.0";
  targetPath: string;
  targetHash: string;
  provider: string;
  status: "NO_ACTION_REQUIRED" | "READY_FOR_HUMAN";
  summary: string;
  items: HandoffItem[];
  truncated: boolean;
}

function questionFor(code: string): { question: string; choices: Omit<HandoffChoice, "agentInstruction">[] } {
  switch (code) {
    case "HEADING_LEVEL_JUMP":
      return {
        question: "The heading level jumps. Which structure is intended?",
        choices: [
          { id: "continue", label: "Continue after the previous heading level" },
          { id: "preserve", label: "Preserve the current heading level" }
        ]
      };
    case "DUPLICATE_HEADING_ID":
      return {
        question: "The heading ID is duplicated. Which source should own the ID?",
        choices: [
          { id: "first", label: "Keep the first heading ID" },
          { id: "second", label: "Keep the second heading ID" },
          { id: "regenerate", label: "Regenerate one ID from its heading" }
        ]
      };
    case "BROKEN_INTERNAL_LINK":
    case "BROKEN_RELATIVE_LINK":
      return {
        question: "The link target cannot be resolved. What should be done?",
        choices: [
          { id: "restore", label: "Restore the missing target" },
          { id: "retarget", label: "Point the link to an existing target" },
          { id: "remove", label: "Remove the link without changing its label" }
        ]
      };
    case "MALFORMED_TABLE":
      return {
        question: "The table row dimensions are inconsistent. Which source semantics are intended?",
        choices: [
          { id: "columns", label: "Keep the declared column count and correct rows" },
          { id: "header", label: "Keep the row data and revise the header" },
          { id: "regenerate", label: "Regenerate the table from its source data" }
        ]
      };
    case "INVALID_NUMBERING_REFERENCE":
      return {
        question: "The paragraph refers to undefined numbering. Which outcome is intended?",
        choices: [
          { id: "restore-numbering", label: "Restore the missing numbering definition" },
          { id: "remove-numbering", label: "Remove numbering from the paragraph" }
        ]
      };
    case "BROKEN_RELATIONSHIP":
      return {
        question: "The DOCX relationship cannot be resolved. Which recovery is intended?",
        choices: [
          { id: "restore-part", label: "Restore the missing relationship target" },
          { id: "remove-reference", label: "Remove the unresolved reference" }
        ]
      };
    case "CODE_FENCE_LANGUAGE_MISSING":
      return {
        question: "The code fence has no declared type. What is its intended role?",
        choices: [
          { id: "language", label: "Add a language identifier" },
          { id: "mermaid", label: "Mark it as Mermaid" },
          { id: "plain-text", label: "Keep it as plain text" }
        ]
      };
    default:
      return {
        question: "The finding requires source intent. Which disposition should the owner record?",
        choices: [
          { id: "source-fix", label: "Fix the source and regenerate" },
          { id: "accept", label: "Accept the current structure as intentional" }
        ]
      };
  }
}

export async function createHumanHandoffPacket(targetPath: string): Promise<HumanHandoffPacket> {
  const resolvedPath = path.resolve(targetPath);
  const scan = await scanDocument(resolvedPath);
  const currentHash = createHash("sha256").update(await readBoundedDocument(resolvedPath, REREAD_MAX_BYTES)).digest("hex");
  if (currentHash !== scan.targetHash) {
    throw new Error(`CONFLICT: target changed while creating the handoff packet for ${resolvedPath}. Run docx_scan again.`);
  }
  const shapes = scan.units.flatMap((unit) => unit.shapes);
  const pending = scan.anomalies.filter((anomaly) => anomaly.review?.disposition !== "automatic");
  let truncated = pending.length > MAX_HANDOFF_ITEMS;
  const items = pending.slice(0, MAX_HANDOFF_ITEMS).map((anomaly) => {
    const prompt = questionFor(anomaly.code);
    const relationshipId = typeof anomaly.evidence.relationshipId === "string" && anomaly.evidence.relationshipId.length > 0
      ? anomaly.evidence.relationshipId
      : undefined;
    const numberingId = typeof anomaly.evidence.numberingId === "string" && anomaly.evidence.numberingId.length > 0
      ? anomaly.evidence.numberingId
      : undefined;
    const matchingBlocks = shapes.filter((shape) =>
      anomaly.targetIds.includes(shape.id)
      || (relationshipId !== undefined && shape.metrics?.relationshipId === relationshipId)
      || (numberingId !== undefined && shape.metrics?.numberingId === numberingId)
    );
    const targetBlocks = matchingBlocks.slice(0, MAX_HANDOFF_VALUES);
    const evidence = boundedValue(anomaly.evidence);
    truncated ||= matchingBlocks.length > MAX_HANDOFF_VALUES || evidence.truncated;
    return {
      anomalyId: anomaly.id,
      code: anomaly.code,
      severity: anomaly.severity,
      message: anomaly.message,
      question: prompt.question,
      choices: prompt.choices.map((choice) => ({
        ...choice,
        agentInstruction: `Resolve ${anomaly.id} in ${JSON.stringify(resolvedPath)} using decision ${choice.id}, edit the source artifact or generator, then rescan and diff the reports.`
      })),
      targetBlocks: targetBlocks.map(({ id, name, text, metrics }) => {
        const boundedName = previewResult(name, 256);
        const boundedText = text === undefined ? undefined : previewResult(text, 2_000);
        const boundedTargetMetrics = boundedMetrics(metrics);
        truncated ||= boundedName.truncated || boundedText?.truncated === true || boundedTargetMetrics.truncated;
        return {
          id,
          name: boundedName.value,
          ...(boundedText !== undefined ? { text: boundedText.value } : {}),
          ...(boundedTargetMetrics.value !== undefined ? { metrics: boundedTargetMetrics.value } : {})
        };
      }),
      evidence: evidence.value as XrayAnomaly["evidence"]
    };
  });
  return {
    schemaVersion: "1.0.0",
    targetPath: resolvedPath,
    targetHash: scan.targetHash,
    provider: scan.provider,
    status: items.length > 0 ? "READY_FOR_HUMAN" : "NO_ACTION_REQUIRED",
    summary: items.length > 0
      ? `${pending.length} finding(s) require a human decision; no source file was changed.${truncated ? " The packet was truncated to configured safety limits." : ""}`
      : "No non-automatic finding requires a human decision.",
    items,
    truncated
  };
}
