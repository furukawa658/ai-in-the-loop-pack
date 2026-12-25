use crate::models::OcrRawResult;
use crate::ocr_engine::{preprocessing_scale, recognize_bitmap};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfPageOcrResult {
    pub page_number: u32,
    pub total_pages: u32,
    pub ocr: OcrRawResult,
}

pub fn parse_page_ranges(spec: Option<&str>, total_pages: u32) -> Result<Vec<u32>> {
    if total_pages == 0 {
        return Ok(Vec::new());
    }
    let Some(raw) = spec.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok((1..=total_pages.min(50)).collect());
    };

    let mut pages = BTreeSet::new();
    for part in raw.split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        if let Some((start_text, end_text)) = token.split_once('-') {
            let start: u32 = start_text.trim().parse()?;
            let end: u32 = end_text.trim().parse()?;
            if start == 0 || end < start {
                anyhow::bail!("Invalid page range: {token}")
            }
            for page in start..=end.min(total_pages) {
                pages.insert(page);
            }
        } else {
            let page: u32 = token.parse()?;
            if page == 0 {
                anyhow::bail!("Page number must be at least 1")
            }
            if page <= total_pages {
                pages.insert(page);
            }
        }
    }
    Ok(pages.into_iter().collect())
}

#[cfg(not(windows))]
pub fn run_pdf_ocr(_path: &Path, _pages: Option<&str>) -> Result<Vec<PdfPageOcrResult>> {
    anyhow::bail!("OCR-X-RAY 0.1 currently supports Windows only")
}

#[cfg(windows)]
pub fn run_pdf_ocr(path: &Path, pages: Option<&str>) -> Result<Vec<PdfPageOcrResult>> {
    use windows::core::HSTRING;
    use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
    use windows::Graphics::Imaging::BitmapDecoder;
    use windows::Storage::StorageFile;
    use windows::Storage::Streams::InMemoryRandomAccessStream;

    let absolute = std::fs::canonicalize(path)?;
    let cleaned = absolute
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(&cleaned))?.get()?;
    let document = PdfDocument::LoadFromFileAsync(&file)?.get()?;
    let total_pages = document.PageCount()?;
    if document.IsPasswordProtected()? {
        anyhow::bail!("Password-protected PDF is not supported")
    }
    let selected_pages = parse_page_ranges(pages, total_pages)?;
    let mut results = Vec::with_capacity(selected_pages.len());

    for page_number in selected_pages {
        let page = document.GetPage(page_number - 1)?;
        let size = page.Size()?;
        let scale = preprocessing_scale(size.Width.round() as u32, size.Height.round() as u32);
        let options = PdfPageRenderOptions::new()?;
        options.SetDestinationWidth((size.Width * scale).round().max(1.0) as u32)?;
        options.SetDestinationHeight((size.Height * scale).round().max(1.0) as u32)?;
        let stream = InMemoryRandomAccessStream::new()?;
        page.RenderWithOptionsToStreamAsync(&stream, &options)?
            .get()?;
        stream.Seek(0)?;
        let decoder = BitmapDecoder::CreateAsync(&stream)?.get()?;
        let bitmap = decoder.GetSoftwareBitmapAsync()?.get()?;
        let ocr = recognize_bitmap(
            &bitmap,
            1.0,
            &format!("{}#page={}", path.display(), page_number),
        )?;
        results.push(PdfPageOcrResult {
            page_number,
            total_pages,
            ocr,
        });
        page.Close()?;
    }
    Ok(results)
}
