import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { extractBrandFromPptx, type BrandCandidate, type BrandExtraction, type BrandField } from "../src/brand-extract.js";
import { validateSlidexConfig } from "../src/config.js";
import { brandReportPath, runInitCommand } from "../src/init.js";
import { scanPptx } from "../src/scanner.js";
import { createBrandDeck, textShape, xfrm, type BrandDeckOptions } from "./brand-fixture.js";
import { createFixturePptx } from "./fixture.js";

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "slidex-brand-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function extract(directory: string, options: BrandDeckOptions = {}): Promise<BrandExtraction> {
  const deck = await createBrandDeck(path.join(directory, "brand.pptx"), options);
  return extractBrandFromPptx(await readFile(deck));
}

function find(extraction: BrandExtraction, field: BrandField, value: string | number): BrandCandidate {
  const found = extraction.candidates.find((entry) => entry.field === field && entry.value === value);
  assert.ok(found, `missing ${field} ${value}`);
  return found;
}

test("confirms only declared and used values and reports slide and shape evidence", () => withDirectory(async (directory) => {
  const extraction = await extract(directory);

  assert.deepEqual(extraction.config, {
    version: 1,
    typography: {
      allowedFontFamilies: ["Brand Head", "Brand Body"],
      minTitleFontSizePt: 32
    },
    palette: { allowedHex: ["#000000", "#0055AA"] },
    layout: { safeMargin: { left: 0.05, right: 0.05, top: 0.06, bottom: 0.07 } }
  });
  validateSlidexConfig(extraction.config);
  assert.equal(extraction.needsReview, true);
  assert.deepEqual(extraction.unconfirmedFields, ["typography.minBodyFontSizePt"]);

  const bodyFont = find(extraction, "typography.allowedFontFamilies", "Brand Body");
  assert.ok(bodyFont.evidence.some((item) => item.slide === 1 && item.shapeId === "s1-sh3"));
  assert.ok(bodyFont.evidence.some((item) => item.origin === "theme"));

  const tableFont = find(extraction, "typography.allowedFontFamilies", "Table Font");
  assert.equal(tableFont.status, "needs-review");
  assert.deepEqual(tableFont.evidence.map((item) => item.shapeId), ["s1-sh5"]);

  assert.equal(find(extraction, "palette.allowedHex", "#FF0000").evidence[0]?.shapeId, "s1-sh4");
  const chartColor = find(extraction, "palette.allowedHex", "#123456");
  assert.equal(chartColor.status, "needs-review");
  assert.equal(chartColor.evidence[0]?.shapeId, "s1-sh6");
  assert.equal(chartColor.evidence[0]?.part, "ppt/charts/chart1.xml");
  assert.equal(find(extraction, "palette.allowedHex", "#00AA55").status, "needs-review");
  assert.equal(extraction.candidates.some((entry) => entry.value === "#0000FF"), false);

  assert.equal(find(extraction, "typography.minBodyFontSizePt", 18).status, "needs-review");
  assert.deepEqual(find(extraction, "typography.minBodyFontSizePt", 14).evidence.map((item) => item.shapeId), ["s1-sh4"]);
}));

test("asks for review when content breaks the master margins or themes disagree", () => withDirectory(async (directory) => {
  const outside = await extract(directory, { outsidePicture: true });
  const margin = outside.candidates.find((entry) => entry.field === "layout.safeMargin");
  assert.equal(margin?.status, "needs-review");
  assert.ok(margin?.evidence.some((item) => item.shapeId === "s1-sh7"));
  assert.equal(outside.config.layout, undefined);

  const themes = await extract(directory, { secondTheme: true });
  assert.equal(find(themes, "typography.allowedFontFamilies", "Brand Head").status, "confirmed");
  assert.equal(find(themes, "typography.allowedFontFamilies", "Brand Body").status, "needs-review");
  assert.equal(find(themes, "typography.allowedFontFamilies", "Other Body").status, "needs-review");
  assert.equal(find(themes, "palette.allowedHex", "#0055AA").status, "needs-review");
  assert.equal(find(themes, "palette.allowedHex", "#AA5500").status, "needs-review");
}));

test("resolves inherited sizes, autofit scale, and fonts before confirming", () => withDirectory(async (directory) => {
  const inherited = await extract(directory, {
    extraShapes: textShape(8, "Inherited", "", `<a:rPr sz="800"/>`, "tiny", `<p:ph type="body" idx="1"/>`)
  });
  assert.deepEqual(find(inherited, "typography.minBodyFontSizePt", 8).evidence.map((item) => item.shapeId), ["s1-sh8"]);

  const scaled = await extract(directory, {
    extraShapes: textShape(8, "Scaled", "", `<a:rPr/>`, "shrunk", `<p:ph type="body" idx="1"/>`)
      .replace("<a:bodyPr/>", `<a:bodyPr><a:normAutofit fontScale="50000"/></a:bodyPr>`)
  });
  assert.equal(find(scaled, "typography.minBodyFontSizePt", 10).status, "needs-review");

  const deck = await createBrandDeck(path.join(directory, "direct.pptx"));
  const files = unzipSync(await readFile(deck));
  files["ppt/slides/slide1.xml"] = strToU8(strFromU8(files["ppt/slides/slide1.xml"]!)
    .replace(/typeface="\+m[jn]-lt"/g, 'typeface="Meiryo UI"'));
  const direct = await extractBrandFromPptx(zipSync(files));
  assert.equal(find(direct, "typography.allowedFontFamilies", "Brand Head").status, "needs-review");
  assert.equal(find(direct, "typography.allowedFontFamilies", "Meiryo UI").status, "needs-review");
  // The note without an explicit font still resolves to the theme body font.
  assert.deepEqual(direct.config.typography?.allowedFontFamilies, ["Brand Body"]);
}));

test("ignores hidden shapes, overridden style colors, and subtitle names", () => withDirectory(async (directory) => {
  const styled = textShape(8, "Subtitle 2", xfrm(0.1, 0.8, 0.2, 0.08), `<a:rPr sz="1000"/>`, "note", "",
    `<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>`).replace("<a:t>", `<a:t xml:space="preserve">`)
    + textShape(9, "Hidden", xfrm(0.1, 0.9, 0.2, 0.02), `<a:rPr sz="600"/>`, "x", "",
      `<a:solidFill><a:schemeClr val="accent2"/></a:solidFill>`).replace('name="Hidden"', 'name="Hidden" hidden="1"')
    + `<p:sp><p:nvSpPr><p:cNvPr id="10" name="Styled"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0.4, 0.8, 0.1, 0.05)}<a:noFill/><a:ln><a:noFill/></a:ln></p:spPr><p:style><a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent2"/></a:fillRef></p:style></p:sp>`;
  const extraction = await extract(directory, { extraShapes: styled });
  assert.equal(find(extraction, "palette.allowedHex", "#00AA55").status, "needs-review");
  assert.deepEqual(find(extraction, "typography.minBodyFontSizePt", 10).evidence.map((item) => item.shapeId), ["s1-sh8"]);
  assert.equal(extraction.candidates.some((entry) => entry.value === 6), false);
}));

test("extracts from a template without slides", () => withDirectory(async (directory) => {
  const template = await extract(directory, { withoutSlides: true });
  assert.deepEqual(template.config.typography, {
    allowedFontFamilies: ["Brand Body"],
    minTitleFontSizePt: 32,
    minBodyFontSizePt: 18
  });
  assert.ok(find(template, "typography.allowedFontFamilies", "Brand Body").evidence
    .some((item) => item.origin === "layout" && item.shapeId === "sh2"));
  assert.ok(find(template, "typography.minBodyFontSizePt", 18).evidence.some((item) => item.shapeId === "sh3"));
  assert.ok(template.config.layout?.safeMargin);
}));

test("does not fill values that a deck does not declare", () => withDirectory(async (directory) => {
  const deck = await createFixturePptx(path.join(directory, "plain.pptx"));
  const extraction = await extractBrandFromPptx(await readFile(deck));
  assert.deepEqual(extraction.config, { version: 1 });
  assert.equal(extraction.unconfirmedFields.length, 5);
  assert.ok(extraction.candidates.every((entry) => entry.status === "needs-review"));
}));

test("writes a config and evidence report without changing the source deck", () => withDirectory(async (directory) => {
  const deck = await createBrandDeck(path.join(directory, "brand.pptx"));
  const hash = async () => createHash("sha256").update(await readFile(deck)).digest("hex");
  const before = await hash();
  const output = path.join(directory, "slidex.config.json");

  const result = await runInitCommand({ fromPptx: deck, outPath: output });
  assert.equal(await hash(), before);
  assert.equal(result.reportPath, brandReportPath(output));
  const report = JSON.parse(await readFile(result.reportPath!, "utf8"));
  assert.equal(report.sourceHash, before);
  assert.equal(report.candidates.length, result.report!.candidates.length);
  validateSlidexConfig(JSON.parse(await readFile(output, "utf8")));

  const scan = await scanPptx(deck);
  assert.equal(scan.configPath, output);
  assert.deepEqual(scan.safeMargin, result.config.layout?.safeMargin);
  assert.equal(scan.anomalies.some((anomaly) => anomaly.code === "FONT_FAMILY_NOT_ALLOWED"
    && String(anomaly.evidence.actualFontFamily).startsWith("+")), false);

  await rm(output);
  await assert.rejects(runInitCommand({ fromPptx: deck, outPath: output }), /SLIDEX_INIT_EXISTS/);
  await assert.rejects(runInitCommand({ fromPptx: deck, outPath: deck, force: true }), /SLIDEX_INIT_INVALID_OUTPUT/);
  assert.equal(await hash(), before);
}));

test("scans with the margin from the config and rejects partial margins", () => withDirectory(async (directory) => {
  const deck = await createFixturePptx(path.join(directory, "plain.pptx"));
  const margins = async () => (await scanPptx(deck)).anomalies.filter((anomaly) => anomaly.code === "SAFE_MARGIN_VIOLATION").length;
  const baseline = await margins();
  const config = path.join(directory, "slidex.config.json");
  await writeFile(config, JSON.stringify({ version: 1, layout: { safeMargin: { left: 0.2, right: 0.2, top: 0.2, bottom: 0.2 } } }));
  assert.ok(await margins() > baseline);
  assert.throws(() => validateSlidexConfig({ version: 1, layout: { safeMargin: { left: 0.1 } } }), /SLIDEX_CONFIG_INVALID/);
}));
