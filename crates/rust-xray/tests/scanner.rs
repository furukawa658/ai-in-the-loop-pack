use rust_xray::healer::{apply_edits_to_str, heal_path, heal_path_with_options};
use rust_xray::scanner::{scan_path, scan_source, ScanOptions};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT_TEST: AtomicUsize = AtomicUsize::new(0);

struct Fixture {
    directory: PathBuf,
    file: PathBuf,
}

impl Fixture {
    fn new(source: &str) -> Self {
        Self::in_directory(source, None)
    }

    fn in_directory(source: &str, cargo: Option<&str>) -> Self {
        let id = NEXT_TEST.fetch_add(1, Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!("rust-xray-{}-{id}", std::process::id()));
        fs::create_dir_all(directory.join("src")).expect("create fixture directory");
        let file = directory.join("src").join("lib.rs");
        fs::write(&file, source).expect("write Rust fixture");
        if let Some(cargo) = cargo {
            fs::write(directory.join("Cargo.toml"), cargo).expect("write Cargo fixture");
        }
        Self { directory, file }
    }

    fn read(&self) -> String {
        fs::read_to_string(&self.file).expect("read fixture")
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

#[test]
fn detects_all_fifteen_rules_from_ast() {
    let source = r#"
use std::sync::{Arc, Mutex};

async fn worker_async() {}

#[no_mangle]
pub extern "C" fn boundary(value: Option<i32>) -> i32 {
    let parsed = value.unwrap();
    unsafe { parsed }
}

pub async fn inspect(
    lock: &Mutex<i32>,
    text: String,
    values: Vec<i32>,
) -> std::io::Result<String> {
    let guard = lock.lock().unwrap();
    let _ = std::fs::read_to_string("config.txt");
    std::thread::sleep(std::time::Duration::from_millis(1));
    worker_async().await;
    worker_async();
    for _ in 0..2 {
        let mut buffer = String::new();
        buffer.push_str("x");
    }
    let cloned = text.clone();
    consume(cloned.clone());
    let shared = Arc::new(Mutex::new(values[0]));
    let api_key = "sk_live_1234567890abcdef";
    let selected = Some("ok").unwrap();
    let _ = *guard;
    let _ = shared;
    let _ = api_key;
    let _ = selected;
    todo!();
    Ok(std::fs::read_to_string("next.txt").unwrap())
}

fn consume(_value: String) {}
"#;
    let diagnostics = scan_source("src/lib.rs", source).expect("valid Rust source");
    let rules = diagnostics
        .iter()
        .map(|diagnostic| diagnostic.rule_id.as_str())
        .collect::<HashSet<_>>();

    for rule in 1..=15 {
        let expected = format!("RUST-{rule:03}");
        assert!(
            rules.contains(expected.as_str()),
            "missing {expected}; got {diagnostics:#?}"
        );
    }
}

#[test]
fn applies_only_guarded_repairs_and_preserves_boundaries() {
    let source = r#"
pub fn load(path: &str) -> std::io::Result<String> {
    // Japanese text: 日本語
    std::fs::read_to_string(path).unwrap()
}

pub fn display() -> String {
    Some("value").unwrap().to_string()
}
"#;
    let diagnostics = scan_source("src/lib.rs", source).expect("valid Rust source");
    let unwraps = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.rule_id == "RUST-001")
        .collect::<Vec<_>>();
    assert_eq!(unwraps.len(), 2);
    assert!(unwraps[0].fix.is_some());
    assert!(unwraps[1].fix.is_none());

    let repaired = apply_edits_to_str(source, &diagnostics);
    assert!(repaired.contains("std::fs::read_to_string(path)?"));
    assert!(repaired.contains("Some(\"value\").unwrap()"));
    assert!(repaired.contains("日本語"));
}

#[test]
fn honors_inline_ignores_and_test_scopes() {
    let source = r#"
// rust-xray:ignore RUST-001
fn first() { let _ = Some(1).unwrap(); }
fn second() { let _ = Some(2).unwrap(); // rust-xray:ignore RUST-001
}
fn third() { let _ = Some(3).unwrap(); }

#[cfg(test)]
mod tests {
    #[test]
    fn allows_test_only_shortcuts() {
        todo!();
        Some(1).unwrap();
    }
}
"#;
    let diagnostics = scan_source("src/lib.rs", source).expect("valid Rust source");
    let unwraps = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.rule_id == "RUST-001")
        .collect::<Vec<_>>();
    assert_eq!(unwraps.len(), 1);
    assert_eq!(unwraps[0].line, 6);
    assert!(!diagnostics
        .iter()
        .any(|diagnostic| diagnostic.rule_id == "RUST-002"));
}

#[test]
fn does_not_generate_async_repairs_inside_sync_nested_scopes() {
    let source = r#"
use std::time::Duration;
pub async fn run() {
    fn nested() {
        let _ = std::fs::read_to_string("config.txt");
    }
    let sync_closure = || std::thread::sleep(Duration::from_millis(1));
    nested();
    sync_closure();
}
"#;
    let cargo = "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n\n[dependencies]\ntokio = { version = \"1\", features = [\"fs\", \"time\"] }\n";
    let fixture = Fixture::in_directory(source, Some(cargo));

    let report = scan_path(&fixture.directory).expect("scan fixture");
    assert!(report.diagnostics.iter().all(|diagnostic| {
        !matches!(diagnostic.rule_id.as_str(), "RUST-009" | "RUST-010")
    }));

    let healed = heal_path(&fixture.directory, Some(&[
        "RUST-009".to_string(),
        "RUST-010".to_string(),
    ]))
    .expect("heal fixture");
    assert_eq!(healed.files_modified, 0);
    assert_eq!(fixture.read(), source);
}

#[test]
fn adds_minimal_tokio_features_only_when_requested() {
    let source = r#"
use std::time::Duration;
pub async fn run() {
    let _ = std::fs::read_to_string("config.txt");
    std::thread::sleep(Duration::from_millis(1));
}
"#;
    let cargo =
        "[package]\nname = \"demo\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\nserde = \"1\"\n";
    let fixture = Fixture::in_directory(source, Some(cargo));

    let default = heal_path(
        &fixture.directory,
        Some(&["RUST-009".to_string(), "RUST-010".to_string()]),
    )
    .expect("default heal");
    assert_eq!(default.files_modified, 0);
    assert_eq!(default.edits_applied, 0);

    let options = ScanOptions {
        add_missing_deps: true,
    };
    let result = heal_path_with_options(
        &fixture.directory,
        Some(&["RUST-009".to_string(), "RUST-010".to_string()]),
        &options,
    )
    .expect("guarded dependency heal");
    assert_eq!(result.files_modified, 2);
    assert_eq!(result.edits_applied, 3);
    let repaired = fixture.read();
    assert!(repaired.contains("tokio::fs::read_to_string(\"config.txt\").await"));
    assert!(repaired.contains("tokio::time::sleep(Duration::from_millis(1)).await"));
    let cargo = fs::read_to_string(fixture.directory.join("Cargo.toml")).expect("read Cargo.toml");
    assert!(cargo.contains("tokio = { version = \"1\", features = [\"fs\", \"time\"] }"));
    assert!(!result
        .remaining_report
        .diagnostics
        .iter()
        .any(|diagnostic| matches!(diagnostic.rule_id.as_str(), "RUST-009" | "RUST-010")));
    let check = Command::new("cargo")
        .args(["check", "--quiet", "--manifest-path"])
        .arg(fixture.directory.join("Cargo.toml"))
        .output()
        .expect("run cargo check for healed fixture");
    assert!(
        check.status.success(),
        "cargo check failed:\nstdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&check.stdout),
        String::from_utf8_lossy(&check.stderr)
    );
}

#[test]
fn scans_directories_and_excludes_tests_directory() {
    let fixture = Fixture::new("pub fn clean() {}\n");
    let tests_directory = fixture.directory.join("tests");
    fs::create_dir_all(&tests_directory).expect("create tests directory");
    fs::write(
        tests_directory.join("integration.rs"),
        "fn test_only() { todo!(); }\n",
    )
    .expect("write integration test");

    let report = scan_path(&fixture.directory).expect("scan fixture directory");
    assert_eq!(report.files_scanned, 2);
    assert!(report.diagnostics.is_empty());
}

#[test]
fn fixture_paths_remain_stable() {
    let fixture = Fixture::new("pub fn value() { Some(1).unwrap(); }\n");
    let diagnostics =
        scan_source(&fixture.file.to_string_lossy(), &fixture.read()).expect("scan fixture");
    assert_eq!(diagnostics[0].file, fixture.file.to_string_lossy());
}

#[allow(dead_code)]
fn _assert_path(_path: &Path) {}
