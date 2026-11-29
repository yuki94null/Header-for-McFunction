function argumentEnd(line, start, separator = /\s/) {
    const brackets = [];
    let quote = '';
    let cursor = start;
    for (; cursor < line.length; cursor++) {
        const char = line[cursor];
        if (quote) {
            if (char === '\\') cursor++;
            else if (char === quote) quote = '';
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === '[' || char === '{') {
            brackets.push(char === '[' ? ']' : '}');
        } else if (char === ']' || char === '}') {
            if (brackets.pop() !== char) return null;
        } else if (!brackets.length && separator.test(char)) {
            break;
        }
    }
    return quote || brackets.length ? null : cursor;
}

module.exports = { argumentEnd };
