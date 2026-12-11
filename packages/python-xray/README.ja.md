[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# PYTHON-X-RAY

**VS CodeでPythonを生成・編集・検証するAI agent向けである。**

PYTHON-X-RAYは、Python projectの構造、symbol変更の影響、`PY-001`から`PY-008`の診断、安全な複数round修復をAI agentへ提供する。例外握りつぶし、import循環の隠蔽、型検証回避、mutable default、I/O境界、async blocking、ORM/resource lifecycle、AI編集の文脈を壊すfile肥大化を対象にする。

人間はextensionのinstallとMCP利用承認を行う。以後の主な操作者は、Copilot Chat tool、stdio MCP、CLIを使うAI agentである。

## Agent quick start

1. `ext install ShunsukeF.python-xray`を実行するか、[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)をinstallする。
2. 複数のPython fileを読む前に`pythonx_map`を呼ぶ。
3. 既存function/classを変更する前に`pythonx_impact`を呼ぶ。
4. 新しいmoduleを作る前に`pythonx_scaffold`でpreviewする。
5. 変更を確定する前に`pythonx_heal`と`pythonx_scan`を順に実行する。

```text
workspaceへpythonx_mapを実行する。対象symbolではpythonx_impactを使い、変更後にpythonx_healを実行する。source再生成または人間確認が必要なPY-* findingは停止して報告する。
```

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [SourceとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## Before / After

変更前は、AI agentが多数のPython fileを読み、callerやtestを確認せずsymbolを変更し、失敗を消すために`except: pass`、`# type: ignore`、function内import、不完全な置換を残すことがある。

変更後は、`pythonx_map`で構造を絞り、`pythonx_impact`でcallerとpytest targetを確認し、`pythonx_scan`でsource位置とevidenceを取得し、`pythonx_heal`が検証済みpatchだけを適用する。安全性を証明できないfindingはblockerとして残す。

## Agent tool

| Tool | Phase | Input | Result |
| --- | --- | --- | --- |
| `pythonx_map` | 読取前 | workspaceまたはpackage path | signature、framework、God file、circular importをcompactに返す |
| `pythonx_impact` | 変更前 | symbol、任意のfile、depth | 定義、推移的caller、pytest file |
| `pythonx_scaffold` | 作成時 | kind、name | async/framework規約を反映したpreview-only code |
| `pythonx_scan` | 変更後 | Python fileまたはworkspace | `PY-001`から`PY-008`のX-RAY `ScanResult` |
| `pythonx_heal` | scan後 | Python fileまたはworkspace | 複数round、before/after、rollback、残存blocker |

stdio MCP serverとCopilot Chat toolは同じ5機能を提供する。reportにはrule ID、source位置、evidence、review disposition、修復可の場合のbounded TextEditを含める。

## Rule一覧

| Rule | 検出対象 | 自動修復 |
| --- | --- | --- |
| `PY-001` | exception握りつぶし、`NotImplementedError`、TODO/FIXME | なし。実装を完了する |
| `PY-002` | cycleを隠すfunction内import | なし。module graphとともに報告する |
| `PY-003` | `# type: ignore`、`Any`、強制cast | なし。元のcontract mismatchを解消する |
| `PY-004` | mutable default、Pydantic v1記法 | 初回releaseで意味変更を伴う置換を行わない |
| `PY-005` | encoding欠落、HTTP timeout policy欠落 | callが一意ならUTF-8を挿入。timeout値は確認対象 |
| `PY-006` | async内のblocking sleep、同期HTTP、同期file I/O | `time.sleep`から`asyncio.sleep`と不足importを段階修復。その他は確認対象 |
| `PY-007` | session lifecycle、loop内ORM lazy-load | 診断のみ |
| `PY-008` | 400行超file、50行超function/method | warningのみ |

`# python-xray:ignore PY-005`のようにline単位でfindingを抑制できる。ignoreは報告を変えるだけで、修復を許可するものではない。

## Self-healingの境界

各roundはin-memory snapshotを保存し、non-overlapping patchをsource offsetの降順で適用する。再scanで修復不能な新errorまたはerror増加があればsnapshotへ戻す。`time.sleep`置換直後の`asyncio` import欠落は、次のroundで安全に処理できるためrollback対象にしない。

初回releaseでは、`items=[]`を`items=None`へ無条件で置換しない。bodyでの利用方法まで証明できないためである。HTTP timeoutも固定値を推測して挿入せず、project policyが必要なfindingとして返す。

## VS Code

Problems diagnostics、save時scan、安全なQuick Fix、report copy、MCP auto-registrationを提供する。

- `PYTHON-X-RAY: Scan Active File`
- `PYTHON-X-RAY: Scan Workspace`
- `PYTHON-X-RAY: Apply Safe Repairs to Active File`
- `PYTHON-X-RAY: Apply Safe Repairs to Workspace`
- `PYTHON-X-RAY: Copy AI Report`
- `PYTHON-X-RAY: Copy MCP Configuration`

## CLI

```powershell
python-xray map .
python-xray impact parse_order
python-xray scaffold model OrderInvoice
python-xray scan . --fail-on-error
python-xray heal . --max-rounds 3 --report .\python-xray-report.md
```

`scaffold --write`は明示承認したfile作成時だけ使う。既定はpreview-onlyである。

## 要件と制約

- VS Code `1.102.0`以降
- scanはJavaScriptとLezer Python grammarで実行する。今回実装したscannerにPython interpreter、Ruff、Mypyは不要である
- common static importとsymbol callを解析する。dynamic dispatch、runtime生成symbol、未知のimport aliasは完全性を保証しない
- Python-X-RAYはparser、compiler、type checker、pytest、framework検証、security reviewを置き換えない
- workspace extensionとして提供し、untrusted workspaceでfileを変更しない
- source fileはlocalのbundled extensionで処理し、このreleaseにtelemetryまたはnetwork client pathはない

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)は、生成code、test、API、Office file、PDF、diagram、document、CI workflow向けtoolとPYTHON-X-RAYをまとめてinstallする。

## License

Apache License 2.0
