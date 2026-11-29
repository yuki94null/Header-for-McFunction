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

const usage = 'Usage: hmf [directory] [--format text|json] [--warnings-as-errors]\n'
    + '       hmf infer <storage-id> <snbt-file|->';
const severityNames = ['', 'error', 'warning', 'info', 'hint'];

function parseArgs(args) {
    const options = { format: 'text' };
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--help' || arg === '-h') return { help: true };
        if (arg === '--warnings-as-errors') options.warningsAsErrors = true;
        else if (arg === '--format') {
            options.format = args[++i];
            if (options.format !== 'text' && options.format !== 'json') throw new Error('--format requires text or json.');
        } else if (arg.startsWith('-') || options.directory !== undefined) {
            throw new Error(`Unexpected argument: ${arg}`);
        } else options.directory = arg;
    }
    return options;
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
    const options = parseArgs(args);
    if (options.help) console.log(usage);
    else {
        const result = checkWorkspace(path.resolve(options.directory ?? '.'));
        if (options.format === 'json') console.log(JSON.stringify(result, null, 2));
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
