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

pub fn analyze_pdf(
    path: &Path,
    workspace_root: &Path,
    pages: Option<&str>,
) -> Result<Vec<NativeScanReport>> {
    let store = GlossaryStore::open(workspace_root)?;
    let entries = store.load_all_entries()?;
    let base_file = path.to_string_lossy().replace('\\', "/");
    run_pdf_ocr(path, pages)?
        .into_iter()
        .map(|page| {
            analyze_raw(
                format!("{}#page={}", base_file, page.page_number),
                page.ocr,
                Some(page.page_number),
                Some(page.total_pages),
                &store,
                &entries,
            )
        })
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
    let raw_text = raw
        .lines
        .iter()
        .map(|line| line.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let words = raw
        .lines
        .iter()
        .flat_map(|line| line.words.clone())
        .collect::<Vec<OcrWord>>();
    let sensitive_matches = find_sensitive_matches(&raw.lines);
    let display_words = redact_words(&words, &sensitive_matches);
    let table = reconstruct_tables(&file, &display_words);
    let mut corrections = Vec::new();
    let mut corrected_lines = Vec::new();
    for line in &raw.lines {
        let mut corrected = redact_sensitive_text(&line.text, &sensitive_matches);
        for word in &line.words {
            if sensitive_matches
                .iter()
                .any(|item| boxes_overlap(&word.bbox, &item.bbox))
            {
                continue;
            }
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

    let mut corrected_text = if table.table_count > 0 {
        table.markdown.clone()
    } else {
        corrected_lines.join("\n")
    };
    for correction in &corrections {
        corrected_text = corrected_text.replacen(&correction.original, &correction.corrected, 1);
    }
    corrected_text = redact_sensitive_text(&corrected_text, &sensitive_matches);
    let context_annotations = store.ground_terms_in_text(&corrected_text, entries);
    let markdown = render_markdown(
        &file,
        &raw.engine,
        &corrected_text,
        &corrections,
        &context_annotations,
    );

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
        (
            "password",
            r"(?i)(?:password|passwd|pwd|パスワード)\s*[:=：]\s*[^\s]+",
        ),
        (
            "openai-api-key",
            r"(?i)\bsk-(?:proj-|svcacct-)?[a-z0-9_-]{16,}",
        ),
        ("aws-access-key", r"\bAKIA[0-9A-Z]{16}\b"),
        ("github-token", r"(?i)\bgh[pousr]_[a-z0-9]{20,255}\b"),
        ("phone", r"\b0\d{1,4}[-‐‑ー]?\d{1,4}[-‐‑ー]?\d{3,4}\b"),
        ("postal-code", r"\b\d{3}[-‐‑ー]\d{4}\b"),
        ("my-number", r"\b(?:\d{12}|\d{4}[ -]\d{4}[ -]\d{4})\b"),
    ];
    let regexes = patterns
        .into_iter()
        .map(|(kind, pattern)| (kind, Regex::new(pattern).unwrap()))
        .collect::<Vec<_>>();
    let mut seen = HashSet::new();
    let mut matches = Vec::new();
    for (line_index, line) in lines.iter().enumerate() {
        for (kind, regex) in &regexes {
            for found in regex.find_iter(&line.text) {
                let text = found.as_str().to_string();
                let key = format!("{line_index}:{kind}:{text}:{}", found.start());
                if seen.insert(key) {
                    matches.push(SensitiveMatch {
                        kind: kind.to_string(),
                        text,
                        bbox: bbox_for_range(line, found.start(), found.end()),
                    });
                }
            }
        }
    }
    matches
}

fn bbox_for_range(
    line: &crate::models::OcrLine,
    start: usize,
    end: usize,
) -> crate::models::BoundingBox {
    let mut cursor = 0;
    let mut matched = Vec::new();
    for word in &line.words {
        let Some(relative) = line.text[cursor..].find(&word.text) else {
            continue;
        };
        let word_start = cursor + relative;
        let word_end = word_start + word.text.len();
        cursor = word_end;
        if word_start < end && word_end > start {
            matched.push(&word.bbox);
        }
    }
    if matched.is_empty() {
        return line.bbox.clone();
    }
    let left = matched
        .iter()
        .map(|bbox| bbox.x)
        .fold(f32::INFINITY, f32::min);
    let top = matched
        .iter()
        .map(|bbox| bbox.y)
        .fold(f32::INFINITY, f32::min);
    let right = matched
        .iter()
        .map(|bbox| bbox.x + bbox.width)
        .fold(0.0f32, f32::max);
    let bottom = matched
        .iter()
        .map(|bbox| bbox.y + bbox.height)
        .fold(0.0f32, f32::max);
    crate::models::BoundingBox {
        x: left,
        y: top,
        width: (right - left).max(0.0),
        height: (bottom - top).max(0.0),
    }
}

fn redact_words(words: &[OcrWord], matches: &[SensitiveMatch]) -> Vec<OcrWord> {
    words
        .iter()
        .cloned()
        .map(|mut word| {
            if matches
                .iter()
                .any(|item| boxes_overlap(&word.bbox, &item.bbox))
            {
                word.text = "[REDACTED]".to_string();
            }
            word
        })
        .collect()
}

fn boxes_overlap(left: &crate::models::BoundingBox, right: &crate::models::BoundingBox) -> bool {
    left.x < right.x + right.width
        && left.x + left.width > right.x
        && left.y < right.y + right.height
        && left.y + left.height > right.y
}

fn redact_sensitive_text(text: &str, matches: &[SensitiveMatch]) -> String {
    let mut redacted = text.to_string();
    for sensitive in matches {
        redacted = redacted.replace(&sensitive.text, "[REDACTED]");
    }
    redacted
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
                correction.original,
                correction.corrected,
                correction.source_file,
                correction.line_number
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
    use super::{find_sensitive_matches, redact_sensitive_text, redact_words};
    use crate::models::{BoundingBox, OcrLine, OcrWord};
    use crate::table_layout::reconstruct_tables;

    #[test]
    fn detects_password_across_a_line() {
        let bbox = BoundingBox {
            x: 10.0,
            y: 20.0,
            width: 200.0,
            height: 18.0,
        };
        let line = OcrLine {
            text: "password: VerySecret123".to_string(),
            words: vec![
                OcrWord {
                    text: "password:".to_string(),
                    bbox: BoundingBox {
                        x: 10.0,
                        y: 20.0,
                        width: 80.0,
                        height: 18.0,
                    },
                },
                OcrWord {
                    text: "VerySecret123".to_string(),
                    bbox: BoundingBox {
                        x: 95.0,
                        y: 20.0,
                        width: 115.0,
                        height: 18.0,
                    },
                },
            ],
            bbox,
        };
        let matches = find_sensitive_matches(&[line]);
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].kind, "password");
        assert_eq!(matches[0].text, "password: VerySecret123");
    }

    #[test]
    fn detects_all_required_sensitive_classes() {
        let text = "a@example.com sk-abcdefghijklmnopqrstuvwxyz AKIA1234567890ABCDEF ghp_abcdefghijklmnopqrstuvwxyz0123 03-1234-5678 123-4567 123456789012";
        let line = OcrLine {
            text: text.to_string(),
            words: vec![OcrWord {
                text: text.to_string(),
                bbox: BoundingBox {
                    x: 0.0,
                    y: 0.0,
                    width: 2000.0,
                    height: 20.0,
                },
            }],
            bbox: BoundingBox {
                x: 0.0,
                y: 0.0,
                width: 2000.0,
                height: 20.0,
            },
        };
        let kinds = find_sensitive_matches(&[line])
            .into_iter()
            .map(|item| item.kind)
            .collect::<Vec<_>>();
        for expected in [
            "email",
            "openai-api-key",
            "aws-access-key",
            "github-token",
            "phone",
            "postal-code",
            "my-number",
        ] {
            assert!(
                kinds.iter().any(|kind| kind == expected),
                "missing {expected}: {kinds:?}"
            );
        }
    }

    #[test]
    fn redacts_repeated_values_and_table_cells() {
        let secret = "owner@example.com";
        let lines = vec![
            OcrLine {
                text: format!("contact {secret}"),
                words: vec![
                    OcrWord {
                        text: "contact".into(),
                        bbox: BoundingBox {
                            x: 0.0,
                            y: 0.0,
                            width: 70.0,
                            height: 18.0,
                        },
                    },
                    OcrWord {
                        text: secret.into(),
                        bbox: BoundingBox {
                            x: 100.0,
                            y: 0.0,
                            width: 160.0,
                            height: 18.0,
                        },
                    },
                ],
                bbox: BoundingBox {
                    x: 0.0,
                    y: 0.0,
                    width: 260.0,
                    height: 18.0,
                },
            },
            OcrLine {
                text: format!("backup {secret}"),
                words: vec![
                    OcrWord {
                        text: "backup".into(),
                        bbox: BoundingBox {
                            x: 0.0,
                            y: 30.0,
                            width: 70.0,
                            height: 18.0,
                        },
                    },
                    OcrWord {
                        text: secret.into(),
                        bbox: BoundingBox {
                            x: 100.0,
                            y: 30.0,
                            width: 160.0,
                            height: 18.0,
                        },
                    },
                ],
                bbox: BoundingBox {
                    x: 0.0,
                    y: 30.0,
                    width: 260.0,
                    height: 18.0,
                },
            },
        ];
        let matches = find_sensitive_matches(&lines);
        assert_eq!(matches.len(), 2);
        let words = lines
            .iter()
            .flat_map(|line| line.words.clone())
            .collect::<Vec<_>>();
        let table = reconstruct_tables("table.png", &redact_words(&words, &matches));
        assert!(!table.markdown.contains(secret));
        assert_eq!(table.markdown.matches("[REDACTED]").count(), 2);
        let plain = lines
            .iter()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let redacted = redact_sensitive_text(&plain, &matches);
        assert!(!redacted.contains(secret));
        assert_eq!(redacted.matches("[REDACTED]").count(), 2);
    }
}
