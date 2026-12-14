[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.blazor-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) [![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# BLAZOR-X-RAY

BLAZOR-X-RAYは、.NET 10 Blazorの変更を実行時へ渡す前にAIコーディングエージェントへ決定論的なフィードバックを返す拡張機能である。Razor、コードビハインド、スコープ付きCSS、`Program.cs`を検査し、機械可読の診断、コンポーネント影響範囲、安全な修復候補を返す。

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)の一員として、共通の`@ai-in-the-loop/xray-core`レポート形式を使う。

## クイックスタート

1. VS Code Marketplaceから`ShunsukeF.blazor-xray`をインストールする。
2. 信頼済みの.NET 10 Blazorワークスペースを開く。
3. `BLAZOR-X-RAY: Scan Project`を実行するか、AI agentから`#blazorx_scan`を呼ぶ。

人間向けのProblemsとQuick Fix、AI agent向けのLanguage Model ToolsとMCPは同じ解析結果を使う。

## AI利用ループ

```text
mapまたはimpact -> scaffold -> scan -> bounded heal -> 再scan
```

- `blazorx_scan`: `BLZ-001`から`BLZ-016`の決定論的診断
- `blazorx_heal`: stale-state、再スキャン、回帰比較、ロールバックを含む安全な修復
- `blazorx_map`: ルート、render mode、子コンポーネント、DI、カスケード関係の出力
- `blazorx_impact`: 変更したコンポーネントの親と影響画面の特定
- `blazorx_scaffold`: Bootstrap 5、バリデーション、キャンセル、破棄処理を持つBlazor画面の生成

## ルール

| ルール | 検出 | 修復方針 |
| :--- | :--- | :--- |
| BLZ-001 | ライフサイクル内の`.Result` / `.Wait()` | 非同期メソッドへ昇格し、`await`へ置換 |
| BLZ-002 | 初期化ライフサイクル内のJS interop | AIが描画後処理へ移設 |
| BLZ-003 | 描画後の無条件な再描画要求 | AIが初回描画ガードの有無を判断 |
| BLZ-004 | 破棄処理のないイベント購読 | AIが購読解除と破棄処理を追加 |
| BLZ-005 | 背景処理からの`StateHasChanged` | AIがrendererへマーシャリング |
| BLZ-006 | `[Parameter]`状態の直接変更 | AIがローカル状態へ分離 |
| BLZ-007 | `ValueExpression`の欠落 | 式を補完 |
| BLZ-008 | `@foreach`要素の`@key`欠落 | 安定キーを追加 |
| BLZ-009 | 対話画面の`@rendermode`欠落 | 設定済みrender modeを追加 |
| BLZ-010 | WASM/Auto画面へのサーバー専用DI | AIがAPI境界へ移す |
| BLZ-011 | `EditForm`の`Model`と`EditContext`重複 | 重複属性を削除 |
| BLZ-012 | バリデーション部品の欠落 | `DataAnnotationsValidator`を追加 |
| BLZ-013 | `Program.cs`のDI登録漏れ | AIへ登録欠落を返す |
| BLZ-014 | `MarkupString`によるXSS境界 | 自動修復せず、サニタイズ確認を要求 |
| BLZ-015 | `::deep`が必要な可能性のあるスコープCSS | AIが意図を確認 |
| BLZ-016 | ルート制約と`[Parameter]`型の不一致 | 不一致箇所を返す |

## CLI

```bash
blazor-xray scan ./MyBlazorApp --fail-on-error
blazor-xray heal ./MyBlazorApp
blazor-xray map ./MyBlazorApp
blazor-xray impact ./MyBlazorApp OrderCard
blazor-xray scaffold ./MyBlazorApp/Components/Pages OrderEdit "/orders/edit/{Id:int}"
blazor-xray diff before.json after.json --fail-on-regressed
blazor-xray --mcp
```

## 設定

- `blazorXray.autoScanOnSave`: Blazorファイル変更時に自動走査する。既定値は`true`
- `blazorXray.defaultRenderMode`: BLZ-009で挿入するrender mode。既定値は`InteractiveServer`
- `blazorXray.maxBytes`: 1ファイルの上限。既定値は4 MiB
- `blazorXray.maxFiles`: プロジェクト走査の上限。既定値は1000

## 安全性と制限

- `.razor`、`.razor.cs`、`.razor.css`、`Program.cs`をローカルで読む。プロジェクトのソースを外部へ送信しない。
- 自動修復はstale-state、重複編集、エラー回帰、出力膨張を検査し、通過した編集だけを書き込む。
- プロジェクト修復は変更前に対象ファイルをスナップショットし、最終スキャンが悪化した場合は復元する。
- XSS、サーバー専用依存、状態所有、破棄、曖昧なCSSスコープは無条件に書き換えずAIレビューへ回す。
- 本版は静的解析とクロスファイル解析を対象とする。実行中Rendererの内部状態、起動中Blazorアプリ、ブラウザー操作は検査しない。
- ローカルファイル処理を許可する信頼済みワークスペースで使う。

## サポート

- [リポジトリ](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Issue](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [変更履歴](./CHANGELOG.md)
- [ライセンス](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)
