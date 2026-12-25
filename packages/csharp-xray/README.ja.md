[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.csharp-xray-analyzer.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.txt)

# CSHARP-X-RAY

C#、ASP.NET Core、EF Core、Blazor、IISを編集する開発者とAIエージェント向けに、コンパイル後の実行時不具合をRoslyn意味解析で検出する。

検出結果はVS Codeの問題パネル、CLI、MCP、NuGet、SARIFから受け取れる。Task型、リソース所有権、DI登録、実行スコープをRoslynで判定し、自動修正は再走査とプロジェクトのコンパイル検証を通った変更だけへ限定する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## クイックスタート

1. `ext install ShunsukeF.csharp-xray-analyzer` でインストールする。
2. `.cs`、`.csproj`、`web.config`を開く。
3. **CSHARP-X-RAY: Scan Active File** を実行し、**問題**とQuick Fixを確認する。
4. プロジェクト単位のDI検査は **CSHARP-X-RAY: Scan Project** を実行する。
5. 変更行だけを検査する場合は **CSHARP-X-RAY: Verify Git Change** を実行する。

## 検査ルール

| ルール | 重大度 | 検出内容 | 自動修正 |
| --- | --- | --- | --- |
| `CS-001` | Error | `Task`・`ValueTask`をRoslynで確認した同期待機 | 認識した待機を`await`へ変換し、包含メソッドまたはMinimal APIラムダを`async`へ変更 |
| `CS-002` | Warning | EF Coreで`ToList`等の後に`Where`、`OrderBy`、`Count`を実行 | 修正案のみ |
| `CS-003` | Error | SingletonファクトリからScoped `DbContext`を直接解決 | 修正案のみ |
| `CS-004` | Warning | `new HttpClient()` | `IHttpClientFactory`を示す |
| `CS-005` | Error | 補間文字列を`FromSqlRaw`・`ExecuteSqlRaw`へ直接渡す | EF CoreのInterpolated APIへ変換 |
| `CS-006` | Warning | 所有するConnection・Stream等の解放漏れ | 所有権が逃げず、既に破棄していない場合だけ`using`を追加 |
| `CS-007` | Warning | EF Core非同期呼出しへのCancellationToken伝播漏れ | 既存tokenを渡す |
| `CS-008` | Warning | `.csproj`のNullable無効化、`#pragma`による警告抑止 | `.csproj`は有効化。ソースの抑止は手動修正 |
| `CS-009` | Warning | 精度未指定の`decimal`プロパティ | 修正案のみ |
| `CS-010` | Warning | 参照系Minimal APIで`AsNoTracking()`がない | 認識したクエリへ挿入 |
| `CS-011` | Warning | 同じメソッド・ローカル関数・ラムダで明示トランザクションなしに`SaveChangesAsync()`を複数回実行 | 修正案のみ |
| `CS-012` | Error | `FindAsync(id, cancellationToken)`のオーバーロード曖昧性 | キー値をobject配列で渡す |
| `CS-013` | Error | `MapGet`で複合DTOにバインド情報がない | `[AsParameters]`または`[FromQuery]`を示す |
| `CS-014` | Error | 更新系Minimal APIの認可宣言漏れ | 認可意図を機械的に確定できないため修正案のみ |
| `CS-015` | Error | 例外本文・StackTraceをHTTP応答へ返す | 汎用Problemへ置換 |
| `CS-016` | Error | IIS実行ディレクトリに依存する相対ファイル書込み | Temp・ContentRoot・AppDataを機械的に選べないため修正案のみ |
| `CS-017` | Warning | プロセス内の可変staticコレクション | Cache・Scoped・永続化へ移す案を示す |
| `CS-018` | Warning | IIS in-process指定漏れ、明示的`UseKestrel()` | 修正案のみ |
| `CS-019` | Error | SingletonがScoped・Transientへ依存 | プロジェクト走査で依存型を示す |
| `CS-020` | Error | 登録済みサービス・Minimal API引数の未登録依存 | 未登録型を示す |
| `CS-021` | Error | コンストラクタ注入の循環依存 | 循環経路を示す |

## 修復ガードと再走査

修復処理は決定論的な編集集合を作り、ファイル末尾側から適用する。書込み後に再走査し、新しいエラーが生じた場合は元のバイト列へ戻す。`.csproj`が見つかる場合は修復前後の`dotnet build --no-restore`も比較し、コンパイラエラーが増えれば取り消す。

UTF-8ではないファイルは書き換えない。`async`への昇格は、検証済みの修復が`await`を挿入した場合だけ行う。認可と出力先の判断は、修正案として残す。

## プロジェクト走査

`.cs`、`.csproj`、`web.config`を再帰走査する。`bin`、`obj`、`.git`、`.vs`、`node_modules`、`Migrations`などは除外する。

Roslynがgeneric登録、型推論登録、拡張メソッド内登録を抽出し、通常コンストラクタ、Primary Constructor、Minimal API引数と照合する。endpointごとのラムダは独立したトランザクション・所有権スコープとして扱う。

## VS Codeコマンド

- `CSHARP-X-RAY: Scan Active File`
- `CSHARP-X-RAY: Scan Project`
- `CSHARP-X-RAY: Apply Safe Repairs`
- `CSHARP-X-RAY: Copy AI Report`
- `CSHARP-X-RAY: Save AI Report`
- `CSHARP-X-RAY: Save SARIF Report`
- `CSHARP-X-RAY: Copy MCP Configuration`
- `CSHARP-X-RAY: Verify Git Change`

保存時走査は既定で有効である。Quick Fixは決定論的なソースパッチがある検出だけへ表示する。

## CLI

```powershell
csharp-xray scan .\src
csharp-xray repair .\src\OrderEndpoints.cs
csharp-xray scan-project .\src --json .\project-report.json --fail-on-error
csharp-xray verify-change . --base-ref origin/main --format sarif --json .\csharp-xray.sarif --fail-on-error
csharp-xray inspect-structure .\src\OrderEndpoints.cs
csharp-xray diff .\before.json .\after.json --fail-on-regressed
```

## MCPツール

- `csx_scan`
- `csx_repair`
- `csx_scan_project`
- `csx_inspect_structure`
- `csx_diff_scans`
- `csx_verify_change`

**Copy MCP Configuration**でローカルstdio MCPサーバーの設定を取得できる。標準出力にはJSON-RPC応答だけを出す。NuGet版は次のコマンドで起動する。

```powershell
dnx CSharpXray.Roslyn@0.2.0 --yes mcp
```

## NuGetとCI

IDEとビルドへアナライザーを導入する。

```powershell
dotnet add package CSharpXray.Analyzers --version 0.2.0
```

変更行だけをSARIFでGitHub Code Scanningへ送る。

```yaml
- run: csharp-xray verify-change . --base-ref origin/main --format sarif --json csharp-xray.sarif
- uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: csharp-xray.sarif
```

## 設定

| 設定 | 既定値 | 目的 |
| --- | --- | --- |
| `csharpXray.autoScanOnSave` | `true` | C#・プロジェクトファイルの保存時走査 |
| `csharpXray.maxBytes` | `4194304` | 1ファイルの上限バイト数 |
| `csharpXray.maxFiles` | `1000` | プロジェクト走査ファイル数の上限 |

## 安全性と制約

- 通常走査はローカルで実行する。修復時だけ最寄りの`.csproj`に対して`dotnet build --no-restore`を実行する。
- 実行時設定、DBプロバイダの変換結果、デプロイ権限、実際の並列挙動は静的解析では証明しない。
- DI解析はRoslynの構文・意味情報と保守的fallbackを使う。実行時のMicrosoft.Extensions.DependencyInjection検証の代替ではない。
- VS Code `^1.102.0` が必要で、信頼されていないワークスペースでは有効化しない。
- 静的検査はコンパイル、テスト、プロバイダ結合試験、セキュリティレビュー、本番監視の代替ではない。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)でX-ray拡張をまとめて導入できる。不具合報告と機能要望は[GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)へ起票する。
