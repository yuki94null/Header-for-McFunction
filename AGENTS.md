# HMF の作業ガイド

利用手順は [README.md](README.md)、宣言と解析の仕様は [HMF-spec.md](HMF-spec.md)、配布ビルドは [docs/RELEASE.md](docs/RELEASE.md) を参照する。Claude の更新案は設計を検討したときの資料として保存している。現行の挙動は実装とテストで確認する。

| 変更箇所 | 主な責務 |
| --- | --- |
| `packages/core` | ヘッダーの構文解析、宣言と型の索引 |
| `packages/minecraft` | コマンド、SNBT、NBT パス、型診断、補完や参照に使う位置情報 |
| `packages/project` | パック探索、設定、依存関係、リソース索引、CLI と LSP が共有する解析 |
| `packages/language-server` | 開いた文書とディスクの同期、診断、補完、定義、参照、名前変更 |
| `packages/cli` | 保存済みパックの検査、SNBT からの型宣言生成 |
| `packages/vscode` | LSP クライアント、TextMate 文法、補完コマンド。拡張マニフェストはルートの `package.json` |

- 実行用の `.mcfunction` はバニラ構文を保つ。型が確定する条件を確認してから不一致や未定義の診断を追加する。Block の型を使う場合は条件と対象の座標を同じ実行位置で照合する。
- パック境界は最も近い `pack.mcmeta` で決まる。パックをまたぐ解析では `dependencies` と依存元・依存先の区別を保つ。型名変更では、影響するパックの宣言衝突と未保存の編集を確認する。
- CLI と LSP に共通する設定や解析は共有実装を使う。設定項目を変更するときは `packages/project/hmf.config.schema.json`、設定の検証、利用者向けの記述を一緒に確認する。
- `npm test` は型解析と LSP・CLI の統合テストを実行する。 `examples/` には診断を確認するために意図的に無効なコマンドがある。修正する際は対応する期待値も確認する。
- 配布前に `npm run package` と `pwsh -NoProfile -File scripts/test-vsix.ps1` を実行する。利用者に影響する変更は [CHANGELOG.md](CHANGELOG.md) にまとめる。
