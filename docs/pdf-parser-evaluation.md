# PDF Parser Evaluation for DOC-X-RAY

## 1. Decision

Decision: defer PDF extraction implementation and do not add a PDF parser dependency yet.

`pdfjs-dist` is the preferred future parser candidate because it is Apache-2.0 licensed and directly supports PDF document, page, text-content, and operator-list extraction. It does not pass the current runtime gate: the latest evaluated version requires Node.js `>=22.13.0 || >=24`, while this repository currently declares Node.js `>=22.5.0`.

The next PDF implementation issue is not created now. Reconsider PDF extraction only after the repository runtime floor, VS Code Extension Host runtime, package-size budget, and sandbox limits are verified together.

## 2. Evaluation Date and Scope

The npm registry metadata below was queried on 2026-12-02.

This evaluation covers a read-only DOC-X-RAY parser for page, text, image, and boundary evidence. It excludes PDF editing, PDF generation, browser rendering parity, OCR, annotations, digital signatures, form filling, and document repair.

## 3. Candidate Comparison

| Candidate | Version | License | Node requirement | Unpacked size | Dependency signal | Assessment |
| --- | ---: | --- | --- | ---: | --- | --- |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | Node 22.13+ or Node 24+ | 37,616,588 bytes | Optional `@napi-rs/canvas` | Preferred extraction candidate, blocked by the current Node floor |
| `pdf-parse` | 2.4.5 | Apache-2.0 | Node 20.16-20.x or Node 22.3+ | 21,255,998 bytes | Pins `pdfjs-dist` 5.4.296 and `@napi-rs/canvas` 0.1.80 | Smaller convenience layer, but adds native canvas and an older pinned parser |
| `pdf-lib` | 1.17.1 | MIT | No declared engine | 19,461,112 bytes | Four JavaScript dependencies | Better suited to creation and editing than text-content extraction; not recommended as the extraction engine |
| `mupdf` | 1.28.6 | AGPL-3.0-or-later | No declared engine | 14,311,021 bytes | No declared package dependencies | Small parser package, rejected because AGPL is incompatible with the repository's Apache-2.0 release policy without an approved licensing exception |

Package size is npm `dist.unpackedSize`, not the final VSIX size. The final size must be measured with the extension bundler and on Windows and Ubuntu.

## 4. Security Requirements

A PDF implementation must enforce all of the following before adding the parser to a release:

- Reject source files above a configurable byte limit before parsing.
- Bound page count, page text-item count, image count, operator count, and total extracted bytes.
- Disable JavaScript execution, network-backed resources, remote CMaps, and remote standard fonts.
- Disable evaluation-oriented or dynamic execution paths exposed by the parser.
- Use local packaged CMaps and fonts only when a fixture proves they are required.
- Run parsing with the Node/Electron compatibility path used by the VS Code Extension Host, not only in a standalone Node process.
- Fail closed on encrypted, malformed, password-protected, or resource-exhausting input unless a later issue explicitly supports it.
- Keep PDF contents local and emit structured evidence only.
- Prevent child processes and native worker escape outside the extension-owned runtime path.

The selected adapter must expose time and memory evidence in tests. A single large PDF must not exhaust the Extension Host process.

## 5. Fidelity Requirements

The PDF adapter must separate deterministic structure evidence from estimates:

- Page count, MediaBox/CropBox, rotation, and text item coordinates come from parser data.
- Extracted text quality is classified as structured text, image-only, mixed, or indeterminate.
- Text order and word grouping are reported as extraction output, not as rendering-equivalent reading order.
- Font metrics, clipping, and overlap findings are not labeled deterministic unless the parser supplies stable measurements.
- OCR is a separate capability and is not silently enabled.

A test fixture must compare the parser with expected page/text/coordinate evidence. It must not claim pixel equivalence with Adobe Acrobat or browser PDF viewers.

## 6. Candidate-Specific Findings

### pdfjs-dist

Adopt condition: raise and verify the supported Node.js runtime floor, then prove a worker-free or explicitly configured worker path in the VS Code Extension Host. Disable JavaScript and network resource paths in adapter construction.

Strengths:

- Apache-2.0 license matches the repository policy.
- Direct access to document, page, text-content, image, and operator-level evidence.
- Broad PDF ecosystem adoption and active Mozilla maintenance.

Risks:

- Largest evaluated unpacked package at 37,616,588 bytes.
- Optional native canvas dependency may affect extension packaging unless explicitly excluded.
- Current Node requirement is above the repository's declared minimum.

### pdf-parse

Adopt condition: do not select until the pinned `pdfjs-dist` and native `@napi-rs/canvas` versions are independently reviewed for the Extension Host and Marketplace packaging path.

Strengths:

- Smaller package surface and a text-extraction-oriented API.
- Apache-2.0 license.

Risks:

- The dependency graph pins an older `pdfjs-dist` and a native canvas build.
- Convenience behavior can hide worker, resource, and rendering paths that DOC-X-RAY must control explicitly.

### pdf-lib

Do not adopt as the primary extraction engine. Its strengths are PDF creation and manipulation. The evaluated package metadata does not provide a direct equivalent to the page text-content model required by DOC-X-RAY.

It may be considered later for a separate write or structure task after a new licensing and scope review, but it does not remove the need for an extraction parser.

### mupdf

Reject for the current Apache-2.0 repository. The package declares AGPL-3.0-or-later, and no approved licensing exception is recorded.

## 7. Recommendation and Next Gate

Keep PDF unsupported in DOC-X-RAY for now. The most plausible future path is direct `pdfjs-dist` integration after these gates pass:

1. Raise the repository and documented Extension Host minimum to a `pdfjs-dist`-supported Node version.
2. Confirm the VS Code Electron runtime can load the exact bundled parser and any worker path without a network fallback.
3. Add a package-content test proving unwanted native canvas and worker artifacts are absent.
4. Add bounded fixtures for ordinary text, image-only pages, encrypted files, malformed files, large page counts, and ZIP-like resource expansion.
5. Measure the Windows and Ubuntu VSIX size and set a release size ceiling.
6. Create a separate PDF implementation issue only after all preceding evidence exists.

Until those gates pass, PDF support remains `out of scope`, not partially implemented.

## 8. Registry Evidence

- [`pdfjs-dist` registry metadata](https://www.npmjs.com/package/pdfjs-dist)
- [`pdf-parse` registry metadata](https://www.npmjs.com/package/pdf-parse)
- [`pdf-lib` registry metadata](https://www.npmjs.com/package/pdf-lib)
- [`mupdf` registry metadata](https://www.npmjs.com/package/mupdf)
