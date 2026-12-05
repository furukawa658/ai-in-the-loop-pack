# SLIDEX-RAY PPTX Native Feasibility

Issue: #71

## Decision

Adopt Rust/WASM for the read-only PPTX scanner core. Keep patch application, rollback, lifecycle policy, CLI, MCP, VS Code, and report transport in TypeScript.

This decision is based on an isolated proof of concept. The current product scanner remains TypeScript until the implementation Issue is completed and its final packaged VSIX is verified.

## Acceptance Thresholds

| Criterion | Threshold | Measured | Result |
| :--- | ---: | ---: | :--- |
| Normalized output difference | 0 | 0 across 4 fixtures | Pass |
| Median scan-time reduction | At least 20% | 78.2% at 7,500 shapes | Pass |
| WASM package increment | At most 500KB | 189,451 bytes | Pass |
| Reproduction | One command | `npm run benchmark:native --workspace slidex-ray` | Pass |

## Measurement Environment

- OS: Windows 11 Pro 10.0.26200, 64-bit
- CPU: Intel Core Ultra 5 235U
- Node.js: 26.14.0
- Rust: 1.100.1
- Runs: 30 measured runs after 3 warmup runs in separate Node.js processes
- Timing: `performance.now()`
- Memory: Node.js `process.resourceUsage().maxRSS`
- Input generation: deterministic PPTX fixtures generated with `fflate`
- Result comparison: dynamic scan ID, timestamp, absolute target path, and hash excluded; canvas, units, shape metrics, anomaly codes, evidence, messages, and regions compared

## Results

| Fixture | Slides | Shapes | TypeScript median | Rust/WASM median | Median speedup | TypeScript p95 | Rust/WASM p95 | TypeScript max RSS | Rust/WASM max RSS |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Existing compatibility | 3 | 5 | 1.848 ms | 0.585 ms | 3.16x | 2.965 ms | 0.677 ms | 70,504 KB | 66,932 KB |
| Small generated | 1 | 20 | 3.512 ms | 0.628 ms | 5.59x | 5.093 ms | 1.431 ms | 72,272 KB | 67,564 KB |
| Medium generated | 10 | 1,000 | 70.120 ms | 18.481 ms | 3.79x | 91.864 ms | 21.154 ms | 216,648 KB | 92,248 KB |
| Large generated | 25 | 7,500 | 595.993 ms | 129.962 ms | 4.59x | 880.700 ms | 139.921 ms | 372,532 KB | 238,920 KB |

For the 7,500-shape fixture:

- Median scan time decreased from 595.993 ms to 129.962 ms: 78.2% shorter.
- p95 scan time decreased from 880.700 ms to 139.921 ms: 84.1% shorter.
- Peak RSS decreased from 372,532 KB to 238,920 KB: 35.9% lower.

For the 1,000-shape fixture:

- Median scan time decreased from 70.120 ms to 18.481 ms: 73.6% shorter.
- Peak RSS decreased from 216,648 KB to 92,248 KB: 57.4% lower.

## Equivalence Scope

The existing fixture matches the current scanner for:

- presentation slide display order and hidden slides
- slide size and aspect ratio
- shape and group identity
- normalized geometry, local/group EMU metrics, text, paragraph, font, capacity, and estimated-line metrics
- `TEXT_BOX_OVERFLOW_ESTIMATED`
- `TEXT_BOX_TIGHT`
- `SAFE_MARGIN_VIOLATION`
- `GROUP_CHILD_OVERFLOW`
- `SHAPE_OVERLAP`

## Architecture Boundary

Move only the read-only PPTX package and OpenXML traversal into Rust/WASM. Keep these TypeScript components unchanged:

- bounded repair operations in `patch.ts`
- snapshot, rollback, lifecycle, and rescan orchestration
- CLI and MCP transports
- VS Code diagnostics and confirmation flows
- shared `@ai-in-the-loop/xray-core` report types

This avoids moving mutation and rollback policy into WASM while removing the ZIP/XML object graph that dominates scanner time and memory.

## Packaging Impact

The optimized prototype WASM is 189,451 bytes. It is 37.9% of the 500KB acceptance limit. The implementation Issue must measure the final compressed SLIDEX-RAY VSIX delta after the scanner dependency set is changed and must verify that Rust source and `target/` content are excluded.

## Reproduction

From the repository root:

```powershell
npm run build --workspace @ai-in-the-loop/xray-core
npm run benchmark:native --workspace slidex-ray
```

## Implementation Gate

Create the next Issue only for the production scanner adapter. That Issue must:

1. replace read-only PPTX ZIP/XML scanning with the validated Rust/WASM adapter while preserving repair, CLI, MCP, VS Code, and report contracts;
2. retain output equivalence and benchmark tests in CI;
3. update README, `packages/slidex-ray/CHANGELOG.md`, manifest version, MCP-advertised version, and Marketplace release notes with final packaged measurements;
4. package, install, and smoke test the final VSIX on Windows, macOS, and Linux before Marketplace publication.
