---
name: doc-xray-safe-reader
description: Use DOC-X-RAY to scan document structure, read only a stable block or heading subtree, turn ambiguous findings into human decisions, and verify the final scan diff without rewriting the source.
---

# DOC-X-RAY Safe Reader Workflow

Use DOC-X-RAY as deterministic evidence for Markdown and DOCX. Keep the source artifact read-only throughout the DOC-X-RAY loop.

## Required Loop

1. Run `docx_scan` and retain `targetHash`, stable `blockId` values, and findings.
2. For a targeted Markdown section or DOCX block, call `docx_read_slice` with the latest `blockId`.
3. Pass the scan's `targetHash` as `expectedTargetHash` when the slice must be protected from concurrent source changes.
4. Use `maxChars` and `maxBlocks` when a tighter context budget is required. The response marks truncated data explicitly.
5. Set `resolveReferences: true` when internal Markdown anchors or directly related DOCX relationships are needed.
6. If findings require source intent, call `docx_handoff` and present its question and choices to the human owner.
7. Make any approved correction in the source document or generator, then rescan.
8. Save the before and after reports and use `docx_diff_scans` to verify that no rollback-triggering finding was introduced.

## Stop Conditions

- Stop when `expectedTargetHash` reports a conflict and refresh the scan before retrying.
- Stop when a requested `blockId` no longer exists and refresh the scan.
- Stop when `docx_handoff` returns `READY_FOR_HUMAN`; do not invent source intent.
- Do not rewrite a DOCX archive through DOC-X-RAY. Regenerate or edit it through the owning source workflow.
- Do not claim Markdown-to-DOCX semantic parity until the parity tool is published.
