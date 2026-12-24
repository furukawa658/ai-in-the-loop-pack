[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.zod-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/packages/zod-xray/LICENSE.txt)

# ZOD-X-RAY: AI agent向けZodスキーマガードレール

TypeScriptのZodスキーマを生成・編集するAI agent向けの拡張である。人間もVS Code Problems、Quick Fix、コマンドから同じ結果を確認できる。決定論的な診断と修復候補に加え、JSON Schemaプレビュー、境界値生成、LLMプロバイダ向け変換、依存スライスを提供する。

[English README](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/packages/zod-xray/README.md)

## クイックスタート

1. `ext install ShunsukeF.zod-xray`を実行し、信頼済みワークスペースを開く。
2. `zod`をimportするTypeScriptまたはTSXを開き、**ZOD-X-RAY: Scan Active Document**を実行する。
3. ProblemsとQuick Fixを確認する。AI agentは`zod_scan`、`zod_heal`、`zod_preview`、`zod_fuzz`、`zod_compile_llm_schema`、`zod_slice`を直接呼び出せる。

## 検出ルール

ZOD-001はJSON Schema非対応型、ZOD-002は未知キー方針の未指定、ZOD-003はJSON nullの扱い、ZOD-004は制約矛盾、ZOD-005は型の二重管理、ZOD-006は再帰型不足、ZOD-007はLLM説明不足、ZOD-008はStrict Mode互換性と推論順、ZOD-009はZod v4のdefault連鎖、ZOD-010はcoerce booleanのリスク、ZOD-011はループ内parseを検出する。

## 安全性と制限

解析はローカルで実行する。MCPはワークスペース外のパスを拒否し、修復はソースをレビュー用に返すだけでファイルを書き換えない。VS CodeのQuick Fixと修復コマンドだけが明示的に編集する。動的構文、未解決参照、カスタムバリデータは推測せず対象外とする。

問い合わせ: [GitHub Issues](https://github.com/furukawa658/vscode-chat-tools/issues)。ライセンス: MIT。
