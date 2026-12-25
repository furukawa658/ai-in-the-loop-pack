import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanPptx } from "../../dist-ts/src/scanner.js";
import { createBrandDeck, textShape, xfrm } from "../../dist-ts/test/brand-fixture.js";

const executable = process.env.VSCODE_EXECUTABLE;
if (!executable) {
  throw new Error("Set VSCODE_EXECUTABLE to the VS Code executable (Code.exe or code binary).");
}
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-vscode-"));
try {
  const workspace = path.join(temporary, "workspace");
  await mkdir(workspace);
  const deck = await createBrandDeck(path.join(workspace, "fixture.pptx"), {
    extraShapes: textShape(8, "Edge", xfrm(0.01, 0.8, 0.2, 0.08), `<a:rPr sz="1800"/>`, "Edge")
  });
  const scanPath = path.join(temporary, "scan.json");
  await writeFile(scanPath, JSON.stringify(await scanPptx(deck, { includeHidden: true })));
  const resultPath = path.join(temporary, "result.txt");
  const environment = { ...process.env, SLIDEX_TEST_SCAN: scanPath, SLIDEX_TEST_RESULT: resultPath };
  delete environment.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(executable, [
      workspace,
      `--extensionDevelopmentPath=${packageRoot}`,
      `--extensionTestsPath=${path.join(packageRoot, "test", "vscode", "suite.cjs")}`,
      `--user-data-dir=${path.join(temporary, "user-data")}`,
      `--extensions-dir=${path.join(temporary, "extensions")}`,
      "--disable-workspace-trust",
      "--disable-updates",
      "--skip-welcome"
    ], { env: environment, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", resolve);
  });
  const outcome = await readFile(resultPath, "utf8").catch(() => "the test suite did not run");
  if (code !== 0 || outcome !== "passed") {
    throw new Error(`VS Code integration test failed with exit code ${code}: ${outcome}`);
  }
  process.stdout.write("VS Code integration test passed.\n");
} finally {
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
