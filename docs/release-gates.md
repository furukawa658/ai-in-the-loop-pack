# リリースゲート

## Gate 1: Local

- 共有URLの設計要件が文書化されている。
- 対象と非対象がREADMEへ明記されている。
- `npm ci`、build、check、testが成功する。
- PPTX fixture scanで対象ファイルhashが変化しない。
- 期待する異常codeが検出される。
- 不正・stale Patchはsource bytesを変更しない。
- Patchの新規error・検証失敗でsnapshot bytesへ完全復元する。

## Gate 2: VSIX

- `@vscode/vsce package` が成功する。
- VSIXに指定アイコン、LICENSE、README、extension、core bundleだけが含まれる。
- `.xray/`、`.slidex/`、test fixture、秘密情報、session dataが含まれない。
- `package.json`のrepository、publisher、version、engineが一貫する。

## Gate 3: Extension Host

- trusted workspaceで拡張が起動する。
- Scan Active PPTX commandが動作する。
- Problemsへfile URI付き診断が出る。
- Copy AI ReportがScanResult JSONを返す。
- MCP providerからscan、patch、rollback、bounded heal toolが認識される。
- Safe-margin Patchのpreview、確認、cancel、apply後Problems更新を確認する。
- 適用後のCLI/MCP rollbackが元hashを復元する。

## Gate 4: GitHub

- GitHub Actions CIが成功する。
- 変更は作業ブランチからPRでレビューする。
- GitHub ReleaseとVSIX artifactが一致する。

## Gate 5: Marketplace

- PYTHON-X-RAYは`python-v<version>`で単体releaseとMarketplace publishを先に行う。
- `ShunsukeF.python-xray`のMarketplace listingでversion、README、icon、5 MCP toolを確認する。
- 単体listingが取得可能になってから、Pack `0.14.0`以上のreleaseを行う。
- Packの`extensionPack`に`ShunsukeF.python-xray`が含まれ、READMEがPython-X-RAYを説明していることを確認する。
- `VSCE_PAT`はGitHub Actions Secretだけから供給する。
- 公開はtagまたは承認済みworkflow_dispatchから実行する。
- 失敗時は既存versionを上書きせず、原因を修正してversionを上げる。
- Marketplace installationとMCP起動を公開後に再確認する。

## 停止条件

- PPTX fixtureのhashがscanで変化した場合。
- パッケージから想定外ファイルを検出した場合。
- MCPのstdoutへログや非JSONが混ざった場合。
- GitHub ReleaseとMarketplaceのversionが不一致の場合。
- allowlist外のPPTX書換えが候補へ混入した場合。
- snapshot・restore・再scanのいずれかが失敗した場合。
