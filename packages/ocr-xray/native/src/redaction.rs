use crate::image_orientation::{apply_exif_orientation, read_jpeg_exif_orientation};
use crate::models::BoundingBox;
use anyhow::Result;
use image::{Rgba, RgbaImage};
use std::path::Path;

pub fn redact_to_copy(input: &Path, output: &Path, boxes: &[BoundingBox]) -> Result<usize> {
    let input_bytes = std::fs::read(input)?;
    let orientation = read_jpeg_exif_orientation(&input_bytes);
    let image = apply_exif_orientation(image::open(input)?.to_rgba8(), orientation);
    if boxes.is_empty() {
        image.save(output)?;
        return Ok(0);
    }
    let (width, height) = image.dimensions();
    let mut redacted = image;
    for bbox in boxes {
        let start_x = bbox.x.floor().max(0.0) as u32;
        let start_y = bbox.y.floor().max(0.0) as u32;
        let end_x = (bbox.x + bbox.width).ceil().max(0.0) as u32;
        let end_y = (bbox.y + bbox.height).ceil().max(0.0) as u32;
        let start_x = start_x.min(width);
        let start_y = start_y.min(height);
        let end_x = end_x.min(width);
        let end_y = end_y.min(height);
        fill_black(&mut redacted, start_x, start_y, end_x, end_y);
    }
    redacted.save(output)?;
    Ok(boxes.len())
}

fn fill_black(image: &mut RgbaImage, start_x: u32, start_y: u32, end_x: u32, end_y: u32) {
    for y in start_y..end_y {
        for x in start_x..end_x {
            image.put_pixel(x, y, Rgba([0, 0, 0, 255]));
        }
    }
}
