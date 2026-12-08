[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.txt)

![UI-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/ui-xray/media/readme/ui-xray-demo.gif)

UI-X-RAY exposes Windows and browser UI structure for deterministic agent inspection.

# UI-X-RAY

UI-X-RAY gives AI agents deterministic access to Windows applications and CDP-enabled browser pages. It extracts interactive accessibility elements, keeps stable IDs, performs click/focus/type actions, and returns a compact UI state diff instead of another full screenshot.

- Windows mode uses UI Automation, selective WinRT OCR, and Set-of-Mark rendering.
- Browser mode connects directly to Chrome, Edge, Electron, or WebView2 through Chrome DevTools Protocol.
- The Windows release binary is CPU-only and is rejected at package time if it exceeds 5MB.
- The product runs locally and does not send UI content to a remote UI parsing service.

## Quick Start

1. Install `ShunsukeF.ui-xray` or the AI-IN-THE-LOOP PACK.
2. For a Windows application, run **UI-X-RAY: Scan Windows Window** and choose a visible window title.
3. For a browser, start it with `--remote-debugging-port=9222`, then run **UI-X-RAY: Scan Browser via CDP**.
4. Review the compact UI AST, rules, and optional Set-of-Mark image in the result viewer.
5. In Copilot Chat, reference `#ui_scan` and `#ui_act` for scan-action-diff loops.

## MCP Tools

- `ui_scan`: returns IDs, roles, accessible names, values, bounds, enabled/focused state, source, and UI-001/UI-002 diagnostics.
- `ui_act`: performs `click`, `double_click`, `type`, or `focus` on an ID and returns only added, modified, and removed UI state.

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

## Part of AI-IN-THE-LOOP PACK

Install [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) to use UI-X-RAY with the other X-ray tools. See [source and issues](https://github.com/furukawa658/ai-in-the-loop-pack).
