[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# MDX-X-RAY

**AIエージェント向け。**

AIエージェントへMDXのcompile、JSX boundary、frontmatter、import、heading、link、code fenceのevidenceを返し、限定修正するMCP engineである。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostにすぎず、主な操作者はmachine-readable reportを消費するAIエージェントである。

## エージェント向けクイックスタート

1. `ShunsukeF.mdx-xray`をインストールし、MCP server利用を承認する。
2. AIエージェントへ登録済みlocal stdio MCP serverを検出させる。
3. エージェントに対象のscan、reportに従った限定修正、再scanを実行させ、人間承認または元source再生成が必要ならevidence付きで停止させる。

指示例:

> 対象を生成または編集した後、対応するMDX-X-RAY MCP scanを実行する。確定的に許可された変更だけを適用し、再scanしてreportを比較する。未解消または自動化できない指摘はevidenceとして返す。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## AI向けである理由

AIエージェントが自動修正できるのは明確なMDX-002空行挿入だけである。compile、JSX、frontmatter、import、component、heading、anchor、linkのほかの指摘はevidenceに基づいてsourceを編集し、再scanとreport比較を行う。

## AIエージェント向け機能

- MDX compile errorを元sourceの行・列付きで検出する。
- JSX境界空行、未escape delimiter、frontmatter、import、未宣言・未使用component、heading・link、未閉code fenceを検出する。
- JSX開始tag直後の明確なMDX-002空行だけを修正する。
- 必須frontmatter keyとframework供給componentを設定できる。

## エージェントの入力と出力

- 入力: `.mdx`。
- tool: `mdxx_scan`, `mdxx_repair`, `mdxx_scan_workspace`, and `mdxx_diff_scans`。
- 出力: ID、元資料位置、重大度、evidence、修正可否、停止条件を含む構造化finding。
- 検証: 修正前reportを保存し、許可された操作だけを実行し、再scanしてreportを比較する。

## CLI代替

AIが動かす自動処理では、build済みまたは拡張機能内のCLIも利用できる。machine-readable JSONを、scan、修正、再scan、diffの同じloopへ渡す。

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

subcommandとrepair入力は拡張ごとに異なる。MCP toolをAIエージェントの正規interfaceとする。

## 安全境界

- scanとstatic analysisはlocalで実行する。
- read-only scanは元成果物を変更しない。
- repair対応toolは明示した確定的方針だけを適用する。
- 未対応、曖昧、古いreport、範囲外、未検証の変更では停止する。
- 構造意図を推測できない場合は、元documentまたはgeneratorで再生成する。

## ライセンス

Apache License 2.0。
