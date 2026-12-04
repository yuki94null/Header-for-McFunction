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
    assert.deepEqual(labels('namespace game; struct Draft { resource<it^> target; }'), ['item']);
    assert.ok(labels('namespace game; type Draft = (int | str^)[];').includes('string'));
    assert.deepEqual(labels('namespace game; struct Draft { int field^; }'), []);
    assert.deepEqual(labels('namespace game; struct Draft { // str^\n}'), []);
    assert.deepEqual(labels('namespace game; struct Draft { /* str^ */ }'), []);
    const text = 'namespace game; struct Draft { shared:Pla^yer target; }';
    const [item] = at(text);
    assert.equal(item.label, 'shared:Player');
    assert.equal(text.replace('^', '').slice(item.start, item.end), 'shared:Player');
});

test('offers missing required macro arguments before optional ones', () => {
    const index = buildIndex([{ uri: 'calls', text: 'namespace game; function game:draw { int? alpha; int x; int y; }' }]);
    const input = 'return run function game:draw {x:1, ';
    const items = complete(input, input.length, index);
    assert.deepEqual(items.map(item => [item.label, item.sortText]), [['y', '0y'], ['alpha', '1alpha']]);
});

const player = {
    uri: 'file:///player.hmf',
    text: 'namespace game; struct Player { string name; int hp; int level; }'
};
const storage = {
    uri: 'file:///storage.hmf',
    text: 'namespace other; storage game:runtime { game:Player player; compound metadata; any payload; bool alive; }'
};

test('infers a header that accepts its sample and checks their common field types', () => {
    const source = '{settings:{active:1b},items:[{count:1,mixed:5},{mixed:"x"},{count:3}],empty:[],array:[I;1,2]}';
    const header = inferStorage('game:sample', source);
    assert.match(header, /byte active;/);
    assert.match(header, /int\? count;/);
    assert.match(header, /\(int \| string\)\? mixed;/);
    assert.match(header, /any\[\] empty;/);
    assert.match(header, /int_array array;/);
    const index = buildIndex([{ uri: 'inferred.hmf', text: header }]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspect('game:sample items set value [{mixed:1}]', index)), []);
    assert.deepEqual(codes(inspect('game:sample items[0].count set value "wrong"', index)), ['HMF3001']);
    assert.throws(() => inferStorage('game:sample', '{"bad key":1}'), /cannot be represented/);
    assert.throws(() => inferStorage('game:sample', '[1]'), /SNBT compound/);
});

test('links type tokens inside aliases, unions, lists, extends and fields', () => {
    const shared = { uri: 'shared.hmf', text: 'namespace shared; struct Player { int hp; }' };
    const consumer = { uri: 'consumer.hmf', text: `namespace app;
        type Players = (shared:Player | string)[];
        struct Child extends shared:Player { Players players; }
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
    const invalid = buildIndex([{ uri: 'hmf', text: 'namespace a; struct A { B b; } struct B { A a; } storage a:loop : A;' }]);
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
    const header = { uri: 'file:///function.hmf', text: 'namespace game; function game:damage { int amount; string target; }' };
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
    const index = buildIndex([{ uri: 'file:///function.hmf', text: 'namespace game; function game:damage { int amount; string target; }' }]);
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
            struct Args { int amount; string target; }
            struct Wider { int amount; string target; int extra; }
            struct Wrong { string amount; }
            function game:damage { int amount; string target; }
            storage game:root : Args;
            storage game:queue { Wider args; Wrong wrong; int scalar; compound unknown; any dynamic; }`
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
                int hp;
                function init = game:fighter/init;
                function damage = game:fighter/damage { int amount; };
            }
            storage game:fighter : Fighter;
            storage game:args { int amount; }`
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
            int hp;
            function move = game:first { int amount; };
            function move = game:second { int amount; };
            function run = game:third { int amount; };
        }
        function game:third { int amount; }
        storage game:fighter : Fighter;` }]);
    assert.equal(index.diagnostics.get(uri).filter(item => item.code === 'HMF2002').length, 4);
    for (const id of ['first', 'second', 'third']) assert.deepEqual(codes(inspectLine('function game:' + id, index)), []);
    assert.deepEqual(codes(inspect('game:fighter hp set value "x"', index)), ['HMF3001']);
});

test('inherits fields across files and namespaces with original types and definitions', () => {
    const base = { uri: 'file:///base.hmf', text: 'namespace base; struct Detail { int hp; } struct Parent { Detail stats; }' };
    const child = { uri: 'file:///child.hmf', text: `namespace game;
        class Middle extends base:Parent { int level; }
        struct Child extends Middle { string name; }
        storage game:child : Child;
        storage game:root { Child entity; }` };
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
        struct Parent { int hp; }
        struct Child extends Parent { int hp; }
        struct Recursive { Descendant loop; }
        struct Descendant extends Recursive {}
        storage game:bad : Child;` }]);
    assert.deepEqual(index.diagnostics.get(uri).map(item => item.code), ['HMF2003', 'HMF2003', 'HMF2002', 'HMF2004']);
    assert.deepEqual(codes(inspect('game:bad hp set value "bad"', index, { mode: 'strict' })), []);
});

test('validates list literals, indexed paths, argument sources and field completions', () => {
    const index = buildIndex([{ uri: 'file:///list.hmf', text: `namespace game;
        struct Player { int hp; }
        struct Args { int[] numbers; }
        storage game:list { Player[] players; int[][] matrix; int_array array; Args[] good; Player[] bad; }
        function game:run { int[] numbers; }` }]);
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
            struct Entry { State state; string? note; }` },
        { uri: 'game', text: `namespace game;
            type Entry = base:Entry;
            type Notes = string?;
            struct Data { base:Numeric number; (int | string)[] mix; Entry entry; Notes text; base:Difficulty difficulty; }
            storage game:data : Data;
            function game:run { base:State state; string? detail; }` }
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
        struct Invalid { int?[] field; }` }]);
    assert.deepEqual(index.diagnostics.get('bad').map(item => item.code), ['HMF2004', 'HMF2002', 'HMF1001']);
});

test('checks optional, union and enum contracts for storage-backed calls', () => {
    const index = buildIndex([{ uri: 'types', text: `namespace game;
        enum Allowed : string { X = "x" }
        enum Wider : string { X = "x", Y = "y" }
        function game:run { Allowed mode; int | string count; string? label; }
        storage game:ok { Allowed mode; int | string count; }
        storage game:wide { Wider mode; int | long count; }
        storage game:optional { Allowed? mode; int count; }` }]);
    assert.equal(index.diagnostics.size, 0);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:ok', index)), []);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:wide', index)), ['HMF4002', 'HMF4002']);
    assert.deepEqual(codes(inspectLine('function game:run with storage game:optional', index)), ['HMF4001']);
});

test('checks list insertions and partial compound merges', () => {
    const index = buildIndex([{ uri: 'mutations', text: `namespace game;
        struct Position { int x; int y; }
        struct Item { int count; Position position; }
        storage game:data { Item item; Item[] items; int_array ids; }` }]);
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
        struct Player { int hp; }
        entity minecraft:marker { compound data; }
        entity minecraft:marker where tag = "game.player" { Player data; }
        entity minecraft:marker where tag = "game.enemy" { string data; }
        entity minecraft:player { int Health; }` }]);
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
            string id;
            function use = game:use { int amount; };
        }
        entity minecraft:marker where tag = "healing", tag = "usable"
            extends minecraft:marker where tag = "usable" {
            int uses;
            function heal = game:heal;
        }
        entity minecraft:marker where tag = "rare" { int rarity; }
        entity minecraft:armor_stand { string CustomName; }` }]);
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
    assert.deepEqual(diagnostics(`entity minecraft:marker { int count; }
        entity minecraft:marker where tag = "child" extends minecraft:marker { string count; }`), ['HMF2002']);
    assert.deepEqual(diagnostics(`entity minecraft:marker where tag = "a", tag = "b" {}
        entity minecraft:marker where tag = "b", tag = "a" {}`), ['HMF2002', 'HMF2002']);
});

test('uses a block declaration only when the guard proves the same coordinates', () => {
    const index = buildIndex([{ uri: 'blocks', text: `namespace game;
        block minecraft:chest { string? CustomName; compound[] Items; }` }]);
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
        struct Actor { int hp; }
        entity minecraft:marker where tag = "game.actor" { Actor data; }
        entity minecraft:player { float Health; }` }]);
    const prefix = 'execute as @e[type=marker,tag=game.actor]';
    const check = line => codes(inspectLine(line, index));
    assert.deepEqual(check(prefix + ' run data get entity @s data.hp'), []);
    assert.deepEqual(check(prefix + ' at @s run data get entity @s data.none'), ['HMF3002']);
    assert.deepEqual(check(prefix + ' run data modify entity @s data.hp set value "full"'), ['HMF3001']);
    assert.deepEqual(check('execute as @a run data get entity @s missing'), ['HMF3002']);
    assert.deepEqual(check('execute as @e[tag=game.actor] run data get entity @s missing'), []);
    assert.deepEqual(check(prefix + ' as @p run data modify entity @s data.hp set value "full"'), ['HMF3002']);
    assert.deepEqual(check(prefix + ' run data modify entity @p data.hp set value "full"'), []);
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
        storage game:refs { resource id; Reward item; uuid owner; }
        storage game:args { resource<block> reward; }
        function game:run { Reward reward; }` }]);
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
        storage game:data { selector target; }
        storage game:ids { resource<entity_type> target; }
        function game:run { selector target; }` }]);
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
        storage game:refs { resource<function> callback; resource<predicate> filter; }
        function game:run { resource<function> callback; }` }]);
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
        struct Links { resource<function>[] callbacks; string label; }
        storage game:refs { Links links; }
        function game:run { resource<predicate> filter; }` }]);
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
    const index = buildIndex([{ uri: 'items', text: 'namespace game; storage game:items { item_stack reward; }' }]);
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
    const index = buildIndex([{ uri: 'macro', text: 'namespace game; function game:run { int amount; string target; }' }]);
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
        function game:run { int count; }
        storage game:good { int count; }
        storage game:bad { string count; }` }]);
    const prefix = 'execute as @a at @s if entity @s run function ';
    const line = prefix + 'game:run {count:"bad"}';
    const result = inspectLine(line, index);
    assert.deepEqual(codes(result), ['HMF4002']);
    assert.equal(line.slice(result.diagnostics[0].start, result.diagnostics[0].end), '"bad"');
    assert.deepEqual(codes(inspectLine(prefix + 'game:run with storage game:good', index)), []);
    assert.deepEqual(codes(inspectLine(prefix + 'game:run with storage game:bad', index)), ['HMF4002']);
    assert.deepEqual(complete(prefix + 'game:r', prefix.length + 'game:r'.length, index).map(item => item.label), ['game:run']);
    assert.deepEqual(codes(inspectLine('execute positioned ~ ~ ~ run function game:run {}', index)), []);
});

test('checks the same required arguments for direct, execute and return function calls', () => {
    const index = buildIndex([{ uri: 'calls', text: `namespace game;
        function game:draw { int x; int y; }
        storage game:args { int x; int y; }` }]);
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
        storage game:state { int count; double exact; float[] samples; }
        function game:draw { int x; }` }]);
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
        struct Args { int? x; int? y; }
        storage game:draw { Args args; }
        function game:draw { int x; int y; }
        function game:typed { string x; int y; }` }]);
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
        [missing(2, 'x'), missing(2, 'y')]);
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
        struct Profile { int hp; string name; }
        struct Wider { int hp; string name; int level; }
        storage game:out { Profile player; }
        storage game:in { Profile player; Wider extra; string label; compound unknown; }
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
        storage game:out { int[] values; int_array array; uuid owner; int scalar; }
        storage game:in { int amount; string label; int[] whole; }` }]);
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
        struct Profile { int hp; string name; }
        struct Patch { int hp; }
        struct Wrong { string hp; }
        storage game:out { Profile player; Profile[] players; }
        storage game:in { Patch good; Wrong wrong; int scalar; Patch[] players; int extra; }
        struct Whole { Profile player; Profile[] players; }
        storage game:root { Whole target; }
        storage game:list_patch { Patch[] players; }` }]);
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
