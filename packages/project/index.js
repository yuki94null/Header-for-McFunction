const fs = require('node:fs');
const path = require('node:path');
const { minimatch } = require('minimatch');
const { inspectLine, trackStoragePresence } = require('../minecraft');
const schema = require('./hmf.config.schema.json');

function read(file) {
    try { return fs.readFileSync(file, 'utf8'); }
    catch (error) {
        if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) return null;
        throw error;
    }
}

const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');
const inside = (root, file) => {
    const rel = relative(root, file);
    return rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel);
};
const isFunction = file => file.endsWith('.mcfunction');
const isObject = value => value != null && typeof value === 'object' && !Array.isArray(value);

function scan(root, visit, stop = () => false, strict = false) {
    if (stop(root)) return;
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); }
    catch (error) {
        if (!strict && ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) return;
        throw error;
    }
    for (const entry of entries) {
        const file = path.join(root, entry.name);
        if (entry.isDirectory() && !['.git', 'node_modules', '.vscode-test'].includes(entry.name)) scan(file, visit, stop, strict);
        if (entry.isFile()) visit(file);
    }
}

function findPacks(roots, strict = false) {
    const result = new Set();
    for (const root of roots) {
        scan(root, file => {
            if (path.basename(file) === 'pack.mcmeta') result.add(path.dirname(file));
        }, undefined, strict);
    }
    return result;
}

function scanPack(root, packRoots, visit, strict = false) {
    scan(root, visit, folder => folder !== root && packRoots.has(folder), strict);
}

function listPackFiles(workspace, strict = false) {
    const roots = new Set(workspace.keys());
    const filesByRoot = new Map();
    for (const root of roots) {
        const files = [];
        scanPack(root, roots, file => files.push(file), strict);
        filesByRoot.set(root, files);
    }
    return filesByRoot;
}

function validateConfig(settings) {
    if (!isObject(settings)) return 'hmf.config.json must contain an object.';
    for (const key of ['include', 'exclude']) {
        const patterns = settings[key];
        if (patterns !== undefined && (!Array.isArray(patterns) || patterns.some(pattern => typeof pattern !== 'string'))) {
            return `${key} must be an array of glob strings.`;
        }
    }
    if (settings.typeChecking === undefined) return null;
    if (!isObject(settings.typeChecking)) return 'typeChecking must contain an object.';
    const options = schema.properties.typeChecking.properties;
    for (const [key, value] of Object.entries(settings.typeChecking)) {
        const option = Object.hasOwn(options, key) ? options[key] : null;
        if (!option) continue;
        const allowed = option.$ref ? schema.definitions.severity.enum : option.enum;
        if (allowed && !allowed.includes(value)) return `typeChecking.${key} must be one of: ${allowed.join(', ')}.`;
        if (option.type === 'boolean' && typeof value !== 'boolean') return `typeChecking.${key} must be a boolean.`;
    }
    return null;
}

function configFor(root, strict = false) {
    const file = path.join(root, 'hmf.config.json');
    let source;
    if (strict) {
        try { source = fs.readFileSync(file, 'utf8'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
    } else {
        source = read(file);
    }
    if (source == null) return { file, settings: {} };
    try {
        const settings = JSON.parse(source.replace(/^\uFEFF/, ''));
        const error = validateConfig(settings);
        return error ? { file, settings: {}, error } : { file, settings };
    }
    catch { return { file, settings: {}, error: 'Invalid hmf.config.json JSON.' }; }
}

function headerFilter(root, settings) {
    const include = Array.isArray(settings.include) ? settings.include.filter(item => typeof item === 'string') : ['data/**/*.hmf'];
    const exclude = Array.isArray(settings.exclude) ? settings.exclude.filter(item => typeof item === 'string') : [];
    return file => {
        const rel = relative(root, file);
        return file.endsWith('.hmf') && include.some(pattern => minimatch(rel, pattern))
            && !exclude.some(pattern => minimatch(rel, pattern));
    };
}

function indexResource(catalog, relativeFile, file = relativeFile) {
    const match = /^data\/([a-z0-9_.-]+)\/(functions?|predicates?)\/([a-z0-9_./-]+)\.(mcfunction|json)$/.exec(relativeFile);
    if (!match) return;
    const [, namespace, directory, name, extension] = match;
    const category = directory.startsWith('function') ? 'function' : 'predicate';
    if ((category === 'function') !== (extension === 'mcfunction')) return;
    catalog.namespaces.add(namespace);
    const id = namespace + ':' + name;
    if (!catalog[category].has(id)) catalog[category].set(id, new Set());
    catalog[category].get(id).add(file);
}

function resourceCatalog() {
    return { namespaces: new Set(), function: new Map(), predicate: new Map() };
}

function workspacePacks(roots, strict = false) {
    const packRoots = findPacks(roots, strict);
    const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
    const discovered = new Map([...packRoots].map(root => [pathKey(root), root]));
    const configurations = new Map();
    for (const root of packRoots) {
        const config = configFor(root, strict);
        const links = config.settings.dependencies;
        const dependencies = new Set();
        const issues = [];
        if (links !== undefined && !Array.isArray(links)) issues.push('dependencies must be an array of relative Datapack paths.');
        for (const link of Array.isArray(links) ? links : []) {
            if (typeof link !== 'string' || !link.trim() || path.isAbsolute(link)) {
                issues.push('Each dependency must be a relative Datapack path.');
                continue;
            }
            const dependency = discovered.get(pathKey(path.resolve(root, link)));
            if (!dependency) issues.push(`Dependency is outside the discovered Datapacks: ${link}.`);
            else dependencies.add(dependency);
        }
        configurations.set(root, { ...config, root, dependencies, issues });
    }
    return configurations;
}

function headerPacks(workspace, root) {
    const origins = new Set();
    const visiting = new Set();
    const issues = [];
    let incomplete = false;
    function visit(owner) {
        if (visiting.has(owner)) {
            issues.push(`Circular Datapack dependency: ${relative(root, owner) || '.'}.`);
            return;
        }
        if (origins.has(owner)) return;
        visiting.add(owner);
        const config = workspace.get(owner);
        incomplete ||= Boolean(config.error || config.issues.length);
        for (const dependency of config.dependencies) visit(dependency);
        visiting.delete(owner);
        origins.add(owner);
    }
    visit(root);
    return { origins, issues, incomplete: incomplete || issues.length > 0 };
}

function documentSettings(pack, filename) {
    const file = relative(pack.root, filename);
    const match = /^data\/([a-z0-9_.-]+)\/functions?\/([a-z0-9_./-]+)\.mcfunction$/.exec(file);
    return { ...pack.settings, functionId: match && `${match[1]}:${match[2]}` };
}

function inspectDocument(pack, filename, source) {
    const storagePresence = new Set();
    const settings = { ...documentSettings(pack, filename), storagePresence };
    const diagnostics = [];
    const lines = source.split(/\r\n|\r|\n/);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!/^\s*#/.test(line) && /\\\s*$/.test(line) && i + 1 < lines.length) {
            const segments = [];
            let combined = '';
            let j = i;
            while (j < lines.length) {
                const raw = lines[j];
                const isContinued = /\\\s*$/.test(raw) && j + 1 < lines.length;
                const leadTrim = j === i ? 0 : /^\s*/.exec(raw)[0].length;
                const body = raw.slice(leadTrim, isContinued ? raw.replace(/\\\s*$/, '').length : raw.length);
                const logStart = combined.length;
                combined += body;
                segments.push({ line: j, startCol: leadTrim, logStart, logEnd: combined.length });
                if (!isContinued) break;
                j++;
            }
            for (const item of inspectLine(combined, pack.index, settings).diagnostics) {
                const seg = segments.find(s => item.start >= s.logStart && item.start <= s.logEnd) ?? segments[0];
                const start = seg.startCol + Math.max(0, item.start - seg.logStart);
                const end = seg.startCol + Math.max(0, Math.min(item.end, seg.logEnd) - seg.logStart);
                diagnostics.push({ ...item, line: seg.line, start, end: Math.max(start + 1, end) });
            }
            trackStoragePresence(combined, storagePresence);
            i = j;
            continue;
        }
        for (const item of inspectLine(line, pack.index, settings).diagnostics) {
            diagnostics.push({ ...item, line: i });
        }
        trackStoragePresence(line, storagePresence);
    }
    return diagnostics;
}

module.exports = {
    read, relative, inside, isFunction, scanPack, listPackFiles, headerFilter, workspacePacks, headerPacks,
    documentSettings, inspectDocument, resourceCatalog, indexResource
};
