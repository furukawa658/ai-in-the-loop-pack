use crate::models::{BoundingBox, OcrLine, OcrRawResult, OcrWord};
use anyhow::{Context, Result};
use std::path::Path;

#[cfg(not(windows))]
pub fn run_ocr(_image_path: &Path) -> Result<OcrRawResult> {
    anyhow::bail!("OCR-X-RAY 0.1 currently supports Windows only")
}

#[cfg(windows)]
pub fn run_ocr(image_path: &Path) -> Result<OcrRawResult> {
    let (width, height) = image::image_dimensions(image_path)?;
    let longest_side = width.max(height) as f32;
    let scale = (1800.0 / longest_side).min(1.0);
    let scaled_width = (width as f32 * scale).round().max(1.0) as u32;
    let scaled_height = (height as f32 * scale).round().max(1.0) as u32;
    let bitmap = decode_bitmap(image_path, scaled_width, scaled_height).context("Bitmap decoding failed")?;
    let result = recognize_bitmap(&bitmap, 1.0 / scale, &image_path.display().to_string())?;
    if result.lines.is_empty() {
        anyhow::bail!("Windows.Media.Ocr returned no text for {}", image_path.display())
    }
    Ok(result)
}

#[cfg(windows)]
pub fn recognize_bitmap(
    bitmap: &windows::Graphics::Imaging::SoftwareBitmap,
    coordinate_scale: f32,
    source: &str,
) -> Result<OcrRawResult> {
    let languages = available_languages()?;
    let (engine, language) = create_ocr_engine()?;
    let result = engine.RecognizeAsync(bitmap)
        .context("Windows OCR recognize request failed")?
        .get()
        .context("Windows OCR recognize completion failed")?;
    let source_lines = result.Lines()?;
    let mut lines = Vec::new();

    for line_index in 0..source_lines.Size()? {
        let line = source_lines.GetAt(line_index)?;
        let text = line.Text()?.to_string();
        if text.trim().is_empty() {
            continue;
        }
        let source_words = line.Words()?;
        let mut words = Vec::new();
        for word_index in 0..source_words.Size()? {
            let word = source_words.GetAt(word_index)?;
            let rectangle = word.BoundingRect()?;
            words.push(OcrWord {
                text: word.Text()?.to_string(),
                bbox: BoundingBox {
                    x: rectangle.X * coordinate_scale,
                    y: rectangle.Y * coordinate_scale,
                    width: rectangle.Width * coordinate_scale,
                    height: rectangle.Height * coordinate_scale,
                },
            });
        }
        let bbox = bounding_box_for_words(&words);
        lines.push(OcrLine { text, words, bbox });
    }

    if lines.is_empty() {
        eprintln!(
            "OCR-X-RAY: no text for {} (active language: {}; available: {})",
            source, language, languages.join(", ")
        );
    }

    Ok(OcrRawResult {
        engine: "Windows.Media.Ocr".to_string(),
        language,
        lines,
    })
}

#[cfg(windows)]
pub fn available_languages() -> Result<Vec<String>> {
    let languages = windows::Media::Ocr::OcrEngine::AvailableRecognizerLanguages()?;
    let mut tags = Vec::new();
    for index in 0..languages.Size()? {
        tags.push(languages.GetAt(index)?.LanguageTag()?.to_string());
    }
    Ok(tags)
}

#[cfg(not(windows))]
pub fn available_languages() -> Result<Vec<String>> {
    anyhow::bail!("OCR-X-RAY 0.1 currently supports Windows only")
}

#[cfg(windows)]
fn create_ocr_engine() -> Result<(windows::Media::Ocr::OcrEngine, String)> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Media::Ocr::OcrEngine;

    let available = available_languages()?;
    for tag in ["ja-JP", "ja", "en-US", "en"] {
        if available.iter().any(|candidate| candidate.eq_ignore_ascii_case(tag)) {
            let language = Language::CreateLanguage(&HSTRING::from(tag))?;
            return Ok((OcrEngine::TryCreateFromLanguage(&language)?, tag.to_string()));
        }
    }
    if let Some(tag) = available.first() {
        let language = Language::CreateLanguage(&HSTRING::from(tag))?;
        return Ok((OcrEngine::TryCreateFromLanguage(&language)?, tag.clone()));
    }
    anyhow::bail!("No Windows OCR recognizer language is installed")
}

#[cfg(windows)]
fn decode_bitmap(
    image_path: &Path,
    width: u32,
    height: u32,
) -> Result<windows::Graphics::Imaging::SoftwareBitmap> {
    use windows::core::HSTRING;
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform,
        ColorManagementMode, ExifOrientationMode,
    };
    use windows::Storage::{FileAccessMode, StorageFile};

    let absolute = std::fs::canonicalize(image_path)?;
    let path = absolute.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(&path))?.get()?;
    let stream = file.OpenAsync(FileAccessMode::Read)?.get()?;
    let decoder = BitmapDecoder::CreateAsync(&stream)?.get()?;
    let transform = BitmapTransform::new()?;
    transform.SetScaledWidth(width)?;
    transform.SetScaledHeight(height)?;
    Ok(decoder.GetSoftwareBitmapTransformedAsync(
        BitmapPixelFormat::Bgra8,
        BitmapAlphaMode::Premultiplied,
        &transform,
        ExifOrientationMode::RespectExifOrientation,
        ColorManagementMode::DoNotColorManage,
    )?.get()?)
}

fn bounding_box_for_words(words: &[OcrWord]) -> BoundingBox {
    if words.is_empty() {
        return BoundingBox { x: 0.0, y: 0.0, width: 0.0, height: 0.0 };
    }
    let left = words.iter().map(|word| word.bbox.x).fold(f32::INFINITY, f32::min);
    let top = words.iter().map(|word| word.bbox.y).fold(f32::INFINITY, f32::min);
    let right = words.iter().map(|word| word.bbox.x + word.bbox.width).fold(0.0f32, f32::max);
    let bottom = words.iter().map(|word| word.bbox.y + word.bbox.height).fold(0.0f32, f32::max);
    BoundingBox { x: left, y: top, width: (right - left).max(0.0), height: (bottom - top).max(0.0) }
}
