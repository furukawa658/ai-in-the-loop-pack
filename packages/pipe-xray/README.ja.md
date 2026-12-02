# PIPE-X-RAY

[English version](README.md)

PIPE-X-RAYはGitHub Actionsをread-onlyでscanし、workflow、job、step、dependency、matrix、environment、outputを安定した構造IDへ変換して、CLIとstdio MCPで返す。

## 検出対象

- 不正な`needs`参照とworkflow DAG cycle。
- commit SHAへ固定されていないthird-party action。
- workflow/jobの`write-all` permission。
- 存在しないlocal action・reusable workflow。
- cache key欠落とdependency入力から導出されないkey。
- `timeout-minutes`未指定job。

## VS Codeコマンド

- `PIPE-X-RAY: Scan Active Workflow`
- `PIPE-X-RAY: Scan Workspace`
- `PIPE-X-RAY: Copy AI Report`
- `PIPE-X-RAY: Save AI Report`

findingはVS Code Problemsへ表示する。workflow保存時のscanとstdio MCP server公開をlocalだけで行い、GitHub Actionsの実行・通信は行わない。

## CLI

```powershell
node dist/cli.cjs scan .\.github\workflows\ci.yml --workspace .
node dist/cli.cjs diff .\before.json .\after.json
```

MCP toolは`pipex_scan`、`pipex_scan_workspace`、`pipex_diff_scans`。

## 安全性

local static analysisだけを実行する。workflow実行、GitHub Actionsへの通信、secret解決、YAML変更、provider移行は行わない。不正・過大YAMLは元fileを変更せず拒否する。

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0。
