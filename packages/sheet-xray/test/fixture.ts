import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { strToU8, zipSync } from "fflate";

export async function createFixtureXlsx(outputPath: string): Promise<string> {
  const files: Record<string, Uint8Array> = {};
  files["[Content_Types].xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="xml" ContentType="application/xml"/>
 <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
 <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
 <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
 <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`);
  files["xl/workbook.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
 <sheets><sheet name="Data" sheetId="1" r:id="rId2"/><sheet name="Hidden" sheetId="2" state="hidden" r:id="rId1"/></sheets>
 <definedNames><definedName name="InputValue">Data!$D$4</definedName><definedName name="InputAlias">InputValue</definedName></definedNames>
</workbook>`);
  files["xl/_rels/workbook.xml.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
 <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
 <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`);
  files["xl/sharedStrings.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>This text is deliberately wider than the narrow column.</t></si><si><t>merged value</t></si><si><t>123</t></si><si><t>00123</t></si></sst>`);
  files["xl/worksheets/sheet1.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
 <sheetPr/><dimension ref="A1:E6"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><cols><col min="1" max="1" width="8" customWidth="1"/></cols>
 <sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>B2</f><v>2</v></c><c r="C1" t="e"><f>Missing!A1</f><v>#REF!</v></c></row>
  <row r="2"><c r="B2"><f>B1</f><v>1</v></c><c r="D2" t="s"><v>1</v></c></row>
  <row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" t="s"><v>1</v></c></row>
  <row r="4"><c r="A4" t="s"><v>2</v></c><c r="C4"><f>D4*2</f><v>2</v></c><c r="D4"><v>1</v></c><c r="E4"><f>SUM(InputAlias,A4)</f><v>123</v></c></row>
  <row r="5"><c r="C5"><f>D5*2</f><v>4</v></c><c r="D5"><v>2</v></c></row>
  <row r="6"><c r="B6" t="s"><v>3</v></c><c r="C6"><v>6</v></c></row>
 </sheetData>
 <mergeCells count="1"><mergeCell ref="A3:B3"/></mergeCells>
</worksheet>`);
  files["xl/worksheets/sheet2.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>7</v></c><c r="B1"><f>Data!D4*3</f><v>3</v></c></row></sheetData></worksheet>`);
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}

export async function createFixtureCsv(outputPath: string): Promise<string> {
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, "Name,Amount,Check\nAlpha,100,=B2\nBeta,0,#DIV/0!\n", "utf8");
  return resolved;
}
