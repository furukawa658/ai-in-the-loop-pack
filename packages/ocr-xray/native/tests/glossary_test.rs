use ocr_xray::glossary::GlossaryStore;
use std::fs;
use tempfile::TempDir;

#[test]
fn builds_incrementally_and_grounds_terms() {
    let temporary = TempDir::new().expect("temporary directory");
    fs::create_dir_all(temporary.path().join("docs")).unwrap();
    fs::create_dir_all(temporary.path().join("src")).unwrap();
    fs::write(
        temporary.path().join("docs/errors.md"),
        "| コード | 説明 |\n| --- | --- |\n| `E-4092` | 月次仮締バッチ未実行時の排他制御エラー |\n",
    ).unwrap();
    fs::write(
        temporary.path().join("src/order.rs"),
        "pub const SCR_ORD_042: &str = \"受注確定画面\";\n",
    ).unwrap();

    let mut store = GlossaryStore::open(temporary.path()).unwrap();
    let (first_updated, first_total) = store.build_incremental(temporary.path()).unwrap();
    assert_eq!(first_updated, 2);
    assert!(first_total >= 2);

    let (second_updated, second_total) = store.build_incremental(temporary.path()).unwrap();
    assert_eq!(second_updated, 0);
    assert_eq!(second_total, first_total);

    fs::write(
        temporary.path().join("docs/errors.md"),
        "| コード | 説明 |\n| --- | --- |\n| `E-4092` | 月次仮締バッチ未実行時の排他制御エラー |\n| `E-5001` | 外部決済タイムアウト |\n",
    ).unwrap();
    assert_eq!(store.build_incremental(temporary.path()).unwrap().0, 1);

    let entries = store.load_all_entries().unwrap();
    let grounded = store.ground_terms_in_text("SCR_ORD_042 で E-4092", &entries);
    assert!(grounded.iter().any(|entry| entry.term == "E-4092"));
    assert!(grounded.iter().any(|entry| entry.term == "SCR_ORD_042"));

    fs::remove_file(temporary.path().join("src/order.rs")).unwrap();
    store.build_incremental(temporary.path()).unwrap();
    assert!(!store.load_all_entries().unwrap().iter().any(|entry| entry.term == "SCR_ORD_042"));
}
