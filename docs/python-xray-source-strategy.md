# Python-X-RAY 方針原本

## 参照元

- 共有URL: https://gemini.google.com/share/22fd069582798ef93533090bf3868fd5?skid=e310b217-90ec-4015-a365-a92c265886d1
- 正規共有URL: https://share.gemini.google/umLDjDwdvuF7
- 取得日: 2026-12-11
- 生成情報: Hydrogen、作成 2026-12-11 02:04、公開 2026-12-11 02:15
- 保管方針: ユーザーとの設計会話に含まれる全論点、全ツール案、全ルール案、実装案、README案、タグ案、画像プロンプトを実装仕様の根拠として保持する

## 注意

Geminiの出力は設計入力であり、実装済みの事実、実測性能、Marketplace仕様、既存コードとの整合を保証しない。実装時は、実測、既存のX-RAY契約、公開仕様、テスト結果を優先する。

## 会話の要旨

### 1. 作る価値

ユーザーの初問は、Python-X-RAYをAI-in-the-loop用途で作る価値があるか、という内容だった。

回答では、Ruffやmypyの代替ではなく、AIがPythonを自律生成するときに起こる構造的・決定論的な実運用上の問題へ特化すれば価値が高いとした。PythonはAIが生成する頻度が高く、動的型付けとLLMの生成傾向により、構文や型が通っても後続編集・実行・本番運用で破綻する問題を残しやすいとの位置付けである。

Ruffやmypyは人間が書くコードの構文・型・スタイルを扱う。一方、AI agentは次のような問題を生む。

- 構文と型が通るが、実行時や本番環境で破綻する
- エラーを消すために例外を握りつぶす
- 関数内importで循環参照を隠す
- `Any`、`# type: ignore`、`cast()`で型検証を回避する
- 既存コードの意図や規約を読まず、似た実装を重複生成する
- 複数ファイルを丸読みしてトークンを浪費する
- テストを緑にするため、未実装や不完全な例外処理を残す

Python-X-RAYの存在意義は、これらをASTまたは同等の構造解析で検出し、AIが消費できる機械可読な診断、決定論的な修復候補、影響範囲、停止条件を返すこととされた。

### 2. 初期ルール案

最初の案では、次の8ルールが提示された。

| 初期ID | 対象 |
| --- | --- |
| `PY-001` | ミュータブルなデフォルト引数、dataclassの`default_factory`漏れ、Pydanticのデフォルト生成漏れ |
| `PY-002` | bare `except`、`except Exception: pass`、ログなしの例外握りつぶし |
| `PY-003` | `open()`のencoding欠落、`requests`/`httpx`のtimeout欠落 |
| `PY-004` | 古い記法、非推奨API、幻覚import、`typing.List`/`typing.Optional`、`datetime.utcnow()`、`os.path`と`pathlib`混在 |
| `PY-005` | 関数内importと循環参照の隠蔽 |
| `PY-006` | `async def`内の`time.sleep()`、同期HTTP、同期ファイルI/O |
| `PY-007` | ループ内のORM遅延ロード、セッションやファイルをcontext managerで閉じない処理 |
| `PY-008` | 1ファイル1000行級への肥大化、関数数、循環的複雑度、God script化 |

### 3. Packとしての勝ち筋

- Node/TypeScriptまたはRust/WASMだけで解析し、ユーザーのPython環境、仮想環境、ruff、mypyへ依存しない
- tree-sitter-pythonまたは軽量AST相当の構造解析により、単一ファイル診断とクロスファイル依存解析を行う
- Java-X-RAY、CSHARP-X-RAYにPythonを加え、主要な業務系バックエンド言語をそろえる
- AIの例外握りつぶし、関数内import逃げ、型回避、非同期ブロックなど、通常Linterでは警告または対象外になりやすい問題へ集中する
- 事後スキャンだけでなく、コード編集前、編集中、編集後の各段階でAI agentが利用するMCPツールを提供する

### 4. AI agent向けコンセプト

ユーザーが「完全にAI用で、コーディング時も助ける機能を追加したい」と指定した後、Python-X-RAYは人間向けLinterではなく「AI agentの外部脳と安全装置」として再定義された。

解くべきボトルネックは次の3点である。

1. コンテキスト収集の無駄: 関係ないファイルまで読み、コンテキストとトークンを浪費する
2. 設計と依存関係の把握漏れ: 関数シグネチャ、Pydanticモデル、モジュール方向、循環参照を知らずに編集する
3. テスト通過のための品質低下: 例外握りつぶし、関数内import、`Any`、`# type: ignore`、`cast()`、TODO、`NotImplementedError`を残す

人間向けの長い説明やスタイル警告ではなく、AIが次の操作を決めるための圧縮JSON、コンパクトテキスト、ファイルと行、ルールID、修復可否、適用可能なpatchを返す。

## 提案された5つのMCPツール

### `pythonx_map`

実装前にプロジェクト全体の骨格を圧縮して返す。

入力案:

- `rootDir`: workspaceまたはpackage root
- `targetSubdir`: 任意の対象subdirectory
- `includePrivate`: `_`付きsymbolを含めるか
- `format`: `compact`または`json`

出力案:

- file数、総行数、検出framework
- module pathとmodule名
- public class、function、method、async symbol
- 型annotationを含むsignature
- importとmodule依存graph
- 循環依存cycle
- entry point、FastAPI router、CLI command、pytest fixtureの候補
- 400行を超えるGod file

AIへの効果として、100ファイルを丸読みせず、編集対象と再利用可能modelを決めることが挙げられた。

### `pythonx_impact`

既存symbolの変更前に影響範囲を返す。

入力案:

- `rootDir`
- `symbol`: `UserService.create`、`parse_order`など
- `filePath`: 同名symbolを限定する任意値
- `maxDepth`: 1から5、既定2

出力案:

- 定義位置
- 直接callerと推移的caller
- callerのfile、line、function/method context
- callee関係
- `test_*.py`、`*_test.py`、`tests/`配下の関連test
- テスト実行候補コマンド

### `pythonx_scaffold`

既存project規約へ合わせたPython骨格を決定論的に返す。

入力案:

- `rootDir`
- `kind`: `service`、`router`、`model`、`repository`、`cli`、`test`
- `name`
- `targetPath`
- `dryRun`: 既定true

検出する規約案:

- FastAPI、Pydantic v2、SQLAlchemy、Typer、pytest
- async/syncの多数側
- loggerの流儀
- 例外class
- UTF-8明示
- timeout明示
- strict type

原案ではPydantic v2の`ConfigDict(strict=True, extra="forbid")`、`Field(default_factory=list)`、`Field(default_factory=lambda: datetime.now(timezone.utc))`を含むmodelを生成し、service、router、repository、CLI、testの骨格を提案した。

### `pythonx_scan`

Python fileまたはworkspaceをAI特有の問題でscanする。入出力はX-RAYの安定ID、rule ID、severity、source location、evidence、review disposition、repair eligibilityを含む。

入力案:

- `rootDir`
- `targetPath`

出力案:

- scanned file数
- error/warning/info件数
- diagnostic list
- AI向けcompact report
- 修復可能diagnosticだけがpatchを持つ

### `pythonx_heal`

複数ラウンドのrepairを実行する。

入力案:

- `rootDir`
- `targetPath`
- `maxRounds`: 1から5、既定3
- `dryRun`: 既定false

各roundで次を行う。

1. scanして修復候補を抽出する
2. 対象fileのsnapshotを取る
3. 禁止手以外の決定論的patchだけを適用する
4. 再scanする
5. resolved、persisted、regressedを比較する
6. regressionまたはerror増加ならsnapshotへrollbackする
7. 失敗したrule/locationを`forbiddenMoves`へ登録する
8. 最大roundまたは収束条件で停止する
9. compact reportと任意のMarkdown reportを返す

## 更新後のルール案

スキャン側を定義し直した案では、AIが自律実装で行う「ズル」と実運用上の地雷に焦点を合わせ、順番と説明を次の通り整理した。

| 最終案ID | 対象 | 原案の修復境界 |
| --- | --- | --- |
| `PY-001` | `except: pass`、`except Exception: pass`、`NotImplementedError`、TODOの放置 | blocker、手動実装必須 |
| `PY-002` | 循環依存を隠す関数・method内import | top-level移動候補と循環pathを提示。自動化は安全条件付き |
| `PY-003` | `typing.Any`の安易な多用、`# type: ignore`、強制`cast()` | blocker、具体型候補を提示 |
| `PY-004` | mutable default、dataclass/Pydantic default_factory漏れ、Pydantic v1記法 | 安全な構造変換だけ自動 |
| `PY-005` | text `open()`のencoding欠落、requests/httpxのtimeout欠落 | 安全なcall completionだけ自動 |
| `PY-006` | async関数内の`time.sleep()`、同期requests、同期I/O | `asyncio.sleep`等は依存importを含めて段階修復 |
| `PY-007` | ORM N+1、DB session/resource leak、`with`未使用 | diagnosticと責務単位の修正提案 |
| `PY-008` | 400行超file、50行超function、過度な循環的複雑度 | warningと分割候補 |

実装時の重要な補正:

- mutable defaultを`None`へ置換するだけでは、関数bodyの利用方法によって挙動が変わる。置換後に初期化文が必要な場合まで解析し、安全性を証明できないrepairは提示のみとする
- timeout値を固定で挿入するのはAPIごとのSLA、retry、connect/read timeoutを変える可能性がある。設定値がprojectに存在するか、入力だけで安全に補完できる場合へ限定する
- `Any`や`# type: ignore`の既存利用をすべて禁止するのではなく、新規導入、範囲、既存許容注釈を区別する
- 関数内importにはoptional dependency、lazy loading、起動最適化など正当な利用がある。循環参照回避か単なるlazy importかを無条件に区別しない
- `NotImplementedError`やTODOはabstract method、extension point、protocol、test fixtureでは正当な場合がある。scopeとsymbol roleを考慮する
- God fileの閾値はwarningであり、単なる行数で責務分割を自動適用しない

## 実装アーキテクチャ案

### Package構成

Gemini案で提示されたコア構成:

```text
packages/python-xray/
  package.json
  src/
    schema.ts
    ast.ts
    map.ts
    impact.ts
    scaffold.ts
    rules.ts
    heal.ts
    cli.ts
    mcp.ts
  tests/
    coding-assist.test.ts
    self-heal.test.ts
```

実際の統合では、既存repositoryの方式に合わせ、VS Code extensionも同じ`packages/python-xray`へ配置する。別の`packages/python-xray-vscode`へ分割するかは、既存Java/Rust/OpenAPI packageのbuild、package、test構成との一致を優先する。

### AST解析

Gemini案では次の2方式が示された。

- `web-tree-sitter`と`tree-sitter-python.wasm`によるゼロPython環境依存
- CLI単体でも即時実行できるよう、Python indent、signature、decorator、call、importを抽出する軽量parser

抽出modelの案:

```ts
interface PySymbol {
  name: string;
  kind: 'class' | 'function' | 'method' | 'async_function' | 'async_method' | 'constant';
  signature: string;
  line: number;
  endLine: number;
  decorators: string[];
  parentClass?: string;
}

interface PyImport {
  module: string;
  names: string[];
  line: number;
  isFunctionScoped: boolean;
}

interface PyModuleInfo {
  relPath: string;
  moduleName: string;
  lineCount: number;
  imports: PyImport[];
  symbols: PySymbol[];
  calls: Array<{ name: string; line: number; caller: string }>;
  frameworks: string[];
}
```

除外directory案:

```text
.git
.venv
venv
__pycache__
.mypy_cache
.pytest_cache
.ruff_cache
node_modules
dist
build
.eggs
```

### Map

module graphから内部importを解決し、depth-first searchでcycleを返す。公開symbolだけをcompact outputへ出し、private symbolは入力で切り替える。出力冒頭へfile数、framework、cycle、God fileを置く。

### Impact

symbol定義をfileとlineで集め、call graphをbreadth-firstでたどる。`maxDepth`までcallerを返し、callerのtest fileと対象module名に対応する`test_*.py`、`*_test.py`、`tests/`候補を返す。

注意点: 単なる短縮名一致では、同名methodや異なるmoduleのfunctionを誤って結合する。実装ではqualified name、import alias、class instance resolutionの制約をreportへ残す。

### Scaffold

project全体からasync/syncとframeworkを集計し、kind別templateを選ぶ。原案は書き込みを`dryRun: true`にしてcodeだけ返す。AI agentによる利用では、実ファイル書き込みを既定にせず、previewと明示的なwrite modeを分離する。

### Rules

diagnosticには最低限、次を持たせる。

- rule ID
- severity
- file
- line、column、endLine、endColumn
- message
- evidence
- fixability
- review disposition
- TextEdit候補
- remediation hint

行単位抑制案: `# python-xray:ignore PY-001`。複数rule IDはcomma-separatedで指定する。

### Self-heal

`runPythonSelfHealLoop`の原案は、roundごとのsnapshot、diff、rollback、forbidden moveを管理する。結果には次を含める。

- `converged`
- `totalApplied`
- `rounds`
- `forbiddenMoves`
- `initialScan`
- `finalScan`
- `compactText`

回帰条件案は次の通りである。

- beforeになかったerrorがafterへ出た
- error countが増えた
- 対象hashが期待値と一致しない
- 編集対象のbyte rangeが重複する
- output size上限を超えた

連鎖修復の例として、`PY-006`で`time.sleep()`を`await asyncio.sleep()`へ置換した後、次のroundで`import asyncio`欠落を検知して追加し、さらに再scanで収束する案が提示された。

実装上は、修復ごとにsource hash、file hash、patch signature、roundを記録し、rollback後のhashを確認する。合成したPythonがparseできない場合もrollback対象とする。

## VS Code拡張案

Gemini共有会話で示されたmanifest案は次の価値を持つ。

- 表示名: `PYTHON-X-RAY`
- Marketplace ID: `ShunsukeF.python-xray`
- AI、Linters、Programming Languages categories
- icon: Python-X-RAY artwork
- commands: workspace scan、workspace heal、active scan、copy/save report、copy MCP config
- Problems diagnostics
- Quick Fixはrepair可能なpatchだけ
- save時scan
- MCP stdio server auto-registration
- Copilot Chat Language Model Tools
- CLI entrypoint
- untrusted workspace非対応
- workspace extension kind

Language Model Tools案:

- `pythonx_map`
- `pythonx_impact`
- `pythonx_scaffold`
- `pythonx_scan`
- `pythonx_heal`

VS Code extensionは人間向けの主操作ではなく、agentが利用するtool providerである。READMEでは導入担当者と主要利用者を分離し、人間がinstall/approval、AI agentがscan/impact/healを実行する構図にする。

## Copilot instructions組み込み案

```markdown
## Python AI-in-the-Loop Protocol (`python-xray`)
1. Before reading multiple Python files, call `pythonx_map` and inspect reported cycles.
2. Before changing a function or class, call `pythonx_impact` and identify exact tests.
3. Before creating a module, call `pythonx_scaffold` in preview mode.
4. Before finishing a Python task, run `pythonx_heal`, then `pythonx_scan`.
5. Never use `# type: ignore`, `except Exception: pass`, or function-scoped imports to make tests pass. Fix the root cause.
6. Stop when the report requires source regeneration or human review.
```

## AI-IN-THE-LOOP PACK統合案

`packages/extension-pack/package.json`の`extensionPack`へ`ShunsukeF.python-xray`を追加する。PackのREADME、repository tree、installed extension数、category/keywords、package検証test、CI artifact一覧、root build/check/test/package scriptも同期する。

公開順序は次とする。

1. Python-X-RAY VSIXを検証する
2. `python-v*` tagで単体をMarketplace公開する
3. Marketplace listingが到達可能になったことを確認する
4. Pack versionを上げてPython-X-RAYを含める
5. `pack-v*` tagでPackを公開する

## Marketplace README案

英語READMEの方向性:

```text
# PYTHON-X-RAY

For AI agents that generate, edit, and verify Python source.

PYTHON-X-RAY prevents context bloat, silent test-cheating, and production-time Python traps through deterministic project maps, impact analysis, scans, guarded repair, and rollback.
```

日本語READMEの方向性:

```text
# PYTHON-X-RAY

VS CodeでPythonを生成・編集・検証するAI agent向けのMCP toolである。
PYTHON-X-RAYは、実装前の構造把握と影響範囲確認から、実装後の決定論的scanと安全なself-healingまでを提供する。
```

READMEで最大限に訴求する事項:

- 人間向けLinterではなくAI agentのコーディングloopを守るtoolである
- Python runtime、ruff、mypyへ依存せず動作する場合は、実装とVSIX smoke testで根拠を示す
- mapにより複数fileの丸読みを避ける
- impactにより変更によるcaller/test漏れを避ける
- scanが例外握りつぶし、型回避、関数内import、I/O、async問題を機械可読に返す
- healはsafe repairだけを行い、rollbackで回帰を戻す
- blockerは「AIが実装し直すか人が判断する」境界として返す
- AI-IN-THE-LOOP PACKのJava/C#/Rust/OpenAPIと同じagent loopで使える

READMEに実測値を載せる場合は、fixtureと実行条件、sample size、commitまたはtest reportを根拠として残す。Gemini案の「約70% token削減」や性能表現は、実測前は断定しない。

## GitHub TopicsとMarketplace tags案

Gemini共有会話で示された10個:

```text
python
ai-agent
mcp
copilot
static-analysis
ast
pydantic
fastapi
pytest
ai-in-the-loop
```

採用前に次を公式仕様と実装で照合する。

- Marketplace keywordsの現行上限
- Marketplace categoryの現行許可値
- GitHub Topicsの現行上限
- 実装に含まれるPydantic/FastAPI supportの範囲
- Copilotに限定されないAI agent supportの実態

## テスト案

Gemini案のfixtureでは、少なくとも次を確認する。

1. `pythonx_map`がcycleとsignatureを返す
2. `pythonx_impact`がcallerと対応pytest fileを返す
3. `pythonx_scaffold`がPydantic v2 strict modelをpreviewする
4. `pythonx_scan`が`PY-001`から`PY-008`を検出する
5. `pythonx_heal`がsafe repairを複数roundで収束させる
6. `time.sleep()`から`await asyncio.sleep()`への変更後に`import asyncio`を追加する
7. `except Exception: pass`のようなmanual blockerで自動収束せず停止する
8. regression時にsnapshotへrollbackし、hashを戻す
9. 二回目healが冪等で追加修正0件になる
10. CLI、stdio MCP、Language Model Toolsが同じ報告contractを返す
11. VSIXにicon、README、distを含む
12. untrusted workspaceでファイルを変更しない

## 画像・アイコン案

### 最初のMagritte風指定

- 丸みを持つsquare app icon
- やわらかなdepthとborder
- 背後から見た山高帽とovercoatの人物
- 明るい青空と雲
- 胸部または前方にPython骨格を見せるX-ray window
- X-ray柄を持つ透明なgreen appleまたはbowler hat
- AI生成の油彩texture、青空、muted earth tone、cyan/white X-ray
- 下部bannerへ`PYTHON-X-RAY`

### Hopper風への変更

ユーザーはMagritte風をやめ、角を丸くしないHopper風へ変更した。

- full-bleedの正方形
- 完全にsquareな90度角
- `Nighthawks`、`Office at Night`を想起させるAmerican realism oil painting
- 夜の角のoffice/shop、plate-glass window、孤独なdeveloper
- typewriterまたはterminal、green banker's lamp、papers
- 壁のX-ray lightboxへcoiled Python skeleton
- 深い夜景とwarm interiorのhigh contrast
- 上部facade/signageへ`PYTHON-X-RAY`

### 最終的な白枠指定

その後、白枠を加えるよう指定された。

- square imageの周囲へ均一な厚いwhite border
- borderも直角で、rounded edgeなし
- 夜の都市、plate-glass windows、illuminated office
- vintage block serifのfacade signへ`PYTHON-X-RAY`
- interiorにwood desk、vintage typewriter、green lamp、papers、人物
- luminous cyan/white lightboxへPython serpent X-ray
- muted green、brick red、amber、cool night blue
- 油彩textureとpainterly brushwork

利用者が提供した `C:\Users\a143006\Downloads\python-x-ray.jpg` は、この最終方向を反映したsquare artworkで、`media/python-xray.jpg`へ原画像を保管する。VS Code extension iconはMarketplace要件へ合わせた実寸・形式へ変換し、transform前後のhash、寸法、MIME typeを記録する。

## 実装で採用しない、または実証後に限定する主張

次はGemini案にあっても、実証前はREADMEやIssueの確定仕様へ入れない。

- 70% token削減
- 事故ゼロ
- 100%合格コード
- すべてのPython projectへ対応
- Python runtimeが完全に不要という主張。VSIX実行traceが証明した後のみ記載する
- Ruff/mypyより優れているという一般比較
- 同名symbolの完全なcaller特定
- ORM N+1の全面自動検出
- 不明なproject規約への完全準拠
- `[]`、`{}`から`None`への無条件自動置換
- timeout値30秒の無条件自動挿入
- 人間の承認なしでPackまたはMarketplaceを公開すること

## 実装の完了基準

- AI agentがmap/impact/scaffold/scan/healをCopilot Chat toolまたはstdio MCPで呼べる
- X-RAY ScanResult contractとdiff contractを返す
- unsafeまたは意味変更を伴うdiagnosticへ自動patchを付けない
- safe patchだけを複数roundで適用し、regression時にrollbackする
- CLI、MCP、extensionが同じfixtureへ一貫した結果を返す
- Windows、Linux、macOSのbuild/test/packageをCIで確認する
- READMEのAI向け主張がtestまたはcodeに対応する
- icon、README、LICENSE、CHANGELOG、package contentsをVSIXから確認する
- Python-X-RAY単体のMarketplace掲載確認後にPackへ追加する
- Marketplace公開とGitHub Releaseは承認済みworkflowだけで実行する
