const { fileURLToPath, pathToFileURL } = require('node:url');
const {
    createConnection, ProposedFeatures, TextDocuments, TextDocumentSyncKind, SymbolKind, ResponseError, LSPErrorCodes,
    SemanticTokensBuilder, InsertTextFormat
} = require('vscode-languageserver/node');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildIndex, parseHeader, completeHeader, typeReferences, availableTypeName, identifier } = require('../core');
const { inspectLine, complete, readSnbt, functionCall, resourceFilesAt } = require('../minecraft');
const {
    read, relative, inside, scanPack, listPackFiles, headerFilter, workspacePacks, headerPacks,
    documentSettings, inspectDocument, resourceCatalog, indexResource
} = require('../project');

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
let roots = [];
let packs = new Map();
const published = new Set();
let refreshTimer;
const toUri = file => pathToFileURL(file).href;
const uriKey = uri => {
    const file = fileURLToPath(uri);
    return process.platform === 'win32' ? file.toLowerCase() : file;
};
function sourceHeader(pack, uri) {
    const direct = pack.sourceDocuments.get(uri);
    if (direct) return direct;
    const key = uriKey(uri);
    return [...pack.sourceDocuments.values()].find(doc => uriKey(doc.uri) === key);
}
function openFiles() {
    return new Map(documents.all().filter(doc => doc.uri.startsWith('file:'))
        .map(doc => [toUri(fileURLToPath(doc.uri)), doc]));
}

function publish(uri, diagnostics, document) {
    connection.sendDiagnostics({ uri, diagnostics, version: document?.version });
    if (diagnostics.length) published.add(uri);
    else published.delete(uri);
}
function offsetRange(document, start, end) {
    return { start: document.positionAt(start), end: document.positionAt(end) };
}
function lineRange(line, start, end) {
    return { start: { line, character: start }, end: { line, character: end } };
}
function wireDiagnostic({ start, end, ...item }, range) {
    return { ...item, range: range(start, end) };
}
function rebuild() {
    const workspace = workspacePacks(roots);
    const filesByRoot = listPackFiles(workspace);
    packs = new Map();
    const live = new Set();
    const openDocuments = openFiles();
    const documentsByRoot = new Map();
    for (const [root, { settings }] of workspace) {
        const isHeader = headerFilter(root, settings);
        const headers = [];
        for (const file of filesByRoot.get(root)) {
            if (!isHeader(file)) continue;
            const saved = read(file);
            if (saved === null) continue;
            const canonical = toUri(file);
            const open = openDocuments.get(canonical);
            const uri = open?.uri ?? canonical;
            const savedDocument = TextDocument.create(uri, 'hmf', 0, saved);
            const document = open ?? savedDocument;
            headers.push({ input: { uri, saved, text: document.getText() }, document, savedDocument });
        }
        documentsByRoot.set(root, headers);
    }
    for (const [root, { file, settings, error, issues }] of workspace) {
        const configUri = toUri(file);
        const dependency = headerPacks(workspace, root);
        const configDiagnostics = [...issues, ...dependency.issues].map(message => ({
            source: 'HMF', severity: 1, code: 'HMF5003', message, range: lineRange(0, 0, 1)
        }));
        if (error) configDiagnostics.push({ source: 'HMF', severity: 1, code: 'HMF1001', message: error, range: lineRange(0, 0, 1) });
        const headers = [];
        const localHeaders = new Set();
        const sourceDocuments = new Map();
        const savedDocuments = new Map();
        const resources = resourceCatalog();
        for (const origin of dependency.origins) {
            for (const file of filesByRoot.get(origin)) indexResource(resources, relative(origin, file), file);
            for (const { input, document, savedDocument } of documentsByRoot.get(origin)) {
                headers.push(input);
                if (origin === root) localHeaders.add(input.uri);
                sourceDocuments.set(input.uri, document);
                savedDocuments.set(input.uri, savedDocument);
            }
        }
        const index = buildIndex(headers, dependency.incomplete);
        index.resources = resources;
        packs.set(root, { root, index, settings: settings.typeChecking ?? {}, sourceDocuments, savedDocuments, localHeaders });
        const importedConflicts = new Set();
        for (const [uri, items] of index.diagnostics) {
            if (!localHeaders.has(uri)) {
                for (const item of items) if (item.code === 'HMF2002') importedConflicts.add(item.message);
                continue;
            }
            const doc = sourceDocuments.get(uri);
            live.add(uri);
            publish(uri, items.map(item => wireDiagnostic(item, (start, end) => offsetRange(doc, start, end))), documents.get(uri));
        }
        for (const message of importedConflicts) configDiagnostics.push({
            source: 'HMF', severity: 1, code: 'HMF5003', message: 'Dependency conflict: ' + message, range: lineRange(0, 0, 1)
        });
        if (configDiagnostics.length) {
            live.add(configUri);
            publish(configUri, configDiagnostics);
        }
    }
    for (const doc of documents.all()) {
        if (doc.uri.endsWith('.mcfunction')) {
            live.add(doc.uri);
            validate(doc);
        }
    }
    for (const uri of published) if (!live.has(uri)) publish(uri, []);
}
function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        try { rebuild(); }
        catch (error) { connection.console.error(error.stack); }
    }, 75);
}
function packFor(uri) {
    if (!uri.startsWith('file:') || !(uri.endsWith('.mcfunction') || uri.endsWith('.hmf'))) return null;
    const file = fileURLToPath(uri);
    let best;
    for (const root of packs.keys()) if (inside(root, file) && (!best || root.length > best.length)) best = root;
    if (!best) return null;
    const pack = packs.get(best);
    if (uri.endsWith('.hmf')) return sourceHeader(pack, uri) ? pack : null;
    return relative(best, file).startsWith('data/') ? pack : null;
}
function validate(document) {
    const pack = packFor(document.uri);
    const diagnostics = pack ? inspectDocument(pack, fileURLToPath(document.uri), document.getText()).map(({ line, ...item }) =>
        wireDiagnostic(item, (start, end) => lineRange(line, start, end))) : [];
    publish(document.uri, diagnostics, document);
}
function atPosition(params) {
    if (!params.textDocument.uri.endsWith('.mcfunction')) return null;
    const document = documents.get(params.textDocument.uri);
    const pack = packFor(params.textDocument.uri);
    if (!document || !pack) return null;
    const position = params.position;
    if (position.line >= document.lineCount) return null;
    const line = document.getText({
        start: { line: position.line, character: 0 },
        end: { line: position.line + 1, character: 0 }
    }).replace(/[\r\n]+$/, '');
    return { pack, position, line, settings: documentSettings(pack, fileURLToPath(document.uri)) };
}
function headerDeclarationAt(params) {
    const uri = params.textDocument.uri;
    const doc = documents.get(uri);
    const pack = packFor(uri);
    if (!doc || !pack) return null;
    const parsed = parseHeader({ uri, text: doc.getText() });
    if (parsed.diagnostics.length) return null;
    const offset = doc.offsetAt(params.position);
    const contains = item => item.start <= offset && offset < item.end;
    for (const declaration of parsed.declarations) {
        if (contains(declaration.name) || (declaration.target && contains(declaration.target))) return { pack, declaration };
        const field = declaration.fields?.find(item => contains(item.name));
        if (field) return { pack, declaration: field, owner: declaration };
    }
    return null;
}
function headerTypeAt(params) {
    const uri = params.textDocument.uri;
    const doc = documents.get(uri);
    const pack = packFor(uri);
    if (!doc || !pack) return null;
    const offset = doc.offsetAt(params.position);
    const parsed = parseHeader({ uri, text: doc.getText() });
    for (const { token, target } of typeReferences(parsed.declarations, pack.index)) {
        if (token.start <= offset && offset < token.end) return { pack, declaration: target, token };
    }
    return null;
}
function candidates(params) {
    const context = atPosition(params);
    if (!context) return [];
    const { pack, position, line, settings } = context;
    return complete(line, position.character, pack.index, settings).map(item => ({
        label: item.label,
        detail: item.detail,
        sortText: item.sortText,
        textEdit: { range: lineRange(position.line, item.start, item.end), newText: item.insertText ?? item.label }
    }));
}
function headerCandidates(params) {
    const { uri } = params.textDocument;
    const document = documents.get(uri);
    if (!document) return [];
    const source = { uri, text: document.getText() };
    return completeHeader(source, document.offsetAt(params.position), packFor(uri)?.index).map(item => ({
        label: item.label,
        detail: item.detail,
        insertTextFormat: item.snippet ? InsertTextFormat.Snippet : undefined,
        textEdit: { range: offsetRange(document, item.start, item.end), newText: item.snippet ?? item.label }
    }));
}

const semanticTypes = ['type', 'struct', 'class', 'enum', 'property', 'function', 'method', 'parameter', 'enumMember'];
const semanticKinds = new Map([['type', 'type'], ['struct', 'struct'], ['class', 'class'], ['enum', 'enum'], ['function', 'function']]);
function headerTokens(params) {
    const { uri } = params.textDocument;
    const document = documents.get(uri);
    if (!document || !uri.endsWith('.hmf')) return { data: [] };
    const { declarations } = parseHeader({ uri, text: document.getText() });
    const tokens = [];
    for (const declaration of declarations) {
        const kind = declaration.owner ? 'method' : semanticKinds.get(declaration.kind);
        if (kind) tokens.push({ token: declaration.name, kind, modifier: 1 });
        for (const field of declaration.fields ?? []) {
            tokens.push({ token: field.name, kind: declaration.kind === 'function' ? 'parameter' : 'property', modifier: 1 });
        }
        for (const member of declaration.members ?? []) tokens.push({ token: member.name, kind: 'enumMember', modifier: 1 });
    }
    const index = packFor(uri)?.index;
    if (index) {
        for (const { token, target } of typeReferences(declarations, index)) {
            tokens.push({ token, kind: semanticKinds.get(target.kind), modifier: 0 });
        }
    }
    const builder = new SemanticTokensBuilder();
    for (const { token, kind, modifier } of tokens.sort((left, right) => left.token.start - right.token.start)) {
        const { line, character } = document.positionAt(token.start);
        builder.push(line, character, token.end - token.start, semanticTypes.indexOf(kind), modifier);
    }
    return builder.build();
}
function symbolAt(params) {
    const context = atPosition(params);
    if (!context) return null;
    const { line, pack, position, settings } = context;
    const symbol = inspectLine(line, pack.index, { ...settings, mode: 'off' }).symbols
        .find(item => item.token.start <= position.character && position.character < item.token.end);
    return symbol ? { ...context, symbol } : null;
}
function definitionLocation(pack, declaration) {
    const { uri, name, saved } = declaration;
    if (!uri) return null;
    const doc = saved ? pack.savedDocuments.get(uri) : sourceHeader(pack, uri);
    return { uri, range: offsetRange(doc, name.start, name.end) };
}
const namedTypeKinds = new Set(['struct', 'class', 'type', 'enum']);
const sameDeclaration = (left, right) => left.uri && right.uri && uriKey(left.uri) === uriKey(right.uri)
    && left.name.start === right.name.start && left.name.end === right.name.end;

function functionFiles(pack) {
    const packRoots = new Set(packs.keys());
    const open = new Map([...openFiles()].map(([uri, doc]) => [uri, { uri: doc.uri, text: doc.getText(), version: doc.version }]));
    const files = new Set();
    scanPack(pack.root, packRoots, file => {
        if (file.endsWith('.mcfunction') && relative(pack.root, file).startsWith('data/')) files.add(file);
    });
    for (const doc of open.values()) {
        if (doc.uri.endsWith('.mcfunction') && packFor(doc.uri) === pack) files.add(fileURLToPath(doc.uri));
    }
    return { files, open };
}

async function references(params, token) {
    const found = params.textDocument.uri.endsWith('.hmf')
        ? headerDeclarationAt(params) ?? headerTypeAt(params) : symbolAt(params);
    const declaration = found?.declaration ?? found?.symbol.declaration;
    if (!declaration?.uri) return [];
    const { pack } = found;
    const locations = [];
    if (params.context.includeDeclaration) locations.push(definitionLocation(pack, declaration));
    const matches = other => sameDeclaration(other, declaration);
    const eligible = [...packs.values()].filter(candidate => sourceHeader(candidate, declaration.uri));
    if (namedTypeKinds.has(declaration.kind)) {
        for (const candidate of eligible) {
            for (const uri of candidate.localHeaders) {
                if (token.isCancellationRequested) return [];
                const doc = candidate.sourceDocuments.get(uri);
                const parsed = parseHeader({ uri, text: doc.getText() });
                for (const reference of typeReferences(parsed.declarations, candidate.index)) {
                    if (matches(reference.target)) locations.push({
                        uri, range: offsetRange(doc, reference.token.start, reference.token.end)
                    });
                }
            }
        }
        return locations;
    }
    let processed = 0;
    for (const candidate of eligible) {
        const { files, open } = functionFiles(candidate);
        for (const file of files) {
            if (processed++ % 16 === 0) await new Promise(resolve => setImmediate(resolve));
            if (token.isCancellationRequested) return [];
            const canonical = toUri(file);
            const buffer = open.get(canonical);
            const source = buffer?.text ?? read(file);
            if (source == null) continue;
            const uri = buffer?.uri ?? canonical;
            const settings = { ...documentSettings(candidate, file), mode: 'off' };
            source.split(/\r\n|\r|\n/).forEach((line, number) => {
                for (const item of inspectLine(line, candidate.index, settings).symbols) {
                    if (matches(item.declaration)) locations.push({ uri, range: lineRange(number, item.token.start, item.token.end) });
                }
            });
        }
    }
    return locations;
}

function namedTypeAt(params) {
    if (!params.textDocument.uri.endsWith('.hmf')) return null;
    const found = headerDeclarationAt(params);
    if (!namedTypeKinds.has(found?.declaration.kind)) return headerTypeAt(params);
    const target = found.pack.index.types.get(found.declaration.id);
    return target && !target.invalid && !target.saved && sameDeclaration(target, found.declaration)
        ? { pack: found.pack, declaration: target } : null;
}

function renameNamedType(found, newName) {
    const { pack, declaration } = found;
    const oldName = declaration.name.text;
    function reject(message) { throw new ResponseError(LSPErrorCodes.RequestFailed, message); }
    if (!availableTypeName(newName)) reject('Enter an HMF type name that is not a keyword or built-in type.');
    if (oldName === newName) return { documentChanges: [] };
    if (declaration.saved) reject('Complete the type declaration before renaming it.');
    const newId = declaration.namespace + ':' + newName;
    const candidates = [...packs.values()].filter(candidate => sourceHeader(candidate, declaration.uri));
    const editsByFile = new Map();
    function edit(doc, start, end) {
        if (!editsByFile.has(doc.uri)) {
            const active = documents.get(doc.uri);
            editsByFile.set(doc.uri, { textDocument: { uri: doc.uri, version: active?.version ?? null }, edits: [] });
        }
        editsByFile.get(doc.uri).edits.push({ range: offsetRange(doc, start, end), newText: newName });
    }
    const declarationDoc = sourceHeader(pack, declaration.uri);
    const original = parseHeader({ uri: declarationDoc.uri, text: declarationDoc.getText() });
    if (original.diagnostics.length || !original.declarations.some(item =>
        item.id === declaration.id && sameDeclaration(item, declaration))) {
        reject('Complete the type declaration before renaming it.');
    }
    edit(declarationDoc, declaration.name.start, declaration.name.end);
    const possibleReference = new RegExp(`\\b${oldName}\\b`);
    for (const candidate of candidates) {
        if (candidate.index.types.has(newId)) reject(`Type ${newId} already exists in a Datapack that uses this declaration.`);
        for (const uri of candidate.localHeaders) {
            const doc = candidate.sourceDocuments.get(uri);
            const source = doc.getText();
            if (!possibleReference.test(source)) continue;
            const parsed = parseHeader({ uri, text: source });
            if (parsed.diagnostics.length) reject('Complete headers that mention this type before renaming it.');
            for (const reference of typeReferences(parsed.declarations, candidate.index)) {
                if (sameDeclaration(reference.target, declaration)) edit(doc, reference.token.end - oldName.length, reference.token.end);
            }
        }
    }
    return { documentChanges: [...editsByFile.values()] };
}

function macroParameter(params) {
    if (!params.textDocument.uri.endsWith('.hmf')) return null;
    const found = headerDeclarationAt(params);
    if (found?.owner?.kind !== 'function') return null;
    const binding = found.pack.index.functions.get(found.owner.id);
    const field = binding?.resolved?.fields.get(found.declaration.name.text);
    if (!field || binding.invalid || binding.saved || !sameDeclaration(field, found.declaration)) return null;
    return found;
}

function renameMacroParameter(params) {
    const found = macroParameter(params);
    if (!found) return null;
    const { pack, owner, declaration } = found;
    const oldName = declaration.name.text;
    const newName = params.newName;
    function reject(message) { throw new ResponseError(LSPErrorCodes.RequestFailed, message); }
    if ([...packs.values()].some(other => other !== pack && sourceHeader(other, declaration.uri))) {
        reject('Rename cannot update consumers in another Datapack.');
    }
    if (typeof newName !== 'string' || !identifier.test(newName)) reject('Enter an HMF identifier for the new parameter name.');
    if (newName === oldName) return { documentChanges: [] };
    if (owner.fields.some(field => field.name.text === newName)) reject('That macro parameter already exists.');
    const header = documents.get(declaration.uri);
    const documentChanges = [{
        textDocument: { uri: header.uri, version: header.version },
        edits: [{ range: offsetRange(header, declaration.name.start, declaration.name.end), newText: newName }]
    }];
    const { files, open } = functionFiles(pack);
    const qualify = id => id.includes(':') ? id : 'minecraft:' + id;
    for (const file of files) {
        const canonical = toUri(file);
        const buffer = open.get(canonical);
        const source = buffer?.text ?? read(file);
        if (source == null) reject('A function file could not be read.');
        const edits = [];
        const isBody = documentSettings(pack, file).functionId === owner.id;
        source.split(/\r\n|\r|\n/).forEach((line, number) => {
            if (/^\s*#/.test(line)) return;
            if (isBody && /^\s*\$/.test(line)) {
                if (/\\\s*$/.test(line)) reject('Rename requires single-line macro commands.');
                for (const match of line.matchAll(/\$\(([A-Za-z0-9_]+)\)/g)) {
                    if (match[1] === newName) reject('The new name is already used in the macro body.');
                    if (match[1] === oldName) edits.push({
                        range: lineRange(number, match.index + 2, match.index + 2 + oldName.length), newText: newName
                    });
                }
            }
            const call = functionCall(line, pack.index);
            const calls = [...line.matchAll(/(?:^|[\s$])function\s+(\S+)/g)];
            if (call?.id !== owner.id) {
                if (calls.some(call => qualify(call[1]) === owner.id)) {
                    reject('Rename found a call in an unsupported command context.');
                }
                if (calls.some(call => /^(?:#|\$\()/.test(call[1]) && /^\s+(?:\{|with\s)/.test(line.slice(call.index + call[0].length)))) {
                    reject('Rename cannot resolve function tags or dynamic calls with arguments.');
                }
                return;
            }
            const suffix = line.slice(call.argumentsStart);
            if (!suffix) return;
            if (!suffix.startsWith('{')) reject('Rename requires inline arguments. A call uses another argument source.');
            const value = readSnbt(line, call.argumentsStart);
            if (value?.type !== 'compound') reject('Complete the inline macro arguments before renaming.');
            if (value.fields.has(newName)) reject('The new name already appears in an inline call.');
            const key = value.fields.get(oldName)?.key;
            if (key) edits.push({ range: lineRange(number, key.start, key.end), newText: newName });
        });
        if (edits.length) documentChanges.push({ textDocument: { uri: buffer?.uri ?? canonical, version: buffer?.version ?? null }, edits });
    }
    return { documentChanges };
}

function documentSymbols(params) {
    const doc = documents.get(params.textDocument.uri);
    if (!doc?.uri.endsWith('.hmf')) return [];
    const kinds = {
        struct: SymbolKind.Struct, class: SymbolKind.Class, storage: SymbolKind.Object, function: SymbolKind.Function,
        type: SymbolKind.TypeParameter, enum: SymbolKind.Enum, scoreboard: SymbolKind.Variable,
        entity: SymbolKind.Object, block: SymbolKind.Object
    };
    function symbol(item, kind, name = item.name.text) {
        return {
            name, kind, range: offsetRange(doc, item.start, item.end),
            selectionRange: offsetRange(doc, item.name.start, item.name.end)
        };
    }
    return parseHeader({ uri: doc.uri, text: doc.getText() }).declarations.filter(item => item.complete && !item.owner).map(item => {
        const result = symbol(item, kinds[item.kind], item.kind === 'entity' ? item.id : item.name.text);
        result.children = [
            ...(item.fields ?? []).map(field => symbol(field, SymbolKind.Field)),
            ...(item.methods ?? []).map(method => ({
                ...symbol(method, SymbolKind.Method),
                children: method.fields.map(field => symbol(field, SymbolKind.Field))
            })),
            ...(item.members ?? []).map(member => symbol(
                { ...member, start: member.name.start, end: member.literal.end }, SymbolKind.EnumMember))
        ];
        result.children.sort((left, right) => doc.offsetAt(left.range.start) - doc.offsetAt(right.range.start));
        return result;
    });
}
connection.onInitialize(params => {
    const folders = params.workspaceFolders ?? (params.rootUri ? [{ uri: params.rootUri }] : []);
    roots = folders.filter(folder => folder.uri.startsWith('file:')).map(folder => fileURLToPath(folder.uri));
    return { capabilities: {
        textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental, save: true },
        workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
        completionProvider: { triggerCharacters: ['.', '{', ',', '[', '(', ':', '<', '|', '='] },
        semanticTokensProvider: {
            documentSelector: [{ scheme: 'file', pattern: '**/*.hmf' }],
            legend: { tokenTypes: semanticTypes, tokenModifiers: ['declaration'] },
            full: true
        },
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentSymbolProvider: true,
        renameProvider: { prepareProvider: true }
    } };
});
connection.onInitialized(() => {
    connection.workspace.onDidChangeWorkspaceFolders(({ added, removed }) => {
        const removedPaths = removed.filter(folder => folder.uri.startsWith('file:')).map(folder => fileURLToPath(folder.uri));
        roots = roots.filter(root => !removedPaths.includes(root));
        for (const folder of added) if (folder.uri.startsWith('file:')) roots.push(fileURLToPath(folder.uri));
        scheduleRefresh();
    });
    scheduleRefresh();
});
connection.onDidChangeWatchedFiles(scheduleRefresh);
documents.onDidChangeContent(({ document }) => {
    if (document.uri.endsWith('.hmf')) scheduleRefresh();
    if (document.uri.endsWith('.mcfunction')) validate(document);
});
documents.onDidSave(({ document }) => { if (document.uri.endsWith('.hmf')) scheduleRefresh(); });
documents.onDidClose(({ document }) => {
    if (document.uri.endsWith('.hmf')) scheduleRefresh();
    if (document.uri.endsWith('.mcfunction')) publish(document.uri, []);
});
connection.onCompletion(params => params.textDocument.uri.endsWith('.hmf') ? headerCandidates(params) : candidates(params));
connection.languages.semanticTokens.on(headerTokens);
connection.onRequest('hmf/storageCompletion', candidates);
connection.onHover(params => {
    const found = symbolAt(params);
    if (!found) return null;
    const { position, symbol } = found;
    const owner = symbol.declaration.owner;
    const value = owner ? `${owner.id}.${symbol.declaration.name.text} → ${symbol.declaration.id}`
        : `${symbol.token.text}: ${symbol.type.display ?? symbol.type.name}`;
    return { contents: { kind: 'plaintext', value },
        range: lineRange(position.line, symbol.token.start, symbol.token.end) };
});
connection.onDefinition(params => {
    if (params.textDocument.uri.endsWith('.hmf')) {
        const found = headerTypeAt(params);
        return found ? definitionLocation(found.pack, found.declaration) : null;
    }
    const found = symbolAt(params);
    const declaration = found && definitionLocation(found.pack, found.symbol.declaration);
    if (declaration) return declaration;
    const source = atPosition(params);
    if (!source) return null;
    return resourceFilesAt(source.line, source.position.character, source.pack.index, source.settings)
        .map(file => ({ uri: toUri(file), range: lineRange(0, 0, 0) }));
});
connection.onReferences(references);
connection.onDocumentSymbol(documentSymbols);
connection.onPrepareRename(params => {
    const found = namedTypeAt(params) ?? macroParameter(params);
    if (!found) return null;
    const doc = documents.get(params.textDocument.uri);
    const { name } = found.declaration;
    const token = found.token;
    return { range: token ? offsetRange(doc, token.end - name.text.length, token.end)
        : offsetRange(doc, name.start, name.end), placeholder: name.text };
});
connection.onRenameRequest(params => {
    const found = namedTypeAt(params);
    return found ? renameNamedType(found, params.newName) : renameMacroParameter(params);
});
documents.listen(connection);
connection.listen();
