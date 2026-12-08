use crate::scanner::{scan_path_with_options, Diagnostic, ScanOptions, ScanReport, TextEdit};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HealResult {
    pub tool: String,
    pub files_modified: usize,
    pub edits_applied: usize,
    pub applied_rules: Vec<String>,
    pub remaining_report: ScanReport,
}

pub fn heal_path(target: &Path, rules: Option<&[String]>) -> Result<HealResult, String> {
    heal_path_with_options(target, rules, &ScanOptions::default())
}

pub fn heal_path_with_options(
    target: &Path,
    rules: Option<&[String]>,
    options: &ScanOptions,
) -> Result<HealResult, String> {
    let initial = scan_path_with_options(target, options)?;
    let mut by_file = BTreeMap::<String, Vec<(String, TextEdit)>>::new();
    for diagnostic in &initial.diagnostics {
        if rules.is_some_and(|allowed| !allowed.iter().any(|rule| rule == &diagnostic.rule_id)) {
            continue;
        }
        if let Some(fix) = &diagnostic.fix {
            for edit in &fix.edits {
                let file = edit.file.clone().unwrap_or_else(|| diagnostic.file.clone());
                by_file
                    .entry(file)
                    .or_default()
                    .push((diagnostic.rule_id.clone(), edit.clone()));
            }
        }
    }

    for (file, edits) in &mut by_file {
        if file.ends_with("Cargo.toml") && edits.len() > 1 {
            merge_tokio_dependency_edits(edits);
        }
    }

    let mut prepared = HashMap::new();
    let mut edits_applied = 0;
    let mut applied_rules = Vec::new();
    for (file, mut edits) in by_file {
        edits.sort_by(|left, right| {
            right
                .1
                .start_offset
                .cmp(&left.1.start_offset)
                .then_with(|| right.1.end_offset.cmp(&left.1.end_offset))
        });
        let source = fs::read_to_string(&file)
            .map_err(|error| format!("Failed to read {file} for healing: {error}"))?;
        let mut output = source;
        let mut last_start = usize::MAX;
        let mut changed = false;
        for (rule, edit) in edits {
            if edit.start_offset > edit.end_offset
                || edit.end_offset > output.len()
                || edit.end_offset > last_start
                || !output.is_char_boundary(edit.start_offset)
                || !output.is_char_boundary(edit.end_offset)
            {
                continue;
            }
            output.replace_range(edit.start_offset..edit.end_offset, &edit.new_text);
            last_start = edit.start_offset;
            edits_applied += 1;
            changed = true;
            if !applied_rules.contains(&rule) {
                applied_rules.push(rule);
            }
        }
        if changed {
            prepared.insert(file, output);
        }
    }

    commit_prepared(&prepared)?;

    let remaining_report = scan_path_with_options(target, options)?;
    Ok(HealResult {
        tool: "rust-xray".to_string(),
        files_modified: prepared.len(),
        edits_applied,
        applied_rules,
        remaining_report,
    })
}

struct PreparedFile {
    target: PathBuf,
    staged: PathBuf,
    backup: PathBuf,
}

fn commit_prepared(prepared: &HashMap<String, String>) -> Result<(), String> {
    if prepared.is_empty() {
        return Ok(());
    }
    let mut entries = prepared.iter().collect::<Vec<_>>();
    entries.sort_by(|left, right| left.0.cmp(right.0));
    let process_id = std::process::id();
    let files = entries
        .into_iter()
        .enumerate()
        .map(|(index, (name, source))| {
            let target = PathBuf::from(name);
            let parent = target.parent().unwrap_or_else(|| Path::new("."));
            let file_name = target
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("rust-xray");
            let staged = parent.join(format!(".{file_name}.rust-xray-{process_id}-{index}.tmp"));
            let backup = parent.join(format!(".{file_name}.rust-xray-{process_id}-{index}.bak"));
            fs::write(&staged, source).map(|_| PreparedFile {
                target,
                staged,
                backup,
            })
        })
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to stage healed files: {error}"))?;

    let mut committed = Vec::new();
    for file in &files {
        if let Err(error) = fs::rename(&file.target, &file.backup) {
            rollback_files(&files, &committed);
            cleanup_staged(&files);
            return Err(format!(
                "Failed to stage original {}: {error}",
                file.target.display()
            ));
        }
        if let Err(error) = fs::rename(&file.staged, &file.target) {
            let _ = fs::rename(&file.backup, &file.target);
            rollback_files(&files, &committed);
            cleanup_staged(&files);
            return Err(format!(
                "Failed to replace {}: {error}",
                file.target.display()
            ));
        }
        committed.push(file.backup.clone());
    }
    for backup in committed {
        let _ = fs::remove_file(backup);
    }
    Ok(())
}

fn rollback_files(files: &[PreparedFile], committed: &[PathBuf]) {
    for backup in committed.iter().rev() {
        if let Some(file) = files.iter().find(|item| item.backup == *backup) {
            let _ = fs::remove_file(&file.target);
            let _ = fs::rename(&file.backup, &file.target);
        }
    }
}

fn cleanup_staged(files: &[PreparedFile]) {
    for file in files {
        let _ = fs::remove_file(&file.staged);
    }
}

fn merge_tokio_dependency_edits(edits: &mut Vec<(String, TextEdit)>) {
    let needs_fs = edits
        .iter()
        .any(|(_, edit)| edit.new_text.contains("\"fs\""));
    let needs_time = edits
        .iter()
        .any(|(_, edit)| edit.new_text.contains("\"time\""));
    let Some(first) = edits.first().map(|(_, edit)| edit.clone()) else {
        return;
    };
    let mut features = Vec::new();
    if needs_fs {
        features.push("\"fs\"");
    }
    if needs_time {
        features.push("\"time\"");
    }
    let leading = first
        .new_text
        .chars()
        .take_while(|character| character == &'\n')
        .collect::<String>();
    let dependency = format!(
        "tokio = {{ version = \"1\", features = [{}] }}\n",
        features.join(", ")
    );
    let new_text = if first.new_text.contains("[dependencies]") {
        format!("{leading}[dependencies]\n{dependency}")
    } else {
        format!("{leading}{dependency}")
    };
    edits.clear();
    edits.push((
        "RUST-009/010".to_string(),
        TextEdit {
            file: first.file,
            start_offset: first.start_offset,
            end_offset: first.end_offset,
            new_text,
        },
    ));
}

pub fn apply_edits_to_str(source: &str, diagnostics: &[Diagnostic]) -> String {
    let mut edits = diagnostics
        .iter()
        .filter_map(|diagnostic| diagnostic.fix.as_ref())
        .flat_map(|fix| fix.edits.iter())
        .filter(|edit| edit.file.is_none())
        .cloned()
        .collect::<Vec<_>>();
    edits.sort_by_key(|edit| std::cmp::Reverse(edit.start_offset));
    let mut output = source.to_string();
    let mut last_start = usize::MAX;
    for edit in edits {
        if edit.start_offset <= edit.end_offset
            && edit.end_offset <= output.len()
            && edit.end_offset <= last_start
            && output.is_char_boundary(edit.start_offset)
            && output.is_char_boundary(edit.end_offset)
        {
            output.replace_range(edit.start_offset..edit.end_offset, &edit.new_text);
            last_start = edit.start_offset;
        }
    }
    output
}
