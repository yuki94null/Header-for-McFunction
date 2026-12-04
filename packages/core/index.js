const { itemStack } = require('./item-stack');
const primitives = new Set('byte short int long float double string bool compound byte_array int_array long_array any uuid resource item_stack selector'.split(' '));
const resourceCategories = ['item', 'block', 'entity_type', 'function', 'predicate'];
const resourceKinds = new RegExp('^(?:' + resourceCategories.join('|') + ')$');
const declarationSyntax = /^(struct|class|storage|function|type|enum|scoreboard|entity|block)$/;
const declarationSnippets = {
    struct: 'struct ${1:State} {\n\t$0\n}',
    class: 'class ${1:State} {\n\t$0\n}',
    storage: 'storage ${1:game:state} {\n\t$0\n}',
    function: 'function ${1:game:run} {\n\t$0\n}',
    type: 'type ${1:Alias} = ${2:int};$0',
    enum: 'enum ${1:Mode}: int {\n\t${2:Default} = ${3:0}\n}$0',
    scoreboard: 'scoreboard ${1:objective}: ${2:int};$0',
    entity: 'entity ${1:minecraft:marker} {\n\t$0\n}',
    block: 'block ${1:minecraft:chest} {\n\t$0\n}'
};
const reserved = new Set('namespace struct storage class extends type enum entity block scoreboard function'.split(' '));
const identifier = /^[A-Za-z_][A-Za-z_0-9]*$/;
const availableTypeName = name => typeof name === 'string' && identifier.test(name) && !primitives.has(name) && !reserved.has(name);
const resource = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;
const objective = /^[A-Za-z0-9_.+-]+$/;
const entityKey = (id, tags = []) => tags.length
    ? `${id} where ${[...tags].sort().map(tag => `tag = ${JSON.stringify(tag)}`).join(', ')}`
    : id;

function validScoreType(type) {
    return !type.optional && (type.name === 'int' || type.name === 'bool' || type.enumBase === 'int'
        || Boolean(type.alternatives?.every(validScoreType)));
}

function diagnostic(code, token, message, severity = 1) {
    return { code, start: token.start, end: token.end, message, severity, source: 'HMF' };
}

function parseHeader(source, onExpected) {
    const tokens = [...source.text.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|[A-Za-z0-9_./+-]+|[^\s]/g)]
        .filter(match => !match[0].startsWith('//') && !match[0].startsWith('/*'))
        .map(match => ({ text: match[0], start: match.index, end: match.index + match[0].length }));
    const eof = { text: '', start: source.text.length, end: source.text.length };
    const declarations = [];
    const diagnostics = [];
    let cursor = 0;
    let namespace;
    const peek = () => tokens[cursor] || eof;
    function offerAtEnd(kind, owner) {
        if (peek() === eof) onExpected?.(kind, namespace, owner?.id);
    }
    function expect(pattern, label) {
        const token = peek();
        if (typeof pattern === 'string' ? token.text !== pattern : !pattern.test(token.text)) {
            throw diagnostic('HMF1001', token, `Expected ${label || pattern}.`);
        }
        cursor++;
        return token;
    }
    function qualified(required) {
        const first = expect(required ? /^[a-z0-9_.-]+$/ : identifier, 'name');
        const colon = peek();
        if (required || (colon.text === ':' && colon.start === first.end && tokens[cursor + 1]?.start === colon.end)) {
            expect(':');
            const last = expect(required ? /^[a-z0-9_./-]+$/ : identifier, 'qualified name');
            return { text: first.text + ':' + last.text, start: first.start, end: last.end };
        }
        return first;
    }
    function typeExpression(kind = 'type') {
        function postfix() {
            offerAtEnd(kind);
            let type;
            if (peek().text === '(') {
                expect('(');
                type = typeExpression(kind);
                expect(')');
            } else {
                type = qualified(false);
                if (type.text === 'resource' && peek().text === '<') {
                    expect('<');
                    offerAtEnd('resource');
                    const category = expect(resourceKinds, 'resource category (item, block, entity_type, function or predicate)');
                    expect('>');
                    type = { ...type, category: category.text };
                }
            }
            while (peek().text === '[' || peek().text === '?') {
                const operator = peek();
                cursor++;
                if (operator.text === '[') expect(']');
                type = { inner: type, operator, kind: operator.text === '[' ? 'list' : 'optional' };
            }
            return type;
        }
        const first = postfix();
        if (peek().text !== '|') return first;
        const operator = peek();
        const alternatives = [first];
        while (peek().text === '|') {
            expect('|');
            alternatives.push(postfix());
        }
        return { kind: 'union', operator, alternatives };
    }
    function enumMembers(base) {
        expect('{');
        const result = [];
        while (peek().text !== '}') {
            const name = expect(identifier, 'enum member name');
            expect('=');
            const literal = expect(base.text === 'string' ? /^"/ : /^[+-]?\d+$/, `${base.text} literal`);
            let value;
            try {
                if (base.text === 'string') value = JSON.parse(literal.text);
                else {
                    value = Number(literal.text);
                    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) throw new RangeError();
                }
            } catch {
                throw diagnostic('HMF1001', literal, `Invalid ${base.text} enum value.`);
            }
            result.push({ name, value, literal });
            if (peek().text !== '}') expect(',');
        }
        expect('}');
        if (!result.length) throw diagnostic('HMF1001', base, 'Enum must declare at least one value.');
        return result;
    }
    function entityTags() {
        const tags = [];
        if (peek().text !== 'where') return tags;
        expect('where');
        do {
            if (tags.length) expect(',');
            expect('tag');
            expect('=');
            const literal = expect(/^"/, 'quoted entity tag');
            let tag;
            try { tag = JSON.parse(literal.text); }
            catch { throw diagnostic('HMF1001', literal, 'Invalid quoted entity tag.'); }
            if (!tag) throw diagnostic('HMF1001', literal, 'Entity tag must not be empty.');
            if (tags.includes(tag)) throw diagnostic('HMF2002', literal, 'Duplicate entity tag.');
            tags.push(tag);
        } while (peek().text === ',');
        return tags;
    }
    function fields(owner) {
        expect('{');
        const result = [];
        while (peek().text !== '}') {
            const start = peek().start;
            if (owner?.methods && peek().text === 'function') {
                expect('function');
                const name = expect(identifier, 'method name');
                expect('=');
                const target = qualified(true);
                const parameters = peek().text === '{' ? fields() : [];
                const end = expect(';').end;
                owner.methods.push({
                    kind: 'function', id: target.text, name, target, fields: parameters,
                    namespace: owner.namespace, uri: source.uri, owner, complete: true, start, end
                });
                continue;
            }
            const type = typeExpression();
            const name = expect(identifier, 'field name');
            const end = expect(';').end;
            result.push({ type, name, uri: source.uri, start, end });
        }
        expect('}');
        return result;
    }
    try {
        offerAtEnd('namespace');
        expect('namespace');
        namespace = expect(/^[a-z0-9_.-]+$/, 'namespace').text;
        expect(';');
        while (peek() !== eof) {
            const keyword = expect(declarationSyntax, 'type or resource declaration');
            const kind = keyword.text;
            const composite = kind === 'struct' || kind === 'class';
            const isType = composite || kind === 'type' || kind === 'enum';
            const name = isType ? expect(identifier, 'type name')
                : kind === 'scoreboard' ? expect(objective, 'scoreboard objective') : qualified(true);
            const id = isType ? namespace + ':' + name.text : name.text;
            const declaration = { kind, name, id, namespace, uri: source.uri, start: keyword.start };
            if (kind === 'class' || kind === 'entity') declaration.methods = [];
            if (kind === 'entity') {
                declaration.tags = entityTags();
                declaration.id = entityKey(id, declaration.tags);
                if (peek().text === 'extends') {
                    expect('extends');
                    declaration.entityParent = qualified(true);
                    declaration.entityParentTags = entityTags();
                }
            }
            declarations.push(declaration);
            if (composite && peek().text === 'extends') {
                expect('extends');
                offerAtEnd('parent', declaration);
                declaration.parent = qualified(false);
            }
            if (kind === 'scoreboard') {
                expect(':');
                declaration.scoreType = typeExpression('scoreboard');
                expect(';');
            } else if (kind === 'type') {
                expect('=');
                declaration.alias = typeExpression();
                expect(';');
            } else if (kind === 'enum') {
                expect(':');
                offerAtEnd('enumBase');
                declaration.enumBase = expect(/^(string|int)$/, 'string or int');
                declaration.members = enumMembers(declaration.enumBase);
            } else if (kind === 'storage' && peek().text === ':') {
                expect(':');
                offerAtEnd('storage');
                declaration.type = qualified(false);
                expect(';');
            } else {
                declaration.fields = fields(declaration);
            }
            declaration.complete = true;
            declaration.end = tokens[cursor - 1].end;
            if (declaration.methods) declarations.push(...declaration.methods);
        }
        offerAtEnd('declaration');
    } catch (error) {
        if (!error.code) throw error;
        diagnostics.push(error);
    }
    return { declarations, diagnostics };
}

function completeHeader(source, offset, index) {
    const before = source.text.slice(0, offset);
    for (const token of before.matchAll(/\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\r\n]|\\.)*(")?/g)) {
        if (token.index + token[0].length !== offset) continue;
        if (token[0].startsWith('//') || (token[0].startsWith('/*') && !token[0].endsWith('*/'))
            || (token[0].startsWith('"') && !token[1])) return [];
    }
    const word = /[A-Za-z0-9_]*$/.exec(before)[0];
    const qualified = /[A-Za-z0-9_.-]+:[A-Za-z0-9_]*$/.exec(before)?.[0];
    for (const prefix of qualified ? [qualified, word] : [word]) {
        const start = offset - prefix.length;
        let context;
        parseHeader({ ...source, text: before.slice(0, start) },
            (kind, namespace, owner) => { context = { kind, namespace, owner }; });
        if (!context) continue;
        const { kind, namespace, owner } = context;
        const suffix = (prefix.includes(':') || kind === 'resource' || kind === 'enumBase'
            ? /^[A-Za-z0-9_]*/ : /^[A-Za-z0-9_]*(?::[A-Za-z0-9_]*)?/).exec(source.text.slice(offset))[0];
        const end = offset + suffix.length;
        if (kind === 'namespace' || kind === 'declaration') {
            const snippets = kind === 'namespace' ? { namespace: 'namespace ${1:game};\n\n$0' } : declarationSnippets;
            const remainder = source.text.slice(end).split(/\r\n|\r|\n/, 1)[0].trim();
            return Object.entries(snippets).filter(([label]) => label.startsWith(prefix)).map(([label, snippet]) => ({
                label, start, end, snippet: remainder ? undefined : snippet
            }));
        }
        const builtins = kind === 'type' ? primitives : kind === 'resource' ? resourceCategories
            : kind === 'enumBase' ? ['int', 'string'] : kind === 'scoreboard' ? ['int', 'bool'] : [];
        const items = [...builtins].filter(label => label.startsWith(prefix)).map(label => ({ label, start, end }));
        if (kind === 'resource' || kind === 'enumBase') return items;
        for (const type of index?.types.values() ?? []) {
            if (type.invalid || type.id === owner) continue;
            if (kind === 'parent' && type.kind !== 'struct' && type.kind !== 'class') continue;
            if (kind === 'storage' && (!type.resolved?.fields || type.resolved.optional)) continue;
            if (kind === 'scoreboard' && (!type.resolved || !validScoreType(type.resolved))) continue;
            const label = type.namespace === namespace && !prefix.includes(':') ? type.name.text : type.id;
            if (label.startsWith(prefix)) items.push({ label, start, end, detail: type.id });
        }
        return items;
    }
    return [];
}

function buildIndex(headers, incomplete = false) {
    const types = new Map();
    const storage = new Map();
    const functions = new Map();
    const scoreboard = new Map();
    const entities = new Map();
    const blocks = new Map();
    const diagnostics = new Map();
    const tables = {
        struct: types, class: types, type: types, enum: types, storage,
        function: functions, scoreboard, entity: entities, block: blocks
    };
    function report(uri, item) {
        if (!diagnostics.has(uri)) diagnostics.set(uri, []);
        diagnostics.get(uri).push(item);
    }
    function duplicate(previous, declaration, message, site = 'name') {
        previous.duplicateSites ??= new Set();
        if (!previous.duplicateSites.has(site)) report(previous.uri, diagnostic('HMF2002', previous[site] ?? previous.name, message));
        previous.duplicateSites.add(site);
        previous.invalid = true;
        declaration.invalid = true;
        report(declaration.uri, diagnostic('HMF2002', declaration[site] ?? declaration.name, message));
    }
    for (const header of headers) {
        const current = parseHeader(header);
        for (const item of current.diagnostics) report(header.uri, item);
        const saved = current.diagnostics.length && header.saved != null
            ? parseHeader({ ...header, text: header.saved }) : null;
        const chosen = saved && !saved.diagnostics.length ? saved : current;
        incomplete ||= Boolean(chosen.diagnostics.length);
        for (const declaration of chosen.declarations) {
            const table = tables[declaration.kind];
            declaration.invalid = !declaration.complete;
            declaration.saved = chosen === saved;
            const previous = table.get(declaration.id);
            if (previous) {
                duplicate(previous, declaration, `Duplicate declaration: ${declaration.id}.`, 'target');
            } else {
                table.set(declaration.id, declaration);
            }
            if (table === types && !availableTypeName(declaration.name.text)) {
                declaration.invalid = true;
                report(declaration.uri, diagnostic('HMF2002', declaration.name, 'Reserved type name.'));
            }
        }
        for (const declaration of chosen.declarations) {
            if (!declaration.methods) continue;
            const members = new Map();
            for (const method of declaration.methods) {
                const previous = members.get(method.name.text);
                if (previous) duplicate(previous, method, `Duplicate method: ${method.name.text}.`);
                else members.set(method.name.text, method);
            }
        }
    }
    function namedType(token, declaration) {
        const id = token.text.includes(':') ? token.text : declaration.namespace + ':' + token.text;
        const target = types.get(id);
        if (!target && !incomplete) report(declaration.uri, diagnostic('HMF2001', token, `Unknown type: ${token.text}.`));
        return target;
    }
    function validateInheritance(declaration) {
        if (declaration.invalid || !(declaration.parent || declaration.entityParent) || declaration.inheritanceChecked) return;
        declaration.inheritanceChecking = true;
        const entityParent = declaration.entityParent;
        const token = entityParent ?? declaration.parent;
        const parentId = entityParent && entityKey(token.text, declaration.entityParentTags);
        const parent = entityParent ? entities.get(parentId) : namedType(token, declaration);
        if (entityParent && !parent && !incomplete) {
            report(declaration.uri, diagnostic('HMF2001', token, `Unknown entity declaration: ${parentId}.`));
        }
        declaration.base = parent;
        if (parent?.inheritanceChecking) {
            report(declaration.uri, diagnostic('HMF2003', token, `Circular inheritance: ${parent.id}.`));
            declaration.invalid = true;
        } else if (entityParent && parent && (parent.name.text !== declaration.name.text
            || parent.tags.some(tag => !declaration.tags.includes(tag)))) {
            report(declaration.uri, diagnostic('HMF2001', token, 'Entity parent must have the same Minecraft type and a subset of the child tags.'));
            declaration.invalid = true;
        } else if (parent && (parent.kind === 'entity' || parent.kind === 'class' || parent.kind === 'struct')) {
            validateInheritance(parent);
            declaration.invalid = parent.invalid;
        } else {
            if (parent) report(declaration.uri, diagnostic('HMF2001', declaration.parent, 'Parent must be a struct or class.'));
            declaration.invalid = true;
        }
        declaration.inheritanceChecking = false;
        declaration.inheritanceChecked = true;
    }
    function resolve(token, declaration, namedOnly = false) {
        if (primitives.has(token.text) && !namedOnly) {
            if (token.text === 'item_stack') return itemStack;
            if (token.text === 'uuid') return { name: 'uuid', nbt: 'int_array' };
            if (token.text === 'selector') return { name: 'selector', nbt: 'string' };
            if (token.text === 'resource') {
                return { name: token.category ? `resource<${token.category}>` : 'resource', nbt: 'string', category: token.category };
            }
            return { name: token.text };
        }
        const target = namedType(token, declaration);
        if (!target) return null;
        if (target.resolving) {
            report(declaration.uri, diagnostic('HMF2004', token, `Circular type reference: ${target.id}.`));
            return null;
        }
        return visit(target);
    }
    function resolveExpression(expression, declaration) {
        if (!expression.kind) return resolve(expression, declaration);
        const alternatives = expression.kind === 'union'
            ? expression.alternatives.map(item => resolveExpression(item, declaration))
            : [resolveExpression(expression.inner, declaration)];
        if (alternatives.some(item => !item)) return null;
        if (alternatives.some(item => item.optional)) {
            report(declaration.uri, diagnostic('HMF1001', expression.operator, 'Optional must wrap the entire field type.'));
            return null;
        }
        const [inner] = alternatives;
        const display = inner.display ?? (inner.alternatives ? `(${inner.name})` : inner.name);
        if (expression.kind === 'optional') return { ...inner, optional: true, display: display + '?' };
        if (expression.kind === 'list') return { name: display + '[]', element: inner };
        return { name: alternatives.map(item => item.display ?? item.name).join(' | '), alternatives };
    }
    function visit(declaration) {
        if (declaration.owner?.kind === 'entity') visit(declaration.owner);
        if (declaration.owner?.invalid) declaration.invalid = true;
        if (declaration.invalid) return null;
        if (declaration.resolved) return declaration.resolved;
        declaration.resolving = true;
        if (declaration.scoreType) {
            const type = resolveExpression(declaration.scoreType, declaration);
            declaration.invalid = !type || !validScoreType(type);
            if (type && declaration.invalid) {
                report(declaration.uri, diagnostic('HMF2005', declaration.name, 'Scoreboard type must be int, bool, an int enum or a union of these.'));
            }
            declaration.resolved = type;
        } else if (declaration.alias) {
            const target = resolveExpression(declaration.alias, declaration);
            declaration.resolved = target && { ...target, display: declaration.id + (target.optional ? '?' : '') };
            declaration.invalid = !target;
        } else if (declaration.enumBase) {
            const names = new Set();
            const values = new Set();
            for (const member of declaration.members) {
                if (names.has(member.name.text) || values.has(member.value)) {
                    const token = names.has(member.name.text) ? member.name : member.literal;
                    report(declaration.uri, diagnostic('HMF2002', token, 'Duplicate enum member name or value.'));
                    declaration.invalid = true;
                }
                names.add(member.name.text);
                values.add(member.value);
            }
            declaration.resolved = { name: declaration.id, enumBase: declaration.enumBase.text, values };
        } else if (declaration.type) {
            declaration.resolved = resolve(declaration.type, declaration, true);
            declaration.invalid = !declaration.resolved;
            if (declaration.resolved && (!declaration.resolved.fields || declaration.resolved.optional)) {
                report(declaration.uri, diagnostic('HMF2001', declaration.type, 'Storage root must resolve to a struct or class.'));
                declaration.invalid = true;
            }
        } else {
            const base = declaration.entityParent ? declaration.base && visit(declaration.base)
                : declaration.base ? resolve(declaration.parent, declaration, true) : null;
            if (declaration.base && !base) declaration.invalid = true;
            const fields = new Map(base?.fields);
            for (const field of declaration.fields) {
                if (fields.has(field.name.text)) {
                    const message = base?.fields.has(field.name.text) ? 'Inherited field already declared' : 'Duplicate field';
                    report(field.uri, diagnostic('HMF2002', field.name, `${message}: ${field.name.text}.`));
                    declaration.invalid = true;
                }
                const type = resolveExpression(field.type, declaration);
                declaration.invalid ||= !type;
                fields.set(field.name.text, { ...field, resolved: type, saved: declaration.saved });
            }
            declaration.resolved = { name: declaration.id, fields };
        }
        declaration.resolving = false;
        return declaration.invalid ? null : declaration.resolved;
    }
    for (const declaration of [...types.values(), ...entities.values()]) validateInheritance(declaration);
    for (const declaration of [...types.values(), ...storage.values(), ...functions.values(), ...scoreboard.values(), ...entities.values(), ...blocks.values()]) {
        visit(declaration);
    }
    return { types, storage, functions, scoreboard, entities, blocks, diagnostics, incomplete };
}

function* typeReferences(declarations, index) {
    function* resolveExpression(expression, namespace) {
        if (!expression) return;
        if (expression.inner) {
            yield* resolveExpression(expression.inner, namespace);
        } else if (expression.alternatives) {
            for (const alternative of expression.alternatives) yield* resolveExpression(alternative, namespace);
        } else if (!primitives.has(expression.text)) {
            const id = expression.text.includes(':') ? expression.text : namespace + ':' + expression.text;
            const target = index.types.get(id);
            if (target && !target.invalid) yield { token: expression, target };
        }
    }
    for (const declaration of declarations) {
        if (!declaration.complete) continue;
        const { namespace } = declaration;
        for (const expression of [declaration.parent, declaration.type, declaration.alias, declaration.scoreType]) {
            yield* resolveExpression(expression, namespace);
        }
        for (const field of declaration.fields ?? []) yield* resolveExpression(field.type, namespace);
    }
}

module.exports = { buildIndex, parseHeader, completeHeader, typeReferences, availableTypeName, diagnostic, identifier, resource, objective, entityKey };
