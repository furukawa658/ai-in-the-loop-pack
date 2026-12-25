import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { OcrXrayRunner, type RunnerOptions } from "./runner.js";

export async function saveClipboardImage(
  outputPath: string,
  workspaceRoot: string,
  options: RunnerOptions = {}
): Promise<void> {
  if (process.platform !== "win32") throw new Error("Clipboard image capture is available on Windows x64 only.");
  await mkdir(path.dirname(outputPath), { recursive: true });
  await new OcrXrayRunner(options).clipboard(outputPath, workspaceRoot);
  const output = await stat(outputPath);
  if (!output.isFile() || output.size === 0) throw new Error("Clipboard image capture produced no PNG data.");
}
