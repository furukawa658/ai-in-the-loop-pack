[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# DOC-X-RAY

**AIエージェント向け。**

AIエージェントへMarkdown・DOCXの構造、block、relationship、番号、link、header、footer、imageの確定的evidenceを返すMCP scannerである。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostにすぎず、主な操作者はmachine-readable reportを消費するAIエージェントである。

## エージェント向けクイックスタート

1. `ShunsukeF.doc-xray`をインストールし、MCP server利用を承認する。
2. AIエージェントへ登録済みlocal stdio MCP serverを検出させる。
3. 対象をscanし、`targetHash`と安定block IDを保持する。
4. `docx_read_slice`で必要なMarkdown見出し配下またはDOCX blockだけを読み取る。
5. 意図が必要なfindingは`docx_handoff`で人間へ判断を渡し、承認済みsource側の修正後に再scanとdiffを実行する。

指示例:

> 対象をscanし、`docx_read_slice`で選択blockだけを読む。曖昧なfindingは`docx_handoff`の判断票で停止し、未実装のDOCX書換えを主張せず、再scan後のreportを比較する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## AI向けである理由

AIエージェントはdocument、blockの安定ID、位置、rule evidenceを利用する。textの書換えやDOCX archiveの変更は行わない。未対応format、size上限、archive制限に達した場合は意味を推測せず停止する。

## AIエージェント向け機能

- heading level jump、空heading、明示・生成heading ID重複を検出する。
- local anchor切れ、relative link切れ、GFM table delimiter不正、row column count不一致を検出する。
- language未指定のcode fenceを検出し、曖昧な修正へreview dispositionを付与する。
- Markdown内Mermaidへ共有diagram target ID、content hash、source範囲、直前headingを付与し、DIAGRAM-X-RAYの指摘と直接相関させる。
- 安定IDでMarkdown見出し配下またはDOCX blockだけを読み取り、hash lock、文字数・block数上限、Unicode安全な切詰め、参照解決を適用する。
- 曖昧なfindingを、人間の判断質問、選択肢、対象block、source側のagent instructionを含むhandoff packetへ変換する。
- DOCXのrelationship、numbering、header、footer、image、section、table、paragraphを検査する。
- 信頼済みparse前にsize等の上限超過を拒否し、安定したline・source evidenceを返す。

## エージェントの入力と出力

- 入力: Markdown, `.docx`。
- tool: `docx_scan`, `docx_scan_workspace`, `docx_read_slice`, `docx_handoff`, `docx_diff_scans`。
- 出力: 構造化finding、範囲限定slice、人間判断票、検証diff。
- 検証: 修正前reportを保存し、承認済みsource側の操作後に再scanしてreportを比較する。

## CLI代替

AIが動かす自動処理では、build済みまたは拡張機能内のCLIも利用できる。machine-readable JSONを、scan、修正、再scan、diffの同じloopへ渡す。

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs slice <target> --block <block-id> --max-chars 24000 --max-blocks 200 --resolve-references
node dist/cli.cjs handoff <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

人間判断が残る場合、`handoff`は終了コード`1`を返す。MCP toolを正規interfaceとし、CLIも同じJSON契約を返す。

## 安全境界

- scanとstatic analysisはlocalで実行する。
- read-only scanは元成果物を変更しない。
- slice読取は最新の安定block IDを使い、古い`expectedTargetHash`を拒否できる。
- handoff packetはsource意図を質問するが、documentを変更せず判断も推測しない。
- 未対応、曖昧、古いreport、範囲外、未検証の変更では停止する。
- 構造意図を推測できない場合は、元documentまたはgeneratorで再生成または修正する。

## ライセンス

Apache License 2.0。
