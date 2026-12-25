import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { computeFingerprint } from "./fingerprint.js";
import type { UiAction, UiElementDto, UiRect, UiScanDto } from "./types.js";

export interface CdpTarget {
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
  targetKey: string;
  backendNodeMap: Map<number, number>;
  dto: UiScanDto;
  somPath?: string;
}

export interface CdpIdentityState {
  idsByKey: Map<string, number>;
  idsByBackendNode: Map<number, number>;
  nextId: number;
}

export function reconcileCdpIds(output: CdpScanOutput, state: CdpIdentityState): void {
  const remappedBackendNodes = new Map<number, number>();
  const occurrences = new Map<string, number>();
  const currentKeys = new Set<string>();
  const currentBackendNodes = new Set<number>();
  for (const element of output.dto.elements) {
    const occurrence = occurrences.get(element.fp) ?? 0;
    occurrences.set(element.fp, occurrence + 1);
    const key = `${element.fp}:${occurrence}`;
    const backendNodeId = output.backendNodeMap.get(element.id);
    const previousId = backendNodeId === undefined
      ? state.idsByKey.get(key)
      : state.idsByBackendNode.get(backendNodeId);
    const id = previousId ?? state.nextId++;
    state.idsByKey.set(key, id);
    currentKeys.add(key);
    if (backendNodeId !== undefined) {
      state.idsByBackendNode.set(backendNodeId, id);
      currentBackendNodes.add(backendNodeId);
      remappedBackendNodes.set(id, backendNodeId);
    }
    element.id = id;
  }
  for (const key of state.idsByKey.keys()) {
    if (!currentKeys.has(key)) state.idsByKey.delete(key);
  }
  for (const backendNodeId of state.idsByBackendNode.keys()) {
    if (!currentBackendNodes.has(backendNodeId)) state.idsByBackendNode.delete(backendNodeId);
  }
  output.backendNodeMap = remappedBackendNodes;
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
    targetKey: stableTargetKey(target),
    backendNodeMap,
    dto: {
      window_title: target.title || new URL(target.url).hostname,
      window_rect: { x: 0, y: 0, w: Math.max(0, ...elements.map((element) => element.rect.x + element.rect.w)), h: Math.max(0, ...elements.map((element) => element.rect.y + element.rect.h)) },
      elapsed_ms: elapsedMs,
      elements
    }
  };
}

export async function listCdpTargets(endpoint = "http://127.0.0.1:9222"): Promise<CdpTarget[]> {
  const normalized = endpoint.replace(/\/$/u, "");
  const response = await fetch(`${normalized}/json/list`);
  if (!response.ok) throw new Error(`CDP target list failed with HTTP ${response.status}`);
  return (await response.json() as CdpTarget[]).filter((candidate) => candidate.type === "page");
}

export async function scanViaCdp(options: { endpoint?: string; urlSubstr?: string; titleSubstr?: string; somPath?: string } = {}): Promise<CdpScanOutput> {
  const endpoint = (options.endpoint ?? "http://127.0.0.1:9222").replace(/\/$/u, "");
  const targets = await listCdpTargets(endpoint);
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
    if (options.somPath) {
      const markerRootId = `ui-xray-som-${Date.now()}`;
      const markers = output.dto.elements.map((element) => ({ id: element.id, rect: element.rect }));
      await client.send("Runtime.evaluate", {
        expression: `(() => { const root = document.createElement('div'); root.id = ${JSON.stringify(markerRootId)}; root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647'; ${JSON.stringify(markers)}.forEach((item) => { const marker = document.createElement('span'); marker.textContent = String(item.id); marker.style.cssText = 'position:absolute;box-sizing:border-box;min-width:20px;height:20px;padding:1px 4px;border:2px solid #fff;border-radius:3px;background:#b31c68;color:#fff;font:700 12px/14px sans-serif;text-align:center;box-shadow:0 0 0 1px #6f123f'; marker.style.left = item.rect.x + 'px'; marker.style.top = item.rect.y + 'px'; root.append(marker); }); document.documentElement.append(root); })()`
      });
      try {
        const image = await client.send<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, fromSurface: true });
        await writeFile(options.somPath, Buffer.from(image.data, "base64"));
        output.somPath = options.somPath;
      } finally {
        await client.send("Runtime.evaluate", { expression: `document.getElementById(${JSON.stringify(markerRootId)})?.remove()` });
      }
    }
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
    if (action === "click" || action === "double_click" || action === "type" || action === "focus" || action === "key" || action === "select") {
      await client.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
      await client.send("DOM.focus", { backendNodeId });
    }
    if (action === "click" || action === "double_click") {
      const click = action === "double_click" ? 2 : 1;
      const result = await client.send<{ quads?: number[][] }>("DOM.getContentQuads", { backendNodeId });
      const quad = result.quads?.find((candidate) => candidate.length >= 8);
      if (!quad) throw new Error(`Element [${element.id}] has no visible content quad after scrolling`);
      const x = (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4;
      const y = (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4;
      await client.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: click, buttons: 1 });
      await client.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: click, buttons: 0 });
      return `cdp:Input.dispatchMouseEvent(${click})`;
    }
    if (action === "type") {
      const resolved = await client.send<{ object?: { objectId?: string } }>("DOM.resolveNode", { backendNodeId });
      const objectId = resolved.object?.objectId;
      if (!objectId) throw new Error(`Element [${element.id}] could not be resolved for text replacement`);
      await client.send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: "function() { if (typeof this.select === 'function') { this.select(); } else { const selection = window.getSelection(); const range = document.createRange(); range.selectNodeContents(this); selection?.removeAllRanges(); selection?.addRange(range); } }"
      });
      await client.send("Input.insertText", { text: text ?? "" });
      return "cdp:Input.insertText(replace)";
    }
    if (action === "key") {
      const keys = (text ?? "").split("+").map((key) => key.trim()).filter(Boolean);
      if (keys.length === 0) throw new Error("key action requires text such as Enter or Control+A");
      const modifierKeys = new Set(["Alt", "Control", "Meta", "Shift"]);
      const modifiers = keys.reduce((value, key) => value | (key === "Alt" ? 1 : key === "Control" ? 2 : key === "Meta" ? 4 : key === "Shift" ? 8 : 0), 0);
      for (const key of keys.filter((key) => modifierKeys.has(key))) {
        await client.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: `${key}Left`, modifiers });
      }
      const key = keys.filter((key) => !modifierKeys.has(key)).join("+");
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, modifiers });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, modifiers });
      for (const modifier of keys.filter((key) => modifierKeys.has(key)).reverse()) {
        await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: modifier, code: `${modifier}Left`, modifiers: 0 });
      }
      return "cdp:Input.dispatchKeyEvent";
    }
    if (action === "select") {
      const valueToSelect = text ?? "";
      const resolved = await client.send<{ object?: { objectId?: string } }>("DOM.resolveNode", { backendNodeId });
      const objectId = resolved.object?.objectId;
      if (!objectId) throw new Error(`Element [${element.id}] could not be resolved for selection`);
      await client.send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: "function(valueToSelect) { const targetValue = String(valueToSelect); if (this.options) { const option = Array.from(this.options).find((item) => item.value === targetValue || item.text === targetValue); if (!option) throw new Error(`Option not found: ${targetValue}`); this.value = option.value; } else { this.value = targetValue; } this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true })); return this.value; }",
        arguments: [{ value: valueToSelect }],
        awaitPromise: true
      });
      return "cdp:Runtime.callFunctionOn(select)";
    }
    if (action === "scroll") {
      const [direction = "down", amountText = "240"] = (text ?? "down:240").split(":");
      const amount = Math.abs(Number(amountText));
      if (!Number.isFinite(amount)) throw new Error(`Invalid scroll amount: ${amountText}`);
      const deltaX = direction === "left" ? -amount : direction === "right" ? amount : 0;
      const deltaY = direction === "up" ? -amount : direction === "down" ? amount : 0;
      if (deltaX === 0 && deltaY === 0) throw new Error(`Unsupported scroll direction: ${direction}`);
      const result = await client.send<{ quads?: number[][] } | undefined>("DOM.getContentQuads", { backendNodeId });
      const quad = result?.quads?.find((candidate) => candidate.length >= 8);
      const x = quad ? (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4 : element.rect.x + element.rect.w / 2;
      const y = quad ? (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4 : element.rect.y + element.rect.h / 2;
      await client.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY });
      return "cdp:Input.dispatchMouseEvent(scroll)";
    }
    return "cdp:DOM.focus";
  } finally {
    client.close();
  }
}

export function stableTargetKey(target: Pick<CdpTarget, "id" | "url">): string {
  return createHash("sha256").update(`${target.id}:${target.url}`).digest("hex").slice(0, 12);
}
