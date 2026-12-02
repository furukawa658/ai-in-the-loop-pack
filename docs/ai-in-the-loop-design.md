# AI-IN-THE-LOOP構想設計

## 1. 目的

AIが生成・編集した非テキスト成果物を、AI自身が効率よく観測し、検証し、限定的に修正するための標準ループを作る。

対象は次の3本の共有会話で検討した構想を統合したものとする。

- SlideX-ray設計: https://gemini.google.com/share/31e655fc1fc6862e315114b275197942?social_preview=true&skid=24bea611-6d13-4a05-ba7d-ad2ad26e04d3
- X-Rayファミリー案: https://gemini.google.com/share/5537fc7ac751e47e6c740d491d935e0f?social_preview=true&skid=11b0dab9-8177-4a0d-b5e4-e9ee70f52349
- PIPE-X-RAYとPack構想: https://gemini.google.com/share/12ad27f2acec23290be8d28c38e697f6?social_preview=true&skid=509c57f9-0bc2-4d7e-9a1e-843855520f20

本書では共有会話の提案、実装案、未検証の技術記述を分離する。共有会話は要求の発生源であり、実装の正当性を保証する検証結果ではない。

## 2. コンセプト

AI-IN-THE-LOOP PACKは、人間向けの複雑なビューアではなく、AI向けの観測・修正インターフェースを主役とする。

人間は最終成果物と未解消事項を確認する。AIは構造化データ、必要な画像領域、異常コード、修正候補を使い、同じ成果物を繰り返し改善する。

### 2.1 X-Rayという共通比喩

X-Rayは対象を次の3層で観測する。

1. 骨格: ID、型、階層、座標、依存関係、テキスト、マスター継承。
2. 異常影: はみ出し、重なり、参照切れ、数式エラー、循環依存、ルール違反。
3. 変化点: 前回からの解消、残存、新規回帰、影響範囲。

### 2.2 情報提示の原則

- 全画像を毎回AIへ渡さない。構造・幾何情報で一次絞り込みを行う。
- 指摘には数値根拠、対象ID、位置、重大度、ルールコードを持たせる。
- 座標はスライド全体の0.0から1.0へ正規化する。
- 画像は疑わしい領域だけを必要時に生成する。
- AIへの指示を自由文だけにしない。小さなPatch JSONを使う。
- 自動修正は変更前状態、再スキャン、差分、停止条件とセットにする。

## 3. 共通ループ

```text
scan
  -> ScanResult
observe
  -> compact anomaly list + optional focused image
plan
  -> PatchSet
apply
  -> snapshot + bounded file operations
diff
  -> resolved / persisted / regressed
  -> regressed: rollback + forbid operation
  -> no error: converge
  -> otherwise: next iteration
```

### 3.1 Stop条件

- errorが0件になった場合は `converged` とする。
- 同じ異常が規定回数だけ進展しない場合は `stalled` とする。
- 新規回帰が発生した場合はsnapshotへ復元する。
- 最大試行回数に達した場合は未解消事項を返して停止する。
- 意味、数値、固有名詞、契約を変えるPatchは自動適用せず人間確認へ送る。

### 3.2 安全装置

- Patchの操作種類を制限する。
- slideIndex、shapeId、file path、before hashを検証する。
- 1回のPatchで対象要素を最小化する。
- 未選択・指摘対象外を変更しない。
- 回帰したPatchはsignatureを禁止リストへ登録する。
- snapshot復元の成功を再スキャンで確認する。

## 4. 共通データ契約

### 4.1 ScanResult

```ts
interface ScanResult {
  schemaVersion: string;
  scanId: string;
  targetPath: string;
  targetHash: string;
  scannedAt: string;
  summary: {
    targetCount: number;
    errorCount: number;
    warningCount: number;
    infoCount: number;
  };
  units: NormalizedArtifactUnit[];
  anomalies: XrayAnomaly[];
}
```

### 4.2 XrayAnomaly

```ts
interface XrayAnomaly {
  id: string;
  code: string;
  severity: "error" | "warning" | "info";
  unitIndex: number;
  targetIds: string[];
  message: string;
  evidence: Record<string, number | string | boolean | null>;
  region?: { x: number; y: number; w: number; h: number };
  suggestedPatches?: XrayPatch[];
}
```

### 4.3 Patch

```ts
interface XrayPatch {
  id: string;
  signature: string;
  anomalyId: string;
  op: string;
  targetId: string;
  arguments: Record<string, unknown>;
  rationale: string;
}
```

### 4.4 DiffResult

```ts
interface DiffResult {
  baseScanId: string;
  targetScanId: string;
  resolved: XrayAnomaly[];
  persisted: XrayAnomaly[];
  regressed: XrayAnomaly[];
  rollbackRecommended: boolean;
  reason: string;
}
```

## 5. 構成境界

| 層 | 責務 |
| --- | --- |
| Domain adapter | 対象形式の解析、固有異常、Patch操作 |
| xray-core | 共通型、差分、snapshot契約、レポート、共通CLI/MCPルータ |
| Transport | CLI、stdio MCP、VS Code LM tool、VS Code command |
| VS Code UI | Problems、Quick Fix、状態表示、最小のレポートビュー |
| Packaging | 個別VSIX、Extension Pack、Marketplace公開 |

v0.1ではバイナリsnapshotをSQLite BLOBへ保存しない。大容量成果物ではメモリ負荷と配布時の `node:sqlite` 互換性が不確定なため、read-only scanを先行する。snapshot永続化はPatch公開時にファイル実体とメタデータ分離方式で追加する。

## 6. ドメイン別構想

### 6.1 SLIDEX-RAY

対象は `.pptx`。

初期異常は次の4種類とする。

- `TEXT_BOX_OVERFLOW_ESTIMATED`: 文字数、フォントサイズ、内部余白、枠高から文字あふれを推定する。
- `SHAPE_OVERLAP`: テキスト枠、カード、画像などの実質的な重なりを検知する。
- `SAFE_MARGIN_VIOLATION`: スライド外周または設定マージンへの侵入を検知する。
- `GROUP_CHILD_OVERFLOW`: グループ子要素が親グループ枠から突出している状態を検知する。

実装順は、presentation display orderの解決、ネストグループ座標変換、PPTX shape抽出、異常生成、Problems/MCP/CLI出力である。

v0.1では直接XML書換えを公開しない。PowerPoint OpenXMLのrun書式、段落継承、Z-order、slide order、group local座標の破損リスクをフィクスチャと実機検証で潰してから追加する。

### 6.2 SHEET-X-RAY

対象は `.xlsx` とCSV。

- 数式エラー: `#REF!`, `#NAME?`, `#VALUE!`, `#DIV/0!`, `#N/A`, `#NUM!`。
- 数式依存グラフ、参照範囲、循環参照、キャッシュ未計算。
- 結合セルと参照・集計の衝突。
- 列幅、行高、表示フォーマット、`###`、文字切れ。
- `fflate` とXMLピンポイント編集で既存スタイルを保持する。

### 6.3 DOC-X-RAY

対象は `.docx`、PDF、Markdown。

- セクション階層、見出し順、表、ページ分割、脚注、リンク。
- PDFのページ境界、文字・画像・表の重なり、クリッピング。
- Word本文、表、ヘッダー・フッターの構造不整合。

### 6.4 UI-X-RAY / DIAGRAM-X-RAY

候補として残すが初期Packには入れない。

- UI: computed style、DOM矩形、色コントラスト、z-index、overflow、レスポンシブ差分。
- Diagram: ノード交差、接続線交差、テキスト溢れ、SVG bounding box。

### 6.5 PIPE-X-RAY

対象はGitHub Actions、GitLab CI、Azure Pipelines、CircleCI。

- CI方言をPipeline IRへ正規化する。
- DAG循環、未定義needs、キャッシュ欠落、環境変数ドリフト、未固定Action、過剰権限を異常化する。
- ローカル静的検証を先に行い、利用可能な環境だけで `act` や各runnerを使う。
- 複数CI混在を明示し、勝手に1つのproviderへ移行しない。

## 7. 共有MCPツール

各ドメインはprefixだけを変えて次を提供する。

- `${prefix}_scan`
- `${prefix}_apply_patch`
- `${prefix}_diff`
- `${prefix}_rollback`
- `${prefix}_heal`

v0.1のSLIDEX-RAYは `${prefix}_scan`、`${prefix}_diff`、`slidex_read_scan`、`slidex_scan_workspace`を実装する。MCPのstdioはJSON-RPC専用とし、ログはstderrへ出す。

## 8. VS Code体験

- `.pptx`保存・変更時に対象スキャンを実行する。
- 異常をProblemsへ出す。
- コマンドでAI向けJSONをコピーまたはレポートへ保存する。
- Quick FixはPatch実装後に追加する。
- 人間向けのPowerPointエディタは作らない。

## 9. Pack配布方針

個別拡張を先に公開し、後からExtension Packへ束ねる。存在しないMarketplace IDをPackに含めない。

初期ID候補は次のとおり。

- `ShunsukeF.slidex-ray`
- `ShunsukeF.ai-in-the-loop-pack`
- 将来: `ShunsukeF.sheet-xray`, `ShunsukeF.doc-xray`, `ShunsukeF.pipe-xray`

## 10. アイコン対応

| ファイル | 利用先 | 主色 |
| --- | --- | --- |
| `4562.jpg` | SLIDEX-RAY | 紫・マゼンタ |
| `4563.jpg` | SHEET-X-RAY | 緑 |
| `4564.jpg` | AI-IN-THE-LOOP PACK | 紫・青・シアンの∞ |
| `4565.jpg` | DOC-X-RAY | シアンブルー |
| `4566.jpg` | PIPE-X-RAY | オレンジ |

## 11. 未検証事項

- PowerPointの文字折り返し幅はフォント実測なしの推定であり、初期版は `estimated` と明記する。
- グループ変換、回転図形、SmartArt、グラフ、画像、プレースホルダー継承は段階追加する。
- `node:sqlite` はMarketplace拡張ホストでの配布互換性を再確認してからPatch系で使う。
- 共有会話のコード例は統合前の案であり、単純連結しない。
- Marketplace検索需要は公的データがない。公開後のinstall、review、issueを観測して判断する。
