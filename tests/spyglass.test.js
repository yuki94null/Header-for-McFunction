const assert = require('node:assert/strict');
const vscode = require('vscode');

async function eventually(check, attempts = 60) {
    let reason;
    for (let attempt = 0; attempt < attempts; attempt++) {
        try { return await check(); }
        catch (error) { reason = error; }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw reason;
}

async function run() {
    const root = vscode.workspace.workspaceFolders[0].uri;
    const main = vscode.Uri.joinPath(root, 'data/game/function/main.mcfunction');
    const give = vscode.Uri.joinPath(root, 'data/game/function/give_demo.mcfunction');
    const mainDoc = await vscode.workspace.openTextDocument(main);
    const giveDoc = await vscode.workspace.openTextDocument(give);
    await vscode.window.showTextDocument(giveDoc);
    const spyglass = vscode.extensions.getExtension('spgoding.datapack-language-server');
    const hmf = vscode.extensions.getExtension('yuki94null.header-for-mcfunction');
    assert.ok(spyglass && hmf);
    await eventually(() => assert.ok(spyglass.isActive && hmf.isActive));
    await eventually(() => {
        const hmfIssues = vscode.languages.getDiagnostics(main).filter(item => item.source === 'HMF');
        assert.ok(hmfIssues.some(item => item.code === 'HMF3001'));
        const giveIssues = vscode.languages.getDiagnostics(give);
        assert.ok(giveIssues.some(item => /spyglass/i.test(item.source || '')));
        assert.ok(giveIssues.every(item => item.source !== 'HMF'));
    });
    await eventually(async () => {
        const legend = await vscode.commands.executeCommand('vscode.provideDocumentSemanticTokensLegend', give);
        const coloring = await vscode.commands.executeCommand('vscode.provideDocumentSemanticTokens', give);
        assert.ok(legend?.tokenTypes.includes('resourceLocation'), 'Spyglass supplies the .mcfunction color legend.');
        assert.ok(coloring?.data.length, 'Spyglass supplies .mcfunction semantic tokens.');
    });
    const givePos = new vscode.Position(1, giveDoc.lineAt(1).text.indexOf('[damage') + 1);
    const vanilla = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', give, givePos, '[');
    assert.ok(vanilla?.items.some(item => String(typeof item.label === 'string' ? item.label : item.label.label).includes('damage')));

    const editor = await vscode.window.showTextDocument(mainDoc);
    const start = mainDoc.positionAt(mainDoc.getText().length);
    assert.ok(await editor.edit(builder => builder.insert(start, '\ndata modify storage game:runtime player.h')));
    const end = mainDoc.positionAt(mainDoc.getText().length);
    editor.selection = new vscode.Selection(end, end);
    const regular = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', main, end);
    console.log('HMF automatic candidate with Spyglass: ' + Boolean(regular?.items.some(item => item.label === 'hp')));
    const picked = vscode.commands.executeCommand('hmf.storageCompletion');
    try {
        await eventually(async () => {
            await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
            assert.ok(mainDoc.getText().endsWith('player.hp'));
        }, 10);
    } finally {
        await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
        await picked;
    }
    console.log('HMF and Spyglass coexistence passed: ' + spyglass.packageJSON.version);
}

module.exports = { run };
