// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WikiClient, readJson, retryDelay } = require('../src/wiki.cjs');
const { loadConfig } = require('../src/config.cjs');

const EPOCH = Date.UTC(2026, 10, 21, 0, 0, 0);
const TITLE = 'User:Petsernik/pairifier-core.js';
const META_API = 'https://meta.wikimedia.org/w/api.php';
const RU_API = 'https://ru.wikipedia.org/w/api.php';
const config = {
  wikiApi: RU_API, scriptApi: META_API, scriptTitle: TITLE,
  contactUrl: 'https://meta.wikimedia.org/wiki/User:Petsernik',
  publicUrl: 'https://pairification.toolforge.org', apiDailyLimit: 300,
  apiGapMs: 2000, maxTextBytes: 2100000
};

function response(pages, options) { return new Response(JSON.stringify({ query: { pages } }), options); }
function published(overrides = {}) {
  return { pageid: 10, ns: 0, title: 'Статья', contentmodel: 'wikitext', lastrevid: 200,
    revisions: [{ revid: 200, timestamp: '2026-11-21T00:00:00Z', slots: { main: { contentmodel: 'wikitext', content: 'Текст «кавычка' } } }], ...overrides };
}

function harness(sequence = [], options = {}) {
  const state = { time: EPOCH, requests: [], sleeps: [], budgetCalls: [], granted: 0 };
  const repository = {
    async budget(name, amount, limit) {
      state.budgetCalls.push({ name, amount, limit });
      if (state.granted + amount > limit) return false;
      state.granted += amount;
      return true;
    }
  };
  const client = new WikiClient({ ...config, ...options }, repository, {
    now: () => state.time,
    sleepImpl: async (milliseconds) => { state.sleeps.push(milliseconds); state.time += milliseconds; },
    fetchImpl: async (url, fetchOptions) => {
      // Like real undici fetch, reject invalid non-ByteString HTTP headers.
      const headers = new Headers(fetchOptions.headers);
      state.requests.push({ url: new URL(url), time: state.time, options: fetchOptions, headers });
      const next = sequence.shift();
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return next(state);
      if (!next) throw new Error('Unexpected network request in fixture');
      return next;
    }
  });
  return { client, state, repository };
}

test('default configuration uses the exact Meta-Wiki script title and Russian Wikipedia for articles', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.scriptTitle, TITLE);
  assert.equal(cfg.scriptApi, META_API);
  assert.equal(cfg.wikiApi, RU_API);
  assert.equal(cfg.publicUrl, 'https://pairification.toolforge.org');
  assert.equal(loadConfig({PAIRIFIER_PUBLIC_URL: 'http://localhost:8000'}).publicUrl, 'http://localhost:8000');
});

test('requests have a valid identifying ASCII User-Agent, maxlag and serial gaps', async () => {
  const { client, state } = harness([response([]), response([])]);
  await client.query({ pageids: '10' });
  await client.query({ pageids: '11' });
  assert.equal(state.requests.length, 2);
  assert.equal(state.requests[1].time - state.requests[0].time, 2000);
  assert.ok(state.requests[0].headers.get('user-agent').startsWith(`PairifierToolforge/${require('../package.json').version} `));
  assert.match(state.requests[0].headers.get('user-agent'), /Petsernik/);
  assert.ok(state.requests[0].headers.get('user-agent').includes('https://pairification.toolforge.org'));
  assert.ok(/^[\x20-\x7e]+$/.test(state.requests[0].headers.get('user-agent')));
  assert.equal(state.requests[0].url.searchParams.get('maxlag'), '5');
  assert.equal(state.requests[0].url.searchParams.get('formatversion'), '2');
  assert.equal(state.requests[0].options.redirect, 'error');
  assert.equal(state.granted, 2);
});

test('a slow request increases the next delay to at least five seconds', async () => {
  const { client, state } = harness([
    (clock) => { clock.time += 1500; return response([]); }, response([])
  ]);
  await client.query({});
  await client.query({});
  assert.deepEqual(state.sleeps, [5000]);
  assert.equal(state.requests[1].time - state.requests[0].time, 6500);
});

test('HTTP 200 maxlag errors trigger bounded backoff and consume retry budget', async () => {
  const { client, state } = harness([
    new Response(JSON.stringify({ error: { code: 'maxlag', info: 'lag' } })), response([])
  ]);
  assert.deepEqual(await client.query({}), []);
  assert.deepEqual(state.sleeps, [5000]);
  assert.equal(state.granted, 2);
});

test('429 and 503 honor Retry-After seconds and HTTP dates using the injected clock', async () => {
  const { client, state } = harness([
    new Response('busy HTML', { status: 429, headers: { 'retry-after': '12' } }),
    new Response('busy HTML', { status: 503, headers: { 'retry-after': new Date(EPOCH + 26000).toUTCString() } }),
    response([])
  ]);
  await client.query({});
  assert.deepEqual(state.sleeps, [12000, 14000]);
  assert.equal(state.requests[2].time, EPOCH + 26000);
  assert.equal(state.granted, 3);
});

test('a long Retry-After is deferred instead of keeping a process idle', async () => {
  const { client, state } = harness([new Response('busy', { status: 503, headers: { 'retry-after': '120' } })]);
  await assert.rejects(client.query({}), { code: 'RETRY_LATER' });
  assert.equal(state.requests.length, 1);
  assert.deepEqual(state.sleeps, []);
});

test('daily network budget includes failed requests and retries', async () => {
  const { client, state } = harness([new Error('network down'), new Error('network down'), response([])], { apiDailyLimit: 2 });
  await assert.rejects(client.query({}), { code: 'DAILY_BUDGET' });
  assert.equal(state.requests.length, 2);
  assert.equal(state.granted, 2);
  assert.equal(state.budgetCalls.length, 3);
  assert.ok(state.budgetCalls.every((entry) => entry.name === 'wiki_requests' && entry.amount === 1 && entry.limit === 2));
});

test('three retryable failures stop without an unbounded retry loop', async () => {
  const { client, state } = harness(Array.from({ length: 3 }, () => new Response(JSON.stringify({ error: { code: 'maxlag' } }))));
  await assert.rejects(client.query({}), { code: 'RETRY_LATER' });
  assert.equal(state.requests.length, 3);
  assert.deepEqual(state.sleeps, [5000, 10000]);
});

test('concurrent requests through one WikiClient are rejected', async () => {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  const { client } = harness([async () => { await waiting; return response([]); }]);
  const first = client.query({});
  await assert.rejects(client.query({}), { code: 'CONCURRENT_REQUEST' });
  release();
  await first;
});

test('source metadata and content are fetched by canonical title and exact revision', async () => {
  const source = 'module.exports = { apiVersion: 1 };';
  const { client, state } = harness([
    response([{ pageid: 11673149, title: TITLE, revisions: [{ revid: 156285335, timestamp: '2026-11-20T10:54:50Z' }] }]),
    response([{ pageid: 11673149, title: TITLE, revisions: [{ revid: 156285335, slots: { main: { contentmodel: 'javascript', content: source } } }] }])
  ]);
  const metadata = await client.scriptMetadata();
  assert.equal(metadata.revisionId, 156285335);
  assert.equal(await client.scriptSource(metadata.revisionId), source);
  assert.equal(state.requests[0].url.searchParams.get('titles'), TITLE);
  assert.equal(state.requests[1].url.searchParams.get('revids'), '156285335');
  assert.equal(state.requests[1].url.searchParams.get('rvslots'), 'main');
  assert.equal(state.requests[1].url.searchParams.has('titles'), false);
  assert.equal(state.requests[0].url.origin + state.requests[0].url.pathname, META_API);
  assert.equal(state.requests[1].url.origin + state.requests[1].url.pathname, META_API);
  assert.equal(state.granted, 2);
});

test('source fetch refuses wrong title, wrong revision, and hidden source', async () => {
  for (const page of [
    { title: 'Участник:Другой/script.js', revisions: [{ revid: 100, slots: { main: { content: 'x' } } }] },
    { title: TITLE, revisions: [{ revid: 101, slots: { main: { content: 'x' } } }] },
    { title: TITLE, revisions: [{ revid: 100, slots: { main: { content: 'x', texthidden: true } } }] },
    { title: TITLE, revisions: [{ revid: 100, texthidden: true, slots: { main: { content: 'x' } } }] }
  ]) {
    const { client } = harness([response([page])]);
    await assert.rejects(client.scriptSource(100), { code: 'SCRIPT_UNAVAILABLE' });
  }
  const { client } = harness([response([{ title: TITLE, missing: true }])]);
  await assert.rejects(client.scriptMetadata(), { code: 'SCRIPT_MISSING' });
});

test('Meta analyzer and Russian article requests share the same pacing and budget', async () => {
  const fixture = {pageid:10,title:TITLE,revisions:[{revid:100}]};
  const {client,state} = harness([response([fixture]),response([published()])], {apiDailyLimit:2});
  await client.scriptMetadata();
  await client.page(10);
  assert.deepEqual(state.requests.map(r=>r.url.origin), [new URL(META_API).origin,new URL(RU_API).origin]);
  assert.equal(state.requests[1].time-state.requests[0].time,2000);
  await assert.rejects(client.scriptMetadata(), {code:'DAILY_BUDGET'});
  assert.equal(state.granted,2);
});

test('published-page reads retain exact IDs and allow valid empty wikitext', async () => {
  const page = published();
  page.revisions[0].slots.main.content = '';
  const { client, state } = harness([response([page])]);
  assert.deepEqual(await client.page(10), { pageId: 10, title: 'Статья', revisionId: 200, text: '', timestamp: '2026-11-21T00:00:00Z' });
  assert.equal(state.requests[0].url.origin + state.requests[0].url.pathname, RU_API);
  assert.equal(state.requests[0].url.searchParams.get('pageids'), '10');
  assert.equal(state.requests[0].url.searchParams.has('redirects'), false);
});

test('deleted, redirected, nonarticle and nonwikitext pages are ineligible', async () => {
  for (const [page, reason] of [
    [{ pageid: 10, missing: true }, 'missing'],
    [published({ redirect: true }), 'redirect'],
    [published({ ns: 1 }), 'namespace'],
    [published({ revisions: [{ revid: 200, slots: { main: { contentmodel: 'json', content: '{}' } } }] }), 'contentmodel']
  ]) {
    const { client } = harness([response([page])]);
    const result = await client.page(10);
    assert.equal(result.unavailable, true);
    assert.equal(result.reason, reason);
  }
});

test('hidden or unreadable text is a retryable operational failure, not a clean page', async () => {
  for (const changes of [
    { revisions: [] },
    { revisions: [{ revid: 200, slots: { main: { contentmodel: 'wikitext', texthidden: true } } }] },
    { revisions: [{ revid: 200, texthidden: true, slots: { main: { contentmodel: 'wikitext', content: '' } } }] }
  ]) {
    const { client } = harness([response([published(changes)])]);
    await assert.rejects(client.page(10), { code: 'TEXT_UNAVAILABLE' });
  }
  const { client } = harness([response([published({ pageid: 11 })])]);
  await assert.rejects(client.page(10), { code: 'WRONG_PAGE' });
});

test('text size is limited by UTF-8 bytes, not JavaScript characters', async () => {
  const page = published();
  page.revisions[0].slots.main.content = 'А'.repeat(6);
  const { client } = harness([response([page])], { maxTextBytes: 10 });
  await assert.rejects(client.page(10), { code: 'TEXT_TOO_LARGE' });
});

test('JSON response limits apply with and without Content-Length, and failures are not retried', async () => {
  await assert.rejects(readJson(new Response('{}', { headers: { 'content-length': '1000' } }), 100), { code: 'RESPONSE_TOO_LARGE' });
  await assert.rejects(readJson(new Response(JSON.stringify({ x: 'x'.repeat(1000) })), 100), { code: 'RESPONSE_TOO_LARGE' });
  await assert.rejects(readJson(new Response('not json'), 100), { code: 'BAD_JSON' });
  const { client, state } = harness([new Response(JSON.stringify({ x: 'x'.repeat(1000) }))]);
  await assert.rejects(client.query({}, { maxBytes: 100 }), { code: 'RESPONSE_TOO_LARGE' });
  assert.equal(state.requests.length, 1);
});

test('Retry-After helper parses seconds, HTTP dates and invalid values', () => {
  assert.equal(retryDelay('7', EPOCH), 7000);
  assert.equal(retryDelay(new Date(EPOCH + 9000).toUTCString(), EPOCH), 9000);
  assert.equal(retryDelay(new Date(EPOCH - 9000).toUTCString(), EPOCH), 0);
  assert.equal(retryDelay('invalid', EPOCH), 0);
  assert.equal(retryDelay(null, EPOCH), 0);
});

test('final Retry-After remains available for the next maintenance process',async()=>{
  const {client,state}=harness([new Response('busy',{status:503,headers:{'retry-after':'120'}})]);
  await assert.rejects(client.query({}),{code:'RETRY_LATER'});
  assert.equal(client.nextAllowed,EPOCH+120000);
  await assert.rejects(client.query({}),{code:'RETRY_LATER'});assert.equal(state.requests.length,1);
});
