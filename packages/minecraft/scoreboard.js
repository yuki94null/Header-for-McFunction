const { diagnostic, objective } = require('../core');
const { argumentEnd } = require('./arguments');

function scoreboardContext(line, commandStart = 0) {
    const slice = line.slice(commandStart);
    const objAdd = /^\s*scoreboard\s+objectives\s+add\s+/.exec(slice);
    if (objAdd) {
        const start = commandStart + objAdd[0].length;
        const text = /^\S*/.exec(line.slice(start))[0];
        if (!text) return null;
        return { operation: 'objective_add', token: { text, start, end: start + text.length } };
    }
    const prefix = /^\s*scoreboard\s+players\s+(set|get|add|remove|reset|operation)\s+/.exec(slice);
    if (!prefix) return null;
    const start = commandStart + prefix[0].length;
    const cursor = argumentEnd(line, start);
    if (cursor === null || cursor === start || cursor >= line.length) return null;
    const gap = /^\s+/.exec(line.slice(cursor));
    if (!gap) return null;
    const objectiveStart = cursor + gap[0].length;
    const text = /^\S*/.exec(line.slice(objectiveStart))[0];
    const result = { operation: prefix[1], token: { text, start: objectiveStart, end: objectiveStart + text.length } };
    if (prefix[1] === 'operation') {
        const afterFirst = result.token.end;
        const opMatch = /^\s+(?:[+\-*/%]?=|<|>|><)\s+/.exec(line.slice(afterFirst));
        if (opMatch) {
            const srcTargetStart = afterFirst + opMatch[0].length;
            const srcTargetEnd = argumentEnd(line, srcTargetStart);
            const srcGap = srcTargetEnd != null && srcTargetEnd > srcTargetStart && /^\s+/.exec(line.slice(srcTargetEnd));
            if (srcGap) {
                const srcObjStart = srcTargetEnd + srcGap[0].length;
                const srcObjText = /^\S*/.exec(line.slice(srcObjStart))[0];
                if (srcObjText) result.extraTokens = [{ text: srcObjText, start: srcObjStart, end: srcObjStart + srcObjText.length }];
            }
        }
    }
    return result;
}

function scoreAllows(type, value) {
    if (type.alternatives) return type.alternatives.some(branch => scoreAllows(branch, value));
    if (type.values) return type.values.has(value);
    return type.name === 'int' || value === 0 || value === 1;
}

function inspectScoreboard(line, context, index, config) {
    const result = { symbols: [], diagnostics: [] };
    const { token, operation, extraTokens = [] } = context;
    for (const candidate of [token, ...extraTokens]) {
        if (!objective.test(candidate.text)) continue;
        const declaration = index.scoreboard.get(candidate.text);
        if (!declaration || declaration.invalid) continue;
        result.symbols.push({ token: candidate, declaration, type: declaration.resolved });
    }
    if (!objective.test(token.text)) return result;
    const declaration = index.scoreboard.get(token.text);
    if (!declaration || declaration.invalid) return result;
    const type = declaration.resolved;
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
