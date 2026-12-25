import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compareUiSnapshots, formatUiSnapshotMarkdown } from "./artifacts.js";
import { formatUiDiff, formatUiScan } from "./diff.js";
import { actViaCdp, listCdpTargets, reconcileCdpIds, scanViaCdp, type CdpIdentityState } from "./cdp.js";
import { validateUiScan } from "./rules.js";
import { RustUiaBridge } from "./rust-bridge.js";
import { filterUiScan, scanMatches } from "./scan-options.js";
import type { UiAction, UiDiagnostic, UiScanDto, UiScanOptions, UiWindowDto } from "./types.js";

interface CdpSession {
  endpoint: string;
  wsUrl: string;
  targetKey: string;
  backendNodeMap: Map<number, number>;
  scan: UiScanDto;
  identities: CdpIdentityState;
  urlSubstr?: string;
  titleSubstr?: string;
}

export interface UiActionRecord {
  timestamp: string;
  id: number;
  action: UiAction;
  text?: string;
  result: string;
}

export interface UiScanSnapshot {
  schemaVersion: "ui-xray/1";
  target: string;
  timestamp: string;
  mode: "uia" | "cdp";
  data: UiScanDto;
  diagnostics: UiDiagnostic[];
  summary: string;
  somPath?: string;
}

export class UiXrayAdapter {
  private readonly binPath: string;
  private readonly uiaBridge: RustUiaBridge;
  private cdpSession: CdpSession | undefined;
  private activeMode: "uia" | "cdp" = "uia";
  private latest: UiScanSnapshot | undefined;
  private readonly actionHistory: UiActionRecord[] = [];

  constructor(extensionRoot: string) {
    this.binPath = path.join(extensionRoot, "bin", "win32-x64", "ui-xray.exe");
    this.uiaBridge = new RustUiaBridge(this.binPath);
  }

  async scan(target: string, options: UiScanOptions = {}): Promise<UiScanSnapshot> {
    if (options.maxElements !== undefined && (!Number.isInteger(options.maxElements) || options.maxElements <= 0)) {
      throw new Error("maxElements must be a positive integer");
    }
    if (options.waitTimeoutMs !== undefined && (!Number.isFinite(options.waitTimeoutMs) || options.waitTimeoutMs < 0)) {
      throw new Error("waitTimeoutMs must be a non-negative number");
    }
    const deadline = Date.now() + (options.waitTimeoutMs ?? 5_000);
    let snapshot = await this.scanOnce(target, options);
    while (!scanMatches(snapshot.data, options) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 120));
      snapshot = await this.scanOnce(target, options);
    }
    if (!scanMatches(snapshot.data, options)) {
      throw new Error(`Timed out waiting for UI element role="${options.waitForRole ?? "*"}" name="${options.waitForName ?? "*"}"`);
    }
    const data = filterUiScan(snapshot.data, options);
    this.latest = {
      ...snapshot,
      data,
      diagnostics: validateUiScan(data),
      summary: `${data.window_title} (${data.elements.length} elements, ${data.elapsed_ms}ms)`
    };
    return this.latest;
  }

  private async scanOnce(target: string, options: UiScanOptions): Promise<UiScanSnapshot> {
    const useCdp = options.mode === "cdp" || Boolean(options.cdpEndpoint || options.urlSubstr);
    const somPath = options.withSomImage
      ? path.join(process.env.TEMP ?? process.cwd(), `ui-xray-${Date.now()}.png`)
      : undefined;
    if (useCdp) {
      const output = await scanViaCdp({
        endpoint: options.cdpEndpoint,
        urlSubstr: options.urlSubstr,
        titleSubstr: options.windowTitle,
        somPath
      });
      const identities = this.cdpSession?.wsUrl === output.wsUrl && this.cdpSession.targetKey === output.targetKey
        ? this.cdpSession.identities
        : { idsByKey: new Map<string, number>(), idsByBackendNode: new Map<number, number>(), nextId: 1 };
      reconcileCdpIds(output, identities);
      this.cdpSession = {
        endpoint: output.endpoint,
        wsUrl: output.wsUrl,
        targetKey: output.targetKey,
        backendNodeMap: output.backendNodeMap,
        scan: output.dto,
        identities,
        urlSubstr: options.urlSubstr,
        titleSubstr: options.windowTitle
      };
      this.activeMode = "cdp";
      return this.snapshot(target, "cdp", output.dto, output.somPath);
    }

    const serialized = await this.uiaBridge.callTool("ui_scan", {
      window_title: options.windowTitle,
      process_name: options.processName,
      som_out: somPath,
      ocr_fallback: true,
      return_json: true
    });
    const data = JSON.parse(serialized) as UiScanDto;
    this.activeMode = "uia";
    return this.snapshot(target || data.window_title, "uia", data, somPath);
  }

  async windows(options: UiScanOptions = {}): Promise<UiWindowDto[]> {
    const targets: UiWindowDto[] = [];
    if (options.mode !== "cdp" && process.platform === "win32") {
      const native = JSON.parse(await this.uiaBridge.callTool("ui_windows", {})) as Array<Omit<UiWindowDto, "mode">>;
      targets.push(...native.map((target) => ({ ...target, mode: "uia" as const })));
    }
    if (options.mode !== "uia") {
      try {
        const nativeCdp = await listCdpTargets(options.cdpEndpoint);
        targets.push(...nativeCdp.map((target) => ({ mode: "cdp" as const, id: target.id, title: target.title, url: target.url })));
      } catch (error) {
        if (options.mode === "cdp") throw error;
      }
    }
    return targets;
  }

  async scanText(options: UiScanOptions = {}): Promise<string> {
    const snapshot = await this.scan(options.windowTitle || options.urlSubstr || "active window", options);
    const diagnostics = snapshot.diagnostics.map((item) => `! [${item.ruleId}/${item.severity}] ${item.message} (${item.location ?? ""})`);
    return [formatUiScan(snapshot.data), ...diagnostics].join("\n");
  }

  async act(id: number, action: UiAction, text?: string, waitMs = 120): Promise<string> {
    const result = this.activeMode === "cdp"
      ? await this.actCdp(id, action, text, waitMs)
      : await this.uiaBridge.callTool("ui_act", { id, action, text, wait_ms: waitMs });
    this.actionHistory.push({ timestamp: new Date().toISOString(), id, action, ...(text === undefined ? {} : { text }), result });
    if (this.actionHistory.length > 1_000) this.actionHistory.splice(0, this.actionHistory.length - 1_000);
    return result;
  }

  async saveLatestSnapshot(filePath: string, format: "json" | "markdown" = "json"): Promise<string> {
    if (!this.latest) throw new Error("No UI snapshot available. Run ui_scan first.");
    const output = format === "markdown" ? formatUiSnapshotMarkdown(this.latest.data) : JSON.stringify(this.latest, null, 2);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, output, "utf8");
    return filePath;
  }

  async compareSnapshotFiles(previousPath: string, currentPath: string): Promise<ReturnType<typeof compareUiSnapshots>> {
    const parse = async (filePath: string): Promise<UiScanDto> => {
      const value = JSON.parse(await readFile(filePath, "utf8")) as { data?: UiScanDto; schemaVersion?: string } & UiScanDto;
      if (value.schemaVersion !== undefined && value.schemaVersion !== "ui-xray/1") {
        throw new Error(`Unsupported UI snapshot schema: ${value.schemaVersion}`);
      }
      return value.data ?? value;
    };
    return compareUiSnapshots(await parse(previousPath), await parse(currentPath));
  }

  history(): UiActionRecord[] {
    return structuredClone(this.actionHistory);
  }

  async saveHistory(filePath: string): Promise<string> {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(this.history(), null, 2), "utf8");
    return filePath;
  }

  private async actCdp(id: number, action: UiAction, text: string | undefined, waitMs: number): Promise<string> {
    const session = this.cdpSession;
    if (!session) throw new Error("No active CDP session. Run ui_scan in CDP mode first.");
    const preflight = await scanViaCdp({ endpoint: session.endpoint, urlSubstr: session.urlSubstr, titleSubstr: session.titleSubstr });
    if (preflight.targetKey !== session.targetKey) throw new Error("The CDP target changed after the previous scan. Run ui_scan again.");
    reconcileCdpIds(preflight, session.identities);
    const target = preflight.dto.elements.find((element) => element.id === id);
    if (!target) throw new Error(`Element [${id}] is no longer present. Run ui_scan again.`);
    this.cdpSession = {
      ...session,
      wsUrl: preflight.wsUrl,
      backendNodeMap: preflight.backendNodeMap,
      scan: preflight.dto
    };
    const method = await actViaCdp(preflight.wsUrl, target, preflight.backendNodeMap.get(id), action, text);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    const next = await scanViaCdp({ endpoint: session.endpoint, urlSubstr: session.urlSubstr, titleSubstr: session.titleSubstr });
    const identities = session.targetKey === next.targetKey
      ? session.identities
      : { idsByKey: new Map<string, number>(), idsByBackendNode: new Map<number, number>(), nextId: 1 };
    reconcileCdpIds(next, identities);
    this.cdpSession = {
      ...session,
      wsUrl: next.wsUrl,
      targetKey: next.targetKey,
      backendNodeMap: next.backendNodeMap,
      scan: next.dto,
      identities
    };
    return formatUiDiff(session.scan, next.dto, `# Executed: [${target.id}] ${target.role} "${target.name}" via ${method}`);
  }

  private snapshot(target: string, mode: "uia" | "cdp", data: UiScanDto, somPath?: string): UiScanSnapshot {
    const diagnostics = validateUiScan(data);
    return {
      schemaVersion: "ui-xray/1",
      target,
      timestamp: new Date().toISOString(),
      mode,
      data,
      diagnostics,
      summary: `${data.window_title} (${data.elements.length} elements, ${data.elapsed_ms}ms)`,
      somPath
    };
  }

  dispose(): void {
    this.uiaBridge.dispose();
  }
}
