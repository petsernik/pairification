// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { syncEngine, scan, maintain, timestampMs } = require('../src/jobs.cjs');
const { discoverDump, manifestForStorage } = require('../src/dumps.cjs');
const { loadConfig } = require('../src/config.cjs');
const fixture = require('./fixtures/dump-members.json');

const source = `
function check(text) {
    if (text === 'FAIL_CHECK') throw new Error('failure must never mean balanced');
    const clean = text.replace(/<nowiki>[\\s\\S]*?<\\/nowiki>/g, '');
    const broken = clean.includes('«') && !clean.includes('»');
    const index = Math.max(0, text.indexOf('«'));
    const error = broken ? {type:'unclosed',index,length:1,line:1,symbol:'«',expected:['»']} : null;
    return {balanced:!broken,error,errors:error?[error]:[],lines:error?[1]:[]};
}
module.exports = {version:'test detector',apiVersion:1,check};
`;
const engine = revision => ({ revision_id: revision, version: 'test detector', api_version: 1, source });
const clone = value => value === undefined ? undefined : structuredClone(value);

class MemoryRepository {
    constructor() {
        this.active = 100;
        this.engines = new Map([[100, engine(100)]]);
        this.states = new Map();
        this.budgets = [];
        this.commits = [];
        this.live = [];
        this.failures = [];
        this.rows = [];
        this.released = [];
        this.engineReads = [];
        this.deniedBudgets = new Set();
        this.scanRow = null;
        this.started = 0;
    }
    async state(key) { return clone(this.states.get(key) || null); }
    async setState(key, value) { this.states.set(key, clone(value)); }
    async engine(revision = this.active) { this.engineReads.push(revision); return clone(this.engines.get(revision) || null); }
    async activateEngine(value) {
        if (this.active > value.revisionId) { throw new Error('Refusing older analyzer activation'); }
        this.active = value.revisionId;
        this.engines.set(value.revisionId, {
            revision_id: value.revisionId, version: value.version, api_version: value.apiVersion,
            source: value.source, sha256: value.sha256
        });
    }
    async acquireLease(name) { return { name, owner: 'test-owner' }; }
    async renewLease() {}
    async releaseLease(lease) { this.released.push(lease.name); }
    async budget(name, amount, limit) {
        this.budgets.push({ name, amount, limit });
        return !this.deniedBudgets.has(name);
    }
    async latestScan() { return clone(this.scanRow); }
    async startScan(dump, revision) {
        this.started += 1;
        this.scanRow = {
            scan_id: 1, dump_date: dump.date, identity: dump.identity, engine_revision_id: revision,
            manifest: JSON.stringify(manifestForStorage(dump)),
            created_at: new Date().toISOString(), status: 'running',
            cursor_json: JSON.stringify({ fileIndex: 0, offset: 0, lastPageId: 0, pageIdOrdered: true }),
            stats_json: JSON.stringify({ pages: 0, issues: 0, skipped: 0, failed: 0, compressedBytes: 0 })
        };
        return clone(this.scanRow);
    }
    async rebaseScanManifest(scanId,dump) {
        assert.equal(this.scanRow.scan_id,scanId);
        assert.equal(this.scanRow.identity,dump.identity);
        assert.equal(this.scanRow.dump_date,dump.date);
        this.scanRow.manifest=JSON.stringify(manifestForStorage(dump));
    }
    async switchScanDump(scanId, rollover) {
        assert.equal(this.scanRow.scan_id,scanId);
        assert.equal(this.scanRow.identity,rollover.previousIdentity);
        const {dump,cursor,stats}=rollover;
        Object.assign(this.scanRow,{dump_date:dump.date,identity:dump.identity,manifest:JSON.stringify(manifestForStorage(dump)),cursor_json:JSON.stringify(cursor),stats_json:JSON.stringify(stats)});
        return clone(this.scanRow);
    }
    async commitScan(scanId, results, cursor, stats, done) {
        this.commits.push(clone({ scanId, results, cursor, stats, done }));
        this.scanRow.cursor_json = JSON.stringify(cursor);
        this.scanRow.stats_json = JSON.stringify(stats);
        this.scanRow.status = done ? 'completed' : 'running';
        if (this.afterCommit) { this.afterCommit(); }
    }
    async workList(limit) { return clone(this.rows.slice(0, limit)); }
    async liveResult(result, lease, generation) { this.live.push(clone({ result, lease, generation })); }
    async recheckFailed(pageId, attempts, generation) { this.failures.push({ pageId, attempts, generation }); }
}

function config(extra = {}) {
    return {
        ...loadConfig({}),
        // Unit fixtures do not consume upstream requests or a public dump.
        apiGapMs: 0, scanPagesPerSecond: 10000, readBytesPerSecond: 100000000,
        ...extra
    };
}

async function tinyDump(t, date = '20261101', options = {}) {
    const directory = options.root ? null : await fs.mkdtemp(path.join(os.tmpdir(), 'pairifier-jobs-test-'));
    if(directory) t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const root = options.root || path.join(directory, 'ruwiki');
    const dated = path.join(root, date);
    await fs.mkdir(dated, { recursive: true });
    const stem = `ruwiki-${date}-pages-articles-multistream`;
    const data = Buffer.concat((options.groups || ['group1', 'group2', 'group3']).map(name => Buffer.from(fixture[name], 'base64')));
    const index = Buffer.from(fixture[options.index || 'index'], 'base64');
    const dataName = `${stem}.xml.bz2`, indexName = `${stem}-index.txt.bz2`;
    await fs.writeFile(path.join(dated, dataName), data);
    await fs.writeFile(path.join(dated, indexName), index);
    await fs.writeFile(path.join(dated, 'dumpstatus.json'), JSON.stringify({ jobs: {
        articlesmultistreamdump: { status: 'done', files: {
            [dataName]: { size: data.length }, [indexName]: { size: index.length }
        } }
    } }));
    return { root, dump: await discoverDump(root,{date}) };
}

test('engine sync honors the refresh interval, including a previous failed candidate', async () => {
    const repository = new MemoryRepository();
    repository.states.set('engine_sync', { checkedAt: new Date().toISOString(), status: 'failed' });
    const wiki = { scriptMetadata: () => { throw new Error('must not reread'); } };
    assert.equal((await syncEngine(config(), repository, wiki, {})).revision_id, 100);
});

test('engine activation fetches the exact metadata revision and persists its SHA-256', async () => {
    const repository = new MemoryRepository();
    const fetched = [];
    const wiki = {
        scriptMetadata: async () => ({ revisionId: 200 }),
        scriptSource: async revision => { fetched.push(revision); return source; }
    };
    const result = await syncEngine(config(), repository, wiki, {});
    assert.deepEqual(fetched, [200]);
    assert.equal(result.revision_id, 200);
    assert.equal(result.sha256, createHash('sha256').update(source).digest('hex'));
    assert.equal(repository.states.get('engine_sync').status, 'activated');
});

test('unchanged revision does not redownload or reload the source', async () => {
    const repository = new MemoryRepository();
    const wiki = {
        scriptMetadata: async () => ({ revisionId: 100 }),
        scriptSource: () => { throw new Error('content must not be fetched'); }
    };
    assert.equal((await syncEngine(config(), repository, wiki, {})).revision_id, 100);
    assert.equal(repository.states.get('engine_sync').status, 'unchanged');
});

test('bad new source retains the last known good analyzer and records failure', async () => {
    const repository = new MemoryRepository();
    const wiki = {
        scriptMetadata: async () => ({ revisionId: 200 }),
        scriptSource: async () => 'module.exports = ;'
    };
    assert.equal((await syncEngine(config(), repository, wiki, {})).revision_id, 100);
    const state = repository.states.get('engine_sync');
    assert.equal(state.status, 'failed');
    assert.equal(state.retainedRevisionId, 100);
    assert.equal(repository.active, 100);
});

test('without a working analyzer, failed activation aborts and later attempts are throttled', async () => {
    const repository = new MemoryRepository();
    repository.engines.clear();
    let metadataCalls = 0;
    const wiki = {
        scriptMetadata: async () => { metadataCalls += 1; return { revisionId: 200 }; },
        scriptSource: async () => 'module.exports = ;'
    };
    await assert.rejects(syncEngine(config(), repository, wiki, {}), { code: 'ANALYZER_SYNTAX' });
    await assert.rejects(syncEngine(config(), repository, wiki, {}), /No validated analyzer/);
    assert.equal(metadataCalls, 1);
});

test('monthly new-pass guard runs before opening a dump or spending its daily allowance', async () => {
    const repository = new MemoryRepository();
    repository.scanRow = { status: 'completed', created_at: new Date().toISOString() };
    const result = await scan(config({ dumpsRoot: '/a/path/which/must/not/be/opened' }), repository);
    assert.equal(result.skipped, true);
    assert.equal(repository.budgets.length, 0);
    assert.equal(repository.engineReads.length, 0);
    assert.deepEqual(repository.released, ['scan']);
});

test('an old completed pass is not repeated when dump and analyzer did not change', async t => {
    const { root, dump } = await tinyDump(t);
    const repository = new MemoryRepository();
    repository.scanRow = {
        status: 'completed', created_at: new Date(Date.now() - 35 * 86400000).toISOString(),
        dump_date: dump.date, engine_revision_id: 100
    };
    assert.equal((await scan(config({ dumpsRoot: root }), repository)).skipped, true);
    assert.equal(repository.budgets.length, 0);
    assert.equal(repository.started, 0);
});

test('resumed pass keeps the pinned engine and cursor even if the active engine changes', async t => {
    const { root, dump } = await tinyDump(t);
    const repository = new MemoryRepository();
    await repository.startScan(dump, 100);
    repository.scanRow.cursor_json = JSON.stringify({ fileIndex: 0, offset: fixture.groupLengths[0] });
    const oldStats = JSON.parse(repository.scanRow.stats_json);
    Object.assign(oldStats, { pages: 50, issues: 10, skipped: 23 });
    repository.scanRow.stats_json = JSON.stringify(oldStats);
    repository.active = 200;
    repository.engines.set(200, engine(200));
    repository.afterCommit = () => {
        repository.active = 300;
        repository.engines.set(300, engine(300));
    };
    const result = await scan(config({ dumpsRoot: root, dumpDate: '20261201' }), repository);
    assert.equal(result.groups, 2);
    const results = repository.commits.flatMap(entry => entry.results);
    assert.deepEqual(results.map(row => row.pageId), [4, 5, 9, 10]);
    assert.ok(results.every(row => row.engineRevisionId === 100));
    assert.deepEqual(repository.engineReads, [100]);
    assert.equal(repository.scanRow.status, 'completed');
    const resumedStats = JSON.parse(repository.scanRow.stats_json);
    assert.equal(repository.started, 1);
    assert.equal(resumedStats.pages, 54);
    assert.equal(resumedStats.skippedDetails.unclassified, 23);
    assert.equal(resumedStats.skipped, Object.values(resumedStats.skippedDetails).reduce((a,b)=>a+b,0));
    assert.ok(resumedStats.skipped > 23);
    assert.deepEqual(repository.budgets, [{ name: 'dump_sessions', amount: 1, limit: 1 }]);
});

test('changed pinned dump identity fails before reading pages or spending daily budget', async t => {
    const { root, dump } = await tinyDump(t);
    const repository = new MemoryRepository();
    await repository.startScan(dump, 100);
    repository.scanRow.identity = 'different-manifest';
    await assert.rejects(scan(config({ dumpsRoot: root }), repository), /Stored dump manifest is inconsistent/);
    assert.equal(repository.commits.length, 0);
    assert.equal(repository.budgets.length, 0);
    assert.deepEqual(repository.released, ['scan']);
});

test('daily dump allowance is reserved before starting a scan or analyzer', async t => {
    const { root } = await tinyDump(t);
    const repository = new MemoryRepository();
    repository.deniedBudgets.add('dump_sessions');
    assert.equal((await scan(config({ dumpsRoot: root }), repository)).skipped, true);
    assert.equal(repository.started, 0);
    assert.equal(repository.commits.length, 0);
});

test('an individual detector failure is counted and never persisted as a clean result', async t => {
    const { root } = await tinyDump(t);
    const repository = new MemoryRepository();
    repository.engines.get(100).source = source.replace("text === 'FAIL_CHECK'", "text === 'Вкладка «да»'");
    await scan(config({ dumpsRoot: root }), repository);
    const results = repository.commits.flatMap(entry => entry.results);
    assert.equal(results.some(row => row.pageId === 4), false);
    assert.ok(results.some(row => row.pageId === 5));
    assert.equal(JSON.parse(repository.scanRow.stats_json).failed, 1);
});

function maintenanceRepository() {
    const repository = new MemoryRepository();
    repository.states.set('engine_sync', { checkedAt: new Date().toISOString(), status: 'unchanged' });
    repository.rows = [{ page_id: 10, title: 'Test', page_revision_id: 101, attempts: 0, queue_generation: 3 }];
    return repository;
}

test('maintenance reserves its page allowance before any upstream page request', async t => {
    const repository = maintenanceRepository();
    repository.deniedBudgets.add('rechecked_pages');
    let fetchCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => { fetchCalls += 1; throw new Error('unexpected fetch'); });
    const result = await maintain(config(), repository);
    assert.equal(result.checked, 0);
    assert.equal(fetchCalls, 0);
    assert.equal(repository.live.length, 0);
    assert.equal(repository.budgets[0].name, 'rechecked_pages');
});

test('exhausted API allowance postpones work without claiming the article is resolved', async t => {
    const repository = maintenanceRepository();
    repository.deniedBudgets.add('wiki_requests');
    let fetchCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => { fetchCalls += 1; throw new Error('unexpected fetch'); });
    const result = await maintain(config(), repository);
    assert.equal(result.failed, 1);
    assert.equal(fetchCalls, 0);
    assert.equal(repository.live.length, 0);
    assert.equal(repository.failures[0].pageId, 10);
    assert.equal(repository.failures[0].generation, 3);
});

test('maintenance checks the published revision and preserves queue generation on commit', async t => {
    const repository = maintenanceRepository();
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ query: { pages: [{
        pageid: 10, ns: 0, title: 'Test', contentmodel: 'wikitext',
        revisions: [{ revid: 150, slots: { main: { contentmodel: 'wikitext', content: '«исправлено»' } } }]
    }] } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const result = await maintain(config(), repository);
    assert.equal(result.resolved, 1);
    assert.equal(repository.live[0].result.pageRevisionId, 150);
    assert.equal(repository.live[0].result.engineRevisionId, 100);
    assert.equal(repository.live[0].result.origin, 'live');
    assert.equal(repository.live[0].generation, 3);
});

test('maintenance detector failure leaves the old database result intact', async t => {
    const repository = maintenanceRepository();
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ query: { pages: [{
        pageid: 10, ns: 0, title: 'Test', contentmodel: 'wikitext',
        revisions: [{ revid: 150, slots: { main: { contentmodel: 'wikitext', content: 'FAIL_CHECK' } } }]
    }] } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const result = await maintain(config(), repository);
    assert.equal(result.failed, 1);
    assert.equal(repository.live.length, 0);
    assert.equal(repository.failures.length, 1);
});

test('configuration enforces conservative minimum intervals and UTC database timestamps', () => {
    assert.equal(loadConfig({}).minScanDays, 30);
    assert.equal(loadConfig({}).engineRefreshHours, 24);
    assert.throws(() => loadConfig({ PAIRIFIER_MIN_SCAN_DAYS: '29' }));
    assert.throws(() => loadConfig({ PAIRIFIER_ENGINE_REFRESH_HOURS: '23' }));
    assert.throws(() => loadConfig({ PAIRIFIER_API_GAP_MS: '1000' }));
    assert.equal(timestampMs('2026-11-01 12:00:00'), Date.parse('2026-11-01T12:00:00Z'));
});


test('rollover after the old release disappears preserves the pass and seeks past a deleted boundary ID', async t => {
    const {root,dump}=await tinyDump(t);
    const repo=new MemoryRepository();
    const cfg=config({dumpsRoot:root,scanBytes:fixture.groupLengths[0]+fixture.groupLengths[1]});
    await scan(cfg,repo);
    assert.equal(repo.scanRow.status,'running');
    assert.equal(JSON.parse(repo.scanRow.cursor_json).lastPageId,9);
    assert.equal(JSON.parse(repo.scanRow.cursor_json).pageIdOrdered,true);
    const oldStats=JSON.parse(repo.scanRow.stats_json);
    const oldCreated=repo.scanRow.created_at;
    await tinyDump(t,'20261201',{root,groups:['group1','group3'],index:'rolloverGapIndex'});
    // New release alone is not a reason to switch yet.
    repo.deniedBudgets.add('dump_sessions');
    await scan(cfg,repo);
    assert.equal(repo.scanRow.dump_date,dump.date);
    repo.deniedBudgets.clear();
    await fs.rm(dump.directory,{recursive:true,force:true});
    repo.active=200; repo.engines.set(200,engine(200));
    const priorCommits=repo.commits.length;
    await scan(cfg,repo);
    assert.equal(repo.scanRow.scan_id,1);
    assert.equal(repo.scanRow.created_at,oldCreated);
    assert.equal(repo.scanRow.dump_date,'20261201');
    assert.equal(repo.scanRow.engine_revision_id,100);
    assert.equal(repo.scanRow.status,'completed');
    assert.deepEqual(repo.commits.slice(priorCommits).flatMap(x=>x.results.map(p=>p.pageId)),[10]);
    const stats=JSON.parse(repo.scanRow.stats_json);
    assert.equal(stats.rollovers,1);
    assert.equal(stats.firstDumpDate,'20261101');
    assert.equal(stats.pages,oldStats.pages+1);
    assert.equal(stats.lastRollover.seekPageId,9);
    assert.equal(stats.metrics.sessions,2);
    assert.equal(stats.metrics.totalReadBytes,stats.compressedBytes);
    assert.equal(stats.metrics.measuredReadBytes,stats.compressedBytes);
    assert.equal(stats.metrics.attemptedPages,stats.pages+stats.failed);
    assert.ok(stats.metrics.cpuSeconds>0);
    assert.ok(stats.metrics.peakMemoryBytes>0);
    assert.ok(stats.metrics.lastSession.analyzerCpuSeconds>0);
    assert.equal(stats.metrics.includesUnmeasuredHistory,false);
});

test('a missing pinned dump without a newer release leaves its cursor and daily budget untouched', async t => {
    const {root,dump}=await tinyDump(t);
    const repo=new MemoryRepository();
    await repo.startScan(dump,100);
    const old=clone(repo.scanRow);
    await fs.rm(dump.directory,{recursive:true,force:true});
    await assert.rejects(scan(config({dumpsRoot:root}),repo),{code:'NO_COMPLETED_DUMP'});
    assert.deepEqual(repo.scanRow,old);
    assert.equal(repo.budgets.length,0);
});

test('a changed but still present pinned file fails without switching or spending budget', async t => {
    const {root,dump}=await tinyDump(t);
    const repo=new MemoryRepository(); await repo.startScan(dump,100);
    await tinyDump(t,'20261201',{root});
    await fs.appendFile(dump.files[0].dataPath,'x');
    await assert.rejects(scan(config({dumpsRoot:root}),repo),{code:'DUMP_CHANGED'});
    assert.equal(repo.budgets.length,0);
    assert.equal(repo.scanRow.dump_date,dump.date);
});

test('unordered replacement index resets seek for a full replay on the next session', async t => {
    const {root,dump}=await tinyDump(t);
    const repo=new MemoryRepository(); await repo.startScan(dump,100);
    repo.scanRow.cursor_json=JSON.stringify({fileIndex:0,offset:fixture.groupLengths[0],lastPageId:8,pageIdOrdered:true});
    await tinyDump(t,'20261201',{root,groups:['group1','group3'],index:'rolloverUnorderedIndex'});
    await fs.rm(dump.directory,{recursive:true,force:true});
    const result=await scan(config({dumpsRoot:root}),repo);
    assert.equal(result.groups,0);
    assert.equal(repo.scanRow.status,'running');
    assert.deepEqual(JSON.parse(repo.scanRow.cursor_json),{fileIndex:0,offset:0,lastPageId:0,pageIdOrdered:true});
    assert.equal(JSON.parse(repo.scanRow.stats_json).rolloverRestarts,1);
});

test('immediate maintenance uses the accepted engine without syncing, shares budgets and releases with API cooldown',async t=>{
    const repository=maintenanceRepository();repository.states.delete('engine_sync');let options,cooldown;
    repository.workList=async(limit,opts)=>{options=opts;return repository.rows.slice(0,limit);};
    repository.releaseLease=async(lease,ms)=>{assert.equal(lease.name,'maintenance');cooldown=ms;};
    let fetches=0;
    t.mock.method(globalThis,'fetch',async url=>{fetches++;assert.equal(new URL(url).searchParams.get('pageids'),'10');return new Response(JSON.stringify({query:{pages:[{pageid:10,ns:0,title:'Test',contentmodel:'wikitext',revisions:[{revid:150,slots:{main:{contentmodel:'wikitext',content:'«исправлено»'}}}]}]}}));});
    const result=await maintain(config({apiGapMs:2000}),repository,{immediateOnly:true});
    assert.deepEqual(options,{immediateOnly:true});assert.equal(fetches,1);assert.equal(result.resolved,1);assert.equal(result.more,false);assert.ok(cooldown>0 && cooldown<=2000);assert.equal(repository.states.has('engine_sync'),false);assert.deepEqual(repository.budgets.map(x=>x.name),['rechecked_pages','wiki_requests']);
});
test('an immediate wake with no ready row never contacts MediaWiki or refreshes the engine',async t=>{
    const repository=maintenanceRepository();repository.rows=[];repository.states.delete('engine_sync');t.mock.method(globalThis,'fetch',async()=>{throw new Error('unexpected fetch');});
    const result=await maintain(config(),repository,{immediateOnly:true});assert.equal(result.checked,0);assert.equal(result.more,false);assert.deepEqual(repository.budgets,[]);assert.deepEqual(repository.engineReads,[]);
});


test('legacy absolute paths migrate at the same offset even when the daily budget is spent', async t => {
    const {root,dump}=await tinyDump(t);
    const repo=new MemoryRepository();
    await repo.startScan(dump,100);
    repo.scanRow.manifest=JSON.stringify(dump);
    repo.scanRow.cursor_json=JSON.stringify({fileIndex:0,offset:fixture.groupLengths[0],lastPageId:3,pageIdOrdered:true});
    const before=clone(repo.scanRow);
    const newParent=path.join(path.dirname(root),'renamed-project');
    await fs.mkdir(newParent);
    const newRoot=path.join(newParent,'ruwiki');
    await fs.rename(root,newRoot);
    // A newer release is available but must not replace a moved old release.
    await tinyDump(t,'20261201',{root:newRoot});
    repo.deniedBudgets.add('dump_sessions');
    assert.equal((await scan(config({dumpsRoot:newRoot}),repo)).skipped,true);
    assert.deepEqual({...repo.scanRow,manifest:before.manifest},before);
    assert.deepEqual(JSON.parse(repo.scanRow.manifest),manifestForStorage(dump));
    assert.equal(repo.commits.length,0);
    assert.deepEqual(repo.budgets,[{name:'dump_sessions',amount:1,limit:1}]);
});

test('a portable manifest resumes after moving the project without replaying old groups or changing release', async t => {
    const {root,dump}=await tinyDump(t);
    const repo=new MemoryRepository();
    await scan(config({dumpsRoot:root,scanBytes:fixture.groupLengths[0]}),repo);
    const before=clone(repo.scanRow);
    assert.equal(JSON.parse(before.cursor_json).offset,fixture.groupLengths[0]);
    const newParent=path.join(path.dirname(root),'renamed-project');
    await fs.mkdir(newParent);
    const newRoot=path.join(newParent,'ruwiki');
    await fs.rename(root,newRoot);
    await tinyDump(t,'20261201',{root:newRoot});
    const prior=repo.commits.length;
    await scan(config({dumpsRoot:newRoot}),repo);
    assert.equal(repo.scanRow.status,'completed');
    assert.equal(repo.scanRow.created_at,before.created_at);
    assert.equal(repo.scanRow.dump_date,dump.date);
    assert.equal(repo.scanRow.engine_revision_id,before.engine_revision_id);
    assert.equal(repo.scanRow.identity,before.identity);
    assert.deepEqual(repo.commits.slice(prior).flatMap(c=>c.results.map(p=>p.pageId)),[4,5,9,10]);
    assert.equal(JSON.parse(repo.scanRow.stats_json).rollovers || 0,0);
});
