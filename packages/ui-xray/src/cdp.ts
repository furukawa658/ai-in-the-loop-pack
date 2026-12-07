import { createHash } from "node:crypto";
import { computeFingerprint } from "./fingerprint.js";
import type { UiAction, UiElementDto, UiRect, UiScanDto } from "./types.js";

interface CdpTarget {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl?: string;
}

interface AxProperty {
  name: string;
  value?: { type?: string; value?: unknown };
}

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: string };
  backendDOMNodeId?: number;
  properties?: AxProperty[];
}

interface DomSnapshot {
  documents?: Array<{
    nodes?: { backendNodeId?: number[] };
    layout?: { nodeIndex?: number[]; bounds?: number[][] };
  }>;
}

interface CdpResponse {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export interface CdpScanOutput {
  endpoint: string;
  wsUrl: string;
  backendNodeMap: Map<number, number>;
  dto: UiScanDto;
}

export interface CdpClient {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  close(): void;
}

class RawCdpClient implements CdpClient {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpResponse;
      if (typeof message.id !== "number") return;
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      if (message.error) request.reject(new Error(`CDP ${message.error.code ?? ""}: ${message.error.message ?? "request failed"}`));
      else request.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      for (const request of this.pending.values()) request.reject(new Error("CDP connection closed"));
      this.pending.clear();
    });
  }

  static async connect(url: string, timeoutMs = 5_000): Promise<RawCdpClient> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP connection timed out: ${url}`)), timeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`Could not connect to CDP endpoint: ${url}`));
      }, { once: true });
    });
    return new RawCdpClient(socket);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("CDP connection is not open"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP request timed out: ${method}`));
      }, 5_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

const INTERACTIVE_ROLES = new Set(["button", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "link", "menuitem", "tab", "slider", "switch"]);
const TEXT_ROLES = new Set(["statictext", "heading", "labeltext"]);

function property(node: AxNode, name: string): unknown {
  return node.properties?.find((item) => item.name === name)?.value?.value;
}

function roleName(value: string): string | undefined {
  const normalized = value.toLowerCase();
  if (normalized === "button") return "Button";
  if (normalized === "textbox" || normalized === "searchbox") return "Input";
  if (normalized === "checkbox") return "Checkbox";
  if (normalized === "radio") return "Radio";
  if (normalized === "combobox" || normalized === "listbox") return "Select";
  if (normalized === "link") return "Link";
  if (normalized === "menuitem") return "MenuItem";
  if (normalized === "tab") return "Tab";
  if (normalized === "slider") return "Slider";
  if (normalized === "switch") return "Switch";
  if (normalized === "statictext" || normalized === "heading" || normalized === "labeltext") return "Text";
  return undefined;
}

function rectMap(snapshot: DomSnapshot): Map<number, UiRect> {
  const result = new Map<number, UiRect>();
  for (const document of snapshot.documents ?? []) {
    const backendIds = document.nodes?.backendNodeId ?? [];
    const layout = document.layout;
    for (let index = 0; index < (layout?.nodeIndex?.length ?? 0); index += 1) {
      const nodeIndex = layout?.nodeIndex?.[index];
      const bounds = layout?.bounds?.[index];
      const backendId = nodeIndex === undefined ? undefined : backendIds[nodeIndex];
      if (backendId === undefined || !bounds || bounds.length < 4) continue;
      const [x = 0, y = 0, w = 0, h = 0] = bounds;
      result.set(backendId, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
    }
  }
  return result;
}

export function buildCdpScan(target: CdpTarget, axTree: { nodes?: AxNode[] }, snapshot: DomSnapshot, elapsedMs: number): CdpScanOutput {
  const boundsByBackendId = rectMap(snapshot);
  const elements: UiElementDto[] = [];
  const backendNodeMap = new Map<number, number>();
  let nextId = 1;

  for (const node of axTree.nodes ?? []) {
    if (node.ignored || node.backendDOMNodeId === undefined) continue;
    const axRole = String(node.role?.value ?? "").toLowerCase();
    const role = roleName(axRole);
    if (!role || (!INTERACTIVE_ROLES.has(axRole) && !TEXT_ROLES.has(axRole))) continue;
    const rect = boundsByBackendId.get(node.backendDOMNodeId);
    if (!rect || rect.w <= 0 || rect.h <= 0 || rect.x + rect.w < 0 || rect.y + rect.h < 0) continue;
    const name = String(node.name?.value ?? "").trim();
    if (!INTERACTIVE_ROLES.has(axRole) && name.length === 0) continue;
    const id = nextId++;
    const element: UiElementDto = {
      id,
      fp: computeFingerprint(role, name, rect),
      role,
      name,
      rect,
      enabled: property(node, "disabled") !== true,
      focused: property(node, "focused") === true,
      source: "cdp"
    };
    const value = node.value?.value;
    if (value !== undefined) element.value = String(value);
    elements.push(element);
    backendNodeMap.set(id, node.backendDOMNodeId);
  }

  return {
    endpoint: "",
    wsUrl: target.webSocketDebuggerUrl ?? "",
    backendNodeMap,
    dto: {
      window_title: target.title || new URL(target.url).hostname,
      window_rect: { x: 0, y: 0, w: Math.max(0, ...elements.map((element) => element.rect.x + element.rect.w)), h: Math.max(0, ...elements.map((element) => element.rect.y + element.rect.h)) },
      elapsed_ms: elapsedMs,
      elements
    }
  };
}

export async function scanViaCdp(options: { endpoint?: string; urlSubstr?: string; titleSubstr?: string } = {}): Promise<CdpScanOutput> {
  const endpoint = (options.endpoint ?? "http://127.0.0.1:9222").replace(/\/$/u, "");
  const response = await fetch(`${endpoint}/json/list`);
  if (!response.ok) throw new Error(`CDP target list failed with HTTP ${response.status}`);
  const targets = await response.json() as CdpTarget[];
  const target = targets.find((candidate) =>
    candidate.type === "page" &&
    Boolean(candidate.webSocketDebuggerUrl) &&
    (!options.urlSubstr || candidate.url.includes(options.urlSubstr)) &&
    (!options.titleSubstr || candidate.title.includes(options.titleSubstr))
  );
  if (!target) throw new Error("No matching CDP page target found");

  const started = performance.now();
  const client = await RawCdpClient.connect(target.webSocketDebuggerUrl!);
  try {
    const [axTree, snapshot] = await Promise.all([
      client.send<{ nodes: AxNode[] }>("Accessibility.getFullAXTree"),
      client.send<DomSnapshot>("DOMSnapshot.captureSnapshot", { computedStyles: [] })
    ]);
    const output = buildCdpScan(target, axTree, snapshot, Math.round(performance.now() - started));
    output.endpoint = endpoint;
    return output;
  } finally {
    client.close();
  }
}

export async function actViaCdp(
  wsUrl: string,
  element: UiElementDto,
  backendNodeId: number | undefined,
  action: UiAction,
  text?: string,
  clientFactory: (url: string) => Promise<CdpClient> = RawCdpClient.connect
): Promise<string> {
  if (backendNodeId === undefined) throw new Error(`Element [${element.id}] has no CDP backend node`);
  const client = await clientFactory(wsUrl);
  try {
    if (action === "click" || action === "double_click" || action === "type" || action === "focus") {
      await client.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
      await client.send("DOM.focus", { backendNodeId });
    }
    if (action === "click" || action === "double_click") {
      const click = action === "double_click" ? 2 : 1;
      const x = element.rect.x + element.rect.w / 2;
      const y = element.rect.y + element.rect.h / 2;
      await client.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: click, buttons: 1 });
      await client.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: click, buttons: 0 });
      return `cdp:Input.dispatchMouseEvent(${click})`;
    }
    if (action === "type") {
      await client.send("Input.insertText", { text: text ?? "" });
      return "cdp:Input.insertText";
    }
    return "cdp:DOM.focus";
  } finally {
    client.close();
  }
}

export function stableTargetKey(target: Pick<CdpTarget, "id" | "url">): string {
  return createHash("sha256").update(`${target.id}:${target.url}`).digest("hex").slice(0, 12);
}
