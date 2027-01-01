const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildIndex, parseHeader, completeHeader, typeReferences, availableTypeName } = require('../packages/core');
const { complete, inspectLine, readSnbt, resourceFilesAt } = require('../packages/minecraft');
const { inferStorage } = require('../packages/cli/infer');
const { resourceCatalog, indexResource, inspectDocument } = require('../packages/project');

test('completes header types in parser contexts and replaces the whole partial token', () => {
    const index = buildIndex([
        { uri: 'local', text: 'namespace game; struct Local {} type Alias = Local; enum Mode: int { On = 1 }' },
        { uri: 'shared', text: 'namespace shared; class Player {} struct Broken extends Missing {}' }
    ]);
    function at(text) {
        const offset = text.indexOf('^');
        return completeHeader({ uri: 'current', text: text.replace('^', '') }, offset, index);
    }
    const labels = text => at(text).map(item => item.label);
    assert.equal(at('nam^')[0].snippet, 'namespace ${1:game};\n\n$0');
    assert.equal(at('namespace game;\nst^')[0].label, 'struct');
    assert.ok(at('namespace game;\nst^')[0].snippet.includes('${1:State}'));
    assert.equal(at('namespace game;\nst^ruct Existing {}')[0].snippet, undefined);
    assert.deepEqual(labels('namespace game; struct Draft extends ^'), ['Local', 'shared:Player']);
    assert.deepEqual(labels('namespace game; struct Local extends ^'), ['shared:Player']);
    assert.deepEqual(labels('namespace game; storage game:state:^'), ['Local', 'Alias', 'shared:Player']);
    assert.deepEqual(labels('namespace game; scoreboard score: ^'), ['int', 'bool', 'Mode']);
    assert.deepEqual(labels('namespace game; enum Example: ^'), ['int', 'string']);
    assert.deepEqual(labels('namespace game; struct Draft { target: resource<it^>; }'), ['item']);
    assert.ok(labels('namespace game; type Draft = (int | str^)[];').includes('string'));
    assert.deepEqual(labels('namespace game; struct Draft { field^: int; }'), []);
    assert.deepEqual(labels('namespace game; struct Draft { // str^\n}'), []);
    assert.deepEqual(labels('namespace game; struct Draft { /* str^ */ }'), []);
    const text = 'namespace game; struct Draft { target: shared:Pla^yer; }';
    const [item] = at(text);
    assert.equal(item.label, 'shared:Player');
    assert.equal(text.replace('^', '').slice(item.start, item.end), 'shared:Player');
});

test('offers missing required macro arguments before optional ones', () => {
    const index = buildIndex([{ uri: 'calls', text: 'namespace game; function game:draw { alpha: int?; x: int; y: int; }' }]);
    const input = 'return run function game:draw {x:1, ';
    const items = complete(input, input.length, index);
    assert.deepEqual(items.map(item => [item.label, item.sortText]), [['y', '0y'], ['alpha', '1alpha']]);
});

const player = {
    uri: 'file:///player.hmf',
    text: 'namespace game; struct Player { name: string; hp: int; level: int; }'
};
const storage = {
    uri: 'file:///storage.hmf',
    text: 'namespace other; storage game:runtime { player: game:Player; metadata: compound; payload: any; alive: bool; }'
};

test('infers a header that accepts its sample and checks their common field types', () => {
    const source = '{settings:{active:1b},items:[{count:1,mixed:5},{mixed:"x"},{count:3}],empty:[],array:[I;1,2]}';
    const header = inferStorage('game:sample', source);
    assert.match(header, /active: byte;/);
    assert.match(header, /count: int\?;/);
    assert.match(header, /mixed: \(int \| string\)\?;/);
    assert.match(header, /empty: any\[\];/);
    assert.match(header, /array: int_array;/);
    const index = buildIndex([{ uri: 'inferred.hmf', text: header }]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspect('game:sample items set value [{mixed:1}]', index)), []);
    assert.deepEqual(codes(inspect('game:sample items[0].count set value "wrong"', index)), ['HMF3001']);
    assert.throws(() => inferStorage('game:sample', '{"bad key":1}'), /cannot be represented/);
    assert.throws(() => inferStorage('game:sample', '[1]'), /SNBT compound/);
});

test('links type tokens inside aliases, unions, lists, extends and fields', () => {
    const shared = { uri: 'shared.hmf', text: 'namespace shared; struct Player { hp: int; }' };
    const consumer = { uri: 'consumer.hmf', text: `namespace app;
        type Players = (shared:Player | string)[];
        struct Child extends shared:Player { players: Players; }
        storage app:root : Child;` };
    const index = buildIndex([shared, consumer]);
    const references = [...typeReferences(parseHeader(consumer).declarations, index)];
    assert.deepEqual(references.map(item => item.target.id), ['shared:Player', 'shared:Player', 'app:Players', 'app:Child']);
    assert.equal(references[0].target.uri, shared.uri);
    assert.equal(consumer.text.slice(references[0].token.start, references[0].token.end), 'shared:Player');
    assert.equal(availableTypeName('PlayerStats'), true);
    for (const name of ['int', 'class', 'shared:Player', '2Player']) assert.equal(availableTypeName(name), false);
});
const inspect = (body, index = buildIndex([player, storage]), settings) =>
    inspectLine('data modify storage ' + body, index, settings);
const codes = result => result.diagnostics.map(item => item.code);

test('checks cross-file declarations, nested values and diagnostic ranges', () => {
    const prefix = 'game:runtime player.hp set value ';
    assert.deepEqual(codes(inspect(prefix + '20')), []);
    const mismatch = inspect(prefix + '"hello"').diagnostics[0];
    assert.equal(mismatch.code, 'HMF3001');
    assert.equal(mismatch.start, ('data modify storage ' + prefix).length);
    assert.deepEqual(codes(inspect('game:runtime player set value {name:"Steve",hp:20}')), ['HMF3003']);
    assert.deepEqual(codes(inspect('game:runtime player set value {name:"Steve",hp:20,level:1,money:1}')), ['HMF3002']);
    assert.deepEqual(codes(inspect('game:runtime player set value {name:"Steve",hp:"x",money:1}', undefined, { unknownField: 'ignore' })), ['HMF3001', 'HMF3003']);
});

test('distinguishes scalar paths from unknown compound and any paths', () => {
    assert.deepEqual(codes(inspect('game:runtime player.hp.x set value 1')), ['HMF3002']);
    assert.deepEqual(codes(inspect('game:runtime player.money set value 1')), ['HMF3002']);
    assert.deepEqual(codes(inspect('game:runtime metadata.x set value 1')), []);
    assert.deepEqual(codes(inspect('game:runtime payload.x set value 1')), []);
    assert.deepEqual(codes(inspect('game:runtime metadata set value 1')), ['HMF3001']);
    assert.deepEqual(codes(inspect('game:runtime player[0].hp set value 1')), ['HMF3002']);
    assert.deepEqual(codes(inspect('game:runtime player[].hp set value 1')), []);
    assert.deepEqual(codes(inspect('game:runtime player.hp set value {')), []);
});

test('separates unresolved storage and invalid declarations in strict mode', () => {
    const duplicate = { ...storage, uri: 'file:///duplicate.hmf' };
    const index = buildIndex([player, storage, duplicate]);
    assert.equal(index.diagnostics.get(duplicate.uri)[0].code, 'HMF2002');
    assert.deepEqual(codes(inspect('game:runtime player.hp set value 1', index, { mode: 'strict' })), []);
    assert.deepEqual(codes(inspect('game:missing player.hp set value 1', index, { mode: 'strict' })), ['HMF5001']);
    assert.deepEqual(codes(inspect('game:missing player.hp set value 1', index, { mode: 'strict', unknownStorage: 'ignore' })), []);
});

test('uses saved declarations during an unfinished edit and clears on deletion', () => {
    const broken = { ...player, saved: player.text, text: player.text.replace('}', '') };
    const index = buildIndex([broken, storage]);
    assert.equal(index.diagnostics.get(player.uri)[0].code, 'HMF1001');
    assert.deepEqual(codes(inspect('game:runtime player.hp set value "x"', index)), ['HMF3001']);
    assert.deepEqual(codes(inspect('game:runtime player.hp set value "x"', buildIndex([storage]))), []);
    const invalid = buildIndex([{ ...broken, saved: null }, storage]);
    assert.deepEqual(codes(inspect('game:missing player.hp set value 1', invalid, { mode: 'strict' })), []);
});

test('reports unsupported constructs and cycles', () => {
    const invalid = buildIndex([{ uri: 'hmf', text: 'namespace a; struct A { b: B; } struct B { a: A; } storage a:loop : A;' }]);
    assert.deepEqual(invalid.diagnostics.get('hmf').map(item => item.code), ['HMF2004']);
    assert.equal(invalid.storage.get('a:loop').invalid, true);
    assert.equal(buildIndex([{ uri: 'hmf', text: 'namespace a; struct A extends B {}' }]).diagnostics.get('hmf')[0].code, 'HMF2001');
});

test('completes partial storage IDs and replaces only the field segment', () => {
    const index = buildIndex([player, storage]);
    const id = 'data modify storage game:r';
    assert.deepEqual(complete(id, id.length, index).map(item => item.label), ['game:runtime']);
    const path = 'data modify storage game:runtime player.';
    assert.deepEqual(complete(path, path.length, index).map(item => item.label), ['name', 'hp', 'level']);
    const line = path + 'hpp set value 10';
    const [candidate] = complete(line, path.length + 2, index);
    assert.equal(candidate.label, 'hp');
    assert.equal(line.slice(candidate.start, candidate.end), 'hpp');
});

test('handles SNBT numeric suffixes, boolean bytes and array values', () => {
    for (const [text, type] of Object.entries({ '1B': 'byte', '2S': 'short', '3l': 'long', '4F': 'float', '5D': 'double',
        '2.3': 'double', '[B;1b,2b]': 'byte_array', '[I;1,2]': 'int_array', '[L;1L,2L]': 'long_array' })) {
        assert.equal(readSnbt(text, 0).type, type);
    }
    for (const literal of ['0b', '1b', 'true', 'false']) assert.deepEqual(codes(inspect('game:runtime alive set value ' + literal)), []);
    for (const literal of ['1', '2b']) assert.deepEqual(codes(inspect('game:runtime alive set value ' + literal)), ['HMF3001']);
    assert.equal(readSnbt('0xFF', 0), null);
    assert.equal(readSnbt('"unterminated', 0), null);
});

test('checks inline function arguments and handles invalid or unsupported calls', () => {
    const header = { uri: 'file:///function.hmf', text: 'namespace game; function game:damage { amount: int; target: string; }' };
    const index = buildIndex([header]);
    const call = (args, settings) => inspectLine('function game:damage' + args, index, settings);
    assert.deepEqual(codes(call(' {amount:5,target:"Steve"}')), []);
    assert.deepEqual(codes(call(' {amount:"five",target:"Steve"}')), ['HMF4002']);
    assert.deepEqual(codes(call(' {amount:5}')), ['HMF4001']);
    assert.deepEqual(codes(call('')), ['HMF4001', 'HMF4001']);
    assert.deepEqual(codes(call(' {amount:5,target:"Steve",extra:1}')), ['HMF4003']);
    assert.equal(call(' {amount:5,target:"Steve",extra:1}').diagnostics[0].severity, 2);
    assert.deepEqual(codes(call(' {amount:5,target:"Steve",extra:1}', { unknownMacroArgument: 'ignore' })), []);
    assert.deepEqual(codes(call(' {amount:5', { mode: 'strict' })), []);
    assert.deepEqual(codes(call(' with storage game:runtime args')), []);
    assert.equal(call(' {amount:5,target:"Steve"}').symbols[1].declaration.name.text, 'amount');
    const duplicate = buildIndex([header, { ...header, uri: 'file:///duplicate.hmf' }]);
    assert.deepEqual(codes(inspectLine('function game:damage {}', duplicate)), []);
});

test('completes function IDs and available top-level argument keys', () => {
    const index = buildIndex([{ uri: 'file:///function.hmf', text: 'namespace game; function game:damage { amount: int; target: string; }' }]);
    function candidates(line) { return complete(line, line.length, index); }
    assert.deepEqual(candidates('function game:da').map(item => item.label), ['game:damage']);
    assert.deepEqual(candidates('function game:damage {').map(item => item.label), ['amount', 'target']);
    assert.deepEqual(candidates('function game:damage {amount:5, t').map(item => item.insertText), ['target:']);
    assert.deepEqual(candidates('function game:damage {amount:{a:1, t'), []);
    assert.deepEqual(candidates('function game:damage {amount:"x,t'), []);
});

test('matches typed storage arguments at the root and at a field path', () => {
    const index = buildIndex([{
        uri: 'file:///arguments.hmf',
        text: `namespace game;
            struct Args { amount: int; target: string; }
            struct Wider { amount: int; target: string; extra: int; }
            struct Wrong { amount: string; }
            function game:damage { amount: int; target: string; }
            storage game:root : Args;
            storage game:queue { args: Wider; wrong: Wrong; scalar: int; unknown: compound; dynamic: any; }`
    }]);
    const prefix = 'function game:damage with storage ';
    const call = (suffix, config) => inspectLine(prefix + suffix, index, config);
    assert.deepEqual(codes(call('game:root')), []);
    assert.deepEqual(codes(call('game:queue args')), []);
    assert.deepEqual(codes(call('game:queue wrong')), ['HMF4002', 'HMF4001']);
    assert.deepEqual(codes(call('game:queue scalar')), ['HMF4002']);
    assert.deepEqual(codes(call('game:queue unknown')), []);
    assert.deepEqual(codes(call('game:queue dynamic.x')), []);
    assert.deepEqual(codes(call('game:queue args[0]')), ['HMF3002']);
    assert.deepEqual(codes(call('game:queue bad')), ['HMF3002']);
    assert.deepEqual(codes(call('game:missing', { mode: 'strict' })), ['HMF5001']);
    const [mismatch] = call('game:queue wrong').diagnostics;
    assert.equal((prefix + 'game:queue wrong').slice(mismatch.start, mismatch.end), 'wrong');
    assert.deepEqual(call('game:queue args').symbols.map(symbol => symbol.token.text), ['game:damage', 'game:queue', 'args']);
    const completeAtEnd = suffix => complete(prefix + suffix, prefix.length + suffix.length, index).map(item => item.label);
    assert.deepEqual(completeAtEnd('game:r'), ['game:root']);
    assert.deepEqual(completeAtEnd('game:queue ar'), ['args']);
    assert.deepEqual(completeAtEnd('game:queue args.'), ['amount', 'target', 'extra']);
});

test('uses class fields as NBT and methods as vanilla function signatures', () => {
    const header = {
        uri: 'file:///class.hmf',
        text: `namespace game;
            class Fighter {
                hp: int;
                function init = game:fighter/init;
                function damage = game:fighter/damage { amount: int; };
            }
            storage game:fighter : Fighter;
            storage game:args { amount: int; }`
    };
    const index = buildIndex([header]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspect('game:fighter hp set value 5', index)), []);
    assert.deepEqual(codes(inspect('game:fighter damage set value 5', index)), ['HMF3002']);
    assert.deepEqual(codes(inspectLine('function game:fighter/init', index)), []);
    assert.deepEqual(codes(inspectLine('function game:fighter/damage {amount:"five"}', index)), ['HMF4002']);
    assert.deepEqual(codes(inspectLine('function game:fighter/damage with storage game:args', index)), []);
    const call = inspectLine('function game:fighter/damage {amount:5}', index);
    assert.equal(call.symbols[0].declaration.name.text, 'damage');
    assert.equal(call.symbols[1].declaration.name.text, 'amount');
});

test('reports duplicate class methods and shared function IDs', () => {
    const uri = 'file:///duplicates.hmf';
    const index = buildIndex([{ uri, text: `namespace game;
        class Fighter {
            hp: int;
            function move = game:first { amount: int; };
            function move = game:second { amount: int; };
            function run = game:third { amount: int; };
        }
        function game:third { amount: int; }
        storage game:fighter : Fighter;` }]);
    assert.equal(index.diagnostics.get(uri).filter(item => item.code === 'HMF2002').length, 4);
    for (const id of ['first', 'second', 'third']) assert.deepEqual(codes(inspectLine('function game:' + id, index)), []);
    assert.deepEqual(codes(inspect('game:fighter hp set value "x"', index)), ['HMF3001']);
});

test('inherits fields across files and namespaces with original types and definitions', () => {
    const base = { uri: 'file:///base.hmf', text: 'namespace base; struct Detail { hp: int; } struct Parent { stats: Detail; }' };
    const child = { uri: 'file:///child.hmf', text: `namespace game;
        class Middle extends base:Parent { level: int; }
        struct Child extends Middle { name: string; }
        storage game:child : Child;
        storage game:root { entity: Child; }` };
    const index = buildIndex([child, base]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspect('game:child stats.hp set value 5', index)), []);
    assert.deepEqual(codes(inspect('game:child stats.hp set value "full"', index)), ['HMF3001']);
    assert.deepEqual(codes(inspect('game:root entity set value {name:"A",level:1}', index)), ['HMF3003']);
    const prefix = 'data modify storage game:child ';
    assert.deepEqual(complete(prefix, prefix.length, index).map(item => item.label), ['stats', 'level', 'name']);
    const definition = inspect('game:child stats.hp set value 5', index).symbols.at(-1).declaration;
    assert.equal(definition.uri, base.uri);
    assert.equal(base.text.slice(definition.name.start, definition.name.end), 'hp');
});

test('distinguishes inheritance cycles, recursive fields and inherited name collisions', () => {
    const uri = 'file:///inheritance.hmf';
    const index = buildIndex([{ uri, text: `namespace game;
        struct A extends B {}
        class B extends A {}
        struct Self extends Self {}
        struct Parent { hp: int; }
        struct Child extends Parent { hp: int; }
        struct Recursive { loop: Descendant; }
        struct Descendant extends Recursive {}
        storage game:bad : Child;` }]);
    assert.deepEqual(index.diagnostics.get(uri).map(item => item.code), ['HMF2003', 'HMF2003', 'HMF2002', 'HMF2004']);
    assert.deepEqual(codes(inspect('game:bad hp set value "bad"', index, { mode: 'strict' })), []);
});

test('validates list literals, indexed paths, argument sources and field completions', () => {
    const index = buildIndex([{ uri: 'file:///list.hmf', text: `namespace game;
        struct Player { hp: int; }
        struct Args { numbers: int[]; }
        storage game:list { players: Player[]; matrix: int[][]; array: int_array; good: Args[]; bad: Player[]; }
        function game:run { numbers: int[]; }` }]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspect('game:list players set value [{hp:10},{hp:20}]', index)), []);
    assert.deepEqual(codes(inspect('game:list players set value []', index)), []);
    assert.deepEqual(codes(inspect('game:list players set value [I;1]', index)), ['HMF3001']);
    const body = 'game:list players set value [{hp:10},{hp:"full"}]';
    const [error] = inspect(body, index).diagnostics;
    assert.equal(error.code, 'HMF3001');
    assert.equal(('data modify storage ' + body).slice(error.start, error.end), '"full"');
    assert.deepEqual(codes(inspect('game:list players[-1].hp set value "full"', index)), ['HMF3001']);
    assert.deepEqual(codes(inspect('game:list matrix[0][1] set value 2', index)), []);
    assert.deepEqual(codes(inspect('game:list array set value [1]', index)), ['HMF3001']);
    assert.deepEqual(codes(inspect('game:list array[0] set value 1', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run {numbers:[1,2]}', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run {numbers:[1,"2"]}', index)), ['HMF4002']);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:list good[0]', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:list bad[0]', index)), ['HMF4001']);
    const prefix = 'data modify storage game:list players[0].';
    assert.deepEqual(complete(prefix, prefix.length, index).map(item => item.label), ['hp']);
    assert.equal(inspect('game:list players[0].hp set value 1', index).symbols.at(-1).declaration.name.text, 'hp');
});

test('supports optional fields, aliases, union precedence and enum literals', () => {
    const index = buildIndex([
        { uri: 'base', text: `namespace base;
            type Numeric = int | float;
            enum State : string { WAIT = "waiting", PLAY = "play", }
            enum Difficulty : int { EASY = 0, HARD = 2 }
            struct Entry { state: State; note: string?; }` },
        { uri: 'game', text: `namespace game;
            type Entry = base:Entry;
            type Notes = string?;
            struct Data { number: base:Numeric; mix: (int | string)[]; entry: Entry; text: Notes; difficulty: base:Difficulty; }
            storage game:data : Data;
            function game:run { state: base:State; detail: string?; }` }
    ]);
    assert.equal(index.diagnostics.size, 0);
    const assign = body => codes(inspect('game:data ' + body, index));
    assert.deepEqual(assign('number set value 0.5f'), []);
    assert.deepEqual(assign('number set value "wrong"'), ['HMF3001']);
    assert.deepEqual(assign('mix set value [1,"x"]'), []);
    assert.deepEqual(assign('mix[0] set value 1b'), ['HMF3001']);
    assert.deepEqual(assign('entry set value {state:"waiting"}'), []);
    assert.deepEqual(assign('entry set value {state:"waiting",note:1}'), ['HMF3001']);
    assert.deepEqual(assign('entry.state set value "absent"'), ['HMF3004']);
    assert.deepEqual(assign('difficulty set value 1'), ['HMF3004']);
    assert.deepEqual(assign('difficulty set value 2b'), ['HMF3001']);
    assert.deepEqual(codes(inspectLine('function game:run {state:"play"}', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run {state:"absent"}', index)), ['HMF4002']);
    const value = 'data modify storage game:data entry.state set value "w';
    assert.deepEqual(complete(value, value.length, index).map(item => item.label), ['"waiting"']);
});

test('diagnoses optional misuse, alias cycles and duplicate enum values', () => {
    const index = buildIndex([{ uri: 'bad', text: `namespace game;
        type A = B;
        type B = A;
        enum E : int { A = 1, B = 1 }
        struct Invalid { field: int?[]; }` }]);
    assert.deepEqual(index.diagnostics.get('bad').map(item => item.code), ['HMF2004', 'HMF2002', 'HMF1001']);
});

test('checks optional, union and enum contracts for storage-backed calls', () => {
    const index = buildIndex([{ uri: 'types', text: `namespace game;
        enum Allowed : string { X = "x" }
        enum Wider : string { X = "x", Y = "y" }
        function game:run { mode: Allowed; count: int | string; label: string?; }
        storage game:ok { mode: Allowed; count: int | string; }
        storage game:wide { mode: Wider; count: int | long; }
        storage game:optional { mode: Allowed?; count: int; }` }]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:ok', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:wide', index)), ['HMF4002', 'HMF4002']);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:optional', index)), ['HMF4001']);
});

test('checks list insertions and partial compound merges', () => {
    const index = buildIndex([{ uri: 'mutations', text: `namespace game;
        struct Position { x: int; y: int; }
        struct Item { count: int; position: Position; }
        storage game:data { item: Item; items: Item[]; ids: int_array; }` }]);
    const update = body => codes(inspect('game:data ' + body, index));
    assert.deepEqual(update('items append value {count:1,position:{x:0,y:0}}'), []);
    assert.deepEqual(update('items prepend value {count:1,position:{x:0}}'), ['HMF3003']);
    assert.deepEqual(update('items insert -1 value "wrong"'), ['HMF3001']);
    assert.deepEqual(update('ids append value 1'), []);
    assert.deepEqual(update('ids prepend value 1b'), ['HMF3001']);
    assert.deepEqual(update('item.count append value 1'), ['HMF3001']);
    assert.deepEqual(update('item merge value {position:{x:1}}'), []);
    assert.deepEqual(update('item merge value {position:{x:"wrong"}}'), ['HMF3001']);
    assert.deepEqual(update('item merge value {extra:1}'), ['HMF3002']);
    assert.deepEqual(update('items merge value {}'), ['HMF3001']);
    assert.deepEqual(update('item merge value 1'), ['HMF3001']);
});

test('checks scoreboard set values and provides objective symbols and completion', () => {
    const index = buildIndex([{ uri: 'scores', text: `namespace game;
        enum State : int { OPEN = 1, CLOSED = 2 }
        type StateCode = State;
        scoreboard game.hp : int;
        scoreboard game.alive : bool;
        scoreboard game.state : StateCode;
        scoreboard game.either : bool | State;
        scoreboard game.invalid : string;
        scoreboard game.optional : int?;` }]);
    assert.deepEqual(index.diagnostics.get('scores').map(item => item.code), ['HMF2005', 'HMF2005']);
    const score = (tail, config) => inspectLine('scoreboard players ' + tail, index, config);
    assert.deepEqual(codes(score('set #demo game.hp -2147483648')), []);
    assert.deepEqual(codes(score('set #demo game.hp 2147483648')), ['HMF3001']);
    assert.deepEqual(codes(score('set @s game.alive 0')), []);
    assert.deepEqual(codes(score('set @s game.alive 2')), ['HMF3001']);
    assert.deepEqual(codes(score('set @e[nbt={CustomName:"a b"}] game.state 3')), ['HMF3004']);
    assert.deepEqual(codes(score('set @s game.either 2')), []);
    assert.deepEqual(codes(score('set @s game.state 3', { mode: 'basic' })), []);
    assert.deepEqual(codes(score('set @s game.alive 2', { mode: 'off' })), []);
    assert.deepEqual(codes(score('set @s game.unknown 3', { mode: 'strict' })), []);
    assert.deepEqual(codes(score('add @s game.alive 2')), []);
    assert.equal(score('get @s game.state').symbols[0].declaration.name.text, 'game.state');
    const prefix = 'scoreboard players reset @e[tag=test] game.al';
    assert.deepEqual(complete(prefix, prefix.length, index).map(item => item.label), ['game.alive']);
});

test('selects one entity declaration using explicit type and positive tags', () => {
    const index = buildIndex([{ uri: 'entity', text: `namespace game;
        struct Player { hp: int; }
        entity minecraft:marker { data: compound; }
        entity minecraft:marker where tag = "game.player" { data: Player; }
        entity minecraft:marker where tag = "game.enemy" { data: string; }
        entity minecraft:player { Health: int; }` }]);
    assert.equal(index.diagnostics.size, 0);
    const selector = '@e[type=marker,tag=game.player,limit=1]';
    const get = (target, path) => inspectLine('data get entity ' + target + ' ' + path, index);
    assert.deepEqual(codes(get(selector, 'data.hp')), []);
    assert.deepEqual(codes(get(selector, 'data.money')), ['HMF3002']);
    assert.deepEqual(codes(get('@e[type=marker,tag=!game.player,limit=1]', 'data.money')), []);
    assert.deepEqual(codes(get('@e[type=marker,tag=game.player,tag=game.enemy,limit=1]', 'data.money')), []);
    assert.deepEqual(codes(get('@e[type=marker,tag=game.player]', 'data.money')), []);
    assert.deepEqual(codes(get('@e[type=#game:markers,tag=game.player,limit=1]', 'data.money')), []);
    assert.deepEqual(codes(get('@s', 'data.money')), []);
    assert.deepEqual(codes(get('@p', 'missing')), ['HMF3002']);
    assert.deepEqual(codes(get('@p[type=!minecraft:player]', 'missing')), []);
    const nested = '@e[type=marker, nbt={data:{name:"a,b"}}, tag="game.player", limit=1]';
    assert.equal(get(nested, 'data.hp').symbols.at(-1).declaration.name.text, 'hp');
    assert.deepEqual(codes(inspectLine('data modify entity ' + selector + ' data.hp set value "full"', index)), ['HMF3001']);
    const line = 'data get entity ' + selector + ' data.';
    assert.deepEqual(complete(line, line.length, index).map(item => item.label), ['hp']);
});

test('selects the most specific entity tag set and inherits fields and method signatures', () => {
    const index = buildIndex([{ uri: 'items', text: `namespace game;
        entity minecraft:marker where tag = "usable" {
            id: string;
            function use = game:use { amount: int; };
        }
        entity minecraft:marker where tag = "healing", tag = "usable"
            extends minecraft:marker where tag = "usable" {
            uses: int;
            function heal = game:heal;
        }
        entity minecraft:marker where tag = "rare" { rarity: int; }
        entity minecraft:armor_stand { CustomName: string; }` }]);
    assert.equal(index.diagnostics.size, 0);
    const one = '@e[type=marker,tag=usable,tag=healing,limit=1]';
    const inspect = (line, functionId) => inspectLine(line, index, { functionId });
    assert.equal(inspect('data get entity ' + one + ' id').symbols.at(-1).declaration.name.text, 'id');
    assert.deepEqual(codes(inspect('data get entity ' + one + ' missing')), ['HMF3002']);
    assert.deepEqual(codes(inspect('data get entity ' + one.replace('limit=1', 'tag=rare,limit=1') + ' missing')), []);
    assert.deepEqual(codes(inspect('data get entity ' + one.replace('tag=healing', 'tag=!healing') + ' uses')), ['HMF3002']);
    assert.deepEqual(codes(inspect('execute as ' + one + ' run function game:use {amount:"one"}')), ['HMF4002']);
    assert.deepEqual(codes(inspect('execute as @e[type=armor_stand] run function game:heal')), ['HMF3001']);
    assert.deepEqual(codes(inspect('data modify entity @s uses set value "full"', 'game:heal')), ['HMF3001']);
    assert.deepEqual(codes(inspect('execute at @s run data get entity @s missing', 'game:heal')), ['HMF3002']);
    assert.deepEqual(codes(inspect('execute as @e[tag=other] run data get entity @s missing', 'game:heal')), []);
    const guarded = 'execute if entity @s[tag=healing] run data get entity @s ';
    assert.ok(complete(guarded, guarded.length, index, { functionId: 'game:use' }).some(item => item.label === 'uses'));
});

test('reports invalid entity inheritance and duplicate tag sets', () => {
    const diagnostics = text => codes({ diagnostics: buildIndex([{ uri: 'items', text: 'namespace game; ' + text }])
        .diagnostics.get('items') });
    assert.deepEqual(diagnostics('entity minecraft:marker extends minecraft:marker {}'), ['HMF2003']);
    assert.deepEqual(diagnostics('entity minecraft:marker extends minecraft:marker where tag = "missing" {}'), ['HMF2001']);
    assert.deepEqual(diagnostics(`entity minecraft:marker where tag = "base" {}
        entity minecraft:marker where tag = "other" extends minecraft:marker where tag = "base" {}`), ['HMF2001']);
    assert.deepEqual(diagnostics(`entity minecraft:marker { count: int; }
        entity minecraft:marker where tag = "child" extends minecraft:marker { count: string; }`), ['HMF2002']);
    assert.deepEqual(diagnostics(`entity minecraft:marker where tag = "a", tag = "b" {}
        entity minecraft:marker where tag = "b", tag = "a" {}`), ['HMF2002', 'HMF2002']);
});

test('uses a block declaration only when the guard proves the same coordinates', () => {
    const index = buildIndex([{ uri: 'blocks', text: `namespace game;
        block minecraft:chest { CustomName: string?; Items: compound[]; }` }]);
    const prefix = 'execute if block ~ ~ ~ minecraft:chest run data ';
    const get = path => inspectLine(prefix + 'get block ~ ~ ~ ' + path, index);
    assert.deepEqual(codes(get('Items')), []);
    assert.deepEqual(codes(get('Absent')), ['HMF3002']);
    assert.deepEqual(codes(inspectLine(prefix + 'modify block ~ ~ ~ CustomName set value 1', index)), ['HMF3001']);
    assert.deepEqual(codes(inspectLine(prefix + 'modify block ~ ~1 ~ CustomName set value 1', index)), []);
    assert.deepEqual(codes(inspectLine('data get block ~ ~ ~ Absent', index)), []);
    assert.deepEqual(codes(inspectLine('execute unless block ~ ~ ~ minecraft:chest run data get block ~ ~ ~ Absent', index)), []);
    assert.deepEqual(codes(inspectLine('execute if block ~ ~ ~ minecraft:chest positioned ~ ~1 ~ run data get block ~ ~ ~ Absent', index)), []);
    assert.deepEqual(codes(inspectLine('execute if block ~ ~ ~ #game:boxes run data get block ~ ~ ~ Absent', index)), []);
    assert.deepEqual(codes(inspectLine('execute if block ^ ^ ^ chest[facing=north]{CustomName:"a b"} run data get block ^ ^ ^ Absent', index)), ['HMF3002']);
    const line = prefix + 'get block ~ ~ ~ C';
    assert.deepEqual(complete(line, line.length, index).map(item => item.label), ['CustomName']);
    assert.deepEqual(get('Items').symbols.map(symbol => symbol.declaration.name.text), ['minecraft:chest', 'Items']);
});

test('infers entity @s from execute as for each matching entity', () => {
    const index = buildIndex([{ uri: 'actors', text: `namespace game;
        struct Actor { hp: int; }
        entity minecraft:marker where tag = "game.actor" { data: Actor; }
        entity minecraft:player { Health: float; }` }]);
    const prefix = 'execute as @e[type=marker,tag=game.actor]';
    const check = line => codes(inspectLine(line, index));
    assert.deepEqual(check(prefix + ' run data get entity @s data.hp'), []);
    assert.deepEqual(check(prefix + ' at @s run data get entity @s data.none'), ['HMF3002']);
    assert.deepEqual(check(prefix + ' run data modify entity @s data.hp set value "full"'), ['HMF3001']);
    assert.deepEqual(check('execute as @a run data get entity @s missing'), ['HMF3002']);
    assert.deepEqual(check('execute as @e[tag=game.actor] run data get entity @s missing'), []);
    assert.deepEqual(check(prefix + ' as @p run data modify entity @s data.hp set value "full"'), ['HMF3001', 'HMF3002']);
    assert.deepEqual(check(prefix + ' run data modify entity @p data.hp set value "full"'), ['HMF3001']);
    assert.deepEqual(check('execute at @e[type=marker,tag=game.actor] run data get entity @s missing'), []);
    assert.deepEqual(check(prefix + ' at @p as @s unless entity @s[tag=ignore] run data get entity @s missing'), ['HMF3002']);
    assert.deepEqual(check(prefix + ' as @e[tag=unknown] run data get entity @s missing'), []);
    assert.deepEqual(check('execute if entity @s[type=marker,tag=game.actor] run data get entity @s missing'), ['HMF3002']);
    assert.deepEqual(check('execute unless entity @s[type=marker,tag=game.actor] run data get entity @s missing'), []);
    const line = prefix + ' run data get entity @s data.';
    assert.deepEqual(complete(line, line.length, index).map(item => item.label), ['hp']);
    assert.deepEqual(inspectLine(line + 'hp', index).symbols.map(symbol => symbol.token.text), ['@s', 'data', 'hp']);
});

test('validates resource IDs, explicit categories and the UUID array shape', () => {
    const index = buildIndex([{ uri: 'references', text: `namespace game;
        type Reward = resource<item>;
        storage game:refs { id: resource; item: Reward; owner: uuid; }
        storage game:args { reward: resource<block>; }
        function game:run { reward: Reward; }` }]);
    assert.equal(index.diagnostics.size, 0);
    const update = command => codes(inspect('game:refs ' + command, index));
    assert.deepEqual(update('id set value "game:foo/bar"'), []);
    assert.deepEqual(update('item set value "diamond"'), []);
    assert.deepEqual(update('item set value "minecraft:Diamond"'), ['HMF3001']);
    assert.deepEqual(update('item set value "#minecraft:tools"'), ['HMF3001']);
    assert.deepEqual(update('owner set value [I;-1,0,1,2]'), []);
    assert.deepEqual(update('owner set value [I;1,2,3]'), ['HMF3001']);
    assert.deepEqual(update('owner set value [1,2,3,4]'), ['HMF3001']);
    assert.deepEqual(update('owner[0] set value 0'), []);
    assert.deepEqual(update('owner append value 1'), ['HMF3001']);
    assert.deepEqual(codes(inspectLine('function game:run {reward:"minecraft:diamond"}', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:args', index)), ['HMF4002']);
    assert.equal(buildIndex([{ uri: 'bad', text: 'namespace a; type Bad = resource<unknown>;' }])
        .diagnostics.get('bad')[0].code, 'HMF1001');
});

test('checks selector literals and distinguishes selector and resource argument types', () => {
    const index = buildIndex([{ uri: 'selectors', text: `namespace game;
        storage game:data { target: selector; }
        storage game:ids { target: resource<entity_type>; }
        function game:run { target: selector; }` }]);
    assert.equal(index.diagnostics.size, 0);
    const update = value => codes(inspect('game:data target set value ' + value, index));
    assert.deepEqual(update('"@s"'), []);
    assert.deepEqual(update('"@n[type=#minecraft:undead,limit=1]"'), []);
    assert.deepEqual(update(`'@e[nbt={CustomName:"name, with commas"},tag=,limit=1]'`), []);
    for (const value of ['"Steve"', '"@x"', '"@e[type=]"', '"@e[limit=0]"', '"@e[limit=1,limit=2]"', '"@e[tag]"', '1']) {
        assert.deepEqual(update(value), ['HMF3001']);
    }
    assert.deepEqual(codes(inspectLine('function game:run {target:"@a"}', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:ids', index)), ['HMF4002']);
});

test('checks only indexed namespaces for local function and predicate IDs', () => {
    const index = buildIndex([{ uri: 'references', text: `namespace game;
        storage game:refs { callback: resource<function>; filter: resource<predicate>; }
        function game:run { callback: resource<function>; }` }]);
    index.resources = resourceCatalog();
    for (const file of ['data/shared/function/heal.mcfunction', 'data/shared/predicates/filter.json',
        'data/minecraft/function/custom.mcfunction', 'data/ignored/function/not_a_function.json']) indexResource(index.resources, file);
    const prefix = 'data modify storage game:refs ';
    const strict = { mode: 'strict' };
    const check = (body, config = strict) => inspectLine(prefix + body, index, config);
    assert.deepEqual(codes(check('callback set value "shared:heal"')), []);
    assert.deepEqual(codes(check('callback set value "shared:filter"')), ['HMF5001']);
    assert.deepEqual(codes(check('filter set value "shared:filter"')), []);
    assert.deepEqual(codes(check('filter set value "minecraft:vanilla"')), []);
    assert.deepEqual(codes(check('callback set value "ignored:not_a_function"')), []);
    assert.deepEqual(codes(check('callback set value "shared:missing"', {})), []);
    assert.equal(check('callback set value "shared:missing"', { unknownResource: 'error' }).diagnostics[0].severity, 1);
    assert.deepEqual(codes(inspectLine('function game:run {callback:"shared:missing"}', index, strict)), ['HMF5001']);
    const line = prefix + 'callback set value "shared:';
    assert.deepEqual(complete(line, line.length, index).map(item => item.label), ['"shared:heal"']);
});

test('links typed resource literals to files and leaves plain strings alone', () => {
    const index = buildIndex([{ uri: 'reference.hmf', text: `namespace game;
        struct Links { callbacks: resource<function>[]; label: string; }
        storage game:refs { links: Links; }
        function game:run { filter: resource<predicate>; }` }]);
    index.resources = resourceCatalog();
    indexResource(index.resources, 'data/shared/function/heal.mcfunction', 'common/heal.mcfunction');
    indexResource(index.resources, 'data/shared/functions/heal.mcfunction', 'legacy/heal.mcfunction');
    indexResource(index.resources, 'data/shared/predicate/filter.json', 'common/filter.json');
    const assignment = 'data modify storage game:refs links set value {callbacks:["shared:heal"],label:"shared:heal"}';
    assert.deepEqual(resourceFilesAt(assignment, assignment.indexOf('shared:heal'), index), ['common/heal.mcfunction', 'legacy/heal.mcfunction']);
    assert.deepEqual(resourceFilesAt(assignment, assignment.lastIndexOf('shared:heal'), index), []);
    const call = 'execute as @a run function game:run {filter:"shared:filter"}';
    assert.deepEqual(resourceFilesAt(call, call.indexOf('shared:filter'), index), ['common/filter.json']);
    const missing = call.replace('shared:filter', 'shared:missing');
    assert.deepEqual(resourceFilesAt(missing, missing.indexOf('shared:missing'), index), []);
});

test('checks saved item stacks and known component values in literals and paths', () => {
    const index = buildIndex([{ uri: 'items', text: 'namespace game; storage game:items { reward: item_stack; }' }]);
    const change = body => codes(inspect('game:items ' + body, index));
    assert.deepEqual(change('reward set value {id:"diamond_pickaxe"}'), []);
    assert.deepEqual(change('reward set value {count:1}'), ['HMF3003']);
    assert.deepEqual(change('reward set value {id:"diamond_pickaxe",count:0}'), ['HMF3001']);
    assert.deepEqual(change('reward set value {id:"diamond_pickaxe",components:{"minecraft:damage":"12"}}'), ['HMF3001']);
    assert.deepEqual(change('reward set value {id:"diamond_pickaxe",components:{custom_data:{foo:1b},"minecraft:other":1,"!minecraft:damage":{}}}'), []);
    assert.deepEqual(change('reward.components set value {"!minecraft:damage":1,"minecraft:Invalid":1}'), ['HMF3001', 'HMF3001']);
    assert.deepEqual(change('reward.components."minecraft:damage" set value -1'), ['HMF3001']);
    assert.deepEqual(change('reward.components."minecraft:custom_data".foo set value 1'), []);
    const line = 'data modify storage game:items reward.components.';
    assert.deepEqual(complete(line, line.length, index).map(item => item.insertText),
        ['"minecraft:damage"', '"minecraft:custom_data"']);
});

test('checks direct give component values and completes distinct command component IDs', () => {
    const index = buildIndex([]);
    const settings = { giveComponents: true };
    const give = line => codes(inspectLine(line, index, settings));
    assert.deepEqual(give('give @s diamond_pickaxe[damage=12,custom_data={gift:1b,notes:["a,b"]}] 1'), []);
    assert.deepEqual(give('give @e[nbt={CustomName:"a b"}] minecraft:diamond_pickaxe[damage=-1] 2'), ['HMF3001']);
    assert.deepEqual(give('give @s stick[custom_data="wrong"]'), ['HMF3001']);
    assert.deepEqual(give('give @s stick[custom_data='), []);
    assert.deepEqual(give('give @s stick[!damage]'), []);
    const prefix = 'give @s diamond_pickaxe[damage=12,cu';
    assert.deepEqual(complete(prefix, prefix.length, index), []);
    assert.deepEqual(complete(prefix, prefix.length, index, settings).map(item => item.insertText), ['minecraft:custom_data=']);
    const nested = 'give @s diamond_pickaxe[custom_data={gift:1,';
    assert.deepEqual(complete(nested, nested.length, index, settings), []);
    assert.deepEqual(codes(inspectLine('give @s diamond_pickaxe[damage="bad"]', index)), []);
    const value = inspectLine('give @s diamond_pickaxe[damage="bad"]', index, settings).diagnostics[0];
    assert.equal('give @s diamond_pickaxe[damage="bad"]'.slice(value.start, value.end), '"bad"');
});

test('uses a function signature for macro placeholders', () => {
    const index = buildIndex([{ uri: 'macro', text: 'namespace game; function game:run { amount: int; target: string; }' }]);
    const settings = { functionId: 'game:run' };
    const body = '$scoreboard players remove $(target) game.hp $(amout)';
    const result = inspectLine(body, index, settings);
    assert.deepEqual(codes(result), ['HMF4003']);
    assert.equal(body.slice(result.diagnostics[0].start, result.diagnostics[0].end), 'amout');
    assert.equal(result.symbols[0].declaration.name.text, 'target');
    assert.deepEqual(codes(inspectLine(body, index)), []);
    assert.deepEqual(codes(inspectLine(body, index, { ...settings, unknownMacroArgument: 'ignore' })), []);
    assert.deepEqual(codes(inspectLine('# ' + body, index, settings)), []);
    const position = body.indexOf('amout') + 2;
    assert.deepEqual(complete(body, position, index, settings).map(item => item.insertText), ['amount']);
    const incomplete = body.slice(0, position);
    assert.deepEqual(complete(incomplete, incomplete.length, index, settings).map(item => item.insertText), ['amount)']);
});

test('checks and completes a function call under supported execute clauses', () => {
    const index = buildIndex([{ uri: 'calls', text: `namespace game;
        function game:run { count: int; }
        storage game:good { count: int; }
        storage game:bad { count: string; }` }]);
    const prefix = 'execute as @a at @s if entity @s run function ';
    const line = prefix + 'game:run {count:"bad"}';
    const result = inspectLine(line, index);
    assert.deepEqual(codes(result), ['HMF4002']);
    assert.equal(line.slice(result.diagnostics[0].start, result.diagnostics[0].end), '"bad"');
    assert.deepEqual(codes(inspectLine(prefix + 'game:run with storage game:good', index)), []);
    assert.deepEqual(codes(inspectLine(prefix + 'game:run with storage game:bad', index)), ['HMF4002']);
    assert.deepEqual(complete(prefix + 'game:r', prefix.length + 'game:r'.length, index).map(item => item.label), ['game:run']);
    assert.deepEqual(codes(inspectLine('execute positioned ~ ~ ~ run function game:run {}', index)), ['HMF4001']);
});

test('checks the same required arguments for direct, execute and return function calls', () => {
    const index = buildIndex([{ uri: 'calls', text: `namespace game;
        function game:draw { x: int; y: int; }
        storage game:args { x: int; y: int; }` }]);
    const args = ' {x:1}';
    const direct = inspectLine('function game:draw' + args, index).diagnostics;
    assert.deepEqual(direct.map(item => item.code), ['HMF4001']);
    for (const prefix of ['execute as @s run ', 'return run ', 'execute as @s run return run ']) {
        const command = prefix + 'function game:draw';
        assert.deepEqual(inspectLine(command + args, index).diagnostics, direct.map(item => ({
            ...item, start: item.start + prefix.length, end: item.end + prefix.length
        })));
        assert.deepEqual(codes(inspectLine(command + ' {x:1,y:2}', index)), []);
        assert.deepEqual(codes(inspectLine(command + ' {x:1,y:"bad"}', index)), ['HMF4002']);
        assert.deepEqual(codes(inspectLine(command + ' with storage game:args', index)), []);
        const partial = prefix + 'function game:dr';
        assert.deepEqual(complete(partial, partial.length, index).map(item => item.label), ['game:draw']);
    }
});

test('checks explicit compute and execute store output types at the destination', () => {
    const index = buildIndex([{ uri: 'numeric', text: `namespace game;
        storage game:state { count: int; exact: double; samples: float[]; }
        function game:draw { x: int; }` }]);
    for (const [line, badType] of [
        ['data modify storage game:state count set compute default float 1.5', 'float'],
        ['data modify storage game:state count set compute entity @e[limit=1, type=minecraft:marker] float 1', 'float'],
        ['data modify storage game:state samples append compute block ~ ~ ~ integer 1', 'integer'],
        ['execute store result storage game:state count double 1 run data get storage game:state count', 'double']
    ]) {
        const result = inspectLine(line, index);
        assert.deepEqual(codes(result), ['HMF3001']);
        const [{ start, end }] = result.diagnostics;
        assert.equal(line.slice(start, end), badType);
        assert.deepEqual(codes(inspectLine(line, index, { mode: 'off' })), []);
    }
    for (const line of [
        'data modify storage game:state count set compute default integer 1',
        'data modify storage game:state samples append compute default float {type:minecraft:constant,value:1.5}',
        'execute store success storage game:state exact double 1 run function game:draw {x:1}'
    ]) assert.deepEqual(codes(inspectLine(line, index)), []);
    assert.deepEqual(codes(inspectLine(
        'execute store result storage game:state exact double 1 run function game:draw {}', index)), ['HMF4001']);
});

test('uses consecutive Storage writes and positive existence guards for required arguments', () => {
    const root = path.resolve('fixtures');
    const filename = path.join(root, 'data/game/function/main.mcfunction');
    const index = buildIndex([{ uri: 'presence', text: `namespace game;
        struct Args { x: int?; y: int?; }
        storage game:draw { args: Args; }
        function game:draw { x: int; y: int; }
        function game:typed { x: string; y: int; }` }]);
    const check = (...lines) => inspectDocument({ root, index, settings: {} }, filename, lines.join('\n'))
        .map(item => [item.line, item.code, item.message]);
    const base = 'data modify storage game:draw args';
    const call = 'function game:draw with storage game:draw args';
    const missing = (line, name) => [line, 'HMF4001', `Required field may be absent: ${name}.`];
    assert.deepEqual(check(call), [missing(0, 'x'), missing(0, 'y')]);
    assert.deepEqual(check(base + '.x set value 1', '# a comment', base + '.y set value 2', call), []);
    assert.deepEqual(check(base + ' set value {x:1,y:2}', call), []);
    assert.deepEqual(check(base + '.x set value 1', base + ' set value {y:2}', call), [missing(2, 'x')]);
    assert.deepEqual(check(base + ' set value {x:1,y:2}', 'data remove storage game:draw args.x', call),
        [missing(2, 'x')]);
    assert.deepEqual(check('execute if data storage game:draw args.x run ' + call), [missing(0, 'y')]);
    assert.deepEqual(check('execute unless data storage game:draw args.x run ' + call), [missing(0, 'x'), missing(0, 'y')]);
    assert.deepEqual(check('execute if data storage game:draw args.x if data storage game:draw args.y run return run ' + call), []);
    assert.deepEqual(check(base + '.x set value 1', 'execute if data storage game:draw args.y run ' + call), []);
    assert.deepEqual(check(base + ' set value {x:1,y:2}', 'function game:typed with storage game:draw args')
        .map(item => item[1]), ['HMF4002']);
    assert.deepEqual(check('execute if entity @s run ' + base + '.x set value 1', call),
        [missing(1, 'x'), missing(1, 'y')]);
});

test('compares storage copy source types and exposes source path symbols', () => {
    const index = buildIndex([{ uri: 'copy', text: `namespace game;
        struct Profile { hp: int; name: string; }
        struct Wider { hp: int; name: string; level: int; }
        storage game:out { player: Profile; }
        storage game:in { player: Profile; extra: Wider; label: string; unknown: compound; }
        storage game:root : Profile;` }]);
    const prefix = 'data modify storage game:out ';
    const copy = (tail, settings) => inspectLine(prefix + tail, index, settings);
    assert.deepEqual(codes(copy('player set from storage game:in player')), []);
    assert.deepEqual(codes(copy('player set from storage game:root')), []);
    assert.deepEqual(codes(copy('player set from storage game:in extra')), ['HMF3002']);
    assert.deepEqual(codes(copy('player set from storage game:in extra', { unknownField: 'ignore' })), []);
    assert.deepEqual(codes(copy('player set from storage game:in unknown')), []);
    const wrong = 'player.hp set from storage game:in label';
    const error = copy(wrong).diagnostics[0];
    assert.equal(error.code, 'HMF3001');
    assert.equal((prefix + wrong).slice(error.start, error.end), 'label');
    assert.deepEqual(codes(copy('player.hp set from storage game:in missing')), ['HMF3002']);
    assert.equal(copy(wrong).symbols.find(symbol => symbol.token.text === 'label').declaration.name.text, 'label');
    const completion = prefix + 'player.hp set from storage game:in pl';
    assert.deepEqual(complete(completion, completion.length, index).map(item => item.label), ['player']);
});

test('checks element types when inserting from storage', () => {
    const index = buildIndex([{ uri: 'copy', text: `namespace game;
        storage game:out { values: int[]; array: int_array; owner: uuid; scalar: int; }
        storage game:in { amount: int; label: string; whole: int[]; }` }]);
    const prefix = 'data modify storage game:out ';
    const copy = tail => inspectLine(prefix + tail, index);
    assert.deepEqual(codes(copy('values append from storage game:in amount')), []);
    assert.deepEqual(codes(copy('array insert -1 from storage game:in amount')), []);
    assert.deepEqual(codes(copy('values prepend from storage game:in label')), ['HMF3001']);
    assert.deepEqual(codes(copy('values append from storage game:in whole')), ['HMF3001']);
    assert.deepEqual(codes(copy('values append from storage game:in whole[0]')), []);
    assert.deepEqual(codes(copy('owner append from storage game:in amount')), ['HMF3001']);
    assert.deepEqual(codes(copy('scalar prepend from storage game:in amount')), ['HMF3001']);
    const line = prefix + 'values insert 0 from storage game:in am';
    assert.deepEqual(complete(line, line.length, index).map(item => item.label), ['amount']);
});

test('merges storage compounds partially and checks replaced list elements fully', () => {
    const index = buildIndex([{ uri: 'merge', text: `namespace game;
        struct Profile { hp: int; name: string; }
        struct Patch { hp: int; }
        struct Wrong { hp: string; }
        storage game:out { player: Profile; players: Profile[]; }
        storage game:in { good: Patch; wrong: Wrong; scalar: int; players: Patch[]; extra: int; }
        struct Whole { player: Profile; players: Profile[]; }
        storage game:root { target: Whole; }
        storage game:list_patch { players: Patch[]; }` }]);
    assert.equal(index.diagnostics.size, 0);
    const check = body => codes(inspectLine('data modify storage ' + body, index));
    assert.deepEqual(check('game:out player merge from storage game:in good'), []);
    assert.deepEqual(check('game:out player merge from storage game:in wrong'), ['HMF3001']);
    assert.deepEqual(check('game:out player merge from storage game:in scalar'), ['HMF3001']);
    assert.deepEqual(check('game:out players merge from storage game:in good'), ['HMF3001']);
    assert.deepEqual(check('game:out player merge from storage game:in'), ['HMF3002', 'HMF3002', 'HMF3002', 'HMF3002', 'HMF3002']);
    assert.deepEqual(check('game:root target merge from storage game:list_patch'), ['HMF3003']);
    const line = 'data modify storage game:out player merge from storage game:in go';
    assert.deepEqual(complete(line, line.length, index).map(item => item.label), ['good']);
});

test('supports v0.36 syntax: doc comments, error recovery, inferred namespace, short IDs, enum auto values, inline struct, function semicolon', () => {
    const uri = 'file:///pack/data/game/header/types.hmf';
    const text = `
/// プレイヤー情報
struct Player {
    /// 現在HP
    hp: int;
    pos: struct { x: int; y: int; };
}
enum Mode : string { WAITING, ACTIVE }
enum Level : int { LOW, MID = 5, HIGH }
function init;
storage runtime { player: Player; mode: Mode; level: Level; }
class Fighter {
    hp: int;
    function strike = fighter/strike { amount: int; };
}`;
    const parsed = parseHeader({ uri, text });
    assert.equal(parsed.diagnostics.length, 0);
    const index = buildIndex([{ uri, text }]);
    assert.equal(index.diagnostics.size, 0);
    assert.equal(index.types.get('game:Player').doc, 'プレイヤー情報');
    assert.equal(index.types.get('game:Player').fields[0].doc, '現在HP');
    assert.deepEqual([...index.types.get('game:Mode').resolved.values], ['WAITING', 'ACTIVE']);
    assert.deepEqual([...index.types.get('game:Level').resolved.values], [0, 5, 6]);
    assert.ok(index.functions.has('game:init'));
    assert.ok(index.functions.has('game:fighter/strike'));
    assert.deepEqual(codes(inspect('game:runtime player.pos.x set value 1', index)), []);
    assert.deepEqual(codes(inspect('game:runtime player.pos.x set value "bad"', index)), ['HMF3001']);
    assert.deepEqual(codes(inspect('game:runtime mode set value "WAITING"', index)), []);
    assert.deepEqual(codes(inspect('game:runtime mode set value "DONE"', index)), ['HMF3004']);
    assert.deepEqual(codes(inspect('game:runtime level set value 6', index)), []);
    assert.deepEqual(codes(inspect('game:runtime level set value 1', index)), ['HMF3004']);

    const broken = parseHeader({ uri, text: 'struct Bad { int old; }\nstruct Good { hp: int; }\nstorage bad2 { oops }' });
    assert.ok(broken.diagnostics.length >= 2);
    assert.ok(broken.declarations.some(d => d.name?.text === 'Good' && d.complete));
});

test('supports named entity declarations and inheritance (Option B) with player NBT warning', () => {
    const index = buildIndex([{ uri: 'entities', text: `namespace game;
        entity UsableMarker : minecraft:marker [tag="game.usable"] {
            UUID: uuid;
            function use = item/use { amount: int; };
        }
        entity HealingMarker extends UsableMarker [tag="game.healing"] {
            uses: int;
        }` }]);
    assert.equal(index.diagnostics.size, 0);
    const sel = '@e[type=marker,tag=game.usable,tag=game.healing,limit=1]';
    assert.deepEqual(codes(inspectLine(`data get entity ${sel} uses`, index)), []);
    assert.deepEqual(codes(inspectLine(`data get entity ${sel} UUID`, index)), []);
    assert.deepEqual(codes(inspectLine(`data get entity ${sel} none`, index)), ['HMF3002']);
    assert.deepEqual(codes(inspectLine(`execute as ${sel} run function game:item/use {amount:1}`, index)), []);
    const playerWrite = inspectLine('data modify entity @p Health set value 20.0f', index);
    assert.equal(playerWrite.diagnostics.length, 1);
    assert.equal(playerWrite.diagnostics[0].code, 'HMF3001');
    assert.equal(playerWrite.diagnostics[0].severity, 2);
    assert.equal(inspectLine('data get entity @p Health', index).diagnostics.length, 0);
});

test('tracks data remove storage precisely and joins backslash continuations', () => {
    const { inspectDocument } = require('../packages/project');
    const index = buildIndex([{ uri: 'ctx', text: `namespace game;
        storage args { x: int?; y: int?; }
        storage out { hp: int; }
        function run { x: int; y: int; }` }]);
    const doc = [
        'data modify storage game:args x set value 1',
        'data modify storage game:args y set value 2',
        'data remove storage game:args y',
        'function game:run with storage game:args',
        'data modify storage game:out \\',
        '  hp set value "bad"'
    ].join('\n');
    const pack = { root: '/pack', index, settings: {} };
    const diags = inspectDocument(pack, '/pack/data/game/function/test.mcfunction', doc);
    assert.deepEqual(diags.filter(d => d.line === 3).map(d => d.code), ['HMF4001']);
    assert.ok(diags.some(d => d.line === 3 && d.message.includes('y')));
    assert.ok(diags.some(d => d.line === 5 && d.code === 'HMF3001'));
});

test('checks typed minecraft:custom_data via item_stack<T>', () => {
    const index = buildIndex([{ uri: 'items', text: `namespace game;
        struct WeaponData {
            rarity: string;
            power: int;
        }
        storage game:inv {
            weapon: item_stack<WeaponData>;
        }` }]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspect('game:inv weapon set value {id:"minecraft:diamond_sword",components:{"minecraft:custom_data":{rarity:"rare",power:10}}}', index)), []);
    assert.deepEqual(codes(inspect('game:inv weapon set value {id:"minecraft:diamond_sword",components:{"minecraft:custom_data":{rarity:"rare",power:"high"}}}', index)), ['HMF3001']);
    assert.deepEqual(codes(inspect('game:inv weapon set value {id:"minecraft:diamond_sword",components:{"minecraft:custom_data":{rarity:"rare"}}}', index)), ['HMF3003']);
    assert.deepEqual(codes(inspect('game:inv weapon.components."minecraft:custom_data".power set value 25', index)), []);
    assert.deepEqual(codes(inspect('game:inv weapon.components."minecraft:custom_data".unknown set value 1', index)), ['HMF3002']);
});

test('checks function tag contracts (#ns:event)', () => {
    const index = buildIndex([{ uri: 'tags', text: `namespace game;
        function #on_damage {
            amount: int;
            source: string;
        }
        storage game:args { amount: int; source: string; }` }]);
    assert.equal(index.diagnostics.size, 0);
    assert.ok(index.functions.has('#game:on_damage'));
    assert.deepEqual(codes(inspectLine('function #game:on_damage {amount:5,source:"fall"}', index)), []);
    assert.deepEqual(codes(inspectLine('function #game:on_damage {amount:"five",source:"fall"}', index)), ['HMF4002']);
    assert.deepEqual(codes(inspectLine('function #game:on_damage {amount:5}', index)), ['HMF4001']);
    assert.deepEqual(codes(inspectLine('function #game:on_damage with storage game:args', index)), []);
    assert.deepEqual(complete('function #game:on', 17, index).map(i => i.label), ['#game:on_damage']);
});

test('resolves symbols through execute if items/score, data remove/get, and scoreboard add/operation', () => {
    const index = buildIndex([{ uri: 'exec', text: `namespace game;
        struct Spec { damage: int; }
        storage specs { pistol: Spec; }
        storage runtime { active: Spec; }
        scoreboard game.a : int;
        scoreboard game.b : int;` }]);
    const syms = line => inspectLine(line, index).symbols.map(s => s.token.text);
    assert.deepEqual(syms('execute if items entity @s weapon.mainhand *[minecraft:custom_data~{gun_id:"pistol"}] run data modify storage game:runtime active set from storage game:specs pistol'),
        ['game:runtime', 'game:specs', 'pistol', 'active']);
    assert.deepEqual(syms('data remove storage game:runtime active'), ['game:runtime', 'active']);
    assert.deepEqual(syms('data get storage game:runtime active.damage'), ['game:runtime', 'active', 'damage']);
    assert.deepEqual(syms('scoreboard objectives add game.a dummy'), ['game.a']);
    assert.deepEqual(syms('execute if score @s game.a matches 1.. run scoreboard players operation @s game.a = #src game.b'),
        ['game.a', 'game.b']);
    assert.deepEqual(syms('execute if data storage game:runtime active run return 0'),
        ['game:runtime', 'active']);
});

test('tracks set compute and array-indexed execute if data guards for required macro arguments', () => {
    const root = path.resolve('fixtures');
    const filename = path.join(root, 'data/game/function/main.mcfunction');
    const index = buildIndex([{ uri: 'issues', text: `namespace game;
        struct Sample { row_z: int?; row_end: int?; }
        struct Job { dimension: string?; section_y: int?; }
        storage game:_ { scale_sample: Sample; load_queue: Job[]; }
        function game:emit { row_z: int; row_end: int; }
        function game:select { dimension: string; }
        function game:select_section { dimension: string; section_y: int; }` }]);
    const check = (...lines) => inspectDocument({ root, index, settings: {} }, filename, lines.join('\n'))
        .map(item => [item.line, item.code, item.message]);
    // Issue #1: data modify ... set compute
    assert.deepEqual(check(
        'data modify storage game:_ scale_sample.row_z set compute default integer {"type":"minecraft:add","inputs":[1,2]}',
        'data modify storage game:_ scale_sample.row_end set compute default integer {"type":"minecraft:add","inputs":[3,4]}',
        'return run function game:emit with storage game:_ scale_sample'
    ), []);
    // Issue #2: execute if data storage <id> <list>[0].<field>
    assert.deepEqual(check(
        'execute if data storage game:_ load_queue[0].dimension unless data storage game:_ load_queue[0].section_y run function game:select with storage game:_ load_queue[0]'
    ), []);
    assert.deepEqual(check(
        'execute if data storage game:_ load_queue[0].dimension if data storage game:_ load_queue[0].section_y run function game:select_section with storage game:_ load_queue[0]'
    ), []);
    assert.deepEqual(check(
        'execute if data storage game:_ load_queue[0].dimension run function game:select_section with storage game:_ load_queue[0]'
    ), [[0, 'HMF4001', 'Required field may be absent: section_y.']]);
});

test('supports named entity without space before colon (#3) and shorthand inline struct (#4)', () => {
    const index = buildIndex([{ uri: 'issues34', text: `namespace game;
        entity MapAnchor: minecraft:interaction [tag="a"] {
            data: {
                yrhmap: int;
            };
        }
        entity TightAlias:minecraft:marker [tag="b"] {}
        struct Foo {
            data: {
                yrhmap: int;
            };
        }
        storage game:foo : Foo;` }]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspect('game:foo data.yrhmap set value 1', index)), []);
    assert.deepEqual(codes(inspect('game:foo data.yrhmap set value "bad"', index)), ['HMF3001']);
    assert.deepEqual(codes(inspectLine('data get entity @e[type=interaction,tag=a,limit=1] data.yrhmap', index)), []);
    assert.deepEqual(codes(inspectLine('data get entity @e[type=interaction,tag=a,limit=1] data.missing', index)), ['HMF3002']);
    assert.ok(index.entities.has('minecraft:marker where tag = "b"'));
});
