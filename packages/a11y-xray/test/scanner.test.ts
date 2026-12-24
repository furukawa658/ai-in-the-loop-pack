import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { selectTarget } from "../src/cdp.js";
import { repairHtml } from "../src/repair.js";
import { diffReports } from "../src/report.js";
import { scanHtml } from "../src/scanner.js";

const BROKEN = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, user-scalable=no, maximum-scale=1">
<title>t</title>
</head>
<body>
<img src="a.png">
<input type="text" aria-invalid="true">
<a href="/x"></a>
<a href="#nowhere">skip</a>
<div role="button">go</div>
<button tabindex="3" aria-describedby="missing">ok</button>
<p id="dup">1</p><p id="dup">2</p>
<script>document.title = ""; document.body.innerHTML = "";</script>
</body>
</html>
`;

let directory = "";
before(async () => { directory = await mkdtemp(path.join(os.tmpdir(), "a11yx-")); });
after(async () => { await rm(directory, { recursive: true, force: true }); });

async function fixture(name: string, content: string | Uint8Array): Promise<string> {
  const file = path.join(directory, name);
  await writeFile(file, content);
  return file;
}

test("reports axe and DOM findings with source locations without running page scripts", async () => {
  const report = await scanHtml(await fixture("broken.html", BROKEN));
  const codes = new Set(report.anomalies.map((item) => item.code));
  for (const code of [
    "A11Y-001", "A11Y-002", "A11Y-003", "A11Y-004", "A11Y-005",
    "A11Y-AXE-image-alt", "A11Y-AXE-label", "A11Y-AXE-link-name", "A11Y-AXE-html-has-lang", "A11Y-AXE-meta-viewport", "A11Y-AXE-tabindex"
  ]) assert.ok(codes.has(code), `missing ${code}: ${[...codes].join(", ")}`);
  assert.equal(report.mode, "static");
  assert.equal(report.anomalies.find((item) => item.code === "A11Y-AXE-image-alt")?.location?.line, 9);
  assert.equal(new Set(report.anomalies.map((item) => item.id)).size, report.anomalies.length);
  assert.ok(report.boundaries.some((item) => item.includes("WCAG")));
});

test("does not report document rules for fragments or valid relationships", async () => {
  const report = await scanHtml(await fixture("fragment.html", `<label for="n">Name</label><input id="n"><a href="#n">jump</a><div role="button" tabindex="0">go</div>`));
  assert.deepEqual(report.anomalies.filter((item) => item.severity !== "info").map((item) => item.code), []);
});

for (const [label, newline, bom] of [["LF", "\n", ""], ["CRLF with BOM", "\r\n", "\uFEFF"]] as const) {
  test(`repairs only zoom restriction and supplied lang (${label})`, async () => {
    const source = bom + BROKEN.replaceAll("\n", newline);
    const file = await fixture(`repair-${label.slice(0, 2)}.html`, source);
    const preview = await repairHtml(file, { lang: "ja", dryRun: true });
    assert.equal(preview.status, "preview");
    assert.equal(await readFile(file, "utf8"), source);

    const result = await repairHtml(file, { lang: "ja" });
    assert.equal(result.status, "applied", result.reason);
    const expected = source
      .replace("<html>", `<html lang="ja">`)
      .replace(`content="width=device-width, user-scalable=no, maximum-scale=1"`, `content="width=device-width"`);
    assert.equal(await readFile(file, "utf8"), expected);
    assert.equal(result.diff?.regressed.length, 0);
    assert.equal((await repairHtml(file, { lang: "ja" })).status, "no_change");
  });
}

test("stops on stale hash, invalid lang, non-UTF-8, and unsupported files", async () => {
  const file = await fixture("stale.html", BROKEN);
  await assert.rejects(repairHtml(file, { expectedHash: "0".repeat(64) }), /A11YX_STALE_SOURCE/);
  await assert.rejects(repairHtml(file, { lang: `ja" onload="x` }), /A11YX_INVALID_LANG/);
  await assert.rejects(scanHtml(await fixture("sjis.html", new Uint8Array([0x3c, 0x70, 0x3e, 0x82, 0xa0]))), /A11YX_ENCODING/);
  await assert.rejects(scanHtml(await fixture("a.txt", "x")), /A11YX_UNSUPPORTED_FILE/);
  assert.equal((await readdir(directory)).some((name) => name.endsWith(".tmp")), false);
});

test("classifies diffs and refuses mismatched profiles", async () => {
  const page = (body: string): string => `<!doctype html><html lang="en"><head><title>t</title></head><body><main>${body}</main></body></html>`;
  const file = await fixture("diff.html", page(`<img src="a.png">`));
  const base = await scanHtml(file);
  await writeFile(file, page(`<img src="a.png" alt="chart"><a href="/x"></a>`));
  const diff = diffReports(base, await scanHtml(file));
  assert.deepEqual(diff.resolved.map((item) => item.code), ["A11Y-AXE-image-alt"]);
  assert.deepEqual(diff.regressed.map((item) => item.code), ["A11Y-AXE-link-name"]);
  assert.equal(diff.rollbackRecommended, true);
  const strict = await scanHtml(file, { bestPractice: true });
  assert.throws(() => diffReports(base, strict), /A11YX_PROFILE_MISMATCH/);
});

test("static scan never fetches resources named by the page", async () => {
  let requests = 0;
  const server = createServer((_request, response) => { requests += 1; response.end(""); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.css`;
    await scanHtml(await fixture("remote.html", `<!doctype html><html lang="en"><head><title>t</title><style>@import url("${url}");</style><link rel="stylesheet" href="${url}"></head><body><iframe title="f" src="${url}"></iframe><img src="${url}" alt="a"></body></html>`));
    assert.equal(requests, 0);
  } finally {
    server.close();
  }
});

test("keeps unchanged findings persisted when selectors shift", async () => {
  const page = (body: string): string => `<!doctype html><html lang="en"><head><title>t</title></head><body><main>${body}</main></body></html>`;
  const file = await fixture("shift.html", page(`<img src="a.png"><img src="b.png"><a href="/x"></a>`));
  const base = await scanHtml(file);
  await writeFile(file, page(`<div></div><img src="b.png"><a href="/y">y</a><a href="/x"></a>`));
  const diff = diffReports(base, await scanHtml(file));
  assert.deepEqual(diff.regressed, []);
  assert.deepEqual(diff.resolved.map((item) => item.evidence.element), [`<img src="a.png">`]);
  assert.equal(diff.rollbackRecommended, false);
});

test("repairs a viewport with a single restriction and tolerates unusual ids and form control names", async () => {
  for (const content of ["user-scalable=no", "maximum-scale=1", "maximum-scale=yes"]) {
    const file = await fixture("viewport.html", `<!doctype html><html lang="en"><head><title>t</title><meta name="viewport" content="${content}"></head><body></body></html>`);
    const result = await repairHtml(file);
    assert.equal(result.status, "applied", `${content}: ${result.reason}`);
  }
  const odd = await scanHtml(await fixture("odd.html", `<div id="a&#10;b"><div role="button">x</div></div><form id="f"><input name="children" aria-label="c" aria-invalid=""><div role="button">y</div><div role="button">z</div></form><a href="#:~:text=x">t</a>`));
  const targets = odd.anomalies.filter((item) => item.code === "A11Y-004").map((item) => item.targetIds[0]!);
  assert.deepEqual(targets.slice(1), ["#f > div:nth-of-type(1)", "#f > div:nth-of-type(2)"]);
  assert.equal(odd.anomalies.some((item) => item.code === "A11Y-003" || item.code === "A11Y-005"), false);
  const shadowed = await scanHtml(await fixture("shadowed.html", `<div id="-"><form role="button"><input name="matches" aria-label="m"><input name="closest" aria-label="c"><input name="hasAttribute" aria-label="h"></form></div>`));
  assert.ok(shadowed.anomalies.some((item) => item.code === "A11Y-004"));
});

test("probe targets are limited to a single local page", () => {
  const page = (url: string) => ({ type: "page", url, webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/1" });
  assert.equal(selectTarget([page("https://example.com/"), page("http://localhost:4200/")]).url, "http://localhost:4200/");
  assert.throws(() => selectTarget([page("https://example.com/localhost")]), /A11YX_NO_TARGET/);
  assert.throws(() => selectTarget([page("http://localhost:1/a"), page("http://localhost:1/b")]), /A11YX_AMBIGUOUS_TARGET/);
  assert.throws(() => selectTarget([{ ...page("http://localhost:1/"), webSocketDebuggerUrl: "ws://example.com/x" }]), /A11YX_NO_TARGET/);
});
