import path from "node:path";
import { formatUiDiff, formatUiScan } from "./diff.js";
import { actViaCdp, scanViaCdp } from "./cdp.js";
import { validateUiScan } from "./rules.js";
import { RustUiaBridge } from "./rust-bridge.js";
import type { UiAction, UiDiagnostic, UiScanDto, UiScanOptions } from "./types.js";

interface CdpSession {
  endpoint: string;
  wsUrl: string;
  backendNodeMap: Map<number, number>;
  scan: UiScanDto;
  urlSubstr?: string;
  titleSubstr?: string;
}

export interface UiScanSnapshot {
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

  constructor(extensionRoot: string) {
    this.binPath = path.join(extensionRoot, "bin", "win32-x64", "ui-xray.exe");
    this.uiaBridge = new RustUiaBridge(this.binPath);
  }

  async scan(target: string, options: UiScanOptions = {}): Promise<UiScanSnapshot> {
    const useCdp = options.mode === "cdp" || Boolean(options.cdpEndpoint || options.urlSubstr);
    if (useCdp) {
      const output = await scanViaCdp({
        endpoint: options.cdpEndpoint,
        urlSubstr: options.urlSubstr,
        titleSubstr: options.windowTitle
      });
      this.cdpSession = {
        endpoint: output.endpoint,
        wsUrl: output.wsUrl,
        backendNodeMap: output.backendNodeMap,
        scan: output.dto,
        urlSubstr: options.urlSubstr,
        titleSubstr: options.windowTitle
      };
      this.activeMode = "cdp";
      return this.snapshot(target, "cdp", output.dto);
    }

    const somPath = options.withSomImage
      ? path.join(process.env.TEMP ?? process.cwd(), `ui-xray-${Date.now()}.png`)
      : undefined;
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

  async scanText(options: UiScanOptions = {}): Promise<string> {
    const snapshot = await this.scan(options.windowTitle || options.urlSubstr || "active window", options);
    const diagnostics = snapshot.diagnostics.map((item) => `! [${item.ruleId}/${item.severity}] ${item.message} (${item.location ?? ""})`);
    return [formatUiScan(snapshot.data), ...diagnostics].join("\n");
  }

  async act(id: number, action: UiAction, text?: string, waitMs = 120): Promise<string> {
    if (this.activeMode === "cdp") return this.actCdp(id, action, text, waitMs);
    return this.uiaBridge.callTool("ui_act", { id, action, text, wait_ms: waitMs });
  }

  private async actCdp(id: number, action: UiAction, text: string | undefined, waitMs: number): Promise<string> {
    const session = this.cdpSession;
    if (!session) throw new Error("No active CDP session. Run ui_scan in CDP mode first.");
    const target = session.scan.elements.find((element) => element.id === id);
    if (!target) throw new Error(`Element [${id}] not found in the current scan.`);
    const method = await actViaCdp(session.wsUrl, target, session.backendNodeMap.get(id), action, text);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    const next = await scanViaCdp({ endpoint: session.endpoint, urlSubstr: session.urlSubstr, titleSubstr: session.titleSubstr });
    this.cdpSession = {
      ...session,
      wsUrl: next.wsUrl,
      backendNodeMap: next.backendNodeMap,
      scan: next.dto
    };
    return formatUiDiff(session.scan, next.dto, `# Executed: [${target.id}] ${target.role} "${target.name}" via ${method}`);
  }

  private snapshot(target: string, mode: "uia" | "cdp", data: UiScanDto, somPath?: string): UiScanSnapshot {
    const diagnostics = validateUiScan(data);
    return {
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
