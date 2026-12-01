const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

async function run() {
    const root = vscode.workspace.workspaceFolders[0].uri;
    const config = vscode.Uri.joinPath(root, 'app/hmf.config.json');
    const configDoc = await vscode.workspace.openTextDocument(config);
    const configPosition = configDoc.positionAt(configDoc.getText().indexOf('warning') + 1);
    for (let attempt = 0; attempt < 60; attempt++) {
        const proposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', config, configPosition);
        if (proposals?.items.some(item => (item.label.label ?? item.label) === '"error"')) break;
        if (attempt === 59) assert.fail('The installed HMF configuration schema did not provide severity completions.');
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    const main = vscode.Uri.joinPath(root, 'app/data/game/function/main.mcfunction');
    const shared = vscode.Uri.joinPath(root, 'common/data/shared/header/types.hmf');
    const doc = await vscode.workspace.openTextDocument(main);
    await vscode.window.showTextDocument(doc);
    for (let attempt = 0; attempt < 60; attempt++) {
        const issues = vscode.languages.getDiagnostics(main).filter(item => item.source === 'HMF');
        if (issues.length === 1 && issues[0].code === 'HMF3001' && issues[0].range.start.line === 1) break;
        if (attempt === 59) assert.fail('Imported type was not applied.');
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    const hp = new vscode.Position(0, doc.lineAt(0).text.indexOf('.hp') + 1);
    const locations = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', main, hp);
    assert.equal(path.normalize((locations[0].uri ?? locations[0].targetUri).fsPath), path.normalize(shared.fsPath));
    const consumer = vscode.Uri.joinPath(root, 'app/data/game/header/storage.hmf');
    const consumerDoc = await vscode.workspace.openTextDocument(consumer);
    const sharedDoc = await vscode.workspace.openTextDocument(shared);
    const importedType = consumerDoc.positionAt(consumerDoc.getText().indexOf('shared:Player'));
    const declaredType = sharedDoc.positionAt(sharedDoc.getText().indexOf('Player'));
    for (let attempt = 0; attempt < 30; attempt++) {
        const types = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', consumer, importedType);
        if (types?.length) {
            assert.equal(path.normalize((types[0].uri ?? types[0].targetUri).fsPath), path.normalize(shared.fsPath));
            break;
        }
        if (attempt === 29) assert.fail('The imported type has no definition link.');
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    const typePosition = importedType.translate(0, 'shared:Pl'.length);
    const suggestions = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', consumer, typePosition);
    const importedSuggestion = suggestions.items.find(item => item.label === 'shared:Player');
    assert.ok(importedSuggestion, 'Imported HMF type is offered in the VS Code completion list.');
    assert.equal(consumerDoc.getText(importedSuggestion.range), 'shared:Player');
    const declarationPosition = consumerDoc.positionAt(consumerDoc.getText().length);
    const declarations = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', consumer, declarationPosition);
    const struct = declarations.items.find(item => item.label === 'struct');
    assert.ok(struct?.insertText instanceof vscode.SnippetString);
    assert.ok(struct.insertText.value.includes('${1:State}'));
    const legend = await vscode.commands.executeCommand('vscode.provideDocumentSemanticTokensLegend', consumer);
    const coloring = await vscode.commands.executeCommand('vscode.provideDocumentSemanticTokens', consumer);
    assert.ok(legend && coloring?.data.length, 'VS Code receives HMF semantic tokens.');
    const tokens = [];
    let line = 0;
    let character = 0;
    for (let offset = 0; offset < coloring.data.length; offset += 5) {
        const [deltaLine, deltaStart, length, type] = coloring.data.slice(offset, offset + 5);
        line += deltaLine;
        character = deltaLine ? deltaStart : character + deltaStart;
        tokens.push([consumerDoc.lineAt(line).text.slice(character, character + length), legend.tokenTypes[type]]);
    }
    assert.deepEqual(tokens, [['shared:Player', 'struct'], ['player', 'property']]);
    const functionLegend = await vscode.commands.executeCommand('vscode.provideDocumentSemanticTokensLegend', main);
    assert.equal(functionLegend, undefined, 'HMF does not register a semantic color provider for .mcfunction.');
    const uses = await vscode.commands.executeCommand('vscode.executeReferenceProvider', shared, declaredType);
    assert.ok(uses.some(item => item.uri.fsPath.toLowerCase() === consumer.fsPath.toLowerCase()
        && item.range.start.isEqual(importedType)), JSON.stringify(uses));
    const field = sharedDoc.positionAt(sharedDoc.getText().indexOf('hp'));
    const fieldUses = await vscode.commands.executeCommand('vscode.executeReferenceProvider', shared, field);
    assert.deepEqual(fieldUses.filter(item => item.uri.fsPath.toLowerCase() === main.fsPath.toLowerCase())
        .map(item => item.range.start.line).sort(), [0, 1]);
    const rename = await vscode.commands.executeCommand('vscode.executeDocumentRenameProvider', consumer, importedType, 'PlayerStats');
    const edits = rename.entries();
    assert.equal(edits.length, 2);
    for (const [uri, changes] of edits) {
        const source = uri.fsPath.toLowerCase() === shared.fsPath.toLowerCase() ? sharedDoc : consumerDoc;
        assert.equal(changes.length, 1);
        assert.equal(source.getText(changes[0].range), 'Player');
        assert.equal(changes[0].newText, 'PlayerStats');
    }
    const resources = vscode.Uri.joinPath(root, 'app/data/game/function/resource_demo.mcfunction');
    const resourceDoc = await vscode.workspace.openTextDocument(resources);
    await vscode.window.showTextDocument(resourceDoc);
    for (let attempt = 0; attempt < 60; attempt++) {
        const issues = vscode.languages.getDiagnostics(resources).filter(item => item.source === 'HMF');
        if (issues.length === 2) {
            assert.deepEqual(issues.map(item => [item.range.start.line, item.code]), [[1, 'HMF5001'], [3, 'HMF5001']]);
            break;
        }
        if (attempt === 59) assert.fail('Expected two unresolved resource diagnostics.');
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    const value = new vscode.Position(1, resourceDoc.lineAt(1).text.indexOf('"shared:hael"') + '"shared:'.length);
    const resourcesProposed = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', resources, value);
    assert.ok(resourcesProposed.items.some(item => item.label === '"shared:heal"'));
    const link = async (line, text, relativePath) => {
        const position = new vscode.Position(line, resourceDoc.lineAt(line).text.indexOf(text));
        const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', resources, position);
        const expected = vscode.Uri.joinPath(root, relativePath).fsPath.toLowerCase();
        assert.ok(definitions.some(item => (item.uri ?? item.targetUri).fsPath.toLowerCase() === expected));
    };
    await link(0, 'shared:heal', 'common/data/shared/function/heal.mcfunction');
    await link(2, 'shared:half', 'common/data/shared/predicate/half.json');
    console.log('HMF dependency smoke test passed.');
}

module.exports = { run };
