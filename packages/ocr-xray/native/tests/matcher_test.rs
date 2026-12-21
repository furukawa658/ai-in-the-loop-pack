use ocr_xray::matcher::{find_best_glossary_match, visual_levenshtein};
use ocr_xray::models::GlossaryEntry;

fn entry(term: &str) -> GlossaryEntry {
    GlossaryEntry {
        term: term.to_string(),
        category: "test".to_string(),
        source_file: "docs/glossary.md".to_string(),
        line_number: 1,
        snippet: format!("Definition for {term}"),
    }
}

#[test]
fn visual_pairs_have_low_cost() {
    assert_eq!(visual_levenshtein("TBL_0RDER", "TBL_ORDER"), 0.15);
    assert_eq!(visual_levenshtein("仮締処埋", "仮締処理"), 0.25);
}

#[test]
fn finds_only_unambiguous_glossary_match() {
    let entries = vec![entry("TBL_ORDER"), entry("仮締処理")];
    let matched = find_best_glossary_match("仮締処埋", &entries).expect("match");
    assert_eq!(matched.0.term, "仮締処理");
    assert!(matched.1 <= 0.25);
    assert!(find_best_glossary_match("仮締処理", &entries).is_none());

    let ambiguous = vec![entry("ERR_100"), entry("ERR_I00")];
    assert!(find_best_glossary_match("ERR_l00", &ambiguous).is_none());
}
