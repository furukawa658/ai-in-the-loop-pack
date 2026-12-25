use crate::image_orientation::{oriented_dimensions, read_jpeg_exif_orientation};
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
    let orientation = read_jpeg_exif_orientation(&std::fs::read(image_path)?);
    let (oriented_width, oriented_height) = oriented_dimensions(width, height, orientation);
    let scale = preprocessing_scale(oriented_width, oriented_height);
    let scaled_width = (width as f32 * scale).round().max(1.0) as u32;
    let scaled_height = (height as f32 * scale).round().max(1.0) as u32;
    let bitmap =
        decode_bitmap(image_path, scaled_width, scaled_height).context("Bitmap decoding failed")?;
    let scale_x = oriented_width as f32 / bitmap.PixelWidth()? as f32;
    let scale_y = oriented_height as f32 / bitmap.PixelHeight()? as f32;
    let result =
        recognize_bitmap_with_scale(&bitmap, scale_x, scale_y, &image_path.display().to_string())?;
    if result.lines.is_empty() {
        anyhow::bail!(
            "Windows.Media.Ocr returned no text for {}",
            image_path.display()
        )
    }
    Ok(result)
}

#[cfg(windows)]
pub fn recognize_bitmap(
    bitmap: &windows::Graphics::Imaging::SoftwareBitmap,
    coordinate_scale: f32,
    source: &str,
) -> Result<OcrRawResult> {
    recognize_bitmap_with_scale(bitmap, coordinate_scale, coordinate_scale, source)
}

#[cfg(windows)]
fn recognize_bitmap_with_scale(
    bitmap: &windows::Graphics::Imaging::SoftwareBitmap,
    scale_x: f32,
    scale_y: f32,
    source: &str,
) -> Result<OcrRawResult> {
    let available = available_languages()?;
    let language_tags = select_language_tags(&available)?;
    let mut candidates = Vec::new();
    for language_tag in &language_tags {
        let engine = create_ocr_engine(language_tag)?;
        let result = engine
            .RecognizeAsync(bitmap)
            .context("Windows OCR recognize request failed")?
            .get()
            .context("Windows OCR recognize completion failed")?;
        let source_lines = result.Lines()?;
        for line_index in 0..source_lines.Size()? {
            let line = source_lines.GetAt(line_index)?;
            let source_words = line.Words()?;
            let mut words = Vec::new();
            for word_index in 0..source_words.Size()? {
                let word = source_words.GetAt(word_index)?;
                let rectangle = word.BoundingRect()?;
                words.push(OcrWord {
                    text: word.Text()?.to_string(),
                    bbox: BoundingBox {
                        x: rectangle.X * scale_x,
                        y: rectangle.Y * scale_y,
                        width: rectangle.Width * scale_x,
                        height: rectangle.Height * scale_y,
                    },
                });
            }
            let text = normalize_line_text(&words);
            if text.trim().is_empty() {
                continue;
            }
            let bbox = bounding_box_for_words(&words);
            candidates.push(LanguageLine {
                language: language_tag.clone(),
                line: OcrLine { text, words, bbox },
            });
        }
    }
    let lines = select_best_lines(candidates);
    if lines.is_empty() {
        eprintln!(
            "OCR-X-RAY: no text for {} (active languages: {}; available: {})",
            source,
            language_tags.join("+"),
            available.join(", ")
        );
    }
    Ok(OcrRawResult {
        engine: "Windows.Media.Ocr".to_string(),
        language: language_tags.join("+"),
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
fn create_ocr_engine(tag: &str) -> Result<windows::Media::Ocr::OcrEngine> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Media::Ocr::OcrEngine;

    let language = Language::CreateLanguage(&HSTRING::from(tag))?;
    Ok(OcrEngine::TryCreateFromLanguage(&language)?)
}

fn select_language_tags(available: &[String]) -> Result<Vec<String>> {
    let mut tags = Vec::new();
    for prefix in ["ja", "en"] {
        if let Some(tag) = available.iter().find(|candidate| {
            candidate.eq_ignore_ascii_case(prefix)
                || candidate
                    .to_ascii_lowercase()
                    .starts_with(&format!("{}-", prefix))
        }) {
            tags.push(tag.clone());
        }
    }
    if tags.is_empty() {
        let Some(tag) = available.first() else {
            anyhow::bail!("No Windows OCR recognizer language is installed")
        };
        tags.push(tag.clone());
    }
    tags.sort();
    tags.dedup();
    Ok(tags)
}

#[cfg(windows)]
fn decode_bitmap(
    image_path: &Path,
    width: u32,
    height: u32,
) -> Result<windows::Graphics::Imaging::SoftwareBitmap> {
    use windows::core::HSTRING;
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform, ColorManagementMode,
        ExifOrientationMode,
    };
    use windows::Storage::{FileAccessMode, StorageFile};

    let absolute = std::fs::canonicalize(image_path)?;
    let path = absolute
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(&path))?.get()?;
    let stream = file.OpenAsync(FileAccessMode::Read)?.get()?;
    let decoder = BitmapDecoder::CreateAsync(&stream)?.get()?;
    let transform = BitmapTransform::new()?;
    transform.SetScaledWidth(width)?;
    transform.SetScaledHeight(height)?;
    Ok(decoder
        .GetSoftwareBitmapTransformedAsync(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Premultiplied,
            &transform,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )?
        .get()?)
}

#[derive(Debug, Clone)]
struct LanguageLine {
    language: String,
    line: OcrLine,
}

pub(crate) fn preprocessing_scale(width: u32, height: u32) -> f32 {
    let longest = width.max(height) as f32;
    if longest <= 0.0 {
        return 1.0;
    }
    if longest < 1800.0 {
        1800.0 / longest
    } else if longest > 2400.0 {
        2400.0 / longest
    } else {
        1.0
    }
}

fn normalize_line_text(words: &[OcrWord]) -> String {
    let mut normalized = String::new();
    let typical_height = median_height(words).unwrap_or(1.0);
    for (index, word) in words.iter().enumerate() {
        let text = word.text.trim();
        if text.is_empty() {
            continue;
        }
        if index > 0 {
            let previous = &words[index - 1];
            let previous_right = previous.bbox.x + previous.bbox.width;
            let gap = (word.bbox.x - previous_right).max(0.0);
            let latin_words = is_latin_token(&previous.text) && is_latin_token(text);
            let intentional_gap = gap > typical_height * 0.85;
            if latin_words || intentional_gap {
                normalized.push(' ');
            }
        }
        normalized.push_str(text);
    }
    normalized
}

fn median_height(words: &[OcrWord]) -> Option<f32> {
    let mut heights = words
        .iter()
        .map(|word| word.bbox.height)
        .filter(|height| *height > 0.0)
        .collect::<Vec<_>>();
    heights.sort_by(|left, right| left.partial_cmp(right).unwrap());
    let middle = heights.len().checked_div(2)?;
    if heights.len() % 2 == 0 {
        Some((heights[middle - 1] + heights[middle]) * 0.5)
    } else {
        Some(heights[middle])
    }
}

fn select_best_lines(mut candidates: Vec<LanguageLine>) -> Vec<OcrLine> {
    candidates.sort_by(|left, right| {
        left.line
            .bbox
            .y
            .partial_cmp(&right.line.bbox.y)
            .unwrap()
            .then_with(|| left.line.bbox.x.partial_cmp(&right.line.bbox.x).unwrap())
            .then_with(|| left.language.cmp(&right.language))
    });
    let mut groups: Vec<Vec<LanguageLine>> = Vec::new();
    for candidate in candidates {
        if let Some(group) = groups.iter_mut().find(|group| {
            group
                .iter()
                .any(|existing| lines_overlap(&existing.line, &candidate.line))
        }) {
            group.push(candidate);
        } else {
            groups.push(vec![candidate]);
        }
    }
    let mut selected = groups
        .into_iter()
        .map(|group| {
            let japanese_context = group
                .iter()
                .map(|candidate| count_japanese(&candidate.line.text))
                .max()
                .unwrap_or(0)
                >= 2.min(
                    group
                        .iter()
                        .map(|candidate| count_ascii_alphanumeric(&candidate.line.text))
                        .max()
                        .unwrap_or(0)
                        .max(1)
                        / 3,
                );
            group
                .into_iter()
                .max_by_key(|candidate| {
                    readability_score(&candidate.line.text, &candidate.language, japanese_context)
                })
                .unwrap()
                .line
        })
        .collect::<Vec<_>>();
    selected.sort_by(|left, right| {
        left.bbox
            .y
            .partial_cmp(&right.bbox.y)
            .unwrap()
            .then_with(|| left.bbox.x.partial_cmp(&right.bbox.x).unwrap())
    });
    selected
}

fn lines_overlap(left: &OcrLine, right: &OcrLine) -> bool {
    let overlap_width = (left.bbox.x + left.bbox.width).min(right.bbox.x + right.bbox.width)
        - left.bbox.x.max(right.bbox.x);
    let overlap_height = (left.bbox.y + left.bbox.height).min(right.bbox.y + right.bbox.height)
        - left.bbox.y.max(right.bbox.y);
    if overlap_width <= 0.0 || overlap_height <= 0.0 {
        return false;
    }
    overlap_height / left.bbox.height.min(right.bbox.height) >= 0.45
        && overlap_width / left.bbox.width.min(right.bbox.width) >= 0.2
}

fn readability_score(text: &str, language: &str, japanese_context: bool) -> i32 {
    let japanese = count_japanese(text) as i32;
    let ascii = count_ascii_alphanumeric(text) as i32;
    let replacement = text
        .chars()
        .filter(|value| *value == '\u{fffd}' || matches!(value, '|'))
        .count() as i32;
    let controls = text.chars().filter(|value| value.is_control()).count() as i32;
    let suspicious_runs = if text.contains("||") || text.contains("^^") || text.contains("~~") {
        1
    } else {
        0
    };
    let language_bonus = if japanese_context {
        if language.to_ascii_lowercase().starts_with("ja") {
            4
        } else {
            0
        }
    } else if language.to_ascii_lowercase().starts_with("en") {
        4
    } else {
        0
    };
    let script_score = if japanese_context {
        japanese * 20 + ascii * 4
    } else {
        ascii * 10 + japanese * 4
    };
    script_score
        + text.chars().filter(|value| !value.is_whitespace()).count() as i32
        + language_bonus
        - replacement * 100
        - controls * 50
        - suspicious_runs * 20
}

fn count_japanese(text: &str) -> usize {
    text.chars().filter(|value| is_japanese(*value)).count()
}

fn is_latin_token(text: &str) -> bool {
    text.chars().any(|value| value.is_ascii_alphanumeric()) && !text.chars().any(is_japanese)
}

fn count_ascii_alphanumeric(text: &str) -> usize {
    text.chars().filter(char::is_ascii_alphanumeric).count()
}

fn is_japanese(value: char) -> bool {
    matches!(value, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}')
}

fn bounding_box_for_words(words: &[OcrWord]) -> BoundingBox {
    if words.is_empty() {
        return BoundingBox {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        };
    }
    let left = words
        .iter()
        .map(|word| word.bbox.x)
        .fold(f32::INFINITY, f32::min);
    let top = words
        .iter()
        .map(|word| word.bbox.y)
        .fold(f32::INFINITY, f32::min);
    let right = words
        .iter()
        .map(|word| word.bbox.x + word.bbox.width)
        .fold(0.0f32, f32::max);
    let bottom = words
        .iter()
        .map(|word| word.bbox.y + word.bbox.height)
        .fold(0.0f32, f32::max);
    BoundingBox {
        x: left,
        y: top,
        width: (right - left).max(0.0),
        height: (bottom - top).max(0.0),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        normalize_line_text, preprocessing_scale, select_best_lines, select_language_tags,
        LanguageLine,
    };
    use crate::models::{BoundingBox, OcrLine, OcrWord};

    fn line(text: &str, x: f32, y: f32, width: f32) -> OcrLine {
        OcrLine {
            text: text.to_string(),
            words: vec![OcrWord {
                text: text.to_string(),
                bbox: BoundingBox {
                    x,
                    y,
                    width,
                    height: 20.0,
                },
            }],
            bbox: BoundingBox {
                x,
                y,
                width,
                height: 20.0,
            },
        }
    }

    #[test]
    fn preprocessing_upscales_small_images_and_caps_large_images() {
        assert_eq!(preprocessing_scale(600, 400), 3.0);
        assert_eq!(preprocessing_scale(2200, 1000), 1.0);
        assert_eq!(preprocessing_scale(4800, 1200), 0.5);
    }

    #[test]
    fn chooses_both_installed_japanese_and_english_engines() {
        let tags = select_language_tags(&["de-DE".into(), "en-US".into(), "ja-JP".into()]).unwrap();
        assert_eq!(tags, ["en-US", "ja-JP"]);
    }

    #[test]
    fn normalizes_japanese_word_splits_without_removing_latin_spaces() {
        let words = vec![
            OcrWord {
                text: "観".into(),
                bbox: BoundingBox {
                    x: 0.0,
                    y: 0.0,
                    width: 18.0,
                    height: 18.0,
                },
            },
            OcrWord {
                text: "光".into(),
                bbox: BoundingBox {
                    x: 19.0,
                    y: 0.0,
                    width: 18.0,
                    height: 18.0,
                },
            },
            OcrWord {
                text: "English,".into(),
                bbox: BoundingBox {
                    x: 40.0,
                    y: 0.0,
                    width: 60.0,
                    height: 18.0,
                },
            },
            OcrWord {
                text: "Report".into(),
                bbox: BoundingBox {
                    x: 104.0,
                    y: 0.0,
                    width: 50.0,
                    height: 18.0,
                },
            },
        ];
        assert_eq!(normalize_line_text(&words), "観光English, Report");
    }

    #[test]
    fn selects_readable_script_candidate_for_overlapping_lines() {
        let selected = select_best_lines(vec![
            LanguageLine {
                language: "en-US".into(),
                line: line("E E E", 0.0, 10.0, 100.0),
            },
            LanguageLine {
                language: "ja-JP".into(),
                line: line("観光案内", 0.0, 10.0, 100.0),
            },
            LanguageLine {
                language: "ja-JP".into(),
                line: line("Customer Report", 0.0, 40.0, 140.0),
            },
            LanguageLine {
                language: "en-US".into(),
                line: line("Customer Report", 0.0, 40.0, 140.0),
            },
        ]);
        assert_eq!(selected.len(), 2);
        assert_eq!(selected[0].text, "観光案内");
        assert_eq!(selected[1].text, "Customer Report");
    }
}
