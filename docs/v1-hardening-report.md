# AI-IN-THE-LOOP v1.0 Baseline Hardening Report

## 1. Decision

The repository is ready to use the v0.x products as a common v1.0 engineering baseline. This decision does not publish a v1.0 Marketplace version.

The baseline covers four independently published extensions and the Extension Pack:

| Product | Published version | Extension ID |
| --- | --- | --- |
| SLIDEX-RAY | 0.2.0 | `ShunsukeF.slidex-ray` |
| SHEET-X-RAY | 0.1.0 | `ShunsukeF.sheet-xray` |
| DOC-X-RAY | 0.1.0 | `ShunsukeF.doc-xray` |
| PIPE-X-RAY | 0.1.0 | `ShunsukeF.pipe-xray` |
| AI-IN-THE-LOOP PACK | 0.4.0 | `ShunsukeF.ai-in-the-loop-pack` |

## 2. Common Contract Evidence

All products use versioned local contracts:

- `ScanResult.schemaVersion` is `1.0.0`.
- MCP server definitions expose a version matching the extension manifest.
- CLI and MCP call the same domain scanner implementation.
- `DiffResult` is shared through `@ai-in-the-loop/xray-core`.
- SLIDEX-RAY repair uses the shared `runPatchLifecycle` contract for validate, snapshot, apply, rescan, diff, rollback, human-review, and converge states.

SHEET-X-RAY, DOC-X-RAY, and PIPE-X-RAY remain read-only. Their future repair eligibility decisions are recorded separately and do not claim a patch lifecycle implementation.

## 3. Automated Hardening Gates

`test/hardening.mjs` runs as part of `npm test` and checks the following facts:

- Every product has the expected publisher, version, repository, extension entry, and workspace extension kind.
- Every product rejects untrusted workspaces.
- Every product exposes build, check, test, and package scripts.
- Every product has commands, an MCP provider, a LICENSE file, a package-content test, and a Japanese README.
- Runtime source contains no `fetch`, network client, child-process, hard-coded URL, embedded credential, or secret-file path.
- Scanner output declares schema version `1.0.0` and MCP server version matches the manifest.
- SLIDEX-RAY uses the shared xray-core patch lifecycle.
- The Pack manifest contains the exact four unique published extension IDs.

Each standalone package-content test separately rejects source, test, generated TypeScript output, and dependencies in the VSIX. Icon dimensions are limited to 1024×1024 and required LICENSE, README, command, MCP, and bundle entries are asserted.

## 4. Security and Supply-Chain Evidence

- GitHub Actions publish workflows use repository-scoped `VSCE_PAT` and do not store PAT values in files.
- Runtime source does not call network APIs or execute child processes.
- PPTX, XLSX, DOCX, Markdown, CSV, and YAML inputs are processed locally.
- DOCX and PPTX ZIP paths are resolved inside package data, and malformed or out-of-bound input is rejected by fixtures.
- DOCX rejects DOCTYPE/entity declarations and enforces source, entry, expansion, and entity limits.
- PIPE-X-RAY statically parses YAML and never executes workflows or contacts GitHub Actions.
- SHEET-X-RAY does not recalculate formulas or change values and styles.
- DOC-X-RAY remains read-only for Markdown and DOCX.

## 5. Release and Install Evidence

The accepted release path is evidence-driven:

1. `npm run check` and `npm test` pass on Windows and Ubuntu CI.
2. Each product VSIX passes package-content checks.
3. Each standalone extension is installed locally and from the Marketplace by exact version.
4. The Extension Pack install graph is verified as Pack 0.4.0 plus SLIDEX-RAY 0.2.0, SHEET-X-RAY 0.1.0, DOC-X-RAY 0.1.0, and PIPE-X-RAY 0.1.0.
5. Marketplace publication logs and GitHub Release assets are version-matched.

## 6. Rollback and Upgrade Evidence

SLIDEX-RAY is the only published product with write support. Its patch path has exact-byte snapshot restoration, stale-hash rejection, rescan, diff, conservative regression rollback, and explicit rollback transport tests.

The other products are explicitly read-only, so their upgrade evidence is source-hash preservation rather than mutation rollback. Standalone and Pack installation have been verified at the exact versions listed above.

## 7. Residual Risks

- `npm install` currently reports three moderate dependency audit findings. A dependency-specific security issue must be used before changing unrelated package versions.
- PDF support remains deferred until the Node runtime, parser license, native packaging, worker path, and bounded-resource gates are met.
- SHEET-X-RAY, DOC-X-RAY, and PIPE-X-RAY v0.2 repairs remain deferred because reversible mutation adapters and exact-byte rollback fixtures are absent.
- Exact rendering parity with PowerPoint, Excel, Word, PDF viewers, and CI execution is not claimed.
- Marketplace metadata propagation can be briefly asynchronous after a publish step; release logs, exact-version installation, and asset hashes are the accepted evidence.

## 8. Exit Criteria Status

- Versioned CLI/MCP and scan contracts: complete.
- Shared patch lifecycle for the only writable domain: complete.
- Cross-product manifest, source-boundary, secret, network, process, archive, and untrusted-workspace checks: complete.
- Pack membership and exact install graph: complete.
- Product repair eligibility decisions: complete and deferred where evidence is insufficient.
- Standalone and Pack publication: complete for current versions.
- v1.0 tag or Marketplace publication: not approved by this baseline report.
