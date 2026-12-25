# contract-impact

Traces an OpenAPI change to Zod schemas, TypeScript usages, form controls, and accessibility findings. It reads local files only and changes nothing.

```powershell
npm run build --workspace @ai-in-the-loop/xray-core
npm run build --workspace contract-impact
node packages/contract-impact/dist-ts/contract-impact/src/cli.js --base old.yaml --head new.yaml --project app --html page.html --ui-scan scan.json --out impact.json
```

`--ui-scan` takes a saved UI-X-RAY `ui_scan` result. Without it every control stays `unverified`.

Each change has a `zod`, `typescript`, `ui`, and `a11y` stage:

| status | meaning |
| --- | --- |
| `matched` | at least one target was found |
| `no_target` | nothing was found and nothing was left undecided |
| `unmatchable` | the stage could not decide; see `unresolved` |

`openItems` lists, per change, every stage that has no target or left something undecided.
