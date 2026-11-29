const { resource } = require('../core');
const { argumentEnd } = require('./arguments');

function giveContext(line) {
    const prefix = /^\s*give\s+/.exec(line);
    if (!prefix) return null;
    const targetStart = prefix[0].length;
    const targetEnd = argumentEnd(line, targetStart);
    if (targetEnd == null || targetEnd === targetStart) return null;
    const item = /^\s+([a-z0-9_.:/-]+)\[/.exec(line.slice(targetEnd));
    if (!item) return null;
    const id = item[1].includes(':') ? item[1] : 'minecraft:' + item[1];
    if (!resource.test(id)) return null;
    const start = targetEnd + item[0].length;
    const end = argumentEnd(line, start - 1);
    return { start, end: end == null ? null : end - 1 };
}

function componentEntries(line, start, end) {
    const entries = [];
    const source = line.slice(start, end);
    let cursor = 0;
    while (cursor < source.length) {
        if (!source.slice(cursor).trim()) break;
        const next = argumentEnd(source, cursor, /,/);
        if (next == null) return null;
        const entry = /^(\s*)(!?[a-z0-9_.:/-]+)(\s*=\s*)?/.exec(source.slice(cursor, next));
        if (!entry) return null;
        const name = entry[2];
        const key = { value: name, start: start + cursor + entry[1].length, end: start + cursor + entry[1].length + name.length };
        const valueStart = start + cursor + entry[0].length;
        const valueEnd = start + next;
        if (name.startsWith('!')) {
            if (entry[3] || line.slice(valueStart, valueEnd).trim()) return null;
            entries.push({ key, removed: true });
        } else {
            if (!entry[3] || !line.slice(valueStart, valueEnd).trim()) return null;
            entries.push({ key, valueStart, valueEnd });
        }
        cursor = next + 1;
    }
    return entries;
}

function giveCompletion(line, cursor, context, fields) {
    if (cursor < context.start || (context.end != null && cursor > context.end)) return [];
    const before = line.slice(context.start, cursor);
    const segment = /(?:^|,)\s*(!?)([a-z0-9_.:/-]*)$/.exec(before);
    if (!segment) return [];
    const priorEnd = context.start + segment.index;
    const prior = componentEntries(line, context.start, priorEnd);
    if (!prior) return [];
    const removal = segment[1] === '!';
    const prefix = segment[2];
    const start = cursor - prefix.length;
    const end = cursor + /^[a-z0-9_.:/-]*/.exec(line.slice(cursor))[0].length;
    const hasAssignment = /^\s*=/.test(line.slice(end));
    const used = new Set(prior.map(({ key }) => {
        const name = key.value.replace(/^!/, '');
        return name.includes(':') ? name : 'minecraft:' + name;
    }));
    return [...fields.values()].filter(field => !used.has(field.name.text)
        && (field.name.text.startsWith(prefix) || field.name.text.slice('minecraft:'.length).startsWith(prefix)))
        .map(field => ({
            label: field.name.text, detail: field.resolved.name,
            insertText: field.name.text + (removal || hasAssignment ? '' : '='), start, end
        }));
}

module.exports = { giveContext, componentEntries, giveCompletion };
