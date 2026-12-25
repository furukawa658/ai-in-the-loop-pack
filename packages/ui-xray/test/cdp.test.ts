import assert from "node:assert/strict";
import test from "node:test";
import { actViaCdp, buildCdpScan, reconcileCdpIds, type CdpClient, type CdpIdentityState } from "../src/cdp.js";

const target = {
  id: "page-1",
  title: "Customer registration",
  url: "http://localhost:3000/customers/new",
  type: "page",
  webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/1"
};

const axTree = {
  nodes: [
    { nodeId: "1", ignored: false, role: { value: "textbox" }, name: { value: "Customer" }, value: { value: "" }, backendDOMNodeId: 10, properties: [{ name: "focused", value: { value: true } }] },
    { nodeId: "2", ignored: false, role: { value: "button" }, name: { value: "Register" }, backendDOMNodeId: 20, properties: [{ name: "disabled", value: { value: true } }] },
    { nodeId: "3", ignored: false, role: { value: "button" }, name: { value: "" }, backendDOMNodeId: 30 },
    { nodeId: "4", ignored: false, role: { value: "StaticText" }, name: { value: "Error: required" }, backendDOMNodeId: 40 },
    { nodeId: "5", ignored: false, role: { value: "button" }, name: { value: "Hidden" }, backendDOMNodeId: 50 },
    { nodeId: "6", ignored: true, role: { value: "button" }, name: { value: "Ignored" }, backendDOMNodeId: 60 }
  ]
};

const snapshot = {
  documents: [{
    nodes: { backendNodeId: [10, 20, 30, 40, 50, 60] },
    layout: {
      nodeIndex: [0, 1, 2, 3, 4, 5],
      bounds: [[120, 100, 240, 32], [120, 160, 96, 36], [380, 100, 32, 32], [120, 140, 200, 20], [0, 0, 0, 0], [0, 0, 30, 30]]
    }
  }]
};

test("buildCdpScan joins AX and DOM data and prunes hidden nodes", () => {
  const output = buildCdpScan(target, axTree, snapshot, 8);
  assert.deepEqual(output.dto.elements.map((element) => element.name), ["Customer", "Register", "", "Error: required"]);
  assert.equal(output.dto.elements[0]?.focused, true);
  assert.equal(output.dto.elements[1]?.enabled, false);
  assert.equal(output.backendNodeMap.get(output.dto.elements[0]!.id), 10);
});

test("actViaCdp replaces focused input text", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client: CdpClient = {
    async send<T = unknown>(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === "DOM.resolveNode") return { object: { objectId: "input-node" } } as T;
      return undefined as T;
    },
    close() {}
  };
  const element = buildCdpScan(target, axTree, snapshot, 8).dto.elements[0]!;
  const method = await actViaCdp(target.webSocketDebuggerUrl, element, 10, "type", "Sample Corp", async () => client);
  assert.equal(method, "cdp:Input.insertText(replace)");
  assert.deepEqual(calls.map((call) => call.method), [
    "DOM.scrollIntoViewIfNeeded",
    "DOM.focus",
    "DOM.resolveNode",
    "Runtime.callFunctionOn",
    "Input.insertText"
  ]);
  assert.equal(calls[4]?.params.text, "Sample Corp");
});

test("actViaCdp uses post-scroll content quads for clicks", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client: CdpClient = {
    async send<T = unknown>(method: string) {
      calls.push({ method, params: {} });
      if (method === "DOM.getContentQuads") return { quads: [[20, 40, 120, 40, 120, 80, 20, 80]] } as T;
      return undefined as T;
    },
    close() {}
  };
  const element = buildCdpScan(target, axTree, snapshot, 8).dto.elements[1]!;
  await actViaCdp(target.webSocketDebuggerUrl, element, 20, "click", undefined, async () => client);
  assert.deepEqual(calls.map((call) => call.method), [
    "DOM.scrollIntoViewIfNeeded",
    "DOM.focus",
    "DOM.getContentQuads",
    "Input.dispatchMouseEvent",
    "Input.dispatchMouseEvent"
  ]);
});

test("actViaCdp supports keyboard, select, and scroll actions", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client: CdpClient = {
    async send<T = unknown>(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === "DOM.resolveNode") return { object: { objectId: "select-node" } } as T;
      return undefined as T;
    },
    close() {}
  };
  const element = buildCdpScan(target, axTree, snapshot, 8).dto.elements[0]!;
  await actViaCdp(target.webSocketDebuggerUrl, element, 10, "key", "Enter", async () => client);
  await actViaCdp(target.webSocketDebuggerUrl, element, 10, "select", "Option B", async () => client);
  await actViaCdp(target.webSocketDebuggerUrl, element, 10, "scroll", "down:240", async () => client);
  assert.ok(calls.some((call) => call.method === "Input.dispatchKeyEvent" && call.params.key === "Enter"));
  assert.ok(calls.some((call) => call.method === "Runtime.callFunctionOn" && String(call.params.functionDeclaration).includes("Option not found")));
  assert.ok(calls.some((call) => call.method === "Input.dispatchMouseEvent" && call.params.type === "mouseWheel" && call.params.deltaY === 240));
});

test("reconcileCdpIds never reuses an issued ID for a different element", () => {
  const state: CdpIdentityState = { idsByKey: new Map(), idsByBackendNode: new Map(), nextId: 1 };
  const first = buildCdpScan(target, {
    nodes: [
      { nodeId: "input", role: { value: "textbox" }, name: { value: "Name" }, backendDOMNodeId: 10 },
      { nodeId: "save", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 20 }
    ]
  }, snapshot, 1);
  reconcileCdpIds(first, state);
  const saveId = first.dto.elements[1]!.id;

  const reordered = buildCdpScan(target, {
    nodes: [
      { nodeId: "delete", role: { value: "button" }, name: { value: "Delete all" }, backendDOMNodeId: 30 },
      { nodeId: "save", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 20 }
    ]
  }, snapshot, 1);
  reconcileCdpIds(reordered, state);

  assert.equal(reordered.dto.elements.find((element) => element.name === "Save")?.id, saveId);
  assert.notEqual(reordered.dto.elements.find((element) => element.name === "Delete all")?.id, saveId);
  assert.equal(reordered.backendNodeMap.get(saveId), 20);
});

test("reconcileCdpIds assigns a new ID when the same fingerprint has a new backend node", () => {
  const state: CdpIdentityState = { idsByKey: new Map(), idsByBackendNode: new Map(), nextId: 1 };
  const first = buildCdpScan(target, {
    nodes: [{ nodeId: "save-old", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 20 }]
  }, snapshot, 1);
  reconcileCdpIds(first, state);
  const oldId = first.dto.elements[0]!.id;

  const replacement = buildCdpScan(target, {
    nodes: [{ nodeId: "save-new", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 21 }]
  }, {
    documents: [{
      nodes: { backendNodeId: [21] },
      layout: { nodeIndex: [0], bounds: [[120, 160, 96, 36]] }
    }]
  }, 1);
  reconcileCdpIds(replacement, state);

  assert.equal(first.dto.elements[0]!.fp, replacement.dto.elements[0]!.fp);
  assert.notEqual(replacement.dto.elements[0]!.id, oldId);
  assert.equal(replacement.backendNodeMap.get(replacement.dto.elements[0]!.id), 21);
});
