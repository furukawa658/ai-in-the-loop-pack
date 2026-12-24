[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-office-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-office-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# X-RAY Office Pack

**PowerPoint、Excel、Word、PDF、OCR成果物をVS Codeで作成・確認・修復するAI agent向け。**

5つのX-RAY拡張を1回で導入する。AI agentは対象ファイルに応じたスキャナーを選び、決定論的で機械判読可能な検査結果を処理する。

## クイックスタート

1. `ShunsukeF.xray-office-pack` をVS Codeへ導入し、MCPサーバーを承認する。
2. 対応文書を開く、または生成する。
3. AI agentへスキャン、許可された修復、再スキャン、差分確認を依頼する。

```text
対象のPowerPointを対応するX-RAYツールで検査し、許可された修復だけを適用する。
再スキャンして差分を比較し、未解決項目は根拠付きで返す。
```

## 収録拡張

| 拡張 | 入力 | AI agentの主用途 |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `.pptx` | プレゼンテーションの検査、修復、差分、ロールバック |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `.xlsx`, `.csv` | 表計算と表形式データの診断 |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.docx`, Markdown | 文書構造の検査と根拠抽出 |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | `.pdf` | PDF診断と限定修復 |
| [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) | 画像、スキャンPDF | OCR読取、検査、用語集、安全なサイドカー作成 |

## 導入単位

Office成果物を繰り返し扱う場合はこのPackを使う。1形式だけが必要なら対象拡張を個別導入する。コード、図表、API、CI、UIも扱う場合は[AI-IN-THE-LOOP Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)を使う。

- [English README](README.md)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0。
