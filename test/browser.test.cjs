// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// A browser API test harness, not a production execution sandbox.
const source = fs.readFileSync(path.join(__dirname, '../browser/paroficator-toolforge.js'), 'utf8');
const KEY = 'petsernik.paroficator.toolforge.assignments.v2.ru';
const assignment = overrides => ({
    pageId: 10, baseRevisionId: 100, token: 'a'.repeat(64),
    assignedAt: Date.now(), attempts: 0, lastAttemptAt: 0, ...overrides
});

async function flush() {
    for (let i = 0; i < 5; i += 1) { await new Promise(setImmediate); }
}

async function browser(options = {}) {
    const storage = new Map();
    if (options.pending !== false) {
        storage.set(KEY, JSON.stringify(options.assignments || [assignment()]));
    }
    const config = {
        wgIsArticle: true, wgArticleId: 10, wgRevisionId: 101,
        wgCurRevisionId: 101, wgAction: 'view', ...options.config
    };
    const calls = [], notifications = [], hooks = new Map(), clicks = [];
    const location = {
        origin: 'https://ru.wikipedia.org',
        href: options.href || 'https://ru.wikipedia.org/wiki/Test',
        assign: url => calls.push({ navigation: url })
    };
    const sessionStorage = {
        getItem(key) {
            if (options.blockStorage) { throw new Error('blocked'); }
            return storage.get(key) || null;
        },
        setItem(key, value) {
            if (options.blockStorage) { throw new Error('blocked'); }
            storage.set(key, value);
        }
    };
    const document = {
        readyState: 'complete',
        getElementById: () => options.editBox ? {} : null,
        createElement: () => ({ appendChild() {} }),
        createTextNode: text => ({ textContent: text })
    };
    const mw = {
        config: { get: key => config[key] },
        util: { addPortletLink: () => ({ addEventListener: (name, fn) => clicks.push(fn) }) },
        hook: name => ({ add: fn => hooks.set(name, fn) }),
        loader: { using: () => Promise.resolve() },
        notify: (message, notifyOptions) => notifications.push({ message, notifyOptions })
    };
    const root = {
        location, document, mw, sessionStorage, setTimeout, clearTimeout,
        async fetch(url, init) {
            calls.push({ url, init });
            if (options.networkError) { throw new Error('offline'); }
            const status = options.status || 202;
            return {
                ok: status >= 200 && status < 300,
                status,
                json: async () => options.data || {
                    title: 'Test', pageId: 10, revisionId: 100,
                    token: 'a'.repeat(64), editUrl: 'https://untrusted.example/'
                }
            };
        }
    };
    vm.runInNewContext(source, { window: root, URL, AbortController }, { filename: 'paroficator-toolforge.js' });
    await flush();
    return { storage, calls, notifications, hooks, clicks, config };
}

test('a newer currently published revision queues a check and removes its assignment after 202', async () => {
    const b = await browser();
    assert.equal(b.calls.length, 1);
    assert.equal(b.calls[0].init.method, 'POST');
    assert.equal(b.calls[0].url, 'https://pairification.toolforge.org/wikipedia/ru/recheckPage');
    assert.equal(b.calls[0].init.credentials, 'omit');
    assert.deepEqual(JSON.parse(b.calls[0].init.body), {
        pageId: 10, token: 'a'.repeat(64), observedRevisionId: 101
    });
    assert.deepEqual(JSON.parse(b.storage.get(KEY)), []);
});

test('edit mode, preview, old revision and diffs do not report a publication', async () => {
    for (const options of [
        { config: { wgAction: 'edit' }, editBox: true },
        { href: 'https://ru.wikipedia.org/w/index.php?action=submit' },
        { href: 'https://ru.wikipedia.org/w/index.php?oldid=101' },
        { href: 'https://ru.wikipedia.org/w/index.php?diff=101' },
        { config: { wgIsArticle: false } }
    ]) {
        assert.equal((await browser(options)).calls.length, 0);
    }
});

test('an unchanged, noncurrent or different page revision is not enough', async () => {
    for (const config of [
        { wgRevisionId: 100, wgCurRevisionId: 100 },
        { wgRevisionId: 101, wgCurRevisionId: 102 },
        { wgArticleId: 20 }
    ]) {
        assert.equal((await browser({ config })).calls.length, 0);
    }
});

test('failed delivery retains the assignment and cannot immediately retry', async () => {
    const b = await browser({ status: 503 });
    assert.equal(b.calls.length, 1);
    const saved = JSON.parse(b.storage.get(KEY))[0];
    assert.equal(saved.attempts, 1);
    assert.ok(saved.lastAttemptAt > 0);
    b.hooks.get('postEdit')();
    await flush();
    assert.equal(b.calls.length, 1);
});

test('automatic retries stop at six and expired assignments are discarded', async () => {
    const b = await browser({ assignments: [assignment({ attempts: 6 })] });
    assert.equal(b.calls.length, 0);
    const expired = await browser({ assignments: [assignment({ assignedAt: Date.now() - 8 * 86400000 })] });
    assert.equal(expired.calls.length, 0);
    assert.deepEqual(JSON.parse(expired.storage.get(KEY)), []);
});

test('GET selection derives its edit URL locally, ignoring an external API URL', async () => {
    const b = await browser({ pending: false, status: 200 });
    await b.clicks[0]({ preventDefault() {} });
    await flush();
    assert.equal(b.calls[0].init.method, 'GET');
    assert.equal(b.calls[0].url, 'https://pairification.toolforge.org/wikipedia/ru/randomPageName');
    assert.equal(b.calls[1].navigation, 'https://ru.wikipedia.org/wiki/Test?edit-with-pairifier');
    assert.equal(JSON.parse(b.storage.get(KEY))[0].baseRevisionId, 100);
});

test('unavailable session storage offers a manual link instead of promising automatic recheck', async () => {
    const b = await browser({ pending: false, blockStorage: true, status: 200 });
    await b.clicks[0]({ preventDefault() {} });
    await flush();
    assert.equal(b.calls.length, 1);
    assert.ok(b.notifications.length > 0);
    assert.equal(b.notifications.at(-1).notifyOptions.autoHide, false);
});

test('confirmed AJAX postEdit uses updated MediaWiki revision metadata', async () => {
    const b = await browser({
        config: { wgAction: 'edit', wgRevisionId: 100, wgCurRevisionId: 100 }, editBox: true
    });
    assert.equal(b.calls.length, 0);
    b.config.wgRevisionId = 102;
    b.config.wgCurRevisionId = 102;
    b.hooks.get('postEdit')();
    await flush();
    assert.equal(b.calls.length, 1);
    assert.equal(JSON.parse(b.calls[0].init.body).observedRevisionId, 102);
});

test('assignment storage remains bounded and server availability errors do not navigate', async () => {
    const b = await browser({
        config: { wgArticleId: 999 },
        assignments: Array.from({ length: 25 }, (_, i) => assignment({ pageId: i + 1 }))
    });
    assert.equal(JSON.parse(b.storage.get(KEY)).length, 20);
    for (const status of [404, 429, 503]) {
        const failed = await browser({ pending: false, status });
        await failed.clicks[0]({ preventDefault() {} });
        await flush();
        assert.equal(failed.calls.length, 1);
        assert.equal(typeof failed.notifications.at(-1).message, 'string');
    }
});

test('optional wiki add-on reports successful publication in English with English MediaWiki UI',async()=>{
    const b=await browser({config:{wgUserLanguage:'en'}});
    assert.match(b.notifications[0].message,/The article is queued for rechecking/);
    assert.equal(b.calls[0].url,'https://pairification.toolforge.org/wikipedia/ru/recheckPage');
});
