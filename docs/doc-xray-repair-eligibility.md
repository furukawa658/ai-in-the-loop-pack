# DOC-X-RAY Repair Eligibility

## 1. Decision

Decision: defer DOC-X-RAY v0.2 repair implementation.

Markdown and DOCX scans expose stable document, block, relationship, and part identities, but the repository does not yet have exact, reversible Markdown/DOCX mutation adapters. PDF parsing is separately deferred and cannot be used as a repair prerequisite.

No document repair issue is approved by this review.

## 2. Evidence Available

- Markdown heading, block, and generated/explicit heading IDs are stable within a scan.
- DOCX section, paragraph, table, header, footer, image, relationship, and numbering IDs are deterministic for the same package.
- Read-only tests prove source hashes remain unchanged for Markdown and DOCX scans.
- DOCX parsing rejects malformed archives, expanded-size overflow, entry overflow, and XML entity declarations.
- CLI and MCP results are equivalent for both supported formats.
- The PDF parser decision defers dependency adoption until runtime, native packaging, resource, and fidelity gates are proven.

## 3. Missing Eligibility Gates

Before document repair can proceed, these gaps must be closed:

- An exact Markdown rewrite adapter with source-range preservation, newline normalization control, and idempotent text patches.
- A DOCX OpenXML patch adapter with allowlisted relationship or syntax operations.
- Exact-byte snapshot and rollback tests for Markdown and DOCX.
- Preservation tests for tracked changes, fields, comments, styles, headers, footers, numbering, embedded content, and unrelated ZIP entries.
- A stale-hash and concurrent-change policy for files edited in Word or another Markdown editor.
- Rescan and diff proof that a repair does not introduce broken links, relationships, duplicate IDs, or numbering regressions.

## 4. Candidate v0.2 Scope

If the missing gates are completed, the only candidates for a future v0.2 investigation are:

- Normalizing one Markdown heading ID or one internal-link target with an exact source range.
- Repairing one broken DOCX relationship when its replacement target is known from local package evidence.

These candidates are not approved for implementation. Generic rewriting, AI-authored prose, and free-form XML mutation remain prohibited.

## 5. Human Confirmation Boundary

The following operations require human confirmation:

- Wording, punctuation, and heading-text changes.
- Paragraph order, section order, numbering, and style changes.
- Tracked changes, comments, fields, headers, footers, and embedded content.
- Any semantic correction inferred from extracted text.
- Any PDF-derived correction or coordinate interpretation.

PDF extraction, if later adopted, must be treated as parser evidence rather than rendering-equivalent truth.

## 6. Reconsideration Gate

Reconsider DOC-X-RAY repair only when all of these facts are documented:

1. The target block, relationship, or range is stable across scan and apply.
2. The patch changes only the allowlisted source range or OpenXML node.
3. Invalid and stale patches preserve the original hash.
4. Regression rollback restores exact source bytes and passes rescan/hash checks.
5. Markdown and DOCX use separate adapter allowlists and do not share a generic arbitrary text rewrite API.
6. PDF remains out of scope until its runtime and parser review is independently satisfied.
