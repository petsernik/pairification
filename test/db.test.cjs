// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mariadbModulePath = require.resolve('mariadb');
require('mariadb');
const { Repository } = require('../src/db.cjs');

function mockConnector(t, implementation) {
    // mariadb 3.5 exports non-configurable getters, so replace only this test
    // process's CommonJS cache entry; Repository requires the connector lazily.
    const cached = require.cache[mariadbModulePath];
    const original = cached.exports;
    const fn = t.mock.fn(implementation);
    cached.exports = { createConnection: fn };
    t.after(() => { cached.exports = original; });
    return fn;
}

function config() {
    return { db: { user: 'pf_test', password: 'local-unit-fixture', database: 'pf_test__unit' }, leaseSeconds: 60, maxQueue: 3 };
}

function fakeConnection(overrides = {}) {
    const events = [];
    return {
        events,
        query: async () => { events.push('query'); return []; },
        beginTransaction: async () => { events.push('begin'); },
        commit: async () => { events.push('commit'); },
        rollback: async () => { events.push('rollback'); },
        end: async () => { events.push('end'); },
        destroy: () => { events.push('destroy'); },
        ...overrides
    };
}

test('DB closes a real operation scope after returning a result', async t => {
    const conn = fakeConnection();
    mockConnector(t, async () => conn);
    const result = await new Repository(config()).connection(async () => 42);
    assert.equal(result, 42);
    assert.deepEqual(conn.events, ['query', 'end']);
});

test('scan session status reads the shared unexpired scan lease', async t => {
    let active = 1;
    const queries = [];
    const conn = fakeConnection({query: async sql => {
        queries.push(sql);
        return [{active}];
    }});
    mockConnector(t, async () => conn);
    const repo = new Repository(config());
    assert.equal(await repo.scanSessionActive(), true);
    active = 0;
    assert.equal(await repo.scanSessionActive(), false);
    assert.match(queries[1], /FROM pf_leases\s+WHERE lease_name = 'scan' AND expires_at > UTC_TIMESTAMP\(\)/);
    assert.deepEqual(conn.events, ['end', 'end']);
});

test('newer article revisions open a new credit episode while reanalysis and retries keep the old one', async () => {
    const repo = new Repository(config());
    const credits = new Map([['10:0',[10,0,7,100]]]);
    let page = {page_id:10,page_revision_id:100,engine_revision_id:1,status:'resolved',origin:'live',credit_episode_revision_id:0};
    const conn = {
        async query(sql, values) {
            if (sql.startsWith('SELECT *')) return [page];
            assert.match(sql,/^INSERT IGNORE INTO pf_ru_credits\(page_id,episode_revision_id,user_id,revision_id\)/);
            const key = `${values[0]}:${values[1]}`;
            if (credits.has(key)) return {affectedRows:0};
            credits.set(key,values);
            return {affectedRows:1};
        },
        async batch(sql, [[pageId,,revision,engine,status,,,origin,,,episode]]) {
            assert.match(sql,/credit_episode_revision_id=VALUES\(credit_episode_revision_id\)/);
            page = {page_id:pageId,page_revision_id:revision,engine_revision_id:engine,status,origin,credit_episode_revision_id:episode};
        }
    };
    const save = (pageRevisionId,engineRevisionId,status,creditedUserId) => repo.putResults(conn,[{
        pageId:10,title:'Example',pageRevisionId,engineRevisionId,status,issueCount:status==='pending'?1:0,
        origin:'dump',creditedUserId
    }]);
    await save(100,2,'pending');
    assert.equal(page.credit_episode_revision_id,0);
    assert.deepEqual(await save(100,3,'resolved'),new Set());
    await save(110,3,'pending');
    await save(111,3,'pending');
    assert.equal(page.credit_episode_revision_id,110);
    assert.deepEqual(await save(112,3,'resolved',8),new Set([10]));
    assert.deepEqual(await save(112,3,'resolved',9),new Set());
    await save(111,3,'pending');
    assert.deepEqual([...credits.values()],[[10,0,7,100],[10,110,8,112]]);
});

test('DB closes after query or callback failure, without an idle connection', async t => {
    const error = new Error('query failed');
    const conn = fakeConnection({ query: async () => { throw error; } });
    mockConnector(t, async () => conn);
    await assert.rejects(new Repository(config()).connection(async () => 'unreachable'), error);
    assert.deepEqual(conn.events, ['end']);
});

test('DB destroys a connection when graceful close itself fails', async t => {
    const conn = fakeConnection({ end: async () => { throw new Error('closed transport'); } });
    mockConnector(t, async () => conn);
    assert.equal(await new Repository(config()).connection(async () => 7), 7);
    assert.deepEqual(conn.events, ['query', 'destroy']);
});

test('transaction commits then closes on success', async t => {
    const conn = fakeConnection();
    mockConnector(t, async () => conn);
    assert.equal(await new Repository(config()).transaction(async () => 'saved'), 'saved');
    assert.deepEqual(conn.events, ['query', 'begin', 'commit', 'end']);
});

test('transaction rolls back and preserves original error even if rollback fails', async t => {
    const original = new Error('failed batch');
    const conn = fakeConnection({ rollback: async () => { conn.events.push('rollback'); throw new Error('rollback transport'); } });
    mockConnector(t, async () => conn);
    await assert.rejects(new Repository(config()).transaction(async () => { throw original; }), original);
    assert.deepEqual(conn.events, ['query', 'begin', 'rollback', 'end']);
});

test('commit error triggers rollback and closure', async t => {
    const original = new Error('commit failed');
    const conn = fakeConnection({ commit: async () => { conn.events.push('commit'); throw original; } });
    mockConnector(t, async () => conn);
    await assert.rejects(new Repository(config()).transaction(async () => 1), original);
    assert.deepEqual(conn.events, ['query', 'begin', 'commit', 'rollback', 'end']);
});

test('missing credentials fail before a network connection is attempted', async t => {
    const connect = mockConnector(t, async () => { throw new Error('must not connect'); });
    const cfg = config();
    cfg.db.password = '';
    await assert.rejects(new Repository(cfg).connection(async () => {}), /TOOL_TOOLSDB/);
    assert.equal(connect.mock.callCount(), 0);
});

test('a deadlock is retried only after rollback and closing the failed connection', async t => {
    const first = fakeConnection();
    const second = fakeConnection();
    let attempt = 0;
    mockConnector(t, async () => {
        if (attempt++) {
            assert.deepEqual(first.events, ['query', 'begin', 'rollback', 'end']);
            return second;
        }
        return first;
    });
    const result = await new Repository(config()).transaction(async conn => {
        if (conn === first) throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });
        return 'saved after retry';
    });
    assert.equal(result, 'saved after retry');
    assert.deepEqual(second.events, ['query', 'begin', 'commit', 'end']);
});

test('lock timeout retries are bounded and all connections close', async t => {
    const connections = [];
    mockConnector(t, async () => { const conn = fakeConnection(); connections.push(conn); return conn; });
    const error = Object.assign(new Error('lock timeout'), { code: 'ER_LOCK_WAIT_TIMEOUT' });
    await assert.rejects(new Repository(config()).transaction(async () => { throw error; }), error);
    assert.equal(connections.length, 3);
    for (const conn of connections) assert.deepEqual(conn.events, ['query', 'begin', 'rollback', 'end']);
});

test('duplicate page IDs cannot overwrite newer results inside one batch', async () => {
    let touchedDatabase = false;
    const conn = { query: async () => { touchedDatabase = true; }, batch: async () => { touchedDatabase = true; } };
    await assert.rejects(new Repository(config()).putResults(conn, [
        { pageId: 10, pageRevisionId: 200 }, { pageId: 10, pageRevisionId: 100 }
    ]), /Duplicate page IDs/);
    assert.equal(touchedDatabase, false);
});

test('internal failure retries cannot grow a full public queue', async () => {
    const repo=new Repository(config());
    let inserted=false;
    const conn={query:async sql=>{
        if(sql.startsWith('SELECT page_id FROM pf_ru_queue')) return [];
        if(sql.startsWith('SELECT COUNT(*)')) return [{n:3}];
        if(sql.startsWith('INSERT INTO pf_ru_queue')) inserted=true;
        return [];
    }};
    repo.transaction=fn=>fn(conn);
    assert.equal(await repo.recheckFailed(100,0,0),'full');
    assert.equal(inserted,false);
});

test('backoff may update an existing item even when the queue is full', async () => {
    const repo=new Repository(config());
    let updates=0,params;
    const conn={query:async(sql,values)=>{
        if(sql.startsWith('SELECT page_id FROM pf_ru_queue')) return [{page_id:100}];
        if(sql.startsWith('SELECT COUNT(*)')) throw new Error('existing row needs no extra capacity');
        if(sql.startsWith('INSERT INTO pf_ru_queue')) {updates++;params=values;}
        return [];
    }};
    repo.transaction=fn=>fn(conn);
    assert.equal(await repo.recheckFailed(100,2,7),'queued');
    assert.equal(updates,1);
    assert.deepEqual(params,[100,3,24,7,7]);
});
