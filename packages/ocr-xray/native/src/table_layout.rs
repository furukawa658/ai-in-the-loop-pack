use crate::models::{BoundingBox, OcrWord};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableWarning {
    pub code: String,
    pub message: String,
    pub bbox: BoundingBox,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableResult {
    pub markdown: String,
    pub table_count: usize,
    pub warnings: Vec<TableWarning>,
}

#[derive(Debug, Clone)]
struct Cell {
    text: String,
    bbox: BoundingBox,
}

#[derive(Debug, Clone)]
struct Row {
    cells: Vec<Cell>,
    y_center: f32,
    bbox: BoundingBox,
}

pub fn reconstruct_tables(file_path: &str, words: &[OcrWord]) -> TableResult {
    let median_height = median(
        &words
            .iter()
            .filter_map(|word| (word.bbox.height > 0.0).then_some(word.bbox.height))
            .collect::<Vec<_>>(),
    )
    .unwrap_or(16.0);
    let median_char_width = median(
        &words
            .iter()
            .filter_map(|word| {
                let count = word.text.chars().count();
                (count > 0 && word.bbox.width > 0.0).then_some(word.bbox.width / count as f32)
            })
            .collect::<Vec<_>>(),
    )
    .unwrap_or(10.0);

    let rows = group_rows(words, median_height * 0.6)
        .into_iter()
        .map(|row| split_cells(&row, (median_char_width * 1.45).max(12.0)))
        .collect::<Vec<_>>();
    let mut blocks = Vec::new();
    let mut warnings = Vec::new();
    let mut table_count = 0;
    let mut index = 0;
    while index < rows.len() {
        if rows[index].cells.len() >= 2 {
            let start = index;
            let mut end = index + 1;
            while end < rows.len() && rows[end].cells.len() >= 2 {
                if rows[end].y_center - rows[end - 1].y_center > median_height * 3.2 {
                    break;
                }
                end += 1;
            }
            if end - start >= 2 {
                table_count += 1;
                let (markdown, mut table_warnings) =
                    build_table(file_path, &rows[start..end], median_char_width * 2.2);
                blocks.push(markdown);
                warnings.append(&mut table_warnings);
                index = end;
                continue;
            }
        }
        blocks.push(
            rows[index]
                .cells
                .iter()
                .map(|cell| cell.text.as_str())
                .collect::<Vec<_>>()
                .join(" "),
        );
        index += 1;
    }

    TableResult {
        markdown: blocks.join("\n"),
        table_count,
        warnings,
    }
}

fn group_rows(words: &[OcrWord], tolerance: f32) -> Vec<Vec<OcrWord>> {
    let mut sorted = words.to_vec();
    sorted.sort_by(|left, right| {
        center_y(&left.bbox)
            .partial_cmp(&center_y(&right.bbox))
            .unwrap()
    });
    let mut grouped: Vec<(f32, Vec<OcrWord>)> = Vec::new();
    for word in sorted {
        let y = center_y(&word.bbox);
        if let Some((row_y, row_words)) = grouped.last_mut() {
            if (y - *row_y).abs() <= tolerance {
                let count = row_words.len() as f32;
                *row_y = (*row_y * count + y) / (count + 1.0);
                row_words.push(word);
                continue;
            }
        }
        grouped.push((y, vec![word]));
    }
    grouped
        .into_iter()
        .map(|(_, mut row)| {
            row.sort_by(|left, right| left.bbox.x.partial_cmp(&right.bbox.x).unwrap());
            row
        })
        .collect()
}

fn split_cells(words: &[OcrWord], gap_threshold: f32) -> Row {
    let mut cells: Vec<Cell> = Vec::new();
    let mut left = f32::MAX;
    let mut top = f32::MAX;
    let mut right = 0.0f32;
    let mut bottom = 0.0f32;
    for word in words {
        left = left.min(word.bbox.x);
        top = top.min(word.bbox.y);
        right = right.max(word.bbox.x + word.bbox.width);
        bottom = bottom.max(word.bbox.y + word.bbox.height);
        if let Some(cell) = cells.last_mut() {
            let previous_right = cell.bbox.x + cell.bbox.width;
            if word.bbox.x - previous_right <= gap_threshold {
                cell.text = join_word_text(
                    &cell.text,
                    word,
                    word.bbox.x - previous_right,
                    gap_threshold,
                );
                let new_right = (word.bbox.x + word.bbox.width).max(previous_right);
                let new_bottom =
                    (word.bbox.y + word.bbox.height).max(cell.bbox.y + cell.bbox.height);
                cell.bbox.x = cell.bbox.x.min(word.bbox.x);
                cell.bbox.y = cell.bbox.y.min(word.bbox.y);
                cell.bbox.width = new_right - cell.bbox.x;
                cell.bbox.height = new_bottom - cell.bbox.y;
                continue;
            }
        }
        cells.push(Cell {
            text: word.text.trim().to_string(),
            bbox: word.bbox.clone(),
        });
    }
    let bbox = BoundingBox {
        x: left,
        y: top,
        width: (right - left).max(0.0),
        height: (bottom - top).max(0.0),
    };
    Row {
        cells,
        y_center: center_y(&bbox),
        bbox,
    }
}

fn build_table(file_path: &str, rows: &[Row], merge_tolerance: f32) -> (String, Vec<TableWarning>) {
    let mut positions = rows
        .iter()
        .flat_map(|row| row.cells.iter().map(|cell| cell.bbox.x))
        .collect::<Vec<_>>();
    positions.sort_by(|left, right| left.partial_cmp(right).unwrap());
    let mut anchors: Vec<(f32, usize)> = Vec::new();
    for position in positions {
        if let Some((anchor, count)) = anchors.last_mut() {
            if (position - *anchor).abs() <= merge_tolerance {
                *anchor = (*anchor * *count as f32 + position) / (*count + 1) as f32;
                *count += 1;
                continue;
            }
        }
        anchors.push((position, 1));
    }
    let anchors = anchors
        .into_iter()
        .map(|(position, _)| position)
        .collect::<Vec<_>>();
    let mut grid = Vec::new();
    let mut warnings = Vec::new();
    for (row_index, row) in rows.iter().enumerate() {
        let mut values = vec![String::new(); anchors.len()];
        let mut collision = false;
        for cell in &row.cells {
            let column = nearest_column(cell.bbox.x, &anchors);
            if values[column].is_empty() {
                values[column] = escape_cell(&cell.text);
            } else {
                values[column].push(' ');
                values[column].push_str(&escape_cell(&cell.text));
                collision = true;
            }
        }
        if collision || row.cells.len() != anchors.len() {
            warnings.push(TableWarning {
                code: "OCR-007".to_string(),
                message: format!(
                    "Table column alignment is irregular in {} at row {}: detected {} cells, expected {}",
                    file_path, row_index + 1, row.cells.len(), anchors.len()
                ),
                bbox: row.bbox.clone(),
            });
        }
        grid.push(values);
    }

    let mut lines = Vec::new();
    if let Some(header) = grid.first() {
        lines.push(format!("| {} |", header.join(" | ")));
        lines.push(format!("| {} |", vec![":---"; anchors.len()].join(" | ")));
    }
    for row in grid.into_iter().skip(1) {
        lines.push(format!("| {} |", row.join(" | ")));
    }
    (lines.join("\n"), warnings)
}

fn nearest_column(position: f32, anchors: &[f32]) -> usize {
    anchors
        .iter()
        .enumerate()
        .min_by(|(_, left), (_, right)| {
            (position - **left)
                .abs()
                .partial_cmp(&(position - **right).abs())
                .unwrap()
        })
        .map(|(index, _)| index)
        .unwrap_or(0)
}

fn join_word_text(existing: &str, next: &OcrWord, gap: f32, gap_threshold: f32) -> String {
    let previous_last = existing.chars().last();
    let next_first = next.text.chars().next();
    let trailing_token = existing
        .chars()
        .rev()
        .take_while(|value| !value.is_whitespace() && !is_japanese(*value))
        .collect::<Vec<_>>();
    let latin_boundary = trailing_token
        .iter()
        .any(|value| value.is_ascii_alphanumeric())
        && next.text.chars().any(|value| value.is_ascii_alphanumeric())
        && !next.text.chars().any(is_japanese);
    let explicit_separator = gap > (gap_threshold * 0.55).max(1.0);
    let separator = if latin_boundary
        || (explicit_separator && is_non_japanese_boundary(previous_last, next_first))
    {
        " "
    } else {
        ""
    };
    format!("{}{}{}", existing, separator, next.text)
}

fn is_non_japanese_boundary(left: Option<char>, right: Option<char>) -> bool {
    left.is_some_and(|value| !is_japanese(value)) && right.is_some_and(|value| !is_japanese(value))
}

fn is_japanese(value: char) -> bool {
    matches!(value, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}')
}

fn center_y(bbox: &BoundingBox) -> f32 {
    bbox.y + bbox.height * 0.5
}

fn median(values: &[f32]) -> Option<f32> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(|left, right| left.partial_cmp(right).unwrap());
    let middle = sorted.len() / 2;
    if sorted.len() % 2 == 0 {
        Some((sorted[middle - 1] + sorted[middle]) * 0.5)
    } else {
        Some(sorted[middle])
    }
}

fn escape_cell(value: &str) -> String {
    value.replace('|', "\\|").trim().to_string()
}
