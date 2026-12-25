[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.txt)

![UI-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/ui-xray/media/readme/ui-xray-demo.gif)

Let AI agents read, operate, verify, and compare Windows applications without relying on screenshots.

# UI-X-RAY

UI-X-RAY is a Windows desktop and browser UI MCP server for AI agents. It lists explicit targets, exposes stable accessibility IDs, performs guarded actions, waits for UI state, saves snapshots, compares current and legacy screens, and returns compact state diffs.

- Windows mode uses UI Automation, selective WinRT OCR, and Set-of-Mark rendering.
- Browser mode connects directly to Chrome, Edge, Electron, or WebView2 through Chrome DevTools Protocol.
- The Windows release binary is CPU-only and is rejected at package time if it exceeds 5MB.
- The product runs locally and does not send UI content to a remote UI parsing service.

## Quick Start

1. Install `ShunsukeF.ui-xray` from VS Code Marketplace, or run the MCP server with `npx ui-xray`.
2. Call `ui_windows` and choose the explicit window or CDP page target.
3. Call `ui_scan` with `windowTitle`, `urlSubstr`, or filters such as `roleContains`, `nameContains`, and `waitForName`.
4. Call `ui_act` with an ID to click, replace text, send a key, select an option, or scroll.
5. Save `ui_snapshot`, compare snapshots with `ui_compare`, and export reproducible actions with `ui_history`.

For browser mode, start Chrome, Edge, Electron, or WebView2 with `--remote-debugging-port=9222`.

## MCP Tools

- `ui_windows`: lists visible Windows applications and local CDP pages.
- `ui_scan`: returns stable IDs, roles, names, values, bounds, state, diagnostics, and an optional Set-of-Mark PNG.
- `ui_act`: performs `click`, `double_click`, replacement `type`, `focus`, `key`, `select`, or `scroll`, then returns a state diff.
- `ui_snapshot`: saves the latest scan as JSON or Markdown.
- `ui_compare`: reports added, removed, and modified elements between saved JSON snapshots.
- `ui_history`: returns or saves the session's action history.

Example scan input:

```json
{
  "mode": "cdp",
  "cdpEndpoint": "http://127.0.0.1:9222",
  "urlSubstr": "/customers/new"
}
```

Example action input:

```json
{
  "id": 4,
  "action": "type",
  "text": "Sample Corp",
  "waitMs": 120
}
```

## Deterministic Rules

| Rule | Severity | Detects |
| --- | --- | --- |
| `UI-001` | Error | Visible error, failure, required-field, invalid-value, or exception text |
| `UI-002` | Warning | Button, input, or select elements without an accessible name |

## VS Code

Commands:

- **UI-X-RAY: Scan Windows Window**
- **UI-X-RAY: Scan Browser via CDP**
- **UI-X-RAY: Copy Latest AI Report**

The extension also registers a local stdio MCP server and Copilot Chat tools named `ui_scan` and `ui_act`.

## Safety and Limitations

- UI actions can change the selected application state. Review the target window or URL before allowing an agent to act.
- `ui_act` operates only on IDs from the latest scan; a stale or unknown ID is rejected.
- CDP mode requires a local debugging port opened by the user. The extension does not enable it automatically.
- UIA operation with Set-of-Mark rendering and coordinate fallback is Windows-only.
- OCR is used only for empty custom/canvas-like regions. It can omit clipped, protected, or low-contrast text.
- Set-of-Mark and accessibility data complement, but do not replace, human accessibility review.

## Current-to-Next Screen Comparison

Use `ui_snapshot` against a current WinForms, WPF, VB.NET, or Access screen and a next-generation Web screen. `ui_compare` reports missing, added, and changed items without moving the UI through a general-purpose screenshot model.

## Read Visual Evidence as Text

When the target is a saved screenshot, clipboard image, or scanned PDF rather than an accessible live UI, use [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) for local OCR and Markdown output.

## Feedback

Rate the extension on [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray&ssr=false#review-details), or open an [issue with a reproducible UI target](https://github.com/furukawa658/ai-in-the-loop-pack/issues/new).

## Part of AI-IN-THE-LOOP PACK

Install [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) to use UI-X-RAY with the other X-ray tools. See [source and issues](https://github.com/furukawa658/ai-in-the-loop-pack).
