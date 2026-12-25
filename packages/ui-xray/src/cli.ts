import path from "node:path";
import { UiXrayAdapter } from "./adapter.js";
import { formatUiScan } from "./diff.js";
import type { UiAction, UiScanOptions } from "./types.js";

function value(arguments_: string[], name: string): string | undefined {
  const index = arguments_.indexOf(name);
  return index >= 0 ? arguments_[index + 1] : undefined;
}

function options(arguments_: string[]): UiScanOptions {
  const maxElements = value(arguments_, "--max-elements");
  const waitTimeoutMs = value(arguments_, "--wait-timeout-ms");
  return {
    mode: arguments_.includes("--cdp") ? "cdp" : "uia",
    windowTitle: value(arguments_, "--window"),
    processName: value(arguments_, "--process"),
    cdpEndpoint: value(arguments_, "--endpoint"),
    urlSubstr: value(arguments_, "--url"),
    withSomImage: arguments_.includes("--som"),
    roleContains: value(arguments_, "--role-contains"),
    nameContains: value(arguments_, "--name-contains"),
    maxElements: maxElements === undefined ? undefined : Number(maxElements),
    waitForRole: value(arguments_, "--wait-for-role"),
    waitForName: value(arguments_, "--wait-for-name"),
    waitTimeoutMs: waitTimeoutMs === undefined ? undefined : Number(waitTimeoutMs)
  };
}

function usage(): string {
  return [
    "Usage:",
    "  ui-xray windows [--cdp] [--endpoint URL]",
    "  ui-xray scan [--cdp] [--endpoint URL] [--url TEXT] [--window TEXT] [--process NAME] [--som] [--role-contains TEXT] [--name-contains TEXT] [--max-elements N] [--wait-for-role TEXT] [--wait-for-name TEXT] [--wait-timeout-ms N] [--json]",
    "  ui-xray act --id NUMBER --action click|double_click|type|focus|key|select|scroll [--text TEXT] [--wait-ms NUMBER] [--cdp] [--endpoint URL] [--url TEXT]"
  ].join("\n");
}

async function main(): Promise<void> {
  const [command, ...arguments_] = process.argv.slice(2);
  if (!command || command === "--help") {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const extensionRoot = path.resolve(__dirname, "..");
  const adapter = new UiXrayAdapter(extensionRoot);
  try {
    if (command === "windows") {
      process.stdout.write(`${JSON.stringify(await adapter.windows(options(arguments_)), null, 2)}\n`);
      return;
    }
    if (command === "scan") {
      const snapshot = await adapter.scan(options(arguments_).windowTitle ?? options(arguments_).urlSubstr ?? "active window", options(arguments_));
      process.stdout.write(`${arguments_.includes("--json") ? JSON.stringify(snapshot, null, 2) : [formatUiScan(snapshot.data), ...snapshot.diagnostics.map((item) => `! [${item.ruleId}/${item.severity}] ${item.message}`)].join("\n")}\n`);
      return;
    }
    if (command === "act") {
      const scanOptions = options(arguments_);
      await adapter.scan(scanOptions.windowTitle ?? scanOptions.urlSubstr ?? "active window", scanOptions);
      const id = Number(value(arguments_, "--id"));
      const action = value(arguments_, "--action") as UiAction | undefined;
      if (!Number.isInteger(id) || !action) throw new Error("act requires --id and --action");
      const waitMs = Number(value(arguments_, "--wait-ms") ?? "120");
      process.stdout.write(`${await adapter.act(id, action, value(arguments_, "--text"), waitMs)}\n`);
      return;
    }
    throw new Error(`Unknown command: ${command}\n\n${usage()}`);
  } finally {
    adapter.dispose();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`UI-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
