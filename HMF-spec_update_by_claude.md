# HMF — Minecraft Function Header

Datapack向け静的型定義拡張仕様書 v0.2（設計詰め反映）

## 1. 概要

HMF（Header for Minecraft Function）は、Minecraft Java EditionのDatapackに静的型情報を付与する宣言型言語拡張である。NBT、Storage、Scoreboard、Functionなどの構造とインターフェースを外部ファイルに定義し、既存の `.mcfunction` に型検査、自動補完、定義ジャンプを提供する。

| 項目 | 仕様 |
|---|---|
| 名称 | HMF（仮称） |
| 拡張子 | `.hmf` |
| 対象 | Minecraft Java Edition |
| 実行環境 | Vanilla Minecraft |
| ビルド | 不要 |
| import | 原則不要 |
| 実装形式 | VS Code拡張（Language Server同梱） |
| 型システム | 漸進的な静的型付け |
| ランタイム依存 | なし |

## 2. 設計原則

- `.mcfunction` の標準構文を変更しない。
- 型情報と実行コードを分離する。
- 型定義はワークスペース内の Datapack ごとに自動解決する。
- 既存Datapackへ部分的に導入できる。
- 型定義は Storage 単位で導入できる。型付き Storage 内の未宣言フィールドは既定で診断する。未宣言フィールドを許容する必要があるパックでは、`unknownField: "ignore"` を指定できる。型の不一致と必須フィールドの検査は引き続き適用する。診断はMinecraft での実行には影響しない。
- HMFファイルを削除してもゲーム内の動作に影響しない。

## 3. アーキテクチャ

```mermaid
flowchart TD
    H[.hmf] --> P[HMF Parser]
    M[.mcfunction] --> C[Command Parser]
    P --> S[Symbol Table]
    C --> A[Command AST]
    S --> T[Semantic Analyzer]
    A --> T
    T --> L[Language Server Protocol]
    L --> E[補完・診断・定義ジャンプ]
```

HMFはMinecraftの実行経路に介入せず、エディタ側で意味解析を行う。

## 4. ディレクトリ構造

```text
datapack/
├── pack.mcmeta
├── hmf.config.json
└── data/
    └── game/
        ├── function/
        │   ├── load.mcfunction
        │   ├── tick.mcfunction
        │   └── player/
        │       ├── init.mcfunction
        │       └── damage.mcfunction
        └── header/
            ├── types.hmf
            ├── player.hmf
            ├── storage.hmf
            ├── scoreboard.hmf
            └── functions.hmf
```

`.hmf` ファイルを再帰的に探索する。ファイル名と型名を一致させる必要はない。

## 5. 言語仕様

### 5.1 Namespace

```cpp
namespace game;
struct Player {
    string name;
    int hp;
}
```

別の名前空間からは `game:Player` のような完全修飾名で参照する。importは不要。

`namespace` 宣言はファイルの先頭に1つだけ置く（必須）。1ファイルに複数の `namespace` は置けない。欠落や複数指定は HMF1001 とする。

### 5.2 プリミティブ型

| HMF型 | NBT型 | 例 |
|---|---|---|
| byte | TAG_Byte | `1b` |
| short | TAG_Short | `10s` |
| int | TAG_Int | `20` |
| long | TAG_Long | `100L` |
| float | TAG_Float | `0.5f` |
| double | TAG_Double | `0.5d` |
| string | TAG_String | `"text"` |
| bool | TAG_Byte（0または1） | `1b`、`true` |
| compound | TAG_Compound | `{}` |
| byte_array | TAG_Byte_Array | `[B;1b,2b]` |
| int_array | TAG_Int_Array | `[I;1,2]` |
| long_array | TAG_Long_Array | `[L;1L,2L]` |
| any | 任意 | 任意 |

### 5.3 構造体

```cpp
struct Player {
    string name;
    int hp;
    int maxHp;
    int level;
    bool alive;
}
```

対応するSNBT：

```snbt
{name:"Steve",hp:20,maxHp:20,level:1,alive:1b}
```

### 5.4 クラス

```cpp
class Player {
    string name;
    int hp;
    int maxHp;
    function init = game:player/init;
    function damage = game:player/damage {
        int amount;
    };
    function heal = game:player/heal {
        int amount;
    };
}
```

クラスはデータと関連関数をまとめる論理的な単位である。structとNBT表現は同じ。暗黙的なthisや独自のメソッド呼び出し構文は導入しない。

```mcfunction
function game:player/damage {amount:5}
```

### 5.5 継承

```cpp
struct Entity {
    string id;
    int hp;
}
struct Player extends Entity {
    string name;
    int level;
}
struct Enemy extends Entity {
    int damage;
    float speed;
}
```

単一継承を静的なフィールド展開として処理する。実行時のポリモーフィズムは存在しない。

初版（MVP）では `extends` を受理しない。使用箇所は HMF1001（未対応構文）とする。構文定義は維持し、Phase 3 で有効にする。

### 5.6 ネスト

```cpp
struct Vector3 {
    double x;
    double y;
    double z;
}
struct Player {
    string name;
    Vector3 position;
    Vector3 velocity;
}
```

### 5.7 リスト

```cpp
struct Item {
    string id;
    int count;
}
struct Inventory {
    Item[] items;
    int capacity;
}
```

`T[]` は要素型を制約したNBT List。専用配列型とは区別する。

### 5.8 Optional型

```cpp
struct Player {
    string name;
    int hp;
    string? nickname;
    Item? selectedItem;
}
```

Optionalはnullではなくフィールドの欠落を意味する。

### 5.9 Union型

```cpp
struct Value {
    int | float | double number;
}
```

### 5.10 型エイリアス

```cpp
type UUID = int_array;
type Health = int;
type Position = double[];
type Number = int | float | double;
```

### 5.11 Enum

```cpp
enum GameState : string {
    WAITING = "waiting",
    PLAYING = "playing",
    FINISHED = "finished"
}
enum Difficulty : int {
    EASY = 0,
    NORMAL = 1,
    HARD = 2
}
```

実行時には通常の文字列または整数として保存し、定義外の値を静的に検出する。

### 5.12 Minecraft固有型

| 型 | 意味 |
|---|---|
| `resource` | Resource Location |
| `resource<item>` | アイテムID |
| `resource<block>` | ブロックID |
| `resource<entity_type>` | エンティティタイプ |
| `resource<function>` | Function ID |
| `resource<predicate>` | Predicate ID |
| `selector` | セレクタ文字列 |
| `uuid` | UUIDを表すInt Array |

Minecraftのバージョン別レジストリを利用して検査する。

## 6. リソースバインディング

### 6.1 Storage

```cpp
storage game:runtime {
    Player player;
    Player[] players;
    int tick;
}
struct Database {
    Player[] players;
    int version;
}
storage game:database : Database;
```

| NBTパス | 型 |
|---|---|
| player | Player |
| player.name | string |
| player.hp | int |
| players | Player[] |
| players[0] | Player |
| players[0].level | int |
| tick | int |

Storage ID は常に完全修飾で記述する。`storage other:x` のように、ファイルの `namespace` と異なる ID も宣言できる。ファイルの `namespace` は型名の解決にのみ使う。

### 6.2 Entity

```cpp
entity minecraft:marker {
    compound data;
}
entity minecraft:marker where tag = "game.player" {
    Player data;
}
```

```mcfunction
data get entity @e[type=marker,tag=game.player,limit=1] data.hp
```

セレクタから型を確定できる範囲で解析する。

### 6.3 Block Entity

```cpp
block minecraft:chest {
    string? CustomName;
    compound[] Items;
}
```

バニラNBTは将来的に標準型ライブラリで提供する。座標だけではブロックタイプを確定できない場合がある。

### 6.4 Scoreboard

```cpp
scoreboard game.hp : int;
scoreboard game.level : int;
scoreboard game.alive : bool;
scoreboard game.state : Difficulty;
```

Scoreboardの実体は符号付き32bit整数。boolなどは意味的な制約として扱う。

### 6.5 Function

```cpp
function game:player/damage {
    int amount;
    string target;
}
```

```mcfunction
# 実装
$scoreboard players remove $(target) game.hp $(amount)
# 呼び出し
function game:player/damage {amount:5,target:"Steve"}
function game:player/damage with storage game:runtime args
```

マクロ引数の不足、型の不一致、未定義引数を検査する。Storage経由の引数も照合する。

## 7. 型解決

ワークスペース内の各 Datapack を単位として型をインデックス化する。同一名前空間では短縮名、別の名前空間では完全修飾名を使用する。同一パック内での完全修飾名の重複はエラーとする。

```mcfunction
data modify storage game:runtime players[0].hp set value 20
```

解決順序：`game:runtime` → `players: Player[]` → `[0]: Player` → `hp: int` → `20: int`。

| 期待型 | 実際の型 | 判定 |
|---|---|---|
| int | int | 許可 |
| int | string / float | エラー |
| double | int | エラー |
| bool | 1b | 許可 |
| bool | true / false | 許可 |
| bool | 2b / 1（int） | エラー |
| any | 任意 | 許可 |
| int または string | string | 許可 |
| Player | 必須フィールドをすべて含み、未宣言フィールドを含まないCompound | 許可 |
| Player | 必須フィールドが不足するか、未宣言フィールドを含むCompound | エラー（未宣言フィールドは `unknownField: "ignore"` では許可） |

暗黙的な数値型変換は原則認めない。mergeによる部分更新では更新対象のみ検査する。

`unknownField: "ignore"` の場合は HMF3002 のみを抑止する。HMF3001 と HMF3003 は引き続き検査する。宣言済みのフィールドは通常どおり検査し、未宣言パスへ書き込む値の型は `unknown` として診断しない。

## 8. エディタ機能

- NBTパス、SNBT構造、Storage ID、マクロ引数の補完
- ホバーによる型・ドキュメントコメント表示
- 定義ジャンプ、参照検索、シンボル検索
- セマンティックハイライト、フィールド名の一括変更
- 静的診断

```cpp
class Player {
    /// プレイヤーの現在HP
    int hp;
    /// HPの最大値
    int maxHp;
}
```

| コード | 内容 |
|---|---|
| HMF1001 | 構文エラー |
| HMF2001 | 未定義の型 |
| HMF2002 | 型・Storage・フィールドの重複定義 |
| HMF2003 | 循環継承（将来対応） |
| HMF2004 | 循環する構造体参照 |
| HMF3001 | 型の不一致 |
| HMF3002 | 未定義フィールド |
| HMF3003 | 必須フィールドの不足 |
| HMF3004 | Enumの範囲外 |
| HMF4001 | マクロ引数の不足 |
| HMF4002 | マクロ引数の型不一致 |
| HMF4003 | 未定義のマクロ引数 |
| HMF5001 | リソースの未解決 |
| HMF5002 | 型の確定不能（将来対応） |

確実な型不一致と解析不能な状態を区別する。

## 9. 設定ファイル

`hmf.config.json`（任意）

```json
{
    "minecraft": {"version": "auto"},
    "include": ["data/**/*.hmf"],
    "exclude": ["build/**"],
    "typeChecking": {
        "mode": "normal",
        "unknownStorage": "ignore",
        "unknownField": "error",
        "unknownMacroArgument": "warning",
        "implicitNumericConversion": false
    }
}
```

| モード | 動作 |
|---|---|
| off | 型検査無効 |
| basic | 確実な型不一致のみ検出 |
| normal | 型定義済みリソースを検査（既定） |
| strict | 初版では、対応形式で使われた未宣言の Storage にも警告 |

## 10. 文法定義（EBNF概略）

```ebnf
Program = Namespace { Declaration } ;
Declaration = Struct | Class | TypeAlias | Enum
            | Storage | Entity | Block | Scoreboard | Function ;
Namespace = "namespace" Identifier ";" ;
Struct = "struct" Identifier [ "extends" TypeName ] "{" { Field } "}" ;
Class = "class" Identifier [ "extends" TypeName ] "{" { Field | Method } "}" ;
Field = Type Identifier ";" ;
Type = PostfixType { "|" PostfixType } ;
PostfixType = BaseType { "[]" | "?" } ;
BaseType = TypeName | TypeName "<" TypeName ">" | "(" Type ")" ;
TypeAlias = "type" Identifier "=" Type ";" ;
Storage = "storage" ResourceLocation ( "{" { Field } "}" | ":" Type ";" ) ;
Function = "function" ResourceLocation "{" { Field } "}" ;
Scoreboard = "scoreboard" ObjectiveName ":" Type ";" ;
Method = "function" Identifier "=" ResourceLocation [ "{" { Field } "}" ] ";" ;
```

Enum、Entity、Block、字句解析、コメントなどの詳細文法は未定義。

## 11. 実装設計

| 技術 | 用途 |
|---|---|
| TypeScript | 実装言語 |
| Chevrotain | Lexer / Parser候補 |
| LSP | エディタ通信 |
| vscode-languageserver | サーバー |
| vscode-languageclient | クライアント |
| Vitest | テスト |
| TextMate Grammar | ハイライト |

```text
hmf/
├── packages/
│   ├── core/src/
│   │   ├── lexer/
│   │   ├── parser/
│   │   ├── ast/
│   │   ├── symbols/
│   │   ├── types/
│   │   ├── resolver/
│   │   └── diagnostics/
│   ├── minecraft/src/
│   │   ├── commands/
│   │   ├── snbt/
│   │   ├── nbt-path/
│   │   └── registry/
│   ├── language-server/src/
│   │   ├── completion/
│   │   ├── hover/
│   │   ├── definition/
│   │   └── validation/
│   └── vscode/
│       ├── src/
│       ├── syntaxes/
│       └── package.json
├── stdlib/
├── examples/
├── tests/
├── docs/
└── package.json
```

```typescript
type HmfType = PrimitiveType | StructType | ClassType | ListType
    | OptionalType | UnionType | EnumType | ResourceType
    | AliasType | AnyType | UnknownType;
```

anyは明示的な制約解除、unknownは解析器が型を特定できない状態。

## 12. 実装ロードマップ

### Phase 1 — 型定義基盤
- [ ] Lexer / Parser / AST
- [ ] プリミティブ型・struct・Storageバインディング
- [ ] ワークスペース自動探索

### Phase 2 — エディタ統合
- [ ] Language Server・VS Code拡張
- [ ] NBTパス解析・フィールド補完
- [ ] 型診断・ホバー・定義ジャンプ

### Phase 3 — 型システム拡張
- [ ] class・継承
- [ ] List・Optional・Union
- [ ] Enum・型エイリアス・Minecraft固有型
- [ ] マクロ関数の型検査

### Phase 4 — Minecraft統合
- [ ] Scoreboard・Entity・Blockバインディング
- [ ] バニラ標準型ライブラリ
- [ ] バージョン別レジストリ
- [ ] executeコンテキスト解析

### Phase 5 — 開発支援
- [ ] 参照検索・リネーム
- [ ] 既存NBTからの型定義生成
- [ ] CLI静的検査ツール
- [ ] 外部Datapackの型定義共有

## 13. MVP

`player.hmf`

```cpp
namespace game;
struct Player {
    string name;
    int hp;
    int level;
}
storage game:runtime {
    Player player;
}
```

`main.mcfunction`

```mcfunction
# 正常
data modify storage game:runtime player.hp set value 20
# HMF3001: 型の不一致
data modify storage game:runtime player.hp set value "hello"
# HMF3002: 未定義フィールド
data modify storage game:runtime player.money set value 100
```

最初のリリースでは、VS Code 上で Storage の型定義・補完・ホバー・定義ジャンプ・静的型検査を提供する。対象コマンドと判定規則は §16.4 に示す。

## 14. 拡張子候補

| 候補 | 名称案 |
|---|---|
| .hmf | Header for Minecraft Function |
| .mch | Minecraft Header |
| .mct | Minecraft Types |
| .mcd | Minecraft Declaration |
| .mcfh | Minecraft Function Header |

現時点では `.hmf` を仮採用。名称衝突は未調査。

## 15. 制約・未確定事項

| 課題 | 対応方針 |
|---|---|
| 実行時NBT構造 | 静的型情報であり実行時の整合性は保証しない |
| 動的マクロ展開 | 確定できる部分のみ解析 |
| 動的NBTパス | unknownとして扱う |
| インスタンス管理 | 既存Minecraftコマンドに委ねる |
| 複数Datapackの型共有 | 依存関係管理を将来検討 |
| バージョン差異 | バージョン別コマンド・レジストリ定義 |
| 既存拡張との競合 | ファイルパターンで拡張を共存させ、初版の受け入れ確認を行う（§16） |
| コマンド解析 | 既存パーサーの再利用可能性を調査 |

初版は C 系宣言構文、TypeScript、LSP を採用する。単一継承は将来の拡張仕様とする。実装・動作検証は未実施。

## 16. VS Code 拡張の設計

### 16.1 インストールと起動

初版はデスクトップ版 VS Code 向けの VSIX として配布する。拡張と Language Server を同じ VSIX に同梱し、利用者は VSIX をインストールして Datapack を含むフォルダーを開く。検証済みの最小 VS Code バージョンを、配布前に `engines.vscode` に設定する。

- `contributes.languages` で `hmf` を `.hmf` に割り当て、`contributes.grammars` で HMF 用の TextMate 文法を登録する。
- `onLanguage:hmf` と `workspaceContains:**/pack.mcmeta` を起動条件とする。後者により、最初に `.mcfunction` を開く場合も拡張を利用できる。
- Language Client は `file` スキームの `**/*.hmf` と `**/*.mcfunction` をパターンで選ぶ。`.mcfunction` の言語 ID、ファイル関連付け、文法は既存の環境に委ねる。HMF の候補には Storage ID またはフィールド型を表示する。通常の補完では VS Code がプロバイダーの呼び出し順を決める。候補が競合する環境でも使えるように、`HMF: Storage の補完` コマンドを用意する。このコマンドは同じ LSP 接続の HMF 専用リクエストで候補を取得し、Quick Pick の選択結果を現在の編集位置に適用する。候補取得後に対象文書の版や選択位置が変われば、編集を取り消して文書に適用しない。

### 16.2 拡張と解析器の役割

| 構成 | 担当 |
|---|---|
| `packages/vscode` | 拡張の起動、Language Client、設定とファイル監視、HMF 文法、VSIX パッケージング |
| `packages/language-server` | ドキュメント同期、パックごとの索引、LSP の補完・ホバー・定義ジャンプ・診断 |
| `packages/core` | HMF 宣言の解析、型解決、構造体と Storage の照合 |
| `packages/minecraft` | MVP 対象コマンド、NBT パス、SNBT の解析とソース範囲の抽出 |

拡張は同梱する Node.js 用 Language Server を IPC で起動する。解析器は VS Code API に依存せず、文字列とソース範囲を受け渡す。VS Code の停止時にはクライアントとサーバーを終了する。

### 16.3 パックの検出と変更の反映

最も近い祖先の `pack.mcmeta` をパックの境界とする。ワークスペース内の各パックを独立して索引化し、`hmf.config.json` の `include` と `exclude` はパックのルートから解決する。対象の `.mcfunction` はそのパックの `data/` 以下にあるものとする。別パックで同じ Storage ID を使っていても、それぞれの宣言を参照する。

初回に対象の `.hmf` を読み込む。パックの境界を示す `pack.mcmeta` の作成・削除も索引更新の対象とする。開いているファイルは未保存のテキストを優先し、閉じた時点でディスク上の内容に戻す。未保存の編集でヘッダーにエラーが生じた場合は、その編集バッファからの索引更新を保留し、ディスク上に正常な定義があれば利用側の解析に使う。ヘッダー自身には編集バッファのエラーを表示する。保存済みのヘッダーも無効な場合は、不正な定義に依存する利用箇所の診断を抑止する。宣言元を特定できない構文エラーがあるパックでは、その間だけ未宣言 Storage の警告も抑止する。明示的なファイル削除ではディスク由来の宣言を索引から除去する。ファイルの作成・変更・削除、設定変更、ワークスペースフォルダーの追加・削除を検知し、影響するパックの索引を更新する。更新後は開いている文書を再検査し、解消済みの診断を消す。解析中に文書や索引が更新された場合は古い結果を破棄する。

### 16.4 MVP の編集体験

初版で受理する HMF の宣言は、ファイル冒頭の必須 `namespace`、`struct`、インライン形式と型指定形式の `storage` とする。フィールド型には §5.2 のプリミティブ型と構造体を使える。同一パック内ではファイルをまたいで型を参照できる。同じ名前空間では短縮名と完全修飾名、別の名前空間では完全修飾名を使う。型指定形式の Storage には構造体を指定する。未対応の宣言や型構文（`extends` を含む）には対象箇所に HMF1001 を出し、通常の参照解決で見つからない型は HMF2001 とする。同一パック内で同じ Storage ID が複数回宣言された場合は HMF2002 を出し、その ID の利用側診断を抑止する。重複フィールドは HMF2002、直接・間接を問わず循環する構造体参照は HMF2004 とする。プリミティブ型名や予約語（`namespace`、`struct`、`storage` など）を型名として宣言した場合は HMF2002 とする。

**診断の抑止則**：診断の根拠となる宣言（Storage、struct、フィールド型）がすべて有効なときだけ、型診断を出す。重複した Storage ID、循環する構造体、未解決の型、構文エラーのある宣言に依存する箇所は、この規則により診断を抑止する。以降および §16.3 の個別の抑止規定は、この規則の適用例である。

対象コマンドは行頭の `data modify storage <id> <path> set value <SNBT>` とする。MVP のパスは、HMF のフィールド識別子をドットで連結した参照に限る。想定する利用者設定はローカルのフォルダーを開いたデスクトップ版 VS Code とする。コメント、マクロ行、`execute` 配下、リスト添字、その他の更新形式は解析対象外とする。

- Storage ID とフィールド名を補完する。たとえば `game:runtime player.` の直後には `name`、`hp`、`level` を出す。コマンドの後半を書き終える前にも補完できるよう、カーソルまでの入力から候補を求める。ドットをフィールド補完のトリガーに登録し、Storage ID とフィールドは手動補完にも対応する。候補の挿入では入力途中の要素だけを置き換える。
- Storage ID とフィールドにホバーすると宣言型を表示する。「定義へ移動」で対応する `.hmf` の宣言を開く。
- Problems ビューに出所 `HMF` と診断コードを表示する。値の型違いでは SNBT の値、未宣言フィールドでは該当するパス要素に範囲を絞る。

| 入力 | 既定モードでの結果 |
|---|---|
| `player.hp set value 20` | 診断なし |
| `player.hp set value "hello"` | HMF3001 |
| `player.money set value 100` | HMF3002 |
| `player.hp.x set value 1` | HMF3002。`x` に範囲を絞る |
| `player set value {name:"Steve",hp:20}` | HMF3003。必須の `level` が欠落 |
| `player set value {name:"Steve",hp:20,level:1,money:100}` | HMF3002。MVP では構造体を閉じたフィールド集合として扱う |
| 未宣言の Storage への代入 | 診断なし |
| MVP の対象外のコマンド・パス | 診断なし |

`normal` では上表の診断を適用する。 `basic` では HMF3001 のみを `.mcfunction` に表示し、`off` では `.mcfunction` への型診断を停止する。`strict` では、対応形式で使われた未宣言の Storage に HMF5001 を警告する。`unknownStorage` と `unknownField` を明示した場合は、`normal` と `strict` の該当診断の重大度または無効化を上書きする。設定例の `unknownStorage: "ignore"` を指定した場合、`strict` でも未宣言 Storage の警告は出ない。未完・不正な SNBT には HMF の型診断を出さない。3 種の専用配列は対応する NBT 配列型として扱う。`compound` は任意の Compound を、`any` は任意の有効な SNBT 値を許容する。`bool` は `0b`、`1b`、`true`、`false` を許容する（`true` と `false` は SNBT 上で Byte の 1 と 0 に相当する）。`2b` や int の `1` は HMF3001 とする。他のプリミティブ型は §5.2 の NBT 型と照合し、SNBT の構文が有効でも HMF 宣言と型が異なる場合は HMF3001 とする。初版の診断は対象コマンドに対する型検査であり、Minecraft のバージョンによる構文差やレジストリの検査は将来対応とする。マクロ引数、暗黙の数値変換、Minecraft バージョンの設定は、対応機能の実装時に有効にする。

数値リテラルのサフィックスは大文字・小文字を区別しない。サフィックスなしの整数は int、小数点を含みサフィックスなしの数は double とし、`b`、`s`、`L`、`f`、`d` で byte、short、long、float、double を指定する。形式が有効でも宣言型と異なる場合は HMF3001 とする。16 進表記などバージョンに依存する形式は解析不能として診断しない。

パスがプリミティブ型のフィールドに達した後に要素が続く場合（`player.hp.x` など）は、続く要素に HMF3002 を出す。構造体で終わるパスは、その構造体に対する値として検査する。

### 16.5 実装順と受け入れ条件

1. HMF の宣言解析と Storage の索引を作り、§13 と §16.4 の入力で期待する診断コードと範囲を確認する。別ファイルの型解決、型の循環、Storage ID の重複、未完の SNBT、strict と重大度設定の優先順位もテストする。
2. VS Code 拡張とサーバーを接続する。Extension Development Host で Datapack を開き、`.hmf` を開く前から `.mcfunction` の補完・定義ジャンプ・診断が動くことを確認する。
3. 開いたヘッダーで `hp` の型を未保存のまま変更し、別タブの診断が更新されることを確認する。ヘッダーの未保存の構文エラーが利用側へ波及しないこと、変更の取り消しや宣言ファイルの削除で従来の診断が更新されること、二つのパックの同名 Storage が混ざらないことも確認する。
4. `.mcfunction` に言語 ID を割り当てる別の拡張がある環境でも、既存の言語モードが維持されることを確認する。通常の補完は他のプロバイダーが候補を返す場合と返さない場合に確認し、どちらの場合でも HMF 専用コマンドで候補を取得して挿入できることを受け入れ条件とする。
5. VSIX を生成して新規プロファイルにインストールし、外部のサーバーを手動で起動せずに上記の機能が使えることを確認する。

### 16.6 参照資料

- [VS Code の起動イベント](https://code.visualstudio.com/api/references/activation-events)
- [VS Code のドキュメントセレクター](https://code.visualstudio.com/api/references/document-selector)
- [VS Code の補完プロバイダー](https://code.visualstudio.com/api/references/vscode-api#languages.registerCompletionItemProvider)
- [VS Code の Language Server 拡張ガイド](https://code.visualstudio.com/api/language-extensions/language-server-extension-guide)

## 17. プロジェクトの定義

HMFは、Minecraft DatapackにおけるNBTデータ構造とリソース間のインターフェースを宣言し、既存の `.mcfunction` に静的型検査と開発支援を提供する言語拡張である。新しい実行言語ではなく、既存のMinecraftコマンドを型のある開発環境で扱うことを目的とする。
