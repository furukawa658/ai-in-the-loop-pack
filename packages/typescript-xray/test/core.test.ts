import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { diffReports } from "../src/diff.js";
import { healTypescript } from "../src/heal.js";
import { impactTypescript, symbolAt } from "../src/impact.js";
import { mapTypescript } from "../src/map.js";
import { scanTypescript } from "../src/scanner.js";
import type { TypescriptReport } from "../src/types.js";

async function project(context: TestContext, files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "typescript-xray-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content, "utf8");
  }
  return root;
}

const codes = (report: TypescriptReport): string[] => report.anomalies.map((item) => item.code);

test("reports a runtime cycle and ignores type-only and dynamic edges", async (context) => {
  const root = await project(context, {
    "a.ts": `import { b } from "./b.js";\nexport const a = () => b();\n`,
    "b.ts": `import { a } from "./a.js";\nexport const b = () => a;\n`,
    "c.ts": `import { D } from "./d.js";\nexport interface C { d?: D }\nexport class Box { value?: D }\n`,
    "d.ts": `import type { C } from "./c.js";\nexport class D { c?: C }\nexport const load = () => import("./c.js");\n`,
    "e.ts": `import { F } from "./f.js";\nexport class E extends F {}\n`,
    "f.ts": `import { E } from "./e.js";\nexport class F { make(): unknown { return new E(); } }\n`
  });
  const report = scanTypescript(root);
  const cycles = report.anomalies.filter((item) => item.code === "TS-001").map((item) => item.evidence.members);
  assert.deepEqual(cycles, [["a.ts", "b.ts"], ["e.ts", "f.ts"]]);
  assert.equal(report.summary.targetCount, 6);
});

test("marks a type-only cycle edge under verbatimModuleSyntax and is idempotent", async (context) => {
  const root = await project(context, {
    "tsconfig.json": `{ "compilerOptions": { "verbatimModuleSyntax": true } }`,
    "model.ts": `import { render } from "./view.js";\nexport class Model { draw() { return render(this); } }\n`,
    "view.ts": `import { Model } from "./model.js";\nexport const render = (model: Model) => String(model);\n`
  });
  assert.deepEqual(codes(scanTypescript(root)), ["TS-001"]);
  const healed = await healTypescript(root);
  assert.equal(healed.status, "applied");
  assert.match(await readFile(path.join(root, "view.ts"), "utf8"), /^import type \{ Model \} from "\.\/model\.js";/);
  assert.deepEqual(codes(healed.after), []);
  assert.equal((await healTypescript(root)).status, "no_change");
});

test("enforces package boundaries in a workspace", async (context) => {
  const root = await project(context, {
    "packages/core/package.json": `{ "name": "@demo/core", "exports": { ".": "./dist/index.js" } }`,
    "packages/core/src/index.ts": `export const one = 1;\n`,
    "packages/core/src/secret.ts": `export const two = 2;\n`,
    "packages/app/package.json": `{ "name": "@demo/app" }`,
    "packages/app/src/main.ts": `import { one } from "@demo/core";\nimport { two } from "@demo/core/src/secret";\nimport { two as again } from "../../core/src/secret.js";\nexport const sum = one + two + again;\n`
  });
  const report = scanTypescript(root);
  assert.deepEqual(codes(report), ["TS-003", "TS-002"]);
  assert.deepEqual(report.apiSurface.map((item) => `${item.package}:${item.name}`), ["@demo/core:one"]);
});

test("reports public API drift between two scans", async (context) => {
  const root = await project(context, {
    "package.json": `{ "name": "lib", "main": "./dist/index.js" }`,
    "src/index.ts": `export * from "./api.js";\n`,
    "src/api.ts": `export function greet(name: string): string { return name; }\nexport const gone = 1;\n`
  });
  const base = scanTypescript(root);
  await writeFile(path.join(root, "src/api.ts"), `export function greet(name: string, loud: boolean): string { return loud ? name : name; }\nexport const added = 1;\n`, "utf8");
  const diff = diffReports(base, scanTypescript(root));
  assert.deepEqual(diff.apiDrift.added.map((item) => item.name), ["added"]);
  assert.deepEqual(diff.apiDrift.removed.map((item) => item.name), ["gone"]);
  assert.deepEqual(diff.apiDrift.changed.map((item) => item.after.name), ["greet"]);
  assert.equal(diff.rollbackRecommended, true);
});

const COMPONENT = `import { useEffect, useState } from "react";

export function Widget() {
  const [items, setItems] = useState<string[]>([]);
  useEffect(() => {
    const onResize = () => setItems([]);
    window.addEventListener("resize", onResize);
    const id = setInterval(onResize, 1000);
  }, []);
  const add = () => { items.push("x"); setItems(items); };
  const copy = () => { const next = [...items]; next.push("y"); setItems(next); };
  return <button onClick={add} onDoubleClick={copy}>{items.length}</button>;
}
`;

test("finds React lifecycle defects and repairs the missing cleanup", async (context) => {
  const root = await project(context, { "widget.tsx": COMPONENT.replaceAll("\n", "\r\n") });
  const before = scanTypescript(root);
  assert.deepEqual(codes(before), ["TS-101", "TS-102"]);

  const planned = await healTypescript(root, { dryRun: true });
  assert.equal(planned.status, "planned");
  assert.equal(await readFile(path.join(root, "widget.tsx"), "utf8"), COMPONENT.replaceAll("\n", "\r\n"));
  assert.equal((await healTypescript(root, { expectedHash: "stale" })).status, "rejected");

  const healed = await healTypescript(root, { expectedHash: before.targetHash });
  assert.equal(healed.status, "applied");
  const source = await readFile(path.join(root, "widget.tsx"), "utf8");
  assert.ok(source.includes(`    return () => {\r\n      window.removeEventListener("resize", onResize);\r\n      clearInterval(id);\r\n    };\r\n  }, []);`), source);
  assert.deepEqual(codes(healed.after), ["TS-102"]);
});

test("does not repair acquisitions it cannot release safely", async (context) => {
  const root = await project(context, {
    "hooks.ts": `import * as React from "react";
export function useA(flag: boolean) { React.useEffect(() => { if (flag) return; window.addEventListener("a", () => 1); }, [flag]); }
export function useB() { React.useEffect(() => { window.addEventListener("b", () => 1); }, []); }
export function useC() { React.useEffect(() => { setInterval(() => 1, 5); }, []); }
export function useD(node: EventTarget) { React.useEffect(() => { let handler = () => 1; node.addEventListener("d", handler); }, [node]); }
export function useOk(signal: AbortSignal) { React.useEffect(() => { window.addEventListener("e", () => 1, { signal }); }, [signal]); }
`
  });
  const report = scanTypescript(root);
  assert.deepEqual(codes(report), ["TS-101", "TS-101", "TS-101", "TS-101"]);
  assert.equal((await healTypescript(root)).status, "no_change");
});

test("ignores same-named functions that are not React hooks", async (context) => {
  const root = await project(context, {
    "own.ts": `function useEffect(run: () => void) { run(); }\nfunction setInterval(run: () => void) { run(); }\nuseEffect(() => { setInterval(() => 1); });\n`
  });
  assert.deepEqual(codes(scanTypescript(root)), []);
});

test("reports endless Angular subscriptions without teardown only", async (context) => {
  const root = await project(context, {
    "clock.component.ts": `import { Component } from "@angular/core";
import { interval, take } from "rxjs";

@Component({ selector: "x-clock", template: "" })
export class ClockComponent {
  leak() { interval(1000).subscribe(); }
  bounded() { interval(1000).pipe(take(1)).subscribe(); }
}

@Component({ selector: "x-kept", template: "" })
export class KeptComponent {
  private subscription = interval(1000).subscribe();
  ngOnDestroy() { this.subscription.unsubscribe(); }
}

export class Service { start() { interval(1000).subscribe(); } }
`
  });
  const report = scanTypescript(root);
  assert.deepEqual(codes(report), ["TS-201"]);
  assert.equal(report.anomalies[0]?.evidence.component, "ClockComponent");
});

const IMPACT = {
  "package.json": `{ "name": "root" }`,
  "packages/core/package.json": `{ "name": "@demo/core", "types": "./dist/index.d.ts" }`,
  "packages/core/src/index.ts": `export class Store {\n  save(value: string): string { return value; }\n}\nexport function format(value: string) { return value; }\n`,
  "packages/app/package.json": `{ "name": "@demo/app" }`,
  "packages/app/src/use.ts": `import { Store, format } from "@demo/core";\nexport function run() {\n  return new Store().save(format("x"));\n}\n`,
  "packages/app/test/use.test.ts": `import { run } from "../src/use.js";\nrun();\n`
};

test("traces impact across workspace packages to callers and tests", async (context) => {
  const root = await project(context, IMPACT);
  const impact = impactTypescript(root, "packages/core/src/index.ts", "Store.save");
  assert.deepEqual(impact.callers, ["packages/app/src/use.ts#run"]);
  assert.deepEqual(impact.tests, ["packages/app/test/use.test.ts"]);
  assert.deepEqual(impact.editBoundary.map((item) => `${item.file}:${item.startLine}-${item.endLine}`), ["packages/app/src/use.ts:2-4", "packages/core/src/index.ts:2-2"]);
  assert.equal(symbolAt(root, path.join(root, "packages/core/src/index.ts"), 2), "Store.save");
  assert.throws(() => impactTypescript(root, "packages/core/src/index.ts", "missing"), /TSX_SYMBOL.*Store, format/);
  assert.throws(() => impactTypescript(root, "../outside.ts", "x"), /TSX_FILE/);
});

test("maps packages, exports, and symbols deterministically", async (context) => {
  const root = await project(context, { ...IMPACT, "node_modules/x/index.ts": "export const hidden = 1;\n" });
  const map = mapTypescript(root) as { totals: { files: number; tests: number }; files: Array<{ file: string; exports: string[]; imports: string[] }> };
  assert.deepEqual(map.totals, { files: 3, matched: 3, returned: 3, tests: 1 });
  const core = map.files.find((item) => item.file === "packages/core/src/index.ts");
  assert.deepEqual(core?.exports, ["Store", "format"]);
  assert.deepEqual(map.files.find((item) => item.file === "packages/app/src/use.ts")?.imports, ["packages/core/src/index.ts"]);
  const { scannedAt: first, ...left } = scanTypescript(root);
  const { scannedAt: second, ...right } = scanTypescript(root);
  assert.deepEqual(left, right);
});

const VERBATIM = { "tsconfig.json": `{ "compilerOptions": { "verbatimModuleSyntax": true, "jsxFactory": "h", "jsx": "react" } }` };

test("never marks an import as type-only when it is needed at run time", async (context) => {
  const root = await project(context, {
    ...VERBATIM,
    "a.ts": `import { make } from "./b.js";\nexport const s = make<string>;\nexport const other = () => 1;\n`,
    "b.ts": `import { other } from "./a.js";\nexport const make = <T>(value?: T) => [other, value];\n`,
    "h.ts": `import { view } from "./v.js";\nexport const h = (tag: string) => [tag, view];\n`,
    "v.tsx": `import { h } from "./h.js";\nexport const view = () => <div />;\n`,
    "widget.ts": `import { use } from "./host.js";\nexport class Widget { run() { return use; } }\nglobalThis.console.log("registered");\n`,
    "host.ts": `import { Widget } from "./widget.js";\nexport const use = (widget?: Widget) => widget;\n`
  });
  const report = scanTypescript(root);
  assert.deepEqual(codes(report), ["TS-001", "TS-001", "TS-001"]);
  assert.equal((await healTypescript(root)).status, "no_change");
});

test("accepts a repair that only shrinks a cycle", async (context) => {
  const root = await project(context, {
    ...VERBATIM,
    "a.ts": `import { b } from "./b.js";\nimport { render } from "./c.js";\nexport class A { run() { return [b, render]; } }\n`,
    "b.ts": `import { A } from "./a.js";\nexport const b = () => new A();\n`,
    "c.ts": `import { A } from "./a.js";\nexport const render = (a: A) => a;\n`
  });
  const healed = await healTypescript(root);
  assert.equal(healed.status, "applied", healed.reason);
  assert.deepEqual(healed.after.anomalies.map((item) => item.evidence.members), [["a.ts", "b.ts"]]);
});

test("leaves shared handlers and async or typed effects unrepaired", async (context) => {
  const root = await project(context, {
    "hooks.ts": `import { useEffect } from "react";
function onKey() {}
export function useShared() { useEffect(() => { window.addEventListener("keydown", onKey); }, []); }
export function useAsync() { useEffect(async () => { const id = setInterval(onKey, 5); }, []); }
export function useTyped() { useEffect((): void => { const id = setInterval(onKey, 5); }, []); }
`
  });
  assert.deepEqual(codes(scanTypescript(root)), ["TS-101", "TS-101", "TS-101"]);
  assert.equal((await healTypescript(root)).status, "no_change");
});

test("resolves dual builds, app tsconfig aliases, and nested folders named like output", async (context) => {
  const root = await project(context, {
    "packages/lib/package.json": `{ "name": "lib", "exports": { ".": { "import": "./dist/esm/index.js" }, "./*": null, "./*.js": "./dist/esm/*.js" } }`,
    "packages/lib/src/index.ts": `export const value = 1;\n`,
    "app/package.json": `{ "name": "app" }`,
    "app/tsconfig.json": `{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }`,
    "app/tsconfig.app.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
    "app/src/features/build/use.ts": `import { value } from "lib";\nimport { local } from "@/local";\nimport { value as again } from "lib/index.js";\nexport const total = value + local + again;\n`,
    "app/src/local.ts": `export const local = 1;\n`
  });
  assert.deepEqual(codes(scanTypescript(root)), []);
  assert.deepEqual(impactTypescript(root, "packages/lib/src/index.ts", "value").dependentFiles, ["app/src/features/build/use.ts"]);
  assert.deepEqual(impactTypescript(root, "app/src/local.ts", "local").dependentFiles, ["app/src/features/build/use.ts"]);
});

test("survives long expressions and does not treat type re-exports or default bodies as changes", async (context) => {
  const root = await project(context, {
    "package.json": `{ "name": "lib", "main": "./src/index.ts" }`,
    "src/index.ts": `export default { run() { return 1; } };\nexport const long = ${Array(3000).fill('"a"').join(" + ")};\n`,
    "src/user.ts": `import { User } from "./types.js";\nexport { User };\nexport const name = "x";\n`,
    "src/types.ts": `import { name } from "./user.js";\nexport interface User { id: typeof name }\nexport const copy = name;\n`
  });
  const base = scanTypescript(root);
  assert.deepEqual(codes(base), []);
  await writeFile(path.join(root, "src/index.ts"), `export default { run() { return 2; } };\nexport const long = "a" + "b";\n`, "utf8");
  assert.deepEqual(diffReports(base, scanTypescript(root)).apiDrift.changed, []);
});

test("keeps imports whose removal would change what runs when modules load", async (context) => {
  const root = await project(context, {
    ...VERBATIM,
    "a.ts": `import { B } from "./b.js";\nexport class A { take(b: B): void {} }\n`,
    "b.ts": `import { C } from "./c.js";\nexport class B extends C {}\n`,
    "c.ts": `import { B } from "./b.js";\nimport { A } from "./a.js";\nexport class C { make(): B { return new B(); } a(): A { return new A(); } }\n`,
    "d.ts": `import { E } from "./e.js";\nexport const use = (e?: E) => e;\n`,
    "e.ts": `import { use } from "./d.js";\nexport class E { run() { return use; } }\nexport const { x = String(1) }: any = "";\n`
  });
  assert.equal((await healTypescript(root, { dryRun: true })).status, "no_change");
});

test("does not release callbacks shared through useCallback or flag default interface exports", async (context) => {
  const root = await project(context, {
    "hooks.ts": `import { useCallback, useEffect } from "react";
export function useResize(shared: () => void) {
  const handler = useCallback(shared, []);
  useEffect(() => { window.addEventListener("resize", handler); }, [handler]);
}
`,
    "a.ts": `import { User } from "./b.js";\nexport default User;\nexport const name = 1;\n`,
    "b.ts": `import { name } from "./a.js";\nexport interface User { id: number }\nexport const copy = name;\n`
  });
  assert.deepEqual(codes(scanTypescript(root)), ["TS-101"]);
  assert.equal((await healTypescript(root)).status, "no_change");
});

test("reports syntax errors and never edits that file", async (context) => {
  const root = await project(context, { "broken.ts": "export const = ;\n" });
  assert.deepEqual(codes(scanTypescript(root)), ["TS-000"]);
  assert.equal((await healTypescript(root)).status, "no_change");
});
