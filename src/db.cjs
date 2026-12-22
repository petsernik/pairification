// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const schemaFor = require('./schema.cjs');
const { tablesFor } = require('./wikis.cjs');
const { shouldAccept } = require('./domain.cjs');
const { manifestForStorage } = require('./dumps.cjs');
const { dumpProgress } = require('./stats-progress.cjs');
const { emptySkipCounts, skippedDetails } = require('./skip-details.cjs');
const { DEFERRED_RECHECK_HOURS } = require('./config.cjs');

function json(value) { return JSON.stringify(value); }
function utcDay() { return new Date().toISOString().slice(0, 10); }

class Repository {
    constructor(config) {
        this.config = config;
        this.tables = tablesFor(config.language || 'ru');
        this.deferredRecheckHours = config.deferredRecheckHours ?? DEFERRED_RECHECK_HOURS;
    }

    async connection(fn, withoutDatabase = false) {
        const { db } = this.config;
        if (!db.user || !db.password || !db.database) {
            throw Object.assign(new Error('Set TOOL_TOOLSDB_USER and TOOL_TOOLSDB_PASSWORD'), {code:'TOOLSDB_CONFIG_MISSING'});
        }
        const mariadb = require('mariadb');
        const conn = await mariadb.createConnection({
            ...db, database: withoutDatabase ? undefined : db.database,
            connectTimeout: 10000, socketTimeout: 30000,
            bigIntAsNumber: true, insertIdAsNumber: true, checkNumberRange: true,
            dateStrings: true, timezone: 'Z', multipleStatements: false
        });
        try {
            await conn.query("SET time_zone = '+00:00'");
            return await fn(conn);
        } finally {
            try { await conn.end(); } catch { conn.destroy(); }
        }
    }

    async transaction(fn) {
        for(let attempt=0;attempt<3;attempt++) {
            try {
                return await this.connection(async conn => {
                    await conn.beginTransaction();
                    try {
                        const value = await fn(conn);
                        await conn.commit();
                        return value;
                    } catch (error) {
                        await conn.rollback().catch(() => {});
                        throw error;
                    }
                });
            } catch(error) {
                if(attempt===2 || !['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) throw error;
                // Only DB-only callbacks enter this helper. The connection is
                // already closed before a bounded retry of a rolled-back transaction.
                await sleep(25*(attempt+1));
            }
        }
    }

    async initialize() {
        const { db } = this.config;
        if (!db.database.startsWith(`${db.user}__`)) {
            throw new Error('Database name must start with the credential user and two underscores');
        }
        // Identifier is restricted by loadConfig; values elsewhere are parameters.
        await this.connection(c => c.query(`CREATE DATABASE IF NOT EXISTS \`${db.database}\` CHARACTER SET utf8mb4`), true);
        await this.connection(async c => { for (const statement of schemaFor(this.config.language || 'ru')) await c.query(statement); });
        await this.migrateCredits();
        // Import only pre-credit rows. Later resolved revisions must not add credits.
        await this.connection(c => c.query(`INSERT IGNORE INTO ${this.tables.credits}(page_id,user_id,revision_id)
            SELECT p.page_id,NULL,p.page_revision_id FROM ${this.tables.pages} p
            WHERE p.status='resolved' AND NOT EXISTS (
                SELECT 1 FROM ${this.tables.credits} cr WHERE cr.page_id=p.page_id
            )`));
    }

    async migrateCredits() {
        const { credits, pages } = this.tables;
        await this.connection(async c => {
            const migrated = async () => (await c.query(`SHOW INDEX FROM ${credits} WHERE Key_name='PRIMARY'`))
                .some(key => key.Column_name === 'episode_revision_id');
            if (await migrated()) return;
            const [lock] = await c.query('SELECT GET_LOCK(CONCAT(DATABASE(), ?), 20) AS acquired', [`:${credits}`]);
            // The connection owns the advisory lock and releases it when closed.
            if (Number(lock.acquired) !== 1) throw Object.assign(new Error('Timed out waiting for the correction credit migration'), {code:'CREDIT_MIGRATION_LOCK_TIMEOUT'});
            if (await migrated()) return;
            await c.query(`ALTER TABLE ${pages} ADD COLUMN IF NOT EXISTS credit_episode_revision_id BIGINT UNSIGNED NOT NULL DEFAULT 0`);
            await c.query(`ALTER TABLE ${credits}
                ADD COLUMN IF NOT EXISTS episode_revision_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
                DROP PRIMARY KEY, ADD PRIMARY KEY (page_id, episode_revision_id)`);
        });
    }

    async state(key) {
        return this.connection(async c => {
            const rows = await c.query(`SELECT value FROM ${this.tables.state} WHERE state_key=?`, [key]);
            return rows.length ? JSON.parse(rows[0].value) : null;
        });
    }

    async setState(key, value) {
        return this.connection(c => c.query(
            `INSERT INTO ${this.tables.state}(state_key,value) VALUES (?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)`,
            [key, json(value)]));
    }

    leaseDuration(name) {
        // Maintenance is renewed before each article. A crashed web worker
        // must not block the hourly fallback for two hours.
        return name === 'maintenance' ? Math.min(600, this.config.leaseSeconds) : this.config.leaseSeconds;
    }

    async acquireLease(name) {
        const owner = randomUUID();
        return this.transaction(async c => {
            await c.query('INSERT INTO pf_leases(lease_name,owner,expires_at) VALUES (?,?,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE lease_name=VALUES(lease_name)', [name, owner]);
            const rows = await c.query('SELECT owner,expires_at<=UTC_TIMESTAMP() AS expired FROM pf_leases WHERE lease_name=? FOR UPDATE', [name]);
            if (!rows[0].expired) return null;
            await c.query('UPDATE pf_leases SET owner=?,expires_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP()) WHERE lease_name=?',
                [owner, this.leaseDuration(name), name]);
            return { name, owner };
        });
    }

    async assertLease(c, lease, renew = true) {
        const rows = await c.query('SELECT owner,expires_at>UTC_TIMESTAMP() AS valid FROM pf_leases WHERE lease_name=? FOR UPDATE', [lease.name]);
        if (!rows.length || rows[0].owner !== lease.owner || !rows[0].valid) throw new Error('Job lease expired; refusing stale write');
        if (renew) await c.query('UPDATE pf_leases SET expires_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP()) WHERE lease_name=? AND owner=?',
            [this.leaseDuration(lease.name), lease.name, lease.owner]);
    }

    async renewLease(lease) { return this.transaction(c => this.assertLease(c, lease)); }

    async scanSessionActive() {
        return this.connection(async c => {
            const [row] = await c.query(`SELECT EXISTS(
                SELECT 1 FROM pf_leases
                WHERE lease_name = 'scan' AND expires_at > UTC_TIMESTAMP()
            ) AS active`);
            return Number(row.active) === 1;
        });
    }

    async releaseLease(lease, cooldownMs = 0) {
        // Keep a short expiry barrier between different maintenance processes.
        // Round upward because the lease timestamps have second precision.
        if (cooldownMs > 0) {
            const seconds = Math.ceil(cooldownMs / 1000) + 1;
            return this.connection(c => c.query('UPDATE pf_leases SET expires_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP()) WHERE lease_name=? AND owner=?',
                [seconds, lease.name, lease.owner]));
        }
        return this.connection(c => c.query('DELETE FROM pf_leases WHERE lease_name=? AND owner=?', [lease.name, lease.owner]));
    }

    async budget(name, amount, limit, period = utcDay()) {
        return this.transaction(async c => {
            await c.query('INSERT INTO pf_budgets(budget_name,period,used) VALUES (?,?,0) ON DUPLICATE KEY UPDATE budget_name=VALUES(budget_name)', [name, period]);
            const result = await c.query('UPDATE pf_budgets SET used=used+? WHERE budget_name=? AND period=? AND used+?<=?',
                [amount, name, period, amount, limit]);
            return result.affectedRows === 1;
        });
    }

    async budgetUsed(name, period = utcDay()) {
        return this.connection(async c => {
            const rows = await c.query('SELECT used FROM pf_budgets WHERE budget_name=? AND period=?', [name, period]);
            return rows.length ? rows[0].used : 0;
        });
    }

    async activateEngine(engine, lease) {
        return this.transaction(async c => {
            await this.assertLease(c, lease);
            const old = await c.query(`SELECT value FROM ${this.tables.state} WHERE state_key=? FOR UPDATE`, ['active_engine']);
            if (old.length && Number(JSON.parse(old[0].value)) > engine.revisionId) throw new Error('Refusing older analyzer activation');
            await c.query(`INSERT IGNORE INTO ${this.tables.engines}(revision_id,version,api_version,sha256,source) VALUES (?,?,?,?,?)`,
                [engine.revisionId, engine.version, engine.apiVersion, engine.sha256, engine.source]);
            await c.query(`INSERT INTO ${this.tables.state}(state_key,value) VALUES (?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)`,
                ['active_engine', json(engine.revisionId)]);
        });
    }

    async engine(revisionId) {
        return this.connection(async c => {
            if (revisionId === undefined) {
                const active = await c.query(`SELECT value FROM ${this.tables.state} WHERE state_key=?`, ['active_engine']);
                if (!active.length) return null;
                revisionId = JSON.parse(active[0].value);
            }
            const rows = await c.query(`SELECT * FROM ${this.tables.engines} WHERE revision_id=?`, [revisionId]);
            return rows[0] || null;
        });
    }

    async putResults(c, results) {
        const credited = new Set();
        if (!results.length) return credited;
        if (new Set(results.map(r=>r.pageId)).size !== results.length) throw new Error('Duplicate page IDs in one results batch');
        // Lock in increasing primary-key order to avoid deadlock with the rechecker.
        const sorted = [...results].sort((a,b) => a.pageId - b.pageId);
        const keys = sorted.map(r => r.pageId);
        const oldRows = await c.query(`SELECT * FROM ${this.tables.pages} WHERE page_id IN (${keys.map(() => '?').join(',')}) ORDER BY page_id FOR UPDATE`, keys);
        const previous = new Map(oldRows.map(r => [Number(r.page_id), r]));
        const inserts = [];
        const credits = [];
        for (const item of sorted) {
            const old = previous.get(item.pageId);
            // Store candidates and their later tombstones, not millions of clean pages.
            if (!old && item.status !== 'pending') continue;
            if (!shouldAccept(old, item)) continue;
            // Reanalysis of the same article revision keeps the existing episode.
            const episode = old?.status === 'resolved' && item.status === 'pending' &&
                Number(item.pageRevisionId) > Number(old.page_revision_id)
                ? item.pageRevisionId : old?.credit_episode_revision_id ?? 0;
            if (old?.status === 'pending' && item.status === 'resolved') {
                credits.push([item.pageId,episode,item.creditedUserId ?? null,item.pageRevisionId]);
            }
            inserts.push([
                item.pageId, item.title, item.pageRevisionId, item.engineRevisionId,
                item.status, item.issueCount, json(item.lines || []), item.origin,
                item.origin === 'live' ? 1 : 0, Math.random(), episode
            ]);
        }
        if (inserts.length) {
            await c.batch(`INSERT INTO ${this.tables.pages}
                (page_id,title,page_revision_id,engine_revision_id,status,issue_count,issue_lines,origin,checked_at,live_checked_at,random_key,credit_episode_revision_id)
                VALUES (?,?,?,?,?,?,?,?,UTC_TIMESTAMP(),IF(?=1,UTC_TIMESTAMP(),NULL),?,?)
                ON DUPLICATE KEY UPDATE title=VALUES(title),page_revision_id=VALUES(page_revision_id),
                engine_revision_id=VALUES(engine_revision_id),status=VALUES(status),issue_count=VALUES(issue_count),
                issue_lines=VALUES(issue_lines),origin=VALUES(origin),checked_at=VALUES(checked_at),
                live_checked_at=COALESCE(VALUES(live_checked_at),live_checked_at),
                credit_episode_revision_id=VALUES(credit_episode_revision_id)`, inserts);
        }
        for (const credit of credits) {
            const result = await c.query(`INSERT IGNORE INTO ${this.tables.credits}(page_id,episode_revision_id,user_id,revision_id) VALUES (?,?,?,?)`,credit);
            if (result.affectedRows === 1) credited.add(credit[0]);
        }
        return credited;
    }

    async liveResult(result, lease, queueGeneration = 0) {
        return this.transaction(async c => {
            await this.assertLease(c, lease);
            await this.putResults(c, [result]);
            // Do not swallow a save notification that arrived during our HTTP check.
            await c.query(`DELETE FROM ${this.tables.queue} WHERE page_id=? AND generation=?`, [result.pageId,queueGeneration]);
        });
    }

    async randomPage(issueCountAtLeast = null, issueCountAtMost = null) {
        for (const [name, value] of [['minimum', issueCountAtLeast], ['maximum', issueCountAtMost]]) {
            if (value !== null && (!Number.isInteger(value) || value < 1 || value > 0xffffffff)) {
                throw new RangeError(`Invalid ${name} issue count`);
            }
        }
        if (issueCountAtLeast !== null && issueCountAtMost !== null && issueCountAtLeast > issueCountAtMost) {
            throw new RangeError('Invalid issue count range');
        }
        return this.connection(async c => {
            const pivot = Math.random();
            let rows;
            if (issueCountAtLeast === null && issueCountAtMost === null) {
                rows = await c.query(`SELECT * FROM ${this.tables.pages} WHERE status='pending' AND random_key>=? ORDER BY random_key LIMIT 1`, [pivot]);
                if (!rows.length) rows = await c.query(`SELECT * FROM ${this.tables.pages} WHERE status='pending' ORDER BY random_key LIMIT 1`);
            } else {
                // The covering index filters candidates without fetching each full page row.
                // Scan the two disjoint ranges of the random-key ring at most once.
                const table = this.tables.pages;
                const conditions = [], bounds = [];
                if (issueCountAtLeast !== null) {conditions.push('issue_count>=?');bounds.push(issueCountAtLeast);}
                if (issueCountAtMost !== null) {conditions.push('issue_count<=?');bounds.push(issueCountAtMost);}
                const select = comparison => `SELECT p.* FROM ${table} AS p JOIN (SELECT page_id FROM ${table} FORCE INDEX (random_candidate_issues) WHERE status='pending' AND random_key${comparison}? AND ${conditions.join(' AND ')} ORDER BY random_key LIMIT 1) AS picked ON p.page_id=picked.page_id`;
                rows = await c.query(select('>='), [pivot, ...bounds]);
                if (!rows.length) rows = await c.query(select('<'), [pivot, ...bounds]);
            }
            if (!rows.length) return null;
            const state = await c.query(`SELECT value FROM ${this.tables.state} WHERE state_key=?`, ['active_engine']);
            return { ...rows[0], active_engine_revision_id: state.length ? JSON.parse(state[0].value) : null };
        });
    }

    async enqueue(pageId, deferred = false) {
        return this.transaction(async c => {
            // Serialize bounded public queue insertions with one tiny mutex row.
            await c.query(`INSERT INTO ${this.tables.state}(state_key,value) VALUES ('queue_mutex','0') ON DUPLICATE KEY UPDATE state_key=VALUES(state_key)`);
            await c.query(`SELECT value FROM ${this.tables.state} WHERE state_key='queue_mutex' FOR UPDATE`);
            const pages = await c.query(`SELECT page_id FROM ${this.tables.pages} WHERE page_id=? FOR UPDATE`, [pageId]);
            if (!pages.length) return 'missing';
            const existing = await c.query(`SELECT page_id FROM ${this.tables.queue} WHERE page_id=?`, [pageId]);
            if (existing.length) {
                if (deferred) return 'queued';
                await c.query(`UPDATE ${this.tables.queue} SET generation=generation+1,priority=0,due_at=UTC_TIMESTAMP() WHERE page_id=?`, [pageId]);
                return 'queued';
            }
            const counts = await c.query(`SELECT COUNT(*) AS n FROM ${this.tables.queue}`);
            if (counts[0].n >= this.config.maxQueue) return 'full';
            if (deferred) {
                await c.query(`INSERT INTO ${this.tables.queue}(page_id,priority,due_at) VALUES (?,1,TIMESTAMPADD(HOUR,?,UTC_TIMESTAMP()))`, [pageId,this.deferredRecheckHours]);
            } else {
                await c.query(`INSERT INTO ${this.tables.queue}(page_id,priority) VALUES (?,0)`, [pageId]);
            }
            await c.query(`UPDATE ${this.tables.pages} SET last_requested_at=UTC_TIMESTAMP() WHERE page_id=?`, [pageId]);
            return 'queued';
        });
    }

    async workList(limit, {immediateOnly = false} = {}) {
        return this.connection(async c => {
            const queued = await c.query(`SELECT p.*,q.attempts,q.generation AS queue_generation FROM ${this.tables.queue} q JOIN ${this.tables.pages} p USING(page_id)
                WHERE q.due_at<=UTC_TIMESTAMP()${immediateOnly ? ' AND q.priority=0' : ''} ORDER BY q.priority,q.due_at LIMIT ?`, [limit]);
            if (immediateOnly || queued.length >= limit) return queued;
            const stale = await c.query(`SELECT p.*,0 AS attempts,0 AS queue_generation FROM ${this.tables.pages} p LEFT JOIN ${this.tables.queue} q USING(page_id)
                WHERE p.status='pending' AND p.checked_at<TIMESTAMPADD(DAY,-7,UTC_TIMESTAMP()) AND q.page_id IS NULL
                ORDER BY p.checked_at LIMIT ?`, [limit-queued.length]);
            return [...queued, ...stale];
        });
    }

    async recheckFailed(pageId, attempts, queueGeneration = 0) {
        // Delay failure for 6h, then 12h, up to 7 days. Never call failure clean.
        const hours = Math.min(168, 6 * 2 ** Math.min(attempts, 5));
        return this.transaction(async c => {
            await c.query(`INSERT INTO ${this.tables.state}(state_key,value) VALUES ('queue_mutex','0') ON DUPLICATE KEY UPDATE state_key=VALUES(state_key)`);
            await c.query(`SELECT value FROM ${this.tables.state} WHERE state_key='queue_mutex' FOR UPDATE`);
            const existing=await c.query(`SELECT page_id FROM ${this.tables.queue} WHERE page_id=? FOR UPDATE`,[pageId]);
            if(!existing.length) {
                const count=await c.query(`SELECT COUNT(*) AS n FROM ${this.tables.queue}`);
                if(count[0].n>=this.config.maxQueue) return 'full';
            }
            await c.query(`INSERT INTO ${this.tables.queue}(page_id,attempts,priority,due_at) VALUES (?,?,1,TIMESTAMPADD(HOUR,?,UTC_TIMESTAMP()))
                ON DUPLICATE KEY UPDATE attempts=IF(generation<=?,VALUES(attempts),attempts),
                due_at=IF(generation<=?,VALUES(due_at),due_at)`, [pageId,attempts+1,hours,queueGeneration,queueGeneration]);
            return 'queued';
        });
    }

    async latestScan() {
        return this.connection(async c => (await c.query(`SELECT * FROM ${this.tables.scans} ORDER BY scan_id DESC LIMIT 1`))[0] || null);
    }

    async startScan(dump, engineRevisionId, lease) {
        return this.transaction(async c => {
            await this.assertLease(c, lease);
            const result = await c.query(`INSERT INTO ${this.tables.scans}(dump_date,identity,manifest,engine_revision_id,cursor_json,status,stats_json)
                VALUES (?,?,?,?,?,'running',?)`, [dump.date,dump.identity,json(manifestForStorage(dump)),engineRevisionId,json({fileIndex:0,offset:0,lastPageId:0,pageIdOrdered:true}),json({pages:0,issues:0,skipped:0,skippedDetails:{...emptySkipCounts(),unclassified:0},failed:0,compressedBytes:0,firstDumpDate:dump.date,rollovers:0})]);
            return (await c.query(`SELECT * FROM ${this.tables.scans} WHERE scan_id=?`, [result.insertId]))[0];
        });
    }

    async rebaseScanManifest(scanId, dump, lease) {
        return this.transaction(async c => {
            await this.assertLease(c, lease);
            const result = await c.query(`UPDATE ${this.tables.scans} SET manifest=?
                WHERE scan_id=? AND status='running' AND identity=? AND dump_date=?`,
                [json(manifestForStorage(dump)), scanId, dump.identity, dump.date]);
            if (result.affectedRows !== 1) throw new Error('Scan no longer active or pinned dump changed');
        });
    }

    async switchScanDump(scanId, rollover, lease) {
        return this.transaction(async c => {
            await this.assertLease(c, lease);
            const {dump,cursor,stats,previousIdentity}=rollover;
            const result=await c.query(`UPDATE ${this.tables.scans} SET dump_date=?,identity=?,manifest=?,cursor_json=?,stats_json=?
                WHERE scan_id=? AND status='running' AND identity=? AND dump_date<?`,
                [dump.date,dump.identity,json(manifestForStorage(dump)),json(cursor),json(stats),scanId,previousIdentity,dump.date]);
            if(result.affectedRows!==1) throw new Error('Scan no longer active or replacement is not newer');
            return (await c.query(`SELECT * FROM ${this.tables.scans} WHERE scan_id=?`,[scanId]))[0];
        });
    }

    async commitScan(scanId, results, cursor, stats, done, lease) {
        return this.transaction(async c => {
            await this.assertLease(c, lease);
            await this.putResults(c, results);
            const result = await c.query(`UPDATE ${this.tables.scans} SET cursor_json=?,stats_json=?,status=?,finished_at=IF(?=1,UTC_TIMESTAMP(),NULL)
                WHERE scan_id=? AND status='running'`, [json(cursor),json(stats),done?'completed':'running',done?1:0,scanId]);
            if (result.affectedRows !== 1) throw new Error('Scan no longer active');
        });
    }

    async abandonScan(lease) {
        return this.transaction(async c => {
            await this.assertLease(c, lease);
            return c.query(`UPDATE ${this.tables.scans} SET status='abandoned',finished_at=UTC_TIMESTAMP() WHERE status='running'`);
        });
    }

    async status() {
        // A consistent read snapshot: queue is a subset of pending candidates,
        // not a fourth mutually exclusive page state. Join only the bounded
        // queue, rather than joining every candidate on each dashboard refresh.
        return this.transaction(async c => {
            const counts = await c.query(`SELECT status,COUNT(*) AS pages FROM ${this.tables.pages} GROUP BY status`);
            const [queue] = await c.query(`SELECT COUNT(*) AS pages,
                COALESCE(SUM(q.due_at<=UTC_TIMESTAMP()),0) AS ready,
                COALESCE(SUM(p.status='pending'),0) AS pending,
                COALESCE(SUM(p.status='pending' AND q.due_at<=UTC_TIMESTAMP()),0) AS pendingReady
                FROM ${this.tables.queue} q LEFT JOIN ${this.tables.pages} p USING(page_id)`);
            const scans = await c.query(`SELECT scan_id,dump_date,engine_revision_id,cursor_json,status,stats_json,created_at,finished_at,manifest FROM ${this.tables.scans} ORDER BY scan_id DESC LIMIT 1`);
            const states = await c.query(`SELECT state_key,value FROM ${this.tables.state} WHERE state_key IN ('active_engine','engine_sync','last_maintenance')`);
            const scan = scans[0] || null;
            const progress = dumpProgress(scan);
            const scanStats = scan ? JSON.parse(scan.stats_json) : null;
            // Never expose stored filesystem paths or the dump manifest itself.
            const latestScan = scan ? Object.fromEntries(Object.entries(scan).filter(([key])=>key!=='manifest')) : null;
            return { pages: Object.fromEntries(counts.map(r => [r.status,r.pages])), queue: Number(queue.pages),
                queueDetails: {ready:Number(queue.ready),pending:Number(queue.pending),pendingReady:Number(queue.pendingReady)},
                deferredRecheckHours: this.deferredRecheckHours,
                latestScan, dumpProgress:progress, scanMetrics: scanStats?.metrics || null,
                skippedDetails: skippedDetails(scanStats),
                state: Object.fromEntries(states.map(r => [r.state_key,JSON.parse(r.value)])), generatedAt:new Date().toISOString() };
        });
    }
}

module.exports = { Repository, utcDay };
