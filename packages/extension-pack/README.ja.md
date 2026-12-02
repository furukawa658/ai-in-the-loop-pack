# AI-IN-THE-LOOP PACK

[English version](README.md)

AIが生成・編集した成果物をスキャンし、異常を構造化し、検証可能な修正へつなげるX-ray拡張群である。

このPack v0.2.0には、次の公開済みextensionを収載する。

- `ShunsukeF.slidex-ray`: PPTXのレイアウト異常をscanし、限定されたgeometry修正をsnapshot付きで実行する。
- `ShunsukeF.sheet-xray`: XLSXとCSVの数式、参照、cycle、merge、clipping異常を元fileを変更せずscanする。

両extensionはCLI、stdio MCP、VS Code command、Problems diagnostic、構造化AI reportを提供する。詳しい使い方は各extensionのMarketplace pageを参照する。

DOC-X-RAYとPIPE-X-RAYは、standalone extensionの公開とinstall確認後にPackへ追加する。
