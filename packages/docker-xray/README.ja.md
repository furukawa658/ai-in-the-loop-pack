[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.docker-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.docker-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# DOCKER-X-RAY

`docker build`を実行する前にDockerfileを検査する拡張である。ビルドの途中で失敗する問題と、同じDockerfileから後日違うイメージができる問題を、ビルド前に報告する。

- **固定漏れ**: タグなしまたは`latest`のベースイメージ、digestのないタグ、バージョン指定のないapt・apk・pip・npmグローバルインストール。
- **ビルドコンテキストにないCOPY/ADDの参照元**: 存在しないパス、大文字小文字の不一致、コンテキスト外のパス、`.dockerignore`で除外されたファイル。
- **マルチステージ参照の不整合**: `FROM`、`COPY --from`、`RUN --mount`での綴り誤り、後方参照、自己参照、範囲外の番号、ステージ名の重複。

ファイルを読むだけで、Dockerの起動、レジストリへの接続、Dockerfileの書換えは行わない。結果はVS Codeの問題パネル、CLI、AIエージェント向けのローカルMCPサーバーで取得できる。

## クイックスタート

1. `ext install ShunsukeF.docker-xray`でインストールする。
2. `Dockerfile`、`Dockerfile.*`、`*.Dockerfile`、`Containerfile`のいずれかを開く。
3. **DOCKER-X-RAY: Scan Active Dockerfile**または**DOCKER-X-RAY: Scan Workspace**を実行し、問題パネルを確認する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## 検出ルール

| ルール | 重大度 | 検出対象 |
| --- | --- | --- |
| `DOCKERX-000` | Error | `FROM`がない、最初の`FROM`より前に`ARG`以外の命令がある、heredocが閉じていない、`COPY`/`ADD`にコピー先がない |
| `DOCKERX-PIN-001` | Warning | タグなしまたは`latest`のベースイメージ・`COPY --from`のイメージ |
| `DOCKERX-PIN-002` | Info | タグだけで固定し、digestがないイメージ |
| `DOCKERX-PIN-003` | Info | 既定値のない`ARG`で決まるベースイメージ |
| `DOCKERX-PIN-004` | Warning | バージョン指定のない`apt-get`/`apt install`、`apk add`、`pip install`、`npm install -g` |
| `DOCKERX-COPY-001` | Error | ビルドコンテキストに一致するものがない`COPY`/`ADD`の参照元（大文字小文字の不一致を含む） |
| `DOCKERX-COPY-002` | Error | ビルドコンテキストの外を指す参照元 |
| `DOCKERX-COPY-003` | Error | 実在するが`.dockerignore`または`<Dockerfile>.dockerignore`で除外される参照元 |
| `DOCKERX-STAGE-001` | Error / Warning | `COPY --from`・`RUN --mount=from=`が、後で定義されるステージ、ビルド中のステージ、範囲外の番号、未定義の名前（ビルダーはイメージとして取得を試みる）を指す |
| `DOCKERX-STAGE-002` | Error | 後で定義されるステージを使う`FROM` |
| `DOCKERX-STAGE-003` | Error | 使用済みのステージ名 |

各検出結果には、ステージ、ソース位置、根拠、修正の手がかり、レビュー区分が付く。命令の直前のコメント行に`# dockerx-ignore <ルールID>`と書くと、その命令に限ってルールを抑止できる。

## ビルドコンテキスト

ビルドコンテキストの既定値は、Dockerfileがあるディレクトリである。`docker build -f docker/api.Dockerfile .`のように別のコンテキストでビルドする場合は、そのディレクトリを`contextPath`（MCP）または`--context`（CLI）で指定する。指定しないと、COPYの検出結果は実際のビルドと一致しない。

## 対象外

- 自動修復は行わない。正しいdigest、パッケージのバージョン、パスはDockerfileだけでは決まらないため、報告して停止する。
- Dockerデーモンの操作、イメージの脆弱性スキャン、Compose、ベースイメージの選定は扱わない。
- `COPY`の参照元に含まれる`ENV`/`ARG`の値、heredocのスクリプト本体、`sh -c "..."`の文字列、`ONBUILD`、`--build-context`で渡す名前付きコンテキストは評価しない。`$`を含む参照元と参照先は検査しない。
- 検出結果が0件でも、ビルドの成功は保証しない。

## VS Code

- `DOCKER-X-RAY: Scan Active Dockerfile`
- `DOCKER-X-RAY: Scan Workspace`
- `DOCKER-X-RAY: Copy AI Report`
- `DOCKER-X-RAY: Copy MCP Configuration`

| 設定 | 既定値 | 用途 |
| --- | --- | --- |
| `dockerXray.autoScanOnSave` | `true` | Dockerfileの保存後に検査する |
| `dockerXray.maxBytes` | `1048576` | これを超えるサイズのDockerfileを拒否する |
| `dockerXray.maxFiles` | `50` | ワークスペース検査で扱うDockerfileの上限 |

ワークスペース検査では`.git`、`node_modules`、`vendor`、`dist`、`build`、`out`、`target`、`bin`、`obj`、仮想環境のディレクトリを除外する。

## MCP

対応するVS CodeクライアントへローカルのstdioMCPサーバーを登録する。

| ツール | 用途 |
| --- | --- |
| `dockerx_scan` | Dockerfileを1件検査する。引数は`filePath`と、任意の`contextPath`、`workspaceRoot`、`maxBytes` |
| `dockerx_scan_workspace` | ワークスペース内のDockerfileを探して検査する |
| `dockerx_diff_scans` | 保存した2つのレポートを解消・残存・回帰に分類する |
| `dockerx_explain_rule` | ルールの理由、修正方針、修復の境界を返す |

サーバーが読むのは、開いているワークスペースフォルダー内のDockerfile、ビルドコンテキスト、レポートだけである。範囲外の要求は`DOCKERX_BOUNDARY`で失敗する。

エージェントは根拠に基づいてDockerfileを修正する。バージョンとdigestは推測せず、レジストリまたはロックファイルから取得する。修正後は`dockerx_scan`を再実行し、`dockerx_diff_scans`で前後を比較する。

## CLI

```text
docker-xray scan <Dockerfile|directory> [--context <dir>] [--workspace <root>] [--format json|sarif] [--json <report.json>] [--fail-on-error]
docker-xray diff <before.json> <after.json> [--fail-on-regressed]
docker-xray explain <rule-id>
```

## ライセンス

Apache-2.0
