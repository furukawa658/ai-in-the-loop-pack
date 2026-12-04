[![Version](https://img.shields.io/visual-studio-marketplace/v/ShunsukeF.sheet-xray?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/ShunsukeF.sheet-xray)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![Publish](https://github.com/furukawa658/ai-in-the-loop-pack/actions/workflows/publish-sheet-xray.yml/badge.svg)](https://github.com/furukawa658/ai-in-the-loop-pack/actions/workflows/publish-sheet-xray.yml)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# SHEET-X-RAY

VS Code利用者、AIエージェント、CIは、表計算を後続レビューへ渡す前に`.xlsx`と`.csv`の数式、参照、結合範囲、レイアウトメタデータを確認する必要がある。

SHEET-X-RAYは読み取り専用でスキャンし、安定したworkbookの根拠をVS Codeの問題、CLI、MCPへ返す。修正前後の結果も比較できる。

## クイックスタート

1. インストールする: `ext install ShunsukeF.sheet-xray`。
2. VS Codeで`.xlsx`または`.csv`を開く。
3. **SHEET-X-RAY: Scan Active Spreadsheet** を実行し、**問題**を確認して構造化レポートを保存または比較する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

![SHEET-X-RAYの検出結果を再現したVS Code問題パネル例](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/sheet-xray/media/demo-problems.png)

## なぜSHEET-X-RAYが必要か

スプレッドシートは、バイナリパッケージ、XML、数式、結合範囲、表示メタデータで構成される。検出しにくい不整合は、後続処理の失敗やAIエージェントへの不完全な入力につながる。SHEET-X-RAYはExcelを起動せず、マクロも実行せず、ファイル構造をローカルで確認する。

- **AIエージェントのガードレール:** Copilot、Claude、Cursor、ClineなどのMCPクライアントへ、安定したワークブック、シート、セル、数式、参照、異常の識別子を渡す。
- **VS Codeネイティブ診断:** アクティブファイル、ワークスペース、保存済みXLSX・CSVをスキャンする。
- **PRとCIの回帰確認:** 構造化JSONを保存し、`sheetx_diff_scans`またはCLIの`diff`で修正前後を比較する。
- **ネイティブXLSX処理:** ZIPとXMLの走査をRust/WASMで行い、VS Code、CLI、MCP、CSV、レポート契約はTypeScriptのまま維持する。

## 計測した性能

SHEET-X-RAY 0.2.0は0.1.3と同じfixture、検出結果、レポート契約で計測した。Windows 11、Intel Core Ultra 5 235U、測定30回の条件で、10,000行XLSXの中央値は467.241msから121.828msへ73.9%短縮し、3.84倍になった。p95は591.814msから138.598ms、最大RSSは342,448KBから278,864KBへ18.6%減少した。

1,000行では42.789msから13.782msへ67.8%短縮した。最適化済みWASMは154,488byteである。最終0.2.0 VSIXは438,595byteで、WASM同梱後も0.1.3の490,121byteより51,526byte、10.5%小さい。`npm run benchmark:native --workspace sheet-xray`で再現できる。測定条件と制約は[検証記録](../../docs/xlsx-native-feasibility.md)に記載している。

## 利用場面

1. ワークブックをAIエージェントへ渡す前に、構造と数式を検証する。
2. Pull Requestや納品前の確認で、数式とレイアウトの回帰を検出する。
3. AIが編集したスプレッドシートを再スキャンし、元ファイルを変更せずに不具合の解消を確認する。

## 検出対象

| カテゴリ | 確認内容 |
| --- | --- |
| 数式の整合性 | `#REF!`、`#VALUE!`、`#DIV/0!`、`#N/A`などのエラートークン、存在しないシート参照、静的に検出できる循環参照 |
| レイアウトと結合 | 結合セル範囲内に残るデータの衝突 |
| 表示と見切れ | 列メタデータから推定した文字見切れ、指定時の非表示XLSXワークシート |

## VS Codeコマンド

コマンドパレットから次のコマンドを実行できる。

- `SHEET-X-RAY: Scan Active Spreadsheet`
- `SHEET-X-RAY: Scan Workspace`
- `SHEET-X-RAY: Copy AI Report`
- `SHEET-X-RAY: Save AI Report`

検出結果はVS Codeの**問題**パネルへ表示する。`sheetXray.autoScanOnSave`は既定で有効である。`sheetXray.includeHidden`と`sheetXray.csvDelimiter`でスキャン対象と区切り文字を設定できる。

## MCP連携

拡張機能をインストールすると、対応するVS Codeクライアントへローカルstdio MCPサーバーを登録する。提供ツールは次のとおりである。

- `sheetx_scan`: 1つのXLSXまたはCSVをスキャンする。
- `sheetx_scan_workspace`: ワークスペース配下のスプレッドシートを検出してスキャンする。
- `sheetx_diff_scans`: 保存済みのSHEET-X-RAYレポート2件を比較する。

スタンドアロンMCPクライアントでは、拡張機能またはビルドディレクトリ内のサーバーを起動できる。

```json
{
  "mcpServers": {
    "sheet-xray": {
      "command": "node",
      "args": ["C:\\path\\to\\sheet-xray\\dist\\mcp.cjs"]
    }
  }
}
```

`args`のパスを、拡張機能のインストール先またはcloneしたリポジトリ内にある`dist/mcp.cjs`の絶対パスへ置き換える。

![SHEET-X-RAY出力を再現したMCP結果例](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/sheet-xray/media/demo-mcp.png)

## 出力例

スキャナーは正規化した単位と異常をまとめて返す。次の例は実際のスキャンfixtureから抜粋したものである。

```json
{
  "summary": {
    "targetCount": 2,
    "errorCount": 4,
    "warningCount": 1
  },
  "anomalies": [
    {
      "code": "FORMULA_ERROR",
      "severity": "error",
      "targetIds": ["s1-cC1"],
      "message": "Data!C1 contains #REF!.",
      "evidence": {
        "address": "C1",
        "formula": "Missing!A1",
        "errorCode": "#REF!"
      }
    }
  ]
}
```

## CLI

ビルド済みのリポジトリcheckoutまたはパッケージディレクトリから実行する。

```powershell
node dist/cli.cjs scan .\book.xlsx --include-hidden
node dist/cli.cjs scan .\data.csv --delimiter ","
node dist/cli.cjs diff .\before.json .\after.json
```

## 安全性と前提

- スキャンは読み取り専用である。値や書式の変更、数式再計算、外部接続の解決、マクロ実行、元データの送信を行わない。
- XLSXとCSVの解析はローカルで完結し、スキャナーからテレメトリを送信しない。
- 文字見切れは文字幅と列メタデータによる静的推定であり、Excelと画素単位で一致することを保証しない。
- 静的に検出できる数式不整合は保存済み構造から報告する。SHEET-X-RAYはExcelの計算エンジンではない。

## AI-IN-THE-LOOP PACK

SHEET-X-RAYは、プレゼンテーション、文書、CI向けの構造スキャナーをまとめた[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)の一部である。

不具合報告と機能要望は[GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)から受け付ける。

## ライセンス

[Apache License 2.0](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)
