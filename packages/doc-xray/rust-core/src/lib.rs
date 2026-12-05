use flate2::read::DeflateDecoder;
use serde::Serialize;
use std::alloc::{Layout, alloc, dealloc, handle_alloc_error};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::slice;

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

    fn descendants(&self, name: &str) -> Vec<&XmlNode> {
        fn visit<'a>(node: &'a XmlNode, name: &str, output: &mut Vec<&'a XmlNode>) {
            for child in &node.children {
                if local_name(&child.name) == name {
                    output.push(child);
                }
                visit(child, name, output);
            }
        }
        let mut output = Vec::new();
        visit(self, name, &mut output);
        output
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
fn xml_text(node: &XmlNode) -> String {
    let mut output = node.text.clone();
    for child in &node.children {
        output.push_str(&xml_text(child));
    }
    output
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
fn unzip_entries(
    bytes: &[u8],
    max_entries: usize,
    max_expanded_bytes: usize,
) -> Result<HashMap<String, Vec<u8>>, String> {
    let end = (0..=bytes.len().saturating_sub(22))
        .rev()
        .find(|offset| bytes.get(*offset..offset + 4) == Some(b"PK\x05\x06"))
        .ok_or("Invalid ZIP: end of central directory is missing")?;
    let count = read_u16(bytes, end + 10).ok_or("Invalid ZIP entry count")? as usize;
    let central_size = read_u32(bytes, end + 12).ok_or("Invalid ZIP directory size")? as usize;
    let central_offset = read_u32(bytes, end + 16).ok_or("Invalid ZIP directory offset")? as usize;
    if central_offset + central_size > bytes.len() {
        return Err("Invalid ZIP directory bounds".into());
    }
    if count > max_entries {
        return Err(format!(
            "DOCX archive entry limit exceeded: {count} > {max_entries}"
        ));
    }
    let mut cursor = central_offset;
    let mut output = HashMap::new();
    let mut expanded = 0_usize;
    for _ in 0..count {
        if bytes.get(cursor..cursor + 4) != Some(b"PK\x01\x02") {
            return Err("Invalid ZIP central entry".into());
        }
        let method = read_u16(bytes, cursor + 10).ok_or("Invalid ZIP method")?;
        let compressed_size =
            read_u32(bytes, cursor + 20).ok_or("Invalid compressed size")? as usize;
        let name_length = read_u16(bytes, cursor + 28).ok_or("Invalid ZIP name length")? as usize;
        let extra_length = read_u16(bytes, cursor + 30).ok_or("Invalid ZIP extra length")? as usize;
        let comment_length =
            read_u16(bytes, cursor + 32).ok_or("Invalid ZIP comment length")? as usize;
        let local_offset = read_u32(bytes, cursor + 42).ok_or("Invalid ZIP local offset")? as usize;
        let name_start = cursor + 46;
        let name = String::from_utf8(
            bytes
                .get(name_start..name_start + name_length)
                .unwrap_or_default()
                .to_vec(),
        )
        .map_err(|_| "Invalid ZIP entry name")?;
        let local_name_length =
            read_u16(bytes, local_offset + 26).ok_or("Invalid local name length")? as usize;
        let local_extra_length =
            read_u16(bytes, local_offset + 28).ok_or("Invalid local extra length")? as usize;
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
        expanded += decoded.len();
        if expanded > max_expanded_bytes {
            return Err(format!(
                "DOCX expanded byte limit exceeded: {expanded} > {max_expanded_bytes}"
            ));
        }
        output.insert(name, decoded);
        cursor = name_start + name_length + extra_length + comment_length;
    }
    Ok(output)
}
fn read_entry(entries: &HashMap<String, Vec<u8>>, path: &str) -> Result<String, String> {
    let bytes = entries
        .get(path)
        .ok_or_else(|| format!("Invalid DOCX: missing {path}"))?;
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
fn resolve_part(base: &str, target: &str) -> String {
    let cleaned = target.trim_start_matches('/');
    if cleaned.starts_with("word/") {
        normalize_path(cleaned)
    } else {
        normalize_path(&format!("{}/{}", parent_path(base), cleaned))
    }
}
fn parent_path(path: &str) -> &str {
    path.rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("")
}
fn parse_docx_xml(source: &str, max_entities: usize) -> Result<XmlNode, String> {
    if source.contains("<!DOCTYPE") || source.contains("<!ENTITY") {
        return Err("DOCX XML entities and DOCTYPE declarations are not allowed.".into());
    }
    let entity_count = source
        .match_indices('&')
        .filter(|(index, _)| source[*index..].find(';').is_some_and(|end| end > 1))
        .count();
    if entity_count > max_entities {
        return Err(format!(
            "DOCX XML entity limit exceeded: {entity_count} > {max_entities}."
        ));
    }
    parse_xml(source)
}

fn legacy_xml_text(source: &str, max_entities: usize) -> Option<String> {
    let root = parse_docx_xml(source, max_entities).ok()?;
    let version = source
        .strip_prefix("<?xml")
        .and_then(|declaration| {
            declaration
                .find("?>")
                .map(|end| declaration[..end].to_string())
        })
        .and_then(|declaration| {
            declaration.find("version=\"").and_then(|start| {
                let value = &declaration[start + "version=\"".len()..];
                value
                    .split_once('"')
                    .map(|(version, _)| version.to_string())
            })
        })
        .unwrap_or_default();
    let attributes = root.attributes.values().cloned().collect::<String>();
    Some(format!("{version}{}{attributes}", xml_text(&root)))
}

#[derive(Debug, Serialize)]
struct Shape {
    id: String,
    name: String,
    kind: String,
    #[serde(rename = "unitIndex")]
    unit_index: usize,
    #[serde(rename = "box")]
    bounds: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    metrics: serde_json::Value,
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
}
#[derive(Debug, Serialize)]
struct ScanOutput {
    provider: String,
    units: Vec<Unit>,
    anomalies: Vec<Anomaly>,
}

fn relationship_map(
    entries: &HashMap<String, Vec<u8>>,
    max_entities: usize,
) -> Result<HashMap<String, (String, String)>, String> {
    let path = "word/_rels/document.xml.rels";
    let Some(_) = entries.get(path) else {
        return Ok(HashMap::new());
    };
    let root = parse_docx_xml(&read_entry(entries, path)?, max_entities)?;
    Ok(root
        .descendants("Relationship")
        .into_iter()
        .filter_map(|node| {
            let id = node.attr("Id");
            let target = node.attr("Target");
            let relation_type = node.attr("Type");
            (!id.is_empty() && !target.is_empty()).then(|| {
                (
                    id,
                    (resolve_part("word/document.xml", &target), relation_type),
                )
            })
        })
        .collect())
}
fn collect_paragraphs(root: &XmlNode, shapes: &mut Vec<Shape>) {
    let mut paragraph = 0;
    fn visit(node: &XmlNode, paragraph: &mut usize, shapes: &mut Vec<Shape>) {
        for element in node.children("p") {
            *paragraph += 1;
            shapes.push(Shape {
                id: format!("docx-p{}", paragraph),
                name: format!("Paragraph {}", paragraph),
                kind: "text".into(),
                unit_index: 1,
                bounds: serde_json::json!({"x":0,"y":0,"w":0,"h":0}),
                text: Some(element.children("t").into_iter().map(xml_text).collect::<String>()),
                metrics: serde_json::json!({"part":"docx","paragraph":paragraph,"type":"paragraph"}),
            });
        }
        for child in &node.children {
            if local_name(&child.name) != "p" {
                visit(child, paragraph, shapes);
            }
        }
    }
    visit(root, &mut paragraph, shapes);
}
fn collect_tables(root: &XmlNode, shapes: &mut Vec<Shape>) {
    for (index, table) in root
        .children("body")
        .into_iter()
        .flat_map(|body| body.children("tbl"))
        .enumerate()
    {
        shapes.push(Shape {
            id: format!("docx-table{}", index + 1),
            name: format!("Table {}", index + 1),
            kind: "other".into(),
            unit_index: 1,
            bounds: serde_json::json!({"x":0,"y":0,"w":0,"h":0}),
            text: Some(xml_text(table)),
            metrics: serde_json::json!({"table":index + 1,"rows":table.descendants("tr").len(),"type":"table"}),
        });
    }
}
fn collect_images(
    root: &XmlNode,
    relationships: &HashMap<String, (String, String)>,
    shapes: &mut Vec<Shape>,
) {
    for blip in root.descendants("blip") {
        let relationship_id = blip.attr("embed");
        let index = shapes
            .iter()
            .filter(|shape| {
                shape.metrics.get("type").and_then(|value| value.as_str()) == Some("image")
            })
            .count()
            + 1;
        shapes.push(Shape {
            id: format!("docx-image{index}"),
            name: format!("Image {index}"),
            kind: "image".into(),
            unit_index: 1,
            bounds: serde_json::json!({"x":0,"y":0,"w":0,"h":0}),
            text: None,
            metrics: serde_json::json!({"relationshipId":relationship_id,"target":relationships.get(&relationship_id).map(|(target, _)| target).cloned().unwrap_or_default(),"type":"image"}),
        });
    }
}
fn add_anomaly(
    anomalies: &mut Vec<Anomaly>,
    code: &str,
    targets: Vec<String>,
    message: String,
    evidence: serde_json::Value,
) {
    anomalies.push(Anomaly {
        id: format!("docx-{}-{}", code.to_ascii_lowercase(), anomalies.len() + 1),
        code: code.into(),
        severity: "error".into(),
        unit_index: 1,
        target_ids: targets,
        message,
        evidence,
    });
}
fn scan_docx(
    bytes: &[u8],
    max_entries: usize,
    max_expanded_bytes: usize,
    max_entities: usize,
) -> Result<ScanOutput, String> {
    let entries = unzip_entries(bytes, max_entries, max_expanded_bytes)?;
    let document_text = read_entry(&entries, "word/document.xml")?;
    let document = parse_docx_xml(&document_text, max_entities)?;
    let relationships = relationship_map(&entries, max_entities)?;
    let valid_numbering = if let Some(bytes) = entries.get("word/numbering.xml") {
        let numbering = parse_docx_xml(&String::from_utf8_lossy(bytes), max_entities)?;
        numbering
            .descendants("num")
            .into_iter()
            .map(|node| node.attr("numId"))
            .filter(|id| !id.is_empty())
            .collect::<HashSet<_>>()
    } else {
        HashSet::new()
    };
    let mut shapes = Vec::new();
    let mut anomalies = Vec::new();
    let body = document.child("body");
    if let Some(body) = body {
        collect_paragraphs(body, &mut shapes);
    }
    collect_tables(&document, &mut shapes);
    collect_images(&document, &relationships, &mut shapes);
    for (id, (target, relation_type)) in &relationships {
        if !entries.contains_key(target) {
            add_anomaly(
                &mut anomalies,
                "BROKEN_RELATIONSHIP",
                vec![],
                format!("Relationship {id} points to missing part {target}."),
                serde_json::json!({"relationshipId":id,"target":target,"relationshipType":relation_type}),
            );
        }
    }
    let mut referenced_ids = HashSet::new();
    if let Some(body) = body {
        for id_node in body.descendants("numId") {
            let id = id_node.attr("val");
            if !id.is_empty() {
                referenced_ids.insert(id);
            }
        }
        for reference in body.descendants("headerReference") {
            let relation_id = reference.attr("r:id");
            let identity = format!("header{}", reference.attr("type"));
            let target = relationships
                .get(&relation_id)
                .map(|(target, _)| target)
                .cloned()
                .unwrap_or_default();
            let index = shapes
                .iter()
                .filter(|shape| {
                    shape.metrics.get("type").and_then(|value| value.as_str()) == Some("header")
                })
                .count()
                + 1;
            let text = entries
                .get(&target)
                .and_then(|bytes| legacy_xml_text(&String::from_utf8_lossy(bytes), max_entities));
            shapes.push(Shape { id: format!("docx-header{index}"), name: format!("header {index}"), kind: "other".into(), unit_index: 1, bounds: serde_json::json!({"x":0,"y":0,"w":0,"h":0}), text, metrics: serde_json::json!({"type":"header","identity":identity,"relationshipId":relation_id,"target":target}) });
            if relation_id.is_empty() || target.is_empty() || !entries.contains_key(&target) {
                add_anomaly(
                    &mut anomalies,
                    "BROKEN_RELATIONSHIP",
                    vec![format!("docx-header{index}")],
                    format!(
                        "The header reference {} cannot be resolved.",
                        if relation_id.is_empty() {
                            "(missing)"
                        } else {
                            &relation_id
                        }
                    ),
                    serde_json::json!({"relationshipId":relation_id,"target":target,"kind":"header"}),
                );
            }
        }
        for reference in body.descendants("footerReference") {
            let relation_id = reference.attr("r:id");
            let identity = format!("footer{}", reference.attr("type"));
            let target = relationships
                .get(&relation_id)
                .map(|(target, _)| target)
                .cloned()
                .unwrap_or_default();
            let index = shapes
                .iter()
                .filter(|shape| {
                    shape.metrics.get("type").and_then(|value| value.as_str()) == Some("footer")
                })
                .count()
                + 1;
            let text = entries
                .get(&target)
                .and_then(|bytes| legacy_xml_text(&String::from_utf8_lossy(bytes), max_entities));
            shapes.push(Shape { id: format!("docx-footer{index}"), name: format!("footer {index}"), kind: "other".into(), unit_index: 1, bounds: serde_json::json!({"x":0,"y":0,"w":0,"h":0}), text, metrics: serde_json::json!({"type":"footer","identity":identity,"relationshipId":relation_id,"target":target}) });
            if relation_id.is_empty() || target.is_empty() || !entries.contains_key(&target) {
                add_anomaly(
                    &mut anomalies,
                    "BROKEN_RELATIONSHIP",
                    vec![format!("docx-footer{index}")],
                    format!(
                        "The footer reference {} cannot be resolved.",
                        if relation_id.is_empty() {
                            "(missing)"
                        } else {
                            &relation_id
                        }
                    ),
                    serde_json::json!({"relationshipId":relation_id,"target":target,"kind":"footer"}),
                );
            }
        }
    }
    for id in referenced_ids {
        if !valid_numbering.contains(&id) {
            add_anomaly(
                &mut anomalies,
                "INVALID_NUMBERING_REFERENCE",
                vec![],
                format!("Numbering ID {id} is not defined in word/numbering.xml."),
                serde_json::json!({"numberingId":id}),
            );
        }
    }
    if let Some(body) = body
        && let Some(section) = body.child("sectPr")
    {
        let page_start = section
            .child("pgNumType")
            .map(|node| node.attr("start"))
            .unwrap_or_default();
        shapes.push(Shape {
            id: "docx-section1".into(),
            name: "Section 1".into(),
            kind: "other".into(),
            unit_index: 1,
            bounds: serde_json::json!({"x":0,"y":0,"w":0,"h":0}),
            text: None,
            metrics: serde_json::json!({"type":"section","pageStart":page_start}),
        });
    }
    Ok(ScanOutput {
        provider: "openxml-docx".into(),
        units: vec![Unit {
            index: 1,
            name: "fixture.docx".into(),
            hidden: false,
            source_path: "word/document.xml".into(),
            shapes,
        }],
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
    let pointer = doc_xray_alloc(length);
    if length > 0 {
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer, length) };
    }
    bytes.clear();
    ((pointer as usize as u64) << 32) | length as u64
}
#[unsafe(no_mangle)]
pub extern "C" fn doc_xray_alloc(length: usize) -> *mut u8 {
    let pointer = unsafe { alloc(allocation_layout(length)) };
    if pointer.is_null() {
        handle_alloc_error(allocation_layout(length));
    }
    pointer
}
/// # Safety
/// `pointer` must come from `doc_xray_alloc` with the same `length` and must not have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn doc_xray_free(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        unsafe { dealloc(pointer, allocation_layout(length)) };
    }
}
/// # Safety
/// `pointer` must address `length` readable bytes. The returned pointer and length are packed into the result and must be freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn doc_xray_scan_docx(
    pointer: *const u8,
    length: usize,
    max_entries: usize,
    max_expanded_bytes: usize,
    max_entities: usize,
) -> u64 {
    let result = scan_docx(
        unsafe { read_bytes(pointer, length) },
        max_entries,
        max_expanded_bytes,
        max_entities,
    )
    .unwrap_or_else(|error| ScanOutput {
        provider: format!("error: {error}"),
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
        let root = parse_xml("<w:document><w:p><w:r><w:t>A &amp; B</w:t></w:r></w:p></w:document>")
            .unwrap();
        assert_eq!(xml_text(&root), "A & B");
    }
    #[test]
    fn normalizes_paths() {
        assert_eq!(
            normalize_path("word/parts/../media/x.png"),
            "word/media/x.png"
        );
    }
}
