use flate2::read::DeflateDecoder;
use serde::Serialize;
use std::alloc::{Layout, alloc, dealloc, handle_alloc_error};
use std::collections::HashMap;
use std::io::Read;
use std::slice;

#[derive(Debug, Serialize, PartialEq)]
struct ScanShape {
    id: String,
    name: String,
    text: String,
    formula: String,
    #[serde(rename = "columnWidth")]
    column_width: f64,
    #[serde(rename = "sharedIndex", skip_serializing_if = "Option::is_none")]
    shared_index: Option<String>,
    #[serde(skip_serializing_if = "Alignment::is_default")]
    alignment: Alignment,
    metrics: ShapeMetrics,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
struct Alignment {
    horizontal: String,
    wrap: bool,
    shrink: bool,
}

impl Alignment {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Debug, Serialize, PartialEq)]
struct ColumnRange {
    min: usize,
    max: usize,
    width: f64,
    hidden: bool,
}

#[derive(Debug, Serialize, PartialEq)]
struct ShapeMetrics {
    address: String,
    row: usize,
    column: usize,
    #[serde(rename = "valueType")]
    value_type: String,
    #[serde(rename = "hasFormula")]
    has_formula: bool,
}

#[derive(Debug, Serialize, PartialEq)]
struct ScanUnit {
    index: usize,
    name: String,
    hidden: bool,
    #[serde(rename = "sourcePath")]
    source_path: String,
    #[serde(rename = "mergeRanges")]
    merge_ranges: Vec<String>,
    columns: Vec<ColumnRange>,
    #[serde(rename = "defaultColumnWidth")]
    default_column_width: f64,
    shapes: Vec<ScanShape>,
}

#[derive(Debug, Serialize, PartialEq)]
struct ScanOutput {
    provider: String,
    units: Vec<ScanUnit>,
}

#[derive(Clone, Debug)]
struct Cell {
    id: String,
    address: String,
    row: usize,
    column: usize,
    column_width: f64,
    formula: String,
    shared_index: Option<String>,
    alignment: Alignment,
    value: String,
    value_type: String,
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

fn opening_tag(element: &str) -> &str {
    let mut quote = None;
    for (index, byte) in element.bytes().enumerate() {
        match quote {
            Some(open) if byte == open => quote = None,
            Some(_) => {}
            None if byte == b'"' || byte == b'\'' => quote = Some(byte),
            None if byte == b'>' => return &element[..=index],
            None => {}
        }
    }
    element
}

// Only the element's own attributes: a child such as <f t="shared"> must not supply the cell's "t".
fn attr(element: &str, name: &str) -> String {
    let tag = opening_tag(element);
    for quote in ['"', '\''] {
        let marker = format!("{name}={quote}");
        for (start, _) in tag.match_indices(&marker) {
            if !matches!(
                tag[..start].chars().next_back(),
                Some(previous) if previous.is_whitespace() || previous == ':'
            ) {
                continue;
            }
            let value = &tag[start + marker.len()..];
            if let Some(end) = value.find(quote) {
                return decode_entities(&value[..end]);
            }
        }
    }
    String::new()
}

fn strip_tags(value: &str) -> String {
    let mut output = String::new();
    let mut inside = false;
    for character in value.chars() {
        match character {
            '<' => inside = true,
            '>' => inside = false,
            _ if !inside => output.push(character),
            _ => {}
        }
    }
    decode_entities(&output)
}

fn elements<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let mut output = Vec::new();
    let mut cursor = 0;
    while let Some(relative) = xml[cursor..].find('<') {
        let start = cursor + relative;
        let name_start = start + 1;
        let Some(first) = xml.as_bytes().get(name_start) else {
            break;
        };
        if matches!(first, b'/' | b'!' | b'?') {
            cursor = name_start + 1;
            continue;
        }
        let name_end = xml[name_start..]
            .find(|character: char| {
                !character.is_ascii_alphanumeric() && !matches!(character, '_' | '-' | ':')
            })
            .map(|offset| name_start + offset)
            .unwrap_or(xml.len());
        let qualified_name = &xml[name_start..name_end];
        let local_name = qualified_name.rsplit(':').next().unwrap_or(qualified_name);
        if local_name != tag {
            cursor = name_end.max(name_start + 1);
            continue;
        }
        let Some(end_relative) = xml[name_end..].find('>') else {
            break;
        };
        let end = name_end + end_relative;
        if xml[..=end].ends_with("/>") {
            output.push(&xml[start..=end]);
            cursor = end + 1;
            continue;
        }
        let closing = format!("</{qualified_name}>");
        if let Some(close_relative) = xml[end + 1..].find(&closing) {
            let close_end = end + 1 + close_relative + closing.len();
            output.push(&xml[start..close_end]);
            cursor = close_end;
            continue;
        }
        cursor = end + 1;
    }
    output
}

fn first_text(element: &str, tag: &str) -> String {
    elements(element, tag)
        .first()
        .map(|value| strip_tags(value))
        .unwrap_or_default()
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
        .ok_or_else(|| format!("Invalid XLSX: missing {path}"))?;
    String::from_utf8(bytes.clone()).map_err(|error| format!("UTF-8 {path}: {error}"))
}

fn resolve_target(base: &str, target: &str) -> String {
    let target = target.trim_start_matches('/');
    if target.starts_with("xl/") {
        return normalize_path(target);
    }
    normalize_path(&format!("{base}/{target}"))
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

fn column_number(letters: &str) -> usize {
    letters
        .bytes()
        .fold(0, |total, byte| total * 26 + (byte - b'A' + 1) as usize)
}

fn address_parts(address: &str) -> Option<(usize, usize)> {
    let address = address.trim_start_matches('$');
    let split = address.find(|character: char| character.is_ascii_digit())?;
    let letters = address[..split].trim_end_matches('$').to_ascii_uppercase();
    let row = address[split..].parse::<usize>().ok()?;
    if letters.is_empty() || !letters.bytes().all(|byte| byte.is_ascii_uppercase()) {
        return None;
    }
    Some((column_number(&letters), row))
}

// Japanese workbooks store furigana in <rPh>; it is not part of the cell text.
fn without_phonetics(element: &str) -> String {
    let mut output = element.to_string();
    for phonetic in elements(element, "rPh") {
        output = output.replace(phonetic, "");
    }
    output
}

fn parse_shared_strings(xml: Option<&str>) -> Vec<String> {
    xml.map(|value| {
        elements(value, "si")
            .into_iter()
            .map(|item| strip_tags(&without_phonetics(item)))
            .collect()
    })
    .unwrap_or_default()
}

fn flag(element: &str, name: &str) -> bool {
    matches!(attr(element, name).as_str(), "1" | "true")
}

fn parse_alignments(styles: &str) -> Vec<Alignment> {
    let Some(cell_formats) = elements(styles, "cellXfs").first().copied() else {
        return Vec::new();
    };
    elements(cell_formats, "xf")
        .into_iter()
        .map(|format| {
            elements(format, "alignment")
                .first()
                .map(|element| {
                    let horizontal = attr(element, "horizontal");
                    Alignment {
                        wrap: flag(element, "wrapText")
                            || matches!(horizontal.as_str(), "justify" | "distributed"),
                        shrink: flag(element, "shrinkToFit"),
                        horizontal,
                    }
                })
                .unwrap_or_default()
        })
        .collect()
}

struct Sheet {
    cells: Vec<Cell>,
    merge_ranges: Vec<String>,
    columns: Vec<ColumnRange>,
    default_column_width: f64,
}

fn parse_cells(xml: &str, sheet_id: &str, shared: &[String], alignments: &[Alignment]) -> Sheet {
    let default_column_width = elements(xml, "sheetFormatPr")
        .first()
        .and_then(|element| attr(element, "defaultColWidth").parse::<f64>().ok())
        .unwrap_or(8.43);
    let columns: Vec<ColumnRange> = elements(xml, "col")
        .into_iter()
        .map(|element| ColumnRange {
            min: attr(element, "min").parse::<usize>().unwrap_or(1),
            max: attr(element, "max").parse::<usize>().unwrap_or(1),
            width: attr(element, "width")
                .parse::<f64>()
                .unwrap_or(default_column_width),
            hidden: flag(element, "hidden"),
        })
        .collect();
    let mut cells = Vec::new();
    for element in elements(xml, "c") {
        let address = attr(element, "r").to_ascii_uppercase();
        let Some((column, row)) = address_parts(&address) else {
            continue;
        };
        let value_type = attr(element, "t");
        let raw_value = first_text(element, "v");
        let formula = first_text(element, "f");
        let shared_index = elements(element, "f")
            .first()
            .filter(|formula| attr(formula, "t") == "shared")
            .map(|formula| attr(formula, "si"));
        let value = if value_type == "s" {
            raw_value
                .parse::<usize>()
                .ok()
                .and_then(|index| shared.get(index))
                .cloned()
                .unwrap_or_default()
        } else if value_type == "inlineStr" {
            elements(&without_phonetics(element), "t")
                .into_iter()
                .map(strip_tags)
                .collect()
        } else {
            raw_value
        };
        let column_width = columns
            .iter()
            .find(|range| range.min <= column && column <= range.max)
            .map(|range| range.width)
            .unwrap_or(default_column_width);
        let alignment = attr(element, "s")
            .parse::<usize>()
            .ok()
            .and_then(|index| alignments.get(index))
            .cloned()
            .unwrap_or_default();
        cells.push(Cell {
            id: format!("{sheet_id}-c{address}"),
            address,
            row,
            column,
            column_width,
            formula,
            shared_index,
            alignment,
            value,
            value_type: if value_type.is_empty() {
                "n".into()
            } else {
                value_type
            },
        });
    }
    let merge_ranges = elements(xml, "mergeCell")
        .into_iter()
        .map(|element| attr(element, "ref"))
        .filter(|value| !value.is_empty())
        .collect();
    Sheet {
        cells,
        merge_ranges,
        columns,
        default_column_width,
    }
}

fn cell_shape(cell: &Cell) -> ScanShape {
    ScanShape {
        id: cell.id.clone(),
        name: cell.address.clone(),
        text: cell.value.clone(),
        formula: cell.formula.clone(),
        column_width: cell.column_width,
        shared_index: cell.shared_index.clone(),
        alignment: cell.alignment.clone(),
        metrics: ShapeMetrics {
            address: cell.address.clone(),
            row: cell.row,
            column: cell.column,
            value_type: cell.value_type.clone(),
            has_formula: !cell.formula.is_empty() || cell.shared_index.is_some(),
        },
    }
}

fn scan_xlsx(bytes: &[u8]) -> Result<ScanOutput, String> {
    let entries = unzip_entries(bytes)?;
    let workbook_path = entries
        .keys()
        .find(|name| name.eq_ignore_ascii_case("xl/workbook.xml"))
        .ok_or_else(|| "Invalid XLSX: xl/workbook.xml is missing.".to_string())?
        .clone();
    let workbook = read_entry(&entries, &workbook_path)?;
    let relationships_path = format!(
        "{}/_rels/{}.rels",
        parent_path(&workbook_path),
        file_name(&workbook_path)
    );
    let relationships = read_entry(&entries, &relationships_path)?;
    let shared_path = entries
        .keys()
        .find(|name| name.eq_ignore_ascii_case("xl/sharedstrings.xml"))
        .cloned();
    let shared_xml = shared_path
        .as_deref()
        .map(|path| read_entry(&entries, path))
        .transpose()?;
    let shared = parse_shared_strings(shared_xml.as_deref());

    let styles_xml = entries
        .keys()
        .find(|name| name.eq_ignore_ascii_case("xl/styles.xml"))
        .map(|path| read_entry(&entries, path))
        .transpose()?;
    let alignments = styles_xml
        .as_deref()
        .map(parse_alignments)
        .unwrap_or_default();

    let relationship_map: HashMap<String, String> = elements(&relationships, "Relationship")
        .into_iter()
        .map(|element| {
            (
                attr(element, "Id"),
                resolve_target(parent_path(&workbook_path), &attr(element, "Target")),
            )
        })
        .filter(|(id, _)| !id.is_empty())
        .collect();
    let sheets: Vec<(String, String, bool, String)> = elements(&workbook, "sheet")
        .into_iter()
        .map(|element| {
            let relationship_id = attr(element, "id");
            let source_path = relationship_map
                .get(&relationship_id)
                .cloned()
                .unwrap_or_default();
            let state = attr(element, "state");
            (
                attr(element, "name"),
                attr(element, "sheetId"),
                ["hidden", "veryHidden"].contains(&state.as_str()),
                source_path,
            )
        })
        .collect();
    let mut units = Vec::new();
    for (sheet_index, (name, sheet_id, hidden, source_path)) in sheets.into_iter().enumerate() {
        if source_path.is_empty() {
            return Err("Invalid XLSX: worksheet relationship has no target.".into());
        }
        let worksheet = read_entry(&entries, &source_path)?;
        let sheet = parse_cells(&worksheet, &format!("s{sheet_id}"), &shared, &alignments);
        units.push(ScanUnit {
            index: sheet_index + 1,
            name,
            hidden,
            source_path,
            merge_ranges: sheet.merge_ranges,
            columns: sheet.columns,
            default_column_width: sheet.default_column_width,
            shapes: sheet.cells.iter().map(cell_shape).collect(),
        });
    }
    Ok(ScanOutput {
        provider: "openxml-xlsx-rust-wasm".into(),
        units,
    })
}

fn parent_path(path: &str) -> &str {
    path.rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("")
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

unsafe fn read_bytes<'a>(pointer: *const u8, length: usize) -> &'a [u8] {
    unsafe { slice::from_raw_parts(pointer, length) }
}

fn allocation_layout(length: usize) -> Layout {
    Layout::from_size_align(length.max(1), 1).expect("allocation layout is valid")
}

fn return_bytes(mut bytes: Vec<u8>) -> u64 {
    let length = bytes.len();
    let pointer = sheet_xray_alloc(length);
    if length > 0 {
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer, length) };
    }
    bytes.clear();
    ((pointer as usize as u64) << 32) | length as u64
}

#[unsafe(no_mangle)]
pub extern "C" fn sheet_xray_alloc(length: usize) -> *mut u8 {
    let pointer = unsafe { alloc(allocation_layout(length)) };
    if pointer.is_null() {
        handle_alloc_error(allocation_layout(length));
    }
    pointer
}

/// # Safety
/// `pointer` must come from `sheet_xray_alloc` with the same `length` and must not have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sheet_xray_free(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        unsafe { dealloc(pointer, allocation_layout(length)) };
    }
}

/// # Safety
/// `pointer` must address `length` readable bytes for the duration of this call. The returned allocation must be freed with `sheet_xray_free` using the returned low 32-bit length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sheet_xray_scan_xlsx(pointer: *const u8, length: usize) -> u64 {
    let result =
        scan_xlsx(unsafe { read_bytes(pointer, length) }).unwrap_or_else(|error| ScanOutput {
            provider: format!("error: {error}"),
            units: Vec::new(),
        });
    return_bytes(serde_json::to_vec(&result).unwrap_or_else(|_| b"{}".to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_zip_paths() {
        assert_eq!(
            normalize_path("xl/worksheets/../sharedStrings.xml"),
            "xl/sharedStrings.xml"
        );
    }

    #[test]
    fn accepts_prefixed_xml_and_entity_values() {
        let xml = "<x:worksheet><x:c r='A1' t='inlineStr'><x:is><x:t>Price &#x26; tax</x:t></x:is></x:c></worksheet>";
        let cells = elements(xml, "c");
        assert_eq!(cells.len(), 1);
        assert_eq!(attr(cells[0], "r"), "A1");
        assert_eq!(first_text(cells[0], "t"), "Price & tax");
    }

    #[test]
    fn reads_only_the_cell_attributes_and_skips_phonetics() {
        let cell = "<c r=\"C2\"><f t=\"shared\" si=\"0\"/><v>4</v></c>";
        assert_eq!(attr(cell, "t"), "");
        let strings = "<sst><si><t>漢字</t><rPh sb=\"0\" eb=\"2\"><t>かんじ</t></rPh></si></sst>";
        assert_eq!(parse_shared_strings(Some(strings)), ["漢字"]);
    }
}
