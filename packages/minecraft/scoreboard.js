const { diagnostic, objective } = require('../core');
const { argumentEnd } = require('./arguments');

function scoreboardContext(line) {
    const prefix = /^\s*scoreboard\s+players\s+(set|get|add|remove|reset)\s+/.exec(line);
    if (!prefix) return null;
    const start = prefix[0].length;
    const cursor = argumentEnd(line, start);
    if (cursor === null || cursor === start || cursor >= line.length) return null;
    const objectiveStart = cursor + /^\s+/.exec(line.slice(cursor))[0].length;
    const text = /^\S*/.exec(line.slice(objectiveStart))[0];
    return { operation: prefix[1], token: { text, start: objectiveStart, end: objectiveStart + text.length } };
}

function scoreAllows(type, value) {
    if (type.alternatives) return type.alternatives.some(branch => scoreAllows(branch, value));
    if (type.values) return type.values.has(value);
    return type.name === 'int' || value === 0 || value === 1;
}

function inspectScoreboard(line, context, index, config) {
    const result = { symbols: [], diagnostics: [] };
    const { token, operation } = context;
    if (!objective.test(token.text)) return result;
    const declaration = index.scoreboard.get(token.text);
    if (!declaration || declaration.invalid) return result;
    const type = declaration.resolved;
    result.symbols.push({ token, declaration, type });
    if (operation !== 'set' || config.mode === 'off') return result;
    const literal = /^\s+(\S+)\s*$/.exec(line.slice(token.end));
    if (!literal || literal[1] === '-') return result;
    const start = token.end + literal[0].indexOf(literal[1]);
    const range = { start, end: start + literal[1].length };
    const score = /^-?\d+$/.test(literal[1]) ? Number(literal[1]) : NaN;
    if (!Number.isInteger(score) || score < -2147483648 || score > 2147483647) {
        result.diagnostics.push(diagnostic('HMF3001', range, 'Score must be a signed 32-bit integer.'));
    } else if (!scoreAllows(type, score)) {
        if (type.values && config.mode === 'basic') return result;
        result.diagnostics.push(diagnostic(type.values ? 'HMF3004' : 'HMF3001', range,
            `Score ${score} is outside ${type.display ?? type.name}.`));
    }
    return result;
}

function completeScoreboard(line, cursor, { token }, index) {
    if (cursor < token.start || cursor > token.end) return [];
    const prefix = line.slice(token.start, cursor);
    return [...index.scoreboard.values()].filter(item => !item.invalid && item.id.startsWith(prefix))
        .map(item => ({ label: item.id, detail: item.resolved.display ?? item.resolved.name, start: token.start, end: token.end }));
}

module.exports = { scoreboardContext, inspectScoreboard, completeScoreboard };
