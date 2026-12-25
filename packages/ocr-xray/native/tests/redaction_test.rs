use image::{Rgba, RgbaImage};
use ocr_xray::models::BoundingBox;
use ocr_xray::redaction::redact_to_copy;
use std::fs;
use tempfile::TempDir;

#[test]
fn writes_redacted_copy_without_changing_original() {
    let temporary = TempDir::new().unwrap();
    let input = temporary.path().join("input.png");
    let output = temporary.path().join("input.redacted.png");
    RgbaImage::from_pixel(20, 20, Rgba([255, 255, 255, 255]))
        .save(&input)
        .unwrap();

    let count = redact_to_copy(
        &input,
        &output,
        &[BoundingBox {
            x: 5.2,
            y: 6.1,
            width: 4.2,
            height: 3.2,
        }],
    )
    .unwrap();
    assert_eq!(count, 1);
    assert_eq!(
        image::open(&input).unwrap().to_rgba8().get_pixel(6, 7).0,
        [255, 255, 255, 255]
    );
    assert_eq!(
        image::open(&output).unwrap().to_rgba8().get_pixel(6, 7).0,
        [0, 0, 0, 255]
    );
}

#[test]
fn uses_oriented_pixels_for_redaction_coordinates() {
    let temporary = TempDir::new().unwrap();
    let encoded = temporary.path().join("encoded.jpg");
    let input = temporary.path().join("input.jpg");
    let output = temporary.path().join("output.png");
    let mut image = RgbaImage::from_pixel(2, 3, Rgba([255, 255, 255, 255]));
    image.put_pixel(0, 0, Rgba([255, 0, 0, 255]));
    image::DynamicImage::ImageRgba8(image)
        .to_rgb8()
        .save(&encoded)
        .unwrap();

    let jpeg = fs::read(&encoded).unwrap();
    let mut oriented_jpeg = jpeg[..2].to_vec();
    oriented_jpeg.extend_from_slice(&[0xff, 0xe1, 0x00, 0x22]);
    oriented_jpeg.extend_from_slice(b"Exif\0\0II\x2a\0\x08\0\0\0");
    oriented_jpeg.extend_from_slice(&1u16.to_le_bytes());
    oriented_jpeg.extend_from_slice(&0x0112u16.to_le_bytes());
    oriented_jpeg.extend_from_slice(&3u16.to_le_bytes());
    oriented_jpeg.extend_from_slice(&1u32.to_le_bytes());
    oriented_jpeg.extend_from_slice(&6u16.to_le_bytes());
    oriented_jpeg.extend_from_slice(&0u16.to_le_bytes());
    oriented_jpeg.extend_from_slice(&0u32.to_le_bytes());
    oriented_jpeg.extend_from_slice(&jpeg[2..]);
    fs::write(&input, oriented_jpeg).unwrap();

    redact_to_copy(
        &input,
        &output,
        &[BoundingBox {
            x: 2.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }],
    )
    .unwrap();
    let redacted = image::open(&output).unwrap().to_rgba8();
    assert_eq!(redacted.dimensions(), (3, 2));
    assert_eq!(redacted.get_pixel(2, 0).0, [0, 0, 0, 255]);
}
