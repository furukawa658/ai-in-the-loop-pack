use ocr_xray::models::{BoundingBox, OcrWord};
use ocr_xray::table_layout::reconstruct_tables;

fn word(text: &str, x: f32, y: f32, width: f32) -> OcrWord {
    OcrWord {
        text: text.to_string(),
        bbox: BoundingBox { x, y, width, height: 18.0 },
    }
}

#[test]
fn reconstructs_table_and_warns_on_empty_cell() {
    let words = vec![
        word("画面ID", 20.0, 10.0, 54.0),
        word("画面名", 160.0, 11.0, 54.0),
        word("権限", 320.0, 10.0, 36.0),
        word("SCR_001", 22.0, 42.0, 63.0),
        word("管理者", 322.0, 43.0, 54.0),
        word("SCR_002", 21.0, 75.0, 63.0),
        word("受注確定", 158.0, 74.0, 72.0),
        word("担当者", 319.0, 75.0, 54.0),
    ];

    let result = reconstruct_tables("screen.png", &words);
    assert_eq!(result.table_count, 1);
    assert!(result.markdown.contains("| 画面ID | 画面名 | 権限 |"));
    assert!(result.markdown.contains("| SCR_001 |  | 管理者 |"));
    assert!(result.markdown.contains("| SCR_002 | 受注確定 | 担当者 |"));
    assert_eq!(result.warnings.len(), 1);
    assert_eq!(result.warnings[0].code, "OCR-007");
}
