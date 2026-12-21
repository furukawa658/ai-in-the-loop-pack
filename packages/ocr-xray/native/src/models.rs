use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BoundingBox {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrWord {
    pub text: String,
    pub bbox: BoundingBox,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrLine {
    pub text: String,
    pub words: Vec<OcrWord>,
    pub bbox: BoundingBox,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrRawResult {
    pub engine: String,
    pub language: String,
    pub lines: Vec<OcrLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlossaryEntry {
    pub term: String,
    pub category: String,
    pub source_file: String,
    pub line_number: usize,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TermCorrection {
    pub original: String,
    pub corrected: String,
    pub distance: f32,
    pub bbox: BoundingBox,
    pub source_file: String,
    pub line_number: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensitiveMatch {
    pub kind: String,
    pub text: String,
    pub bbox: BoundingBox,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeScanReport {
    pub file: String,
    pub page_number: Option<u32>,
    pub total_pages: Option<u32>,
    pub engine: String,
    pub language: String,
    pub raw_text: String,
    pub corrected_text: String,
    pub markdown: String,
    pub words: Vec<OcrWord>,
    pub corrections: Vec<TermCorrection>,
    pub context_annotations: Vec<GlossaryEntry>,
    pub table_warnings: Vec<crate::table_layout::TableWarning>,
    pub sensitive_matches: Vec<SensitiveMatch>,
}
