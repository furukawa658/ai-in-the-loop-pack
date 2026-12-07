[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

# MDX-X-RAY

For VS Code users and AI agents that edit `.mdx` documentation, MDX-X-RAY detects compile failures, JSX boundary mistakes, frontmatter drift, broken imports, invalid document links, and unclosed code fences before a documentation build fails.

It returns deterministic findings through VS Code Problems, CLI, and MCP. The only automatic source repair in this release is the unambiguous insertion of a blank line after an opening JSX tag.

## Quick Start

1. Install it: `ext install ShunsukeF.mdx-xray`.
2. Open an `.mdx` file in VS Code.
3. Run **MDX-X-RAY: Scan Active MDX File**, review **Problems**, and apply an available MDX-002 Quick Fix or bounded repair.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why use MDX-X-RAY?

An MDX file combines Markdown and JSX. A missing closing tag, malformed expression, misplaced frontmatter block, unresolved component import, or unescaped comparison can stop the entire documentation build. A missing blank line after a JSX wrapper can compile successfully while displaying Markdown as literal text.

MDX-X-RAY closes the edit-and-verification loop:

```text
AI agent edits MDX
       |
       v
MDX-X-RAY scan -> Problems and structured findings
       |
       v
agent applies a bounded repair or edits the source
       |
       v
MDX-X-RAY rescan -> resolved, persisted, or regressed findings
```

## Rules

| Rule | Severity | Detects | Bounded repair |
| --- | --- | --- | --- |
| `MDX-001` | Error | `@mdx-js/mdx` compile failures with source line and column | Human or agent edit |
| `MDX-002` | Warning | Missing blank line after a JSX opening tag when the next line is Markdown | Insert one blank line |
| `MDX-003` | Error | Unescaped `<` or unmatched `{` / `}` in prose outside code | Human or agent edit |
| `MDX-004` | Error | Misplaced, invalid, or incomplete YAML frontmatter | Human or agent edit |
| `MDX-005` | Error / Warning | Broken relative imports, undeclared components, and unused component imports | Human or agent edit |
| `MDX-006` | Warning | Skipped heading levels, broken anchors, and missing relative links | Human or agent edit |
| `MDX-007` | Error | Unclosed fenced code blocks | Human or agent edit |

Suppress one rule for the following line with an MDX comment:

```mdx
{/* mdx-ray-ignore MDX-002 */}
<Callout>
**Intentionally compact**
</Callout>
```

A suppression comment on line 1 suppresses that rule for the whole file.

## VS Code

The extension contributes these commands:

- `MDX-X-RAY: Scan Active MDX File`
- `MDX-X-RAY: Scan Workspace`
- `MDX-X-RAY: Apply Bounded Repairs`
- `MDX-X-RAY: Copy AI Report`
- `MDX-X-RAY: Save AI Report`
- `MDX-X-RAY: Copy MCP Configuration`

Findings include the rule ID, line, column, evidence, remediation strategy, and suggested patch when the change is mechanically safe. `mdxXray.autoScanOnSave` is enabled by default.

## MCP integration

The extension registers a local stdio MCP server with compatible VS Code clients. It exposes:

- `mdxx_scan`
- `mdxx_repair`
- `mdxx_scan_workspace`
- `mdxx_diff_scans`

For an agent workflow, run `mdxx_scan`, apply only the requested source correction or MDX-002 bounded patch, run `mdxx_scan` again, and use `mdxx_diff_scans` when before-and-after reports are available.

Use **MDX-X-RAY: Copy MCP Configuration** to copy a standalone client configuration.

## CLI

From a built repository checkout:

```powershell
node dist/cli.cjs scan .\docs
node dist/cli.cjs scan .\docs\guide.mdx --json .\report.json --fail-on-error
node dist/cli.cjs repair .\docs\guide.mdx
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

Use `--required-frontmatter title,description` when those keys are mandatory and `--global-components Callout,Tabs` for components supplied by a framework provider.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `mdxXray.autoScanOnSave` | `true` | Scan changed MDX files after save |
| `mdxXray.maxBytes` | `2097152` | Reject files larger than this byte limit |
| `mdxXray.requiredFrontmatterKeys` | `["title"]` | Require these frontmatter keys for MDX-004 |
| `mdxXray.globalComponents` | `[]` | Exempt framework-provided component names from missing-import checks |

## Safety and limitations

- Scanning does not upload MDX source or execute imported components.
- Automatic repair is limited to MDX-002 blank-line insertion.
- Frontmatter, JSX syntax, imports, components, heading depth, anchors, and links require source review for other rule findings.
- Component registration that is injected dynamically by a framework must be listed in `mdxXray.globalComponents` to avoid a missing-import diagnostic.
- The scanner checks source structure. It does not replace a framework build or pixel-level page review.

## Part of AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) provides deterministic checks for generated presentations, spreadsheets, documents, PDFs, diagrams, MDX, and GitHub Actions workflows.

Report bugs and request features in [GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues).
