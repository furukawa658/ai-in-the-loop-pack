# SHEET-X-RAY Repair Eligibility

## 1. Decision

Decision: defer SHEET-X-RAY v0.2 repair implementation.

The read-only scanner provides stable workbook, sheet, row, and cell identities, but the repository does not yet have a reversible XLSX mutation adapter, exact-byte rollback fixtures, or sufficient evidence for style and formula preservation.

No spreadsheet repair issue is approved by this review. Cell values and formulas remain human-confirmed and outside the automatic repair boundary.

## 2. Evidence Available

The current scanner provides these prerequisites:

- Stable cell IDs in the form `<sheet-id>-c<address>`.
- Stable sheet order and worksheet source paths.
- Structured findings for formula errors, invalid references, cycles, merged-cell collisions, and estimated clipping.
- Read-only fixtures proving that XLSX and CSV input hashes do not change during scanning.
- Equivalent CLI and MCP results.

## 3. Missing Eligibility Gates

The following evidence is required before any SHEET-X-RAY repair can be approved:

- A domain-specific OpenXML patch adapter that allowlists exact operations and target nodes.
- Exact-byte snapshot and rollback tests for every accepted operation.
- Preservation tests for unrelated worksheets, relationships, styles, formulas, cached values, charts, macros, and external connections.
- Conflict handling for stale hashes and concurrent file changes.
- Rescan and diff gates proving no formula or relationship regression.
- Explicit evidence that column-width and row-height changes do not alter workbook semantics.

CSV repair is a separate format adapter. It must define encoding, delimiter, quoting, newline, and round-trip preservation before any edit operation is accepted.

## 4. Candidate v0.2 Scope

If the missing gates are completed, the only candidates for a future v0.2 investigation are:

- Column width changes within an explicit normalized range.
- Row height changes within an explicit normalized range.
- A narrow number-format correction when the value and formula remain byte-for-byte unchanged.

These candidates are not approved for implementation. A future issue must prove precise targeting and rollback before exposing CLI, MCP, or VS Code controls.

## 5. Human Confirmation Boundary

The following operations remain human-confirmed even after a future v0.2 adapter exists:

- Cell value changes.
- Formula insertion, replacement, or deletion.
- Calculation mode and cached-value changes.
- Merged-cell restructuring.
- Style, chart, macro, external-connection, and workbook-structure changes.

## 6. Reconsideration Gate

Reconsider SHEET-X-RAY repair only when all of these facts are documented in one implementation issue:

1. The anomaly-to-operation pair has stable targets and measured false-positive evidence.
2. A valid patch changes only the allowlisted property in fixture comparisons.
3. Invalid and stale patches leave the source hash unchanged.
4. Regression rollback restores exact source bytes and passes rescan/hash checks.
5. The operation is connected through the shared patch lifecycle and reports human-review outcomes explicitly.
