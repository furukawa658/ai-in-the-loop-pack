# AI-IN-THE-LOOP PACK

[![Visual Studio Marketplace Version](https://img.shields.io/visual-studio-marketplace/v/ShunsukeF.ai-in-the-loop-pack?style=flat-square&label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/ShunsukeF.ai-in-the-loop-pack?style=flat-square)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/github/license/furukawa658/ai-in-the-loop-pack?style=flat-square)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

[English version](README.md)

**AIが生成・編集した成果物の確認作業を、手作業だけに任せない。** AI-IN-THE-LOOP PACKは、スライド、表計算、文書、CI/CDワークフローを静的解析し、検出結果を構造化して、根拠を確認できる修正へつなげるVS Code拡張機能パックである。

## このパックで解決する課題

AIエージェントは、`.pptx`、`.xlsx`、`.csv`、`.docx`、Markdown、GitHub Actionsのファイルを短時間で作成できる。しかし、スライド要素の重なり、表計算の数式不備、OpenXMLの不整合、文書間リンクの欠落、過剰なCI権限など、目視では発見しにくい不具合が混入することがある。

このパックは、生成と確定的な検証を次のループでつなぐ。

```text
AIエージェントがファイルを生成・編集する
                  |
                  v
X-rayがファイルをスキャン -> VS Codeの「問題」表示と構造化レポート
                  |
                  v
AIエージェントが対象を限定した修正を適用する
                  |
                  v
X-rayが再スキャンし、解消・残存・回帰を分類する
```

## 収録拡張機能（v0.4.0）

このパックをインストールすると、次の公開済みX-ray拡張機能がまとめて導入される。

| 拡張機能 | 対象形式 | 検出・修正する内容 |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `.pptx` | レイアウトのはみ出し、重なり、ずれ、安全余白の不備を検出する。限定されたジオメトリ修正を、元に戻せる形で提供する。 |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `.xlsx`、`.csv` | 数式エラー、参照切れ、循環参照、セル結合リスク、文字切れを検出する。元ファイルを変更せずスキャンする。 |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.md`、`.docx` | 文書構造、リンク切れ、表、リレーション、箇条書き番号、OpenXMLの安全境界を確認する。 |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions `.yml`、`.yaml` | ワークフローを実行せず、依存関係、固定漏れ、権限、パス、キャッシュ、タイムアウトのリスクを静的解析する。 |

## 主な機能

- **MCP対応:** すべての拡張機能がstdio MCPサーバーを公開し、対応するAIエージェントが構造化された検出結果を修正作業に利用できる。
- **CLI・CI/CD連携:** コマンドラインでスキャンを実行し、自動ワークフローへ検査を組み込める。
- **VS Codeネイティブ統合:** 拡張機能コマンド、自動スキャン設定、問題パネル、AI向けレポートをVS Codeから利用できる。
- **安全な既定動作:** スキャンは読み取り専用である。対応する修復操作は対象を限定し、適用内容を確認して元に戻せる範囲に制約している。

## インストール

1. VS Codeを起動する。
2. WindowsまたはLinuxでは `Ctrl+P`、macOSでは `Cmd+P` を押す。
3. 次のコマンドを貼り付け、Enterキーを押す。

```text
ext install ShunsukeF.ai-in-the-loop-pack
```

インストール後は、対象ファイルを開くか、各拡張機能のスキャンコマンドを実行する。CLIオプション、MCP設定、検出ルール、拡張機能別の設定は、上記の各Marketplaceページを参照する。

## フィードバック

不具合や機能要望は、[GitHubリポジトリ](https://github.com/furukawa658/ai-in-the-loop-pack/issues)へ起票する。
