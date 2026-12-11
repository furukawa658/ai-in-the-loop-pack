---
title: PYTHON-X-RAY Issueセット
repo: furukawa658/ai-in-the-loop-pack
source: docs/python-xray-source-strategy.md
---

## Pythonコードを理解・変更・検証できるAI agent基盤

id: python-xray-parent
labels: enhancement
due_date: 2026-12-16
estimate_hours: 19.0
ideal_estimate_hours: 10.5
state: open

### 閉じる条件

- [ ] AI agentがPython projectの構造、変更影響、診断、safe repairをMCP toolまたはCopilot Chat toolから利用できる
- [ ] 単体VSIX、Pack VSIX、CI、README、icon、release workflowが検証済みである
- [ ] PYTHON-X-RAY単体のMarketplace掲載確認後、Pack公開準備まで完了している

### 目的

VS CodeでPythonを生成・編集・検証するAI agentが、contextの浪費、caller/testの見落とし、例外握りつぶし、型回避、I/O・asyncの地雷を、機械可読な根拠で検出し、安全な範囲だけ自動修復できるようにする。

### 実施内容

- [ ] `python-xray-core`で解析、支援、scan、safe healを実装する
- [ ] `python-xray-extension`でCLI、stdio MCP、Copilot Chat、Problems、Quick Fix、VSIXを提供する
- [ ] `python-xray-pack`でPack、README、CI、release workflow、公開手順を接続する

### 対象範囲

- 変更する: `packages/python-xray/**`、Pack metadata、root build/test scripts、CI、release workflow、関連READMEとdesign文書
- 変更しない: 既存X-RAYのrule、既存extensionの公開版挙動、対象外のPython framework support

### 対象外

- Gemini出力に含まれる危険または意味変更の可能性があるrepairの無条件自動適用
- 既存のRuff、mypy、pyrightの完全置換
- 人間の承認なしのMarketplace公開
- PRの自動マージ

### 参照必須

- `docs/python-xray-source-strategy.md`
- `packages/xray-core/src/types.ts`
- `packages/xray-core/src/lifecycle.ts`
- `packages/rust-xray/package.json`
- `packages/rust-xray/src/mcp.ts`
- `packages/openapi-xray/src/repair.ts`

### 禁止事項

- 対象範囲外のファイルを変更しない
- 未実証の性能値、削減率、対応範囲をREADMEへ記載しない
- 認証情報、local path、個人情報をIssueやrelease物へ含めない
- untrusted workspaceでsourceを書き換えない

### 検証方法

- `npm run check`
- `npm test`
- Python-X-RAY VSIX package/content/smoke test
- Pack VSIX package/content test
- CI 3 OS matrix

## Python構造・影響・欠陥をAI agentへ返す解析基盤

id: python-xray-core
parent: python-xray-parent
labels: enhancement
due_date: 2026-12-14
estimate_hours: 8.0
ideal_estimate_hours: 4.0
state: open

### 閉じる条件

- [ ] `pythonx_map`、`pythonx_impact`、`pythonx_scaffold`、`pythonx_scan`、`pythonx_heal`がfixtureに対して決定論的なcontractを返す
- [ ] `PY-001`から`PY-008`のpositive/negative/boundary testと、safe repairのrollback testが通る
- [ ] 1ラウンドのscan、snapshot、edit、rescan、diff、rollbackがsource hashとX-RAY contractへ一致する

### 目的

AI agentが、Python projectを全読取せずに構造と既存symbolを把握し、変更前にcallerとtestを特定し、変更後のAI特有の欠陥だけをsafe repairまたはblockerとして処理できる。

### 実施内容

- [ ] Python source collector、構造parser、module symbol/import/call modelを実装する
- [ ] `pythonx_map`、`pythonx_impact`、preview-onlyの`pythonx_scaffold`を実装する
- [ ] `PY-001`から`PY-008`のscanと、意味変更を伴わないsafe patchだけを実装する
- [ ] multi-round heal、snapshot、diff、rollback、forbidden move、Markdown reportを実装する
- [ ] positive、negative、boundary、idempotency、regression fixtureを追加する

### 対象範囲

- 変更する: `packages/python-xray/src/**`、`packages/python-xray/test/**`、`packages/python-xray/package.json`、`packages/python-xray/tsconfig.json`
- 変更しない: VS Code manifest、Pack metadata、release workflow

### 対象外

- Python project規約の完全推論
- ORM N+1の全面自動検出と自動修復
- unknown symbol、動的dispatch、reflectionを前提にした完全なcall graph
- semanticsを変える可能性があるunsafe patchの自動適用

### 参照必須

- `docs/python-xray-source-strategy.md`
- `packages/xray-core/src/types.ts`
- `packages/xray-core/src/lifecycle.ts`
- `packages/openapi-xray/src/repair.ts`
- `packages/openapi-xray/src/snapshot.ts`

### 出力仕様

- 出力先: `packages/python-xray`
- 形式: TypeScript ESM、X-RAY `ScanResult`、`DiffResult`、CLI/MCP共通contract

### 禁止事項

- 正規表現だけでPython構文全体をparse可能とみなさない
- mutable defaultから`None`への無条件置換をしない
- 固定timeout値を無条件挿入しない
- Ruff/mypyのwarningやstyle検査をそのまま複製しない
- rollback失敗後にsourceを変更済みのまま戻さない

### 検証方法

- `npm run check --workspace python-xray`
- `npm test --workspace python-xray`
- scan、heal、MCP transport、parser fixtureのtest

## AI agentがPython解析をVS CodeとCLIで利用

id: python-xray-extension
parent: python-xray-parent
depends_on: python-xray-core
labels: enhancement
due_date: 2026-12-15
estimate_hours: 6.0
ideal_estimate_hours: 3.5
state: open

### 閉じる条件

- [ ] CLI、stdio MCP、Copilot Chat tool、VS Code Problems/Quick Fixが同じPython-X-RAY coreを呼び出す
- [ ] save scan、explicit heal、untrusted workspace、multi-root pathのboundary testが通る
- [ ] VSIXへicon、README、LICENSE、dist、MCP serverが含まれ、package smoke testが通る

### 目的

AI agentが追加設定なしでPython-X-RAYを発見し、コードを読む前、変更前、変更後の各段階で同じtoolを利用できる。人間利用者はinstall、approval、Problems確認だけで導入できる。

### 実施内容

- [ ] manifest、commands、MCP provider、Language Model Tools、configuration、activationを実装する
- [ ] Problems diagnostics、safe Quick Fix、report copy/save、on-save scanを実装する
- [ ] CLI `map`、`impact`、`scaffold`、`scan`、`heal`を実装する
- [ ] stdio MCP transport testとVSIX package/content testを追加する
- [ ] README、README.ja、CHANGELOG、LICENSE、iconを同梱する

### 対象範囲

- 変更する: `packages/python-xray/**`、root build/check/test/package script
- 変更しない: Pack metadata、Pack release workflow

### 参照必須

- `docs/python-xray-source-strategy.md`
- `packages/rust-xray/package.json`
- `packages/rust-xray/src/extension.ts`
- `packages/rust-xray/src/mcp.ts`
- `packages/rust-xray/test/transport.mjs`
- `Kanko-AI-workspace`のMarketplace README skill

### 出力仕様

- Marketplace ID: `ShunsukeF.python-xray`
- icon: `media/python-xray.jpg`
- package version: `0.1.0`
- 形式: VSIX、CLI、stdio MCP、Copilot Chat tool

### 禁止事項

- READMEへ実装にないcommand、setting、OS support、privacy claimを載せない
- `pythonx_heal`を人間確認なしでunsafe patchへ広げない
- 相対pathのREADME imageや未公開branchのimage URLを使わない
- untrusted workspaceでwrite commandを許可しない

### 検証方法

- `npm run build --workspace python-xray`
- `npm run package --workspace python-xray`
- transport test
- VSIX content test
- README/package manifest consistency test

## Python-X-RAYをPackへ追加して公開可能に

id: python-xray-pack
parent: python-xray-parent
depends_on: python-xray-extension
labels: enhancement
due_date: 2026-12-16
estimate_hours: 5.0
ideal_estimate_hours: 2.5
state: open

### 閉じる条件

- [ ] Python-X-RAY単体publish workflow、GitHub Release、Marketplace publish、tag解決が検証されている
- [ ] root README、Pack README、manifest、keywords、CI artifact、package testが17拡張構成へ更新されている
- [ ] Python-X-RAY単体のMarketplace掲載確認を停止条件とするPack公開workflowが準備されている

### 目的

利用者が`AI-IN-THE-LOOP PACK`をinstallした時点で、PythonにもAI agent向けの構造理解、影響分析、scan、safe self-healを利用できるようにする。

### 実施内容

- [ ] `publish-python-xray.yml`とpackage content validationを追加する
- [ ] CIにPython-X-RAY build/test/package/artifactを追加する
- [ ] Extension Packの17拡張目として`ShunsukeF.python-xray`を追加する
- [ ] Pack README、root README、repository tree、extension countを更新する
- [ ] 単体公開→掲載確認→Pack公開のrelease gateとrollback手順を文書化する

### 対象範囲

- 変更する: `.github/workflows/**`、`packages/extension-pack/**`、root package scripts、README、design文書
- 変更しない: 既存extensionのversion、既存Marketplace listing、既存workflow trigger

### 対象外

- 人間の承認なしにtag、Release、Marketplace publishを実行すること
- Python-X-RAY listing未反映の状態でPackを公開すること
- GitHub Pull Requestの自動マージ

### 参照必須

- `.github/workflows/publish-rust-xray.yml`
- `.github/workflows/publish-extension-pack.yml`
- `.github/workflows/ci.yml`
- `packages/extension-pack/package.json`
- `docs/python-xray-source-strategy.md`
- `docs/release-gates.md`

### 出力仕様

- tag: `python-v0.1.0`
- Pack version: 未使用のminor versionを公開直前に確定
- release: `PYTHON-X-RAY v0.1.0`

### 禁止事項

- Pack公開前にMarketplace dependencyを未確認のまま進めない
- publish workflowのPATやsecretをlogへ出力しない
- 既存のtagやReleaseを上書きしない
- `vsce publish`をローカルで直接再実行しない。承認済みworkflowを使う

### 検証方法

- GitHub Actions workflow syntax check
- root `npm run check`
- root `npm test`
- Python-X-RAYとPackのVSIX package/content test
- Marketplace listingのversion、icon、README、dependency ID確認
