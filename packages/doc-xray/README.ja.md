[![VS Marketplace](https://img.shields.io/visual-studio-marketplace/v/ShunsukeF.doc-xray?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/ShunsukeF.doc-xray)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# DOC-X-RAY

VS Code利用者とAIエージェントは、見出し、リンク、表、relationship、元textを書き換えずMarkdownとDOCXの構造を検証する必要がある。

DOC-X-RAYは読み取り専用でスキャンし、document、block、section、paragraph、table、header、footer、image、relationshipの安定した根拠をVS Code、CLI、MCPへ返す。

## クイックスタート

1. インストールする: `ext install ShunsukeF.doc-xray`。
2. VS CodeでMarkdownまたは`.docx`を開く。
3. **DOC-X-RAY: Scan Active Document** を実行し、**問題**を確認する。元資料の変更後は保存済みレポートを比較する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## 検出対象

- heading levelのjump。
- 明示IDまたは生成IDの重複。
- 存在しないlocal anchor link。
- GFM tableのdelimiterおよびrow column count不一致。
- DOCXのbroken relationshipとinvalid numbering reference。
- 各findingのsource identityとline evidence。

code fence、external link、未対応document formatはMarkdown構造として解析しない。

## VS Codeコマンド

- `DOC-X-RAY: Scan Active Document`
- `DOC-X-RAY: Scan Workspace`
- `DOC-X-RAY: Copy AI Report`
- `DOC-X-RAY: Save AI Report`

findingはVS Code Problemsへ表示する。extensionは保存後のMarkdown・DOCXをscanし、local stdio MCP serverを自動認識する。

## CLI

```powershell
node dist/cli.cjs scan .\guide.md
node dist/cli.cjs scan .\guide.md --max-bytes 5242880
node dist/cli.cjs diff .\before.json .\after.json
```

MCP toolは`docx_scan`、`docx_scan_workspace`、`docx_diff_scans`。

## 安全性

scanはread-onlyである。Markdownの書換え、DOCX変更、semantic推定、browser描画、text変更は行わない。byte、entry、展開size、entityの設定上限を超えた入力は信頼済みparse前に拒否する。

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0。
