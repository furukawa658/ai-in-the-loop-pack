[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.think-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.think-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](../../LICENSE)

# THINK-X-RAY

> **新規導入:** `ShunsukeF.shintoghi`をインストールする。THINK-X-RAY、Shintoghi、ContextTrim、Hyogiを1つの拡張機能へまとめている。単独版は既存利用者向け互換リリースとして残す。5つのMCPツール名とローカル`.xray`トレース契約は変更しない。

**思考と編集ループの迷走を、AIコーディングエージェント自身が検知するための拡張機能である。**

THINK-X-RAY は、タスクのアンカー、反証可能な仮説、ファイル保存、ターミナル失敗、チェックポイントをローカルへ時系列で記録する。その履歴から `THINK-001` 〜 `THINK-006` を決定論的に判定し、VS Code の問題パネル、ステータスバー、MCP ツールへ同じ結果を返す。

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) の一つである。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.think-xray)
- [English README](README.md)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack/tree/main/packages/think-xray)

## エージェント向け Quick Start

1. `ShunsukeF.think-xray` をインストールし、ローカルMCPサーバーを承認する。
2. 編集前に `thinkx_anchor` でゴール、タスク種別、変更許可パス、不変条件を固定する。
3. 不具合修正前に `thinkx_hypothesize` で仮説、検証コマンド、代替案を登録する。
4. 失敗が連続した場合、または5ファイル以上を編集した場合に `thinkx_scan` を実行する。
5. `thinkx_checkpoint` へ確認済みの進捗と残リスクを記録する。

## 検出ルール

| ルール | 状態 | 判定内容 |
| --- | --- | --- |
| `THINK-001` | 往復編集ループ | 近接する行の保存履歴が A → B → A と同じ内容へ戻る。 |
| `THINK-002` | トンネル視野 | 同じ正規化エラーシグネチャでコマンドが3回連続して失敗する。 |
| `THINK-003` | スコープ逸脱 | 直近3回の編集がアンカーの変更許可パス外にある。 |
| `THINK-004` | 盲目編集 | コマンド失敗直後、対象ファイルの読取記録なしで編集する。 |
| `THINK-005` | コンテキスト霧散 | チェックポイントなしで8回以上編集する。 |
| `THINK-006` | 早すぎる抽象化 | `fix` タスク中に抽象化を示す新規ファイルが作成される。 |

認知状態は `HEALTHY`、`DRIFTING`、`LOOPING`、`STUCK` の4段階である。診断はVS Codeの問題パネルとステータスバーへ表示する。

## MCPツール

| ツール | 役割 |
| --- | --- |
| `thinkx_anchor` | ゴール、タスク種別、変更許可パス、不変条件を固定する。 |
| `thinkx_hypothesize` | 反証可能な原因仮説、検証コマンド、代替案を登録する。 |
| `thinkx_record_event` | 編集・実行イベントを記録し、最新スキャンを返す。 |
| `thinkx_scan` | 決定論的なX-RAYレポートと認知状態を返す。 |
| `thinkx_checkpoint` | 確認済み進捗、棄却した仮説、残リスクを保存する。 |

## CLI

```bash
think-xray scan /path/to/workspace
think-xray heal /path/to/workspace
```

## 設定

| 設定 | 既定値 | 作用 |
| --- | --- | --- |
| `thinkXray.enabled` | `true` | workspace単位で診断とトレース保存を有効にする。 |
| `thinkXray.autoCapture` | `true` | ファイル保存とターミナル実行結果を自動記録する。 |

## データと制約

- トレースはworkspace内の `.xray/think-xray.sqlite` だけへ保存する。
- 相対ファイルパス、行範囲、内容ハッシュ、コマンド、正規化したエラー要約、アンカー、仮説、チェックポイントを保存する。
- トレース、内容、コマンドをネットワークサービスへ送信しない。
- 変更したコード本文ではなくハッシュを保存する。
- token、password、secret、API key、Bearer形式の一般的な値は保存前に伏字化する。パターン判定はsecret検出器の完全な代替ではない。機密を含むterminalでは `thinkXray.autoCapture` を無効にする。
- `.xray/` をworkspaceの `.gitignore` へ追加し、ローカル台帳をGitへコミットしない。
- `hadPriorRead` はVS Codeのファイルを開いたこと、アクティブにしたこと、選択したことを基にした観測値である。ファイルを理解した保証ではない。
- ターメナル自動収集はVS Code Shell Integrationに依存する。利用できない場合は `thinkx_record_event` で明示記録できる。
- `THINK-006` は警戒情報であり、抽象化を自動変更・禁止しない。

## 要件

- VS Code `1.102.0` 以降。
- 信頼済みworkspace。未信頼workspaceでは利用できない。
- ターミナル自動収集にはVS Code Shell Integrationが必要である。

## ライセンス

Apache-2.0。
