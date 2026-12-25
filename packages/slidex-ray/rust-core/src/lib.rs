use flate2::read::DeflateDecoder;
use serde::Serialize;
use std::alloc::{Layout, alloc, dealloc, handle_alloc_error};
use std::collections::HashMap;
use std::io::Read;
use std::slice;

const EMU_PER_POINT: f64 = 12_700.0;
const ROUND_SCALE: f64 = 10_000.0;

#[derive(Clone, Debug)]
struct XmlNode {
    name: String,
    attributes: HashMap<String, String>,
    text: String,
    children: Vec<XmlNode>,
}

impl XmlNode {
    fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children
            .iter()
            .find(|node| local_name(&node.name) == name)
    }

    fn children(&self, name: &str) -> Vec<&XmlNode> {
        self.children
            .iter()
            .filter(|node| local_name(&node.name) == name)
            .collect()
    }

    fn attr(&self, name: &str) -> String {
        self.attributes
            .get(name)
            .cloned()
            .or_else(|| {
                self.attributes
                    .iter()
                    .find(|(key, _)| local_name(key) == name)
                    .map(|(_, value)| value.clone())
            })
            .unwrap_or_default()
    }
}

fn local_name(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn decode_entities(value: &str) -> String {
    let named = value
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'");
    let mut output = String::new();
    let mut remaining = named.as_str();
    while let Some(start) = remaining.find("&#") {
        output.push_str(&remaining[..start]);
        let encoded = &remaining[start..];
        let Some(end) = encoded.find(';') else {
            output.push_str(encoded);
            return output;
        };
        let token = &encoded[2..end];
        let decoded = if let Some(hex) = token.strip_prefix(['x', 'X']) {
            u32::from_str_radix(hex, 16).ok()
        } else {
            token.parse::<u32>().ok()
        };
        if let Some(character) = decoded.and_then(char::from_u32) {
            output.push(character);
        } else {
            output.push_str(&encoded[..=end]);
        }
        remaining = &encoded[end + 1..];
    }
    output.push_str(remaining);
    output
}

fn skip_space(source: &str, cursor: &mut usize) {
    while source
        .as_bytes()
        .get(*cursor)
        .is_some_and(u8::is_ascii_whitespace)
    {
        *cursor += 1;
    }
}

fn parse_name(source: &str, cursor: &mut usize) -> Result<String, String> {
    let start = *cursor;
    while source.as_bytes().get(*cursor).is_some_and(|byte| {
        byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b':' | b'.')
    }) {
        *cursor += 1;
    }
    if *cursor == start {
        return Err("Expected XML name".into());
    }
    Ok(source[start..*cursor].to_string())
}

fn parse_attributes(source: &str, cursor: &mut usize) -> Result<HashMap<String, String>, String> {
    let mut attributes = HashMap::new();
    loop {
        skip_space(source, cursor);
        if source
            .as_bytes()
            .get(*cursor)
            .is_some_and(|byte| *byte == b'>' || *byte == b'/')
        {
            return Ok(attributes);
        }
        let key = parse_name(source, cursor)?;
        skip_space(source, cursor);
        if source.as_bytes().get(*cursor) != Some(&b'=') {
            return Err(format!("Missing '=' for {key}"));
        }
        *cursor += 1;
        skip_space(source, cursor);
        let quote = *source
            .as_bytes()
            .get(*cursor)
            .ok_or("Missing attribute quote")?;
        if quote != b'"' && quote != b'\'' {
            return Err(format!("Invalid quote for {key}"));
        }
        *cursor += 1;
        let end = source[*cursor..]
            .find(quote as char)
            .ok_or("Unclosed XML attribute")?
            + *cursor;
        attributes.insert(key, decode_entities(&source[*cursor..end]));
        *cursor = end + 1;
    }
}

fn parse_element(source: &str, cursor: &mut usize) -> Result<XmlNode, String> {
    if source.as_bytes().get(*cursor) != Some(&b'<') {
        return Err("Expected '<'".into());
    }
    *cursor += 1;
    if source.as_bytes().get(*cursor) == Some(&b'/') {
        return Err("Unexpected closing tag".into());
    }
    let name = parse_name(source, cursor)?;
    let attributes = parse_attributes(source, cursor)?;
    let self_closing = source.as_bytes().get(*cursor) == Some(&b'/');
    if self_closing {
        *cursor += 1;
    }
    if source.as_bytes().get(*cursor) != Some(&b'>') {
        return Err(format!("Unclosed start tag {name}"));
    }
    *cursor += 1;
    let mut node = XmlNode {
        name: name.clone(),
        attributes,
        text: String::new(),
        children: Vec::new(),
    };
    if self_closing {
        return Ok(node);
    }
    loop {
        let next = source[*cursor..]
            .find('<')
            .ok_or_else(|| format!("Missing close tag {name}"))?
            + *cursor;
        if next > *cursor {
            node.text.push_str(&decode_entities(&source[*cursor..next]));
        }
        *cursor = next;
        if source.as_bytes().get(*cursor + 1) == Some(&b'/') {
            *cursor += 2;
            let closing = parse_name(source, cursor)?;
            if closing != name {
                return Err(format!("Mismatched XML tag {name}/{closing}"));
            }
            skip_space(source, cursor);
            if source.as_bytes().get(*cursor) != Some(&b'>') {
                return Err("Invalid closing tag".into());
            }
            *cursor += 1;
            return Ok(node);
        }
        node.children.push(parse_element(source, cursor)?);
    }
}

fn parse_xml(source: &str) -> Result<XmlNode, String> {
    let mut cursor = 0;
    let source = source.trim_start_matches('\u{feff}');
    loop {
        skip_space(source, &mut cursor);
        if source.as_bytes().get(cursor) == Some(&b'<')
            && (source.as_bytes().get(cursor + 1) == Some(&b'?')
                || source.as_bytes().get(cursor + 1) == Some(&b'!'))
        {
            let end = source[cursor..]
                .find('>')
                .ok_or("Unclosed XML declaration")?
                + cursor;
            cursor = end + 1;
            continue;
        }
        break;
    }
    parse_element(source, &mut cursor)
}

fn read_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn unzip_entries(bytes: &[u8]) -> Result<HashMap<String, Vec<u8>>, String> {
    let end = (0..=bytes.len().saturating_sub(22))
        .rev()
        .find(|offset| bytes.get(*offset..offset + 4) == Some(b"PK\x05\x06"))
        .ok_or_else(|| "Invalid ZIP: end of central directory is missing".to_string())?;
    let count =
        read_u16(bytes, end + 10).ok_or_else(|| "Invalid ZIP entry count".to_string())? as usize;
    let central_size =
        read_u32(bytes, end + 12).ok_or_else(|| "Invalid ZIP directory size".to_string())? as usize;
    let central_offset = read_u32(bytes, end + 16)
        .ok_or_else(|| "Invalid ZIP directory offset".to_string())?
        as usize;
    if central_offset + central_size > bytes.len() {
        return Err("Invalid ZIP directory bounds".into());
    }
    let mut cursor = central_offset;
    let mut output = HashMap::new();
    for _ in 0..count {
        if bytes.get(cursor..cursor + 4) != Some(b"PK\x01\x02") {
            return Err("Invalid ZIP central entry".into());
        }
        let method =
            read_u16(bytes, cursor + 10).ok_or_else(|| "Invalid ZIP method".to_string())?;
        let compressed_size = read_u32(bytes, cursor + 20)
            .ok_or_else(|| "Invalid compressed size".to_string())?
            as usize;
        let name_length = read_u16(bytes, cursor + 28)
            .ok_or_else(|| "Invalid ZIP name length".to_string())?
            as usize;
        let extra_length = read_u16(bytes, cursor + 30)
            .ok_or_else(|| "Invalid ZIP extra length".to_string())?
            as usize;
        let comment_length = read_u16(bytes, cursor + 32)
            .ok_or_else(|| "Invalid ZIP comment length".to_string())?
            as usize;
        let local_offset = read_u32(bytes, cursor + 42)
            .ok_or_else(|| "Invalid ZIP local offset".to_string())?
            as usize;
        let name_start = cursor + 46;
        let name = String::from_utf8(
            bytes
                .get(name_start..name_start + name_length)
                .unwrap_or_default()
                .to_vec(),
        )
        .map_err(|_| "Invalid ZIP entry name")?;
        let local_name_length = read_u16(bytes, local_offset + 26)
            .ok_or_else(|| "Invalid local name length".to_string())?
            as usize;
        let local_extra_length = read_u16(bytes, local_offset + 28)
            .ok_or_else(|| "Invalid local extra length".to_string())?
            as usize;
        let data_start = local_offset + 30 + local_name_length + local_extra_length;
        let compressed = bytes
            .get(data_start..data_start + compressed_size)
            .ok_or_else(|| format!("Invalid ZIP data bounds for {name}"))?;
        let decoded = match method {
            0 => compressed.to_vec(),
            8 => {
                let mut decoder = DeflateDecoder::new(compressed);
                let mut value = Vec::new();
                decoder
                    .read_to_end(&mut value)
                    .map_err(|error| format!("Deflate {name}: {error}"))?;
                value
            }
            value => return Err(format!("Unsupported ZIP method {value} for {name}")),
        };
        output.insert(name, decoded);
        cursor = name_start + name_length + extra_length + comment_length;
    }
    Ok(output)
}

fn read_entry(entries: &HashMap<String, Vec<u8>>, path: &str) -> Result<String, String> {
    let bytes = entries
        .get(path)
        .ok_or_else(|| format!("Invalid PPTX: missing {path}"))?;
    String::from_utf8(bytes.clone()).map_err(|error| format!("UTF-8 {path}: {error}"))
}

fn normalize_path(path: &str) -> String {
    let mut parts = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            value => parts.push(value),
        }
    }
    parts.join("/")
}

fn resolve_target(target: &str) -> String {
    let cleaned = target.trim_start_matches('/');
    if cleaned.starts_with("ppt/") {
        normalize_path(cleaned)
    } else {
        normalize_path(&format!("ppt/{cleaned}"))
    }
}

fn relationships_path(part_path: &str) -> String {
    let (directory, name) = part_path.rsplit_once('/').unwrap_or(("", part_path));
    if directory.is_empty() {
        format!("_rels/{name}.rels")
    } else {
        format!("{directory}/_rels/{name}.rels")
    }
}

fn resolve_relative_target(part_path: &str, target: &str) -> String {
    if target.starts_with('/') {
        return normalize_path(target.trim_start_matches('/'));
    }
    let directory = part_path
        .rsplit_once('/')
        .map(|value| value.0)
        .unwrap_or("");
    normalize_path(&format!("{directory}/{target}"))
}

fn number(node: Option<&XmlNode>, attribute: &str, fallback: f64) -> f64 {
    node.and_then(|value| value.attr(attribute).parse::<f64>().ok())
        .unwrap_or(fallback)
}

fn weighted_text_length(value: &str) -> f64 {
    value
        .chars()
        .map(|character| {
            let code = character as u32;
            if code >= 0x1100
                && (code <= 0x115f
                    || code == 0x2329
                    || code == 0x232a
                    || (0x2e80..=0x303e).contains(&code)
                    || (0x3040..=0xa4cf).contains(&code)
                    || (0xac00..=0xd7a3).contains(&code)
                    || (0xf900..=0xfaff).contains(&code)
                    || (0xfe10..=0xfe6f).contains(&code)
                    || (0xff00..=0xff60).contains(&code)
                    || (0xffe0..=0xffe6).contains(&code))
            {
                1.0
            } else {
                0.55
            }
        })
        .sum()
}

#[derive(Clone, Debug, Serialize)]
struct BoxValue {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    right: f64,
    bottom: f64,
}

#[derive(Clone, Debug, Serialize)]
struct Shape {
    id: String,
    name: String,
    kind: String,
    #[serde(rename = "unitIndex")]
    unit_index: usize,
    #[serde(rename = "groupPath")]
    group_path: Vec<String>,
    #[serde(rename = "box")]
    bounds: BoxValue,
    text: String,
    metrics: HashMap<String, serde_json::Value>,
    #[serde(skip)]
    estimated_lines: f64,
    #[serde(skip)]
    capacity_lines: f64,
    #[serde(skip)]
    font_size: f64,
    #[serde(skip)]
    parent: Option<ParentGroup>,
    #[serde(skip)]
    placeholder_type: Option<String>,
    #[serde(skip)]
    connector: bool,
}

#[derive(Clone, Debug)]
struct ChartMetadata {
    part_path: String,
    chart_type: String,
    is_3d: bool,
    is_doughnut: bool,
    minimum_scale: Option<f64>,
    gridline_count: usize,
    has_border: bool,
    has_data_labels: bool,
    bar_direction: String,
    series_count: usize,
    values: Vec<f64>,
}

#[derive(Clone, Debug, Serialize)]
struct ParentGroup {
    id: String,
    name: String,
    #[serde(rename = "box")]
    bounds: BoxValue,
    ch_x: f64,
    ch_y: f64,
    ch_w: f64,
    ch_h: f64,
}

#[derive(Clone, Debug)]
struct Transform {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    ch_x: f64,
    ch_y: f64,
    ch_w: f64,
    ch_h: f64,
    group_path: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Unit {
    index: usize,
    name: String,
    hidden: bool,
    #[serde(rename = "sourcePath")]
    source_path: String,
    shapes: Vec<Shape>,
}

#[derive(Debug, Serialize)]
struct Region {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    right: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bottom: Option<f64>,
}

#[derive(Debug, Serialize)]
struct Anomaly {
    id: String,
    code: String,
    severity: String,
    #[serde(rename = "unitIndex")]
    unit_index: usize,
    #[serde(rename = "targetIds")]
    target_ids: Vec<String>,
    message: String,
    evidence: serde_json::Value,
    region: Region,
}

#[derive(Debug, Serialize)]
struct ScanOutput {
    provider: String,
    canvas: serde_json::Value,
    units: Vec<Unit>,
    anomalies: Vec<Anomaly>,
}

fn round4(value: f64) -> f64 {
    (value * ROUND_SCALE).round() / ROUND_SCALE
}

fn box_at(x: f64, y: f64, w: f64, h: f64) -> BoxValue {
    BoxValue {
        x: round4(x),
        y: round4(y),
        w: round4(w),
        h: round4(h),
        right: round4(x + w),
        bottom: round4(y + h),
    }
}

fn child_to_slide(context: &Transform, x: f64, y: f64, w: f64, h: f64) -> (f64, f64, f64, f64) {
    if context.group_path.is_empty() {
        return (x, y, w, h);
    }
    let rx = (x - context.ch_x) / context.ch_w;
    let ry = (y - context.ch_y) / context.ch_h;
    let rw = w / context.ch_w;
    let rh = h / context.ch_h;
    (
        context.x + rx * context.w,
        context.y + ry * context.h,
        rw * context.w,
        rh * context.h,
    )
}

fn root_transform() -> Transform {
    Transform {
        x: 0.0,
        y: 0.0,
        w: 0.0,
        h: 0.0,
        ch_x: 0.0,
        ch_y: 0.0,
        ch_w: 1.0,
        ch_h: 1.0,
        group_path: vec![],
    }
}

fn group_transform(parent: &Transform, group: &XmlNode, raw_id: &str) -> Option<Transform> {
    let xfrm = group.child("grpSpPr").and_then(|node| node.child("xfrm"))?;
    let local_x = number(xfrm.child("off"), "x", 0.0);
    let local_y = number(xfrm.child("off"), "y", 0.0);
    let local_w = number(xfrm.child("ext"), "cx", 0.0);
    let local_h = number(xfrm.child("ext"), "cy", 0.0);
    if local_w <= 0.0 || local_h <= 0.0 {
        return None;
    }
    let (x, y, w, h) = child_to_slide(parent, local_x, local_y, local_w, local_h);
    let mut group_path = parent.group_path.clone();
    group_path.push(raw_id.into());
    Some(Transform {
        x,
        y,
        w,
        h,
        ch_x: number(xfrm.child("chOff"), "x", local_x),
        ch_y: number(xfrm.child("chOff"), "y", local_y),
        ch_w: number(xfrm.child("chExt"), "cx", local_w)
            .abs()
            .max(f64::MIN_POSITIVE),
        ch_h: number(xfrm.child("chExt"), "cy", local_h)
            .abs()
            .max(f64::MIN_POSITIVE),
        group_path,
    })
}

fn contains_descendant(node: &XmlNode, names: &[&str]) -> bool {
    names.contains(&local_name(&node.name))
        || node
            .children
            .iter()
            .any(|child| contains_descendant(child, names))
}

fn contains_nonempty_descendant(node: &XmlNode, names: &[&str]) -> bool {
    (names.contains(&local_name(&node.name)) && !node.children.is_empty())
        || node
            .children
            .iter()
            .any(|child| contains_nonempty_descendant(child, names))
}

fn has_visible_line(shape_properties: Option<&XmlNode>) -> bool {
    let Some(line) = shape_properties.and_then(|properties| properties.child("ln")) else {
        return false;
    };
    line.child("noFill").is_none()
}

fn font_run_metrics(properties: Option<&XmlNode>) -> (f64, Vec<String>, bool) {
    let size = number(properties, "sz", 0.0) / 100.0;
    let mut names = Vec::new();
    if let Some(properties) = properties {
        for tag in ["latin", "ea", "cs"] {
            if let Some(font) = properties.child(tag) {
                let name = font.attr("typeface");
                if !name.is_empty() && !names.contains(&name) {
                    names.push(name);
                }
            }
        }
    }
    let inherited = names.is_empty() || names.iter().all(|name| name.starts_with('+'));
    (size, names, inherited)
}

fn text_metrics(shape: &XmlNode) -> (String, usize, f64, f64, Vec<String>, usize, usize) {
    let Some(body) = shape.child("txBody") else {
        return (String::new(), 1, 14.0, 0.0, Vec::new(), 0, 0);
    };
    let paragraphs = body.children("p");
    let mut lines = Vec::new();
    let mut max_font = 0.0_f64;
    let mut min_font = f64::INFINITY;
    let mut font_names = Vec::new();
    let mut inherited_runs = 0;
    let mut font_runs = 0;
    for paragraph in &paragraphs {
        let mut line = String::new();
        if let Some(end) = paragraph.child("endParaRPr") {
            max_font = max_font.max(number(Some(end), "sz", 0.0) / 100.0);
        }
        for run in paragraph.children("r") {
            let (size, names, inherited) = font_run_metrics(run.child("rPr"));
            if size > 0.0 {
                min_font = min_font.min(size);
                max_font = max_font.max(size);
            }
            font_runs += 1;
            if inherited {
                inherited_runs += 1;
            }
            for name in names {
                if !font_names.contains(&name) {
                    font_names.push(name);
                }
            }
            if let Some(text) = run.child("t") {
                line.push_str(&text.text);
            }
        }
        for field in paragraph.children("fld") {
            let (size, names, inherited) = font_run_metrics(field.child("rPr"));
            if size > 0.0 {
                min_font = min_font.min(size);
                max_font = max_font.max(size);
            }
            font_runs += 1;
            if inherited {
                inherited_runs += 1;
            }
            for name in names {
                if !font_names.contains(&name) {
                    font_names.push(name);
                }
            }
            if let Some(text) = field.child("t") {
                line.push_str(&text.text);
            }
        }
        if !paragraph.children("br").is_empty() {
            line.push('\n');
        }
        lines.push(line);
    }
    (
        lines.join("\n").trim().to_string(),
        paragraphs.len().max(1),
        if max_font > 0.0 { max_font } else { 14.0 },
        if min_font.is_finite() { min_font } else { 0.0 },
        font_names,
        inherited_runs,
        font_runs,
    )
}

#[allow(clippy::too_many_arguments)]
fn collect_shapes(
    container: &XmlNode,
    slide_index: usize,
    canvas_width: f64,
    canvas_height: f64,
    context: &Transform,
    parent: Option<&ParentGroup>,
    chart_parts: &HashMap<String, ChartMetadata>,
    shapes: &mut Vec<Shape>,
    sequence: &mut usize,
) {
    for shape in container.children("sp") {
        *sequence += 1;
        if let Some(item) = create_shape(
            shape,
            slide_index,
            canvas_width,
            canvas_height,
            context,
            parent,
            *sequence,
            false,
        ) {
            shapes.push(item);
        }
    }
    for connector in container.children("cxnSp") {
        *sequence += 1;
        if let Some(item) = create_shape(
            connector,
            slide_index,
            canvas_width,
            canvas_height,
            context,
            parent,
            *sequence,
            true,
        ) {
            shapes.push(item);
        }
    }
    for frame in container.children("graphicFrame") {
        *sequence += 1;
        if let Some(item) = create_table_shape(
            frame,
            slide_index,
            canvas_width,
            canvas_height,
            context,
            parent,
            *sequence,
        ) {
            shapes.push(item);
        } else if let Some(item) = create_chart_shape(
            frame,
            slide_index,
            canvas_width,
            canvas_height,
            context,
            parent,
            chart_parts,
            *sequence,
        ) {
            shapes.push(item);
        }
    }
    for group in container.children("grpSp") {
        let raw_id = group
            .child("nvGrpSpPr")
            .and_then(|node| node.child("cNvPr"))
            .map(|node| node.attr("id"))
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| format!("group-{}", *sequence + 1));
        let Some(next) = group_transform(context, group, &raw_id) else {
            continue;
        };
        let name = group
            .child("nvGrpSpPr")
            .and_then(|node| node.child("cNvPr"))
            .map(|node| node.attr("name"))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("Group_{raw_id}"));
        let next_parent = ParentGroup {
            id: format!("s{slide_index}-grp{}", next.group_path.join(".")),
            name,
            bounds: box_at(
                next.x / canvas_width,
                next.y / canvas_height,
                next.w / canvas_width,
                next.h / canvas_height,
            ),
            ch_x: next.ch_x,
            ch_y: next.ch_y,
            ch_w: next.ch_w,
            ch_h: next.ch_h,
        };
        collect_shapes(
            group,
            slide_index,
            canvas_width,
            canvas_height,
            &next,
            Some(&next_parent),
            chart_parts,
            shapes,
            sequence,
        );
    }
}

fn table_metrics(node: &XmlNode) -> (String, f64, f64, Vec<String>, usize, usize) {
    fn visit(
        node: &XmlNode,
        text: &mut Vec<String>,
        max_font: &mut f64,
        min_font: &mut f64,
        names: &mut Vec<String>,
        inherited_runs: &mut usize,
        font_runs: &mut usize,
    ) {
        if matches!(local_name(&node.name), "r" | "fld") {
            let (size, run_names, inherited) = font_run_metrics(node.child("rPr"));
            if size > 0.0 {
                *min_font = min_font.min(size);
                *max_font = max_font.max(size);
            }
            *font_runs += 1;
            if inherited {
                *inherited_runs += 1;
            }
            for name in run_names {
                if !names.contains(&name) {
                    names.push(name);
                }
            }
            if let Some(value) = node.child("t") {
                if !value.text.is_empty() {
                    text.push(value.text.clone());
                }
            }
            return;
        }
        for child in &node.children {
            visit(
                child,
                text,
                max_font,
                min_font,
                names,
                inherited_runs,
                font_runs,
            );
        }
    }

    let mut text = Vec::new();
    let mut max_font = 0.0_f64;
    let mut min_font = f64::INFINITY;
    let mut names = Vec::new();
    let mut inherited_runs = 0;
    let mut font_runs = 0;
    visit(
        node,
        &mut text,
        &mut max_font,
        &mut min_font,
        &mut names,
        &mut inherited_runs,
        &mut font_runs,
    );
    (
        text.join(" "),
        if max_font > 0.0 { max_font } else { 14.0 },
        if min_font.is_finite() { min_font } else { 0.0 },
        names,
        inherited_runs,
        font_runs,
    )
}

fn is_numeric_table_text(value: &str) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty()
        && trimmed.chars().any(|character| character.is_ascii_digit())
        && trimmed.chars().all(|character| {
            character.is_ascii_digit()
                || matches!(
                    character,
                    ',' | '.' | '%' | '+' | '-' | '$' | '¥' | '€' | ' ' | '/'
                )
        })
}

fn table_structure_metrics(table: &XmlNode) -> (usize, usize, usize, usize, usize, usize) {
    let rows = table.children("tr");
    let column_count = rows
        .first()
        .map(|row| row.children("tc").len())
        .unwrap_or(0);
    let mut visible_vertical_borders = 0;
    let mut visible_horizontal_borders = 0;
    let mut small_padding_cells = 0;
    let mut alignment_mismatches = 0;
    for row in &rows {
        for cell in row.children("tc") {
            let top_margin = cell.attr("marT").parse::<i64>().ok();
            let bottom_margin = cell.attr("marB").parse::<i64>().ok();
            if top_margin.is_some_and(|value| value < 54_864)
                || bottom_margin.is_some_and(|value| value < 54_864)
            {
                small_padding_cells += 1;
            }
            if let Some(properties) = cell.child("tcPr") {
                for border in ["lnL", "lnR"] {
                    if properties
                        .child(border)
                        .is_some_and(|line| line.child("noFill").is_none())
                    {
                        visible_vertical_borders += 1;
                    }
                }
                for border in ["lnT", "lnB"] {
                    if properties
                        .child(border)
                        .is_some_and(|line| line.child("noFill").is_none())
                    {
                        visible_horizontal_borders += 1;
                    }
                }
            }
            let (text, _, _, _, _, _) = table_metrics(cell);
            let alignment = cell
                .child("txBody")
                .and_then(|body| body.child("p"))
                .and_then(|paragraph| paragraph.child("pPr"))
                .map(|properties| properties.attr("algn"))
                .unwrap_or_else(|| "l".into());
            if (is_numeric_table_text(&text) && alignment != "r")
                || (!is_numeric_table_text(&text) && alignment == "r")
            {
                alignment_mismatches += 1;
            }
        }
    }
    (
        rows.len(),
        column_count,
        visible_vertical_borders,
        visible_horizontal_borders,
        small_padding_cells,
        alignment_mismatches,
    )
}

fn create_table_shape(
    frame: &XmlNode,
    slide_index: usize,
    canvas_width: f64,
    canvas_height: f64,
    context: &Transform,
    parent: Option<&ParentGroup>,
    sequence: usize,
) -> Option<Shape> {
    let c_nv_pr = frame
        .child("nvGraphicFramePr")
        .and_then(|node| node.child("cNvPr"));
    let raw_id = c_nv_pr
        .map(|node| node.attr("id"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| sequence.to_string());
    let name = c_nv_pr
        .map(|node| node.attr("name"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("Table_{raw_id}"));
    let xfrm = frame.child("xfrm")?;
    let local_x = number(xfrm.child("off"), "x", 0.0);
    let local_y = number(xfrm.child("off"), "y", 0.0);
    let local_w = number(xfrm.child("ext"), "cx", 0.0);
    let local_h = number(xfrm.child("ext"), "cy", 0.0);
    if local_w <= 0.0 || local_h <= 0.0 {
        return None;
    }
    let (global_x, global_y, global_w, global_h) =
        child_to_slide(context, local_x, local_y, local_w, local_h);
    let table = frame
        .child("graphic")
        .and_then(|node| node.child("graphicData"))
        .and_then(|node| node.child("tbl"))?;
    let (text, font_size, min_font_size, font_names, inherited_runs, font_runs) =
        table_metrics(table);
    let (
        table_rows,
        table_columns,
        visible_vertical_borders,
        visible_horizontal_borders,
        small_padding_cells,
        alignment_mismatches,
    ) = table_structure_metrics(table);
    let bounds = box_at(
        global_x / canvas_width,
        global_y / canvas_height,
        global_w / canvas_width,
        global_h / canvas_height,
    );
    let id = if context.group_path.is_empty() {
        format!("s{slide_index}-sh{raw_id}")
    } else {
        format!(
            "s{slide_index}-g{}-sh{raw_id}",
            context.group_path.join(".")
        )
    };
    let mut metrics = HashMap::new();
    metrics.insert("charCount".into(), serde_json::json!(text.len()));
    metrics.insert("paragraphCount".into(), serde_json::json!(font_runs.max(1)));
    metrics.insert("fontSizePt".into(), serde_json::json!(round4(font_size)));
    metrics.insert(
        "minFontSizePt".into(),
        serde_json::json!(round4(min_font_size)),
    );
    metrics.insert("fontNames".into(), serde_json::json!(font_names));
    metrics.insert("fontRunCount".into(), serde_json::json!(font_runs));
    metrics.insert(
        "inheritedFontRunCount".into(),
        serde_json::json!(inherited_runs),
    );
    metrics.insert("isPlaceholder".into(), serde_json::json!(false));
    metrics.insert("isTable".into(), serde_json::json!(true));
    metrics.insert("tableRowCount".into(), serde_json::json!(table_rows));
    metrics.insert("tableColumnCount".into(), serde_json::json!(table_columns));
    metrics.insert(
        "visibleVerticalBorders".into(),
        serde_json::json!(visible_vertical_borders),
    );
    metrics.insert(
        "visibleHorizontalBorders".into(),
        serde_json::json!(visible_horizontal_borders),
    );
    metrics.insert(
        "smallCellPaddingCount".into(),
        serde_json::json!(small_padding_cells),
    );
    metrics.insert(
        "tableAlignmentMismatchCount".into(),
        serde_json::json!(alignment_mismatches),
    );
    metrics.insert("estimatedLinesNeeded".into(), serde_json::json!(0));
    metrics.insert("capacityLines".into(), serde_json::json!(0));
    Some(Shape {
        id,
        name,
        kind: "other".into(),
        unit_index: slide_index,
        group_path: context.group_path.clone(),
        bounds,
        text,
        metrics,
        estimated_lines: 0.0,
        capacity_lines: 0.0,
        font_size,
        parent: parent.cloned(),
        placeholder_type: None,
        connector: false,
    })
}

fn collect_descendants<'a>(node: &'a XmlNode, name: &str, output: &mut Vec<&'a XmlNode>) {
    if local_name(&node.name) == name {
        output.push(node);
    }
    for child in &node.children {
        collect_descendants(child, name, output);
    }
}

fn first_descendant<'a>(node: &'a XmlNode, names: &[&str]) -> Option<&'a XmlNode> {
    for child in &node.children {
        if names.contains(&local_name(&child.name)) {
            return Some(child);
        }
        if let Some(found) = first_descendant(child, names) {
            return Some(found);
        }
    }
    None
}

fn chart_metadata(chart: &XmlNode, part_path: String) -> ChartMetadata {
    let chart_types = [
        "bar3DChart",
        "pie3DChart",
        "line3DChart",
        "area3DChart",
        "barChart",
        "lineChart",
        "pieChart",
        "doughnutChart",
        "areaChart",
        "scatterChart",
        "radarChart",
        "bubbleChart",
        "ofPieChart",
    ];
    let chart_type = first_descendant(chart, &chart_types)
        .map(|node| local_name(&node.name).to_string())
        .unwrap_or_else(|| "unknown".into());
    let mut series = Vec::new();
    collect_descendants(chart, "ser", &mut series);
    let mut value_containers = Vec::new();
    collect_descendants(chart, "val", &mut value_containers);
    let mut values = Vec::new();
    for container in value_containers {
        let mut value_nodes = Vec::new();
        collect_descendants(container, "v", &mut value_nodes);
        for value in value_nodes {
            if let Ok(parsed) = value.text.trim().parse::<f64>() {
                values.push(parsed);
            }
        }
    }
    let mut value_axes = Vec::new();
    collect_descendants(chart, "valAx", &mut value_axes);
    let minimum_scale = value_axes.iter().find_map(|axis| {
        axis.child("scaling")
            .and_then(|scaling| scaling.child("min"))
            .and_then(|minimum| minimum.attr("val").parse::<f64>().ok())
    });
    let bar_direction = first_descendant(chart, &["barDir"])
        .map(|node| node.attr("val"))
        .unwrap_or_else(|| "column".into());
    let has_data_labels = {
        let mut labels = Vec::new();
        collect_descendants(chart, "showVal", &mut labels);
        labels
            .iter()
            .any(|node| matches!(node.attr("val").to_ascii_lowercase().as_str(), "1" | "true"))
    };
    let mut gridlines = Vec::new();
    collect_descendants(chart, "majorGridlines", &mut gridlines);
    let has_border = chart
        .child("spPr")
        .and_then(|properties| properties.child("ln"))
        .is_some_and(|line| line.child("noFill").is_none());
    ChartMetadata {
        part_path,
        is_3d: chart_type.contains("3D"),
        is_doughnut: chart_type == "doughnutChart",
        chart_type,
        minimum_scale,
        gridline_count: gridlines.len(),
        has_border,
        has_data_labels,
        bar_direction,
        series_count: series.len(),
        values,
    }
}

fn chart_parts_for_slide(
    entries: &HashMap<String, Vec<u8>>,
    slide_path: &str,
) -> HashMap<String, ChartMetadata> {
    let mut output = HashMap::new();
    let relationship_path = relationships_path(slide_path);
    let Some(relationships) = entries
        .get(&relationship_path)
        .and_then(|bytes| String::from_utf8(bytes.clone()).ok())
        .and_then(|source| parse_xml(&source).ok())
    else {
        return output;
    };
    for relationship in relationships.children("Relationship") {
        if !relationship.attr("Type").ends_with("/chart") {
            continue;
        }
        let chart_path = resolve_relative_target(slide_path, &relationship.attr("Target"));
        let Some(source) = entries
            .get(&chart_path)
            .and_then(|bytes| String::from_utf8(bytes.clone()).ok())
        else {
            continue;
        };
        let Ok(chart) = parse_xml(&source) else {
            continue;
        };
        output.insert(relationship.attr("Id"), chart_metadata(&chart, chart_path));
    }
    output
}

fn create_chart_shape(
    frame: &XmlNode,
    slide_index: usize,
    canvas_width: f64,
    canvas_height: f64,
    context: &Transform,
    parent: Option<&ParentGroup>,
    chart_parts: &HashMap<String, ChartMetadata>,
    sequence: usize,
) -> Option<Shape> {
    let graphic_data = frame
        .child("graphic")
        .and_then(|graphic| graphic.child("graphicData"))?;
    let chart_reference = graphic_data.child("chart")?;
    let relationship_id = chart_reference.attr("r:id");
    let metadata = chart_parts.get(&relationship_id)?;
    let c_nv_pr = frame
        .child("nvGraphicFramePr")
        .and_then(|node| node.child("cNvPr"));
    let raw_id = c_nv_pr
        .map(|node| node.attr("id"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| sequence.to_string());
    let name = c_nv_pr
        .map(|node| node.attr("name"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("Chart_{raw_id}"));
    let xfrm = frame.child("xfrm")?;
    let local_x = number(xfrm.child("off"), "x", 0.0);
    let local_y = number(xfrm.child("off"), "y", 0.0);
    let local_w = number(xfrm.child("ext"), "cx", 0.0);
    let local_h = number(xfrm.child("ext"), "cy", 0.0);
    if local_w <= 0.0 || local_h <= 0.0 {
        return None;
    }
    let (global_x, global_y, global_w, global_h) =
        child_to_slide(context, local_x, local_y, local_w, local_h);
    let bounds = box_at(
        global_x / canvas_width,
        global_y / canvas_height,
        global_w / canvas_width,
        global_h / canvas_height,
    );
    let id = if context.group_path.is_empty() {
        format!("s{slide_index}-sh{raw_id}")
    } else {
        format!(
            "s{slide_index}-g{}-sh{raw_id}",
            context.group_path.join(".")
        )
    };
    let mut metrics = HashMap::new();
    metrics.insert("isChart".into(), serde_json::json!(true));
    metrics.insert(
        "chartPartPath".into(),
        serde_json::json!(metadata.part_path),
    );
    metrics.insert("chartType".into(), serde_json::json!(metadata.chart_type));
    metrics.insert("chartIs3d".into(), serde_json::json!(metadata.is_3d));
    metrics.insert(
        "chartIsDoughnut".into(),
        serde_json::json!(metadata.is_doughnut),
    );
    if let Some(minimum) = metadata.minimum_scale {
        metrics.insert("chartMinimumScale".into(), serde_json::json!(minimum));
    }
    metrics.insert(
        "chartGridlineCount".into(),
        serde_json::json!(metadata.gridline_count),
    );
    metrics.insert(
        "chartHasBorder".into(),
        serde_json::json!(metadata.has_border),
    );
    metrics.insert(
        "chartHasDataLabels".into(),
        serde_json::json!(metadata.has_data_labels),
    );
    metrics.insert(
        "chartBarDirection".into(),
        serde_json::json!(metadata.bar_direction),
    );
    metrics.insert(
        "chartSeriesCount".into(),
        serde_json::json!(metadata.series_count),
    );
    metrics.insert("chartValues".into(), serde_json::json!(metadata.values));
    Some(Shape {
        id,
        name,
        kind: "other".into(),
        unit_index: slide_index,
        group_path: context.group_path.clone(),
        bounds,
        text: String::new(),
        metrics,
        estimated_lines: 0.0,
        capacity_lines: 0.0,
        font_size: 14.0,
        parent: parent.cloned(),
        placeholder_type: None,
        connector: false,
    })
}

fn create_shape(
    shape: &XmlNode,
    slide_index: usize,
    canvas_width: f64,
    canvas_height: f64,
    context: &Transform,
    parent: Option<&ParentGroup>,
    sequence: usize,
    connector: bool,
) -> Option<Shape> {
    let non_visual = if connector {
        shape.child("nvCxnSpPr")
    } else {
        shape.child("nvSpPr")
    };
    let c_nv_pr = non_visual.and_then(|node| node.child("cNvPr"));
    let placeholder_type = non_visual
        .and_then(|node| node.child("nvPr"))
        .and_then(|node| node.child("ph"))
        .map(|node| node.attr("type"))
        .map(|value| {
            if value.is_empty() {
                "body".into()
            } else {
                value
            }
        });
    let raw_id = c_nv_pr
        .map(|node| node.attr("id"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| sequence.to_string());
    let name = c_nv_pr
        .map(|node| node.attr("name"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("Shape_{raw_id}"));
    let shape_properties = shape.child("spPr");
    let xfrm = shape_properties.and_then(|node| node.child("xfrm"))?;
    let local_x = number(xfrm.child("off"), "x", 0.0);
    let local_y = number(xfrm.child("off"), "y", 0.0);
    let local_w = number(xfrm.child("ext"), "cx", 0.0);
    let local_h = number(xfrm.child("ext"), "cy", 0.0);
    if local_w <= 0.0 || local_h <= 0.0 {
        return None;
    }
    let (global_x, global_y, global_w, global_h) =
        child_to_slide(context, local_x, local_y, local_w, local_h);
    let body = shape.child("txBody").and_then(|node| node.child("bodyPr"));
    let left_inset = number(body, "lIns", local_w * 0.02);
    let right_inset = number(body, "rIns", local_w * 0.02);
    let top_inset = number(body, "tIns", local_h * 0.02);
    let bottom_inset = number(body, "bIns", local_h * 0.02);
    let (text, paragraphs, font_size, min_font_size, font_names, inherited_runs, font_runs) =
        text_metrics(shape);
    let inner_width = (global_w - left_inset - right_inset).max(1.0);
    let inner_height = (global_h - top_inset - bottom_inset).max(1.0);
    let capacity_lines = (inner_height / (font_size * EMU_PER_POINT * 1.25))
        .max(1.0)
        .floor();
    let chars_per_line = (inner_width / (font_size * EMU_PER_POINT * 0.9)).max(6.0);
    let estimated_lines = if text.is_empty() {
        0.0
    } else {
        text.split('\n')
            .map(|line| {
                (weighted_text_length(line) / chars_per_line.max(1.0))
                    .ceil()
                    .max(1.0)
            })
            .sum()
    };
    let id = if context.group_path.is_empty() {
        format!("s{slide_index}-sh{raw_id}")
    } else {
        format!(
            "s{slide_index}-g{}-sh{raw_id}",
            context.group_path.join(".")
        )
    };
    let bounds = box_at(
        global_x / canvas_width,
        global_y / canvas_height,
        global_w / canvas_width,
        global_h / canvas_height,
    );
    let mut metrics = HashMap::new();
    metrics.insert("charCount".into(), serde_json::json!(text.len()));
    metrics.insert("paragraphCount".into(), serde_json::json!(paragraphs));
    metrics.insert("fontSizePt".into(), serde_json::json!(round4(font_size)));
    metrics.insert(
        "minFontSizePt".into(),
        serde_json::json!(round4(min_font_size)),
    );
    metrics.insert("fontNames".into(), serde_json::json!(font_names));
    metrics.insert("fontRunCount".into(), serde_json::json!(font_runs));
    metrics.insert("isConnector".into(), serde_json::json!(connector));
    let visible_fill = shape_properties.is_some_and(|properties| {
        properties.child("solidFill").is_some()
            || properties.child("gradFill").is_some()
            || properties.child("pattFill").is_some()
            || properties.child("blipFill").is_some()
    });
    metrics.insert("hasVisibleFill".into(), serde_json::json!(visible_fill));
    metrics.insert(
        "hasVisibleLine".into(),
        serde_json::json!(has_visible_line(shape_properties)),
    );
    metrics.insert(
        "hasGradientFill".into(),
        serde_json::json!(
            shape_properties.is_some_and(|properties| properties.child("gradFill").is_some())
        ),
    );
    metrics.insert(
        "hasShadow".into(),
        serde_json::json!(
            shape_properties.is_some_and(|properties| contains_descendant(
                properties,
                &["outerShdw", "innerShdw"]
            ))
        ),
    );
    metrics.insert(
        "hasGlow".into(),
        serde_json::json!(
            shape_properties.is_some_and(|properties| contains_descendant(properties, &["glow"]))
        ),
    );
    metrics.insert(
        "hasBevel".into(),
        serde_json::json!(
            shape_properties
                .is_some_and(|properties| contains_descendant(properties, &["bevelT", "bevelB"]))
        ),
    );
    metrics.insert(
        "hasTextEffect".into(),
        serde_json::json!(
            shape
                .child("txBody")
                .is_some_and(|body| contains_nonempty_descendant(body, &["effectLst"]))
        ),
    );
    metrics.insert(
        "inheritedFontRunCount".into(),
        serde_json::json!(inherited_runs),
    );
    metrics.insert(
        "isPlaceholder".into(),
        serde_json::json!(placeholder_type.is_some()),
    );
    if let Some(placeholder_type) = placeholder_type.as_ref() {
        metrics.insert(
            "placeholderType".into(),
            serde_json::json!(placeholder_type),
        );
    }
    metrics.insert(
        "estimatedLinesNeeded".into(),
        serde_json::json!(estimated_lines),
    );
    metrics.insert("capacityLines".into(), serde_json::json!(capacity_lines));
    if let Some(parent_group) = parent {
        metrics.insert("localXEmu".into(), serde_json::json!(local_x));
        metrics.insert("localYEmu".into(), serde_json::json!(local_y));
        metrics.insert("localWEmu".into(), serde_json::json!(local_w));
        metrics.insert("localHEmu".into(), serde_json::json!(local_h));
        metrics.insert(
            "groupXEmu".into(),
            serde_json::json!(parent_group.bounds.x * canvas_width),
        );
        metrics.insert(
            "groupYEmu".into(),
            serde_json::json!(parent_group.bounds.y * canvas_height),
        );
        metrics.insert(
            "groupWEmu".into(),
            serde_json::json!(parent_group.bounds.w * canvas_width),
        );
        metrics.insert(
            "groupHEmu".into(),
            serde_json::json!(parent_group.bounds.h * canvas_height),
        );
        metrics.insert("groupChXEmu".into(), serde_json::json!(parent_group.ch_x));
        metrics.insert("groupChYEmu".into(), serde_json::json!(parent_group.ch_y));
        metrics.insert("groupChWEmu".into(), serde_json::json!(parent_group.ch_w));
        metrics.insert("groupChHEmu".into(), serde_json::json!(parent_group.ch_h));
        metrics.insert("parentGroupId".into(), serde_json::json!(parent_group.id));
    }
    Some(Shape {
        id,
        name,
        kind: if connector {
            "connector"
        } else if text.is_empty() {
            "shape"
        } else {
            "text"
        }
        .into(),
        unit_index: slide_index,
        group_path: context.group_path.clone(),
        bounds,
        text,
        metrics,
        estimated_lines,
        capacity_lines,
        font_size,
        parent: parent.cloned(),
        placeholder_type,
        connector,
    })
}

fn intersection(left: &BoxValue, right: &BoxValue) -> Option<BoxValue> {
    let x = left.x.max(right.x);
    let y = left.y.max(right.y);
    let right_edge = left.right.min(right.right);
    let bottom_edge = left.bottom.min(right.bottom);
    if right_edge - x <= 0.0 || bottom_edge - y <= 0.0 {
        return None;
    }
    Some(box_at(x, y, right_edge - x, bottom_edge - y))
}

fn contains(outer: &BoxValue, inner: &BoxValue) -> bool {
    outer.x <= inner.x
        && outer.y <= inner.y
        && outer.right >= inner.right
        && outer.bottom >= inner.bottom
}

fn region_from_box(value: &BoxValue) -> Region {
    Region {
        x: round4(value.x),
        y: round4(value.y),
        w: round4(value.w),
        h: round4(value.h),
        right: Some(round4(value.right)),
        bottom: Some(round4(value.bottom)),
    }
}

fn compact_region(value: &BoxValue) -> Region {
    let x = value.x.clamp(0.0, 1.0);
    let y = value.y.clamp(0.0, 1.0);
    Region {
        x: round4(x),
        y: round4(y),
        w: round4((1.0 - x).min(value.w).max(0.0)),
        h: round4((1.0 - y).min(value.h).max(0.0)),
        right: None,
        bottom: None,
    }
}

fn is_accent_bar(shape: &Shape) -> bool {
    shape.text.trim().is_empty()
        && shape.bounds.y.abs() <= 0.002
        && shape.bounds.x.abs() <= 0.002
        && shape.bounds.h <= 0.02
        && shape.bounds.w >= 0.98
}

fn is_off_canvas(shape: &Shape) -> bool {
    shape.bounds.x < 0.0
        || shape.bounds.y < 0.0
        || shape.bounds.right > 1.0
        || shape.bounds.bottom > 1.0
}

fn is_offslide_title(shape: &Shape) -> bool {
    is_off_canvas(shape)
        && matches!(
            shape.placeholder_type.as_deref(),
            Some("title" | "ctrTitle")
        )
}

fn is_template_margin_element(shape: &Shape) -> bool {
    shape.placeholder_type.is_some() || is_accent_bar(shape)
}

#[allow(clippy::too_many_arguments)]
fn add_anomaly(
    output: &mut Vec<Anomaly>,
    slide: usize,
    sequence: &mut usize,
    code: &str,
    severity: &str,
    targets: Vec<String>,
    message: String,
    evidence: serde_json::Value,
    region: Region,
) {
    *sequence += 1;
    output.push(Anomaly {
        id: format!("{slide}-{}-{}", code.to_ascii_lowercase(), sequence),
        code: code.into(),
        severity: severity.into(),
        unit_index: slide,
        target_ids: targets,
        message,
        evidence,
        region,
    });
}

const MARGIN_TOLERANCE: f64 = 0.0001;

fn detect_anomalies(slide: usize, shapes: &[Shape], safe: [f64; 4]) -> Vec<Anomaly> {
    let mut output = Vec::new();
    let mut sequence = 0;
    for shape in shapes {
        let has_text =
            !shape.text.trim().is_empty() && shape.kind != "table" && !is_offslide_title(shape);
        if has_text && shape.estimated_lines > shape.capacity_lines {
            add_anomaly(
                &mut output,
                slide,
                &mut sequence,
                "TEXT_BOX_OVERFLOW_ESTIMATED",
                "error",
                vec![shape.id.clone()],
                format!(
                    "{} needs about {} lines but the box holds about {}.",
                    shape.name, shape.estimated_lines, shape.capacity_lines
                ),
                serde_json::json!({"shapeName":shape.name,"charCount":shape.text.len(),"fontSizePt":shape.font_size,"estimatedLinesNeeded":shape.estimated_lines,"capacityLines":shape.capacity_lines}),
                compact_region(&shape.bounds),
            );
        } else if has_text && shape.estimated_lines >= (shape.capacity_lines * 0.85).floor() {
            add_anomaly(
                &mut output,
                slide,
                &mut sequence,
                "TEXT_BOX_TIGHT",
                "warning",
                vec![shape.id.clone()],
                format!("{} is close to its estimated text capacity.", shape.name),
                serde_json::json!({"shapeName":shape.name,"charCount":shape.text.len(),"fontSizePt":shape.font_size,"estimatedLinesNeeded":shape.estimated_lines,"capacityLines":shape.capacity_lines}),
                compact_region(&shape.bounds),
            );
        }
        let off_canvas = shape.bounds.x < 0.0
            || shape.bounds.y < 0.0
            || shape.bounds.right > 1.0
            || shape.bounds.bottom > 1.0;
        // Shapes placed exactly on the margin must not be flagged by floating-point error.
        let margin = shape.bounds.x < safe[0] - MARGIN_TOLERANCE
            || shape.bounds.y < safe[2] - MARGIN_TOLERANCE
            || shape.bounds.right > 1.0 - safe[1] + MARGIN_TOLERANCE
            || shape.bounds.bottom > 1.0 - safe[3] + MARGIN_TOLERANCE;
        if (off_canvas || margin)
            && shape.bounds.w * shape.bounds.h < 0.7
            && !is_template_margin_element(shape)
        {
            add_anomaly(
                &mut output,
                slide,
                &mut sequence,
                "SAFE_MARGIN_VIOLATION",
                if off_canvas { "error" } else { "warning" },
                vec![shape.id.clone()],
                format!(
                    "{} is outside the slide canvas or configured safe margin.",
                    shape.name
                ),
                serde_json::json!({"shapeName":shape.name,"charCount":shape.text.len(),"fontSizePt":shape.font_size,"estimatedLinesNeeded":shape.estimated_lines,"capacityLines":shape.capacity_lines,"x":shape.bounds.x,"y":shape.bounds.y,"right":shape.bounds.right,"bottom":shape.bounds.bottom,"offCanvas":off_canvas}),
                compact_region(&shape.bounds),
            );
        }
        if let Some(parent) = &shape.parent {
            let overflow_left = (parent.bounds.x - shape.bounds.x).max(0.0);
            let overflow_right = (shape.bounds.right - parent.bounds.right).max(0.0);
            let overflow_top = (parent.bounds.y - shape.bounds.y).max(0.0);
            let overflow_bottom = (shape.bounds.bottom - parent.bounds.bottom).max(0.0);
            if overflow_left
                .max(overflow_right)
                .max(overflow_top)
                .max(overflow_bottom)
                > 0.002
            {
                let region = box_at(
                    shape.bounds.x.min(parent.bounds.x),
                    shape.bounds.y.min(parent.bounds.y),
                    shape.bounds.right.max(parent.bounds.right)
                        - shape.bounds.x.min(parent.bounds.x),
                    shape.bounds.bottom.max(parent.bounds.bottom)
                        - shape.bounds.y.min(parent.bounds.y),
                );
                add_anomaly(
                    &mut output,
                    slide,
                    &mut sequence,
                    "GROUP_CHILD_OVERFLOW",
                    "error",
                    vec![shape.id.clone(), parent.id.clone()],
                    format!(
                        "{} extends outside parent group {}.",
                        shape.name, parent.name
                    ),
                    serde_json::json!({"parentGroupId":parent.id,"parentGroupName":parent.name,"overflowLeft":round4(overflow_left),"overflowRight":round4(overflow_right),"overflowTop":round4(overflow_top),"overflowBottom":round4(overflow_bottom)}),
                    compact_region(&region),
                );
            }
        }
    }
    let candidates: Vec<&Shape> = shapes
        .iter()
        .filter(|shape| shape.bounds.w * shape.bounds.h < 0.7 && !shape.connector)
        .collect();
    for left_index in 0..candidates.len() {
        for right_index in left_index + 1..candidates.len() {
            let left = candidates[left_index];
            let right = candidates[right_index];
            if (left.kind != "text" && contains(&left.bounds, &right.bounds))
                || (right.kind != "text" && contains(&right.bounds, &left.bounds))
            {
                continue;
            }
            let Some(overlap) = intersection(&left.bounds, &right.bounds) else {
                continue;
            };
            let overlap_area = overlap.w * overlap.h;
            let ratio = (overlap_area / (left.bounds.w * left.bounds.h))
                .max(overlap_area / (right.bounds.w * right.bounds.h));
            let severity = if (left.kind == "text" && right.kind == "text") || ratio > 0.03 {
                "error"
            } else {
                "warning"
            };
            add_anomaly(
                &mut output,
                slide,
                &mut sequence,
                "SHAPE_OVERLAP",
                severity,
                vec![left.id.clone(), right.id.clone()],
                format!(
                    "{} overlaps {} by {}% of the smaller shape ratio.",
                    left.name,
                    right.name,
                    round4(ratio * 100.0)
                ),
                serde_json::json!({"overlapRatio":round4(ratio),"leftShape":left.name,"rightShape":right.name}),
                region_from_box(&overlap),
            );
        }
    }
    output
}

fn scan_pptx(bytes: &[u8], safe: [f64; 4]) -> Result<ScanOutput, String> {
    let entries = unzip_entries(bytes)?;
    let presentation = parse_xml(&read_entry(&entries, "ppt/presentation.xml")?)?;
    let slide_size = presentation
        .child("sldSz")
        .ok_or("Invalid PPTX: slide size is missing")?;
    let canvas_width = number(Some(slide_size), "cx", 12_192_000.0);
    let canvas_height = number(Some(slide_size), "cy", 6_858_000.0);
    let relationships = parse_xml(&read_entry(&entries, "ppt/_rels/presentation.xml.rels")?)?;
    let relationship_map: HashMap<String, String> = relationships
        .children("Relationship")
        .into_iter()
        .map(|node| (node.attr("Id"), resolve_target(&node.attr("Target"))))
        .filter(|(id, _)| !id.is_empty())
        .collect();
    let slide_ids = presentation
        .child("sldIdLst")
        .map(|node| node.children("sldId"))
        .unwrap_or_default();
    let mut units = Vec::new();
    let mut anomalies = Vec::new();
    for (index, slide_id) in slide_ids.into_iter().enumerate() {
        let slide_index = index + 1;
        let relationship_id = slide_id.attr("r:id").to_string();
        let Some(source_path) = relationship_map.get(&relationship_id).cloned() else {
            return Err(format!(
                "Invalid PPTX: relationship {relationship_id} has no slide target"
            ));
        };
        let slide = parse_xml(&read_entry(&entries, &source_path)?)?;
        let hidden = matches!(
            slide.attr("show").to_ascii_lowercase().as_str(),
            "0" | "false"
        );
        let chart_parts = chart_parts_for_slide(&entries, &source_path);
        let mut shapes = Vec::new();
        if let Some(tree) = slide.child("cSld").and_then(|node| node.child("spTree")) {
            collect_shapes(
                tree,
                slide_index,
                canvas_width,
                canvas_height,
                &root_transform(),
                None,
                &chart_parts,
                &mut shapes,
                &mut 0,
            );
        }
        anomalies.extend(detect_anomalies(slide_index, &shapes, safe));
        units.push(Unit {
            index: slide_index,
            name: format!("Slide {slide_index}"),
            hidden,
            source_path,
            shapes,
        });
    }
    Ok(ScanOutput {
        provider: "openxml-pptx".into(),
        canvas: serde_json::json!({"width":canvas_width,"height":canvas_height,"aspectRatio":round4(canvas_width / canvas_height)}),
        units,
        anomalies,
    })
}

unsafe fn read_bytes<'a>(pointer: *const u8, length: usize) -> &'a [u8] {
    unsafe { slice::from_raw_parts(pointer, length) }
}
fn allocation_layout(length: usize) -> Layout {
    Layout::from_size_align(length.max(1), 1).expect("allocation layout is valid")
}
fn return_bytes(mut bytes: Vec<u8>) -> u64 {
    let length = bytes.len();
    let pointer = slidex_ray_alloc(length);
    if length > 0 {
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer, length) };
    }
    bytes.clear();
    ((pointer as usize as u64) << 32) | length as u64
}

#[unsafe(no_mangle)]
pub extern "C" fn slidex_ray_alloc(length: usize) -> *mut u8 {
    let pointer = unsafe { alloc(allocation_layout(length)) };
    if pointer.is_null() {
        handle_alloc_error(allocation_layout(length));
    }
    pointer
}

/// # Safety
/// `pointer` must come from `slidex_ray_alloc` with the same `length` and must not have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn slidex_ray_free(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        unsafe { dealloc(pointer, allocation_layout(length)) };
    }
}

/// # Safety
/// `pointer` must address `length` readable bytes. The returned allocation uses the packed pointer/length contract and must be freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn slidex_ray_scan_pptx(
    pointer: *const u8,
    length: usize,
    left: f64,
    right: f64,
    top: f64,
    bottom: f64,
) -> u64 {
    let result = scan_pptx(
        unsafe { read_bytes(pointer, length) },
        [left, right, top, bottom],
    )
    .unwrap_or_else(|error| ScanOutput {
        provider: format!("error: {error}"),
        canvas: serde_json::json!({}),
        units: Vec::new(),
        anomalies: Vec::new(),
    });
    return_bytes(serde_json::to_vec(&result).unwrap_or_else(|_| b"{}".to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_prefixed_xml_entities() {
        let root = parse_xml(
            "<p:sld show='0'><p:cSld><p:cNvPr id='2' name='A &amp; B'/></p:cSld></p:sld>",
        )
        .unwrap();
        assert_eq!(root.attr("show"), "0");
        assert_eq!(
            root.child("cSld")
                .and_then(|node| node.child("cNvPr"))
                .map(|node| node.attr("name")),
            Some("A & B".into())
        );
    }

    #[test]
    fn normalizes_zip_paths() {
        assert_eq!(
            normalize_path("ppt/slides/../slides/slide1.xml"),
            "ppt/slides/slide1.xml"
        );
    }
}
