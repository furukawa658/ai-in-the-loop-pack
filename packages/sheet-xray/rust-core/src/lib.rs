use flate2::read::DeflateDecoder;
use serde::Serialize;
use std::alloc::{Layout, alloc, dealloc, handle_alloc_error};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::slice;

const FORMULA_ERROR_CODES: [&str; 8] = [
    "#REF!", "#NAME?", "#VALUE!", "#DIV/0!", "#N/A", "#NUM!", "#SPILL!", "#CALC!",
];

#[derive(Debug, Serialize, PartialEq)]
struct ScanShape {
    id: String,
    name: String,
    text: String,
    formula: String,
    #[serde(rename = "columnWidth")]
    column_width: f64,
    metrics: ShapeMetrics,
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
    shapes: Vec<ScanShape>,
}

#[derive(Debug, Serialize, PartialEq)]
struct ScanAnomaly {
    id: String,
    code: String,
    severity: String,
    #[serde(rename = "unitIndex")]
    unit_index: usize,
    #[serde(rename = "targetIds")]
    target_ids: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq)]
struct ScanOutput {
    provider: String,
    units: Vec<ScanUnit>,
    anomalies: Vec<ScanAnomaly>,
}

#[derive(Clone, Debug)]
struct Cell {
    id: String,
    address: String,
    row: usize,
    column: usize,
    column_width: f64,
    formula: String,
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

fn attr(element: &str, name: &str) -> String {
    for quote in ['"', '\''] {
        let marker = format!("{name}={quote}");
        if let Some(start) = element.find(&marker) {
            let value = &element[start + marker.len()..];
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

fn parse_shared_strings(xml: Option<&str>) -> Vec<String> {
    xml.map(|value| elements(value, "si").into_iter().map(strip_tags).collect())
        .unwrap_or_default()
}

fn formula_addresses(formula: &str) -> Vec<String> {
    let bytes = formula.as_bytes();
    let mut result = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if !bytes[index].is_ascii_alphabetic() {
            index += 1;
            continue;
        }
        let start = index;
        while index < bytes.len() && bytes[index].is_ascii_alphabetic() {
            index += 1;
        }
        let letters_end = index;
        let mut digits_end = index;
        while digits_end < bytes.len() && bytes[digits_end].is_ascii_digit() {
            digits_end += 1;
        }
        if letters_end - start <= 3 && digits_end > letters_end {
            let address = formula[start..digits_end].to_ascii_uppercase();
            if address_parts(&address).is_some() {
                result.push(address);
            }
            index = digits_end;
        }
    }
    result
}

fn referenced_sheets(formula: &str) -> Vec<String> {
    formula
        .split('!')
        .take(formula.matches('!').count())
        .filter_map(|part| {
            let candidate = part.rsplit(['+', '-', '*', '/', '(', ',']).next()?.trim();
            let name =
                candidate.trim_matches(|character: char| character == '\'' || character == '$');
            (!name.is_empty()).then(|| name.replace("''", "'"))
        })
        .collect()
}

fn display_text_length(value: &str) -> f64 {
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

fn parse_cells(xml: &str, sheet_id: &str, shared: &[String]) -> (Vec<Cell>, Vec<String>) {
    let widths: Vec<(usize, usize, f64)> = elements(xml, "col")
        .into_iter()
        .map(|element| {
            (
                attr(element, "min").parse::<usize>().unwrap_or(1),
                attr(element, "max").parse::<usize>().unwrap_or(1),
                attr(element, "width").parse::<f64>().unwrap_or(8.43),
            )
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
        let value = if value_type == "s" {
            raw_value
                .parse::<usize>()
                .ok()
                .and_then(|index| shared.get(index))
                .cloned()
                .unwrap_or_default()
        } else if value_type == "inlineStr" {
            elements(element, "t").into_iter().map(strip_tags).collect()
        } else {
            raw_value
        };
        let column_width = widths
            .iter()
            .find(|(min, max, _)| *min <= column && column <= *max)
            .map(|(_, _, width)| *width)
            .unwrap_or(8.43);
        cells.push(Cell {
            id: format!("{sheet_id}-c{address}"),
            address,
            row,
            column,
            column_width,
            formula,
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
    (cells, merge_ranges)
}

fn cell_shape(cell: &Cell) -> ScanShape {
    ScanShape {
        id: cell.id.clone(),
        name: cell.address.clone(),
        text: cell.value.clone(),
        formula: cell.formula.clone(),
        column_width: cell.column_width,
        metrics: ShapeMetrics {
            address: cell.address.clone(),
            row: cell.row,
            column: cell.column,
            value_type: cell.value_type.clone(),
            has_formula: !cell.formula.is_empty(),
        },
    }
}

fn add_anomaly(
    anomalies: &mut Vec<ScanAnomaly>,
    unit_index: usize,
    code: &str,
    severity: &str,
    targets: Vec<String>,
) {
    anomalies.push(ScanAnomaly {
        id: format!(
            "{}-{}-{}",
            unit_index,
            code.to_ascii_lowercase(),
            anomalies.len() + 1
        ),
        code: code.into(),
        severity: severity.into(),
        unit_index,
        target_ids: targets,
    });
}

fn analyze_cells(
    unit_index: usize,
    sheet_names: &HashSet<String>,
    cells: &[Cell],
    merges: &[String],
    anomalies: &mut Vec<ScanAnomaly>,
) {
    let by_address: HashMap<_, _> = cells
        .iter()
        .map(|cell| (cell.address.as_str(), cell))
        .collect();
    for cell in cells {
        for error in FORMULA_ERROR_CODES {
            if cell.value.contains(error) || cell.formula.contains(error) {
                add_anomaly(
                    anomalies,
                    unit_index,
                    "FORMULA_ERROR",
                    "error",
                    vec![cell.id.clone()],
                );
            }
        }
        for sheet in referenced_sheets(&cell.formula) {
            if !sheet_names.contains(&sheet) {
                add_anomaly(
                    anomalies,
                    unit_index,
                    "INVALID_REFERENCE",
                    "error",
                    vec![cell.id.clone()],
                );
            }
        }
        if cell.formula.is_empty()
            && !cell.value.is_empty()
            && display_text_length(&cell.value) > (cell.column_width - 1.0).max(1.0)
        {
            add_anomaly(
                anomalies,
                unit_index,
                "CELL_TEXT_CLIPPING_ESTIMATED",
                "warning",
                vec![cell.id.clone()],
            );
        }
    }

    for merge in merges {
        let Some((first, last)) = merge.split_once(':') else {
            continue;
        };
        let (Some((left, top)), Some((right, bottom))) =
            (address_parts(first), address_parts(last))
        else {
            continue;
        };
        let (left, right) = (left.min(right), left.max(right));
        let (top, bottom) = (top.min(bottom), top.max(bottom));
        for cell in cells {
            if cell.column >= left && cell.column <= right && cell.row >= top && cell.row <= bottom
            {
                if cell.column == left && cell.row == top {
                    continue;
                }
                if !cell.value.is_empty() || !cell.formula.is_empty() {
                    add_anomaly(
                        anomalies,
                        unit_index,
                        "MERGED_CELL_COLLISION",
                        "error",
                        vec![cell.id.clone()],
                    );
                }
            }
        }
    }

    let graph: HashMap<&str, Vec<String>> = cells
        .iter()
        .map(|cell| {
            (
                cell.address.as_str(),
                formula_addresses(&cell.formula)
                    .into_iter()
                    .filter(|address| by_address.contains_key(address.as_str()))
                    .collect(),
            )
        })
        .collect();
    let mut visited = HashSet::new();
    let mut active = Vec::<String>::new();
    let mut active_at = HashMap::new();
    let mut reported = HashSet::new();
    #[allow(clippy::too_many_arguments)]
    fn visit(
        address: &str,
        graph: &HashMap<&str, Vec<String>>,
        visited: &mut HashSet<String>,
        active: &mut Vec<String>,
        active_at: &mut HashMap<String, usize>,
        reported: &mut HashSet<String>,
        by_address: &HashMap<&str, &Cell>,
        unit_index: usize,
        anomalies: &mut Vec<ScanAnomaly>,
    ) {
        if visited.contains(address) {
            return;
        }
        active_at.insert(address.into(), active.len());
        active.push(address.into());
        for dependency in graph.get(address).into_iter().flatten() {
            if let Some(start) = active_at.get(dependency) {
                let cycle = active[*start..].to_vec();
                let mut key = cycle.clone();
                key.sort();
                if reported.insert(key.join("|")) {
                    let targets = cycle
                        .iter()
                        .filter_map(|item| by_address.get(item.as_str()))
                        .map(|cell| cell.id.clone())
                        .collect();
                    add_anomaly(
                        anomalies,
                        unit_index,
                        "CIRCULAR_REFERENCE",
                        "error",
                        targets,
                    );
                }
            } else {
                visit(
                    dependency, graph, visited, active, active_at, reported, by_address,
                    unit_index, anomalies,
                );
            }
        }
        active.pop();
        active_at.remove(address);
        visited.insert(address.into());
    }
    for address in graph.keys() {
        visit(
            address,
            &graph,
            &mut visited,
            &mut active,
            &mut active_at,
            &mut reported,
            &by_address,
            unit_index,
            anomalies,
        );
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
    let sheet_names: HashSet<String> = sheets.iter().map(|(name, _, _, _)| name.clone()).collect();
    let mut units = Vec::new();
    let mut anomalies = Vec::new();
    for (sheet_index, (name, sheet_id, hidden, source_path)) in sheets.into_iter().enumerate() {
        if source_path.is_empty() {
            return Err("Invalid XLSX: worksheet relationship has no target.".into());
        }
        let worksheet = read_entry(&entries, &source_path)?;
        let (cells, merges) = parse_cells(&worksheet, &format!("s{sheet_id}"), &shared);
        let unit_index = sheet_index + 1;
        analyze_cells(unit_index, &sheet_names, &cells, &merges, &mut anomalies);
        units.push(ScanUnit {
            index: unit_index,
            name,
            hidden,
            source_path,
            merge_ranges: merges,
            shapes: cells.iter().map(cell_shape).collect(),
        });
    }
    Ok(ScanOutput {
        provider: "openxml-xlsx-rust-wasm".into(),
        units,
        anomalies,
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
            anomalies: Vec::new(),
        });
    return_bytes(serde_json::to_vec(&result).unwrap_or_else(|_| b"{}".to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_formula_addresses() {
        assert_eq!(formula_addresses("SUM(B1:C2)+D10"), ["B1", "C2", "D10"]);
    }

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
}
