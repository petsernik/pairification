// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAnalyzer } = require('../src/analyzer.cjs');

// A deliberately small test double, never used as the production detector.
const fixture = `
function check(text) {
    if (text === 'THROW') throw new Error('detector failed');
    if (text === 'TIMEOUT') { while (true) {} }
    if (text === 'ASYNC') return Promise.resolve({});
    if (text === 'BADREPORT') return { balanced: true, error: null, errors: [{}], lines: [] };
    const index = text.indexOf('«');
    const broken = index >= 0 && !text.includes('»') && !text.includes('<nowiki>');
    const error = broken ? {type:'unclosed',index,length:1,line:1,symbol:'«',expected:['»']} : null;
    if (text === 'MANY') {
        const errors = Array.from({length:100}, () => ({type:'unclosed',index:0,length:1,line:1,symbol:'«',expected:['»']}));
        return { balanced:false,error:errors[0],errors,lines:[1],pairs:Array(10000).fill({from:0,to:1}) };
    }
    return {balanced:!broken,error,errors:error?[error]:[],lines:error?[1]:[],pairs:[],markers:[]};
}
module.exports = {version:'fixture 1',apiVersion:1,check};
`;

async function make(t, overrides = {}) {
    const analyzer = await createAnalyzer({ source: fixture, revisionId: 123, ...overrides });
    t.after(() => analyzer.close());
    return analyzer;
}

test('loads whole CommonJS API and returns revision identity with compact reports', async t => {
    const analyzer = await make(t);
    assert.equal(analyzer.version, 'fixture 1');
    assert.equal(analyzer.apiVersion, 1);
    assert.equal(analyzer.revisionId, 123);
    assert.equal(analyzer.sha256, createHash('sha256').update(fixture).digest('hex'));
    assert.deepEqual(await analyzer.check(''), { balanced: true, issueCount: 0, lines: [], errors: [] });
    const report = await analyzer.check('😀 «текст');
    assert.equal(report.balanced, false);
    assert.equal(report.issueCount, 1);
    assert.equal(report.errors[0].index, 3);
    assert.deepEqual(report.lines, [1]);
    assert.equal('pairs' in report, false);
});

test('bounds report samples without dropping the complete issue count', async t => {
    const analyzer = await make(t);
    const report = await analyzer.check('MANY');
    assert.equal(report.issueCount, 100);
    assert.equal(report.errors.length, 32);
    assert.equal('pairs' in report, false);
});

test('rejects concurrent checks instead of building an unbounded queue', async t => {
    const analyzer = await make(t);
    const first = analyzer.check('«first');
    await assert.rejects(analyzer.check('second'), { code: 'ANALYZER_BUSY' });
    assert.equal((await first).issueCount, 1);
});

test('input size uses UTF-8 bytes and does not poison a healthy process', async t => {
    const analyzer = await make(t, { maxTextBytes: 6 });
    await assert.rejects(analyzer.check('яяяя'), { code: 'ANALYZER_INPUT' });
    assert.equal((await analyzer.check('яяя')).balanced, true);
});

test('syntax errors are distinct from an incompatible API', async () => {
    await assert.rejects(createAnalyzer({ source: 'module.exports = ;', revisionId: 1 }),
        { code: 'ANALYZER_SYNTAX' });
    await assert.rejects(createAnalyzer({ source: 'module.exports = { apiVersion: 2 };', revisionId: 1 }),
        { code: 'ANALYZER_API' });
});

test('startup compatibility tests reject a detector which silently accepts everything', async () => {
    const source = "module.exports={version:'bad',apiVersion:1,check:()=>({balanced:true,error:null,errors:[],lines:[]})};";
    await assert.rejects(createAnalyzer({ source, revisionId: 1 }), { code: 'ANALYZER_SMOKE' });
});

test('startup errors and per-article runtime errors never become clean results', async t => {
    await assert.rejects(createAnalyzer({ source: "throw new Error('load failed')", revisionId: 1 }),
        { code: 'ANALYZER_RUNTIME' });
    const analyzer = await make(t);
    await assert.rejects(analyzer.check('THROW'), { code: 'ANALYZER_RUNTIME' });
    await assert.rejects(analyzer.check('text'), { code: 'ANALYZER_CLOSED' });
});

test('async and contradictory reports fail closed', async t => {
    const first = await make(t);
    await assert.rejects(first.check('ASYNC'), { code: 'ANALYZER_API' });
    const second = await make(t);
    await assert.rejects(second.check('BADREPORT'), { code: 'ANALYZER_REPORT' });
});

test('a timeout kills the checker and subsequent checks require a new process', async t => {
    const analyzer = await make(t, { timeoutMs: 500 });
    await assert.rejects(analyzer.check('TIMEOUT'), { code: 'ANALYZER_TIMEOUT' });
    await assert.rejects(analyzer.check('text'), { code: 'ANALYZER_CLOSED' });
});

test('a process that exits while loading cannot hang creation', async () => {
    await assert.rejects(createAnalyzer({ source: 'process.exit(9);', revisionId: 1 }),
        { code: 'ANALYZER_PROCESS' });
});

test('close is idempotent and rejects new calls', async t => {
    const analyzer = await make(t);
    await analyzer.close();
    await analyzer.close();
    await assert.rejects(analyzer.check('text'), { code: 'ANALYZER_CLOSED' });
});

test('child has no parent credentials, cannot read unrelated files, write or spawn', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'analyzer-permissions-test-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const secret = path.join(directory, 'secret.txt');
    await fs.writeFile(secret, 'credential');
    const previous = process.env.PAROFICATOR_TEST_SECRET;
    process.env.PAROFICATOR_TEST_SECRET = 'must not reach checker';
    try {
        const source = `
            if (process.env.PAROFICATOR_TEST_SECRET || process.env.NODE_OPTIONS || process.env.HOME || process.env.TOOL_TOOLSDB_PASSWORD) {
                throw new Error('inherited environment');
            }
            const fs = require('node:fs');
            const cp = require('node:child_process');
            for (const attempt of [
                () => fs.readFileSync(${JSON.stringify(secret)}),
                () => fs.writeFileSync(${JSON.stringify(path.join(directory, 'written'))}, 'x'),
                () => cp.spawnSync(process.execPath, ['--version'])
            ]) {
                let denied = false;
                try { attempt(); } catch (error) { denied = error.code === 'ERR_ACCESS_DENIED'; }
                if (!denied) throw new Error('missing permission restriction');
            }
        ` + fixture;
        const analyzer = await make(t, { source });
        assert.equal((await analyzer.check('correct')).balanced, true);
    } finally {
        if (previous === undefined) { delete process.env.PAROFICATOR_TEST_SECRET; }
        else { process.env.PAROFICATOR_TEST_SECRET = previous; }
    }
});

test('optional real wiki revision passes smoke checks and retains UTF-16 offsets',
    { skip: !process.env.PAROFICATOR_REAL_SOURCE }, async t => {
        const source = await fs.readFile(process.env.PAROFICATOR_REAL_SOURCE, 'utf8');
        const analyzer = await make(t, { source, revisionId: 156285335 });
        assert.equal((await analyzer.check('<nowiki>«(</nowiki>')).balanced, true);
        const report = await analyzer.check('«\n\n»');
        assert.equal(report.issueCount, 2);
        assert.deepEqual(report.lines, [1, 3]);
        assert.equal((await analyzer.check('1) Первый\n2) Второй')).balanced, true);
        assert.equal((await analyzer.check('😀 «текст')).errors[0].index, 3);
    });

test('analyzer reports child CPU and peak RSS separately from the compact report',async t=>{
    const samples=[];
    const analyzer=await make(t,{onUsage:sample=>samples.push(sample)});
    const result=await analyzer.check('«text');
    assert.equal(result.issueCount,1);
    assert.equal('usage' in result,false);
    assert.equal(samples.length,2);
    assert.ok(samples[0].cpuMicros>0);
    assert.ok(samples[1].cpuMicros>=samples[0].cpuMicros);
    assert.ok(samples[1].peakRssBytes>=samples[0].peakRssBytes);
    await assert.rejects(analyzer.check('THROW'),{code:'ANALYZER_RUNTIME'});
    assert.equal(samples.length,3);
});
