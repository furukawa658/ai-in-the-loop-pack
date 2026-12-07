[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

# PLAYWRIGHT-X-RAY

**AIエージェント向け。**

PLAYWRIGHT-X-RAYは、JavaScript・TypeScriptのPlaywright testを生成・編集するAIエージェント向けのMCP scannerと限定repair engineである。ブラウザーを起動せず、flaky wait、脆弱なlocator、await漏れ、弱いassertion、自己修復時の回帰を検出する。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostで、主な操作者はmachine-readable reportを消費するAIエージェントである。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## エージェント向けクイックスタート

1. `ShunsukeF.playwright-xray`をインストールし、MCP server利用を承認する。
2. AIエージェントへ`playwright-xray.local`を検出させ、対象testへ`pwx_scan`を実行させる。
3. reportが許可する`pwx_repair`だけを適用し、再scanとdiffを行う。assertionを維持できない変更または実行時knowledgeが必要な指摘では、evidenceを返して停止する。

## 検査ルール

| ルール | 重大度 | 検出内容 | 自動修正 |
| --- | --- | --- | --- |
| `PW-001` | Error | `waitForTimeout(...)` | ガイダンスのみ |
| `PW-002` | Warning | 脆弱なCSS、XPath、生成クラス名、意味ロケータへ変換できる生セレクタ | `data-testid`、placeholder、alt、title、role/text、text engineを認識した場合だけ変換 |
| `PW-003` | Error | Playwright操作やWeb-First assertionの`await`漏れ | `await`を挿入 |
| `PW-004` | Error | `expect(await locator.isVisible()).toBe(true)`など再試行しない検証 | 対応するWeb-First assertionへ変換 |
| `PW-005` | Warning | `$`、`$$`、`$eval`、`$$eval`の旧API | 単純な`$()`を`locator()`へ変換 |
| `PW-006` | Error | `test.skip`、`test.only`、`test.fixme` | 修飾子を除去 |
| `PW-007` | Error | 常に成立するassertion、またはassertionのないテスト | AIまたは利用者が編集 |
| `PW-008` | Warning | `waitForLoadState('networkidle')` | AIまたは利用者が編集 |
| `PW-009` | Warning | spec内の直接ロケータ・DOM操作が閾値を超過 | Page Objectへの抽出を指示 |
| `PW-010` | Error / Warning | `expect.soft`の`await`漏れ、`waitForResponse`の開始が操作より後 | `await`を安全に挿入、または警告 |
| `PW-011` | Warning | 設定した閾値を超える明示的timeout | AIまたは利用者が編集 |

## 改悪ガード

修復候補を書き込む前に元ソースと比較し、次の変更を拒否する。

- `test`数の減少
- `expect`・`expect.soft`数の減少
- `skip`・`only`・`fixme`の増加
- `waitForTimeout`の増加
- 設定値を超えるtimeoutへの引き上げ

拒否した場合はソースを変更せず、前後メトリクスと拒否理由をJSONへ返す。

## VS Code

次のコマンドを提供する。

- `PLAYWRIGHT-X-RAY: Scan Active Test File`
- `PLAYWRIGHT-X-RAY: Scan Workspace`
- `PLAYWRIGHT-X-RAY: Apply Safe Repairs`
- `PLAYWRIGHT-X-RAY: Copy AI Report`
- `PLAYWRIGHT-X-RAY: Save AI Report`
- `PLAYWRIGHT-X-RAY: Copy MCP Configuration`

Playwrightのspec・testファイルは保存時に既定で走査する。Quick Fixは決定的なソースパッチがある検出だけへ表示する。

## MCP連携

VS Code対応クライアントへローカルstdio MCPサーバーを登録し、次のツールを提供する。

- `pwx_scan`
- `pwx_repair`
- `pwx_scan_workspace`
- `pwx_diff_scans`

MCPサーバーの標準出力にはJSON-RPC応答だけを出す。独立クライアント向けには、**Copy MCP Configuration**で起動設定を取得できる。

## CLI

ビルド済みリポジトリから次のコマンドを実行する。

```powershell
node dist/cli.cjs scan .\tests
node dist/cli.cjs scan .\tests\login.spec.ts --json .\report.json --fail-on-error
node dist/cli.cjs repair .\tests\login.spec.ts
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

## 設定

| 設定 | 既定値 | 目的 |
| --- | --- | --- |
| `playwrightXray.autoScanOnSave` | `true` | 変更したspec・testを走査する |
| `playwrightXray.maxBytes` | `2097152` | 最大ソースサイズを制限する |
| `playwrightXray.maxDirectLocatorsInSpec` | `3` | PW-009の直接ロケータ・操作数の閾値 |
| `playwrightXray.maxAllowedTimeoutMs` | `10000` | PW-011のtimeout閾値 |

## 安全性と制約

- 走査はローカルで完結し、Playwright、ブラウザー、テストランナー、外部サービスを起動しない。
- 実行時の画面状態、selectorの一意性、アクセシビリティロール、Playwright設定は静的解析しない。
- 意図するアクセシブル名を推測できない任意のCSSセレクタは自動で意味ロケータへ変換しない。
- VS Code `^1.102.0` が必要で、信頼されていないワークスペースでは有効化しない。
- 静的検査はPlaywright実行、trace確認、アクセシビリティレビューの代替ではない。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)で他のX-ray拡張とまとめて導入できる。不具合報告と機能要望は[GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)へ起票する。
