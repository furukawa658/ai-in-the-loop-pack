use image::{Rgba, RgbaImage};
use ocr_xray::models::BoundingBox;
use ocr_xray::redaction::redact_to_copy;
use tempfile::TempDir;

#[test]
fn writes_redacted_copy_without_changing_original() {
    let temporary = TempDir::new().unwrap();
    let input = temporary.path().join("input.png");
    let output = temporary.path().join("input.redacted.png");
    RgbaImage::from_pixel(20, 20, Rgba([255, 255, 255, 255])).save(&input).unwrap();

    let count = redact_to_copy(&input, &output, &[BoundingBox { x: 5.2, y: 6.1, width: 4.2, height: 3.2 }]).unwrap();
    assert_eq!(count, 1);
    assert_eq!(image::open(&input).unwrap().to_rgba8().get_pixel(6, 7).0, [255, 255, 255, 255]);
    assert_eq!(image::open(&output).unwrap().to_rgba8().get_pixel(6, 7).0, [0, 0, 0, 255]);
}
