---
title: AI-IN-THE-LOOP Pack product roadmap issues
repo: furukawa658/ai-in-the-loop-pack
source: docs/product-roadmap.md
---

## Deliver the AI-IN-THE-LOOP product roadmap

id: roadmap-parent
due_date: 2026-12-30
estimate_hours: 122.0
state: open

### Close criteria

- [ ] All child issues are closed and their release evidence is linked.
- [ ] SLIDEX-RAY, SHEET-X-RAY, DOC-X-RAY, and PIPE-X-RAY have documented read-only v0.1 or later availability.
- [ ] The Extension Pack contains only verified, published extension IDs and its full install graph passes.

### Purpose

Provide users with a sequence of independently published X-ray tools that use consistent scan, diff, patch, rollback, and human-review contracts.

### Scope

The milestones and gates in `docs/product-roadmap.md`.

### Exclusions

This parent issue does not authorize Marketplace publication. Each release issue requires separate approval and verification.

## Publish the product roadmap baseline

id: roadmap-baseline
parent: roadmap-parent
due_date: 2026-12-02
estimate_hours: 2.0
state: open

### Close criteria

- [ ] `docs/product-roadmap.md` defines all planned products, order, dependencies, exclusions, and release gates.
- [ ] `docs/product-roadmap-issues.md` contains the complete issue hierarchy and calculated dates.
- [ ] README links to the roadmap and CI passes.

### Purpose

Make the delivery sequence and acceptance boundaries reviewable before implementation begins.

### Scope

Documentation files for the roadmap and their navigation links only.

### Verification

Run Markdown/diff checks and the repository CI checks required for documentation changes.

## Define SLIDEX-RAY safe patch contracts

id: slide-contract
parent: roadmap-parent
due_date: 2026-12-03
estimate_hours: 6.0
state: open

### Close criteria

- [ ] `move_shape` and `resize_shape` contracts validate target ID, slide, target hash, bounds, and supported operation.
- [ ] Failing fixtures cover stale hash, unsupported operation, group target, malformed arguments, and out-of-bounds results.
- [ ] Invalid patches are proven not to change source bytes.

### Purpose

Give later implementation a deterministic safety boundary for PPTX geometry patches.

### Scope

`packages/xray-core` patch lifecycle types and `packages/slidex-ray` patch specifications/tests.

### Exclusions

No source PPTX write implementation, text/style edits, or public transport changes.

### References

- `docs/product-roadmap.md`
- `docs/ai-in-the-loop-design.md`
- `docs/slidex-ray-marketplace-plan.md`

## Apply reversible PPTX geometry patches

id: slide-patch
parent: roadmap-parent
due_date: 2026-12-04
estimate_hours: 8.0
state: open

### Close criteria

- [ ] A valid patch changes only the targeted shape offset or extent and writes through an atomic replacement.
- [ ] Snapshot, rescan, diff, and exact-byte rollback are exercised by tests.
- [ ] A forced regression restores the source file and returns a rollback result.

### Purpose

Let SLIDEX-RAY correct bounded geometry findings without risking unrelated PPTX content.

### Scope

The SLIDEX-RAY domain adapter and focused PPTX fixtures/tests.

### Exclusions

Groups, text, fonts, colors, rotation, z-order, slides, charts, media, masters, and animations remain unchanged.

## Expose SLIDEX-RAY patch tools through CLI and MCP

id: slide-transport
parent: roadmap-parent
due_date: 2026-12-07
estimate_hours: 6.0
state: open

### Close criteria

- [ ] CLI supports validated `apply-patch`, `rollback`, and bounded `heal` operations.
- [ ] MCP exposes equivalent patch, rollback, and heal tools with machine-readable errors.
- [ ] Transport fixtures prove source hash, result shape, and rollback behavior are identical to the domain adapter.

### Purpose

Give AI agents and scripts a controlled way to invoke the same verified repair lifecycle.

### Scope

SLIDEX-RAY CLI, stdio MCP, and transport tests.

### Exclusions

No VS Code Quick Fix UI and no automatic release.

## Add SLIDEX-RAY patch preview and Quick Fix

id: slide-vscode
parent: roadmap-parent
due_date: 2026-12-08
estimate_hours: 6.0
state: open

### Close criteria

- [ ] Supported diagnostics offer a deterministic patch preview and explicit apply action.
- [ ] Applying a Quick Fix rescans the file and updates Problems from the post-patch result.
- [ ] Extension tests cover confirmation, cancellation, failure, and rollback notification.

### Purpose

Allow VS Code users to review and invoke a safe patch without editing OpenXML manually.

### Scope

SLIDEX-RAY VS Code commands, diagnostics, Quick Fixes, and extension-host tests.

### Exclusions

No free-form patch editor and no unsupported anomaly auto-fix.

## Publish SLIDEX-RAY v0.2 safely

id: slide-release
parent: roadmap-parent
due_date: 2026-12-09
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Build, check, tests, package-content checks, Windows, and Ubuntu CI pass for the v0.2 candidate.
- [ ] A local VSIX install passes CLI, MCP, patch preview, Quick Fix, and rollback smoke tests.
- [ ] Approved `slidex-v0.2.0` publication creates matching GitHub Release and Marketplace versions.

### Purpose

Deliver the verified SLIDEX-RAY repair milestone to existing users.

### Scope

Version metadata, release notes, package verification, GitHub Release, and Marketplace smoke test.

### Exclusions

Publication requires a separate approval after all pre-release evidence is attached.

## Extract the shared patch lifecycle

id: core-lifecycle
parent: roadmap-parent
due_date: 2026-12-10
estimate_hours: 6.0
state: open

### Close criteria

- [ ] `xray-core` owns validated lifecycle states for snapshot, apply, rescan, diff, rollback, converge, and human review.
- [ ] Shared bounds cover retries, patch count, file size, timeout, and output expansion.
- [ ] SLIDEX-RAY uses the extracted lifecycle without moving PPTX mutation into `xray-core`.

### Purpose

Reuse proven safety behavior in later X-ray products without sharing format-specific mutation code.

### Scope

`packages/xray-core`, lifecycle tests, and the SLIDEX-RAY adapter integration.

### Exclusions

No new product or unrestricted generic file-editing API.

## Deliver SHEET-X-RAY read-only scanning

id: sheet-scan
parent: roadmap-parent
due_date: 2026-12-11
estimate_hours: 8.0
state: open

### Close criteria

- [ ] `.xlsx` and CSV scans return stable workbook, sheet, row, and cell identities.
- [ ] Formula errors, invalid references, detectable cycles, merged-cell collisions, and clipping estimates produce structured evidence.
- [ ] Fixtures prove scanning preserves input hashes and CLI/MCP output is equivalent.

### Purpose

Give users read-only spreadsheet diagnostics that later repair work can safely target.

### Scope

New `packages/sheet-xray` domain scanner, core fixtures, CLI, MCP, and tests.

### Exclusions

Formula recalculation, value changes, formula changes, style changes, macros, and external connections.

## Publish the SHEET-X-RAY standalone extension

id: sheet-publish
parent: roadmap-parent
due_date: 2026-12-14
estimate_hours: 6.0
state: open

### Close criteria

- [ ] The VS Code extension exposes scan commands, Problems, AI report export, and MCP discovery.
- [ ] VSIX content, icon, README, LICENSE, and package metadata checks pass.
- [ ] Approved v0.1.0 publication and Marketplace installation smoke tests succeed.

### Purpose

Make SHEET-X-RAY independently installable and verifiable before Pack integration.

### Scope

SHEET-X-RAY extension host, package metadata, release workflow, and smoke test.

### Exclusions

No automatic spreadsheet repair and no Extension Pack manifest change.

## Add SHEET-X-RAY to the Extension Pack

id: pack-sheet
parent: roadmap-parent
due_date: 2026-12-15
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Pack manifest includes the published `ShunsukeF.sheet-xray` ID and README coverage.
- [ ] Package-content tests verify both Pack members and reject nonexistent IDs.
- [ ] Approved Pack publication and full install graph smoke test succeed.

### Purpose

Let Marketplace users install the proven slide and sheet scanners through one Pack.

### Scope

Extension Pack manifest, README, package-content test, release, and post-install verification.

## Deliver Markdown diagnostics for DOC-X-RAY

id: doc-markdown
parent: roadmap-parent
due_date: 2026-12-16
estimate_hours: 6.0
state: open

### Close criteria

- [ ] Markdown heading hierarchy, duplicate IDs, internal links, and malformed tables produce structured evidence.
- [ ] Stable document and block identities are returned without modifying the source.
- [ ] Malformed and large-input boundary tests pass through the domain and transport layers.

### Purpose

Establish DOC-X-RAY with a deterministic text format before adding binary document parsing.

### Scope

New `packages/doc-xray` Markdown adapter, fixtures, CLI, MCP, and tests.

### Exclusions

DOCX, PDF, semantic rewriting, and automatic text repair.

## Deliver DOCX diagnostics for DOC-X-RAY

id: doc-docx
parent: roadmap-parent
due_date: 2026-12-17
estimate_hours: 8.0
state: open

### Close criteria

- [ ] DOCX scans expose stable section, paragraph, table, header, footer, image, and relationship identities.
- [ ] Broken relationships, invalid references, and inconsistent numbering are detectable where OpenXML evidence is sufficient.
- [ ] Fixtures prove source hashes remain unchanged and zip/entity limits are enforced.

### Purpose

Add Microsoft Word structure evidence without allowing binary-document mutation.

### Scope

DOC-X-RAY DOCX adapter and focused fixtures/tests.

### Exclusions

Tracked changes, fields, comments, styles, embedded content, and PDF remain read-only or unsupported.

## Publish the DOC-X-RAY standalone extension

id: doc-publish
parent: roadmap-parent
due_date: 2026-12-18
estimate_hours: 6.0
state: open

### Close criteria

- [ ] VS Code commands, Problems, AI report export, and MCP discovery cover Markdown and DOCX.
- [ ] VSIX and Extension Host checks pass on Windows and Ubuntu.
- [ ] Approved v0.1.0 publication and Marketplace installation smoke tests succeed.

### Purpose

Make the verified Markdown and DOCX scanner independently installable.

### Scope

DOC-X-RAY extension host, packaging, release workflow, and smoke test.

### Exclusions

PDF support and automatic document repair.

## Add DOC-X-RAY to the Extension Pack

id: pack-doc
parent: roadmap-parent
due_date: 2026-12-21
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Pack manifest includes the published `ShunsukeF.doc-xray` ID and README coverage.
- [ ] Package-content tests verify the complete member list.
- [ ] Approved Pack publication and full install graph smoke test succeed.

### Purpose

Let users install the proven document scanner with the existing X-ray products.

### Scope

Extension Pack manifest, README, package test, release, and post-install verification.

## Select a safe PDF parser for DOC-X-RAY

id: doc-pdf-research
parent: roadmap-parent
due_date: 2026-12-21
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Candidate parsers are compared for license, Node/VS Code compatibility, security limits, text fidelity, and packaging size.
- [ ] A recommended parser or an explicit no-go decision is recorded in `docs/`.
- [ ] The next PDF implementation issue is scoped only if the parser passes the release policy.

### Purpose

Resolve the PDF dependency decision without committing an unreviewed parser to the product.

### Timebox

Stop at 4.0 hours and record an adopt, defer, or reject decision with evidence.

### Exclusions

This issue does not implement PDF scanning.

## Deliver GitHub Actions diagnostics for PIPE-X-RAY

id: pipe-scan
parent: roadmap-parent
due_date: 2026-12-23
estimate_hours: 8.0
state: open

### Close criteria

- [ ] GitHub Actions definitions normalize to stable workflow, job, step, matrix, environment, output, and dependency identities.
- [ ] Invalid needs, DAG cycles, unpinned actions, permission risks, broken local paths, cache drift, and obvious timeout gaps are reported.
- [ ] Positive, malformed, boundary, and security fixtures pass through CLI and MCP without network access.

### Purpose

Give CI authors read-only structural and safety evidence from their GitHub Actions definitions.

### Scope

New `packages/pipe-xray` GitHub Actions adapter, normalized model, fixtures, CLI, MCP, and tests.

### Exclusions

No workflow mutation, provider migration, secret values, or execution of workflows.

## Publish the PIPE-X-RAY standalone extension

id: pipe-publish
parent: roadmap-parent
due_date: 2026-12-24
estimate_hours: 6.0
state: open

### Close criteria

- [ ] VS Code commands, Problems, AI report export, and MCP discovery cover GitHub Actions definitions.
- [ ] VSIX and Extension Host checks pass without executing CI or requiring network access.
- [ ] Approved v0.1.0 publication and Marketplace installation smoke tests succeed.

### Purpose

Make the verified GitHub Actions scanner independently installable.

### Scope

PIPE-X-RAY extension host, packaging, release workflow, and smoke test.

### Exclusions

GitLab CI, Azure Pipelines, CircleCI, automatic fixes, and provider conversion.

## Add PIPE-X-RAY to the Extension Pack

id: pack-pipe
parent: roadmap-parent
due_date: 2026-12-24
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Pack manifest includes the published `ShunsukeF.pipe-xray` ID and README coverage.
- [ ] Package-content tests verify the complete member list.
- [ ] Approved Pack publication and full install graph smoke test succeed.

### Purpose

Let users install the proven pipeline scanner with the slide, sheet, and document tools.

### Scope

Extension Pack manifest, README, package test, release, and post-install verification.

## Define SHEET-X-RAY repair eligibility

id: sheet-repair-research
parent: roadmap-parent
due_date: 2026-12-25
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Stable targets, anomaly precision, reversible fixtures, and allowlisted operations are evaluated for sheet repair.
- [ ] Recommended v0.2 scope or an explicit no-go decision is recorded.
- [ ] Value and formula changes remain human-confirmed even if other repairs are approved.

### Purpose

Decide whether SHEET-X-RAY has a safe, bounded v0.2 repair milestone.

### Timebox

Stop at 4.0 hours and record the evidence and next issue recommendation.

## Define DOC-X-RAY repair eligibility

id: doc-repair-research
parent: roadmap-parent
due_date: 2026-12-28
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Markdown and DOCX repair candidates are evaluated for stable identities and exact rollback.
- [ ] The PDF parser decision is incorporated without assuming a renderer-level guarantee.
- [ ] Recommended v0.2 scope or an explicit no-go decision is recorded.

### Purpose

Decide whether DOC-X-RAY can safely support a bounded repair milestone.

### Timebox

Stop at 4.0 hours and record the evidence and next issue recommendation.

## Define PIPE-X-RAY repair eligibility

id: pipe-repair-research
parent: roadmap-parent
due_date: 2026-12-28
estimate_hours: 4.0
state: open

### Close criteria

- [ ] Stable targets and rollback fixtures are evaluated for permission and timeout normalization.
- [ ] Deployment, secret, environment, and branch-policy changes remain human-confirmed.
- [ ] Recommended v0.2 scope or an explicit no-go decision is recorded.

### Purpose

Decide whether PIPE-X-RAY can safely offer bounded CI configuration repairs.

### Timebox

Stop at 4.0 hours and record the evidence and next issue recommendation.

## Establish the AI-IN-THE-LOOP v1.0 baseline

id: v1-hardening
parent: roadmap-parent
due_date: 2026-12-30
estimate_hours: 8.0
state: open

### Close criteria

- [ ] Every published product uses versioned CLI/MCP contracts and the common audit/lifecycle result.
- [ ] Cross-product supply-chain, package, archive/path, secret, network, and untrusted-workspace checks pass.
- [ ] Upgrade and rollback are verified for standalone extensions and the complete Extension Pack.

### Purpose

Turn the collection of individual X-ray releases into one supportable product baseline.

### Scope

Compatibility tests, security and supply-chain checks, documentation, and Pack-level integration.

### Exclusions

No v1.0 tag or Marketplace publication is authorized by this issue alone.
