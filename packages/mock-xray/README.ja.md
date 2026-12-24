# MOCK-X-RAY

[![VS Marketplace](https://img.shields.io/visual-studio-marketplace/v/ShunsukeF.mock-xray?style=flat-square&label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray)
[![Zero-LLM Deterministic](https://img.shields.io/badge/Zero--LLM-Deterministic-10b981?style=flat-square)](https://github.com/furukawa658/ai-in-the-loop-pack)
[![MCP Ready](https://img.shields.io/badge/MCP-Ready-00d2ff?style=flat-square)](https://github.com/furukawa658/ai-in-the-loop-pack)

English: [README.md](README.md)

**AIが生成する「正常系だけのテストデータ」をなくす、決定論的なエッジケース・フィクスチャ＆モック生成器**

**OpenAPI 3.x**・**Zod**・**C# DTO** から、境界値・サロゲートペア・日本語機種依存文字（CP932）・タイムゾーン境界・NULLストームを網羅した **JSON / SQLite フィクスチャ** と **ローカル契約検証付きfixtureサーバー** を、LLM呼び出しなし・乱数なしで生成します。

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) の構成ツールです。

## 解決する課題

AIエージェント（GitHub Copilot、Claude Code など）にモックAPIやフィクスチャを作らせると、`「山田太郎」`、`100`、`2026-01-01T00:00:00Z` のような無難な正常データばかりが出力されます。本番障害の原因になりやすい次の入力が漏れます。

- **数値境界・オーバーフロー**: `0`、`-1`、`maxLength + 1`、`Int32.MaxValue`、浮動小数点誤差（`0.1 + 0.2`）
- **サロゲートペア・ZWJ結合絵文字**: `"𠮷野家"`、`"𩸽"`、`"👨‍👩‍👧‍👦"` による UTF-16 の長さと UTF-8 バイト数の不整合
- **日本語機種依存文字（CP932）**: `"㈱"`、`"髙"`、`"﨑"`、`"①"`、波ダッシュ `"〜"`（`U+301C`）と全角チルダ `"～"`（`U+FF5E`）の混在
- **日時・タイムゾーン境界**: JST `+09:00` の深夜0時台の日付またぎ、うるう年（`02-29`）、`DateTime.MinValue`
- **NULLストーム・キー欠損**: 明示的な `null` と任意・必須キーの欠損（Zod の `.optional()` と `.nullable()` の混同、C# の `NullReferenceException`）

MOCK-X-RAY はスキーマを静的に解析し、Git の差分で追跡できるテストベクタを数ミリ秒で展開します。

## 主な機能

1. **OpenAPI / C# DTO / Zod の統一パーサ**: `[Required]`・`[StringLength]`・`[Range]`・`decimal(18,2)`・Nullable参照型、OpenAPI 3.1 の `allOf` / `$ref`、Zod の `.min().max().int().nullish()` を抽出します。
2. **決定論的エッジケース展開（`MOCK-001`〜`MOCK-010`）**: 乱数シードを使わず、`happy` / `boundary` / `evil` / `null-storm` の各プロファイルで常に同じ出力を得ます。
3. **`node:sqlite` 実テーブル出力**: `NOT NULL` 制約付きの `.sqlite` を生成し、DB制約で弾かれた行を `_mock_xray_cases` に記録します。制約を通過する行は EF Core 結合テストへ投入できます。
4. **正常系偏重の監査と非破壊修復（`scan` / `heal`）**: 既存の `*.fixtures.json` を `MOCK-AUDIT-001`〜`008` で監査し、**エッジ網羅スコア（0〜100）** を算出します。既存データを壊さず不足ケースだけを追記します。
5. **決定論的な契約検証付きfixtureサーバー（`serve`）**: リクエストごとに次を指定できます。
   - `X-Mock-Profile: happy | boundary | evil | null-storm | all`
   - `X-Mock-Case: surrogate_pair_kanji`（特定ケースを返却）
   - `?__mode=single`、`?__case=<id>`、`?__validate=strict`（制約違反を `422` で拒否）
   - 遅延や障害は、このサーバーの前段に[ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge)を配置して注入します。
6. **本文を保存しない契約トレースと再生**: メソッド・パス・状態・MOCK-X-RAYの選択情報・本文ハッシュ・OpenAPI応答違反を保持し、GETトレースの状態と本文ハッシュを再比較します。リクエスト本文と応答本文は保存せず、POST本文の再生は提供しません。

## VS Code 拡張機能

- `*.fixtures.json` を開いたとき・保存したときに診断を表示します（`MOCK-AUDIT-001`〜`008`）。期待項目は `mockXray.schemaPaths` のスキーマから導出します。
- コマンド: **MOCK-X-RAY: Scan Active Fixture**、**Heal Active Fixture**、**Copy MCP Server Configuration**
- GitHub Copilot Chat 向けに MCP サーバーを自動登録します。

| 設定 | 既定値 | 説明 |
| :--- | :--- | :--- |
| `mockXray.schemaPaths` | `[]` | OpenAPI JSON、Zod の TypeScript、C# DTO のファイルまたはディレクトリ。相対パスはワークスペースルート基準です。 |
| `mockXray.autoScanOnSave` | `true` | 開いたときと保存時にフィクスチャを監査します。 |

## エッジケース生成ルール

| ルールID | 対象型 | 決定論的ペイロード例 | 検出するバグ |
| :--- | :--- | :--- | :--- |
| **MOCK-001** | `int`, `long` | `0`, `-1`, `min - 1`, `min`, `max`, `max + 1`, `2147483647`, `9007199254740991` | `<` と `<=` の境界ミス、Int32桁あふれ、JS精度落ち |
| **MOCK-002** | `decimal`, `number` | `0.00`, `0.0001`, `0.1 + 0.2`, `-0.01`, `9999999999.99` | 端数処理のズレ、SQLite `REAL` と C# `decimal` の変換 |
| **MOCK-003** | `string`（長さ） | `""`, `"   "`, `maxLength`, `maxLength + 1` | `IsNullOrWhiteSpace` 漏れ、DBカラム長の切り捨て |
| **MOCK-004** | `string`（Unicode） | `"𠮷野家 𩸽定食 𠮟る"`, `"👨‍👩‍👧‍👦👍🏽🇯🇵"` | サロゲートペアの `Substring` 破壊 |
| **MOCK-005** | `string`（日本語） | `"㈱テスト髙橋﨑山①㍉㍑"`, `"10:00〜18:00 / 10:00～18:00"` | Shift-JIS / CP932 の文字化け、CSV崩れ |
| **MOCK-006** | `string`（制御文字） | `"\r\n"`, `"\t"`, `"\u0000"`, XSS・SQLプローブ | CSV/TSV区切りの崩壊、PostgreSQL の NULLバイト拒否 |
| **MOCK-007** | `DateTime`, ISO | `2026-03-01T00:30:00+09:00`, `2024-02-29`, `0001-01-01T00:00:00Z` | UTC/JST の日付またぎ、`DateTime.MinValue` |
| **MOCK-008** | `nullable`, `optional` | 明示的 `null`、任意キー欠損、必須キー欠損、`null-storm` | C# `NullReferenceException`、Zod `.optional()` / `.nullable()` |
| **MOCK-009** | `Array`, `List<T>` | `[]`, 1件, `maxItems + 1` 件, `[item, null, item]` | `.First()` 例外、ページネーション最終ページ境界 |
| **MOCK-010** | `Enum`, `Guid` | 未定義Enum（`99999`）, `00000000-0000-0000-0000-000000000000`, 大文字UUID | `Enum.IsDefined` 漏れ、`Guid.Empty` のすり抜け |

## CLI と MCP

CLI は `dist/cli.cjs`（`mock-xray`）として同梱されます。クローンから使う場合は `npm run build --workspace mock-xray` の後に `node packages/mock-xray/dist/cli.cjs <コマンド>` を実行します。

```bash
# 決定論的な JSON フィクスチャと SQLite DB を生成
mock-xray generate --schema ./src/Dtos --out ./fixtures --sqlite ./edge.sqlite --profile all

# 既存フィクスチャの正常系偏重を監査
mock-xray scan ./tests/fixtures --schema ./src/Dtos --fail-on-warning

# 不足エッジケースを非破壊で追記
mock-xray heal ./tests/fixtures/OrderDto.fixtures.json --schema ./src/Dtos

# スナップショットと比較
mock-xray diff --schema ./src/Dtos --snapshot ./.mock-xray-snapshot.json --fail-on-regressed

# Playwright やフロントエンドE2E用のfixtureサーバーを起動
mock-xray serve --schema ./src/Dtos --port 4010 --profile boundary
# 確定的障害を加える場合はChaosForgeを前段へ配置

# 本文を保存しないトレースの取得と再生
curl http://127.0.0.1:4010/__mock__/trace
curl -X POST http://127.0.0.1:4010/__mock__/trace/replay -H "Content-Type: application/json" -d '{}'
```

`--schema` にOpenAPI JSONを含めると、応答の型・必須項目・enum・最小値・最大値の違反をトレースへ記録します。

### MCP ツール（`mock-xray --mcp`）

- `generate_edge_fixtures`: スキーマから境界値 JSON / SQLite DB を生成
- `audit_test_data`: 既存フィクスチャのスコア（0〜100）算出と不足観点の指摘
- `heal_test_fixtures`: 既存レコードを上書きせず不足エッジケースを追記
- `start_edge_mock_server` / `stop_edge_mock_server`: プロセス内fixtureサーバーの起動・停止。障害注入はChaosForgeが担当
- `get_edge_mock_trace` / `clear_edge_mock_trace`: 本文を保存しない契約証跡の取得・削除
- `export_edge_mock_trace`: 指定したファイルへ契約証跡を1行1件のJSONLで出力
- `replay_edge_mock_trace`: GETトレースを再生し、状態・MOCK-X-RAYヘッダー・本文ハッシュの不一致を報告

## ライセンス

Apache-2.0 © Shunsuke F
