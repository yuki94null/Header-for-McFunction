const { diagnostic, resource } = require('../core');
const { scoreboardContext, inspectScoreboard, completeScoreboard } = require('./scoreboard');
const { argumentEnd } = require('./arguments');
const { parseSelector, entityDeclaration, executeContext, isPlayerSelector } = require('./entity');
const { blockContext } = require('./block');
const { itemStack } = require('../core/item-stack');
const { giveContext, componentEntries, giveCompletion } = require('./give');

const itemComponents = itemStack.fields.get('components').resolved;

function readSnbt(text, offset) {
    let cursor = offset;
    const skip = () => { while (/\s/.test(text[cursor] || '') && cursor < text.length) cursor++; };
    function take(char) {
        skip();
        if (text[cursor] !== char) return false;
        cursor++;
        return true;
    }
    function expect(char) {
        if (!take(char)) throw new SyntaxError(`Expected ${char}`);
    }
    function atom() {
        skip();
        const start = cursor;
        const quote = text[cursor];
        if (quote === '"' || quote === "'") {
            cursor++;
            let value = '';
            while (cursor < text.length) {
                const char = text[cursor++];
                if (char === quote) return { value, quoted: true, start, end: cursor };
                if (char === '\\') {
                    const escaped = text[cursor++];
                    if (escaped !== quote && escaped !== '\\') throw new SyntaxError('Invalid escape');
                    value += escaped;
                } else {
                    value += char;
                }
            }
            throw new SyntaxError('Unterminated string');
        }
        const value = /^[A-Za-z0-9_.+-]+/.exec(text.slice(cursor))?.[0];
        if (!value) throw new SyntaxError('Expected token');
        cursor += value.length;
        return { value, start, end: cursor };
    }
    function scalar(token) {
        const { value, quoted } = token;
        if (quoted) return { ...token, type: 'string' };
        if (/^(true|false)$/i.test(value)) return { ...token, type: 'byte', value: /^true$/i.test(value) ? 1 : 0 };
        if (/^[+-]?0[xbo][0-9a-f]+$/i.test(value) || /^[+-]?\d[\d_]*_\d/i.test(value)) {
            throw new SyntaxError('Version-specific number');
        }
        const integer = /^([+-]?\d+)([bsl]?)$/i.exec(value);
        if (integer) {
            const type = { b: 'byte', s: 'short', l: 'long', '': 'int' }[integer[2].toLowerCase()];
            const bits = { byte: 8n, short: 16n, int: 32n, long: 64n }[type];
            const limit = 1n << (bits - 1n);
            const number = BigInt(integer[1]);
            if (number >= -limit && number < limit) return { ...token, type, value: Number(number) };
            throw new SyntaxError('Number outside supported range');
        }
        const real = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?([fd]?)$/i.exec(value);
        if (real) return { ...token, type: real[1].toLowerCase() === 'f' ? 'float' : 'double' };
        return { ...token, type: 'string' };
    }
    function value(depth = 0) {
        if (depth > 128) throw new SyntaxError('NBT nesting limit');
        skip();
        const start = cursor;
        if (take('{')) {
            const fields = new Map();
            if (!take('}')) {
                for (;;) {
                    const key = atom();
                    expect(':');
                    fields.set(key.value, { key, value: value(depth + 1) });
                    if (take('}')) break;
                    expect(',');
                    if (take('}')) break;
                }
            }
            return { type: 'compound', fields, start, end: cursor };
        }
        if (take('[')) {
            skip();
            const arrayTypes = { B: 'byte', I: 'int', L: 'long' };
            const element = arrayTypes[text[cursor]] && text[cursor + 1] === ';' ? arrayTypes[text[cursor]] : null;
            const items = [];
            if (element) cursor += 2;
            if (!take(']')) {
                for (;;) {
                    const item = value(depth + 1);
                    if (element && item.type !== element) throw new SyntaxError('Invalid array element');
                    items.push(item);
                    if (take(']')) break;
                    expect(',');
                    if (take(']')) break;
                }
            }
            return { type: element ? element + '_array' : 'list', items, start, end: cursor };
        }
        return scalar(atom());
    }
    try {
        const result = value();
        skip();
        return cursor === text.length ? result : null;
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return null;
    }
}

    const command = /^\s*data\s+modify\s+storage\s+/;
function context(line, start = 0) {
    const prefix = command.exec(line.slice(start));
    return prefix ? storageContext(line, start + prefix[0].length) : null;
}
function anyStorageCommandContext(line, start = 0) {
    const prefix = /^\s*data\s+(?:modify|remove|get)\s+storage\s+/.exec(line.slice(start));
    return prefix ? storageContext(line, start + prefix[0].length) : null;
}

function storageContext(line, start, afterId = start + /^\S*/.exec(line.slice(start))[0].length) {
    const id = line.slice(start, afterId);
    const gap = /^\s+/.exec(line.slice(afterId));
    const pathStart = gap ? afterId + gap[0].length : null;
    const path = pathStart == null ? '' : /^\S*/.exec(line.slice(pathStart))[0];
    const pathEnd = pathStart == null ? null : pathStart + path.length;
    return { id: { text: id, start, end: afterId }, path, pathStart, pathEnd };
}

function entityContext(line, index, execution, receiver) {
    const commandStart = execution?.commandStart ?? 0;
    const prefix = /^\s*data\s+(modify|get)\s+entity\s+/.exec(line.slice(commandStart));
    if (!prefix) return null;
    const start = commandStart + prefix[0].length;
    const end = argumentEnd(line, start);
    if (end == null || end === start) return null;
    const selector = line.slice(start, end);
    const declaration = /^@s(?:\[|$)/.test(selector)
        ? entityDeclaration(selector, index, false, execution ? execution.declaration : receiver)
        : !execution ? entityDeclaration(selector, index) : null;
    return declaration ? { ...storageContext(line, start, end), declaration, read: prefix[1] === 'get' } : null;
}

function typedDataContext(line, index, execution, receiver) {
    const entity = entityContext(line, index, execution, receiver);
    if (entity) return entity;
    const block = blockContext(line, index);
    return block ? {
        ...storageContext(line, block.start, block.end), id: block.predicate,
        declaration: block.declaration, read: block.read
    } : null;
}

function pathTokens(path, start, allowIncompleteField = false) {
    const tokens = [];
    let cursor = 0;
    function take(pattern, kind) {
        const text = pattern.exec(path.slice(cursor))?.[0];
        if (!text) return false;
        tokens.push({ kind, text, start: start + cursor, end: start + cursor + text.length });
        cursor += text.length;
        return true;
    }
    for (;;) {
        if (take(/^(?:"(?:[^"\\]|\\["\\])*"|'(?:[^'\\]|\\['\\])*')/, 'field')) {
            const token = tokens.at(-1);
            token.key = token.text.slice(1, -1).replace(/\\([\\"'])/g, '$1');
        } else if (!take(/^[A-Za-z_][A-Za-z_0-9]*/, 'field')) {
            if (allowIncompleteField && cursor === path.length) {
                tokens.push({ kind: 'field', text: '', start: start + cursor, end: start + cursor });
                return tokens;
            }
            return null;
        }
        while (take(/^\[-?\d+\]/, 'index')) {}
        if (cursor === path.length) return tokens;
        if (path[cursor++] !== '.') return null;
    }
}

const arrayElements = new Map([['byte_array', 'byte'], ['int_array', 'int'], ['long_array', 'long']]);
const qualifiedId = value => value.includes(':') ? value : 'minecraft:' + value;
const fieldPath = parts => parts?.every(part => part.kind === 'field') ? parts.map(part => part.key ?? part.text) : null;
const presencePath = parts => parts?.every(part => part.kind === 'field' || part.kind === 'index')
    ? parts.map(part => part.kind === 'index' ? Number(part.text.slice(1, -1)) : (part.key ?? part.text))
    : null;
const presenceKey = (id, parts) => JSON.stringify([qualifiedId(id), ...parts]);

function rememberFields(known, id, parts) {
    for (let end = 1; end <= parts.length; end++) known.add(presenceKey(id, parts.slice(0, end)));
}

function trackStoragePresence(line, known) {
    if (/^\s*(?:#|$)/.test(line)) return;
    const removed = /^\s*data\s+remove\s+storage\s+([a-z0-9_./:-]+)(?:\s+(\S+))?\s*$/.exec(line);
    if (removed) {
        const [, rawId, rawPath] = removed;
        if (!resource.test(qualifiedId(rawId))) {
            known.clear();
            return;
        }
        const storagePrefix = JSON.stringify([qualifiedId(rawId)]).slice(0, -1);
        if (!rawPath) {
            for (const key of known) if (key.startsWith(storagePrefix + ',')) known.delete(key);
            return;
        }
        const parts = presencePath(pathTokens(rawPath, 0));
        if (!parts) {
            known.clear();
            return;
        }
        const exact = presenceKey(rawId, parts);
        const descendants = exact.slice(0, -1) + ',';
        known.delete(exact);
        for (const key of known) if (key.startsWith(descendants)) known.delete(key);
        return;
    }
    const target = context(line);
    const path = target?.path && presencePath(pathTokens(target.path, target.pathStart));
    const set = path && /^\s+set\s+value\s+/.exec(line.slice(target.pathEnd));
    const literal = set && readSnbt(line, target.pathEnd + set[0].length);
    const computed = !literal && path && computeOutput(line, target.pathEnd);
    const isSetCompute = computed?.operation === 'set';
    if ((!literal && !isSetCompute) || !resource.test(qualifiedId(target.id.text))) {
        known.clear();
        return;
    }
    const descendants = presenceKey(target.id.text, path).slice(0, -1) + ',';
    for (const key of known) if (key.startsWith(descendants)) known.delete(key);
    rememberFields(known, target.id.text, path);
    if (!literal) return;
    function addMembers(value, parts) {
        for (const [key, member] of value.fields ?? []) {
            const child = [...parts, key];
            known.add(presenceKey(target.id.text, child));
            addMembers(member.value, child);
        }
    }
    addMembers(literal, path);
}

function computeOutput(line, pathEnd) {
    if (pathEnd == null) return null;
    const prefix = /^\s+(set|merge|append|prepend|insert\s+-?\d+)\s+compute\s+(default|entity|block)\s+/.exec(line.slice(pathEnd));
    if (!prefix) return null;
    let start = pathEnd + prefix[0].length;
    const targets = { default: 0, entity: 1, block: 3 }[prefix[2]];
    for (let i = 0; i < targets; i++) {
        const end = argumentEnd(line, start);
        const gap = end != null && /^\s+/.exec(line.slice(end));
        if (!gap || end === start) return null;
        start = end + gap[0].length;
    }
    const type = /^(integer|float)\s+(?=\S)/.exec(line.slice(start));
    if (!type) return null;
    const providerStart = start + type[0].length;
    const providerEnd = argumentEnd(line, providerStart);
    if (providerEnd == null || line.slice(providerEnd).trim()) return null;
    return { operation: prefix[1], name: type[1] === 'integer' ? 'int' : 'float', start, end: start + type[1].length };
}

function indexedType(type) {
    const scalar = arrayElements.get(type.nbt ?? type.name);
    return type.element ?? (scalar ? { name: scalar } : null);
}

function insertionType(type) {
    const elements = (type.alternatives ?? [type]).map(target => {
        if (target.name === 'any') return target;
        if (target.name === 'uuid') return null;
        return indexedType(target);
    }).filter(Boolean);
    if (elements.length <= 1) return elements[0] ?? null;
    return { name: elements.map(element => element.display ?? element.name).join(' | '), alternatives: elements };
}

function insertionError(type) {
    return type.name === 'uuid' ? 'UUID must keep its four integers.' : 'Insertion requires a list or array destination.';
}

function mergeTargets(type) {
    if (type.alternatives) return type.alternatives.flatMap(mergeTargets);
    return type.fields || type.name === 'compound' || type.name === 'any' ? [type] : [];
}

function canSupplyCompound(type) {
    if (type.alternatives) return type.alternatives.every(canSupplyCompound);
    return Boolean(type.fields) || type.name === 'compound' || type.name === 'any';
}

function resolvePath(type, parts, symbols, unknown) {
    for (const part of parts) {
        if (type.name === 'any' || type.name === 'compound' || type.alternatives) return null;
        if (part.kind === 'index') {
            type = indexedType(type);
        } else {
            const key = part.key ?? part.text;
            const field = type.fields?.get(type.componentMap ? qualifiedId(key) : key);
            if (!field && type.componentMap) return null;
            type = field?.resolved;
            if (field) symbols.push({ token: part, declaration: field, type });
        }
        if (!type) {
            unknown(part, part.kind === 'index' ? `Cannot index this field: ${part.text}.` : `Unknown field: ${part.text}.`);
            return null;
        }
    }
    return type;
}

function checkValue(expected, actual, emit, partial = false, catalog) {
    if (expected.name === 'any') return;
    if (expected.alternatives) {
        const failures = [];
        for (const alternative of expected.alternatives) {
            const issues = [];
            checkValue(alternative, actual, (...issue) => issues.push(issue), partial, catalog);
            if (!issues.length) return;
            failures.push(issues);
        }
        if (failures.every(issues => issues[0][0] === 'HMF3001' && issues[0][1] === actual)) {
            emit('HMF3001', actual, `Expected ${expected.display ?? expected.name}; found ${actual.type}.`);
        } else {
            const closest = failures.reduce((best, issues) => issues.length < best.length ? issues : best);
            for (const issue of closest) emit(...issue);
        }
        return;
    }
    const actualType = expected.fields ? 'compound' : expected.element ? 'list' : expected.enumBase ?? expected.nbt ?? expected.name;
    const valid = actualType === 'bool' ? actual.type === 'byte' && [0, 1].includes(actual.value) : actualType === actual.type;
    if (!valid) {
        emit('HMF3001', actual, `Expected ${expected.display ?? expected.name}; found ${actual.type}.`);
        return;
    }
    if (expected.values && !expected.values.has(actual.value)) {
        emit('HMF3004', actual, `Value is not declared in ${expected.display ?? expected.name}.`);
        return;
    }
    if (expected.name === 'uuid' && actual.items.length !== 4) {
        emit('HMF3001', actual, 'UUID must contain exactly four integers.');
        return;
    }
    if (expected.name === 'selector' && !parseSelector(actual.value)) {
        emit('HMF3001', actual, 'Expected a selector such as @s or @e[type=minecraft:marker,limit=1].');
        return;
    }
    if ((expected.name === 'resource' || expected.category) && !resource.test(qualifiedId(actual.value))) {
        emit('HMF3001', actual, `Invalid resource ID for ${expected.display ?? expected.name}.`);
        return;
    }
    const available = expected.category === 'function' || expected.category === 'predicate' ? catalog?.[expected.category] : null;
    if (available) {
        const id = qualifiedId(actual.value);
        const namespace = id.split(':')[0];
        if (namespace !== 'minecraft' && catalog.namespaces.has(namespace) && !available.has(id)) {
            emit('HMF5001', actual, `Unknown ${expected.category} ID: ${id}.`);
        }
    }
    if (expected.minimum !== undefined && actual.value < expected.minimum) {
        emit('HMF3001', actual, `Expected an integer of at least ${expected.minimum}.`);
        return;
    }
    if (expected.element) {
        for (const item of actual.items) checkValue(expected.element, item, emit, false, catalog);
        return;
    }
    if (!expected.fields) return;
    if (expected.componentMap) {
        for (const [key, member] of actual.fields) {
            const removed = key.startsWith('!');
            const id = qualifiedId(removed ? key.slice(1) : key);
            if (!resource.test(id)) {
                emit('HMF3001', member.key, 'Invalid item component ID.');
            } else if (removed) {
                if (member.value.type !== 'compound' || member.value.fields.size !== 0) {
                    emit('HMF3001', member.value, 'A removed item component requires an empty compound.');
                }
            } else {
                const field = expected.fields.get(id);
                if (field) checkValue(field.resolved, member.value, emit, partial, catalog);
            }
        }
        return;
    }
    for (const [name, field] of expected.fields) {
        const member = actual.fields.get(name);
        if (member) checkValue(field.resolved, member.value, emit, partial, catalog);
        else if (!partial && !field.resolved.optional) emit('HMF3003', actual, `Missing required field: ${name}.`);
    }
    for (const [name, member] of actual.fields) {
        if (!expected.fields.has(name)) emit('HMF3002', member.key, `Unknown field: ${name}.`);
    }
}

const severities = { error: 1, warning: 2, info: 3, hint: 4, ignore: 0 };
function resourceSeverity(config) {
    return severities[config.unknownResource] ?? (config.mode === 'strict' ? 2 : 0);
}
const macroCodes = { HMF3001: 'HMF4002', HMF3002: 'HMF4003', HMF3003: 'HMF4001', HMF3004: 'HMF4002' };
const functionCommand = /^\s*function\s+/;
function functionContext(line, commandStart) {
    const prefix = functionCommand.exec(line.slice(commandStart));
    if (!prefix) return null;
    const start = commandStart + prefix[0].length;
    const text = /^[^\s]*/.exec(line.slice(start))[0];
    const end = start + text.length;
    const id = text.startsWith('#')
        ? (text.includes(':') ? text : '#minecraft:' + text.slice(1))
        : (text.includes(':') ? text : 'minecraft:' + text);
    return { token: { text, start, end }, id, argumentsStart: end + /^\s*/.exec(line.slice(end))[0].length };
}

function functionCall(line, index, execution = executeContext(line, index)) {
    const commandStart = execution?.commandStart ?? 0;
    const returned = /^\s*return\s+run\s+/.exec(line.slice(commandStart));
    return functionContext(line, commandStart + (returned?.[0].length ?? 0));
}

function functionStorage(line, start) {
    const prefix = /^with\s+storage\s+/.exec(line.slice(start));
    return prefix ? storageContext(line, start + prefix[0].length) : null;
}

function inspectStorageArguments(line, ctx, expected, index, config, result, emitMacro, guards) {
    const hasPath = Boolean(ctx.path);
    const path = hasPath ? pathTokens(ctx.path, ctx.pathStart) : [];
    const source = index.storage.get(ctx.id.text);
    if (!resource.test(ctx.id.text)) return;
    if (source && !source.invalid) result.symbols.push({ token: ctx.id, declaration: source, type: source.resolved });
    if (!path || (hasPath && line.slice(ctx.pathEnd).trim())) return;
    const mode = config.mode || 'normal';
    function emit(code, token, message, severity) {
        if ((mode === 'normal' || mode === 'strict') && severity) {
            result.diagnostics.push(diagnostic(code, token, message, severity));
        }
    }
    if (!source) {
        if (!index.incomplete) emit('HMF5001', ctx.id, `Undeclared storage: ${ctx.id.text}.`,
            severities[config.unknownStorage] ?? (mode === 'strict' ? 2 : 0));
        return;
    }
    if (source.invalid) return;
    const actual = resolvePath(source.resolved, path, result.symbols, (part, message) =>
        emit('HMF3002', part, message, severities[config.unknownField] ?? 1));
    if (!actual) return;
    const location = path.at(-1) ?? ctx.id;
    const base = presencePath(path);
    const known = guards.length ? new Set(config.storagePresence) : config.storagePresence;
    for (const guard of guards) {
        const guarded = presencePath(pathTokens(guard.path, 0));
        if (guarded) rememberFields(known, guard.id, guarded);
    }
    const present = base && known?.size ? (parts => known.has(presenceKey(ctx.id.text, [...base, ...parts]))) : undefined;
    compareTypes(expected, actual, (code, message) => emitMacro(code, location, message), undefined, present);
}

function compareTypes(expected, actual, emit, copyOptions, present) {
    function compare(wanted, supplied, name = '', report = emit, partial = copyOptions?.partial, parts = present ? [] : null) {
        const subject = name ? (copyOptions ? `Field ${name}` : `Argument ${name}`)
            : copyOptions ? 'Source value' : 'Storage arguments';
        if (wanted.name === 'any' || supplied.name === 'any') return;
        if (supplied.alternatives) {
            for (const alternative of supplied.alternatives) {
                const issues = [];
                compare(wanted, alternative, name, (...issue) => issues.push(issue), partial, parts);
                if (issues.length) {
                    report('HMF3001', `${subject} may contain an incompatible type from ${supplied.display ?? supplied.name}.`);
                    break;
                }
            }
            return;
        }
        if (wanted.alternatives) {
            const compatible = wanted.alternatives.some(alternative => {
                let valid = true;
                compare(alternative, supplied, name, () => { valid = false; }, partial, parts);
                return valid;
            });
            if (!compatible) report('HMF3001', `${subject}: expected ${wanted.display ?? wanted.name}; found ${supplied.name}.`);
            return;
        }
        if (wanted.element && supplied.element) {
            compare(wanted.element, supplied.element, name + '[]', report, false, null);
            return;
        }
        if (wanted.fields && supplied.fields) {
            for (const [key, field] of wanted.fields) {
                const argument = supplied.fields.get(key);
                const member = name ? name + '.' + key : key;
                const memberParts = parts && [...parts, key];
                if (!partial && !field.resolved.optional &&
                    (!argument || (argument.resolved.optional && !(memberParts && present?.(memberParts))))) {
                    report('HMF3003', `Required field may be absent: ${member}.`);
                }
                if (argument) compare(field.resolved, argument.resolved, member, report, partial, memberParts);
            }
            if (copyOptions?.checkExtraFields && !wanted.componentMap) {
                for (const key of supplied.fields.keys()) {
                    if (!wanted.fields.has(key)) report('HMF3002', `Undeclared destination field: ${name ? name + '.' : ''}${key}.`);
                }
            }
            return;
        }
        const wantedTag = wanted.fields ? 'compound' : wanted.enumBase ?? wanted.nbt ?? wanted.name;
        const suppliedTag = supplied.fields ? 'compound' : supplied.enumBase ?? supplied.nbt ?? supplied.name;
        if (wanted.category && supplied.category && wanted.category !== supplied.category) {
            report('HMF3001', `${subject}: expected ${wanted.name}; found ${supplied.name}.`);
            return;
        }
        if ((wanted.name === 'selector' && (supplied.name === 'resource' || supplied.category))
            || (supplied.name === 'selector' && (wanted.name === 'resource' || wanted.category))) {
            report('HMF3001', `${subject}: expected ${wanted.name}; found ${supplied.name}.`);
            return;
        }
        if (wanted.values && supplied.values && wantedTag === suppliedTag && [...supplied.values].some(value => !wanted.values.has(value))) {
            report('HMF3004', `${subject} may contain a value outside ${wanted.display ?? wanted.name}.`);
            return;
        }
        if (wantedTag === suppliedTag || (wantedTag === 'byte' && suppliedTag === 'bool')
            || (wantedTag === 'bool' && suppliedTag === 'byte')) return;
        report('HMF3001', `${subject}: expected ${wantedTag}; found ${suppliedTag}.`);
    }
    compare(expected, actual);
}

function storageCopySource(line, destination) {
    if (destination.pathEnd == null || !destination.path) return null;
    const prefix = /^\s+(set|merge|append|prepend|insert\s+-?\d+)\s+from\s+storage\s+/.exec(line.slice(destination.pathEnd));
    return prefix ? { ...storageContext(line, destination.pathEnd + prefix[0].length), operation: prefix[1] } : null;
}

function inspectFunction(line, ctx, index, config, guards, receiver) {
    const result = { diagnostics: [], symbols: [] };
    const declaration = resource.test(ctx.id.replace(/^#/, '')) && index.functions.get(ctx.id);
    if (!declaration || declaration.invalid) return result;
    const type = declaration.resolved;
    result.symbols.push({ token: ctx.token, declaration, type });
    const mode = config.mode || 'normal';
    function emitMacro(code, token, message) {
        if (mode === 'off' || (mode === 'basic' && code !== 'HMF3001')) return;
        const severity = code === 'HMF5001' ? resourceSeverity(config)
            : code === 'HMF3002' ? severities[config.unknownMacroArgument] ?? 2 : 1;
        if (severity) result.diagnostics.push(diagnostic(macroCodes[code] ?? code, token, message, severity));
    }
    if (mode !== 'off' && declaration.owner?.kind === 'entity' && receiver
        && declaration.owner.name.text !== receiver.name.text) {
        result.diagnostics.push(diagnostic('HMF3001', ctx.token,
            `Expected executor ${declaration.owner.name.text}, got ${receiver.name.text}.`));
    }
    const storage = functionStorage(line, ctx.argumentsStart);
    if (storage) {
        inspectStorageArguments(line, storage, type, index, config, result, emitMacro, guards);
        return result;
    }
    const args = line.slice(ctx.argumentsStart);
    // A bare call supplies no macro arguments. Other vanilla argument sources
    // require separate analysis and are outside this command form.
    const actual = !args ? { type: 'compound', fields: new Map(), start: ctx.token.start, end: ctx.token.end }
        : args.startsWith('{') ? readSnbt(line, ctx.argumentsStart) : null;
    if (!actual) return result;
    for (const [name, member] of actual.fields) {
        const field = type.fields.get(name);
        if (field) result.symbols.push({ token: member.key, declaration: field, type: field.resolved });
    }
    checkValue(type, actual, emitMacro, false, !index.incomplete && resourceSeverity(config) ? index.resources : undefined);
    return result;
}

function methodReceiver(index, config) {
    const method = index.functions.get(config.functionId);
    return method && !method.invalid && method.owner?.kind === 'entity' ? method.owner : null;
}

function inspectLine(line, index, config = {}) {
    const receiver = methodReceiver(index, config);
    const execution = executeContext(line, index, receiver);
    const result = inspectCommand(line, index, config, execution, receiver);
    for (const guard of execution?.storageGuards ?? []) {
        const declaration = index.storage.get(guard.id);
        if (!declaration || declaration.invalid) continue;
        result.symbols.push({ token: { text: guard.id, start: guard.idStart, end: guard.idEnd }, declaration, type: declaration.resolved });
        const path = pathTokens(guard.path, guard.pathStart);
        if (path) resolvePath(declaration.resolved, path, result.symbols, () => {});
    }
    for (const output of execution?.storageWrites ?? []) {
        const declaration = index.storage.get(output.id);
        const path = pathTokens(output.path, output.pathStart);
        if (!declaration || declaration.invalid || !path) continue;
        if (output.idStart != null) {
            result.symbols.push({ token: { text: output.id, start: output.idStart, end: output.idEnd }, declaration, type: declaration.resolved });
        }
        const destination = resolvePath(declaration.resolved, path, result.symbols, () => {});
        if (destination && config.mode !== 'off') {
            compareTypes(destination, output, (code, message) =>
                result.diagnostics.push(diagnostic(code, output, message)), {});
        }
    }
    return result;
}

function inspectCommand(line, index, config, execution, receiver) {
    if (/^\s*\$/.test(line)) {
        const result = { diagnostics: [], symbols: [] };
        const declaration = index.functions.get(config.functionId);
        if (!declaration || declaration.invalid) return result;
        for (const match of line.matchAll(/\$\(([A-Za-z0-9_]+)\)/g)) {
            const text = match[1];
            const token = { text, start: match.index + 2, end: match.index + 2 + text.length };
            const field = declaration.resolved.fields.get(text);
            if (field) result.symbols.push({ token, declaration: field, type: field.resolved });
            else if (config.mode !== 'off' && config.mode !== 'basic') {
                const severity = severities[config.unknownMacroArgument] ?? 2;
                if (severity) result.diagnostics.push(diagnostic('HMF4003', token, `Unknown macro parameter: ${text}.`, severity));
            }
        }
        return result;
    }
    const give = config.giveComponents === true ? giveContext(line) : null;
    if (give) {
        const result = { diagnostics: [], symbols: [] };
        if (give.end == null || line[give.end] !== ']' || !/^\s*(?:\d+\s*)?$/.test(line.slice(give.end + 1))) return result;
        const entries = componentEntries(line, give.start, give.end);
        if (!entries) return result;
        const fields = new Map();
        for (const entry of entries) {
            const key = entry.key;
            const value = entry.removed ? { type: 'compound', fields: new Map() }
                : readSnbt(line.slice(0, entry.valueEnd), entry.valueStart);
            if (!value) return result;
            fields.set(key.value, { key, value });
        }
        for (const { key } of fields.values()) {
            const field = itemComponents.fields.get(qualifiedId(key.value.replace(/^!/, '')));
            if (field) result.symbols.push({ token: { ...key, text: key.value }, declaration: field, type: field.resolved });
        }
        if (config.mode !== 'off') {
            checkValue(itemComponents, { type: 'compound', fields }, (code, token, message) =>
                result.diagnostics.push(diagnostic(code, token, message)));
        }
        return result;
    }
    const score = scoreboardContext(line, execution?.commandStart);
    if (score) return inspectScoreboard(line, score, index, config);
    const call = functionCall(line, index, execution);
    if (call) return inspectFunction(line, call, index, config, execution?.storageGuards ?? [], execution ? execution.declaration : receiver);
    const result = { diagnostics: [], symbols: [] };
    if (config.mode !== 'off') {
        const cmdStart = execution?.commandStart ?? 0;
        const modEntity = /^\s*data\s+modify\s+entity\s+/.exec(line.slice(cmdStart));
        if (modEntity) {
            const selStart = cmdStart + modEntity[0].length;
            const selEnd = argumentEnd(line, selStart);
            if (selEnd != null && selEnd > selStart) {
                const selector = line.slice(selStart, selEnd);
                if (isPlayerSelector(selector, execution ? execution.declaration : receiver)) {
                    result.diagnostics.push(diagnostic('HMF3001', { text: selector, start: selStart, end: selEnd },
                        'Player NBT cannot be modified in vanilla Minecraft.', 2));
                }
            }
        }
    }
    const typed = typedDataContext(line, index, execution, receiver);
    const ctx = typed ?? context(line, execution?.commandStart);
    if (!ctx) {
        const readOrRemove = anyStorageCommandContext(line, execution?.commandStart);
        if (readOrRemove && resource.test(readOrRemove.id.text)) {
            const decl = index.storage.get(readOrRemove.id.text);
            if (decl && !decl.invalid) {
                result.symbols.push({ token: readOrRemove.id, declaration: decl, type: decl.resolved });
                const p = pathTokens(readOrRemove.path, readOrRemove.pathStart ?? 0);
                if (p) resolvePath(decl.resolved, p, result.symbols, () => {});
            }
        }
        return result;
    }
    if (!typed && !resource.test(ctx.id.text)) return result;
    const declaration = typed?.declaration ?? index.storage.get(ctx.id.text);
    if (declaration && !declaration.invalid) result.symbols.push({ token: ctx.id, declaration, type: declaration.resolved });
    const mode = config.mode || 'normal';
    function emit(code, token, message, severity = 1) {
        if (mode === 'off' || (mode === 'basic' && code !== 'HMF3001')) return;
        if (severity) result.diagnostics.push(diagnostic(code, token, message, severity));
    }
    const suffix = ctx.pathEnd == null ? '' : line.slice(ctx.pathEnd);
    const read = typed?.read && /^\s*(?:-?(?:\d+(?:\.\d*)?|\.\d+)\s*)?$/.test(suffix);
    const tail = typed?.read ? null : /^\s+(set|merge|append|prepend|insert\s+-?\d+)\s+value\s+/.exec(suffix);
    const value = tail ? readSnbt(line, ctx.pathEnd + tail[0].length) : null;
    const computed = !typed?.read && computeOutput(line, ctx.pathEnd);
    const path = pathTokens(ctx.path, ctx.pathStart ?? 0);
    if (!path) return result;
    const source = !typed ? storageCopySource(line, ctx) : null;
    if (source && resource.test(source.id.text) && (!source.path || !line.slice(source.pathEnd).trim())) {
        const sourcePath = source.path ? pathTokens(source.path, source.pathStart) : [];
        if (!sourcePath) return result;
        const from = index.storage.get(source.id.text);
        if (from && !from.invalid) result.symbols.push({ token: source.id, declaration: from, type: from.resolved });
        const unknownStorage = severities[config.unknownStorage] ?? (mode === 'strict' ? 2 : 0);
        if (!index.incomplete) {
            if (!from) emit('HMF5001', source.id, `Undeclared storage: ${source.id.text}.`, unknownStorage);
            if (!declaration) emit('HMF5001', ctx.id, `Undeclared storage: ${ctx.id.text}.`, unknownStorage);
        }
        const unknownField = severities[config.unknownField] ?? 1;
        const reportPath = (part, message) => emit('HMF3002', part, message, unknownField);
        const actual = from && !from.invalid ? resolvePath(from.resolved, sourcePath, result.symbols, reportPath) : null;
        const destination = declaration && !declaration.invalid
            ? resolvePath(declaration.resolved, path, result.symbols, reportPath) : null;
        const sourceLocation = sourcePath.at(-1) ?? source.id;
        let expected = destination;
        const partial = source.operation === 'merge';
        if (partial) {
            if (actual && !canSupplyCompound(actual)) {
                emit('HMF3001', sourceLocation, 'Merge requires a compound source.');
                return result;
            }
            if (destination) {
                const targets = mergeTargets(destination);
                expected = targets.length > 1 ? { ...destination, alternatives: targets } : targets[0];
                if (!expected) emit('HMF3001', path.at(-1), 'Merge requires a compound destination.');
            }
        } else if (destination && source.operation !== 'set') {
            expected = insertionType(destination);
            if (!expected) emit('HMF3001', path.at(-1), insertionError(destination));
        }
        if (expected && actual) {
            compareTypes(expected, actual, (code, message) =>
                emit(code, sourceLocation, message, code === 'HMF3002' ? unknownField : 1),
            { checkExtraFields: unknownField !== 0, partial });
        }
        return result;
    }
    if (!declaration) {
        if ((value || computed) && !index.incomplete) {
            emit('HMF5001', ctx.id, `Undeclared storage: ${ctx.id.text}.`, severities[config.unknownStorage] ?? (mode === 'strict' ? 2 : 0));
        }
        return result;
    }
    if (declaration.invalid) return result;
    const unknownField = severities[config.unknownField] ?? 1;
    const type = resolvePath(declaration.resolved, path, result.symbols, (part, message) => {
        if (value || read || computed) emit('HMF3002', part, message, unknownField);
    });
    if (type && computed) {
        if (computed.operation === 'merge') emit('HMF3001', computed, 'Merge requires a compound source.');
        else {
            const target = computed.operation === 'set' ? type : insertionType(type);
            if (!target) emit('HMF3001', computed, insertionError(type));
            else compareTypes(target, computed, (code, message) => emit(code, computed, message), {});
        }
    }
    if (!type || !value) return result;
    const resourceLevel = resourceSeverity(config);
    const catalog = !index.incomplete && resourceLevel ? index.resources : undefined;
    const report = (code, token, message) =>
        emit(code, token, message, code === 'HMF5001' ? resourceLevel : code === 'HMF3002' ? unknownField : 1);
    const operation = tail[1];
    if (operation === 'set') {
        checkValue(type, value, report, false, catalog);
    } else if (operation === 'merge') {
        if (value.type !== 'compound') report('HMF3001', value, 'Merge requires a compound value.');
        else {
            const compounds = mergeTargets(type);
            if (!compounds.length) report('HMF3001', path.at(-1), 'Merge requires a compound destination.');
            else checkValue(compounds.length === 1 ? compounds[0] : { ...type, alternatives: compounds }, value, report, true, catalog);
        }
    } else {
        const element = insertionType(type);
        if (!element) report('HMF3001', path.at(-1), insertionError(type));
        else checkValue(element, value, report, false, catalog);
    }
    return result;
}

function completeFunction(line, cursor, ctx, index) {
    const { token, id, argumentsStart } = ctx;
    if (cursor >= token.start && cursor <= token.end) {
        const prefix = line.slice(token.start, cursor);
        return [...index.functions.values()].filter(item => !item.invalid && item.id.startsWith(prefix))
            .map(item => ({
                label: item.id,
                detail: item.owner ? `${item.owner.id}.${item.name.text}` : 'HMF function',
                start: token.start,
                end: token.end
            }));
    }
    const declaration = index.functions.get(id);
    const storage = functionStorage(line, argumentsStart);
    if (storage && declaration && !declaration.invalid) return completeStorage(line, cursor, storage, index);
    if (!declaration || declaration.invalid || line[argumentsStart] !== '{' || cursor <= argumentsStart) return [];
    const prefix = line.slice(argumentsStart + 1, cursor);
    const segment = /(?:^|,)\s*([A-Za-z_][A-Za-z_0-9]*)?$/.exec(prefix);
    if (!segment) return [];
    const previous = segment.index === 0 ? '{ }' : '{' + prefix.slice(0, segment.index) + '}';
    const parsed = readSnbt(previous, 0);
    if (!parsed) return [];
    const partial = segment[1] || '';
    const start = cursor - partial.length;
    const rest = /^[A-Za-z_0-9]*/.exec(line.slice(cursor))[0];
    const end = cursor + rest.length;
    const hasColon = /^\s*:/.test(line.slice(end));
    const existing = readSnbt(line, argumentsStart);
    return [...declaration.resolved.fields.values()].filter(field => {
        const name = field.name.text;
        const member = existing?.fields.get(name);
        return name.startsWith(partial) && !parsed.fields.has(name) && (!member || member.key.start === start);
    }).sort((a, b) => Number(Boolean(a.resolved.optional)) - Number(Boolean(b.resolved.optional)))
        .map(field => ({
        label: field.name.text,
        detail: field.resolved.display ?? field.resolved.name,
        insertText: field.name.text + (hasColon ? '' : ':'),
        sortText: (field.resolved.optional ? '1' : '0') + field.name.text,
        start,
        end
    }));
}

function complete(line, cursor, index, config = {}) {
    if (/^\s*\$/.test(line)) {
        const declaration = index.functions.get(config.functionId);
        const match = /\$\(([A-Za-z0-9_]*)$/.exec(line.slice(0, cursor));
        if (!declaration || declaration.invalid || !match) return [];
        const start = cursor - match[1].length;
        const end = cursor + /^[A-Za-z0-9_]*/.exec(line.slice(cursor))[0].length;
        return [...declaration.resolved.fields.values()].filter(field => field.name.text.startsWith(match[1]))
            .map(field => ({
                label: field.name.text, detail: field.resolved.display ?? field.resolved.name,
                insertText: field.name.text + (line[end] === ')' ? '' : ')'), start, end
            }));
    }
    const give = config.giveComponents === true ? giveContext(line) : null;
    if (give) return giveCompletion(line, cursor, give, itemComponents.fields);
    const score = scoreboardContext(line);
    if (score) return completeScoreboard(line, cursor, score, index);
    const receiver = methodReceiver(index, config);
    const execution = executeContext(line, index, receiver);
    const call = functionCall(line, index, execution);
    if (call) return completeFunction(line, cursor, call, index);
    const typed = typedDataContext(line, index, execution, receiver);
    if (typed) return completeDataPath(line, cursor, typed, typed.declaration, !typed.read, index.resources);
    const ctx = context(line, execution?.commandStart);
    const source = ctx && storageCopySource(line, ctx);
    if (source && cursor >= source.id.start) return completeStorage(line, cursor, source, index);
    return ctx ? completeStorage(line, cursor, ctx, index, true) : [];
}

function completeStorage(line, cursor, ctx, index, completeValues = false) {
    if (cursor >= ctx.id.start && cursor <= ctx.id.end) {
        const prefix = line.slice(ctx.id.start, cursor);
        return [...index.storage.values()].filter(item => !item.invalid && item.id.startsWith(prefix))
            .map(item => ({ label: item.id, detail: 'HMF storage', start: ctx.id.start, end: ctx.id.end }));
    }
    return completeDataPath(line, cursor, ctx, index.storage.get(ctx.id.text), completeValues, index.resources);
}

function completeDataPath(line, cursor, ctx, declaration, completeValues, catalog) {
    if (ctx.pathStart == null || cursor < ctx.pathStart) return [];
    if (!declaration || declaration.invalid) return [];
    const parts = pathTokens(ctx.path, ctx.pathStart, true);
    if (!parts) return [];
    if (cursor > ctx.pathEnd) {
        if (!completeValues) return [];
        const prefix = /^\s+set\s+value\s+/.exec(line.slice(ctx.pathEnd, cursor));
        if (!prefix || !parts.at(-1).text) return [];
        const type = resolvePath(declaration.resolved, parts, [], () => {});
        if (!type) return [];
        const start = ctx.pathEnd + prefix[0].length;
        const current = line.slice(start).trimEnd();
        if (!/^(?:-?\d*|"(?:[^"\\]|\\.)*"?)$/.test(current)) return [];
        const partial = line.slice(start, cursor);
        const choices = new Map();
        for (const choice of type.alternatives ?? [type]) {
            const members = choice.category === 'function' || choice.category === 'predicate'
                ? catalog?.[choice.category].keys() : choice.values;
            for (const member of members ?? []) {
                const label = JSON.stringify(member);
                if (label.startsWith(partial)) {
                    choices.set(label, { label, detail: choice.display ?? choice.name, start, end: start + current.length });
                }
            }
        }
        return [...choices.values()];
    }
    let type = declaration.resolved;
    for (const part of parts) {
        if (part.kind === 'index') {
            if (cursor < part.end) return [];
            type = indexedType(type);
            if (!type) break;
            continue;
        }
        if (cursor >= part.start && cursor <= part.end) {
            const prefix = line.slice(part.start, cursor);
            return [...(type.fields?.values() || [])].filter(field => field.name.text.startsWith(prefix.replace(/^["']/, '')))
                .map(field => ({
                    label: field.name.text, detail: field.resolved.display ?? field.resolved.name,
                    insertText: type.componentMap ? JSON.stringify(field.name.text) : field.name.text,
                    start: part.start, end: part.end
                }));
        }
        const key = part.key ?? part.text;
        const field = type.fields?.get(type.componentMap ? qualifiedId(key) : key);
        if (!field) break;
        type = field.resolved;
    }
    return [];
}

function resourceFilesAt(line, cursor, index, config = {}) {
    if (!index.resources) return [];
    const receiver = methodReceiver(index, config);
    const execution = executeContext(line, index, receiver);
    const call = functionCall(line, index, execution);
    let type;
    let value;
    if (call) {
        const declaration = index.functions.get(call.id);
        if (!declaration || declaration.invalid || line[call.argumentsStart] !== '{') return [];
        type = declaration.resolved;
        value = readSnbt(line, call.argumentsStart);
    } else {
        const typed = typedDataContext(line, index, execution, receiver);
        const ctx = typed ?? context(line);
        if (!ctx || typed?.read || ctx.pathEnd == null) return [];
        const declaration = typed?.declaration ?? index.storage.get(ctx.id.text);
        if (!declaration || declaration.invalid) return [];
        const operation = /^\s+set\s+value\s+/.exec(line.slice(ctx.pathEnd));
        const parts = pathTokens(ctx.path, ctx.pathStart);
        if (!operation || !parts || cursor < ctx.pathEnd + operation[0].length) return [];
        type = resolvePath(declaration.resolved, parts, [], () => {});
        value = readSnbt(line, ctx.pathEnd + operation[0].length);
    }
    if (!type || !value) return [];
    const files = new Set();
    function visit(expected, actual) {
        if (cursor < actual.start || cursor >= actual.end) return;
        if (expected.alternatives) {
            for (const alternative of expected.alternatives) visit(alternative, actual);
        } else if (expected.element && actual.type === 'list') {
            for (const item of actual.items) visit(expected.element, item);
        } else if (expected.fields && actual.type === 'compound') {
            for (const [name, member] of actual.fields) {
                const field = expected.fields.get(name);
                if (field) visit(field.resolved, member.value);
            }
        } else if (actual.type === 'string' && (expected.category === 'function' || expected.category === 'predicate')) {
            const targets = index.resources[expected.category].get(qualifiedId(actual.value));
            for (const file of targets ?? []) files.add(file);
        }
    }
    visit(type, value);
    return [...files];
}

module.exports = { complete, inspectLine, readSnbt, functionCall, resourceFilesAt, trackStoragePresence };
