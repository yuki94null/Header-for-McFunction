# VSIX の作成と検証

ルートで Node.js 22 以降を使います。以下は Windows の PowerShell 7 での確認手順です。

```powershell
npm ci
npm test
npm run package
pwsh -NoProfile -File scripts/test-vsix.ps1
```

VSIX はルートの `header-for-mcfunction-<version>.vsix` に出力されます。バージョンは `package.json` と `package-lock.json` で一致させます。Windows 用の検証スクリプトは専用の VS Code プロファイルを作り、生成済みの VSIX をインストールします。同梱 CLI、Storage の診断と補完、共有型の定義・参照・名前変更をサンプル上で検証します。結果とログは `.vscode-test/release-*` に残ります。

```powershell
pwsh -NoProfile -File scripts/test-vsix.ps1 -CodeCommand 'C:/path/to/VSCode/bin/code.cmd'
pwsh -NoProfile -File scripts/test-vsix.ps1 -Spyglass
Get-FileHash ./header-for-mcfunction-0.33.0.vsix -Algorithm SHA256
```

`-CodeCommand` で最低対応版の VS Code を指定できます。`-Spyglass` は Marketplace から Spyglass をインストールし、両拡張を有効にした検証を追加します。配布前に VSIX の内容を確認する場合は `npx vsce ls --tree` を実行します。開発テストとサンプルはリポジトリに置き、VSIX には拡張・CLI・実行時依存を同梱します。

VSIX は VS Code から直接インストールできます。一般公開時は、プロジェクトの配布ライセンスと公開先を確定してください。Marketplace に掲載する場合は、公開権限のある Publisher とマニフェストの `publisher` を一致させます。[VS Code の公開手順](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
