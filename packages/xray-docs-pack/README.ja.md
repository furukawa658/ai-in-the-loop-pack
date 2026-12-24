[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-docs-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-docs-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# X-RAY Docs Pack

**Markdown、MDX、DOCX、Mermaid、draw.io、SVG文書を作成・検証するAI agent向け。**

文書構造と図表を扱うX-RAYツールを1回で導入する。AI agentは本文を検査し、図表ブロックと文書の証跡を関連付け、決定論的な修復だけを適用できる。

## クイックスタート

1. `ShunsukeF.xray-docs-pack` をVS Codeへ導入し、MCPサーバーを承認する。
2. 文書または図表を開く。
3. AI agentへ検査、許可された修復、再スキャン、差分確認を依頼する。

```text
技術文書とMermaid図を検査し、原文の意図を保ったまま
決定論的な指摘だけを修復して、人間確認が必要な項目を根拠付きで返す。
```

## 収録拡張

| 拡張 | 入力 | AI agentの主用途 |
| --- | --- | --- |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.docx`, Markdown | 構造診断、根拠抽出、引継ぎ |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | `.mdx` | MDX診断と限定修復 |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | Mermaid, draw.io, SVG, Markdown | 図表生成、検査、修復、差分 |

## 文書向けPackの利点

DOC-X-RAYとDIAGRAM-X-RAYは、MermaidブロックのターゲットID、内容ハッシュ、原文範囲、見出し文脈を共有する。この組合せを文書向けの導入単位にまとめ、Officeや言語別スキャナーを不要な利用者へ導入させない。

- [English README](README.md)
- [Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0。
