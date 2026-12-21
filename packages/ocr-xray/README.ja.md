[![Repository](https://img.shields.io/badge/source-GitHub-24292f)](https://github.com/furukawa658/ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# OCR-X-RAY

**AI agentが画像とスキャンPDFから、文字・表・BoundingBoxの決定論的な証跡を得るための拡張機能である。**

OCR-X-RAYは、ワークスペース内の画像とスキャンPDFをWindows x64のローカルOCRへ渡し、機械可読な診断、リポジトリ辞書による補正、検索可能なMarkdownサイドカーを返す。agentは画像の推測ではなくOCR結果と座標を使って判断できる。

- [English README](README.md)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray)

## クイックスタート

1. VS Codeへ`ShunsukeF.ocr-xray`をインストールし、利用を承認する。
2. Windows x64で信頼済みワークスペースを開き、必要なWindows OCR言語を導入する。
3. AI agentから画像またはスキャンPDFのパスを指定して`#ocrx_read`を呼び出す。

```text
#ocrx_read docs/error-screen.png
#ocrx_read specs/scanned-manual.pdf pages="1-3,5"
#ocrx_scan evidence/checkout.png expectTexts=["受注確定完了"]
```

## 主な処理

```text
画像・スキャンPDF
  -> WindowsローカルOCR
  -> 単語BoundingBoxと表構造の復元
  -> リポジトリ辞書による補正
  -> OCR-X-RAY ScanResult
  -> サイドカーまたは赤塗りコピー生成
  -> 再スキャン
```

### リポジトリ辞書のグラウンディング

`#ocrx_glossary`はMarkdown、テキスト、CSV、ソース識別子を`blake3`で差分判定し、`.ocr-xray/glossary.db`へ保存する。OCR誤認識は視覚類似文字を考慮した編集距離で照合し、候補が1件へ確定した場合だけ補正する。文脈補足にはファイルと行番号を付ける。

### 決定論的な視覚証跡

`#ocrx_read`は、補正済みMarkdown、Markdown表、OCR単語BoundingBox、文脈根拠を返す。スキャンPDFは1-basedのページ範囲`1-3,5`で処理数を限定できる。

### 安全な自己修復

`#ocrx_heal`は`<asset>.ocr.md`を生成する。画像内に候補となるPIIまたは秘密情報を検出した場合は、元画像を変えず`.redacted.*`のコピーを別途生成する。PDFはサイドカーだけを生成し、元PDFを上書きしない。処理後は検証スキャンを再実行する。

## Agent Tools

| Tool | 入力 | 結果 |
| --- | --- | --- |
| `ocrx_read` | `path`、任意で`pages` | 補正済みMarkdown、表、リポジトリ文脈 |
| `ocrx_scan` | `paths`、任意で`pages`、`expectTexts` | `OCR-001`〜`OCR-007`のX-RAY `ScanResult` |
| `ocrx_heal` | `paths`、`sidecar`、`redactPii` | サイドカー、赤塗りコピー、検証スキャン |
| `ocrx_glossary` | `action: build` | 差分更新ファイル数と登録用語数 |

外部agent向けに、同じ4ツールを公開するローカルstdio MCPサーバーも登録される。

## 診断ルール

| コード | 重大度 | 条件 | 修復 |
| --- | --- | --- | --- |
| `OCR-001` | Warning | 文字化け候補 | 単語とBoundingBoxを報告 |
| `OCR-002` | Info | `.ocr.md`サイドカーがない | サイドカーを生成 |
| `OCR-003` | Error | メール、APIキー、パスワード候補 | 別名の赤塗りコピーを生成 |
| `OCR-004` | Error | 期待文字列がない | 不足文字列を報告 |
| `OCR-005` | Warning | リポジトリ辞書と一意に一致 | サイドカーへ補正語を反映 |
| `OCR-006` | Info | 識別子の定義がない | 未解決識別子を報告 |
| `OCR-007` | Warning | 表セルが推定列へ整列しない | 行とMarkdown表を報告 |

## コマンドと設定

- `OCR-X-RAY: Scan Active Image or PDF`
- `OCR-X-RAY: Scan Workspace Visual Assets`
- `OCR-X-RAY: Rebuild Repository Glossary`
- `OCR-X-RAY: Create Sidecar and Safe Redaction Copy`

| 設定 | 既定値 | 用途 |
| --- | --- | --- |
| `ocrXray.binaryPath` | 空 | 独自のWindows native binary |
| `ocrXray.autoScanOnSave` | `false` | 画像・PDF変更時の自動スキャン |
| `ocrXray.maxPdfPagesOnSave` | `10` | 保存時に読むPDFページ数の上限 |

## プライバシーと制限

- OCRは`Windows.Media.Ocr`と`Windows.Data.Pdf`でローカル実行する。
- 画像、PDF、OCR、辞書の内容は外部へ送信しない。
- v0.1はWindows x64だけを対象とする。使用言語がWindowsへ導入されている必要がある。
- `Windows.Media.Ocr`は信頼度を公開しないため、`OCR-001`は文字化けの決定論的ヒューリスティクスを使い、架空の確率値は出さない。
- PII検出は候補検出であり、完全性を保証しない。生成した赤塗りコピーを公開前に確認する。
- PDF修復はサイドカー生成だけで、元PDFを上書き・赤塗りしない。
- クリップボード画像読取とWindows以外のnative OCRはv0.1に含まれない。

## 単体CLI

```powershell
ocr-xray scan docs/screen.png --root .
ocr-xray read specs/scanned.pdf --root . --pages 1-3
ocr-xray heal docs/error.png --root .
ocr-xray glossary --root .
```

## AI-IN-THE-LOOP PACK

OCR-X-RAYは、AI agentが扱うコード以外の成果物を検証する[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)の画像・スキャンPDF担当として構成する。

## ライセンス

Apache License 2.0.
