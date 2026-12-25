import { writeFile } from "node:fs/promises";
import path from "node:path";
import { strToU8, zipSync } from "fflate";

const WIDTH = 12_192_000;
const HEIGHT = 6_858_000;
const NAMESPACES = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"`;
const RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export interface BrandDeckOptions {
  secondTheme?: boolean;
  outsidePicture?: boolean;
  extraShapes?: string;
  withoutSlides?: boolean;
}

export function xfrm(left: number, top: number, width: number, height: number, tag = "a:xfrm"): string {
  return `<${tag}><a:off x="${Math.round(WIDTH * left)}" y="${Math.round(HEIGHT * top)}"/><a:ext cx="${Math.round(WIDTH * width)}" cy="${Math.round(HEIGHT * height)}"/></${tag}>`;
}

export function textShape(id: number, name: string, box: string, runProperties: string, text: string, placeholder = "", fill = ""): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:spPr>${box}${fill}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>${runProperties}<a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}

function relationships(entries: Array<[string, string, string]>): Uint8Array {
  return strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${RELATIONSHIP}/${type}" Target="${target}"/>`)
    .join("")}</Relationships>`);
}

function theme(headFont: string, bodyFont: string, accent: string): Uint8Array {
  return strToU8(`<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Brand"><a:themeElements>
<a:clrScheme name="Brand"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="${accent}"/></a:accent1><a:accent2><a:srgbClr val="00AA55"/></a:accent2><a:hlink><a:srgbClr val="0000FF"/></a:hlink></a:clrScheme>
<a:fontScheme name="Brand"><a:majorFont><a:latin typeface="${headFont}"/><a:ea typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${bodyFont}"/><a:ea typeface=""/></a:minorFont></a:fontScheme>
</a:themeElements></a:theme>`);
}

function master(): Uint8Array {
  const placeholder = (id: number, type: string, box: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${type}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:spPr>${box}</p:spPr></p:sp>`;
  return strToU8(`<?xml version="1.0" encoding="UTF-8"?><p:sldMaster ${NAMESPACES}><p:cSld><p:spTree>
${placeholder(2, "title", xfrm(0.05, 0.06, 0.9, 0.15))}${placeholder(3, "body", xfrm(0.05, 0.25, 0.9, 0.68))}${placeholder(4, "sldNum", xfrm(0.9, 0.95, 0.08, 0.04))}
</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"/><p:txStyles>
<p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
<p:bodyStyle><a:lvl1pPr><a:defRPr sz="2000"><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr><a:lvl2pPr><a:defRPr sz="1800"/></a:lvl2pPr><a:lvl3pPr/></p:bodyStyle>
</p:txStyles></p:sldMaster>`);
}

export async function createBrandDeck(outputPath: string, options: BrandDeckOptions = {}): Promise<string> {
  const files: Record<string, Uint8Array> = {};
  const slideCount = options.secondTheme ? 2 : 1;
  const slideIds = options.withoutSlides ? [] : Array.from({ length: slideCount }, (_, index) => index);
  files["ppt/presentation.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><p:presentation ${NAMESPACES}><p:sldIdLst>${
    slideIds.map((index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join("")
  }</p:sldIdLst><p:sldSz cx="${WIDTH}" cy="${HEIGHT}"/></p:presentation>`);
  files["ppt/_rels/presentation.xml.rels"] = relationships([
    ...slideIds.map((index): [string, string, string] => [`rId${index + 1}`, "slide", `slides/slide${index + 1}.xml`]),
    ["rId9", "slideMaster", "slideMasters/slideMaster1.xml"]
  ]);

  for (let index = 1; index <= slideCount; index += 1) {
    files[`ppt/slideLayouts/slideLayout${index}.xml`] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><p:sldLayout ${NAMESPACES}><p:cSld><p:spTree>${
      textShape(2, "Layout body", "", `<a:rPr/>`, "Prompt", `<p:ph type="body" idx="1"/>`)
    }</p:spTree></p:cSld></p:sldLayout>`);
    files[`ppt/slideLayouts/_rels/slideLayout${index}.xml.rels`] = relationships([["rId1", "slideMaster", `../slideMasters/slideMaster${index}.xml`]]);
    files[`ppt/slideMasters/slideMaster${index}.xml`] = master();
    files[`ppt/slideMasters/_rels/slideMaster${index}.xml.rels`] = relationships([
      ["rId1", "theme", `../theme/theme${index}.xml`],
      ["rId2", "slideLayout", `../slideLayouts/slideLayout${index}.xml`]
    ]);
  }
  files["ppt/theme/theme1.xml"] = theme("Brand Head", "Brand Body", "0055AA");
  if (options.secondTheme) {
    files["ppt/theme/theme2.xml"] = theme("Brand Head", "Other Body", "AA5500");
  }

  const pictureLeft = options.outsidePicture ? 0.01 : 0.7;
  const tableCell = `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800"><a:latin typeface="Table Font"/></a:rPr><a:t>Cell</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
  const content = [
    textShape(2, "Title", xfrm(0.05, 0.06, 0.9, 0.15), `<a:rPr sz="3200"><a:latin typeface="+mj-lt"/></a:rPr>`, "Plan", `<p:ph type="title"/>`),
    textShape(3, "Body", xfrm(0.05, 0.25, 0.4, 0.2), `<a:rPr sz="2000"><a:latin typeface="+mn-lt"/></a:rPr>`, "Scope",
      "", `<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>`),
    textShape(4, "Note", xfrm(0.5, 0.25, 0.4, 0.1), `<a:rPr sz="1400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr>`, "Small note"),
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(0.05, 0.5, 0.4, 0.2, "p:xfrm")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="${WIDTH * 0.4}"/></a:tblGrid><a:tr h="${HEIGHT * 0.2}">${tableCell}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(0.5, 0.5, 0.18, 0.3, "p:xfrm")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>`,
    `<p:pic><p:nvPicPr><p:cNvPr id="7" name="Photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill/><p:spPr>${xfrm(pictureLeft, 0.5, 0.2, 0.3)}</p:spPr></p:pic>`,
    options.extraShapes ?? ""
  ].join("");
  if (!options.withoutSlides) {
    files["ppt/slides/slide1.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><p:sld ${NAMESPACES}><p:cSld><p:spTree>${content}</p:spTree></p:cSld></p:sld>`);
  }
  files["ppt/slides/_rels/slide1.xml.rels"] = relationships([
    ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
    ["rId2", "chart", "../charts/chart1.xml"]
  ]);
  files["ppt/charts/chart1.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><c:chartSpace ${NAMESPACES}><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:spPr><a:solidFill><a:srgbClr val="123456"/></a:solidFill></c:spPr><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`);

  if (options.secondTheme) {
    files["ppt/slides/slide2.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><p:sld ${NAMESPACES}><p:cSld><p:spTree>${
      textShape(2, "Body", xfrm(0.05, 0.25, 0.4, 0.2), `<a:rPr sz="2000"><a:latin typeface="+mn-lt"/></a:rPr>`, "Other",
        "", `<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>`)
    }</p:spTree></p:cSld></p:sld>`);
    files["ppt/slides/_rels/slide2.xml.rels"] = relationships([["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"]]);
  }

  const resolved = path.resolve(outputPath);
  await writeFile(resolved, zipSync(files));
  return resolved;
}
