use crate::model::{Rect, UiElement};
use anyhow::Result;
use image::RgbaImage;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

pub fn scan_regions(image: &RgbaImage, regions: &[Rect], start_id: usize) -> Result<Vec<UiElement>> {
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
    let mut elements = Vec::new();
    let mut next_id = start_id;
    for region in regions.iter().take(3) {
        let x = region.x.max(0) as u32;
        let y = region.y.max(0) as u32;
        let width = (region.w.max(0) as u32).min(image.width().saturating_sub(x));
        let height = (region.h.max(0) as u32).min(image.height().saturating_sub(y));
        if width < 16 || height < 16 {
            continue;
        }
        let cropped = image::imageops::crop_imm(image, x, y, width, height).to_image();
        let bitmap = to_software_bitmap(&cropped)?;
        let result = engine.RecognizeAsync(&bitmap)?.get()?;
        let lines = result.Lines()?;
        for index in 0..lines.Size()? {
            let line = lines.GetAt(index)?;
            let text = line.Text()?.to_string();
            if text.trim().is_empty() {
                continue;
            }
            let words = line.Words()?;
            let mut left = f32::MAX;
            let mut top = f32::MAX;
            let mut right = 0.0f32;
            let mut bottom = 0.0f32;
            for word_index in 0..words.Size()? {
                let word_rect = words.GetAt(word_index)?.BoundingRect()?;
                left = left.min(word_rect.X);
                top = top.min(word_rect.Y);
                right = right.max(word_rect.X + word_rect.Width);
                bottom = bottom.max(word_rect.Y + word_rect.Height);
            }
            if right > left && bottom > top {
                let rect = Rect {
                    x: region.x + left as i32,
                    y: region.y + top as i32,
                    w: (right - left) as i32,
                    h: (bottom - top) as i32,
                };
                elements.push(UiElement {
                    id: next_id,
                    fp: UiElement::compute_fingerprint("OcrText", &text, &rect),
                    role: "OcrText".to_string(),
                    name: text,
                    value: None,
                    rect,
                    enabled: true,
                    focused: false,
                    source: "ocr".to_string(),
                });
                next_id += 1;
            }
        }
    }
    Ok(elements)
}

fn to_software_bitmap(image: &RgbaImage) -> Result<SoftwareBitmap> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(image.as_raw())?;
    writer.StoreAsync()?.get()?;
    writer.FlushAsync()?.get()?;
    let buffer = writer.DetachBuffer()?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &buffer,
        BitmapPixelFormat::Rgba8,
        image.width() as i32,
        image.height() as i32,
    )?;
    Ok(SoftwareBitmap::ConvertWithAlpha(
        &bitmap,
        BitmapPixelFormat::Bgra8,
        BitmapAlphaMode::Premultiplied,
    )?)
}
