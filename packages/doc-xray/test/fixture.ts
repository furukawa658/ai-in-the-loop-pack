import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { strToU8, zipSync } from "fflate";

export async function createFixtureMarkdown(outputPath: string): Promise<string> {
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `# Alpha\n\n### Jumped\n\n## Same {#duplicate}\n\n## Same {#duplicate}\n\n[Missing section](#missing)\n[External](https://example.test/)\n\n| A | B |\n| :--- |\n| 1 | 2 |\n\n\`\`\`text\n# Not a heading\n[also ignored](#missing)\n\`\`\`\n`, "utf8");
  return resolved;
}

export async function createFixtureDocx(outputPath: string): Promise<string> {
  const files: Record<string, Uint8Array> = {};
  files["[Content_Types].xml"] = strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`);
  files["word/document.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
 <w:body>
  <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr><w:r><w:t>First paragraph</w:t></w:r></w:p>
  <w:p><w:r><w:t>Image paragraph</w:t></w:r><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rId9"/></wp:inline></w:drawing></w:r></w:p>
  <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell one</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
  <w:sectPr><w:headerReference w:type="default" r:id="rId7"/><w:footerReference w:type="default" r:id="rId8"/><w:pgNumType w:start="1"/></w:sectPr>
 </w:body>
</w:document>`);
  files["word/_rels/document.xml.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
 <Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/missing.png"/>
</Relationships>`);
  files["word/header1.xml"] = strToU8(`<?xml version="1.0"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:p><w:r><w:t>Header</w:t><w:drawing><a:blip o:embed="rId11"/></w:drawing></w:r></w:p></w:hdr>`);
  files["word/numbering.xml"] = strToU8(`<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:abstractNum w:abstractNumId="0"/></w:numbering>`);
  files["word/footer1.xml"] = strToU8(`<?xml version="1.0"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Footer</w:t></w:r></w:p></w:ftr>`);
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}

export async function createEmptyRelationshipFixture(outputPath: string): Promise<string> {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "word/document.xml": strToU8(`<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:x="urn:unrelated">
 <w:body>
  <w:p><w:r><w:t>Body</w:t></w:r><w:r><w:drawing><wp:inline><a:blip/></wp:inline></w:drawing></w:r></w:p>
  <w:sectPr><w:headerReference w:type="default" x:id="rId1"/></w:sectPr>
 </w:body>
</w:document>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="header" Target="header1.xml"/></Relationships>`),
    "word/header1.xml": strToU8(`<?xml version="1.0"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Wrong namespace header</w:t></w:r></w:p></w:hdr>`)
  };
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}

export async function createRelationshipAuditFixture(outputPath: string): Promise<string> {
  const longTarget = `word/${"media-".repeat(500)}missing.png`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "word/document.xml": strToU8(`<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:o="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:bogus="urn:unrelated">
 <w:body><w:p><w:hyperlink o:id="rId404"><w:r><w:t>Missing link</w:t></w:r></w:hyperlink><w:r><w:drawing><wp:inline><a:blip r:embed="rId9"/></wp:inline><wp:inline><a:blip r:embed="rId999"/></wp:inline><wp:inline><a:blip bogus:embed="rId1"/></wp:inline></w:drawing></w:r></w:p></w:body>
</w:document>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${longTarget}"/>
 <Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test/" TargetMode="External"/>
</Relationships>`)
  };
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}

export async function createMalformedHeaderFixture(outputPath: string): Promise<string> {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "word/document.xml": strToU8(`<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="header" Target="header1.xml"/></Relationships>`),
    "word/header1.xml": strToU8(`<?xml version="1.0"?><!DOCTYPE w:hdr [<!ENTITY x "bad">]><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`)
  };
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}

export async function createExpansionLimitedZip(outputPath: string): Promise<string> {
  const files: Record<string, Uint8Array> = {
    "payload.txt": strToU8("x".repeat(1_000_000))
  };
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files, { level: 9 }));
  return resolved;
}

export async function createEntityDocx(outputPath: string): Promise<string> {
  const files: Record<string, Uint8Array> = {
    "word/document.xml": strToU8(`<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY x "expanded">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`),
    "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)
  };
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}

export async function createLimitedZip(outputPath: string): Promise<string> {
  const files: Record<string, Uint8Array> = {};
  for (let index = 0; index < 130; index += 1) files[`payload-${index}.txt`] = strToU8(`x${index}`);
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}
