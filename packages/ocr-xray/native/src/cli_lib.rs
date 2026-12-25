use anyhow::Result;
use clap::{Parser, Subcommand};
use ocr_xray::analysis::analyze_image;
use ocr_xray::glossary::GlossaryStore;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "ocr-xray", about = "Deterministic Windows OCR scanner for AI agents")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    Scan {
        path: PathBuf,
        #[arg(long, default_value = ".")]
        root: PathBuf,
    },
    ScanPdf {
        path: PathBuf,
        #[arg(long, default_value = ".")]
        root: PathBuf,
        #[arg(long)]
        pages: Option<String>,
    },
    Redact {
        path: PathBuf,
        #[arg(long, default_value = ".")]
        root: PathBuf,
        #[arg(long)]
        output: Option<PathBuf>,
    },
    Clipboard {
        #[arg(long)]
        output: PathBuf,
    },
    Glossary {
        #[arg(long, default_value = ".")]
        root: PathBuf,
    },
    Languages,
}

pub fn run() -> Result<()> {
    match Cli::parse().command {
        Commands::Scan { path, root } => {
            println!("{}", serde_json::to_string_pretty(&analyze_image(&path, &root)?)?);
        }
        Commands::ScanPdf { path, root, pages } => {
            println!("{}", serde_json::to_string_pretty(
                &ocr_xray::analysis::analyze_pdf(&path, &root, pages.as_deref())?
            )?);
        }
        Commands::Redact { path, root, output } => {
            let report = analyze_image(&path, &root)?;
            let boxes = report.sensitive_matches.iter().map(|item| item.bbox.clone()).collect::<Vec<_>>();
            let output = output.unwrap_or_else(|| {
                let stem = path.file_stem().and_then(|value| value.to_str()).unwrap_or("image");
                let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("png");
                path.with_file_name(format!("{stem}.redacted.{extension}"))
            });
            let redacted_regions = ocr_xray::redaction::redact_to_copy(&path, &output, &boxes)?;
            println!("{}", serde_json::json!({
                "input": path,
                "output": output,
                "redacted_regions": redacted_regions,
                "kinds": report.sensitive_matches.iter().map(|item| &item.kind).collect::<Vec<_>>()
            }));
        }
        Commands::Clipboard { output } => {
            println!("{}", ocr_xray::clipboard::save_image(&output)?);
        }
        Commands::Glossary { root } => {
            let mut store = GlossaryStore::open(&root)?;
            let (updated_files, total_unique_terms) = store.build_incremental(&root)?;
            println!("{}", serde_json::json!({
                "updated_files": updated_files,
                "total_unique_terms": total_unique_terms
            }));
        }
        Commands::Languages => {
            println!("{}", serde_json::to_string_pretty(&ocr_xray::ocr_engine::available_languages()?)?);
        }
    }
    Ok(())
}
