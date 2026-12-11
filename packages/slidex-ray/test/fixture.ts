import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { strToU8, zipSync } from "fflate";

const WIDTH = 12_192_000;
const HEIGHT = 6_858_000;
const x = (value: number): number => Math.round(WIDTH * value);
const y = (value: number): number => Math.round(HEIGHT * value);

function shape(
  id: number,
  name: string,
  left: number,
  top: number,
  width: number,
  height: number,
  text: string,
  fontPt: number | null = 18,
  fontName?: string
): string {
  const sizeProperty = fontPt === null ? "" : ` sz="${fontPt * 100}"`;
  const fontProperty = fontName
    ? `<a:latin typeface="${fontName}"/><a:ea typeface="${fontName}"/><a:cs typeface="${fontName}"/>`
    : "";
  return `
<p:sp>
  <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="${x(left)}" y="${y(top)}"/><a:ext cx="${x(width)}" cy="${y(height)}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
  </p:spPr>
  <p:txBody>
    <a:bodyPr wrap="square" lIns="91440" rIns="91440" tIns="45720" bIns="45720"><a:spAutoFit/><a:sp3d/><a:extLst/></a:bodyPr>
    <a:lstStyle/>
    <a:p><a:r><a:rPr lang="en-US"${sizeProperty} dirty="0">${fontProperty}</a:rPr><a:t>${text}</a:t></a:r><a:endParaRPr lang="en-US"${sizeProperty}/></a:p>
  </p:txBody>
</p:sp>`;
}

function slide(content: string, hidden = false): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
 xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"${hidden ? ' show="0"' : ""}>
 <p:cSld><p:spTree>
  <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
  <p:grpSpPr/>
  ${content}
 </p:spTree></p:cSld>
</p:sld>`;
}

function decoratedShape(
  id: number,
  name: string,
  left: number,
  top: number,
  shapeStyle: string,
  textStyle = ""
): string {
  return `
<p:sp>
  <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="${x(left)}" y="${y(top)}"/><a:ext cx="${x(0.22)}" cy="${y(0.06)}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
    ${shapeStyle}
  </p:spPr>
  <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1800">${textStyle}</a:rPr><a:t>Styled text</a:t></a:r></a:p></p:txBody>
</p:sp>`;
}

function connector(id: number, name: string, left: number, top: number, width: number, height: number): string {
  return `
<p:cxnSp>
  <p:nvCxnSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
  <p:spPr><a:xfrm><a:off x="${x(left)}" y="${y(top)}"/><a:ext cx="${x(width)}" cy="${y(height)}"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln/></p:spPr>
</p:cxnSp>`;
}

function chartFrame(id: number, name: string, relationshipId: string, left: number, top: number): string {
  return `
<p:graphicFrame>
  <p:nvGraphicFramePr><p:cNvPr id="${id}" name="${name}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="${x(left)}" y="${y(top)}"/><a:ext cx="${x(0.35)}" cy="${y(0.25)}"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${relationshipId}"/></a:graphicData></a:graphic>
</p:graphicFrame>`;
}

function bar3dChartXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
 <c:chart><c:plotArea><c:bar3DChart>
  <c:barDir val="bar"/><c:grouping val="clustered"/>
  <c:ser><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>
 </c:bar3DChart><c:valAx><c:axId val="123"/><c:scaling><c:orientation val="minMax"/><c:min val="10"/></c:scaling><c:majorGridlines/><c:axPos val="l"/></c:valAx></c:plotArea></c:chart>
 <c:spPr><a:ln><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></c:spPr>
</c:chartSpace>`;
}

function doughnutChartXml(): string {
  const points = Array.from({ length: 7 }, (_, index) => `<c:pt idx="${index}"><c:v>${7 - index}</c:v></c:pt>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:doughnutChart><c:ser><c:val><c:numRef><c:numCache>${points}</c:numCache></c:numRef></c:val></c:ser></c:doughnutChart></c:plotArea></c:chart></c:chartSpace>`;
}

function table(
  id: number,
  name: string,
  left: number,
  top: number,
  width: number,
  height: number,
  fontSizes: number[],
  noisy = false
): string {
  const cells = fontSizes.map((size, index) => {
    const border = `<a:lnL><a:solidFill><a:srgbClr val="606060"/></a:solidFill></a:lnL><a:lnR><a:solidFill><a:srgbClr val="606060"/></a:solidFill></a:lnR><a:lnT><a:solidFill><a:srgbClr val="606060"/></a:solidFill></a:lnT><a:lnB><a:solidFill><a:srgbClr val="606060"/></a:solidFill></a:lnB>`;
    const text = noisy ? String((index + 1) * 100) : `Cell ${index + 1}`;
    const alignment = noisy ? `<a:pPr algn="l"/>` : "";
    const margins = noisy ? ` marL="0" marR="0" marT="0" marB="0"` : "";
    return `
    <a:tc${margins}>
      <a:txBody><a:bodyPr/><a:lstStyle/><a:p>${alignment}<a:r><a:rPr lang="en-US" sz="${Math.round(size * 100)}"><a:latin typeface="Aptos"/><a:ea typeface="Aptos"/><a:cs typeface="Aptos"/></a:rPr><a:t>${text}</a:t></a:r></a:p></a:txBody>
      <a:tcPr>${noisy ? border : ""}</a:tcPr>
    </a:tc>`;
  }).join("");
  return `
<p:graphicFrame>
  <p:nvGraphicFramePr><p:cNvPr id="${id}" name="${name}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="${x(left)}" y="${y(top)}"/><a:ext cx="${x(width)}" cy="${y(height)}"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
    <a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${fontSizes.map(() => `<a:gridCol w="${Math.round(x(width) / fontSizes.length)}"/>`).join("")}</a:tblGrid><a:tr h="${y(height)}">${cells}</a:tr></a:tbl>
  </a:graphicData></a:graphic>
</p:graphicFrame>`;
}

function titlePlaceholder(id: number, name: string, top: number): string {
  return `
<p:sp>
  <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="${x(0.1)}" y="${y(top)}"/><a:ext cx="${x(0.8)}" cy="${y(0.05)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
  <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800"/><a:t>This title needs more than the available line because its box is deliberately too narrow.</a:t></a:r></a:p></p:txBody>
</p:sp>`;
}

function groupOverflow(): string {
  const groupWidth = x(0.22);
  const groupHeight = y(0.30);
  return `
<p:grpSp>
 <p:nvGrpSpPr><p:cNvPr id="20" name="GroupContainer"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
 <p:grpSpPr><a:xfrm>
  <a:off x="${x(0.65)}" y="${y(0.12)}"/><a:ext cx="${groupWidth}" cy="${groupHeight}"/>
  <a:chOff x="0" y="0"/><a:chExt cx="${Math.round(groupWidth / 2)}" cy="${Math.round(groupHeight / 2)}"/>
 </a:xfrm></p:grpSpPr>
 <p:sp>
  <p:nvSpPr><p:cNvPr id="21" name="OverflowBadge"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="${Math.round(groupWidth * 0.39)}" y="${Math.round(groupHeight * 0.325)}"/><a:ext cx="${Math.round(groupWidth * 0.18)}" cy="${Math.round(groupHeight * 0.225)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
  <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>Overflow</a:t></a:r></a:p></p:txBody>
 </p:sp>
</p:grpSp>`;
}

export async function createFixturePptx(
  outputPath: string,
  options: { delivery?: boolean; consistency?: boolean } = {}
): Promise<string> {
  const files: Record<string, Uint8Array> = {};
  const delivery = options.delivery === true;
  const consistency = options.consistency === true;
  files["[Content_Types].xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="xml" ContentType="application/xml"/>
 <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-presentationml.presentation.main+xml"/>
 <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-presentationml.slide+xml"/>
 <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-presentationml.slide+xml"/>
 <Override PartName="/ppt/slides/slide3.xml" ContentType="application/vnd.openxmlformats-presentationml.slide+xml"/>
 <Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
 <Override PartName="/ppt/charts/chart2.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
 <Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-presentationml.notesSlide+xml"/>
</Types>`);
  files["_rels/.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`);
  files["ppt/presentation.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
 <p:sldIdLst>
  <p:sldId id="256" r:id="rId2"/>
  <p:sldId id="257" r:id="rId1"/>
  <p:sldId id="258" r:id="rId3"/>
 </p:sldIdLst>
 <p:sldSz cx="${WIDTH}" cy="${HEIGHT}"/>
</p:presentation>`);
  files["ppt/_rels/presentation.xml.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
 <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
 <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
</Relationships>`);
  files["ppt/slides/_rels/slide2.xml.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
 <Relationship Id="rIdChart2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart2.xml"/>
 <Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`);
  files["ppt/charts/chart1.xml"] = strToU8(bar3dChartXml());
  files["ppt/charts/chart2.xml"] = strToU8(doughnutChartXml());
  files["ppt/notesSlides/notesSlide1.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Previous version 2026/12/10 10:00. This deliberately long sentence has too many characters for the small text box and should require several lines beyond the available height.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);

  files["ppt/slides/slide1.xml"] = strToU8(slide(
    shape(2, "CardA", 0.18, 0.20, 0.34, 0.24, "Card A")
    + shape(3, "CardB", 0.38, 0.25, 0.34, 0.24, "Card B")
    + shape(4, "MarginWarning", 0.01, 0.84, 0.25, 0.13, "Too close to the edge")
    + shape(5, "AccentBar", 0.00, 0.00, 1.00, 0.01, "")
    + shape(6, "CardBackground", 0.66, 0.55, 0.12, 0.08, "")
    + connector(7, "Connector 6", 0.46, 0.30, 0.12, 0.12)
    + shape(8, "TopTextBand", 0.00, 0.00, 1.00, 0.01, "Header")
    + titlePlaceholder(9, "Accessibility title", 1.05)
    + titlePlaceholder(10, "On-slide title", 0.04)
    + shape(11, "ContainedLabel", 0.67, 0.56, 0.10, 0.05, "Label")
    + shape(12, "SerifTitle", 0.10, 0.55, 0.30, 0.10, "Serif title", 28, "Times New Roman")
    + shape(13, "InheritedSize", 0.55, 0.70, 0.25, 0.10, "Inherited size", null, "Aptos")
    + table(14, "EightPointTable", 0.45, 0.65, 0.40, 0.15, [8, 9])
    + table(15, "SevenPointTable", 0.10, 0.75, 0.30, 0.15, [7.5, 8])
    + shape(16, "Stack A", 0.78, 0.10, 0.12, 0.04, "A")
    + shape(17, "Stack B", 0.78, 0.16, 0.12, 0.04, "B")
    + shape(18, "Stack C", 0.79, 0.22, 0.12, 0.04, "C")
    + titlePlaceholder(19, "Crowded title", 0.48)
    + shape(20, "Near title content", 0.20, 0.545, 0.35, 0.08, "Content")
    + decoratedShape(21, "Noisy card", 0.05, 0.88,
      `<a:solidFill><a:srgbClr val="DDEBF7"/></a:solidFill><a:ln><a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill></a:ln><a:effectLst><a:outerShdw blurRad="40000" dist="20000" dir="5400000"><a:srgbClr val="000000"/></a:outerShdw><a:glow rad="20000"><a:srgbClr val="70AD47"/></a:glow></a:effectLst>`)
    + decoratedShape(22, "Gradient text card", 0.34, 0.88,
      `<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="100000"><a:srgbClr val="DDEBF7"/></a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill>`,
      `<a:effectLst><a:glow rad="12000"><a:srgbClr val="0070C0"/></a:glow></a:effectLst>`)
    + decoratedShape(23, "Beveled card", 0.63, 0.88,
      `<a:sp3d><a:bevelT w="20000" h="20000"/><a:bevelB w="10000" h="10000"/></a:sp3d>`)
    + decoratedShape(24, "Empty effect card", 0.05, 0.80, "", `<a:effectLst/>`)
    + table(25, "Noisy table", 0.45, 0.25, 0.35, 0.16, [10, 10], true)
    + shape(26, "Pseudo A1", 0.05, 0.32, 0.08, 0.03, "A1")
    + shape(27, "Pseudo B1", 0.18, 0.32, 0.08, 0.03, "B1")
    + shape(28, "Pseudo A2", 0.05, 0.38, 0.08, 0.03, "A2")
    + shape(29, "Pseudo B2", 0.18, 0.38, 0.08, 0.03, "B2")
    + shape(30, "Pseudo A3", 0.05, 0.44, 0.08, 0.03, "A3")
    + shape(31, "Pseudo B3", 0.18, 0.44, 0.08, 0.03, "B3")
    + connector(32, "Pseudo row 1", 0.04, 0.365, 0.23, 0.001)
    + connector(33, "Pseudo row 2", 0.04, 0.425, 0.23, 0.001)
    + connector(34, "Pseudo row 3", 0.04, 0.485, 0.23, 0.001)
    + connector(35, "Pseudo column", 0.17, 0.31, 0.001, 0.18)
    + (delivery ? shape(36, "TextBox 1", 0.30, 0.04, 0.25, 0.08, "Confirm the owner? (reviewer)") : "")
    + (delivery ? shape(37, "Audience question", 0.32, 0.13, 0.25, 0.08, "Would this work?") : "")
    + (consistency ? shape(38, "Displayed page", 0.01, 0.01, 0.05, 0.03, "7") : "")
    + (consistency ? shape(39, "Page reference", 0.40, 0.12, 0.30, 0.05, "See page 9") : "")
    + (consistency ? shape(40, "Continuation title", 0.20, 0.06, 0.50, 0.05, "Milestones (4-5/3)") : "")
    + (consistency ? shape(41, "Legend", 0.10, 0.90, 0.30, 0.05, "1 Plan B") : "")
    + (consistency ? shape(42, "Role text", 0.55, 0.90, 0.30, 0.05, "Our team delivers the package.") : "")
  ));
  files["ppt/slides/slide2.xml"] = strToU8(slide(
    shape(2, "OverflowBox", 0.15, 0.15, 0.50, 0.075, "This deliberately long sentence has too many characters for the small text box and should require several lines beyond the available height.", 18)
    + chartFrame(3, "Distorted bar chart", "rIdChart1", 0.55, 0.15)
    + chartFrame(4, "Seven-slice doughnut", "rIdChart2", 0.10, 0.60)
    + (consistency ? shape(5, "Displayed page", 0.01, 0.01, 0.05, 0.03, "2") : "")
    + (consistency ? shape(6, "Continuation title", 0.20, 0.06, 0.50, 0.05, "Milestones (1-2/3)") : "")
    + (consistency ? shape(7, "Legend", 0.10, 0.90, 0.30, 0.05, "1 Plan A") : "")
    + (consistency ? shape(8, "Role text", 0.55, 0.90, 0.30, 0.05, "Our company prepares the package.") : "")
  ));
  files["ppt/slides/slide3.xml"] = strToU8(delivery
    ? slide(
      shape(2, "Final message", 0.20, 0.40, 0.60, 0.20, "Thank you for your attention")
      + (consistency ? shape(3, "Displayed page", 0.01, 0.01, 0.05, 0.03, "2") : "")
    )
    : slide(groupOverflow(), true));

  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, zipSync(files));
  return resolved;
}
