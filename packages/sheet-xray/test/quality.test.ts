import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { parseFormulaReferences, shiftFormula } from "../src/formula.js";
import { mapSheet } from "../src/mapper.js";
import { scanSheet } from "../src/scanner.js";
import { RESPONSE_LIMIT_BYTES, saveReport, summarizeScan } from "../src/summary.js";
import { traceSheet } from "../src/tracer.js";

const NAMESPACE = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
// Saved by Excel itself; compiled tests run from dist-ts/test.
const EXCEL_FIXTURE = fileURLToPath(new URL("../../test/fixtures/excel-saved.xlsx", import.meta.url));

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-quality-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function workbook(directory: string, sheets: Array<[string, string]>, styles?: string): Promise<string> {
  const files: Record<string, Uint8Array> = {
    "xl/workbook.xml": strToU8(`<workbook xmlns="${NAMESPACE}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${
      sheets.map(([name], index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
      sheets.map((_sheet, index) => `<Relationship Id="rId${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`)
  };
  sheets.forEach(([, body], index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(`<worksheet xmlns="${NAMESPACE}">${body}</worksheet>`);
  });
  if (styles) files["xl/styles.xml"] = strToU8(`<styleSheet xmlns="${NAMESPACE}">${styles}</styleSheet>`);
  const target = path.join(directory, "book.xlsx");
  await writeFile(target, zipSync(files));
  return target;
}

const text = (address: string, value: string, style = 0): string =>
  `<c r="${address}" s="${style}" t="inlineStr"><is><t>${value}</t></is></c>`;
const LONG = "this text is much wider than one column";

test("reads references with unquoted Japanese sheet names and skips literals", () => {
  const references = parseFormulaReferences(`集計!A1+'顧客 一覧'!$B$2:C3+LOG10(D4)&"E5"+#REF!+[1]外部!F6+テーブル1[金額]`);
  assert.deepEqual(references.map((item) => [item.sheets, item.external, item.text]), [
    [["集計"], false, "集計!A1"],
    [["顧客 一覧"], false, "'顧客 一覧'!$B$2:C3"],
    [[], false, "D4"],
    [[], true, "[1]外部!F6"]
  ]);
});

test("shifts only relative parts of a shared formula", () => {
  assert.equal(shiftFormula(`A1*$B$1+SUM(C:C,1:1)&"A1"+Sheet1!D$4`, 2, 1), `B3*$B$1+SUM(D:D,3:3)&"A1"+Sheet1!E$4`);
});

test("expands shared formulas for scan and trace", () => withDirectory(async (directory) => {
  const rows = [1, 2, 3, 4, 5].map((row) => {
    const formula = row === 2 ? `<f t="shared" ref="C1:C3" si="0">A2*B2</f>`
      : row <= 3 ? `<f t="shared" si="0"/>` : `<f>A${row}*B${row}</f>`;
    return `<row r="${row}"><c r="A${row}"><v>${row}</v></c><c r="B${row}"><v>2</v></c><c r="C${row}">${formula}<v>${row * 2}</v></c></row>`;
  }).join("");
  const target = await workbook(directory, [["Sheet1", `<sheetData>${rows}</sheetData>`]]);
  assert.deepEqual((await scanSheet(target)).anomalies, []);
  const trace = await traceSheet(target, { sheet: "Sheet1", address: "C1", direction: "precedents" });
  assert.deepEqual(trace.nodes.map((node) => node.address).sort(), ["A1", "B1", "C1"]);
  assert.equal(trace.nodes.find((node) => node.address === "C1")?.formula, "A1*B1");
}));

test("does not report a cycle across Japanese sheets and reports a missing one", () => withDirectory(async (directory) => {
  const target = await workbook(directory, [
    ["入力", `<sheetData><row r="1"><c r="A1"><f>集計!A1</f><v>1</v></c><c r="B1"><f>不在!A1</f><v>1</v></c></row></sheetData>`],
    ["集計", `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>`]
  ]);
  const findings = (await scanSheet(target)).anomalies;
  assert.deepEqual(findings.map((item) => [item.code, item.evidence.address, item.evidence.referencedSheet]), [
    ["INVALID_REFERENCE", "B1", "不在"]
  ]);
  const trace = await traceSheet(target, { sheet: "入力", address: "A1", direction: "precedents" });
  assert.ok(trace.nodes.some((node) => node.key === "集計!A1"));
}));

test("survives a long filled-down chain", () => withDirectory(async (directory) => {
  const rows = Array.from({ length: 20_000 }, (_value, index) => {
    const row = index + 1;
    const formula = row === 1
      ? `<f t="shared" ref="A1:A20000" si="0">A2+1</f>` : `<f t="shared" si="0"/>`;
    return `<row r="${row}"><c r="A${row}">${formula}</c></row>`;
  }).join("");
  const target = await workbook(directory, [["Sheet1", `<sheetData>${rows}</sheetData>`]]);
  assert.deepEqual((await scanSheet(target)).anomalies, []);
}));

test("reports clipping only when the text is actually cut off", () => withDirectory(async (directory) => {
  const styles = `<cellXfs><xf/><xf><alignment wrapText="1"/></xf><xf><alignment shrinkToFit="1"/></xf><xf><alignment horizontal="right"/></xf></cellXfs>`;
  const body = [
    `<cols><col min="10" max="10" width="80" hidden="1"/></cols><sheetData>`,
    `<row r="1">${text("A1", LONG)}</row>`,
    `<row r="2">${text("A2", LONG)}${text("B2", "x")}</row>`,
    `<row r="3">${text("A3", LONG, 1)}${text("B3", "x")}</row>`,
    `<row r="4">${text("A4", LONG, 2)}${text("B4", "x")}</row>`,
    `<row r="5">${text("A5", LONG, 3)}</row>`,
    `<row r="6">${text("A6", LONG)}</row>`,
    `<row r="7">${text("C7", LONG, 3)}</row>`,
    `<row r="8"><c r="A8"><v>0.30000000000000004</v></c><c r="B8"><v>1</v></c></row>`,
    `<row r="9">${text("J9", LONG)}${text("K9", "x")}</row>`,
    `</sheetData><mergeCells><mergeCell ref="A6:B6"/></mergeCells>`
  ].join("");
  const target = await workbook(directory, [["Sheet1", body]], styles);
  const clipped = (await scanSheet(target)).anomalies.filter((item) => item.code === "CELL_TEXT_CLIPPING_ESTIMATED");
  assert.deepEqual(clipped.map((item) => item.evidence.address), ["A2", "A5", "A6"]);
}));

test("ignores furigana stored beside shared strings", () => withDirectory(async (directory) => {
  const target = await workbook(directory, [["Sheet1", `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>漢字</t><rPh sb="0" eb="2"><t>かんじ</t></rPh></is></c></row></sheetData>`]]);
  assert.equal((await scanSheet(target)).units[0]?.shapes[0]?.text, "漢字");
}));

test("decodes Shift_JIS and UTF-8 CSV headers", () => withDirectory(async (directory) => {
  const shiftJis = path.join(directory, "sjis.csv");
  // "顧客名,金額" in Shift_JIS.
  await writeFile(shiftJis, Buffer.from("8cda8b7196bc2c8be08a7a0d0a41422c3130300d0a", "hex"));
  assert.deepEqual((await mapSheet(shiftJis)).sheets[0]?.headers, ["顧客名", "金額"]);
  const utf8 = path.join(directory, "utf8.csv");
  await writeFile(utf8, "\uFEFF顧客名,金額\n", "utf8");
  assert.deepEqual((await mapSheet(utf8)).sheets[0]?.headers, ["顧客名", "金額"]);
}));

test("bounds the scan response and keeps every finding in the report", () => withDirectory(async (directory) => {
  const rows = Array.from({ length: 2_000 }, (_value, index) =>
    `<row r="${index + 1}">${text(`A${index + 1}`, LONG)}${text(`B${index + 1}`, "x")}</row>`).join("")
    + `<row r="3000"><c r="A3000"><f>Missing!A1</f></c></row>`;
  const target = await workbook(directory, [["Sheet1", `<sheetData>${rows}</sheetData>`]]);
  const report = await scanSheet(target);
  const referenceError = report.anomalies.find((anomaly) => anomaly.code === "INVALID_REFERENCE");
  assert.ok(referenceError);
  referenceError.evidence.formula = "A".repeat(200);
  const reportPath = await saveReport(report, path.join(directory, "report.json"));
  const summary = summarizeScan(report, reportPath);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= RESPONSE_LIMIT_BYTES);
  const responseLine = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text: JSON.stringify(summary) }] }
  });
  assert.ok(Buffer.byteLength(responseLine, "utf8") <= 50_000);
  const first = summary.anomalies[0] as { code: string; truncatedFields?: string[] };
  assert.equal(first.code, "INVALID_REFERENCE");
  assert.ok(first.truncatedFields?.includes("evidence.formula"));
  assert.equal(summary.omittedAnomalyCount + summary.anomalies.length, 2_001);
  const saved = JSON.parse(await readFile(reportPath, "utf8"));
  assert.equal(saved.anomalies.length, 2_001);
  assert.equal(saved.anomalies.find((item: { code: string }) => item.code === "INVALID_REFERENCE").evidence.formula.length, 200);
  await assert.rejects(saveReport(report, reportPath), /EEXIST/);
  await assert.rejects(saveReport(report, target), /\.json/);
}));

test("accepts a workbook saved by Excel", async () => {
  const report = await scanSheet(EXCEL_FIXTURE);
  assert.deepEqual(report.anomalies.map((item) => [item.code, item.evidence.address]), [
    ["CELL_TEXT_CLIPPING_ESTIMATED", "A7"]
  ]);
  const trace = await traceSheet(EXCEL_FIXTURE, { sheet: "入力", address: "C3", direction: "precedents" });
  assert.deepEqual(trace.nodes.map((node) => node.address).sort(), ["A3", "B3", "C3"]);
});
