import path from "node:path";
import { healVisualTarget, readVisualMarkdown } from "./actions.js";
import { OcrXrayRunner } from "./runner.js";
import { scanVisualTarget } from "./scanner.js";

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
async function main(): Promise<void> {
  const command = process.argv[2] ?? "scan";
  const root = path.resolve(value("--root") ?? process.cwd());
  const target = process.argv[3] ? path.resolve(root, process.argv[3]) : undefined;
  const extensionRoot = path.resolve(__dirname, "..");
  if (command === "glossary") {
    console.log(JSON.stringify(await new OcrXrayRunner({ extensionRoot }).glossary(root), null, 2));
    return;
  }
  if (!target) throw new Error(`Missing target for '${command}'`);
  if (command === "read") {
    console.log(await readVisualMarkdown(target, root, { extensionRoot, pages: value("--pages") }));
    return;
  }
  if (command === "heal") {
    console.log(JSON.stringify(await healVisualTarget(target, root, {
      extensionRoot,
      sidecar: value("--sidecar") !== "false",
      redactPii: value("--redact-pii") !== "false"
    }), null, 2));
    return;
  }
  const expected = process.argv.flatMap((argument, index) => argument === "--expect" ? [process.argv[index + 1] ?? ""] : []);
  const snapshot = await scanVisualTarget(target, { extensionRoot, pages: value("--pages"), expectTexts: expected }, root);
  console.log(JSON.stringify(snapshot.scan, null, 2));
}
main().catch((error: unknown) => {
  console.error(`[ocr-xray error] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
});
