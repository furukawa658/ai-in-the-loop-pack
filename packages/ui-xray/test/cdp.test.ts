import assert from "node:assert/strict";
import test from "node:test";
import { actViaCdp, buildCdpScan, type CdpClient } from "../src/cdp.js";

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

test("actViaCdp focuses the backend node and dispatches text input", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client: CdpClient = {
    async send<T = unknown>(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      return undefined as T;
    },
    close() {}
  };
  const element = buildCdpScan(target, axTree, snapshot, 8).dto.elements[0]!;
  const method = await actViaCdp(target.webSocketDebuggerUrl, element, 10, "type", "Sample Corp", async () => client);
  assert.equal(method, "cdp:Input.insertText");
  assert.deepEqual(calls.map((call) => call.method), ["DOM.scrollIntoViewIfNeeded", "DOM.focus", "Input.insertText"]);
  assert.equal(calls[2]?.params.text, "Sample Corp");
});
