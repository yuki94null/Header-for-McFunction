const { resource } = require('../core');
const { argumentEnd } = require('./arguments');

function parseSelector(selector) {
    const match = /^@([aenprs])(?:\[([\s\S]*)\])?$/.exec(selector);
    if (!match) return null;
    const [, target, rawOptions = ''] = match;
    const options = rawOptions.trim();
    const entries = [];
    let cursor = 0;
    let limit;
    while (cursor < options.length) {
        const end = argumentEnd(options, cursor, /,/);
        if (end == null) return null;
        const option = /^\s*([a-z_]+)\s*=\s*(.*?)\s*$/.exec(options.slice(cursor, end));
        if (!option) return null;
        const [, key, value] = option;
        if (key === 'limit') {
            if (limit !== undefined || !/^\d+$/.test(value)) return null;
            limit = Number(value);
            if (limit < 1 || limit > 2147483647) return null;
        } else if (key === 'type') {
            const id = value.replace(/^!\s*/, '').replace(/^#/, '');
            if (!resource.test(id.includes(':') ? id : 'minecraft:' + id)) return null;
        } else if (!value && key !== 'tag' && key !== 'team') {
            return null;
        }
        entries.push({ key, value });
        cursor = end + 1;
    }
    return { target, entries, limit };
}

function entityDeclaration(selector, index, allowMany = false, receiver) {
    const parsed = parseSelector(selector);
    if (!parsed) return null;
    const { target, entries, limit } = parsed;
    const tags = new Set(target === 's' ? receiver?.tags : undefined);
    const excludedTags = new Set();
    const excludedTypes = new Set();
    let type;
    for (const { key, value } of entries) {
        if (key === 'type') {
            const excluded = value.startsWith('!');
            const id = excluded ? value.slice(1).trimStart() : value;
            const normalized = id.includes(':') ? id : 'minecraft:' + id;
            if (!excluded) {
                if (type || !resource.test(normalized)) return null;
                type = normalized;
            } else {
                excludedTypes.add(normalized);
            }
        } else if (key === 'tag') {
            const positive = !value.startsWith('!');
            const text = positive ? value : value.slice(1).trimStart();
            const quoted = /^(["'])([\s\S]*)\1$/.exec(text);
            const tag = quoted ? quoted[2].replace(/\\([\\"'])/g, '$1') : text;
            if (tag) (positive ? tags : excludedTags).add(tag);
        }
    }
    if (!allowMany && (limit ?? (target === 'a' || target === 'e' ? Infinity : 1)) !== 1) return null;
    if (target === 'a' || target === 'p' || target === 'r') {
        if (type && type !== 'minecraft:player') return null;
        type = 'minecraft:player';
    }
    if (target === 's' && receiver) {
        if (type && type !== receiver.name.text) return null;
        type = receiver.name.text;
    }
    if (!type || excludedTypes.has(type) || [...tags].some(tag => excludedTags.has(tag))) return null;
    const matches = [...index.entities.values()].filter(declaration =>
        declaration.name.text === type && declaration.tags.every(tag => tags.has(tag)));
    const mostSpecific = matches.find(candidate =>
        matches.every(other => other === candidate || other.tags.every(tag => candidate.tags.includes(tag))));
    return mostSpecific ?? null;
}

function executeContext(line, index, receiver = null) {
    const prefix = /^\s*execute\s+/.exec(line);
    if (!prefix) return null;
    let cursor = prefix[0].length;
    let declaration = receiver;
    const storageGuards = [];
    const storageWrites = [];
    for (;;) {
        const rest = line.slice(cursor);
        const run = /^run\s+/.exec(rest);
        if (run) return { declaration, commandStart: cursor + run[0].length, storageGuards, storageWrites };
        const storage = /^(if\s+data|unless\s+data|store\s+(?:result|success))\s+storage\s+([a-z0-9_./:-]+)\s+/.exec(rest);
        if (storage) {
            const [clause, action, id] = storage;
            const idStart = cursor + clause.lastIndexOf(id);
            const idEnd = idStart + id.length;
            const start = cursor + clause.length;
            const end = argumentEnd(line, start);
            if (end == null || end === start) return null;
            const path = line.slice(start, end);
            if (/^store\s/.test(action)) {
                const output = /^\s+(byte|short|int|long|float|double)\s+[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s+/.exec(line.slice(end));
                if (!output) return null;
                const typeStart = end + output[0].indexOf(output[1]);
                const storeKind = /\bsuccess$/.test(action) ? 'success' : 'result';
                storageWrites.push({ id, idStart, idEnd, path, pathStart: start, name: output[1], storeKind, start: typeStart, end: typeStart + output[1].length });
                cursor = end + output[0].length;
            } else {
                const gap = /^\s+/.exec(line.slice(end));
                if (!gap) return null;
                if (/^if\s/.test(action)) storageGuards.push({ id, idStart, idEnd, path, pathStart: start });
                cursor = end + gap[0].length;
            }
            continue;
        }
        const skipArgs = count => {
            for (let i = 0; i < count; i++) {
                const end = argumentEnd(line, cursor);
                if (end == null || end === cursor) return false;
                const gap = /^\s+/.exec(line.slice(end));
                if (!gap) return false;
                cursor = end + gap[0].length;
            }
            return true;
        };
        const itemsClause = /^(?:if|unless)\s+items\s+(entity|block)\s+/.exec(rest);
        if (itemsClause) {
            cursor += itemsClause[0].length;
            if (!skipArgs(itemsClause[1] === 'block' ? 5 : 3)) return null;
            continue;
        }
        const scoreClause = /^(?:if|unless)\s+score\s+/.exec(rest);
        if (scoreClause) {
            cursor += scoreClause[0].length;
            if (!skipArgs(2)) return null;
            const cmp = /^(?:matches\s+|(?:<|<=|=|>=|>)\s+)/.exec(line.slice(cursor));
            if (!cmp) return null;
            cursor += cmp[0].length;
            if (!skipArgs(cmp[0].startsWith('matches') ? 1 : 2)) return null;
            continue;
        }
        const simpleClause = /^(?:(anchored|in|align)\s+|(positioned|rotated)\s+as\s+|(positioned)\s+(?!over\s)|((?:if|unless)\s+(?:predicate|dimension|function))\s+|((?:if|unless)\s+loaded)\s+|((?:if|unless)\s+block)\s+|((?:if|unless)\s+biome)\s+)/.exec(rest);
        if (simpleClause) {
            cursor += simpleClause[0].length;
            const count = simpleClause[1] || simpleClause[2] || simpleClause[4] ? 1
                : simpleClause[5] ? 2 : simpleClause[3] ? 3 : 4;
            if (!skipArgs(count)) return null;
            continue;
        }
        const rotatedPair = /^rotated\s+/.exec(rest);
        if (rotatedPair) {
            cursor += rotatedPair[0].length;
            if (!skipArgs(2)) return null;
            continue;
        }
        const clause = /^(as|at|if\s+entity|unless\s+entity)\s+/.exec(rest);
        if (!clause) return null;
        const start = cursor + clause[0].length;
        const end = argumentEnd(line, start);
        if (end == null || end === start) return null;
        const gap = /^\s+/.exec(line.slice(end));
        if (!gap) return null;
        const selector = line.slice(start, end);
        const self = /^@s(?:\[|$)/.test(selector);
        const operation = clause[1].split(/\s+/)[0];
        if (operation === 'as' && !self) {
            declaration = entityDeclaration(selector, index, true);
        } else if ((operation === 'as' || operation === 'if') && self) {
            declaration = entityDeclaration(selector, index, true, declaration);
        }
        cursor = end + gap[0].length;
    }
}

function isPlayerSelector(selector, receiver) {
    const parsed = parseSelector(selector);
    if (!parsed) return false;
    const { target, entries } = parsed;
    const positiveTypes = entries.filter(e => e.key === 'type' && !e.value.startsWith('!'))
        .map(e => {
            const id = e.value.trim();
            return id.includes(':') ? id : 'minecraft:' + id;
        });
    const excludesPlayer = entries.some(e => e.key === 'type' && e.value.startsWith('!')
        && ['player', 'minecraft:player'].includes(e.value.slice(1).trim()));
    if (excludesPlayer) return false;
    if (target === 'a' || target === 'p' || target === 'r') {
        return positiveTypes.every(id => id === 'minecraft:player');
    }
    if (positiveTypes.includes('minecraft:player')) return true;
    return target === 's' && receiver?.name?.text === 'minecraft:player' && positiveTypes.length === 0;
}

module.exports = { parseSelector, entityDeclaration, executeContext, isPlayerSelector };
