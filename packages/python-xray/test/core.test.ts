import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { healPython } from "../src/heal.js";
import { runPythonImpact } from "../src/impact.js";
import { runPythonMap } from "../src/map.js";
import { scanPython } from "../src/scanner.js";
import { runPythonScaffold } from "../src/scaffold.js";

async function fixture(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "python-xray-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "tests"), { recursive: true });
  return root;
}

test("maps compact symbols, frameworks, and circular imports", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "src", "a.py"), [
    "from src.b import helper_b",
    "",
    "def entry_a(value: int) -> int:",
    "    return helper_b(value)",
    ""
  ].join("\n"), "utf8");
  await writeFile(path.join(root, "src", "b.py"), [
    "from src.a import entry_a",
    "import pydantic",
    "",
    "def helper_b(value: int) -> int:",
    "    return value + 1",
    ""
  ].join("\n"), "utf8");

  const result = await runPythonMap({ rootDir: root, includePrivate: false, format: "compact" });
  assert.equal(result.summary.files, 2);
  assert.ok(result.summary.frameworks.includes("pydantic"));
  assert.ok(result.summary.cycles.length > 0);
  assert.match(result.compactText, /def entry_a\(value: int\) -> int/);
});

test("traces callers and matching pytest targets with qualified names", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "src", "b.py"), "def helper_b(value: int) -> int:\n    return value + 1\n", "utf8");
  await writeFile(path.join(root, "src", "a.py"), "from src.b import helper_b\n\ndef entry_a(value: int) -> int:\n    return helper_b(value)\n", "utf8");
  await writeFile(path.join(root, "tests", "test_b.py"), "from src.b import helper_b\n\ndef test_helper_b() -> None:\n    assert helper_b(1) == 2\n", "utf8");

  const result = await runPythonImpact({ rootDir: root, symbol: "helper_b", maxDepth: 2 });
  assert.ok(result.callers.some((item) => item.file === "src/a.py" && item.caller === "entry_a"));
  assert.ok(result.callers.some((item) => item.file === "tests/test_b.py"));
  assert.deepEqual(result.relatedTests, ["tests/test_b.py"]);
});

test("scans all PY-001 through PY-008 rule families without changing source", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "bad.py");
  const source = [
    "from typing import Any, cast",
    "from sqlalchemy.orm import Session",
    "import requests",
    "import time",
    "",
    "def hidden(items=[]):",
    "    session = Session()",
    "    value: Any = cast(Any, 1)  # type: ignore",
    "    try:",
    "        import helper",
    "        with open(\"data.txt\", \"r\") as stream:",
    "            return requests.get(\"https://example.invalid\").text + stream.read()",
    "    except Exception:",
    "        pass",
    "",
    "async def slow():",
    "    time.sleep(1)",
    ""
  ].concat(Array.from({ length: 390 }, (_, index) => `# filler ${index}`)).join("\n");
  await writeFile(target, source, "utf8");

  const result = await scanPython(target);
  assert.equal(await readFile(target, "utf8"), source);
  const codes = new Set(result.anomalies.map((item) => item.code));
  for (let index = 1; index <= 8; index += 1) {
    assert.ok(codes.has(`PY-${String(index).padStart(3, "0")}`), `missing PY-${index}`);
  }
});

test("heals safe chained fixes, preserves blockers, and is idempotent", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "worker.py");
  await writeFile(target, [
    "# 日本語コメント",
    "import time",
    "",
    "async def poll():",
    "    time.sleep(0.1)",
    "    with open(\"data.txt\", \"r\") as stream:",
    "        return stream.read()",
    "",
    "def blocked():",
    "    try:",
    "        raise RuntimeError(\"failure\")",
    "    except Exception:",
    "        pass",
    ""
  ].join("\n"), "utf8");

  const first = await healPython(target, { maxRounds: 3 });
  assert.equal(first.rolledBack, false);
  assert.equal(first.converged, false);
  assert.ok(first.totalApplied > 0);
  assert.ok(first.after.anomalies.some((item) => item.code === "PY-001"));
  const healed = await readFile(target, "utf8");
  assert.match(healed, /^# 日本語コメント/m);
  assert.match(healed, /import asyncio/);
  assert.match(healed, /await asyncio\.sleep\(0\.1\)/);
  assert.match(healed, /encoding="utf-8"/);

  const second = await healPython(target, { maxRounds: 3 });
  assert.equal(second.totalApplied, 0);
  assert.equal(await readFile(target, "utf8"), healed);
});

test("repairs only real async calls without invalidating Python source", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "safe_heal.py");
  const original = [
    "\ufeff#!/usr/bin/env python3",
    "# module comment",
    '"""module docstring"""',
    "from __future__ import annotations",
    "import asyncio as aio",
    "from asyncio import sleep",
    "import time",
    "",
    "async def worker():",
    '    text = "time.sleep(1)"',
    "    # time.sleep(2)",
    "    sync_lambda = lambda: time.sleep(3)",
    "",
    "    def nested_sync():",
    "        time.sleep(4)",
    "",
    "    time.sleep(5)",
    ""
  ].join("\n");
  await writeFile(target, original, "utf8");

  const result = await healPython(target, { maxRounds: 1 });
  const healed = await readFile(target, "utf8");
  assert.equal(result.rolledBack, false);
  assert.match(healed, /^\ufeff#!\/usr\/bin\/env python3/);
  assert.match(healed, /from __future__ import annotations\nimport asyncio\nimport asyncio as aio\nfrom asyncio import sleep\nimport time/);
  assert.match(healed, /text = "time\.sleep\(1\)"/);
  assert.match(healed, /# time\.sleep\(2\)/);
  assert.match(healed, /sync_lambda = lambda: time\.sleep\(3\)/);
  assert.match(healed, /def nested_sync\(\):\n        time\.sleep\(4\)/);
  assert.match(healed, /    await asyncio\.sleep\(5\)/);
  execFileSync("python", ["-c", "import pathlib,sys; compile(pathlib.Path(sys.argv[1]).read_bytes(), sys.argv[1], 'exec')", target]);
});

test("inserts encoding inside nested open calls without altering the outer call", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "nested.py");
  await writeFile(target, "def read_text():\n    return consume(open(\"data.txt\", \"r\").read())\n", "utf8");
  const result = await healPython(target, { maxRounds: 2 });
  const healed = await readFile(target, "utf8");
  assert.equal(result.converged, true);
  assert.match(healed, /consume\(open\("data\.txt", "r", encoding="utf-8"\)\.read\(\)\)/);
  assert.doesNotMatch(healed, /\.read\(\), encoding=/);
});

test("honors rule-specific ignores around type escape hatches", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "ignored.py");
  await writeFile(target, "from typing import cast\n\ndef value() -> int:\n    return cast(int, \"1\")  # python-xray:ignore PY-003\n", "utf8");
  const result = await scanPython(target);
  assert.equal(result.anomalies.filter((item) => item.code === "PY-003").length, 0);
});

test("rolls back an unexpected auto-fixable regression", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "regression.py");
  const original = "import time\n\nasync def poll():\n    time.sleep(0.1)\n";
  await writeFile(target, original, "utf8");
  let calls = 0;
  const result = await healPython(target, { maxRounds: 3 }, {
    async scan(scanTarget) {
      calls += 1;
      const current = await scanPython(scanTarget);
      if (calls !== 2) return current;
      const sourceAnomaly = current.anomalies.find((item) => item.suggestedPatches?.length) ?? current.anomalies[0];
      assert.ok(sourceAnomaly);
      const regression = {
        ...sourceAnomaly,
        id: "unexpected-regression",
        code: "PY-005",
        message: "Injected auto-fixable regression",
        evidence: { file: "regression.py", pattern: "injected" }
      };
      return {
        ...current,
        summary: { ...current.summary, errorCount: current.summary.errorCount + 1 },
        anomalies: [...current.anomalies, regression]
      };
    }
  });
  assert.equal(result.rolledBack, true);
  assert.equal(result.totalApplied, 0);
  assert.equal(await readFile(target, "utf8"), original);
});

test("restores the snapshot when verification scan throws", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "failure.py");
  const original = "import time\n\nasync def poll():\n    time.sleep(0.1)\n";
  await writeFile(target, original, "utf8");
  let calls = 0;
  const result = await healPython(target, { maxRounds: 3 }, {
    async scan(scanTarget) {
      calls += 1;
      if (calls === 2) throw new Error("injected rescan failure");
      return scanPython(scanTarget);
    }
  });
  assert.equal(result.rolledBack, true);
  assert.equal(result.totalApplied, 0);
  assert.equal(await readFile(target, "utf8"), original);
});

test("scaffolds strict Pydantic v2 models in preview and explicit write modes", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "src", "api.py"), "from fastapi import APIRouter\nrouter = APIRouter()\n", "utf8");
  const preview = await runPythonScaffold({ rootDir: root, kind: "model", name: "OrderInvoice", dryRun: true });
  assert.equal(preview.written, false);
  assert.equal(preview.suggestedPath, "src/models/order_invoice.py");
  assert.match(preview.code, /ConfigDict\(strict=True, extra="forbid"\)/);
  assert.match(preview.code, /Field\(default_factory=list\)/);
  assert.doesNotMatch(preview.code, /@validator/);

  const written = await runPythonScaffold({ rootDir: root, kind: "model", name: "OrderInvoice", dryRun: false });
  assert.equal(written.written, true);
  assert.equal(await readFile(path.join(root, written.suggestedPath), "utf8"), preview.code);
});
