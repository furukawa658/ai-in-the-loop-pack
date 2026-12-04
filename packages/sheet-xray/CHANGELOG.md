# Changelog

## Unreleased - Rust/WASM XLSX feasibility

- Measured the unintegrated Rust/WASM XLSX prototype against the current TypeScript scanner with 30 runs per fixture.
- Preserved normalized output for the existing fixture and generated 10, 1,000, and 10,000-row fixtures.
- Reduced 10,000-row median scan time from 467.241 ms to 169.093 ms, a 63.8% reduction and 2.76x speedup.
- Reduced 10,000-row p95 scan time from 591.814 ms to 195.535 ms, a 67.0% reduction.
- Reduced 10,000-row peak RSS from 342,448 KB to 256,180 KB, a 25.2% reduction.
- Produced a 147,156-byte optimized WASM artifact. This is an upper-bound package increment below the 500KB acceptance limit.
- Rejected Go/WASM for this path because an empty stripped probe is already 1,854,653 bytes.

These values are investigation evidence, not shipped product behavior. The implementation release must replace this note with measurements from the packaged SHEET-X-RAY VSIX and retain the reproduction command: `npm run benchmark:native --workspace sheet-xray`.
