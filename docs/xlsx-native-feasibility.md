# SHEET-X-RAY XLSX Native Feasibility

Issue: #66

## Decision

Adopt Rust/WASM as the implementation direction for the SHEET-X-RAY XLSX scanner core. Keep the VS Code API, CLI, MCP transport, diagnostics, CSV scanner, and report model in TypeScript.

Do not adopt Go/WASM for this extension. The smallest stripped Go/WASM probe is 1,854,653 bytes before any scanner code, while the measured Rust/WASM scanner is 147,156 bytes. The Go runtime floor alone exceeds the 500KB packaging threshold by 1,354,653 bytes.

This decision is based on an isolated proof of concept. The TypeScript product scanner has not yet been replaced, so these results are not a shipped performance claim.

## Acceptance Thresholds

| Criterion | Threshold | Measured | Result |
| :--- | ---: | ---: | :--- |
| Normalized output difference | 0 | 0 across 4 fixtures | Pass |
| Median XLSX scan-time reduction | At least 20% | 58.5% at 1,000 rows; 63.8% at 10,000 rows | Pass |
| WASM package increment | At most 500KB | 147,156 bytes raw upper bound | Pass |
| Reproduction | One command | `npm run benchmark:native --workspace sheet-xray` | Pass |

## Measurement Environment

- OS: Windows 11 Pro 10.0.26200, 64-bit
- CPU: Intel Core Ultra 5 235U
- Node.js: 26.14.0
- Rust: 1.100.1
- Go: 1.27.3
- Runs: 30 measured runs after 3 warmup runs in separate Node.js processes
- Input generation: deterministic XLSX fixtures generated with `fflate`
- Timing: `performance.now()`
- Memory: Node.js `process.resourceUsage().maxRSS`
- Result comparison: dynamic scan ID, timestamp, and absolute path excluded; unit identities, shape evidence, anomaly codes, severity, unit index, and target IDs compared

## Results

| Fixture | Rows | TypeScript median | Rust/WASM median | Median speedup | TypeScript p95 | Rust/WASM p95 | TypeScript max RSS | Rust/WASM max RSS |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Existing compatibility fixture | 3 | 3.194 ms | 0.308 ms | 10.37x | 22.034 ms | 1.451 ms | 59,080 KB | 62,560 KB |
| Small generated | 10 | 2.732 ms | 0.503 ms | 5.43x | 4.380 ms | 0.730 ms | 59,652 KB | 62,564 KB |
| Medium generated | 1,000 | 42.789 ms | 17.759 ms | 2.41x | 71.432 ms | 50.468 ms | 154,664 KB | 77,664 KB |
| Large generated | 10,000 | 467.241 ms | 169.093 ms | 2.76x | 591.814 ms | 195.535 ms | 342,448 KB | 256,180 KB |

For the 10,000-row fixture:

- Median scan time decreased from 467.241 ms to 169.093 ms: 63.8% shorter.
- p95 scan time decreased from 591.814 ms to 195.535 ms: 67.0% shorter.
- Peak RSS decreased from 342,448 KB to 256,180 KB: 25.2% lower.

For the 1,000-row fixture:

- Median scan time decreased from 42.789 ms to 17.759 ms: 58.5% shorter.
- p95 scan time decreased from 71.432 ms to 50.468 ms: 29.4% shorter.
- Peak RSS decreased from 154,664 KB to 77,664 KB: 49.8% lower.

Very small files do not reduce peak RSS because WebAssembly instantiation adds fixed memory. The adoption decision is driven by normal and large workbooks, not the 10-row case.

## Equivalence Scope

The proof of concept matches the current scanner for:

- workbook and worksheet identity
- hidden-sheet metadata and source paths
- cell identity, values, formulas, row, column, value type, and formula presence
- `FORMULA_ERROR`
- `INVALID_REFERENCE`
- `CIRCULAR_REFERENCE`
- `MERGED_CELL_COLLISION`
- `CELL_TEXT_CLIPPING_ESTIMATED`

The existing compatibility fixture covers all five anomaly categories. CSV scanning is outside the prototype because it is not a ZIP/XML hot path.

## Packaging Impact

The optimized Rust/WASM artifact is 154,488 bytes before VSIX compression. The final 0.2.0 VSIX is 438,595 bytes, compared with 490,121 bytes for 0.1.3: 51,526 bytes and 10.5% smaller even with the WASM core included. The package-content test verifies the WASM module, its 500KB limit, and the absence of Rust source and `target/` content.

The 0.2.0 build retains `fflate` for TypeScript CSV decoding and removes `fast-xml-parser` because XLSX parsing now runs in WASM.

## Reproduction

From the repository root:

```powershell
npm run build --workspace @ai-in-the-loop/xray-core
npm run benchmark:native --workspace sheet-xray
```

To reproduce the Go size floor:

```powershell
$env:GOOS = "js"
$env:GOARCH = "wasm"
go build -trimpath -ldflags="-s -w" -o go-wasm-size-probe.wasm packages/sheet-xray/test/go-wasm-size-probe.go
Get-Item go-wasm-size-probe.wasm | Select-Object -ExpandProperty Length
```

## Implementation Gate

Create the next Issue only when its scope is limited to the XLSX production adapter. That Issue must:

1. replace XLSX ZIP/XML scanning with the validated Rust/WASM adapter while preserving CLI, MCP, VS Code, CSV, and report contracts;
2. keep normalized output equivalence tests and the benchmark in CI;
3. update README, `packages/sheet-xray/CHANGELOG.md`, manifest version, MCP-advertised version, and Marketplace release notes with the released build's measured values;
4. package, install, and run smoke tests for the final VSIX on Windows, macOS, and Linux before Marketplace publication.
