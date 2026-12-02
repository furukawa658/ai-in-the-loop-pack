# DOC-X-RAY

[English version](README.md)

DOC-X-RAY v0.1は、元fileを変更せずMarkdownとDOCX構造をscanする。document、block、section、paragraph、table、header、footer、image、relationshipの安定IDをCLIとstdio MCPで返す。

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
