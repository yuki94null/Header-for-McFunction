const { resource } = require('../core');
const { argumentEnd } = require('./arguments');

function positionAt(line, start) {
    const match = /^(\S+)\s+(\S+)\s+(\S+)(?=\s|$)/.exec(line.slice(start));
    if (!match) return null;
    const coordinates = match.slice(1);
    if (!coordinates.every(value => /^(?:-?\d+|[~^](?:-?\d+)?)$/.test(value))) return null;
    const local = coordinates.filter(value => value.startsWith('^')).length;
    if (local && local !== 3) return null;
    return { coordinates, end: start + match[0].length };
}

function blockContext(line, index) {
    const prefix = /^\s*execute\s+if\s+block\s+/.exec(line);
    if (!prefix) return null;
    const condition = positionAt(line, prefix[0].length);
    if (!condition) return null;
    const gap = /^\s+/.exec(line.slice(condition.end));
    if (!gap) return null;
    const predicateStart = condition.end + gap[0].length;
    const predicateEnd = argumentEnd(line, predicateStart);
    if (predicateEnd == null) return null;
    const predicate = line.slice(predicateStart, predicateEnd);
    const name = /^([a-z0-9_.:/-]+)(?:\[[\s\S]*\])?(?:\{[\s\S]*\})?$/.exec(predicate)?.[1];
    if (!name) return null;
    const id = name.includes(':') ? name : 'minecraft:' + name;
    if (!resource.test(id)) return null;
    const declaration = index.blocks.get(id);
    if (!declaration || declaration.invalid) return null;
    const command = /^\s+run\s+data\s+(get|modify)\s+block\s+/.exec(line.slice(predicateEnd));
    if (!command) return null;
    const start = predicateEnd + command[0].length;
    const target = positionAt(line, start);
    if (!target || !target.coordinates.every((value, i) => value === condition.coordinates[i])) return null;
    return {
        start, end: target.end, declaration, read: command[1] === 'get',
        predicate: { text: name, start: predicateStart, end: predicateStart + name.length }
    };
}

module.exports = { blockContext };
