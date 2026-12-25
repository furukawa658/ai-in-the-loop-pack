use image::{imageops, RgbaImage};

pub fn read_jpeg_exif_orientation(bytes: &[u8]) -> u8 {
    if bytes.len() < 4 || bytes[0..2] != [0xff, 0xd8] {
        return 1;
    }
    let mut cursor = 2;
    while cursor + 4 <= bytes.len() {
        if bytes[cursor] != 0xff {
            cursor += 1;
            continue;
        }
        while cursor < bytes.len() && bytes[cursor] == 0xff {
            cursor += 1;
        }
        if cursor >= bytes.len() {
            break;
        }
        let marker = bytes[cursor];
        cursor += 1;
        if marker == 0xda || marker == 0xd9 {
            break;
        }
        if marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            continue;
        }
        if cursor + 2 > bytes.len() {
            break;
        }
        let length = u16::from_be_bytes([bytes[cursor], bytes[cursor + 1]]) as usize;
        if length < 2 || cursor + length > bytes.len() {
            break;
        }
        let payload = &bytes[cursor + 2..cursor + length];
        if marker == 0xe1 {
            if let Some(orientation) = parse_exif_orientation(payload) {
                return orientation;
            }
        }
        cursor += length;
    }
    1
}

fn parse_exif_orientation(payload: &[u8]) -> Option<u8> {
    const EXIF_HEADER: &[u8] = b"Exif\0\0";
    if !payload.starts_with(EXIF_HEADER) {
        return None;
    }
    let tiff = &payload[EXIF_HEADER.len()..];
    if tiff.len() < 8 {
        return None;
    }
    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    if read_u16(tiff, 2, little_endian)? != 42 {
        return None;
    }
    let ifd_offset = read_u32(tiff, 4, little_endian)? as usize;
    if ifd_offset + 2 > tiff.len() {
        return None;
    }
    let entries = read_u16(tiff, ifd_offset, little_endian)? as usize;
    for index in 0..entries {
        let entry = ifd_offset
            .checked_add(2)?
            .checked_add(index.checked_mul(12)?)?;
        if entry + 12 > tiff.len() {
            return None;
        }
        if read_u16(tiff, entry, little_endian)? != 0x0112 {
            continue;
        }
        if read_u16(tiff, entry + 2, little_endian)? != 3
            || read_u32(tiff, entry + 4, little_endian)? == 0
        {
            return None;
        }
        let orientation = read_u16(tiff, entry + 8, little_endian)?;
        return (1..=8).contains(&orientation).then_some(orientation as u8);
    }
    None
}

fn read_u16(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u16> {
    let value = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(if little_endian {
        u16::from_le_bytes(value)
    } else {
        u16::from_be_bytes(value)
    })
}

fn read_u32(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u32> {
    let value = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(if little_endian {
        u32::from_le_bytes(value)
    } else {
        u32::from_be_bytes(value)
    })
}

pub fn apply_exif_orientation(image: RgbaImage, orientation: u8) -> RgbaImage {
    match orientation {
        2 => imageops::flip_horizontal(&image),
        3 => imageops::rotate180(&image),
        4 => imageops::flip_vertical(&image),
        5 => imageops::flip_vertical(&imageops::rotate270(&image)),
        6 => imageops::rotate90(&image),
        7 => imageops::flip_vertical(&imageops::rotate90(&image)),
        8 => imageops::rotate270(&image),
        _ => image,
    }
}

pub fn oriented_dimensions(width: u32, height: u32, orientation: u8) -> (u32, u32) {
    if (5..=8).contains(&orientation) {
        (height, width)
    } else {
        (width, height)
    }
}

#[cfg(test)]
mod tests {
    use super::{apply_exif_orientation, read_jpeg_exif_orientation};
    use image::{Rgba, RgbaImage};

    #[test]
    fn reads_little_endian_exif_orientation() {
        let mut bytes = vec![0xff, 0xd8, 0xff, 0xe1, 0x00, 0x22];
        bytes.extend_from_slice(b"Exif\0\0II\x2a\0\x08\0\0\0");
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&0x0112u16.to_le_bytes());
        bytes.extend_from_slice(&3u16.to_le_bytes());
        bytes.extend_from_slice(&1u32.to_le_bytes());
        bytes.extend_from_slice(&6u16.to_le_bytes());
        bytes.extend_from_slice(&0u16.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(read_jpeg_exif_orientation(&bytes), 6);
    }

    #[test]
    fn rotates_clockwise_for_orientation_six() {
        let mut image = RgbaImage::new(2, 3);
        image.put_pixel(0, 0, Rgba([255, 0, 0, 255]));
        image.put_pixel(1, 2, Rgba([0, 0, 255, 255]));
        let oriented = apply_exif_orientation(image, 6);
        assert_eq!(oriented.dimensions(), (3, 2));
        assert_eq!(oriented.get_pixel(2, 0).0, [255, 0, 0, 255]);
        assert_eq!(oriented.get_pixel(0, 1).0, [0, 0, 255, 255]);
    }
}
