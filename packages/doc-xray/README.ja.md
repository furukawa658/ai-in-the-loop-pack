# DOC-X-RAY

[English version](README.md)

DOC-X-RAY v0.1は、元fileを変更せずMarkdown構造をscanする。document・blockの安定IDをCLIとstdio MCPで返す。

## 検出対象

- heading levelのjump。
- 明示IDまたは生成IDの重複。
- 存在しないlocal anchor link。
- GFM tableのdelimiterおよびrow column count不一致。
- 各findingのsource identityとline evidence。

code fence、external link、未対応document formatはMarkdown構造として解析しない。

## Interface

```powershell
node dist/cli.cjs scan .\guide.md
node dist/cli.cjs scan .\guide.md --max-bytes 5242880
node dist/cli.cjs diff .\before.json .\after.json
```

MCP toolは`docx_scan`、`docx_scan_workspace`、`docx_diff_scans`。

## 安全性

scanはread-onlyである。Markdownの書換え、semantic推定、browser描画、text変更は行わない。設定上限を超える入力はparse前に拒否する。

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0。
