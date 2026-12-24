import axe from "axe-core";
import { auditInPage, type AuditOptions, type AuditOutput } from "./page.js";
import { buildReport, sha256, type A11yReport } from "./report.js";

export interface A11yProbeOptions {
  cdpEndpoint?: string;
  urlSubstr?: string;
  bestPractice?: boolean;
}

export interface CdpTarget {
  url: string;
  type: string;
  webSocketDebuggerUrl?: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TIMEOUT_MS = 30_000;

function isLoopback(url: string, protocols: string[]): boolean {
  try {
    const parsed = new URL(url);
    return protocols.includes(parsed.protocol) && LOOPBACK.has(parsed.hostname);
  } catch {
    return false;
  }
}

function isLocalPage(url: string): boolean {
  return url.startsWith("file:///") || isLoopback(url, ["http:", "https:"]);
}

export function selectTarget(targets: CdpTarget[], urlSubstr?: string): CdpTarget {
  const matches = targets.filter((target) =>
    target.type === "page" && isLocalPage(target.url) && (!urlSubstr || target.url.includes(urlSubstr)));
  if (matches.length === 0) throw new Error("A11YX_NO_TARGET: no open localhost or file page matched.");
  if (matches.length > 1) throw new Error(`A11YX_AMBIGUOUS_TARGET: ${matches.length} pages matched; pass a more specific urlSubstr.`);
  const target = matches[0]!;
  if (!target.webSocketDebuggerUrl || !isLoopback(target.webSocketDebuggerUrl, ["ws:"])) {
    throw new Error("A11YX_NO_TARGET: the page has no loopback debugger URL (it may already be attached).");
  }
  return target;
}

async function connect(url: string): Promise<{ send<T>(method: string, params?: Record<string, unknown>): Promise<T>; close(): void }> {
  const socket = new WebSocket(url);
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let nextId = 1;
  const fail = (error: Error): void => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error("A11YX_CDP: connection timed out.")); }, 5_000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("A11YX_CDP: could not connect to the page.")); }, { once: true });
  });
  socket.addEventListener("close", () => fail(new Error("A11YX_CDP: connection closed.")));
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message?: string } };
    const request = message.id === undefined ? undefined : pending.get(message.id);
    if (!request) return;
    pending.delete(message.id!);
    if (message.error) request.reject(new Error(`A11YX_CDP: ${message.error.message ?? "request failed"}`));
    else request.resolve(message.result);
  });
  return {
    send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`A11YX_CDP: ${method} timed out.`)); }, TIMEOUT_MS);
        pending.set(id, {
          resolve: (value) => { clearTimeout(timer); resolve(value as T); },
          reject: (error) => { clearTimeout(timer); reject(error); }
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close: () => socket.close()
  };
}

export async function probePage(options: A11yProbeOptions = {}): Promise<A11yReport> {
  const endpoint = (options.cdpEndpoint ?? "http://127.0.0.1:9222").replace(/\/$/, "");
  if (!isLoopback(endpoint, ["http:"])) throw new Error("A11YX_ENDPOINT: cdpEndpoint must be a loopback http endpoint.");
  const response = await fetch(`${endpoint}/json/list`, { redirect: "error", signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`A11YX_CDP: target list failed with HTTP ${response.status}.`);
  const target = selectTarget(await response.json() as CdpTarget[], options.urlSubstr);

  const auditOptions: AuditOptions = { bestPractice: options.bestPractice === true, disabledRules: [], preload: true };
  const client = await connect(target.webSocketDebuggerUrl!);
  try {
    const { frameTree } = await client.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");
    // An isolated world keeps page scripts from seeing or tampering with the engine.
    const { executionContextId } = await client.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "a11y-xray" });
    const evaluate = async (expression: string): Promise<unknown> => {
      const reply = await client.send<{ result: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
        "Runtime.evaluate", { expression, contextId: executionContextId, awaitPromise: true, returnByValue: true });
      if (reply.exceptionDetails) throw new Error(`A11YX_AUDIT: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text}`);
      return reply.result.value;
    };
    await evaluate(`${axe.source}\n;void 0`);
    const audit = JSON.parse(String(await evaluate(`(${auditInPage.toString()})(${JSON.stringify(auditOptions)})`))) as AuditOutput;
    const html = String(await evaluate("document.documentElement.outerHTML"));
    return buildReport({
      mode: "rendered",
      profile: `rendered;bestPractice=${auditOptions.bestPractice}`,
      targetPath: target.url,
      targetHash: sha256(html),
      audit,
      boundaries: ["Rendered mode reflects only the current page state; dialogs, errors, and other states need their own probe."]
    });
  } finally {
    client.close();
  }
}
