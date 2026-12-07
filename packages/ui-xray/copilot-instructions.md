# UI-X-RAY Agent Protocol

Use UI-X-RAY for interactive UI verification when a deterministic accessibility or CDP tree is available.

1. Call `ui_scan` first with the target window title, process name, URL substring, or CDP endpoint.
2. Use only element IDs returned by the latest scan. Do not infer coordinates from screenshots when a deterministic ID exists.
3. Call `ui_act` for click, double-click, type, or focus operations and inspect the returned diff before the next action.
4. Stop and report when an element disappears, the target window changes, a rule reports an error, or the user has not approved the state-changing action.
5. Request `withSomImage` only when accessible names or roles cannot identify the control. A Set-of-Mark image supplements, but does not replace, the compact AST.
6. Never enable a remote debugging port, focus a different application, or submit UI data without user approval.
