const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

async function eventually(check) {
    let lastError;
    for (let attempt = 0; attempt < 60; attempt++) {
        try { return await check(); }
        catch (error) { lastError = error; }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw lastError;
}

async function run() {
    const root = vscode.workspace.workspaceFolders[0].uri;
    const main = vscode.Uri.joinPath(root, 'data/game/function/main.mcfunction');
    const header = vscode.Uri.joinPath(root, 'data/game/header/player.hmf');
    const extension = vscode.extensions.getExtension('yuki94null.header-for-mcfunction');
    const doc = await vscode.workspace.openTextDocument(main);
    const editor = await vscode.window.showTextDocument(doc);
    const language = doc.languageId;
    await eventually(() => assert.equal(extension.isActive, true));
    const diagnoses = () => vscode.languages.getDiagnostics(main).filter(item => item.source === 'HMF');
    await eventually(() => assert.deepEqual(diagnoses().map(item => [item.range.start.line, item.code]),
        [[1, 'HMF3001'], [2, 'HMF3002'], [3, 'HMF3002']]));
    assert.equal(doc.languageId, language);

    const line = doc.lineAt(0).text;
    const at = new vscode.Position(0, line.indexOf('.hp') + 1);
    const proposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', main, at, '.');
    assert.ok(proposals.items.some(item => item.label === 'hp'));
    const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', main, at);
    assert.equal((definitions[0].uri ?? definitions[0].targetUri).fsPath, header.fsPath);
    const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', main, at);
    assert.ok(hovers.some(hover => hover.contents.some(item => item.value.includes('int'))));

    const competing = vscode.languages.registerCompletionItemProvider(
        { scheme: 'file', language },
        { provideCompletionItems: () => [new vscode.CompletionItem('competing-extension')] }
    );
    try {
        const appendAt = doc.positionAt(doc.getText().length);
        assert.ok(await editor.edit(builder => builder.insert(appendAt, '\ndata modify storage game:runtime player.h')));
        const end = doc.positionAt(doc.getText().length);
        editor.selection = new vscode.Selection(end, end);
        const selection = vscode.commands.executeCommand('hmf.storageCompletion');
        try {
            await eventually(async () => {
                await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
                assert.ok(doc.getText().endsWith('player.hp'));
            });
        } finally {
            await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
            await selection;
        }
        assert.ok(await editor.edit(builder => builder.delete(new vscode.Range(appendAt, doc.positionAt(doc.getText().length)))));
    } finally {
        competing.dispose();
    }

    const hmf = await vscode.workspace.openTextDocument(header);
    const headerEditor = await vscode.window.showTextDocument(hmf);
    const field = hmf.getText().indexOf('hp: int');
    const fieldRange = new vscode.Range(hmf.positionAt(field + 4), hmf.positionAt(field + 7));
    assert.ok(await headerEditor.edit(builder => builder.replace(fieldRange, 'string')));
    await eventually(() => assert.equal(diagnoses().find(item => item.code === 'HMF3001')?.range.start.line, 0));
    const brace = hmf.getText().indexOf('}');
    assert.ok(await headerEditor.edit(builder => builder.delete(new vscode.Range(hmf.positionAt(brace), hmf.positionAt(brace + 1)))));
    await eventually(() => {
        assert.ok(vscode.languages.getDiagnostics(header).some(item => item.code === 'HMF1001'));
        assert.equal(diagnoses().find(item => item.code === 'HMF3001')?.range.start.line, 1);
    });
    await vscode.window.showTextDocument(doc, editor.viewColumn);
    const commands = await vscode.commands.getCommands();
    assert.ok(commands.includes('hmf.storageCompletion'));
    const call = vscode.Uri.joinPath(root, 'data/game/function/call_demo.mcfunction');
    const callDoc = await vscode.workspace.openTextDocument(call);
    await vscode.window.showTextDocument(callDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(call)
        .filter(item => item.source === 'HMF').map(item => item.code), ['HMF4002', 'HMF4001', 'HMF4003', 'HMF4002']));
    const argument = new vscode.Position(0, callDoc.lineAt(0).text.indexOf('amount'));
    const macroProposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', call, argument, '{');
    assert.ok(macroProposals.items.some(item => item.label === 'amount'));
    const macroDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', call, argument);
    assert.equal(path.basename((macroDefinitions[0].uri ?? macroDefinitions[0].targetUri).fsPath), 'functions.hmf');
    const storageCall = vscode.Uri.joinPath(root, 'data/game/function/storage_call_demo.mcfunction');
    const storageCallDoc = await vscode.workspace.openTextDocument(storageCall);
    await vscode.window.showTextDocument(storageCallDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(storageCall)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[2, 'HMF4002'], [2, 'HMF4001'], [3, 'HMF4002']]));
    const sourcePath = new vscode.Position(0, storageCallDoc.lineAt(0).text.lastIndexOf('args'));
    const sourceProposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', storageCall, sourcePath);
    assert.ok(sourceProposals.items.some(item => item.label === 'args'));
    const sourceDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', storageCall, sourcePath);
    assert.equal(path.basename((sourceDefinitions[0].uri ?? sourceDefinitions[0].targetUri).fsPath), 'functions.hmf');
    const classCall = vscode.Uri.joinPath(root, 'data/game/function/class_demo.mcfunction');
    const classDoc = await vscode.workspace.openTextDocument(classCall);
    await vscode.window.showTextDocument(classDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(classCall)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[2, 'HMF4002'], [3, 'HMF4001'], [5, 'HMF3001']]));
    const methodId = new vscode.Position(1, classDoc.lineAt(1).text.indexOf('game:'));
    const methods = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', classCall, methodId);
    assert.ok(methods.items.some(item => item.label === 'game:fighter/damage'));
    const methodDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', classCall, methodId);
    assert.equal(path.basename((methodDefinitions[0].uri ?? methodDefinitions[0].targetUri).fsPath), 'player_class.hmf');
    const inheritedCall = vscode.Uri.joinPath(root, 'data/game/function/inheritance_demo.mcfunction');
    const inheritedDoc = await vscode.workspace.openTextDocument(inheritedCall);
    await vscode.window.showTextDocument(inheritedDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(inheritedCall)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]), [[1, 'HMF3001']]));
    const fieldPosition = new vscode.Position(0, inheritedDoc.lineAt(0).text.indexOf(' hp ') + 1);
    const inheritedProposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', inheritedCall, fieldPosition);
    assert.ok(inheritedProposals.items.some(item => item.label === 'hp'));
    const inheritedDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', inheritedCall, fieldPosition);
    assert.equal(path.basename((inheritedDefinitions[0].uri ?? inheritedDefinitions[0].targetUri).fsPath), 'inheritance.hmf');
    assert.equal((inheritedDefinitions[0].range ?? inheritedDefinitions[0].targetSelectionRange).start.line, 3);
    const listCall = vscode.Uri.joinPath(root, 'data/game/function/list_demo.mcfunction');
    const listDoc = await vscode.workspace.openTextDocument(listCall);
    await vscode.window.showTextDocument(listDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(listCall)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]), [[1, 'HMF3001'], [3, 'HMF3001']]));
    const listField = new vscode.Position(2, listDoc.lineAt(2).text.indexOf('.hp') + 1);
    const listProposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', listCall, listField, '.');
    assert.ok(listProposals.items.some(item => item.label === 'hp'));
    const listDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', listCall, listField);
    assert.equal(path.basename((listDefinitions[0].uri ?? listDefinitions[0].targetUri).fsPath), 'lists.hmf');
    const advanced = vscode.Uri.joinPath(root, 'data/game/function/advanced_types_demo.mcfunction');
    const advancedDoc = await vscode.workspace.openTextDocument(advanced);
    await vscode.window.showTextDocument(advancedDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(advanced)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[2, 'HMF3001'], [3, 'HMF3004'], [6, 'HMF3003']]));
    const measure = new vscode.Position(1, advancedDoc.lineAt(1).text.indexOf('.time') + 1);
    const measures = await vscode.commands.executeCommand('vscode.executeHoverProvider', advanced, measure);
    assert.ok(measures.some(hover => hover.contents.some(item => item.value.includes('Measurement'))));
    const enumValue = new vscode.Position(3, advancedDoc.lineAt(3).text.indexOf('"paused"'));
    const enumProposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', advanced, enumValue);
    assert.ok(enumProposals.items.some(item => item.label === '"active"'));
    const scoreboard = vscode.Uri.joinPath(root, 'data/game/function/scoreboard_demo.mcfunction');
    const scoreboardDoc = await vscode.workspace.openTextDocument(scoreboard);
    await vscode.window.showTextDocument(scoreboardDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(scoreboard)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[5, 'HMF3001'], [7, 'HMF3004']]));
    const objective = new vscode.Position(4, scoreboardDoc.lineAt(4).text.indexOf('game.alive'));
    const objectives = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', scoreboard, objective);
    assert.ok(objectives.items.some(item => item.label === 'game.alive'));
    const scoreDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', scoreboard, objective);
    assert.equal(path.basename((scoreDefinitions[0].uri ?? scoreDefinitions[0].targetUri).fsPath), 'scoreboard.hmf');
    const entity = vscode.Uri.joinPath(root, 'data/game/function/entity_demo.mcfunction');
    const entityDoc = await vscode.workspace.openTextDocument(entity);
    await vscode.window.showTextDocument(entityDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(entity)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[1, 'HMF3002'], [3, 'HMF3001']]));
    const entityField = new vscode.Position(0, entityDoc.lineAt(0).text.indexOf('.hp') + 1);
    const entityFields = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', entity, entityField, '.');
    assert.ok(entityFields.items.some(item => item.label === 'hp'));
    const entityDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', entity, entityField);
    assert.equal(path.basename((entityDefinitions[0].uri ?? entityDefinitions[0].targetUri).fsPath), 'entity.hmf');
    const block = vscode.Uri.joinPath(root, 'data/game/function/block_demo.mcfunction');
    const blockDoc = await vscode.workspace.openTextDocument(block);
    await vscode.window.showTextDocument(blockDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(block)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[1, 'HMF3002'], [3, 'HMF3001']]));
    const blockField = new vscode.Position(0, blockDoc.lineAt(0).text.indexOf('Items'));
    const blockFields = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', block, blockField);
    assert.ok(blockFields.items.some(item => item.label === 'Items'));
    const blockDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', block, blockField);
    assert.equal(path.basename((blockDefinitions[0].uri ?? blockDefinitions[0].targetUri).fsPath), 'blocks.hmf');
    const execute = vscode.Uri.joinPath(root, 'data/game/function/execute_demo.mcfunction');
    const executeDoc = await vscode.workspace.openTextDocument(execute);
    await vscode.window.showTextDocument(executeDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(execute)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[1, 'HMF3002'], [2, 'HMF3001'], [4, 'HMF3002'], [5, 'HMF3001']]));
    const executionField = new vscode.Position(0, executeDoc.lineAt(0).text.indexOf('.hp') + 1);
    const executionFields = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', execute, executionField, '.');
    assert.ok(executionFields.items.some(item => item.label === 'hp'));
    const executeDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', execute, executionField);
    assert.equal(path.basename((executeDefinitions[0].uri ?? executeDefinitions[0].targetUri).fsPath), 'entity.hmf');
    const references = vscode.Uri.joinPath(root, 'data/game/function/minecraft_types_demo.mcfunction');
    const referencesDoc = await vscode.workspace.openTextDocument(references);
    await vscode.window.showTextDocument(referencesDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(references)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]),
    [[2, 'HMF3001'], [5, 'HMF3001'], [6, 'HMF3001'], [8, 'HMF3001']]));
    const reward = new vscode.Position(1, referencesDoc.lineAt(1).text.indexOf('reward'));
    const resourceHover = await vscode.commands.executeCommand('vscode.executeHoverProvider', references, reward);
    assert.ok(resourceHover.some(hover => hover.contents.some(item =>
        item.value.replace(/\\([<>])/g, '$1').replaceAll('&lt;', '<').replaceAll('&gt;', '>').includes('resource<item>'))));
    const items = vscode.Uri.joinPath(root, 'data/game/function/items_demo.mcfunction');
    const itemsDoc = await vscode.workspace.openTextDocument(items);
    await vscode.window.showTextDocument(itemsDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(items)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]), [[1, 'HMF3001'], [2, 'HMF3001']]));
    const component = new vscode.Position(2, itemsDoc.lineAt(2).text.indexOf('."minecraft:damage"') + 1);
    const components = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', items, component, '.');
    assert.ok(components.items.some(item => item.label === 'minecraft:damage'
        && (item.textEdit?.newText ?? item.insertText) === '"minecraft:damage"'));
    const give = vscode.Uri.joinPath(root, 'data/game/function/give_demo.mcfunction');
    const giveDoc = await vscode.workspace.openTextDocument(give);
    await vscode.window.showTextDocument(giveDoc);
    assert.deepEqual(vscode.languages.getDiagnostics(give).filter(item => item.source === 'HMF'), []);
    const giveComponent = new vscode.Position(1, giveDoc.lineAt(1).text.indexOf('[damage') + 1);
    const giveComponents = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', give, giveComponent, '[');
    assert.ok(!giveComponents?.items.some(item => item.label === 'minecraft:damage'));
    const macroBody = vscode.Uri.joinPath(root, 'data/game/function/macro_demo.mcfunction');
    const macroBodyDoc = await vscode.workspace.openTextDocument(macroBody);
    await vscode.window.showTextDocument(macroBodyDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(macroBody)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]), [[1, 'HMF4003']]));
    const macroPosition = new vscode.Position(0, macroBodyDoc.lineAt(0).text.indexOf('$(amount)') + 2);
    const macroBodyProposals = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', macroBody, macroPosition, '(');
    assert.ok(macroBodyProposals.items.some(item => item.label === 'amount'));
    const macroBodyDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', macroBody, macroPosition);
    assert.equal(path.basename((macroBodyDefinitions[0].uri ?? macroBodyDefinitions[0].targetUri).fsPath), 'functions.hmf');
    const macroUses = await vscode.commands.executeCommand('vscode.executeReferenceProvider', macroBody,
        new vscode.Position(0, macroBodyDoc.lineAt(0).text.indexOf('$(target)') + 2));
    assert.deepEqual(macroUses.filter(location => location.uri.fsPath === macroBody.fsPath)
        .map(location => location.range.start.line).sort(), [0, 1]);
    const functionsHeader = vscode.Uri.joinPath(root, 'data/game/header/functions.hmf');
    const functionsDoc = await vscode.workspace.openTextDocument(functionsHeader);
    const functionSymbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', functionsHeader);
    const macroSymbol = functionSymbols.find(symbol => symbol.name === 'game:macro_demo');
    const targetParameter = macroSymbol?.children.find(symbol => symbol.name === 'target');
    assert.ok(targetParameter);
    await eventually(async () => {
        const uses = await vscode.commands.executeCommand('vscode.executeReferenceProvider', functionsDoc.uri,
            targetParameter.selectionRange.start);
        assert.equal(uses.filter(location => location.uri.fsPath === macroBody.fsPath).length, 2);
    });
    const rename = await vscode.commands.executeCommand('vscode.executeDocumentRenameProvider',
        functionsHeader, targetParameter.selectionRange.start, 'recipient');
    const changed = Object.fromEntries(rename.entries().map(([uri, edits]) => [
        path.basename(uri.fsPath), edits.map(edit => edit.newText)
    ]));
    assert.deepEqual(changed, {
        'functions.hmf': ['recipient'],
        'macro_demo.mcfunction': ['recipient', 'recipient'],
        'macro_demo_call.mcfunction': ['recipient', 'recipient']
    });
    const copy = vscode.Uri.joinPath(root, 'data/game/function/storage_copy_demo.mcfunction');
    const copyDoc = await vscode.workspace.openTextDocument(copy);
    await vscode.window.showTextDocument(copyDoc);
    await eventually(() => assert.deepEqual(vscode.languages.getDiagnostics(copy)
        .filter(item => item.source === 'HMF').map(item => [item.range.start.line, item.code]), [[2, 'HMF3001'], [4, 'HMF3001'], [7, 'HMF3001']]));
    const patch = new vscode.Position(7, copyDoc.lineAt(7).text.indexOf('game:copy_bad_patch'));
    const patchDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', copy, patch);
    assert.equal(path.basename((patchDefinitions[0].uri ?? patchDefinitions[0].targetUri).fsPath), 'storage_copy.hmf');
    const copySource = new vscode.Position(4, copyDoc.lineAt(4).text.lastIndexOf('label'));
    const sourceFields = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', copy, copySource);
    assert.ok(sourceFields.items.some(item => item.label === 'label'));
    const copyDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', copy, copySource);
    assert.equal(path.basename((copyDefinitions[0].uri ?? copyDefinitions[0].targetUri).fsPath), 'storage_copy.hmf');
    console.log('HMF extension smoke test passed for ' + path.basename(root.fsPath));
}

module.exports = { run };
