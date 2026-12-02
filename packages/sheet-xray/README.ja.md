# SHEET-X-RAY

[English version](README.md)

SHEET-X-RAYは、`.xlsx`とCSVをread-onlyでscanし、workbook、sheet、row、cellの安定IDと数式・レイアウト上の異常を、CLIおよびstdio MCPで返す。

## 検出対象

- `#REF!`、`#VALUE!`、`#DIV/0!`、`#N/A`などの数式error。
- 数式から参照する存在しないsheet。
- 静的に検出できるcircular reference。
- merged range内のcontent collision。
- column widthから推定したcell text clipping。
- 指定時のXLSX hidden worksheet。

## VS Codeコマンド

- `SHEET-X-RAY: Scan Active Spreadsheet`
- `SHEET-X-RAY: Scan Workspace`
- `SHEET-X-RAY: Copy AI Report`
- `SHEET-X-RAY: Save AI Report`

scan結果はVS Code Problemsへ表示する。extensionは保存後のXLSX・CSV変更を自動scanし、local stdio MCP serverを認識し、settingでhidden worksheetの対象可否を切り替えられる。

## CLI

```powershell
node dist/cli.cjs scan .\book.xlsx --include-hidden
node dist/cli.cjs scan .\data.csv --delimiter ","
node dist/cli.cjs diff .\before.json .\after.json
```

MCP tool:

- `sheetx_scan`
- `sheetx_scan_workspace`
- `sheetx_diff_scans`

## 安全性

scanは元fileを変更しない。数式再計算、external connection、macro実行、valueやstyleの変更も行わない。CSV parsingはlocalで実行し、明示的なdelimiter overrideを受け付ける。

text clippingは文字幅とcolumn metadataからの推定であり、Excelとの描画完全一致は保証しない。

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0。
