# AGENT GUARD PACK

AGENT GUARD PACKは、AIコーディングエージェントが同じ失敗を繰り返すのを止めるための4つのVS Code拡張機能をまとめて導入する。

| 拡張機能 | 役割 |
| :--- | :--- |
| THINK-X-RAY | 編集・実行・仮説・チェックポイントを記録し、A-B-Aの編集往復、同じ失敗の3回連続、作業範囲の逸脱、読まずに行う編集を検出する。 |
| ContextTrim | コマンド出力を圧縮してエージェントへ渡し、同じコマンドが同じGit差分のまま3回失敗すると実行を止める。 |
| Shintoghi | AIが書いたコードの構造上の問題を、広がる前に検査する。 |
| Hyogi | 行き詰まったときに `convene_ai_council` で複数モデルの評議を開き、独立した意見を集める。 |

## 連携の流れ

1. THINK-X-RAYまたはContextTrimが、エージェントが同じ失敗を繰り返していることを検出する。
2. 検出結果（`THINK-002`）または遮断メッセージが、再試行をやめ、Hyogiが使える場合は `convene_ai_council` を呼ぶようエージェントへ案内する。
3. Hyogiが独立した意見を返し、エージェントは別の進め方を選ぶ。

各拡張機能は互いに依存せず、単独でも動く。連携は検出結果や遮断メッセージの文面による案内だけで行う。

## 作業範囲の指定

ContextTrimの `contexttrim_task` とTHINK-X-RAYの `thinkx_anchor` は、どちらも目的と許可パスを受け取るが、使い方が異なる。

- `contexttrim_task` はセッション中だけ保持し、ツール結果に目的と受入条件を添えて、許可パス外の操作をその場で警告する。
- `thinkx_anchor` は `.xray/think-xray.sqlite` に保存し、作業種別や不変条件も使って、編集履歴から範囲の逸脱や過剰な構造追加を後から検出する。

両方を入れている場合は、作業の開始時に同じ目的と許可パスを両方へ渡す。

## 指示ファイルの設定

Hyogiの `hyogi.initRules` とContextTrimの `inazumaPwsh.setupAgentInstructions` は、どちらも `.github/copilot-instructions.md` に書き込む。それぞれ別のマーカーで囲んだ範囲だけを追加・更新するため、両方を実行しても互いの記述を上書きしない。

## ライセンス

Apache-2.0
