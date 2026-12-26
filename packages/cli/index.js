#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildIndex } = require('../core');
const { inferStorage } = require('./infer');
const {
    relative, isFunction, listPackFiles, workspacePacks, headerPacks, headerFilter, inspectDocument, resourceCatalog, indexResource
} = require('../project');

const usage = 'Usage: hmf [directory] [--format text|json|sarif] [--warnings-as-errors]\n'
    + '       hmf infer <storage-id> <snbt-file|->\n'
    + '       hmf infer-functions [directory]\n'
    + '       hmf init [directory]\n'
    + '       hmf docs [directory]\n'
    + '       hmf deps [directory]';
const severityNames = ['', 'error', 'warning', 'info', 'hint'];
const sarifLevels = { error: 'error', warning: 'warning', info: 'note', hint: 'note' };

function parseArgs(args) {
    const options = { format: 'text' };
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--help' || arg === '-h') return { help: true };
        if (arg === '--warnings-as-errors') options.warningsAsErrors = true;
        else if (arg === '--format') {
            options.format = args[++i];
            if (!['text', 'json', 'sarif'].includes(options.format)) {
                throw new Error('--format requires text, json, or sarif.');
            }
        } else if (arg.startsWith('-') || options.directory !== undefined) {
            throw new Error(`Unexpected argument: ${arg}`);
        } else options.directory = arg;
    }
    return options;
}

function toSarif(result) {
    return {
        $schema: 'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
        version: '2.1.0',
        runs: [{
            tool: { driver: { name: 'HMF', informationUri: 'https://github.com/yuki94null/Header-for-McFunction' } },
            results: result.diagnostics.map(item => ({
                ruleId: item.code,
                level: sarifLevels[item.severity] ?? 'warning',
                message: { text: item.message },
                locations: [{
                    physicalLocation: {
                        artifactLocation: { uri: item.file },
                        region: { startLine: item.line, startColumn: item.column }
                    }
                }]
            }))
        }]
    };
}

function initPack(directory) {
    const packMeta = path.join(directory, 'pack.mcmeta');
    if (!fs.existsSync(packMeta)) throw new Error(`No pack.mcmeta found in ${directory}.`);
    const configPath = path.join(directory, 'hmf.config.json');
    const created = [];
    if (!fs.existsSync(configPath)) {
        fs.writeFileSync(configPath, JSON.stringify({
            typeChecking: { mode: 'normal', unknownField: 'error', unknownMacroArgument: 'warning' }
        }, null, 2) + '\n', 'utf8');
        created.push('hmf.config.json');
    }
    const headerDir = path.join(directory, 'data', 'game', 'header');
    const headerPath = path.join(headerDir, 'types.hmf');
    if (!fs.existsSync(headerPath)) {
        fs.mkdirSync(headerDir, { recursive: true });
        fs.writeFileSync(headerPath, [
            'namespace game;',
            '',
            '/// Example player state',
            'struct Player {',
            '    hp: int;',
            '    name: string;',
            '}',
            '',
            'storage game:runtime {',
            '    player: Player;',
            '}',
            ''
        ].join('\n'), 'utf8');
        created.push('data/game/header/types.hmf');
    }
    console.log(created.length ? `Initialized: ${created.join(', ')}` : 'Already initialized.');
}

function generateDocs(directory) {
    const workspace = workspacePacks([directory], true);
    if (!workspace.size) throw new Error('No Datapack containing pack.mcmeta was found.');
    const filesByRoot = listPackFiles(workspace, true);
    const sections = [];
    for (const [root] of workspace) {
        const dependency = headerPacks(workspace, root);
        const headers = [];
        for (const origin of dependency.origins) {
            const isHeader = headerFilter(origin, workspace.get(origin).settings);
            for (const file of filesByRoot.get(origin)) {
                if (isHeader(file)) headers.push({ uri: pathToFileURL(file).href, text: fs.readFileSync(file, 'utf8') });
            }
        }
        const index = buildIndex(headers, dependency.incomplete);
        const packName = relative(directory, root) || path.basename(root);
        const lines = [`# ${packName}`, ''];
        const dump = (title, table) => {
            const items = [...table.values()].filter(d => !d.invalid);
            if (!items.length) return;
            lines.push(`## ${title}`, '');
            for (const item of items) {
                const heading = item.entityAlias ? `${item.entityAlias} (\`${item.id}\`)` : `\`${item.id}\``;
                lines.push(`### ${heading}`);
                if (item.doc) lines.push('', item.doc);
                if (item.fields?.length) {
                    lines.push('');
                    for (const f of item.fields) {
                        const typeLabel = f.resolved?.display ?? f.resolved?.name ?? f.type?.text ?? 'any';
                        lines.push(`- \`${f.name.text}: ${typeLabel}\`${f.doc ? ` — ${f.doc}` : ''}`);
                    }
                }
                if (item.members?.length) {
                    lines.push('');
                    for (const m of item.members) {
                        lines.push(`- \`${m.name.text} = ${JSON.stringify(m.value)}\`${m.doc ? ` — ${m.doc}` : ''}`);
                    }
                }
                lines.push('');
            }
        };
        dump('Types', index.types);
        dump('Storage', index.storage);
        dump('Entities', index.entities);
        dump('Blocks', index.blocks);
        dump('Scoreboards', index.scoreboard);
        dump('Functions', index.functions);
        sections.push(lines.join('\n').trimEnd());
    }
    return sections.join('\n\n---\n\n') + '\n';
}

function checkWorkspace(directory) {
    const workspace = workspacePacks([directory], true);
    if (!workspace.size) throw new Error('No Datapack containing pack.mcmeta was found.');
    const filesByRoot = listPackFiles(workspace, true);
    const diagnostics = [];
    let functionCount = 0;
    function record(file, start, item) {
        diagnostics.push({
            file: relative(directory, file), line: start.line + 1, column: start.character + 1,
            severity: severityNames[item.severity], code: item.code, message: item.message
        });
    }
    for (const [root, { file, settings, error, issues }] of workspace) {
        const dependency = headerPacks(workspace, root);
        for (const message of [...issues, ...dependency.issues]) {
            record(file, { line: 0, character: 0 }, { severity: 1, code: 'HMF5003', message });
        }
        if (error) {
            record(file, { line: 0, character: 0 }, { severity: 1, code: 'HMF1001', message: error });
            continue;
        }
        const headers = [];
        const sources = new Map();
        const localHeaders = new Set();
        const functions = [];
        const resources = resourceCatalog();
        for (const origin of dependency.origins) {
            const isHeader = headerFilter(origin, workspace.get(origin).settings);
            for (const file of filesByRoot.get(origin)) {
                indexResource(resources, relative(origin, file), file);
                if (isHeader(file)) {
                    const uri = pathToFileURL(file).href;
                    const text = fs.readFileSync(file, 'utf8');
                    headers.push({ uri, text });
                    sources.set(uri, TextDocument.create(uri, 'hmf', 0, text));
                    if (origin === root) localHeaders.add(uri);
                } else if (origin === root && isFunction(file) && relative(root, file).startsWith('data/')) functions.push(file);
            }
        }
        const index = buildIndex(headers, dependency.incomplete);
        index.resources = resources;
        const importedConflicts = new Set();
        for (const [uri, items] of index.diagnostics) {
            if (!localHeaders.has(uri)) {
                for (const item of items) if (item.code === 'HMF2002') importedConflicts.add(item.message);
                continue;
            }
            const document = sources.get(uri);
            for (const item of items) record(fileURLToPath(uri), document.positionAt(item.start), item);
        }
        for (const message of importedConflicts) record(file, { line: 0, character: 0 },
            { severity: 1, code: 'HMF5003', message: 'Dependency conflict: ' + message });
        const pack = { root, index, settings: settings.typeChecking ?? {} };
        for (const file of functions) {
            const text = fs.readFileSync(file, 'utf8');
            functionCount++;
            for (const item of inspectDocument(pack, file, text)) record(file, { line: item.line, character: item.start }, item);
        }
    }
    diagnostics.sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line
        || left.column - right.column || left.code.localeCompare(right.code));
    return { packs: workspace.size, functions: functionCount, diagnostics };
}

function showDeps(directory) {
    const workspace = workspacePacks([directory], true);
    if (!workspace.size) throw new Error('No Datapack containing pack.mcmeta was found.');
    const lines = [];
    for (const [root, config] of workspace) {
        const label = relative(directory, root) || path.basename(root);
        const deps = [...config.dependencies].map(dep => relative(directory, dep) || path.basename(dep));
        lines.push(`${label}${deps.length ? ` -> ${deps.join(', ')}` : ' (no dependencies)'}`);
    }
    return lines.join('\n') + '\n';
}

function inferFunctions(directory) {
    const workspace = workspacePacks([directory], true);
    if (!workspace.size) throw new Error('No Datapack containing pack.mcmeta was found.');
    const filesByRoot = listPackFiles(workspace, true);
    const paramsByFn = new Map();
    for (const [root] of workspace) {
        for (const file of filesByRoot.get(root)) {
            if (!isFunction(file)) continue;
            const rel = relative(root, file);
            const match = /^data\/([a-z0-9_.-]+)\/functions?\/([a-z0-9_./-]+)\.mcfunction$/.exec(rel);
            if (!match) continue;
            const fnId = `${match[1]}:${match[2]}`;
            const text = fs.readFileSync(file, 'utf8');
            for (const line of text.split(/\r\n|\r|\n/)) {
                if (!/^\s*\$/.test(line)) continue;
                for (const m of line.matchAll(/\$\(([A-Za-z_][A-Za-z_0-9]*)\)/g)) {
                    if (!paramsByFn.has(fnId)) paramsByFn.set(fnId, new Set());
                    paramsByFn.get(fnId).add(m[1]);
                }
            }
        }
    }
    if (!paramsByFn.size) return '// No macro functions found.\n';
    const blocks = [];
    for (const [fnId, params] of [...paramsByFn].sort(([a], [b]) => a.localeCompare(b))) {
        blocks.push([`function ${fnId} {`, ...[...params].map(p => `    ${p}: any;`), '}'].join('\n'));
    }
    return blocks.join('\n\n') + '\n';
}

function run(args) {
    if (args[0] === 'infer') {
        const [, id, filename] = args;
        if (args.length === 2 && (id === '--help' || id === '-h')) {
            console.log(usage);
            return;
        }
        if (args.length !== 3) throw new Error('Expected: hmf infer <storage-id> <snbt-file|->');
        process.stdout.write(inferStorage(id, fs.readFileSync(filename === '-' ? 0 : filename, 'utf8')));
        return;
    }
    if (args[0] === 'init') {
        initPack(path.resolve(args[1] ?? '.'));
        return;
    }
    if (args[0] === 'docs') {
        process.stdout.write(generateDocs(path.resolve(args[1] ?? '.')));
        return;
    }
    if (args[0] === 'deps') {
        process.stdout.write(showDeps(path.resolve(args[1] ?? '.')));
        return;
    }
    if (args[0] === 'infer-functions') {
        process.stdout.write(inferFunctions(path.resolve(args[1] ?? '.')));
        return;
    }
    const options = parseArgs(args);
    if (options.help) console.log(usage);
    else {
        const result = checkWorkspace(path.resolve(options.directory ?? '.'));
        if (options.format === 'json') console.log(JSON.stringify(result, null, 2));
        else if (options.format === 'sarif') console.log(JSON.stringify(toSarif(result), null, 2));
        else {
            for (const item of result.diagnostics) {
                console.log(`${item.file}:${item.line}:${item.column} ${item.severity} ${item.code} ${item.message}`);
            }
            console.log(`HMF checked ${result.functions} function file(s) in ${result.packs} Datapack(s).`);
        }
        if (result.diagnostics.some(item => item.severity === 'error' || (options.warningsAsErrors && item.severity === 'warning'))) {
            process.exitCode = 1;
        }
    }
}

try {
    run(process.argv.slice(2));
} catch (error) {
    console.error(`HMF: ${error.message}`);
    process.exitCode = 2;
}
