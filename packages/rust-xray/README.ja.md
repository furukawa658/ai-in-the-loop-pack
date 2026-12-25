[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.rust-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# RUST-X-RAY

**Rustソースを生成・編集するAIエージェント向け。**

RUST-X-RAYは、`syn`を使うRust製ASTエンジンで`RUST-001`から`RUST-016`を検出し、短い決定論的なJSONへまとめる。エージェントは自動修復できない事項で停止し、修復候補がある診断だけへ`TextEdit`を適用して再スキャンする。Clippyの代替ではなく併用する拡張であり、Clippyの広いlintと、RUST-X-RAYの機械可読なレポートと限定修復を組み合わせる。

人間が拡張機能をインストールしてMCPサーバーを承認し、その後はAIエージェントが`#rust_scan`、`#rust_heal`、stdio MCP、CLIを主に利用する。

## エージェント向け導入

1. Windows x64、Linux x64/arm64、macOS arm64/x64版VS Codeへ`ShunsukeF.rust-xray`をインストールし、MCPサーバーを承認する。
2. エージェントにRustファイルまたはワークスペースを`#rust_scan`で検査させる。
3. レポートへ含まれる安全な修復だけを`#rust_heal`で適用し、再スキャンする。

```text
#rust_scan で ./src を検査し、レポートに修復候補がある項目だけを適用して、最後に再スキャンしてください。
```

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray)
- [English README](README.md)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## 導入前後

導入前は、AIエージェントが長いコンパイラ出力やClippy出力を解釈し、`.unwrap()`、借用エラー逃避のclone、非同期内のブロッキングI/O、FFI境界のパニックを繰り返す余地がある。

導入後は、ルールID、行位置、修正根拠、限定されたパッチ入力だけを受け取る。修復コマンドは候補が付いた診断だけを変更し、変更後のスキャン結果も返す。

## 検出範囲

| 範囲 | 主な対象 |
| --- | --- |
| `RUST-001`〜`RUST-004` | 本番unwrap、未実装マクロ、結果の破棄、直接添字アクセス |
| `RUST-005`〜`RUST-008` | clone逃避、ループ内割当て、値渡し引数、`Arc<Mutex<T>>` |
| `RUST-009`〜`RUST-012` | 非同期内ブロッキングI/Oとsleep、await越しMutexGuard、未await Future |
| `RUST-013`〜`RUST-015` | 根拠のないunsafe、FFIパニック経路、ハードコード機密値 |
| `RUST-016` | 理由を記載していないlint抑制 |

`#[cfg(test)]`、テスト関数、`tests/`配下は本番限定ルールから除外する。行単位では`// rust-xray:ignore RUST-001`またはカンマ区切りの複数指定を使える。

## 修復の境界

- 修復候補は重複・範囲重なり・UTF-8境界を確認し、後方オフセットから適用する。
- `.unwrap()`から`?`への変換は、囲む関数が`Result`を返し、受信式が結果値と推定できる場合だけ候補になる。
- Tokioへの変換は、`Cargo.toml`にtokio依存がある場合だけ候補になる。
- `rustXray.addMissingDeps`は既定で無効である。明示した場合だけ、検出箇所に必要な`fs`、`time`機能を追加できる。
- unsafe、FFIパニック、添字、所有権シグネチャ、未実装マクロは診断だけを返す。

## CLI

```powershell
rust-xray scan ./src --fail-on-error
rust-xray heal ./src --rules RUST-001,RUST-009
rust-xray scan ./src --add-missing-deps
```

VS Code拡張はProblems診断、Quick Fix、MCPツール、Language Model Toolsも提供する。Cargo.tomlへの書き換えは、設定または引数で明示した場合だけ行う。

## 設定

| 設定 | 既定値 | 目的 |
| --- | --- | --- |
| `rustXray.autoScanOnSave` | `true` | 保存したRustファイルを検査する |
| `rustXray.addMissingDeps` | `false` | 修復時に最小限のTokio依存追加を許可する |
| `rustXray.binaryPath` | `""` | 別のネイティブ検査バイナリを使う |

## 前提と制限

- 0.2.0はWindows x64、Linux x64（musl）、Linux arm64（musl）、macOS arm64、macOS x64向けのOS別VSIXを公開する。Marketplaceが現在のVS Code対象向け版を選ぶ。
- Rust文法が壊れている場合、`syn`によるパース前には診断を返せない。
- 検出ルール数と自動修復可能件数は同じではない。`suggestedPatches`がない診断は、ソース再生成または人間確認が必要である。
- Rustソースは同梱実行ファイルでローカル処理する。拡張機能にネットワーククライアントやテレメトリ送信経路はない。

## ライセンス

Apache License 2.0.
