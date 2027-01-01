# 変更履歴

## 0.37.3

- 論理名付き `entity` 宣言で `:` の前にスペースがない記法（例: `entity MapAnchor: minecraft:interaction [tag="a"] {}`）を正しく解釈するよう修正しました（#3）。
- 匿名インライン構造体の短縮記法 `field: { sub: type; };` に対応しました（既存の `field: struct { sub: type; };` も引き続き利用できます）（#4）。

## 0.37.2

- `data modify storage … set compute` による代入も `with storage` の必須フィールド存在追跡に含め、`HMF4001` の誤検知を修正しました（#1）。
- `execute if data storage <id> <list>[0].<field>` のように配列添字を含む存在ガードを `with storage <id> <list>[0]` の必須フィールド確認として認識し、`HMF4001` の誤検知を修正しました（#2）。

## 0.37.1

- `execute` の `if/unless items`・`if/unless score`・`anchored`・`positioned`・`rotated`・`in`・`align` などの節を読み飛ばし、後続の `run data modify storage` や `run scoreboard` で定義ジャンプ・補完・ホバー・型検査が効くよう修正しました。
- `data remove storage` / `data get storage` / `execute if data storage` / `execute store … storage` の Storage ID・パスから定義ジャンプ等ができるよう修正しました。
- `scoreboard objectives add`・`scoreboard players operation`・`execute … run scoreboard` の Objective シンボル解決に対応しました。

## 0.37.0

- Inlay Hints（`.mcfunction` の NBT パス末尾型表示・`entity` メソッドの実行主体表示）を追加しました。
- CodeLens（`.hmf` 宣言上の型参照数・メソッド数表示）を追加しました。
- `.hmf` のホバーで継承展開済みフィールド一覧とメソッド一覧を表示するよう強化しました。
- `/// @deprecated` コメントによる非推奨診断（`DiagnosticTag.Deprecated`）に対応しました。
- CLI に `hmf deps`（依存関係グラフ表示）と `hmf infer-functions`（既存 `.mcfunction` からマクロ関数宣言の草案生成）を追加しました。

## 0.36.0

- フィールド宣言を `name: Type;`（TS/Rust 寄り）に統一しました（破壊的変更）。`hmf infer` の出力とサンプルも更新済みです。
- 論理名付きの `entity` 宣言・継承（`entity Child extends Parent [tag="..."]`）を追加しました。既存の無名記法も互換維持します。
- `///` ドキュメントコメントの保持とホバー表示、簡易エラー回復、トップレベル `function id;` の `{}` 省略、同一 `namespace` 内の ID 省略、`data/<ns>/...` からの `namespace` 推論、`enum` 値省略時の自動割当、匿名インライン `struct` を追加しました。
- Language Server に `parseHeader` キャッシュ、Quick Fix（`HMF3003` / `HMF4001` の不足フィールド・引数挿入）、Signature Help、Workspace Symbol（`Ctrl+T`）、**フィールド名 F2 リネーム**（`struct` / `class` / `storage` / `entity` / `block` 対象、依存パック含む）を追加しました。
- バニラで失敗するプレイヤー NBT への `data modify entity` 警告、`data remove storage` のフィールド単位の存在追跡、バックスラッシュ継続行（`\`）の結合検査を追加しました。
- CLI に `--format sarif`、`hmf init`、`hmf docs` を追加しました。
- `item_stack<T>` で `components."minecraft:custom_data"` の型検査・パス補完に対応しました。
- 関数タグ契約（`function #game:on_damage { ... }` / `function #on_damage { ... }`）に対応しました。

## 0.35.0

- エンティティ宣言で複数の必須タグ、単一継承、バニラ関数 ID に対応するメソッドを宣言できます。メソッド本体では宣言元の型で `@s` の NBT を検査・補完します。

## 0.34.0

- `.hmf` の型指定で、組み込み型、依存パックの型、継承できる型、リソース種別を補完します。
- 空のヘッダーでは `namespace` を、名前空間の後では `struct` や `storage` などの宣言のひな形を補完します。
- `.hmf` の型宣言と参照、フィールド、関数引数、Enum メンバーをテーマに沿って色分けします。
- 色分けを `.hmf` に限定し、`.mcfunction` では Spyglass の色分けを維持します。
- インラインのマクロ引数補完では、未入力の必須引数を優先します。

## 0.33.1

- `return run function` にも、関数の引数検査・補完・定義ジャンプを適用します。
- `data modify … compute` と `execute store … storage` で、コマンドが指定する数値型を代入先の型と照合します。
- `with storage` の必須引数を検査するとき、直前に続く `set value` と、呼び出しを囲む `execute if data storage` からフィールドの存在を確認します。

## 0.33.0

- VS Code で `hmf.config.json` の項目補完と入力検証に対応。CLI と言語サーバーも、設定形式や値が不正な場合に HMF1001 を報告します。
- 索引の構築時に、複数のパックが同じ依存先を参照していても各パックのファイル一覧を一度だけ取得します。
- 言語サーバーは索引を更新するたびに各ヘッダーを一度だけ読み込み、その内容を参照元のパックで共有します。
- 使い方、開発ガイド、配布ビルドとインストール検証の手順を整備しました。

## 0.32.0

- `.hmf` で宣言した型を使って、Storage、Entity、Block、Scoreboard、マクロ関数を検査できます。
- 依存パックの型とリソースを参照できます。共有型の定義ジャンプ・参照検索・名前変更と、型付き Function・Predicate ID の実ファイルへの移動に対応しています。
- CLI は複数パックの検査、JSON 出力、SNBT からの宣言生成に対応しています。
