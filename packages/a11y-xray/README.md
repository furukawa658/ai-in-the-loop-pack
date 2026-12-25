![a11y-xray feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/a11y-xray/media/a11y-xray.jpg)

# A11Y-X-RAY

A11Y-X-RAY gives AI agents deterministic accessibility evidence for HTML files and local browser pages. It runs axe-core, adds focus and ID relationship checks, and returns stable rule IDs, selectors, and source locations.

It does not claim WCAG conformance. It reports machine-checkable findings and lists what still needs manual review.

## Tools

| Tool | What it does |
| --- | --- |
| `a11yx_scan` | Scans a UTF-8 HTML file without running its scripts. |
| `a11yx_probe` | Scans the rendered state of one open `localhost` or `file:` page through a loopback CDP endpoint. |
| `a11yx_repair` | Removes a viewport zoom restriction and adds a caller-supplied `<html lang>`. Writes only after a rescan shows no new finding. |
| `a11yx_diff_scans` | Classifies resolved, persisted, and regressed findings. Refuses reports with different modes or profiles. |

Pass `reportPath` to `a11yx_scan` or `a11yx_probe` to save a report for `a11yx_diff_scans`.

To probe a rendered page, start Chrome or Edge with `--remote-debugging-port=9222` and a separate `--user-data-dir`.

## Rules

| Rule | Severity | Detects |
| --- | --- | --- |
| `A11Y-AXE-<rule>` | From axe impact | axe-core WCAG 2.0, 2.1, and 2.2 A/AA rules, plus `tabindex` |
| `A11Y-000` | Warning | A rule that could not be evaluated |
| `A11Y-001` | Error | Duplicate `id` |
| `A11Y-002` | Error | `label[for]` or ARIA attribute that references a missing `id` |
| `A11Y-003` | Warning | In-page link with a missing target |
| `A11Y-004` | Error | Widget role on an element that cannot receive focus |
| `A11Y-005` | Warning | `aria-invalid` without an error message or description relationship |

Set `a11yXray.bestPractice` (or `bestPractice: true`) to add axe-core best-practice rules.

## Boundaries

- Static mode does not evaluate scripts, external stylesheets, layout, color contrast, or target size.
- Iframe contents are not evaluated.
- Keyboard operation order, the meaning of alternative text, and screen reader output need manual review.
- Source templates such as JSX or Angular are not scanned. Probe the rendered page instead.

## CLI

```text
a11y-xray scan page.html
a11y-xray probe --url /customers
a11y-xray repair page.html --lang ja --dry-run
a11y-xray diff base.json target.json
```

`scan` and `probe` exit with code 1 when errors are found and 2 when the command cannot run.

Third-party licenses, including axe-core (MPL-2.0), are listed in `dist/THIRD_PARTY_NOTICES.txt`.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
