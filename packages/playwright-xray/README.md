[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

![PLAYWRIGHT-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/playwright-xray/media/readme/playwright-xray-demo.gif)

PLAYWRIGHT-X-RAY finds flaky test patterns and preserves assertions during bounded repair.

# PLAYWRIGHT-X-RAY

**For AI agents.**

PLAYWRIGHT-X-RAY is an MCP scanner and bounded repair engine for AI agents that generate or edit JavaScript and TypeScript Playwright tests. It detects flaky waits, brittle locators, missing awaits, weak assertions, and self-repair regressions without launching a browser.

A human installs and approves the extension in VS Code. VS Code hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Agent Quick Start

1. Install `ShunsukeF.playwright-xray` and approve its MCP server.
2. Let the agent discover `playwright-xray.local` and invoke `pwx_scan` on the target test.
3. Apply only a report-approved `pwx_repair`, rescan, and diff the reports. Stop with evidence when a change is not assertion-preserving or requires runtime knowledge.

## Rules

| Rule | Severity | Detects | Bounded repair |
| --- | --- | --- | --- |
| `PW-001` | Error | `waitForTimeout(...)` | Guidance only |
| `PW-002` | Warning | Brittle CSS, XPath, generated class selectors, or raw semantic selectors | Converts recognized `data-testid`, placeholder, alt, title, role/text, and text-engine selectors |
| `PW-003` | Error | Missing `await` on common Playwright actions and web-first assertions | Inserts `await` |
| `PW-004` | Error | Non-retrying checks such as `expect(await locator.isVisible()).toBe(true)` | Converts to supported web-first assertions |
| `PW-005` | Warning | Legacy `$`, `$$`, `$eval`, or `$$eval` APIs | Converts simple `$()` calls to `locator()` |
| `PW-006` | Error | `test.skip`, `test.only`, or `test.fixme` | Removes the modifier |
| `PW-007` | Error | Tautological assertions or a test block with no assertion | Human or agent edit |
| `PW-008` | Warning | `waitForLoadState('networkidle')` | Human or agent edit |
| `PW-009` | Warning | Excess direct locator and DOM actions inside a spec file | Human or agent extraction to a Page Object |
| `PW-010` | Error / Warning | Unawaited soft assertions or action-before-`waitForResponse` races | Inserts `await` where safe |
| `PW-011` | Warning | Explicit timeouts above the configured threshold | Human or agent edit |

## Mutation Guard

Repair compares the original and candidate source before writing. It rejects a candidate when it detects:

- fewer `test` calls,
- fewer `expect` or `expect.soft` assertions,
- more `skip`, `only`, or `fixme` calls,
- more `waitForTimeout` calls,
- timeout inflation above the configured limit.

Rejected repairs leave the source unchanged. The resulting JSON reports the before/after metrics and violation messages.

## VS Code

The extension contributes these commands:

- `PLAYWRIGHT-X-RAY: Scan Active Test File`
- `PLAYWRIGHT-X-RAY: Scan Workspace`
- `PLAYWRIGHT-X-RAY: Apply Safe Repairs`
- `PLAYWRIGHT-X-RAY: Copy AI Report`
- `PLAYWRIGHT-X-RAY: Save AI Report`
- `PLAYWRIGHT-X-RAY: Copy MCP Configuration`

Save-time scanning is enabled by default for Playwright spec and test files. Quick Fixes are offered only for findings with a deterministic source patch.

## MCP integration

The extension registers a local stdio MCP server with compatible VS Code clients. It exposes:

- `pwx_scan`
- `pwx_repair`
- `pwx_scan_workspace`
- `pwx_diff_scans`

Standalone MCP clients can use **Copy MCP Configuration** to obtain the server command. MCP stdout contains JSON-RPC responses only.

## CLI

From a built repository checkout:

```powershell
node dist/cli.cjs scan .\tests
node dist/cli.cjs scan .\tests\login.spec.ts --json .\report.json --fail-on-error
node dist/cli.cjs repair .\tests\login.spec.ts
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `playwrightXray.autoScanOnSave` | `true` | Scan changed Playwright spec and test files |
| `playwrightXray.maxBytes` | `2097152` | Reject source files larger than this byte limit |
| `playwrightXray.maxDirectLocatorsInSpec` | `3` | PW-009 direct locator/action threshold |
| `playwrightXray.maxAllowedTimeoutMs` | `10000` | PW-011 explicit timeout threshold |

## Verify Visible Text in Captures

PLAYWRIGHT-X-RAY validates test source. To verify expected text in a Playwright screenshot or failure capture, run [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) with `ocrx_scan` and `expectTexts`.

## Safety and limitations

- Scanning is local and does not launch Playwright, a browser, a test runner, or an external service.
- The scanner does not resolve application state, runtime selectors, accessibility roles, or Playwright configuration semantics.
- Automatic repair does not rewrite arbitrary CSS selectors into semantic locators because the intended accessible name cannot be inferred safely.
- The extension requires VS Code `^1.102.0` and is not enabled in untrusted workspaces.
- Static checks complement, but do not replace, Playwright test execution, trace review, or accessibility review.

## Part of AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) installs the X-ray extensions together. Report bugs and request features in [GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues).

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
