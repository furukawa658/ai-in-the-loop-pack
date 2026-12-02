# AI-IN-THE-LOOP Pack Product Roadmap

## 1. Purpose

Deliver a family of VS Code extensions, CLIs, and MCP servers that can scan AI-generated or AI-edited artifacts, verify findings, and perform only bounded, reversible repairs.

The roadmap starts with SLIDEX-RAY v0.2. Each new format begins as a read-only v0.1 product and becomes editable only after its stable identity model, anomaly precision, and rollback path are proven.

## 2. Current Baseline

| Component | Status | Public surface |
| --- | --- | --- |
| SLIDEX-RAY | v0.1.0 published | CLI, stdio MCP, VS Code commands, Problems |
| AI-IN-THE-LOOP PACK | v0.1.0 published | Includes `ShunsukeF.slidex-ray` |
| xray-core | v0.1.0 internal package | Shared scan and diff contracts |
| SHEET-X-RAY | Designed, not implemented | None |
| DOC-X-RAY | Designed, not implemented | None |
| PIPE-X-RAY | Designed, not implemented | None |

Source design:

- [AI-IN-THE-LOOP Concept Design](ai-in-the-loop-design.md)
- [SLIDEX-RAY Marketplace Plan](slidex-ray-marketplace-plan.md)
- [Release Gates](release-gates.md)

## 3. Delivery Rules

1. A product ships read-only before it writes to the source artifact.
2. Patch operations are allowlisted by domain; arbitrary text, XML, ZIP, or JSON mutation is prohibited.
3. Every patch run validates the input hash, creates a recoverable snapshot, writes atomically, rescans, diffs, and rolls back on regression.
4. Text, semantic, numeric, style, authorization, deployment-target, and contract changes require explicit human review.
5. CLI, MCP, and VS Code expose equivalent structured results from one domain implementation.
6. A member extension is published and smoke-tested before its Marketplace ID is added to the Extension Pack.
7. Tags, publishing, deletion, and public metadata changes require separate user approval.

## 4. Milestone: SLIDEX-RAY v0.2

### Goal

Allow a PPTX shape to be repositioned or resized through a bounded, previewable, reversible workflow.

### First supported operations

- `move_shape`: update only the targeted shape's `x` and `y` offsets.
- `resize_shape`: update only the targeted shape's width and height.
- Support non-group slide shapes with stable v0.1 scanner IDs.
- Derive the initial patches from `SAFE_MARGIN_VIOLATION` and a narrow deterministic subset of `SHAPE_OVERLAP`.

### Exclusions

No text, font, color, rotation, z-order, group-child, slide-order, slide-creation, slide-deletion, SmartArt, chart, media, animation, or master-layout edits in v0.2.

### Exit criteria

- Accepted patches change only the targeted geometry and preserve all unrelated shape text, relationships, styles, and slides in fixtures.
- A stale hash, unsupported operation, invalid target, out-of-bounds result, or malformed patch changes no source bytes.
- A forced regression restores the exact source bytes and the restored scan matches the base scan.
- CLI, MCP, VS Code preview/Quick Fix, package content, Windows, Ubuntu, GitHub Release, and Marketplace installation checks pass.

## 5. Milestone: Shared Safety Infrastructure

Extract the lifecycle proven by SLIDEX-RAY v0.2 without moving domain-specific mutation into `xray-core`.

- Shared `PatchSet`, validation, snapshot, apply, rollback, and heal result contracts.
- Common bounds for patch count, retry count, file size, timeout, and output expansion.
- Stable patch signatures and rejected-operation records.
- Structured applied, skipped, rolled-back, stalled, and human-review outcomes.
- Snapshot retention and cleanup policy.
- Audit metadata containing hashes and decisions without file contents or secrets.

`xray-core` owns validation and lifecycle contracts. A domain adapter owns parsing and the actual allowlisted edit.

## 6. Milestone: SHEET-X-RAY v0.1

### Goal

Scan `.xlsx` and CSV artifacts without modifying them.

### Initial checks

- Formula error tokens such as `#REF!`, `#VALUE!`, `#DIV/0!`, and `#N/A`.
- Invalid sheet or range references and statically detectable cycles.
- Merged-cell and formula collisions.
- Estimated clipping from narrow columns or short rows.
- Stable workbook, sheet, row, and cell identities.

### Constraints

Do not recalculate formulas or claim Excel parity. Do not change values, formulas, cached results, styles, charts, macros, or external connections. CSV delimiter, encoding, and header handling must be explicit or reported as detected evidence.

### Release result

Publish `sheet-xray-v0.1.0`, verify standalone installation, then add `ShunsukeF.sheet-xray` to the Pack and publish the next Pack version.

## 7. Milestone: DOC-X-RAY v0.1

### Stage A: Markdown and DOCX

- Heading hierarchy, duplicate IDs, broken internal links, and malformed Markdown tables.
- DOCX paragraph, table, section, header, footer, image, and relationship integrity.
- Missing internal references and inconsistent numbering when determinable from OpenXML.

### Stage B: PDF

- Add page, text, image, and boundary evidence only after parser licensing and security review.
- Report extraction-based findings separately from rendering evidence.

### Constraints

No semantic rewriting, tracked-change modification, field replacement, style edits, or embedded-content mutation.

### Release result

Publish `doc-xray-v0.1.0`, verify standalone installation, then add `ShunsukeF.doc-xray` to the Pack and publish the next Pack version.

## 8. Milestone: PIPE-X-RAY v0.1

### Goal

Normalize CI definitions into read-only evidence, beginning with GitHub Actions.

### Initial GitHub Actions checks

- Invalid `needs` references and DAG cycles.
- Invalid workflow, job, step, matrix, environment, and output references.
- Unpinned third-party actions.
- Overly broad or missing explicit permissions.
- Broken local action and reusable-workflow paths.
- Cache drift, unresolved secret references, and obvious timeout omissions.

### Later adapters

Add GitLab CI, Azure Pipelines, and CircleCI as separate adapter milestones. Preserve provider-specific behavior and do not migrate one CI dialect to another automatically.

### Release result

Publish `pipe-xray-v0.1.0`, verify standalone installation, then add `ShunsukeF.pipe-xray` to the Pack and publish the next Pack version.

## 9. Milestone: Product-Specific Safe Repair

After each read-only product has stable identities and rollback fixtures, evaluate one bounded v0.2 repair scope.

| Product | Candidate v0.2 scope | Always require human confirmation |
| --- | --- | --- |
| SHEET-X-RAY | Bounded column width, row height, and number-format changes | Cell values, formulas, calculated results |
| DOC-X-RAY | Markdown heading/link syntax and limited DOCX relationship repair | Wording, style, numbering, tracked changes |
| PIPE-X-RAY | Allowlisted permission and timeout normalization | Secrets, environments, deployment targets, branch policy |

A technically possible patch does not qualify for v0.2 until anomaly precision, stable IDs, reversible fixtures, and a rollback test are available.

## 10. Milestone: Pack and v1.0 Hardening

### Pack update rule

1. Publish and install-test the standalone extension.
2. Add its Marketplace ID to the Pack manifest and README.
3. Update the package-content test.
4. Publish the Pack with a new `pack-v*` tag and verify the complete install graph.

### v1.0 criteria

- All products use the common lifecycle and audit contracts.
- CLI and MCP schemas are versioned and compatibility-tested.
- Every published domain is explicitly read-only or has one proven bounded repair path.
- Deterministic findings, estimates, and human-review findings are visibly distinct.
- Supply-chain, package-content, secret, telemetry, network, path, archive, and untrusted-workspace checks pass.
- Upgrade and rollback behavior is verified for standalone and Pack installation.

## 11. Cross-Product Gate Matrix

| Gate | Required evidence |
| --- | --- |
| Specification | Scope, exclusions, identity model, anomaly codes, and fixtures are documented |
| Behavior | Positive, negative, boundary, malformed-input, and unchanged-input tests pass |
| Safety | Read-only hash preservation or exact rollback is proven |
| Contract | CLI, MCP, and VS Code return equivalent structured results |
| Security | Paths, archives, XML/entity handling, sizes, permissions, secrets, and timeouts are bounded |
| Packaging | VSIX files, icon dimensions, README, LICENSE, publisher, engine, and version pass checks |
| Extension Host | Commands, diagnostics, MCP discovery, and installation pass |
| Release | CI passes and GitHub Release matches the Marketplace version |
| Post-release | Marketplace installation and one representative workflow pass |

## 12. Issue Delivery Sequence

Each milestone is tracked by one parent issue and one-day child issues. Each child produces one reviewable result and links implementation PRs with `Fixes #<issue-number>`.

1. Make the contract or safety boundary executable in tests.
2. Implement the smallest vertical slice.
3. Connect the public interface.
4. Validate and publish the product.
5. Update the Pack only after standalone publication succeeds.

## 13. Open Decisions

- Which anomaly/operation pair becomes the first SLIDEX-RAY Quick Fix.
- Whether repair commands require an explicit `--yes` or VS Code confirmation by default.
- Snapshot retention duration and disk quota.
- Whether SHEET-X-RAY or DOC-X-RAY follows SLIDEX-RAY v0.2 if priorities change.
- Which PDF parser is acceptable after license and security review.
- When each read-only product qualifies for a v0.2 repair milestone.

## 14. Explicit Non-Goals

- Building a human authoring application for slides, sheets, or documents.
- Replacing PowerPoint, Excel, Word, PDF viewers, or CI providers.
- Applying semantic rewrites from unreviewed free-form prompts.
- Guaranteeing exact rendering parity across all applications, fonts, and platforms.
- Migrating users between CI providers or document formats automatically.
- Treating this roadmap as authorization to publish; every external release operation needs separate approval.
