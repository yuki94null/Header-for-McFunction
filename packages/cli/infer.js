const { identifier, resource } = require('../core');
const { readSnbt } = require('../minecraft');

function inferStorage(id, source) {
    if (!resource.test(id)) throw new Error('Storage ID must have a namespace, e.g. game:runtime.');
    const value = readSnbt(source, 0);
    if (value?.type !== 'compound') throw new Error('Input must be an SNBT compound.');
    for (const key of value.fields.keys()) {
        if (!identifier.test(key)) throw new Error(`Storage field cannot be represented in HMF: ${JSON.stringify(key)}.`);
    }
    const structures = [];
    const names = new Set();
    function newName(hint) {
        const base = 'Hmf' + hint.replace(/[^A-Za-z0-9]+/g, ' ')
            .split(' ').filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join('');
        let name = base;
        for (let n = 2; names.has(name); n++) name = base + n;
        names.add(name);
        return name;
    }
    function fields(values, hint) {
        const groups = new Map();
        for (const item of values) {
            for (const [name, entry] of item.fields) {
                if (!groups.has(name)) groups.set(name, []);
                groups.get(name).push(entry.value);
            }
        }
        return [...groups].map(([name, items]) => {
            const type = infer(items, hint + ' ' + name);
            const optional = items.length < values.length;
            const fieldType = optional && type.includes(' | ') ? '(' + type + ')' : type;
            return `    ${name}: ${fieldType}${optional ? '?' : ''};`;
        });
    }
    function infer(items, hint) {
        const grouped = new Map();
        for (const item of items) {
            if (!grouped.has(item.type)) grouped.set(item.type, []);
            grouped.get(item.type).push(item);
        }
        return [...grouped].map(([tag, values]) => {
            if (tag === 'list') {
                const elements = values.flatMap(item => item.items);
                const type = elements.length ? infer(elements, hint + ' Item') : 'any';
                return (type.includes(' | ') ? '(' + type + ')' : type) + '[]';
            }
            if (tag === 'compound') {
                if (values.some(item => [...item.fields.keys()].some(key => !identifier.test(key)))) return 'compound';
                const name = newName(hint);
                structures.push([`struct ${name} {`, ...fields(values, hint), '}'].join('\n'));
                return name;
            }
            return tag;
        }).join(' | ');
    }
    const [namespace, name] = id.split(':');
    const storage = [`storage ${id} {`, ...fields([value], name), '}'].join('\n');
    return [`namespace ${namespace};`, ...structures, storage].join('\n\n') + '\n';
}

module.exports = { inferStorage };
