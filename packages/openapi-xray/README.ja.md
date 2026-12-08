[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# OPENAPI-X-RAY

OpenAPI 3.1のYAML・JSON仕様書を生成、編集、レビューするAIエージェントと開発者向けの検査拡張である。仕様構造、分割参照、バックエンドとの契約、localhostで動作するAPI応答を決定論的なreportへ変換し、VS Code、CLI、MCPから使える。

利用者が拡張を導入してMCP利用を承認した後、AIエージェントが契約をscanし、明示された限定修正だけを適用して再scanする。解消できないfindingは人の確認へ渡す。

## クイックスタート

1. `ext install ShunsukeF.openapi-xray`でインストールする。すべての検査toolが必要な場合は[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)をインストールする。
2. OpenAPI 3.1のYAMLまたはJSONをVS Codeで開く。
3. **OPENAPI-X-RAY: Scan Active Specification**を実行し、問題パネルを確認する。
4. 明示された限定修正だけを**OPENAPI-X-RAY: Apply Bounded Repairs**で適用し、再scanする。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## 検出ルール

| rule | 入力 | 検出内容 | 自動修復 |
| --- | --- | --- | --- |
| `OAPI-000` | YAML・JSON 1件 | parse failure、OpenAPI 3.1.x以外のversion | rangeが一意なversion headerだけを編集する |
| `OAPI-001`〜`OAPI-012` | OpenAPI 3.1仕様書 | `operationId`欠落・重複、local `$ref`破損、型と制約の矛盾、旧`nullable`、孤児`required`、path parameter不一致、error/security定義、strict object方針、example型ずれ、循環参照 | rangeが重複しない限定編集だけ。曖昧なfindingは人が確認する |
| `OAPI-009` | snapshot JSONと現仕様 | operation、schema、property、required fieldの削除 | sourceを変更しない。復元または破壊的変更の承認が必要 |
| `OAPI-013` | 分割OpenAPI project | 外部file欠落、JSON Pointer不正、project root外参照、file間循環 | 読み取り専用 |
| `OAPI-014` | OpenAPIとC#・TypeScript route | route欠落、未記載route、path parameter名ずれ | 読み取り専用 |
| `OAPI-015` | OpenAPIとC# DTO・TypeScript model | property欠落、型ずれ、required/optionalずれ、nullableずれ | 読み取り専用 |
| `OAPI-016` | localhostで動作中のAPI | 未定義status、5xx、必須response property欠落、JSON Schema型ずれ | 既定はGETの読み取り専用probe |

parserがsource offsetを記録し、editはfile末尾から適用する。修復後は再scanし、error件数が増えた場合は元のbyte列へ戻す。YAML全体を再serializeしないため、既存commentと無関係なkey順は保持する。

## VS Code

- `OPENAPI-X-RAY: Scan Active Specification`
- `OPENAPI-X-RAY: Scan Workspace`
- `OPENAPI-X-RAY: Apply Bounded Repairs`
- `OPENAPI-X-RAY: Copy MCP Configuration`

OpenAPIらしいYAML、JSON、JSONCを保存すると既定でscanする。`openapiXray.autoScanOnSave`で停止できる。

## MCP tool

- `openapi_scan`
- `openapi_heal`
- `openapi_scan_project`
- `openapi_check_drift`
- `openapi_probe`
- `openapi_slice`

対応するVS Code環境ではlocal stdio MCP serverを自動登録する。`openapi_probe`のbase URLは`localhost`、`127.0.0.1`、`::1`だけを許可する。既定はGETで、非GETは`safeMethodsOnly: false`を明示した場合だけ送信する。`authHeader`はrequest時にmemory上で使い、reportへ書き込まない。

## CLI

```powershell
node dist/cli.cjs scan .\openapi.yaml
node dist/cli.cjs heal .\openapi.yaml --passes 3
node dist/cli.cjs scan-project .\openapi.yaml
node dist/cli.cjs check-drift .\openapi.yaml .\src
node dist/cli.cjs check-schema .\openapi.yaml .\src
node dist/cli.cjs probe .\openapi.yaml http://localhost:5000
node dist/cli.cjs slice .\openapi.yaml /api/orders --out .\openapi-orders.yaml
node dist/cli.cjs snapshot .\openapi.yaml .\openapi.snapshot.json
node dist/cli.cjs scan .\openapi.yaml --snapshot .\openapi.snapshot.json
```

## context slicing

`openapi_slice`は指定path prefixを起点に、local `#/components/...`参照を再帰的にたどり、必要なcomponentだけを含む自己完結OpenAPI 3.1 YAMLを生成する。削減率は入力によって変わり、性能を保証する値ではない。

## 安全性と制限

- parse、静的検査、repair、slice、snapshotはlocal fileに対して実行する。
- runtime probeは利用者が明示的に実行し、loopback hostに限定する。汎用の外部HTTP clientではない。
- 非GET request、認証、redirect、server state変更は呼出し側が明示的に許可する。authorization値はreportへ入れない。
- JSON Schema validator、compilerの型解決、実API試験、security reviewの代替にはならない。
- C#とTypeScriptの契約抽出は一般的なroute、record/class、interface/type patternを対象とする。動的に生成するrouteや特殊な型にはproject固有のparserが必要である。
- 自動修復は重複rangeを除外し、回帰scanへ通った編集だけを残す。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)へ同梱する。生成code、文書、Office file、PDF、diagram、test、CI workflowの検査toolと一緒に導入できる。
