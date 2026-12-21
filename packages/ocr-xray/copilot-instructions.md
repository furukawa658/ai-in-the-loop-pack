# OCR-X-RAY Agent Protocol

1. Do not guess text, identifiers, table cells, or sensitive values from screenshots or scanned PDFs. Call `ocrx_read` first.
2. Pass a bounded `pages` range for PDFs when the relevant section is known. Expand the range only when the returned headings or evidence require it.
3. Use Repository Context Grounding file and line references before broad workspace searches.
4. Run `ocrx_scan` before committing or publishing visual evidence, especially when exact UI labels, error codes, totals, or secret-free screenshots are acceptance conditions.
5. Treat `OCR-003` as an error. Call `ocrx_heal` with `redactPii: true`, then use the generated `.redacted.*` copy. Do not overwrite or publish the original image.
6. Treat `OCR-004` as a rendering failure. Inspect the UI source or layout after reporting the exact missing text.
7. Use the glossary-corrected term for `OCR-005` only when OCR-X-RAY reports a unique match. Leave ambiguous corrections for human review.
8. Use `.ocr.md` sidecars for later text-based reads. Regenerate them when the source visual asset changes.
9. Remember that `Windows.Media.Ocr` does not expose confidence values. Do not invent confidence percentages from `OCR-X-RAY` output.
