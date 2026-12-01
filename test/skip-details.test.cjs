// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { emptySkipCounts, skippedDetails, recordSkipped } = require('../src/skip-details.cjs');
const { Repository } = require('../src/db.cjs');
const { loadConfig } = require('../src/config.cjs');

const sum = details => Object.values(details).reduce((a, b) => a + b, 0);

test('new passes start from zero and count every mutually exclusive parser skip', () => {
    const stats = { pages: 0, skipped: 0, failed: 0 };
    const counts = Object.fromEntries(Object.keys(emptySkipCounts()).map((k, i) => [k, i + 1]));
    recordSkipped(stats, counts);
    assert.deepEqual(stats.skippedDetails, { ...counts, unclassified: 0 });
    assert.equal(stats.skipped, sum(stats.skippedDetails));
    assert.equal(stats.failed, 0);
});

test('legacy pass preserves its accumulated counts and does not invent old reasons', () => {
    const stats = { pages: 2125990, issues: 169831, skipped: 1245678, failed: 2, compressedBytes: 6000000000, rollovers: 0 };
    const before = structuredClone(stats);
    assert.deepEqual(skippedDetails(stats), { ...emptySkipCounts(), unclassified: before.skipped });
    assert.deepEqual(stats, before); // reading status does not mutate a completed pass
    recordSkipped(stats, { namespace: 5, redirect: 10, tooLarge: 1 });
    const expected = { ...emptySkipCounts(), namespace: 5, redirect: 10, tooLarge: 1, unclassified: before.skipped };
    assert.deepEqual(stats.skippedDetails, expected);
    assert.equal(stats.skipped, before.skipped + 16);
    // Simulate a checkpoint, restart and dump rollover in the same logical pass.
    const resumed = JSON.parse(JSON.stringify(stats));
    resumed.rollovers++;
    recordSkipped(resumed, { namespace: 3, missingText: 1 });
    assert.deepEqual(resumed.skippedDetails, { ...expected, namespace: 8, missingText: 1 });
    assert.equal(resumed.skipped, sum(resumed.skippedDetails));
    for (const key of ['pages', 'issues', 'failed', 'compressedBytes']) assert.equal(resumed[key], before[key]);
});

test('unknown future reasons remain in the residual, and invalid totals are not fabricated', () => {
    const stats = { skipped: 5 };
    recordSkipped(stats, { futureReason: 1, redirect: 2 });
    assert.equal(stats.skipped, 8);
    assert.equal(stats.skippedDetails.unclassified, 6);
    assert.deepEqual(skippedDetails(stats), stats.skippedDetails);
    assert.equal(skippedDetails(null), null);
    assert.equal(skippedDetails({ skipped: -1 }), null);
    assert.equal(skippedDetails({ skipped: 0, skippedDetails: { redirect: 1 } }), null);
});

test('legacy completed and new checkpoints are exposed without writes or additional SQL', async () => {
    const repo = new Repository(loadConfig({}));
    for (const stats of [null, { skipped: 700000, pages: 2125990, metrics: { sessions: 3 } }, { skipped: 20, skippedDetails: { namespace: 12, redirect: 3, unclassified: 5 } }]) {
        const scan = stats && { scan_id: 1, status: 'completed', stats_json: JSON.stringify(stats), cursor_json: '{"fileIndex":1,"offset":0}', manifest: '{"files":[{"dataSize":500}]}' };
        const queries = [];
        repo.transaction = fn => fn({ query: async sql => {
            queries.push(sql);
            if (sql.includes('GROUP BY status')) return [{status:'pending',pages:169831}];
            if (sql.includes('AS pendingReady')) return [{pages:1,ready:0,pending:1,pendingReady:0}];
            if (sql.includes('FROM pf_ru_scans')) return scan ? [scan] : [];
            if (sql.includes('FROM pf_ru_state')) return [];
            throw new Error('Unexpected SQL: ' + sql);
        }});
        const result = await repo.status();
        assert.equal(queries.length,4);
        assert.ok(queries.every(sql => sql.startsWith('SELECT')));
        assert.deepEqual(result.skippedDetails, skippedDetails(stats));
        assert.equal(result.pages.pending,169831);
        assert.equal(result.queue,1);
        if (scan) {
            assert.equal(result.latestScan.stats_json, scan.stats_json);
            assert.equal(result.latestScan.cursor_json, scan.cursor_json);
            assert.equal(result.latestScan.status, 'completed');
        } else assert.equal(result.latestScan,null);
    }
});
