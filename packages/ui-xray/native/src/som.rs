use crate::model::UiElement;
use image::{Rgba, RgbaImage};

pub fn render_set_of_mark(image: &mut RgbaImage, elements: &[UiElement]) {
    let (width, height) = image.dimensions();
    for element in elements {
        let color = if element.source == "ocr" { Rgba([255, 64, 160, 255]) } else { Rgba([0, 229, 255, 255]) };
        let x0 = element.rect.x.max(0) as u32;
        let y0 = element.rect.y.max(0) as u32;
        if x0 >= width || y0 >= height {
            continue;
        }
        let x1 = (element.rect.x.saturating_add(element.rect.w)).max(0) as u32;
        let y1 = (element.rect.y.saturating_add(element.rect.h)).max(0) as u32;
        let x1 = x1.min(width - 1);
        let y1 = y1.min(height - 1);
        if x1 <= x0 || y1 <= y0 {
            continue;
        }
        for thickness in 0..2 {
            for x in x0..=x1 {
                if y0 + thickness < height {
                    image.put_pixel(x, y0 + thickness, color);
                }
                if y1 >= thickness {
                    image.put_pixel(x, y1 - thickness, color);
                }
            }
            for y in y0..=y1 {
                if x0 + thickness < width {
                    image.put_pixel(x0 + thickness, y, color);
                }
                if x1 >= thickness {
                    image.put_pixel(x1 - thickness, y, color);
                }
            }
        }
        draw_number(image, x0, y0.saturating_sub(9), element.id, color);
    }
}

fn draw_number(image: &mut RgbaImage, start_x: u32, start_y: u32, number: usize, color: Rgba<u8>) {
    const GLYPHS: [[u8; 7]; 10] = [
        [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
        [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
        [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
        [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
        [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
        [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
        [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
        [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
        [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
    ];
    let (width, height) = image.dimensions();
    for (offset, digit) in number.to_string().chars().enumerate() {
        let Some(index) = digit.to_digit(10) else { continue };
        for (row, bits) in GLYPHS[index as usize].iter().enumerate() {
            for column in 0..5 {
                if (bits >> (4 - column)) & 1 == 1 {
                    let x = start_x + (offset as u32 * 6) + column;
                    let y = start_y + row as u32;
                    if x < width && y < height {
                        image.put_pixel(x, y, color);
                    }
                }
            }
        }
    }
}
