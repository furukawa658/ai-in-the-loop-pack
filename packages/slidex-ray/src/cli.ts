import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult, type XrayPatchSet } from "@ai-in-the-loop/xray-core";
import { runInitCommand } from "./init.js";
import {
  applySlidePatchSet,
  defaultSlideSnapshotPath,
  rollbackSlidePatch,
  type SlidePatchApplyResult
} from "./patch.js";
import { assertCompatibleScans, parseQualityProfile, scanPptx } from "./scanner.js";
import { analyzeRenderedSlides } from "./visual.js";

function flagValue(argumentsList: string[], flag: string): string | undefined {
  const index = argumentsList.indexOf(flag);
  return index >= 0 ? argumentsList[index + 1] : undefined;
}

function usage(): string {
  return [
    "Usage:",
    "  slidex-ray init [--preset default|jp-biz|minimal] [--from <deck.pptx>] [--out <slidex.config.json>] [--force]",
    "  slidex-ray scan <deck.pptx> [--profile presentation|plan|partial] [--config <slidex.config.json>] [--json <report.json>] [--fail-on-error]",
    "  slidex-ray visual <slide.png...> [--json <report.json>]",
    "  slidex-ray diff <before.json> <after.json> [--fail-on-regressed]",
    "  slidex-ray apply-patch <scan.json> <patch-set.json> [--snapshot <snapshot.pptx>]",
    "  slidex-ray rollback <apply-result.json>",
    "  slidex-ray heal <scan.json> <patch-set.json> [--max-attempts 1] [--snapshot <snapshot.pptx>]"
  ].join("\n");
}

async function readJson<T>(reportPath: string): Promise<T> {
  return JSON.parse(await readFile(path.resolve(reportPath), "utf8")) as T;
}

async function readPatchInputs(
  scanPath: string,
  patchSetPath: string,
  requestedSnapshotPath?: string
): Promise<{ baseScan: ScanResult; patchSet: XrayPatchSet; snapshotPath: string }> {
  const baseScan = await readJson<ScanResult>(scanPath);
  const patchSet = await readJson<XrayPatchSet>(patchSetPath);
  const snapshotPath = requestedSnapshotPath
    ? path.resolve(requestedSnapshotPath)
    : defaultSlideSnapshotPath(patchSet.targetPath, patchSet.targetHash);
  return { baseScan, patchSet, snapshotPath };
}

async function main(): Promise<void> {
  const [command, ...argumentsList] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  if (command === "init") {
    const presetValue = flagValue(argumentsList, "--preset");
    if (presetValue && !["default", "jp-biz", "minimal"].includes(presetValue)) {
      throw new Error("init --preset must be default, jp-biz, or minimal.");
    }
    if (presetValue && flagValue(argumentsList, "--from")) {
      throw new Error("init accepts either --preset or --from, not both.");
    }
    const result = await runInitCommand({
      ...(presetValue ? { preset: presetValue as "default" | "jp-biz" | "minimal" } : {}),
      ...(flagValue(argumentsList, "--from") ? { fromPptx: flagValue(argumentsList, "--from") } : {}),
      ...(flagValue(argumentsList, "--out") ? { outPath: flagValue(argumentsList, "--out") } : {}),
      force: argumentsList.includes("--force")
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === "scan") {
    const targetPath = argumentsList[0];
    if (!targetPath) {
      throw new Error("scan requires <deck.pptx>.");
    }
    const requestedProfile = flagValue(argumentsList, "--profile");
    const result = await scanPptx(targetPath, {
      ...(requestedProfile ? { profile: parseQualityProfile(requestedProfile) } : {}),
      ...(flagValue(argumentsList, "--config") ? { configPath: flagValue(argumentsList, "--config") } : {})
    });
    const outputPath = flagValue(argumentsList, "--json");
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    if (outputPath) {
      const resolvedOutput = path.resolve(outputPath);
      await mkdir(path.dirname(resolvedOutput), { recursive: true });
      await writeFile(resolvedOutput, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    if (argumentsList.includes("--fail-on-error") && result.summary.errorCount > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "visual") {
    const outputIndex = argumentsList.indexOf("--json");
    const imagePaths = outputIndex >= 0
      ? argumentsList.filter((_value, index) => index !== outputIndex && index !== outputIndex + 1)
      : argumentsList;
    const result = await analyzeRenderedSlides(imagePaths);
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = outputIndex >= 0 ? argumentsList[outputIndex + 1] : undefined;
    if (outputPath) {
      await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
      await writeFile(path.resolve(outputPath), payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    return;
  }

  if (command === "diff") {
    const basePath = argumentsList[0];
    const targetPath = argumentsList[1];
    if (!basePath || !targetPath) {
      throw new Error("diff requires <before.json> <after.json>.");
    }
    const baseScan = await readJson<ScanResult>(basePath);
    const targetScan = await readJson<ScanResult>(targetPath);
    assertCompatibleScans(baseScan, targetScan);
    const result = diffScanResults(baseScan, targetScan);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (argumentsList.includes("--fail-on-regressed") && result.regressed.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "apply-patch" || command === "heal") {
    const scanPath = argumentsList[0];
    const patchSetPath = argumentsList[1];
    if (!scanPath || !patchSetPath) {
      throw new Error(`${command} requires <scan.json> <patch-set.json>.`);
    }
    if (command === "heal") {
      const maxAttempts = Number(flagValue(argumentsList, "--max-attempts") ?? "1");
      if (!Number.isInteger(maxAttempts) || maxAttempts !== 1) {
        throw new Error("heal supports exactly one patch attempt in this release; use --max-attempts 1.");
      }
    }
    const { baseScan, patchSet, snapshotPath } = await readPatchInputs(
      scanPath,
      patchSetPath,
      flagValue(argumentsList, "--snapshot")
    );
    const result = await applySlidePatchSet(baseScan, patchSet, {
      includeHidden: true,
      snapshotPath
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== "applied") {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "rollback") {
    const resultPath = argumentsList[0];
    if (!resultPath) {
      throw new Error("rollback requires <apply-result.json>.");
    }
    const applied = await readJson<SlidePatchApplyResult>(resultPath);
    const result = await rollbackSlidePatch(applied, { includeHidden: true });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== "rolled_back") {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`SLIDEX-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
