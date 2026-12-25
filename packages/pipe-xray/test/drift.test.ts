import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compareWorkflows, fixDrift, restoreDriftFix } from "../src/drift.js";

const majority = (name: string): string => `name: Publish ${name}
on:
  push:
    tags: ['${name}-v*']
jobs:
  publish:
    runs-on: windows-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
          token: \${{ secrets.NPM_TOKEN }}
      - run: npm ci
`;

const outlier = `name: Publish c
on:
  push:
    tags: ['c-v*']
jobs:
  publish:
    runs-on: ubuntu-latest   # runner differs on purpose
    # keep this comment
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4 # pin later
        with:
          node-version: '22'
          cache: \${{ matrix.cache }}
          token: plain-token
      - run: echo "\${{ github.sha }}"
`;

const TIMEOUT = "jobs.publish.timeout-minutes";
const NODE = "jobs.publish.steps[actions/setup-node].with.node-version";
const RUNNER = "jobs.publish.runs-on";
const CACHE = "jobs.publish.steps[actions/setup-node].with.cache";
const TOKEN = "jobs.publish.steps[actions/setup-node].with.token";

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "pipe-xray-drift-"));
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(root, ".github", "workflows", name), content, "utf8");
  return root;
}

test("lists sibling workflow drift against a reproducible majority baseline", async () => {
  const root = await workspace({ "publish-a.yml": majority("a"), "publish-b.yml": majority("b"), "publish-c.yml": outlier, "ci.yml": "on: push\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n" });
  try {
    const report = await compareWorkflows({ workspaceRoot: root, pattern: "publish-*.yml" });
    assert.deepEqual(await compareWorkflows({ workspaceRoot: root, pattern: "publish-*.yml" }), report);
    assert.deepEqual(report.files.map((file) => file.path), [".github/workflows/publish-a.yml", ".github/workflows/publish-b.yml", ".github/workflows/publish-c.yml"]);
    const byKey = new Map(report.settings.map((setting) => [setting.settingKey, setting]));
    assert.deepEqual([...byKey.keys()], [RUNNER, CACHE, NODE, TOKEN, TIMEOUT].sort());
    for (const setting of report.settings) {
      assert.equal(setting.baselineBasis, "majority");
      assert.equal(setting.deviations.length, 1);
      assert.equal(setting.deviations[0]!.file, ".github/workflows/publish-c.yml");
    }
    assert.deepEqual(byKey.get(TIMEOUT)!.deviations[0], { file: ".github/workflows/publish-c.yml", kind: "missing", current: null, line: undefined, fixable: true });
    assert.equal(byKey.get(NODE)!.baseline, 24);
    assert.equal(byKey.get(NODE)!.deviations[0]!.fixable, true);
    assert.equal(byKey.get(RUNNER)!.deviations[0]!.blockedBy, "runner");
    assert.equal(byKey.get(CACHE)!.deviations[0]!.blockedBy, "expression");
    assert.equal(byKey.get(TOKEN)!.deviations[0]!.blockedBy, "secret");
    assert.deepEqual([byKey.get(TOKEN)!.baseline, byKey.get(TOKEN)!.deviations[0]!.current], ["[redacted]", "[redacted]"]);
    assert.deepEqual(report.summary, { fileCount: 3, driftSettingCount: 5, deviationCount: 5, fixableCount: 2, blockedCount: 3 });

    const pinned = await compareWorkflows({ workspaceRoot: root, pattern: "publish-*.yml", baselinePath: ".github/workflows/publish-c.yml" });
    assert.equal(pinned.settings.find((setting) => setting.settingKey === NODE)!.baseline, "22");
    assert.equal(pinned.settings.find((setting) => setting.settingKey === TIMEOUT)!.deviations[0]!.blockedBy, "not-in-baseline");

    await writeFile(path.join(root, ".github", "workflows", "publish-c.yml"), outlier.replace("runs-on: ubuntu-latest ", "continue-on-error: true\n    runs-on: ubuntu-latest "), "utf8");
    const minority = (await compareWorkflows({ workspaceRoot: root, pattern: "publish-*.yml" })).settings.find((setting) => setting.settingKey === "jobs.publish.continue-on-error")!;
    assert.deepEqual([minority.baseline, minority.baselineBasis, minority.agreeing], [null, "majority", 2]);
    assert.deepEqual(minority.deviations.map((deviation) => [deviation.kind, deviation.blockedBy]), [["extra", "not-in-baseline"]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fixes only allowed scalar values, keeps every other byte, and restores from the snapshot", async () => {
  const root = await workspace({ "publish-a.yml": majority("a"), "publish-b.yml": majority("b"), "publish-c.yml": outlier });
  const target = path.join(root, ".github", "workflows", "publish-c.yml");
  try {
    const request = { workspaceRoot: root, settings: [TIMEOUT, NODE, RUNNER, TOKEN] };
    const plan = await fixDrift(request);
    assert.equal(plan.status, "planned");
    assert.equal(await readFile(target, "utf8"), outlier);
    assert.deepEqual((plan.skipped as { settingKey: string; blockedBy: string }[]).map((item) => [item.settingKey, item.blockedBy]), [[RUNNER, "runner"], [TOKEN, "secret"]]);

    await assert.rejects(fixDrift({ ...request, apply: true }), /expectedPlanId/);
    await assert.rejects(fixDrift({ ...request, apply: true, expectedPlanId: "stale" }), /expectedPlanId/);
    await assert.rejects(fixDrift({ workspaceRoot: root, settings: ["jobs.publish.name"] }), /not a drifting setting/);
    assert.equal(await readFile(target, "utf8"), outlier);

    const applied = await fixDrift({ ...request, apply: true, expectedPlanId: String(plan.planId) });
    assert.equal(applied.status, "applied");
    assert.equal(
      await readFile(target, "utf8"),
      outlier
        .replace("runs-on: ubuntu-latest   # runner differs on purpose\n", "runs-on: ubuntu-latest   # runner differs on purpose\n    timeout-minutes: 20\n")
        .replace("node-version: '22'", "node-version: 24")
    );
    assert.equal(await readFile(path.join(root, ".github", "workflows", "publish-a.yml"), "utf8"), majority("a"));
    const after = await compareWorkflows({ workspaceRoot: root });
    assert.deepEqual(after.settings.map((setting) => setting.settingKey), [RUNNER, CACHE, TOKEN].sort());

    await writeFile(target, `${await readFile(target, "utf8")}# later edit\n`, "utf8");
    await assert.rejects(restoreDriftFix({ workspaceRoot: root, snapshotId: String(applied.snapshotId) }), /changed after the fix/);
    await writeFile(target, (await readFile(target, "utf8")).replace("# later edit\n", ""), "utf8");
    const restored = await restoreDriftFix({ workspaceRoot: root, snapshotId: String(applied.snapshotId) });
    assert.equal(restored.status, "restored");
    assert.equal(await readFile(target, "utf8"), outlier);
    await assert.rejects(restoreDriftFix({ workspaceRoot: root, snapshotId: "../outside" }), /snapshotId/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rolls every workflow back when the full-group rescan regresses", async () => {
  const old = (name: string): string => `name: ${name}\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - uses: actions/checkout@v3\r\n`;
  const current = old("z").replace("@v3", "@v4");
  const root = await workspace({ "x.yml": old("x"), "y.yml": old("y"), "z.yml": current });
  try {
    const request = { workspaceRoot: root, settings: ["jobs.build.steps[actions/checkout].uses"] };
    const plan = await fixDrift(request);
    const result = await fixDrift({ ...request, apply: true, expectedPlanId: String(plan.planId) });
    assert.equal(result.status, "rolled_back");
    assert.deepEqual((result.regressions as { file: string; code: string }[]).map((item) => [item.file, item.code]), [[".github/workflows/z.yml", "PIPEX-OPS-001"]]);
    assert.equal(await readFile(path.join(root, ".github", "workflows", "z.yml"), "utf8"), current);
    assert.deepEqual(await readdir(path.join(root, ".xray", "pipe-xray", "snapshots")), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("never edits files with aliases or values that cannot round-trip, and rejects non-UTF-8 workflows", async () => {
  const job = (timeout: string, extra = ""): string => `on: push\njobs:\n  build: &job\n    runs-on: ubuntu-latest\n    timeout-minutes: ${timeout}\n    steps:\n      - uses: owner/tool@0123456789012345678901234567890123456789\n        with:\n          ratio: 3.10\n          labels: [a, b]\n          signing-passphrase: hunter2\n${extra}`;
  const plain = (timeout: string): string => job(timeout).replace(" &job", "");
  const aliased = job("10", "  test: *job\n");
  const legacy = Buffer.concat([Buffer.from("# "), Buffer.from([0x93, 0xfa, 0x96, 0x7b]), Buffer.from(`\n${plain("10")}`)]);
  const root = await workspace({ "a.yml": plain("20"), "b.yml": plain("20"), "c.yml": plain("20").replace("3.10", "3.1").replace("hunter2", "hunter3"), "d.yml": aliased });
  const legacyPath = path.join(root, ".github", "workflows", "e.yml");
  try {
    const report = await compareWorkflows({ workspaceRoot: root });
    const timeout = report.settings.find((setting) => setting.settingKey === "jobs.build.timeout-minutes")!;
    assert.deepEqual(timeout.deviations.map((deviation) => [deviation.file, deviation.blockedBy]), [[".github/workflows/d.yml", "yaml-alias"]]);
    const ratio = report.settings.find((setting) => setting.settingKey === "jobs.build.steps[owner/tool].with.ratio")!;
    assert.equal(ratio.baselineBasis, "none");
    assert.deepEqual([...new Set(ratio.deviations.map((deviation) => deviation.blockedBy))].sort(), ["no-majority-baseline", "unsupported-yaml-shape"]);
    assert.equal(report.settings.some((setting) => setting.settingKey.endsWith("with.labels")), false);
    assert.equal(report.summary.fixableCount, 0);
    assert.equal(JSON.stringify(report).includes("hunter"), false);
    const pinned = await compareWorkflows({ workspaceRoot: root, files: [".github/workflows/a.yml", ".github/workflows/b.yml"], baselinePath: ".github/workflows/a.yml" });
    assert.deepEqual(pinned.settings, []);
    const plan = await fixDrift({ workspaceRoot: root, settings: ["jobs.build.timeout-minutes"] });
    assert.equal(plan.status, "nothing_to_fix");
    assert.equal(await readFile(path.join(root, ".github", "workflows", "d.yml"), "utf8"), aliased);

    await writeFile(legacyPath, legacy);
    await assert.rejects(compareWorkflows({ workspaceRoot: root }), /e\.yml: the workflow is not valid UTF-8/);
    await assert.rejects(fixDrift({ workspaceRoot: root, settings: ["jobs.build.timeout-minutes"] }), /not valid UTF-8/);
    assert.ok((await readFile(legacyPath)).equals(legacy));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects workflow groups outside .github/workflows", async () => {
  const root = await workspace({ "a.yml": majority("a"), "b.yml": majority("b") });
  try {
    await writeFile(path.join(root, "outside.yml"), majority("o"), "utf8");
    await assert.rejects(compareWorkflows({ workspaceRoot: root, files: [".github/workflows/a.yml", "outside.yml"] }), /directly under \.github\/workflows/);
    await assert.rejects(compareWorkflows({ workspaceRoot: root, pattern: "../*.yml" }), /path separator/);
    await assert.rejects(compareWorkflows({ workspaceRoot: root, pattern: "a.yml" }), /at least 2 workflows/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
