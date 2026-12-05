# SLIDEX-RAY PPTX Native Feasibility

Issue: #71

## Decision

Adopt Rust/WASM for the read-only PPTX scanner core. Keep patch application, rollback, lifecycle policy, CLI, MCP, VS Code, and report transport in TypeScript.

SLIDEX-RAY 0.4.0 implements this decision. The final packaged VSIX, VS Code/CLI/MCP transport, patch/rescan path, and Marketplace metadata are verified by the implementation Issue.

## Acceptance Thresholds

| Criterion | Threshold | Measured | Result |
| :--- | ---: | ---: | :--- |
| Normalized output difference | 0 | 0 across 4 fixtures | Pass |
| Median scan-time reduction | At least 20% | 77.3% at 7,500 shapes | Pass |
| WASM package increment | At most 500KB | 189,413 bytes | Pass |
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
| Existing compatibility | 3 | 5 | 1.880 ms | 0.470 ms | 4.00x | 2.626 ms | 0.775 ms | 70,412 KB | 64,308 KB |
| Small generated | 1 | 20 | 4.060 ms | 0.641 ms | 6.33x | 5.896 ms | 1.158 ms | 70,672 KB | 67,056 KB |
| Medium generated | 10 | 1,000 | 78.203 ms | 18.142 ms | 4.31x | 107.963 ms | 22.849 ms | 185,628 KB | 90,688 KB |
| Large generated | 25 | 7,500 | 609.607 ms | 138.565 ms | 4.40x | 834.725 ms | 179.156 ms | 275,512 KB | 219,392 KB |

For the 7,500-shape fixture:

- Median scan time decreased from 609.607 ms to 138.565 ms: 77.3% shorter.
- p95 scan time decreased from 834.725 ms to 179.156 ms: 78.5% shorter.
- Peak RSS decreased from 275,512 KB to 219,392 KB: 20.4% lower.

For the 1,000-shape fixture:

- Median scan time decreased from 78.203 ms to 18.142 ms: 76.8% shorter.
- Peak RSS decreased from 185,628 KB to 90,688 KB: 51.1% lower.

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

The optimized prototype WASM is 189,413 bytes. It is 37.9% of the 500KB acceptance limit. The final 0.4.0 VSIX is 404,897 bytes, compared with 448,237 bytes for 0.3.2: 43,340 bytes and 9.7% smaller even with WASM included. Rust source and `target/` content are excluded by the package-content test.

## Reproduction

From the repository root:

```powershell
npm run build --workspace @ai-in-the-loop/xray-core
npm run benchmark:native --workspace slidex-ray
```

## Implementation Result

Issue #73 completed the production adapter with these gates:

1. read-only PPTX ZIP/XML scanning uses the validated Rust/WASM adapter while repair, CLI, MCP, VS Code, and report contracts stay TypeScript;
2. output equivalence and benchmark tests remain reproducible in CI;
3. README, `packages/slidex-ray/CHANGELOG.md`, manifest 0.4.0, and MCP-advertised version contain the final measurements;
4. the final VSIX is package-checked and smoke-tested through CLI, MCP, and one bounded repair before Marketplace publication.
