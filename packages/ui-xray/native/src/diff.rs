use crate::model::{ScanResult, UiElement};
use std::collections::HashMap;

#[derive(Debug, Default)]
pub struct ScanDiff {
    pub window_changed: bool,
    pub added: Vec<UiElement>,
    pub removed: Vec<UiElement>,
    pub modified: Vec<(UiElement, String)>,
    pub unchanged_count: usize,
}

impl ScanDiff {
    pub fn compute(previous: &ScanResult, current: &ScanResult) -> Self {
        let previous_map: HashMap<&str, &UiElement> = previous.elements.iter().map(|element| (element.fp.as_str(), element)).collect();
        let current_map: HashMap<&str, &UiElement> = current.elements.iter().map(|element| (element.fp.as_str(), element)).collect();
        let mut diff = Self {
            window_changed: previous.window_title != current.window_title,
            ..Self::default()
        };
        for element in &current.elements {
            match previous_map.get(element.fp.as_str()) {
                None => diff.added.push(element.clone()),
                Some(before) => {
                    let mut changes = Vec::new();
                    if before.value != element.value {
                        changes.push(format!(
                            "val: \"{}\" -> \"{}\"",
                            before.value.as_deref().unwrap_or(""),
                            element.value.as_deref().unwrap_or("")
                        ));
                    }
                    if before.enabled != element.enabled {
                        changes.push(format!("enabled: {} -> {}", before.enabled, element.enabled));
                    }
                    if !before.focused && element.focused {
                        changes.push("focused".to_string());
                    }
                    if changes.is_empty() {
                        diff.unchanged_count += 1;
                    } else {
                        diff.modified.push((element.clone(), changes.join(", ")));
                    }
                }
            }
        }
        diff.removed = previous.elements.iter().filter(|element| !current_map.contains_key(element.fp.as_str())).cloned().collect();
        diff
    }

    pub fn to_compact_patch(&self, current: &ScanResult) -> String {
        if self.window_changed {
            return format!("# Window switched\n{}", current.to_compact_text());
        }
        if self.added.is_empty() && self.removed.is_empty() && self.modified.is_empty() {
            return format!("# No UI change detected ({} elements unchanged) [{}ms]", self.unchanged_count, current.elapsed_ms);
        }
        let mut lines = vec![format!(
            "# UI Diff ({} unchanged, +{} added, ~{} modified, -{} removed) [{}ms]",
            self.unchanged_count,
            self.added.len(),
            self.modified.len(),
            self.removed.len(),
            current.elapsed_ms
        )];
        lines.extend(self.added.iter().map(|element| format!("+ {}", element.to_compact_line())));
        lines.extend(self.modified.iter().map(|(element, reason)| format!("~ {} ({reason})", element.to_compact_line())));
        lines.extend(self.removed.iter().map(|element| format!("- [{}] {} \"{}\"", element.id, element.role, element.name)));
        lines.join("\n")
    }
}
