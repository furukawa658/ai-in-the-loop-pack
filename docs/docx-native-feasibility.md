# DOC-X-RAY DOCX Native Feasibility

Issue: #75

## Decision

Adopt Rust/WASM for the read-only DOCX scanner core. Keep Markdown scanning, CLI, MCP, VS Code, and report transport in TypeScript.

This decision is based on an isolated proof of concept. The current DOC-X-RAY product scanner remains TypeScript until the implementation Issue is completed and its packaged VSIX is verified.

## Acceptance Thresholds

| Criterion | Threshold | Measured | Result |
| :--- | ---: | ---: | :--- |
| Normalized output difference | 0 | 0 across 4 fixtures | Pass |
| Median scan-time reduction | At least 20% | 42.9% at 10,000 paragraphs | Pass |
| WASM package increment | At most 500KB | 145,151 bytes | Pass |
| Reproduction | One command | `npm run benchmark:native --workspace doc-xray` | Pass |

## Measurement Environment

- OS: Windows 11 Pro 10.0.26200, 64-bit
- CPU: Intel Core Ultra 5 235U
- Node.js: 26.14.0
- Rust: 1.100.1
- Runs: 30 measured runs after 3 warmup runs in separate Node.js processes
- Timing: `performance.now()`
- Memory: Node.js `process.resourceUsage().maxRSS`
- Input generation: deterministic DOCX fixtures generated with `fflate`
- Result comparison: dynamic scan ID, timestamp, absolute path, and hash excluded; document unit, shapes, metrics, anomaly evidence, and messages compared

## Results

| Fixture | Paragraphs | TypeScript median | Rust/WASM median | Median speedup | TypeScript p95 | Rust/WASM p95 | TypeScript max RSS | Rust/WASM max RSS |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Existing compatibility | 3 | 1.493 ms | 0.239 ms | 6.24x | 1.986 ms | 0.374 ms | 61,332 KB | 64,524 KB |
| Small generated | 20 | 1.520 ms | 0.228 ms | 6.67x | 2.153 ms | 0.309 ms | 65,416 KB | 64,492 KB |
| Medium generated | 1,000 | 10.529 ms | 4.434 ms | 2.37x | 11.438 ms | 5.201 ms | 103,164 KB | 69,952 KB |
| Large generated | 10,000 | 58.537 ms | 33.446 ms | 1.75x | 91.217 ms | 42.562 ms | 322,972 KB | 170,324 KB |

For the 10,000-paragraph fixture:

- Median scan time decreased from 58.537 ms to 33.446 ms: 42.9% shorter.
- p95 scan time decreased from 91.217 ms to 42.562 ms: 53.3% shorter.
- Peak RSS decreased from 322,972 KB to 170,324 KB: 47.3% lower.

For the 1,000-paragraph fixture, median scan time decreased 57.9% and peak RSS decreased 32.2%. Very small files do not reduce peak RSS because WebAssembly adds fixed memory. The adoption decision is driven by normal and large documents.

## Equivalence Scope

The existing fixture matches the current scanner for:

- document unit and source path
- paragraph, table, section, header, footer, and image identities
- paragraph/table/header text behavior
- numbering, relationship, header/footer, and image evidence
- `BROKEN_RELATIONSHIP`
- `INVALID_NUMBERING_REFERENCE`
- archive entry, expanded-byte, entity, and file-size error boundaries

Markdown scanning is outside the prototype and remains TypeScript.

## Architecture Boundary

Move only DOCX ZIP/XML traversal and block/relationship extraction into Rust/WASM. Keep Markdown scanning, CLI, MCP, VS Code, report transport, and option validation in TypeScript. The Rust core must preserve the existing `maxArchiveEntries`, `maxExpandedBytes`, and `maxXmlEntities` limits.

## Packaging Impact

The optimized prototype WASM is 145,151 bytes, 29.0% of the 500KB acceptance limit. The implementation Issue must measure final compressed VSIX size and verify that Rust source and `target/` content are excluded.

## Reproduction

From the repository root:

```powershell
npm run build --workspace @ai-in-the-loop/xray-core
npm run benchmark:native --workspace doc-xray
```

## Implementation Gate

Create the next Issue only for the production DOCX adapter. That Issue must:

1. replace DOCX ZIP/XML scanning with the validated Rust/WASM adapter while preserving Markdown, CLI, MCP, VS Code, and report contracts;
2. retain output equivalence and benchmark tests in CI;
3. update README, `packages/doc-xray/CHANGELOG.md`, manifest version, MCP-advertised version, and Marketplace release notes with final packaged measurements;
4. package, install, and smoke test the final VSIX on Windows, macOS, and Linux before Marketplace publication.
