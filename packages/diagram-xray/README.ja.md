[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![DIAGRAM-X-RAYの機能概要](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/diagram-xray/media/readme/diagram-xray-demo.gif)

DIAGRAM-X-RAYは、AIが図の配置や構文、座標を推測して書く代わりに、論理JSONから決定論的に作り、生成後に検品するMCP tool群である。

# DIAGRAM-X-RAY

**VS Codeで図を生成・検証するAIエージェント向け。**

Mermaid、draw.io、SVGを対象とするAIエージェント向けMCP compiler・scanner・bounded repair engineである。AIエージェントはnode、edge、groupだけを渡す。DIAGRAM-X-RAYが可読性の高い配置を決め、図を生成し、自己scanし、解決できない判断だけをevidence付きで返す。

人間は拡張機能のinstallとMCP利用承認を行う。VS Codeはlocal stdio serverのhostであり、主要な操作者はmachine-readable resultを消費するAIエージェントである。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## エージェント向けクイックスタート

1. `ShunsukeF.diagram-xray`をinstallし、MCP server利用を承認する。
2. AIエージェントへ`diagram-xray.local`と同梱Agent Skill `diagram-compose-loop`を検出させる。
3. AIへ、raw Mermaidやdraw.io XMLを直接書かず、論理JSONで`diagramx_compose`を先に呼ばせる。

指示例:

> 設計をnode、edge、role、groupへ分解する。`format: "drawio"`で`diagramx_compose`を呼び、artifactを書き出して`diagramx_scan`を実行する。automatic findingだけを修正し、再scanとdiff後、AI-reviewまたはhuman-reviewはevidence付きで停止する。

## AIエージェントに役立つ理由

導入前は、AIがMermaidの宣言順、LR/TD、draw.ioの座標、box寸法、XML構文を推測する。構文が正しくても、交差、密度、文字溢れ、box重複、宙吊りedge、親枠外のnodeが残る。

導入後は、AIが論理構造を渡すだけで、DIAGRAM-X-RAYが次を決定する。

- `TD`または`LR`の選択。
- back edgeの隔離と3回の重心法による交差削減。
- `role`と`kind`に沿う図形、線種、強調。
- node上限を超えた場合の分割提案。
- Mermaidまたは非圧縮draw.io XMLの安全な出力。
- 生成直後の自己scanと限定修復をbounded self-healing loopとして繰り返す動作。

## 生成時と検品時の機能

### 事前compose

`diagramx_compose`は`nodes`、`edges`、`groups`、`intent`、`format`を受け取り、同じ入力から同じartifactを返す。出力には、layout方向、深さ、交差推定、適用した最適化、`split_required`、自己scan結果を含める。

### 検査対象

- Mermaid: quote不足、重複node ID、過密LR flow、誤arrow、旧graph宣言、空宣言、重複edge、self-loop、空decision、過長label。
- SVG: viewBox外のtext、推定label範囲の衝突。
- draw.io: `.drawio`、`.dio`、圧縮diagram、XML形式またはURL形式の`.drawio.svg`。
- DOC-X-RAY連携: Mermaid findingに共有target ID、content hash、source範囲、直前headingを付与する。

### 9つのdraw.io rule

`DIAG-DRAWIO-001`〜`009`で、宙吊りedge、重複cell ID、text溢れ、node重複、parent枠はみ出し、labelなしedgeの多発、孤立node、edge label衝突、edgeのnode貫通を検出する。

| review policy | DIAGRAM-X-RAYの動作 |
| :--- | :--- |
| `automatic` | nodeの意味・ID・接続を変えないgeometryまたはMermaid正規化だけを適用し、serialization後に再scanする |
| `AI-review` | AIが元sourceと図の意図を比較し、必要なら再生成する |
| `human-review` | identityまたは構造の意味が曖昧なため、人の承認を待つ |

## 入力と出力

- compose input: `nodes`、`edges`、`groups`、`intent`、`format`、任意の`maxNodesPerDiagram`。
- file input: Mermaid、Mermaid fenceを含むMarkdown、`.svg`、`.drawio`、`.dio`、`.drawio.svg`。
- MCP tool: `diagramx_compose`、`diagramx_scan`、`diagramx_repair`、`diagramx_scan_workspace`、`diagramx_diff_scans`。
- output: compose metricsとartifact、または安定ID、重大度、source evidence、review dispositionを持つfinding。
- loop: `compose → scan → bounded repair → rescan → diff → stop / converge`。

## CLI

```powershell
node dist/cli.cjs compose .\graph.json --format mermaid --out .\architecture.mmd
node dist/cli.cjs compose .\graph.json --format drawio --out .\architecture.drawio
node dist/cli.cjs scan .\architecture.drawio --json .\diagram-report.json
node dist/cli.cjs repair .\architecture.drawio
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

MCP toolをAIエージェントの正式interfaceとし、CLIはbuild、CI、自動化から同じloopを使うための経路とする。

## VS Codeコマンド

- **DIAGRAM-X-RAY: Scan Active Diagram**
- **DIAGRAM-X-RAY: Scan Workspace**
- **DIAGRAM-X-RAY: Apply Bounded Repairs**
- **DIAGRAM-X-RAY: Copy AI Report**
- **DIAGRAM-X-RAY: Save AI Report**

`diagramXray.autoScanOnSave`で対応fileの保存時scanを行う。`diagramXray.maxBytes`の既定値は2 MiBである。

## 安全境界

- scan、compose、static analysisはlocal fileで実行する。
- read-only scanはsourceを変更しない。
- draw.io repairはserialization後に再parse・再scanし、automatic findingが収束しない場合は書き戻さない。
- connection、ID、business meaningを推測して修復しない。
- 対象外、曖昧、stale report、範囲外、未検証の変更では停止する。
- 構造意図を推測できない場合は、元documentまたはgeneratorで再生成する。

## 変更履歴とLicense

- [Changelog](CHANGELOG.md)
- Apache License 2.0
