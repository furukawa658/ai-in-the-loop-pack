use crate::glossary::GlossaryStore;
use crate::matcher::find_best_glossary_match;
use crate::models::{NativeScanReport, OcrRawResult, OcrWord, SensitiveMatch, TermCorrection};
use crate::ocr_engine::run_ocr;
use crate::pdf_ocr::run_pdf_ocr;
use crate::table_layout::reconstruct_tables;
use anyhow::Result;
use regex::Regex;
use std::collections::HashSet;
use std::path::Path;

pub fn analyze_image(path: &Path, workspace_root: &Path) -> Result<NativeScanReport> {
    let store = GlossaryStore::open(workspace_root)?;
    let entries = store.load_all_entries()?;
    let raw = run_ocr(path)?;
    analyze_raw(
        path.to_string_lossy().replace('\\', "/"),
        raw,
        None,
        None,
        &store,
        &entries,
    )
}

pub fn analyze_pdf(path: &Path, workspace_root: &Path, pages: Option<&str>) -> Result<Vec<NativeScanReport>> {
    let store = GlossaryStore::open(workspace_root)?;
    let entries = store.load_all_entries()?;
    let base_file = path.to_string_lossy().replace('\\', "/");
    run_pdf_ocr(path, pages)?
        .into_iter()
        .map(|page| analyze_raw(
            format!("{}#page={}", base_file, page.page_number),
            page.ocr,
            Some(page.page_number),
            Some(page.total_pages),
            &store,
            &entries,
        ))
        .collect()
}

fn analyze_raw(
    file: String,
    raw: OcrRawResult,
    page_number: Option<u32>,
    total_pages: Option<u32>,
    store: &GlossaryStore,
    entries: &[crate::models::GlossaryEntry],
) -> Result<NativeScanReport> {
    let raw_text = raw.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join("\n");
    let words = raw.lines.iter().flat_map(|line| line.words.clone()).collect::<Vec<OcrWord>>();
    let table = reconstruct_tables(&file, &words);
    let mut corrections = Vec::new();
    let mut corrected_lines = Vec::new();
    for line in &raw.lines {
        let mut corrected = line.text.clone();
        for word in &line.words {
            if let Some((matched, distance)) = find_best_glossary_match(&word.text, entries) {
                corrected = corrected.replacen(&word.text, &matched.term, 1);
                corrections.push(TermCorrection {
                    original: word.text.clone(),
                    corrected: matched.term.clone(),
                    distance,
                    bbox: word.bbox.clone(),
                    source_file: matched.source_file.clone(),
                    line_number: matched.line_number,
                });
            }
        }
        corrected_lines.push(corrected);
    }

    let mut corrected_text = if table.table_count > 0 { table.markdown.clone() } else { corrected_lines.join("\n") };
    for correction in &corrections {
        corrected_text = corrected_text.replacen(&correction.original, &correction.corrected, 1);
    }
    let sensitive_matches = find_sensitive_matches(&raw.lines);
    for sensitive in &sensitive_matches {
        corrected_text = corrected_text.replacen(&sensitive.text, "[REDACTED]", 1);
    }
    let context_annotations = store.ground_terms_in_text(&corrected_text, entries);
    let markdown = render_markdown(&file, &raw.engine, &corrected_text, &corrections, &context_annotations);

    Ok(NativeScanReport {
        file,
        page_number,
        total_pages,
        engine: raw.engine,
        language: raw.language,
        raw_text,
        corrected_text,
        markdown,
        words,
        corrections,
        context_annotations,
        table_warnings: table.warnings,
        sensitive_matches,
    })
}

fn find_sensitive_matches(lines: &[crate::models::OcrLine]) -> Vec<SensitiveMatch> {
    let patterns = [
        ("email", r"(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}"),
        ("api-key", r"(?i:sk-[a-z0-9]{16,}|AKIA[0-9A-Z]{16})"),
        ("password", r"(?i)password\s*[:=]\s*\S+"),
    ];
    let regexes = patterns.into_iter().map(|(kind, pattern)| (kind, Regex::new(pattern).unwrap())).collect::<Vec<_>>();
    let mut seen = HashSet::new();
    let mut matches = Vec::new();
    for line in lines {
        for (kind, regex) in &regexes {
            if let Some(found) = regex.find(&line.text) {
                let text = found.as_str().to_string();
                let key = format!("{kind}:{text}");
                if seen.insert(key) {
                    matches.push(SensitiveMatch {
                        kind: kind.to_string(),
                        text,
                        bbox: line.bbox.clone(),
                    });
                }
            }
        }
    }
    matches
}

fn render_markdown(
    file: &str,
    engine: &str,
    corrected_text: &str,
    corrections: &[TermCorrection],
    context: &[crate::models::GlossaryEntry],
) -> String {
    let mut markdown = format!(
        "<!-- generated-by: ocr-xray | engine: {} -->\n\n## Extracted Text (`{}`)\n\n{}\n",
        engine, file, corrected_text
    );
    if !corrections.is_empty() {
        markdown.push_str("\n### Applied Domain Corrections\n");
        for correction in corrections {
            markdown.push_str(&format!(
                "- `{}` -> `{}` (`{}:{}`)\n",
                correction.original, correction.corrected, correction.source_file, correction.line_number
            ));
        }
    }
    if !context.is_empty() {
        markdown.push_str("\n### Repository Context Grounding\n");
        for entry in context {
            markdown.push_str(&format!(
                "- **`{}`** (`{}:{}`): {}\n",
                entry.term, entry.source_file, entry.line_number, entry.snippet
            ));
        }
    }
    markdown
}

#[cfg(test)]
mod tests {
    use super::find_sensitive_matches;
    use crate::models::{BoundingBox, OcrLine, OcrWord};

    #[test]
    fn detects_password_across_a_line() {
        let bbox = BoundingBox { x: 10.0, y: 20.0, width: 200.0, height: 18.0 };
        let line = OcrLine {
            text: "password: VerySecret123".to_string(),
            words: vec![
                OcrWord { text: "password:".to_string(), bbox: BoundingBox { x: 10.0, y: 20.0, width: 80.0, height: 18.0 } },
                OcrWord { text: "VerySecret123".to_string(), bbox: BoundingBox { x: 95.0, y: 20.0, width: 115.0, height: 18.0 } },
            ],
            bbox,
        };
        let matches = find_sensitive_matches(&[line]);
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].kind, "password");
        assert_eq!(matches[0].text, "password: VerySecret123");
    }
}
