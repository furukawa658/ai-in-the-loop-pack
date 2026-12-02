# リリースゲート

## Gate 1: Local

- 共有URLの設計要件が文書化されている。
- 対象と非対象がREADMEへ明記されている。
- `npm ci`、build、check、testが成功する。
- PPTX fixture scanで対象ファイルhashが変化しない。
- 期待する異常codeが検出される。

## Gate 2: VSIX

- `@vscode/vsce package` が成功する。
- VSIXに指定アイコン、LICENSE、README、extension、core bundleだけが含まれる。
- `.xray/`、test fixture、秘密情報、session dataが含まれない。
- `package.json`のrepository、publisher、version、engineが一貫する。

## Gate 3: Extension Host

- trusted workspaceで拡張が起動する。
- Scan Active PPTX commandが動作する。
- Problemsへfile URI付き診断が出る。
- Copy AI ReportがScanResult JSONを返す。
- MCP providerからscan toolが認識される。

## Gate 4: GitHub

- GitHub Actions CIが成功する。
- 変更は作業ブランチからPRでレビューする。
- GitHub ReleaseとVSIX artifactが一致する。

## Gate 5: Marketplace

- `VSCE_PAT`はGitHub Actions Secretだけから供給する。
- 公開はtagまたは承認済みworkflow_dispatchから実行する。
- 失敗時は既存versionを上書きせず、原因を修正してversionを上げる。
- Marketplace installationとMCP起動を公開後に再確認する。

## 停止条件

- PPTX fixtureのhashがscanで変化した場合。
- パッケージから想定外ファイルを検出した場合。
- MCPのstdoutへログや非JSONが混ざった場合。
- GitHub ReleaseとMarketplaceのversionが不一致の場合。
- 未確認のPPTX書換えがv0.1へ混入した場合。
