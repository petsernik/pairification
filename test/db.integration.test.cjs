// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// Explicitly opt in to a LOCAL disposable MariaDB only. Never point this at
// Toolforge/production. Test databases use a generated name and are dropped.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const mariadb = require('mariadb');
const { Repository } = require('../src/db.cjs');
const { AccountService } = require('../src/accounts.cjs');

const socket = process.env.PF_TEST_MARIADB_SOCKET;
const enabled = Boolean(socket && process.env.PF_TEST_MARIADB_ALLOW_DDL === 'yes');

test('real MariaDB: transactions, monotonic results, generation fencing and budgets', { skip: !enabled }, async t => {
    assert.ok(path.isAbsolute(socket), 'Use an absolute private local socket path');
    const database = `pf_test__integration_${process.pid}_${Date.now()}`;
    const cfg = {
        db: { socketPath: socket, user: 'pf_test', password: 'local-integration-only', database },
        leaseSeconds: 120,
        maxQueue: 3
    };
    const repo = new Repository(cfg);
    t.after(async () => {
        const c = await mariadb.createConnection({ ...cfg.db, database: undefined });
        try { await c.query(`DROP DATABASE IF EXISTS \`${database}\``); } finally { await c.end(); }
    });
    await repo.initialize();

    const lease = await repo.acquireLease('test-maintenance');
    assert.ok(lease);
    const row = pageId => repo.connection(async c => (await c.query('SELECT * FROM pf_ru_pages WHERE page_id=?', [pageId]))[0]);
    const queued = pageId => repo.connection(async c => (await c.query('SELECT * FROM pf_ru_queue WHERE page_id=?', [pageId]))[0]);
    const save = (...items) => repo.transaction(c => repo.putResults(c, items));
    const concurrent = async work => {
        const outcomes = await Promise.allSettled(work);
        const failures = outcomes.filter(outcome => outcome.status === 'rejected');
        assert.equal(failures.length, 0, failures.map(failure => failure.reason?.message).join('\n'));
        return outcomes.map(outcome => outcome.value);
    };
    const result = (pageId, pageRevisionId, engineRevisionId = 1, status = 'pending', origin = 'dump') => ({
        pageId, title: `Тест ${pageId} 😀`, pageRevisionId, engineRevisionId,
        status, issueCount: status === 'pending' ? 1 : 0, lines: status === 'pending' ? [3] : [], origin
    });

    await t.test('batch stores candidates, skips previously unseen clean pages, and initialization preserves data', async () => {
        await save(result(10, 100), result(11, 101), result(12, 102, 1, 'resolved'));
        assert.equal((await row(10)).title, 'Тест 10 😀');
        assert.equal((await row(11)).page_revision_id, 101);
        assert.equal(await row(12), undefined);
        await repo.initialize();
        assert.equal((await row(10)).page_revision_id, 100);
    });

    await t.test('an old dump cannot undo a newer live correction', async () => {
        await save(result(10, 110, 1, 'resolved', 'live'));
        await save(result(10, 100));
        const actual = await row(10);
        assert.equal(actual.status, 'resolved');
        assert.equal(actual.page_revision_id, 110);
        assert.equal(actual.origin, 'live');
    });

    await t.test('migrates old credits and awards exactly one credit for each observed recurrence', async () => {
        const credits = pageId => repo.connection(c => c.query(
            'SELECT episode_revision_id,user_id,revision_id FROM pf_ru_credits WHERE page_id=? ORDER BY episode_revision_id', [pageId]));
        await save(result(707,7070),result(708,7080));
        await save({...result(707,7071,1,'resolved','live'),creditedUserId:7},result(708,7081,1,'unavailable','live'));
        // Recreate the 0.3.5 key and columns, with the original credited rows intact.
        await repo.connection(async c => {
            await c.query('ALTER TABLE pf_ru_credits DROP PRIMARY KEY, DROP COLUMN episode_revision_id, ADD PRIMARY KEY (page_id)');
            await c.query('ALTER TABLE pf_ru_pages DROP COLUMN credit_episode_revision_id');
        });
        await concurrent([repo.migrateCredits(), repo.migrateCredits()]);
        assert.deepEqual(await credits(10), [{episode_revision_id:0,user_id:null,revision_id:110}]);
        assert.deepEqual(await credits(707), [{episode_revision_id:0,user_id:7,revision_id:7071}]);
        assert.deepEqual(await credits(708), []);

        await save(result(707,7071,2));
        assert.deepEqual(await save(result(707,7071,3,'resolved')), new Set());
        await save(result(707,7072,3),result(708,7082,3));
        await save(result(707,7073,3));
        const fixed = {...result(707,7074,3,'resolved','live'),creditedUserId:8};
        const attempts = await concurrent([save(fixed), save(fixed)]);
        assert.equal(attempts.filter(attempt => attempt.has(707)).length,1);
        await save(result(707,7075,3,'resolved'));
        await repo.initialize();
        assert.deepEqual(await credits(707), [
            {episode_revision_id:0,user_id:7,revision_id:7071},
            {episode_revision_id:7072,user_id:8,revision_id:7074}
        ]);
        await repo.connection(c => c.query("INSERT INTO pf_ru_accounts(user_id,username,visible) VALUES (7,'First',1),(8,'Second',1)"));
        const accounts = new AccountService({...cfg,language:'ru'},repo);
        assert.deepEqual(await accounts.leaderboard(), {
            users:[{username:'First',fixed:1},{username:'Second',fixed:1}], anonymous:1, total:3
        });
    });

    await t.test('same text with a newer analyzer may find a new issue; older analyzer cannot overwrite it', async () => {
        await save(result(10, 110, 2));
        assert.equal((await row(10)).status, 'pending');
        await save(result(10, 120, 1, 'resolved', 'live'));
        assert.equal((await row(10)).engine_revision_id, 2);
        assert.equal((await row(10)).page_revision_id, 110);
    });

    await t.test('an unavailable live page is not resurrected by an equal-revision dump', async () => {
        await save(result(11, 101, 2, 'unavailable', 'live'));
        await save(result(11, 101, 3));
        assert.equal((await row(11)).status, 'unavailable');
    });

    await t.test('save notification arriving during check survives completion of the older check', async () => {
        assert.equal(await repo.enqueue(10), 'queued');
        const fetched = await queued(10);
        assert.equal(await repo.enqueue(10), 'queued');
        const newNotification = await queued(10);
        assert.equal(newNotification.generation, fetched.generation + 1);
        await repo.liveResult(result(10, 115, 2, 'resolved', 'live'), lease, fetched.generation);
        assert.equal((await queued(10)).generation, newNotification.generation);
        await repo.liveResult(result(10, 115, 2, 'resolved', 'live'), lease, newNotification.generation);
        assert.equal(await queued(10), undefined);
    });

    await t.test('failure backoff cannot postpone a newer save notification', async () => {
        await repo.enqueue(10);
        const fetched = await queued(10);
        await repo.enqueue(10);
        await repo.recheckFailed(10, 2, fetched.generation);
        const actual = await queued(10);
        assert.equal(actual.generation, fetched.generation + 1);
        assert.equal(actual.attempts, 0);
        const rows = await repo.connection(c => c.query('SELECT due_at<=UTC_TIMESTAMP() AS ready FROM pf_ru_queue WHERE page_id=10'));
        assert.equal(rows[0].ready, 1);
    });

    await t.test('expired job is fenced out after a successor acquires the lease', async () => {
        const first = await repo.acquireLease('scan-fence');
        assert.ok(first);
        assert.equal(await repo.acquireLease('scan-fence'), null);
        await repo.connection(c => c.query("UPDATE pf_leases SET expires_at=TIMESTAMPADD(SECOND,-1,UTC_TIMESTAMP()) WHERE lease_name='scan-fence'"));
        const successor = await repo.acquireLease('scan-fence');
        assert.ok(successor);
        await assert.rejects(repo.liveResult(result(10, 200, 2), first, 0), /lease expired/);
        assert.equal((await row(10)).page_revision_id, 115);
        await repo.releaseLease(first);
        assert.equal(await repo.acquireLease('scan-fence'), null);
        await repo.releaseLease(successor);
    });

    await t.test('several concurrent budget consumers cannot exceed their shared limit', async () => {
        const allocations = await concurrent(Array.from({ length: 12 }, () => repo.budget('concurrent', 1, 5, '2099-01-01')));
        assert.equal(allocations.filter(Boolean).length, 5);
        assert.equal(await repo.budgetUsed('concurrent', '2099-01-01'), 5);
    });

    await t.test('only one of simultaneous lease contenders owns the same job', async () => {
        const candidates = await concurrent(Array.from({ length: 8 }, () => repo.acquireLease('simultaneous')));
        const winners = candidates.filter(Boolean);
        assert.equal(winners.length, 1);
        await repo.releaseLease(winners[0]);
    });

    await t.test('maintenance cooldown blocks another worker until expiry; only immediate rows are selected', async () => {
        const first=await repo.acquireLease('maintenance');assert.ok(first);
        await repo.releaseLease(first,10000);
        assert.equal(await repo.acquireLease('maintenance'),null);
        await repo.connection(c=>c.query("UPDATE pf_leases SET expires_at=TIMESTAMPADD(SECOND,-1,UTC_TIMESTAMP()) WHERE lease_name='maintenance'"));
        const next=await repo.acquireLease('maintenance');assert.ok(next);
        await repo.releaseLease(first);assert.equal(await repo.acquireLease('maintenance'),null);
        await repo.releaseLease(next);
        await repo.connection(c=>c.query('DELETE FROM pf_ru_queue'));
        await save(result(80,800),result(81,801));
        await repo.enqueue(80,true);await repo.enqueue(81);
        // Even a due deferred row belongs to hourly, not HTTP-triggered work.
        await repo.connection(c=>c.query('UPDATE pf_ru_queue SET due_at=UTC_TIMESTAMP() WHERE page_id=80'));
        assert.deepEqual((await repo.workList(10,{immediateOnly:true})).map(x=>x.page_id),[81]);
        assert.ok((await repo.workList(10)).some(x=>x.page_id===80));
        await repo.connection(c=>c.query('DELETE FROM pf_ru_queue'));
    });

    await t.test('public queue capacity remains bounded with concurrent enqueue calls', async () => {
        await repo.connection(c => c.query('DELETE FROM pf_ru_queue'));
        await save(...Array.from({ length: 8 }, (_, i) => result(100 + i, 1000 + i)));
        const outcomes = await concurrent(Array.from({ length: 8 }, (_, i) => repo.enqueue(100 + i)));
        assert.equal(outcomes.filter(x => x === 'queued').length, cfg.maxQueue);
        assert.equal(outcomes.filter(x => x === 'full').length, 8 - cfg.maxQueue);
    });

    await t.test('stale scan completion rolls back page updates and does not advance checkpoint', async () => {
        const scanLease = await repo.acquireLease('scan-atomic');
        const scan = await repo.startScan({ date: '20990101', identity: 'a'.repeat(64), files: [] }, 2, scanLease);
        await repo.abandonScan(scanLease);
        await assert.rejects(repo.commitScan(scan.scan_id, [result(999, 999, 2)], { fileIndex: 1, offset: 123 }, { pages: 1 }, false, scanLease), /no longer active/);
        assert.equal(await row(999), undefined);
        assert.equal((await repo.latestScan()).status, 'abandoned');
        await repo.releaseLease(scanLease);
    });

    await t.test('same page ID on different languages is isolated; budgets are shared', async () => {
        const en = new Repository({...cfg,language:'en'});
        await en.initialize();
        await en.transaction(c => en.putResults(c,[{...result(10,900),title:'English article'}]));
        const enPage = await en.randomPage();
        assert.equal(enPage.page_id,10);
        assert.equal(enPage.title,'English article');
        assert.notEqual((await row(10)).title,enPage.title);
        assert.equal(await en.budgetUsed('concurrent','2099-01-01'),5);
        assert.equal(await en.budget('concurrent',1,5,'2099-01-01'),false);
    });

    await t.test('inclusive issue count bounds use the migrated index and exclude resolved candidates', async () => {
        // Simulate an installation predating the filter; initialization adds the index in place.
        await repo.connection(c=>c.query('ALTER TABLE pf_ru_pages DROP INDEX random_candidate_issues'));
        const before=(await row(10)).page_revision_id;
        await repo.initialize();await repo.initialize();
        assert.equal((await row(10)).page_revision_id,before);
        await save({...result(1200,1200),issueCount:15},{...result(1201,1201),issueCount:20});
        for(let i=0;i<10;i++){
            const selected=await repo.randomPage(15);
            assert.ok([1200,1201].includes(selected.page_id));assert.ok(selected.issue_count>=15);
            assert.equal(selected.status,'pending');
        }
        assert.equal((await repo.randomPage(20)).page_id,1201);
        assert.equal(await repo.randomPage(21),null);
        assert.equal((await repo.randomPage(15,19)).page_id,1200);
        assert.equal((await repo.randomPage(20,20)).page_id,1201);
        assert.equal(await repo.randomPage(16,19),null);
        for(let i=0;i<10;i++){const selected=await repo.randomPage(null,15);assert.ok(selected.issue_count<=15);assert.equal(selected.status,'pending');}
        await save(result(1201,1202,1,'resolved','live'));
        assert.equal(await repo.randomPage(20),null);
        assert.equal(await repo.randomPage(20,20),null);
    });

    await t.test('random selection never returns resolved or unavailable pages', async () => {
        for (let i = 0; i < 20; i++) assert.equal((await repo.randomPage()).status, 'pending');
    });
});
