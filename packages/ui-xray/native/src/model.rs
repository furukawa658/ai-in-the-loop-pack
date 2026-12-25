use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UiElement {
    pub id: usize,
    pub fp: String,
    pub role: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    pub rect: Rect,
    pub enabled: bool,
    pub focused: bool,
    pub source: String,
}

impl UiElement {
    pub fn compute_fingerprint(role: &str, name: &str, rect: &Rect) -> String {
        let input = format!("{}:{}:{}:{}", role, name, rect.x.div_euclid(16), rect.y.div_euclid(16));
        let mut hash = 0x811c9dc5u32;
        for scalar in input.chars() {
            hash ^= scalar as u32;
            hash = hash.wrapping_mul(0x01000193);
        }
        format!("{hash:08x}")
    }

    pub fn to_compact_line(&self) -> String {
        let mut flags = Vec::new();
        if !self.enabled {
            flags.push("disabled");
        }
        if self.focused {
            flags.push("focused");
        }
        if self.source == "ocr" {
            flags.push("ocr");
        }
        let flag_text = if flags.is_empty() {
            String::new()
        } else {
            format!(" [{}]", flags.join(","))
        };
        let value_text = self
            .value
            .as_deref()
            .map(|value| format!(" val=\"{}\"", value.replace('\n', " ")))
            .unwrap_or_default();
        format!(
            "[{}] {} \"{}\" ({},{},{},{}){}{}",
            self.id,
            self.role,
            self.name.replace('\n', " "),
            self.rect.x,
            self.rect.y,
            self.rect.w,
            self.rect.h,
            value_text,
            flag_text
        )
    }
}

#[derive(Debug, Default)]
pub struct UiIdRegistry {
    ids_by_key: HashMap<String, usize>,
    next_id: usize,
}

impl UiIdRegistry {
    pub fn reconcile(&mut self, elements: &mut [UiElement]) -> HashMap<usize, usize> {
        let mut occurrences = HashMap::new();
        let mut current_keys = HashSet::new();
        let mut remapped_ids = HashMap::new();
        for element in elements {
            let occurrence = occurrences.entry(element.fp.clone()).or_insert(0usize);
            let key = format!("{}:{occurrence}", element.fp);
            *occurrence += 1;
            current_keys.insert(key.clone());
            let id = if let Some(id) = self.ids_by_key.get(&key) {
                *id
            } else {
                let id = (self.next_id + 1).max(1);
                self.next_id = id;
                self.ids_by_key.insert(key, id);
                id
            };
            remapped_ids.insert(element.id, id);
            element.id = id;
        }
        self.ids_by_key.retain(|key, _| current_keys.contains(key));
        remapped_ids
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub window_title: String,
    pub window_rect: Rect,
    pub elapsed_ms: u128,
    pub elements: Vec<UiElement>,
}

impl ScanResult {
    pub fn to_compact_text(&self) -> String {
        let mut lines = vec![format!(
            "# Window: \"{}\" ({},{},{},{}) [{}ms]",
            self.window_title,
            self.window_rect.x,
            self.window_rect.y,
            self.window_rect.w,
            self.window_rect.h,
            self.elapsed_ms
        )];
        lines.extend(self.elements.iter().map(UiElement::to_compact_line));
        lines.join("\n")
    }
}
