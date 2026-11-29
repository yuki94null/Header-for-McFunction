const vscode = require('vscode');
const { LanguageClient, TransportKind } = require('vscode-languageclient/node');

let client;
async function activate(context) {
    const module = context.asAbsolutePath('packages/language-server/index.js');
    const watchers = ['**/*.hmf', '**/pack.mcmeta', '**/hmf.config.json']
        .map(pattern => vscode.workspace.createFileSystemWatcher(pattern));
    watchers.push(vscode.workspace.createFileSystemWatcher('**/{function,functions,predicate,predicates}/**/*.{mcfunction,json}',
        false, true, false));
    context.subscriptions.push(...watchers);
    client = new LanguageClient('hmf', 'HMF', { module, transport: TransportKind.ipc }, {
        documentSelector: [
            { scheme: 'file', pattern: '**/*.hmf' },
            { scheme: 'file', pattern: '**/*.mcfunction' }
        ],
        synchronize: { fileEvents: watchers }
    });
    const started = client.start();
    context.subscriptions.push(vscode.commands.registerCommand('hmf.storageCompletion', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== 'file' || !editor.document.fileName.endsWith('.mcfunction')
            || editor.selections.length !== 1 || !editor.selection.isEmpty) return;
        const { document } = editor;
        const { active } = editor.selection;
        const version = document.version;
        await started;
        const items = await client.sendRequest('hmf/storageCompletion', {
            textDocument: client.code2ProtocolConverter.asTextDocumentIdentifier(document),
            position: client.code2ProtocolConverter.asPosition(active)
        });
        if (!items.length) {
            vscode.window.setStatusBarMessage('HMF: 補完候補がありません', 2500);
            return;
        }
        const selection = await vscode.window.showQuickPick(items, { placeHolder: 'HMF の補完候補を選択' });
        if (!selection || vscode.window.activeTextEditor !== editor || document.version !== version
            || editor.selections.length !== 1 || !editor.selection.isEmpty || !editor.selection.active.isEqual(active)) return;
        await editor.edit(builder => builder.replace(
            client.protocol2CodeConverter.asRange(selection.textEdit.range),
            selection.textEdit.newText
        ));
    }));
    await started;
}

function deactivate() {
    return client?.stop();
}

module.exports = { activate, deactivate };
