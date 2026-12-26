const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = require('vscode-languageserver/node');

test('isolates nested datapacks and refreshes diagnostics after deletion', { timeout: 10000 }, async () => {
    const base = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(base, 'hmf-test-'));
    const uri = file => pathToFileURL(file).href;
    function put(relative, text) {
        const file = path.join(root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        return file;
    }
    function pack(relative, type) {
        put(relative + '/pack.mcmeta', '{}');
        const header = put(relative + '/data/game/header/state.hmf',
            `namespace game; storage game:runtime { hp: ${type}; }`);
        const text = 'data modify storage game:runtime hp set value 1';
        const main = put(relative + '/data/game/function/main.mcfunction', text);
        return { header, main, text };
    }
    const first = pack('first', 'int');
    const second = pack('first/second', 'string');
    const closed = put('first/data/game/function/closed.mcfunction', first.text);
    const cliWithInput = (input, ...args) => spawnSync(process.execPath, [
        path.resolve(__dirname, '../packages/cli/index.js'), ...args
    ], { input, encoding: 'utf8', timeout: 8000 });
    const cli = (...args) => cliWithInput(undefined, ...args);
    const child = spawn(process.execPath, [path.resolve(__dirname, '../packages/language-server/index.js'), '--stdio'],
        { stdio: ['pipe', 'pipe', 'inherit'] });
    const connection = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
    const diagnostics = new Map();
    connection.onNotification('textDocument/publishDiagnostics', params => diagnostics.set(params.uri, params.diagnostics));
    connection.listen();
    async function waitFor(predicate) {
        for (let attempt = 0; attempt < 80; attempt++) {
            if (predicate()) return;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail('Expected diagnostics were not published.');
    }
    try {
        const failed = cli(root, '--format', 'json');
        assert.equal(failed.status, 1, failed.stderr);
        const batch = JSON.parse(failed.stdout);
        assert.equal(batch.packs, 2);
        assert.equal(batch.functions, 3);
        assert.deepEqual(batch.diagnostics.map(({ file, code, line }) => [file, code, line]),
            [['first/second/data/game/function/main.mcfunction', 'HMF3001', 1]]);
        assert.equal(cli(path.dirname(first.header)).status, 2);
        assert.equal(cli(root, '--format', 'invalid').status, 2);
        const inferred = cliWithInput('{amount:5}', 'infer', 'game:arguments', '-');
        assert.equal(inferred.status, 0, inferred.stderr);
        assert.match(inferred.stdout, /storage game:arguments \{\n    amount: int;/);
        const initialized = await connection.sendRequest('initialize', {
            processId: process.pid, rootUri: uri(root), capabilities: { workspace: { workspaceFolders: true } },
            workspaceFolders: [{ uri: uri(root), name: 'test' }]
        });
        await connection.sendNotification('initialized', {});
        for (const pack of [first, second]) {
            await connection.sendNotification('textDocument/didOpen', {
                textDocument: { uri: uri(pack.main), version: 1, text: pack.text, languageId: 'plaintext' }
            });
        }
        await waitFor(() => diagnostics.get(uri(second.main))?.[0]?.code === 'HMF3001');
        assert.deepEqual(diagnostics.get(uri(first.main)), []);
        const references = await connection.sendRequest('textDocument/references', {
            textDocument: { uri: uri(first.main) },
            position: { line: 0, character: first.text.indexOf(' hp ') + 1 },
            context: { includeDeclaration: true }
        });
        assert.deepEqual(references.map(item => item.uri).sort(), [uri(first.header), uri(first.main), uri(closed)].sort());
        const headerText = fs.readFileSync(first.header, 'utf8');
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: uri(first.header), version: 1, text: headerText, languageId: 'hmf' }
        });
        const fromHeader = await connection.sendRequest('textDocument/references', {
            textDocument: { uri: uri(first.header) },
            position: { line: 0, character: headerText.indexOf('hp') },
            context: { includeDeclaration: false }
        });
        assert.deepEqual(fromHeader.map(item => item.uri).sort(), [uri(first.main), uri(closed)].sort());
        const symbols = await connection.sendRequest('textDocument/documentSymbol', { textDocument: { uri: uri(first.header) } });
        assert.deepEqual(symbols.map(symbol => [symbol.name, symbol.children.map(child => child.name)]),
            [['game:runtime', ['hp']]]);
        await connection.sendNotification('textDocument/didClose', { textDocument: { uri: uri(first.header) } });
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: uri(closed), version: 1, text: '# unsaved comment', languageId: 'plaintext' }
        });
        const buffered = await connection.sendRequest('textDocument/references', {
            textDocument: { uri: uri(first.main) },
            position: { line: 0, character: first.text.indexOf(' hp ') + 1 },
            context: { includeDeclaration: false }
        });
        assert.deepEqual(buffered.map(item => item.uri), [uri(first.main)]);
        fs.unlinkSync(second.header);
        await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: uri(second.header), type: 3 }] });
        await waitFor(() => diagnostics.get(uri(second.main))?.length === 0);
        assert.equal(cli(root).status, 0);
        const config = put('first/second/hmf.config.json', '{"typeChecking":{"mode":"strict"}}');
        await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: uri(config), type: 1 }] });
        await waitFor(() => diagnostics.get(uri(second.main))?.[0]?.code === 'HMF5001');
        assert.equal(cli(root).status, 0);
        assert.equal(cli(root, '--warnings-as-errors').status, 1);
        assert.deepEqual(diagnostics.get(uri(first.main)), []);
        put('first/second/hmf.config.json', '{"typeChecking":{"mode":"typo"}}');
        await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: uri(config), type: 2 }] });
        await waitFor(() => diagnostics.get(uri(config))?.[0]?.code === 'HMF1001');
        const invalidSettings = cli(root, '--format', 'json');
        assert.equal(invalidSettings.status, 1, invalidSettings.stderr);
        assert.deepEqual(JSON.parse(invalidSettings.stdout).diagnostics.map(item => item.code), ['HMF1001']);
        put('first/second/hmf.config.json', '\uFEFF{"typeChecking":{"mode":"normal"}}');
        await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: uri(config), type: 2 }] });
        await waitFor(() => diagnostics.get(uri(config))?.length === 0);
        assert.equal(cli(root).status, 0);
        const signature = 'namespace game; function game:run { amount: int; } storage game:rename_args { amount: int; }';
        const renameHeader = put('first/data/game/header/macro.hmf', signature);
        const caller = put('first/data/game/function/caller.mcfunction', 'function game:run with storage game:rename_args');
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: uri(renameHeader), version: 1, text: signature, languageId: 'hmf' }
        });
        await connection.sendNotification('workspace/didChangeWatchedFiles', {
            changes: [{ uri: uri(renameHeader), type: 1 }, { uri: uri(caller), type: 1 }]
        });
        const renameParams = {
            textDocument: { uri: uri(renameHeader) },
            position: { line: 0, character: signature.indexOf('amount') }
        };
        for (let attempt = 0; attempt < 20; attempt++) {
            const prepared = await connection.sendRequest('textDocument/prepareRename', renameParams);
            if (prepared) break;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        await assert.rejects(connection.sendRequest('textDocument/rename', { ...renameParams, newName: 'total' }),
            /requires inline arguments/);
        put('third/pack.mcmeta', '{}');
        put('third/data/shared/header/types.hmf', 'namespace shared; struct Player { hp: int; }');
        put('first/hmf.config.json', '{"dependencies":["../third"]}');
        put('first/second/hmf.config.json', '{"dependencies":[".."]}');
        put('first/second/data/game/header/import.hmf', 'namespace game; storage game:consumer { player: shared:Player; }');
        put('first/second/data/game/function/import.mcfunction', 'data modify storage game:consumer player.hp set value "wrong"');
        const imported = cli(root, '--format', 'json');
        assert.equal(imported.status, 1, imported.stderr);
        assert.deepEqual(JSON.parse(imported.stdout).diagnostics.map(item => item.code), ['HMF3001']);
        const isolated = cli(path.join(root, 'first', 'second'), '--format', 'json');
        assert.equal(isolated.status, 1, isolated.stderr);
        assert.deepEqual(JSON.parse(isolated.stdout).diagnostics.map(item => item.code), ['HMF5003']);
        put('third/hmf.config.json', '{"dependencies":["../first"]}');
        const circular = cli(root, '--format', 'json');
        assert.equal(circular.status, 1, circular.stderr);
        assert.ok(JSON.parse(circular.stdout).diagnostics.some(item =>
            item.code === 'HMF5003' && item.message.includes('Circular')));
        const drawingHeaderSource = 'namespace game; struct Pair { value: int; } type Alias = Pair; enum Mode: int { On = 1 } ' +
            'storage game:draw { x: int?; y: int?; } function game:draw { x: int; y: int; }';
        const drawingHeader = put('first/data/game/header/draw.hmf', drawingHeaderSource);
        const drawingSource = [
            'data modify storage game:draw x set value 1',
            'data modify storage game:draw y set value 2',
            'return run function game:draw with storage game:draw',
            'execute if data storage game:draw x run function game:draw with storage game:draw',
            'data modify storage game:draw x set compute default float 1.5',
            'execute store result storage game:draw x double 1 run data get storage game:draw x'
        ].join('\n');
        const drawing = put('first/data/game/function/draw.mcfunction', drawingSource);
        await connection.sendNotification('workspace/didChangeWatchedFiles', {
            changes: [{ uri: uri(drawingHeader), type: 1 }, { uri: uri(drawing), type: 1 }]
        });
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: uri(drawing), version: 1, text: drawingSource, languageId: 'plaintext' }
        });
        const expectedDrawingDiagnostics = [[4, 'HMF4001'], [5, 'HMF3001'], [6, 'HMF3001']];
        await waitFor(() => diagnostics.get(uri(drawing))?.length === expectedDrawingDiagnostics.length);
        assert.deepEqual(diagnostics.get(uri(drawing)).map(item => [item.range.start.line + 1, item.code]),
            expectedDrawingDiagnostics);
        const checkedDrawing = cli(root, '--format', 'json');
        assert.equal(checkedDrawing.status, 1, checkedDrawing.stderr);
        assert.deepEqual(JSON.parse(checkedDrawing.stdout).diagnostics
            .filter(item => item.file === 'first/data/game/function/draw.mcfunction').map(item => [item.line, item.code]),
        expectedDrawingDiagnostics);
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: uri(drawingHeader), version: 1, text: drawingHeaderSource, languageId: 'hmf' }
        });
        const document = { uri: uri(drawingHeader) };
        const completion = await connection.sendRequest('textDocument/completion', {
            textDocument: document, position: { line: 0, character: drawingHeaderSource.indexOf('= Pair') + 4 }
        });
        assert.deepEqual(completion.map(item => item.label), ['Pair']);
        const semantic = await connection.sendRequest('textDocument/semanticTokens/full', { textDocument: document });
        const { tokenTypes } = initialized.capabilities.semanticTokensProvider.legend;
        const decoded = [];
        let character = 0;
        for (let offset = 0; offset < semantic.data.length; offset += 5) {
            const [, delta, length, type, modifiers] = semantic.data.slice(offset, offset + 5);
            character += delta;
            decoded.push([drawingHeaderSource.slice(character, character + length), tokenTypes[type], modifiers]);
        }
        assert.deepEqual(decoded.filter(([name]) => ['Pair', 'value', 'On'].includes(name)),
            [['Pair', 'struct', 1], ['value', 'property', 1], ['Pair', 'struct', 0], ['On', 'enumMember', 1]]);

        // Workspace symbols (Ctrl+T)
        const workspaceSymbolResults = await connection.sendRequest('workspace/symbol', { query: 'Pair' });
        assert.ok(workspaceSymbolResults.some(s => s.name === 'game:Pair'));

        // Field rename (F2) on struct Pair.value -> Pair.amount
        const renamePos = { line: 0, character: drawingHeaderSource.indexOf('value: int;') + 1 };
        const prepared = await connection.sendRequest('textDocument/prepareRename', { textDocument: document, position: renamePos });
        assert.equal(prepared.placeholder, 'value');
        const renamed = await connection.sendRequest('textDocument/rename', { textDocument: document, position: renamePos, newName: 'amount' });
        assert.ok(renamed.documentChanges.some(c => c.textDocument.uri === uri(drawingHeader)
            && c.edits.some(e => e.newText === 'amount')));

        // Signature help & Quick Fix (HMF4001) on inline macro call
        const callSource = 'function game:draw {x: 1}';
        const callFile = put('first/data/game/function/sig.mcfunction', callSource);
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: uri(callFile), version: 1, text: callSource, languageId: 'plaintext' }
        });
        await waitFor(() => diagnostics.get(uri(callFile))?.some(d => d.code === 'HMF4001'));
        const sig = await connection.sendRequest('textDocument/signatureHelp', {
            textDocument: { uri: uri(callFile) }, position: { line: 0, character: callSource.indexOf('{') + 1 }
        });
        assert.ok(sig?.signatures?.[0]?.label.includes('y: int'));
        const actions = await connection.sendRequest('textDocument/codeAction', {
            textDocument: { uri: uri(callFile) },
            range: diagnostics.get(uri(callFile))[0].range,
            context: { diagnostics: diagnostics.get(uri(callFile)) }
        });
        assert.ok(actions.some(a => a.title.includes("'y'")));

        // Inlay hints & CodeLens
        const hints = await connection.sendRequest('textDocument/inlayHint', {
            textDocument: { uri: uri(drawing) },
            range: { start: { line: 0, character: 0 }, end: { line: 5, character: 0 } }
        });
        assert.ok(hints.some(h => h.label === ': int?'));
        const lenses = await connection.sendRequest('textDocument/codeLens', { textDocument: document });
        assert.ok(lenses.some(l => l.command?.title.includes('type ref')));

        // @deprecated annotation diagnostic
        const depHeaderSrc = 'namespace game; /// @deprecated Use new_fn instead\nfunction game:old_fn { x: int; }';
        const depHeader = put('first/data/game/header/deprecated.hmf', depHeaderSrc);
        const depFnSrc = 'function game:old_fn {x: 1}';
        const depFn = put('first/data/game/function/use_old.mcfunction', depFnSrc);
        await connection.sendNotification('workspace/didChangeWatchedFiles', {
            changes: [{ uri: uri(depHeader), type: 1 }, { uri: uri(depFn), type: 1 }]
        });
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: uri(depFn), version: 1, text: depFnSrc, languageId: 'plaintext' }
        });
        await waitFor(() => diagnostics.get(uri(depFn))?.some(d => d.tags?.includes(2)));
        assert.ok(diagnostics.get(uri(depFn)).some(d => d.message.includes('Use new_fn instead')));

        await connection.sendRequest('shutdown');
        await connection.sendNotification('exit');
    } finally {
        connection.dispose();
        child.kill();
        const safeRoot = fs.realpathSync(root);
        if (path.dirname(safeRoot) === base && path.basename(safeRoot).startsWith('hmf-test-')) {
            fs.rmSync(safeRoot, { recursive: true, force: true });
        }
    }
});
