[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.txt)

# UI-X-RAY

UI-X-RAYは、AIエージェントがWindowsアプリケーションとCDP対応ブラウザを、スクリーンショット依存なしで読み取り、操作し、確認し、比較するためのMCPサーバーである。対象一覧、安定ID、待機、操作、差分、画面snapshotを一続きで扱う。

- Windows modeはUI Automation、選択的WinRT OCR、Set-of-Mark描画を使う。
- Browser modeはChrome DevTools ProtocolでChrome、Edge、Electron、WebView2へ直接接続する。
- Windows release binaryはCPUのみを使い、5MBを超えるVSIXはpackage gateで拒否する。
- 処理はlocalで完結し、UI内容を外部の画面解析サービスへ送信しない。

## クイックスタート

1. VS Code Marketplaceから`ShunsukeF.ui-xray`を入れる。MCPクライアントでは`npx ui-xray`で起動する。
2. `ui_windows`で操作対象を確認し、タイトルまたはURLを明示する。
3. `ui_scan`でrole・名称・件数を絞り、必要なら要素の出現を待つ。
4. `ui_act`でclick、type置換、key、select、scrollを実行する。
5. `ui_snapshot`で保存し、`ui_compare`で現新画面を項目単位で比較する。`ui_history`で操作履歴を出力する。

ブラウザは`--remote-debugging-port=9222`を付けて起動する。

## MCPツール

- `ui_windows`: 表示中のWindows windowとCDP pageを列挙する。
- `ui_scan`: 安定ID、role、name、value、bounds、state、診断、Set-of-Mark PNGを返す。
- `ui_act`: `click`、`double_click`、`type`置換、`focus`、`key`、`select`、`scroll`を実行し、状態差分を返す。
- `ui_snapshot`: 最新scanをJSONまたはMarkdownで保存する。
- `ui_compare`: 保存したsnapshot間の追加、削除、変更を返す。
- `ui_history`: session内の操作履歴を返すかJSONへ保存する。

scan入力例:

```json
{
  "mode": "cdp",
  "cdpEndpoint": "http://127.0.0.1:9222",
  "urlSubstr": "/customers/new"
}
```

action入力例:

```json
{
  "id": 4,
  "action": "type",
  "text": "株式会社サンプル",
  "waitMs": 120
}
```

## 決定論的ルール

| Rule | 重大度 | 検出対象 |
| --- | --- | --- |
| `UI-001` | Error | 画面に出たエラー、失敗、必須項目、invalid、例外文言 |
| `UI-002` | Warning | accessible nameがないbutton、input、select |

## VS Code

コマンド:

- **UI-X-RAY: Scan Windows Window**
- **UI-X-RAY: Scan Browser via CDP**
- **UI-X-RAY: Copy Latest AI Report**

拡張機能はlocal stdio MCP serverと、Copilot Chat用の`ui_scan`・`ui_act`も登録する。

## 安全性と制約

- UI操作は対象アプリケーションの状態を変える。agentへ操作を許可する前に対象ウィンドウまたはURLを確認する。
- `ui_act`は最新scanに存在するIDだけを操作し、不明IDや古いIDを拒否する。
- CDP modeは利用者が開いたlocal debugging portを必要とする。拡張機能が自動で有効化しない。
- UIA mode、Set-of-Mark、座標操作はWindows専用である。
- OCRはnameが空のcustom/canvas領域だけへ限定する。切り取り、保護表示、低コントラストの文字は取得できない場合がある。
- Set-of-Markとaccessibility dataは、人間によるaccessibility reviewの代替ではない。

## 現新画面比較

現行のWinForms、WPF、VB.NET、Access画面と次期Web画面を`ui_snapshot`で保存し、`ui_compare`で項目の欠落、追加、変更を確認する。

## フィードバック

[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray&ssr=false#review-details)で評価するか、再現できる対象情報を添えて[Issue](https://github.com/furukawa658/ai-in-the-loop-pack/issues/new)へ登録する。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)から、ほかのX-rayツールと一緒にUI-X-RAYを使える。[sourceとissue](https://github.com/furukawa658/ai-in-the-loop-pack)も参照する。
