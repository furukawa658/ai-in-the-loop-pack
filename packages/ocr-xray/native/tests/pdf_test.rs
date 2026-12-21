use ocr_xray::pdf_ocr::parse_page_ranges;

#[test]
fn parses_bounded_pdf_page_ranges() {
    assert_eq!(parse_page_ranges(None, 4).unwrap(), vec![1, 2, 3, 4]);
    assert_eq!(parse_page_ranges(Some("1-3, 5"), 10).unwrap(), vec![1, 2, 3, 5]);
    assert_eq!(parse_page_ranges(Some("2-99"), 4).unwrap(), vec![2, 3, 4]);
    assert!(parse_page_ranges(Some("0"), 4).is_err());
    assert!(parse_page_ranges(Some("4-2"), 4).is_err());
}
