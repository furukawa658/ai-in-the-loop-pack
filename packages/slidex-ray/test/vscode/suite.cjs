"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

// VS Code does not forward extension host errors to the launcher, so record the outcome in a file.
exports.run = async () => {
  try {
    await verify();
    writeFileSync(process.env.SLIDEX_TEST_RESULT, "passed");
  } catch (error) {
    writeFileSync(process.env.SLIDEX_TEST_RESULT, String(error?.stack ?? error));
    throw error;
  }
};

async function verify() {
  const deck = vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, "fixture.pptx"));
  const hash = () => createHash("sha256").update(readFileSync(deck.fsPath)).digest("hex");
  const before = hash();

  await vscode.extensions.getExtension("ShunsukeF.slidex-ray").activate();
  await vscode.commands.executeCommand("slidexRay.scanActive", deck);
  const problems = vscode.languages.getDiagnostics(deck).filter((item) => item.source === "SLIDEX-RAY");
  assert.ok(problems.length > 0, "Problems must list SLIDEX-RAY findings");

  const scanPath = process.env.SLIDEX_TEST_SCAN;
  const scan = JSON.parse(readFileSync(scanPath, "utf8"));
  const anomaly = scan.anomalies.find((item) => item.code === "SAFE_MARGIN_VIOLATION" && item.targetIds.includes("s1-sh8"));
  assert.ok(problems.some((item) => item.message === `[${anomaly.code}] ${anomaly.message}`));
  const liveIds = await vscode.commands.executeCommand("slidexRay.previewRepair", deck, anomaly.id);
  assert.ok(liveIds, "the preview command must return a repair report");
  assert.equal(liveIds.verdict, "passed", JSON.stringify(liveIds.nearby.regressed));
  assert.deepEqual(liveIds.shapeIds, ["s1-sh8"]);
  assert.equal(hash(), before, "the original PPTX must not change");
  assert.ok(existsSync(liveIds.output.path));
  assert.ok(existsSync(liveIds.images.before) && existsSync(liveIds.images.after));
  const panelOpen = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .some((tab) => tab.label.startsWith("SLIDEX-RAY: Slide"));
  // The tab model is updated asynchronously after the panel is created.
  for (let attempt = 0; attempt < 50 && !panelOpen(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(panelOpen(), "the preview panel must open");
}
