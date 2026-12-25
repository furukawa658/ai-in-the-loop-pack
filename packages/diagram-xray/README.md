[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![DIAGRAM-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/diagram-xray/media/readme/diagram-xray-demo.gif)

DIAGRAM-X-RAY gives AI agents a deterministic compose-scan-repair loop instead of asking them to guess diagram layout syntax and coordinates.

# DIAGRAM-X-RAY

**For AI agents that generate and verify diagrams in VS Code.**

An AI-agent MCP compiler, scanner, and bounded repair engine for readable Mermaid, draw.io, and SVG diagrams. The agent provides logical nodes, edges, and groups; DIAGRAM-X-RAY decides safe layout order, emits a diagram, self-scans it, and reports exactly which remaining decision requires AI or human review.

A human installs and approves the extension. VS Code hosts the local stdio MCP server; the active AI agent is the primary operator.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Agent Quick Start

1. Install `ShunsukeF.diagram-xray` and approve its MCP server.
2. Let the agent discover `diagram-xray.local` and the contributed `diagram-compose-loop` Agent Skill.
3. Ask the agent to extract only logical topology and use `diagramx_compose` before scan and repair.

Example:

> Extract this design as nodes, edges, semantic roles, and groups. Call `diagramx_compose` with `format: "drawio"`, write the artifact, then call `diagramx_scan`. Apply only automatic findings, rescan, compare the reports, and stop with evidence for every AI-review or human-review finding.

## Why AI Agents Need It

Before:

- The agent must invent Mermaid declaration order, layout direction, draw.io coordinates, label sizes, and XML shape syntax.
- A syntactically valid diagram can still have dense flow, crossing arrows, overflowing labels, overlaps, dangling edges, or containers that hide their children.

After:

- The agent sends a logical graph, not raw layout.
- DIAGRAM-X-RAY deterministically selects `TD` or `LR`, isolates back edges, applies three-pass crossing minimization, and guards cognitive load.
- Mermaid or uncompressed draw.io output is generated and scanned inside the same tool loop.
- The result converges through a bounded self-healing loop; only geometry and supported Mermaid normalization can be repaired automatically.

## Agent Capabilities

### Compose Before Generating

`diagramx_compose` accepts semantic `role`, `kind`, `emphasis`, `groupId`, and `tier` values, then returns:

- deterministic Mermaid or draw.io XML;
- selected direction, depth, estimated crossings, and back-edge count;
- applied optimization evidence;
- `split_required` plus suggested groups when the node limit is exceeded;
- a self-scan result containing any remaining finding.

### Verify Mermaid, SVG, and draw.io

- Mermaid: quoted labels, duplicate IDs, dense LR flow, invalid arrows, legacy declarations, missing declarations, duplicate edges, self-loops, empty decisions, and oversized labels.
- SVG: text outside the viewBox and overlapping estimated label bounds.
- draw.io: uncompressed `.drawio`, `.dio`, compressed `<diagram>` bodies, and `.drawio.svg` wrappers.
- DOC-X-RAY correlation: Mermaid findings retain the shared target ID, content hash, source range, and surrounding heading.

### Bound Repair To Defensible Changes

| Review policy | DIAGRAM-X-RAY behavior |
| --- | --- |
| `automatic` | Apply Mermaid normalization or geometric fixes that do not redefine node meaning, identity, or edge intent; then serialize and rescan. |
| `AI-review` | Return evidence for source regeneration because the agent must compare topology or visual intent. |
| `human-review` | Stop for explicit approval when identity or structure is ambiguous. |

Draw.io automatic repair covers label-box expansion, minor bounded overlap separation, safe container expansion, and explicit edge-label offsets. Dangling endpoints, duplicate IDs, orphan nodes, and ambiguous crossings are not invented or silently repaired.

## Agent Inputs and Outputs

- Compose input: logical JSON with `nodes`, `edges`, `groups`, `intent`, `format`, and optional `maxNodesPerDiagram`.
- File input: Mermaid, Markdown with Mermaid fences, `.svg`, `.drawio`, `.dio`, and `.drawio.svg`.
- MCP tools: `diagramx_compose`, `diagramx_scan`, `diagramx_repair`, `diagramx_scan_workspace`, and `diagramx_diff_scans`.
- Output: artifact plus metrics for compose, or stable findings with severity, source evidence, review disposition, and repair eligibility for scan.
- Verification loop: `compose -> scan -> bounded repair -> rescan -> diff -> stop or converge`.

## CLI Fallback

```powershell
node dist/cli.cjs compose .\graph.json --format mermaid --out .\architecture.mmd
node dist/cli.cjs compose .\graph.json --format drawio --out .\architecture.drawio
node dist/cli.cjs scan .\architecture.drawio --json .\diagram-report.json
node dist/cli.cjs repair .\architecture.drawio
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

The MCP tools are the authoritative agent interface. CLI commands provide the same machine-readable workflow for automation and CI.

## VS Code Commands

- **DIAGRAM-X-RAY: Scan Active Diagram**
- **DIAGRAM-X-RAY: Scan Workspace**
- **DIAGRAM-X-RAY: Apply Bounded Repairs**
- **DIAGRAM-X-RAY: Copy AI Report**
- **DIAGRAM-X-RAY: Save AI Report**

`diagramXray.autoScanOnSave` scans supported saved files. `diagramXray.maxBytes` defaults to 2 MiB.

## Safety Boundary

- Scanning, composition, and static analysis run on local files.
- Read-only scans do not mutate the source artifact.
- draw.io repair is serialized and re-parsed before success is returned; a non-converging automatic repair is not written.
- Unsupported, ambiguous, stale, out-of-range, or unverified changes stop the loop.
- Source regeneration remains necessary when structural intent cannot be inferred.

## Changelog and License

- [Changelog](CHANGELOG.md)
- Apache License 2.0

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
