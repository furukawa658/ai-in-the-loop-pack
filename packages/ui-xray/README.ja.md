[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.txt)

# UI-X-RAY

UI-X-RAYは、WindowsアプリケーションとCDP対応ブラウザをAIエージェントが決定論的に操作するためのツールである。アクセシビリティ要素を安定IDつきで抽出し、click・focus・typeを実行し、画面全体を再送せず操作後のUI差分だけを返す。

- Windows modeはUI Automation、選択的WinRT OCR、Set-of-Mark描画を使う。
- Browser modeはChrome DevTools ProtocolでChrome、Edge、Electron、WebView2へ直接接続する。
- Windows release binaryはCPUのみを使い、5MBを超えるVSIXはpackage gateで拒否する。
- 処理はlocalで完結し、UI内容を外部の画面解析サービスへ送信しない。

## クイックスタート

1. `ShunsukeF.ui-xray`またはAI-IN-THE-LOOP PACKをインストールする。
2. Windowsアプリは**UI-X-RAY: Scan Windows Window**を実行し、対象のウィンドウタイトルを選ぶ。
3. ブラウザは`--remote-debugging-port=9222`を付けて起動し、**UI-X-RAY: Scan Browser via CDP**を実行する。
4. 結果ビューアでコンパクトAST、診断、Set-of-Mark画像を確認する。
5. Copilot Chatから`#ui_scan`、`#ui_act`を使い、scan-action-diffを繰り返す。

## MCPツール

- `ui_scan`: ID、role、accessible name、value、bounds、enabled/focused、source、UI-001/UI-002を返す。
- `ui_act`: 最新scanのIDへ`click`、`double_click`、`type`、`focus`を実行し、追加・変更・削除されたUI状態だけを返す。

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

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)から、ほかのX-rayツールと一緒にUI-X-RAYを使える。[sourceとissue](https://github.com/furukawa658/ai-in-the-loop-pack)も参照する。
