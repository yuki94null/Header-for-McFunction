const fs = require('node:fs');
const assert = require('node:assert/strict');
const vscode = require('vscode');

async function run() {
    const result = process.env.HMF_TEST_RESULT;
    try {
        assert.equal(vscode.extensions.getExtension('yuki94null.header-for-mcfunction')?.packageJSON.version,
            process.env.HMF_TEST_VERSION);
        await require('./' + process.env.HMF_TEST_CASE).run();
        fs.writeFileSync(result, JSON.stringify({ passed: true, vscode: vscode.version }));
    } catch (error) {
        fs.writeFileSync(result, JSON.stringify({ passed: false, error: error.stack }));
        throw error;
    }
}

module.exports = { run };
