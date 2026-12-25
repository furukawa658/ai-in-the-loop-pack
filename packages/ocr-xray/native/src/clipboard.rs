use anyhow::{anyhow, Context, Result};
use serde_json::Value;
use std::path::Path;

#[cfg(windows)]
use arboard::Clipboard;
#[cfg(windows)]
use image::RgbaImage;

pub fn save_image(output: &Path) -> Result<Value> {
    #[cfg(windows)]
    {
        save_image_windows(output)
    }

    #[cfg(not(windows))]
    {
        let _ = output;
        Err(anyhow!("Clipboard image capture is available on Windows x64 only."))
    }
}

#[cfg(windows)]
fn save_image_windows(output: &Path) -> Result<Value> {
    let mut clipboard = Clipboard::new().context("Failed to open the Windows clipboard")?;
    let source = clipboard
        .get_image()
        .context("The Windows clipboard does not contain an image")?;
    let width = u32::try_from(source.width).context("Clipboard image width is too large")?;
    let height = u32::try_from(source.height).context("Clipboard image height is too large")?;
    if width == 0 || height == 0 {
        return Err(anyhow!("The Windows clipboard contains an empty image"));
    }

    let pixels = source.bytes.into_owned();
    let image = RgbaImage::from_raw(width, height, pixels)
        .ok_or_else(|| anyhow!("The Windows clipboard image has invalid pixel data"))?;
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("Failed to create {}", parent.display()))?;
    }
    let file_name = output.file_name().and_then(|value| value.to_str()).unwrap_or("clipboard.png");
    let temporary = output.with_file_name(format!(".{file_name}.{}.{}.tmp", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_nanos()));
    let save_result = image.save_with_format(&temporary, image::ImageFormat::Png);
    if let Err(error) = save_result {
        remove_temporary(&temporary)
            .with_context(|| format!("Failed to clean up after saving {} failed: {error}", output.display()))?;
        return Err(error).with_context(|| format!("Failed to save clipboard image to {}", output.display()));
    }
    if let Err(error) = std::fs::rename(&temporary, output) {
        remove_temporary(&temporary)
            .with_context(|| format!("Failed to clean up after publishing {} failed: {error}", output.display()))?;
        return Err(error).with_context(|| format!("Failed to publish clipboard image at {}", output.display()));
    }

    Ok(serde_json::json!({
        "output": output,
        "width": width,
        "height": height,
        "format": "png"
    }))
}

#[cfg(windows)]
fn remove_temporary(path: &Path) -> Result<()> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).with_context(|| format!("Failed to remove {}", path.display())),
    }
}
