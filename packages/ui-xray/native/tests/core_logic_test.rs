use image::{Rgba, RgbaImage};
use ui_xray::diff::ScanDiff;
use ui_xray::model::{Rect, ScanResult, UiElement, UiIdRegistry};
use ui_xray::som::render_set_of_mark;

fn element(id: usize, role: &str, name: &str, value: Option<&str>, rect: Rect, enabled: bool) -> UiElement {
    UiElement {
        id,
        fp: UiElement::compute_fingerprint(role, name, &rect),
        role: role.to_string(),
        name: name.to_string(),
        value: value.map(str::to_string),
        rect,
        enabled,
        focused: false,
        source: "uia".to_string(),
    }
}

#[test]
fn fingerprint_absorbs_layout_jitter() {
    let first = Rect { x: 101, y: 101, w: 80, h: 32 };
    let jitter = Rect { x: 110, y: 109, w: 82, h: 32 };
    let moved = Rect { x: 132, y: 101, w: 80, h: 32 };
    assert_eq!(UiElement::compute_fingerprint("Button", "Save", &first), UiElement::compute_fingerprint("Button", "Save", &jitter));
    assert_ne!(UiElement::compute_fingerprint("Button", "Save", &first), UiElement::compute_fingerprint("Button", "Save", &moved));
}

#[test]
fn id_registry_never_reuses_an_issued_id() {
    let mut registry = UiIdRegistry::default();
    let mut first = vec![
        element(1, "Input", "Name", None, Rect { x: 100, y: 100, w: 200, h: 30 }, true),
        element(2, "Button", "Save", None, Rect { x: 100, y: 200, w: 90, h: 30 }, true),
    ];
    registry.reconcile(&mut first);
    let save_id = first[1].id;

    let mut reordered = vec![
        element(1, "Button", "Delete all", None, Rect { x: 100, y: 200, w: 90, h: 30 }, true),
        element(2, "Button", "Save", None, Rect { x: 100, y: 200, w: 90, h: 30 }, true),
    ];
    registry.reconcile(&mut reordered);

    assert_eq!(reordered[1].id, save_id);
    assert_ne!(reordered[0].id, save_id);

    registry.reconcile(&mut []);
    let mut reappeared = vec![element(1, "Button", "Save", None, Rect { x: 100, y: 200, w: 90, h: 30 }, true)];
    registry.reconcile(&mut reappeared);
    assert!(reappeared[0].id > save_id);
}

#[test]
fn diff_reports_state_changes() {
    let previous = ScanResult {
        window_title: "Customer".to_string(),
        window_rect: Rect { x: 0, y: 0, w: 800, h: 600 },
        elapsed_ms: 10,
        elements: vec![
            element(1, "Input", "Name", Some(""), Rect { x: 100, y: 100, w: 200, h: 30 }, true),
            element(2, "Button", "Save", None, Rect { x: 100, y: 200, w: 90, h: 30 }, false),
        ],
    };
    let mut current = previous.clone();
    current.elapsed_ms = 8;
    current.elements[0].value = Some("Sample".to_string());
    current.elements[1].enabled = true;
    let patch = ScanDiff::compute(&previous, &current).to_compact_patch(&current);
    assert!(patch.contains("val: \"\" -> \"Sample\""));
    assert!(patch.contains("enabled: false -> true"));
}

#[test]
fn som_clips_out_of_bounds_elements() {
    let mut image = RgbaImage::from_pixel(100, 100, Rgba([255, 255, 255, 255]));
    let elements = vec![
        element(1, "Button", "Edge", None, Rect { x: 0, y: 2, w: 40, h: 20 }, true),
        element(2, "OcrText", "Overflow", None, Rect { x: 90, y: 90, w: 50, h: 30 }, true),
        element(3, "Button", "Negative", None, Rect { x: -20, y: -20, w: 10, h: 10 }, true),
    ];
    render_set_of_mark(&mut image, &elements);
    assert_eq!(*image.get_pixel(0, 2), Rgba([0, 229, 255, 255]));
}
