// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const { createServer } = require('../src/server.cjs');
const { signToken, verifyToken, verifyTokenClaims } = require('../src/tokens.cjs');

const SECRET = 'test-only-secret-material-0123456789abcdef0123456789';
const config = { secret: SECRET, tokenTtlSeconds: 3600 };
const candidate = {
  page_id: 10, title: 'Пример статьи', page_revision_id: 200, issue_count: 2,
  engine_revision_id: 500, active_engine_revision_id: 501,
  checked_at: '2026-11-20 15:00:00', live_checked_at: null, origin: 'dump'
};

async function serve(t, overrides = {}, options = {}) {
  const calls = [];
  const methods = {
    state: async () => 501,
    randomPage: async () => ({ ...candidate }),
    enqueue: async () => 'queued',
    status: async () => ({ pages: { pending: 1 }, queue: 0 }),
    ...overrides
  };
  const repository = Object.fromEntries(Object.entries(methods).map(([name, implementation]) => [name, async (...args) => {
    calls.push({ name, args });
    return implementation(...args);
  }]));
  const server = createServer(config, new Map([['ru',repository]]), options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { server, base, calls };
}

async function jsonRequest(base, pathname, options = {}) {
  const response = await fetch(base + pathname, options);
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

const postOptions = (body, headers = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

function rawRequest(server, path, { body, headers = {}, chunked = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path,
      method: body === undefined ? 'GET' : 'POST', headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')), headers: response.headers }));
      response.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('Local fixture request timed out')));
    if (chunked) { req.write(body.slice(0, 20)); req.end(body.slice(20)); }
    else req.end(body);
  });
}

test('HMAC tickets are page-bound, expire exactly at deadline, and reject tampering', () => {
  const now = Date.UTC(2026, 10, 21);
  const token = signToken(10, 200, SECRET, 60, now);
  assert.deepEqual(verifyToken(token, 10, SECRET, now), { pageId: 10, revisionId: 200, expiresAt: Math.floor(now / 1000) + 60 });
  assert.ok(verifyToken(token, 10, SECRET, now + 59999));
  assert.equal(verifyToken(token, 10, SECRET, now + 60000), null);
  assert.equal(verifyToken(token, 11, SECRET, now), null);
  assert.equal(verifyToken(token, 10, SECRET + 'wrong', now), null);
  assert.equal(verifyToken(token.replace('.200.', '.201.'), 10, SECRET, now), null);
  const parts = token.split('.');
  parts[3] = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1);
  assert.equal(verifyToken(parts.join('.'), 10, SECRET, now), null);
  for (const malformed of [null, {}, '', 'x'.repeat(257), '10.200.nope.invalid']) assert.equal(verifyToken(malformed, 10, SECRET, now), null);
});

test('web service refuses a short signing secret', () => {
  assert.throws(() => createServer({ ...config, secret: 'short' }, {}), /32 bytes/);
});

test('random endpoint returns the documented JSON and ticket with exact article/analyzer revisions', async (t) => {
  const { base, calls } = await serve(t);
  const result = await jsonRequest(base, '/wikipedia/ru/randomPageName', { headers: { Origin: 'https://ru.wikipedia.org' } });
  assert.equal(result.status, 200);
  assert.equal(result.body.title, 'Пример статьи');
  assert.equal(result.body.pageId, 10);
  assert.equal(result.body.revisionId, 200);
  assert.equal(result.body.analyzerRevisionId, 500);
  assert.equal(result.body.activeAnalyzerRevisionId, 501);
  assert.equal(result.body.issueCount, 2);
  assert.equal(result.body.checkedAt, '2026-11-20T15:00:00Z');
  assert.equal(result.body.lastLiveCheckedAt, null);
  assert.equal(result.body.needsRecheck, true);
  assert.equal(result.body.source, 'dump');
  assert.equal(result.body.editUrl, 'https://ru.wikipedia.org/wiki/%D0%9F%D1%80%D0%B8%D0%BC%D0%B5%D1%80_%D1%81%D1%82%D0%B0%D1%82%D1%8C%D0%B8?edit-with-pairifier');
  assert.ok(verifyToken(result.body.token, 10, SECRET));
  assert.equal(result.headers.get('access-control-allow-origin'), 'https://ru.wikipedia.org');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls.map((call) => call.name), ['randomPage']); // No enqueue, write or wiki fetch in GET.
});

test('a candidate already checked live by the active analyzer reports its freshness', async (t) => {
  const { base } = await serve(t, { randomPage: async () => ({ ...candidate, origin: 'live', engine_revision_id: 501, live_checked_at: '2026-11-21 01:00:00' }) });
  const { body } = await jsonRequest(base, '/wikipedia/ru/randomPageName');
  assert.equal(body.needsRecheck, false);
  assert.equal(body.lastLiveCheckedAt, '2026-11-21T01:00:00Z');
});

test('empty initialized candidates are 404; uninitialized service is 503', async (t) => {
  const ready = await serve(t, { randomPage: async () => null });
  assert.deepEqual((await jsonRequest(ready.base, '/wikipedia/ru/randomPageName')).body, { error: 'NO_CANDIDATES' });
  assert.equal((await jsonRequest(ready.base, '/wikipedia/ru/randomPageName')).status, 404);
  const unready = await serve(t, { randomPage: async () => null, state: async () => null });
  const result = await jsonRequest(unready.base, '/wikipedia/ru/randomPageName');
  assert.equal(result.status, 503);
  assert.deepEqual(result.body, { error: 'NOT_INITIALIZED' });
});

test('a valid POST only queues the signed page; client revision does not declare it fixed', async (t) => {
  const { base, calls } = await serve(t);
  const result = await jsonRequest(base, '/wikipedia/ru/recheckPage', postOptions({
    pageId: 10, token: signToken(10, 200, SECRET, 3600), observedRevisionId: 999999999,
    balanced: true, status: 'resolved', wikitext: 'client data must not be analyzed'
  }, { Origin: 'https://ru.wikipedia.org' }));
  assert.equal(result.status, 202);
  assert.equal(result.body.status, 'queued');
  assert.equal(result.body.pageId, 10);
  assert.deepEqual(calls, [{ name: 'enqueue', args: [10] }]);
});

test('invalid, expired or wrong-page tickets cannot enqueue anything', async (t) => {
  const { base, calls } = await serve(t);
  for (const token of [undefined, 'invalid', signToken(11, 200, SECRET, 3600), signToken(10, 200, SECRET, 1, Date.now() - 5000)]) {
    const result = await jsonRequest(base, '/wikipedia/ru/recheckPage', postOptions({ pageId: 10, token }));
    assert.equal(result.status, 403);
    assert.equal(result.body.error, 'INVALID_TOKEN');
  }
  assert.deepEqual(calls, []);
});

test('POST validates object JSON, numeric IDs, media type and byte limits before database use', async (t) => {
  const { base, calls, server } = await serve(t);
  for (const body of [null, [], { pageId: '10' }, { pageId: 0 }, { pageId: 1.5 }, { pageId: 10, observedRevisionId: '200' }]) {
    assert.equal((await jsonRequest(base, '/wikipedia/ru/recheckPage', postOptions(body))).status, 400);
  }
  assert.equal((await jsonRequest(base, '/wikipedia/ru/recheckPage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' })).status, 400);
  assert.equal((await jsonRequest(base, '/wikipedia/ru/recheckPage', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await jsonRequest(base, '/wikipedia/ru/recheckPage', postOptions({ padding: 'x'.repeat(3000) }))).status, 413);
  const chunked = await rawRequest(server, '/wikipedia/ru/recheckPage', {
    body: JSON.stringify({ padding: 'x'.repeat(3000) }), chunked: true,
    headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' }
  });
  assert.equal(chunked.status, 413);
  assert.equal(chunked.body.error, 'BODY_TOO_LARGE');
  assert.deepEqual(calls, []);
});

test('queue full is 503 with retry delay and an absent indexed page is 404', async (t) => {
  for (const [queueResult, status, error] of [['full', 503, 'QUEUE_FULL'], ['missing', 404, 'PAGE_NOT_INDEXED']]) {
    const { base } = await serve(t, { enqueue: async () => queueResult });
    const result = await jsonRequest(base, '/wikipedia/ru/recheckPage', postOptions({ pageId: 10, token: signToken(10, 200, SECRET, 3600) }));
    assert.equal(result.status, status);
    assert.equal(result.body.error, error);
    if (queueResult === 'full') assert.equal(result.headers.get('retry-after'), '3600');
  }
});

test('CORS allows the Russian desktop/mobile wiki and rejects other POST origins', async (t) => {
  const { base, calls } = await serve(t);
  for (const origin of ['https://ru.wikipedia.org', 'https://ru.m.wikipedia.org']) {
    const options = await jsonRequest(base, '/wikipedia/ru/recheckPage', { method: 'OPTIONS', headers: { Origin: origin } });
    assert.equal(options.status, 204);
    assert.equal(options.headers.get('access-control-allow-origin'), origin);
    assert.match(options.headers.get('access-control-allow-methods'), /POST/);
    assert.equal(options.headers.get('access-control-allow-headers'), 'Content-Type');
  }
  const forbidden = await jsonRequest(base, '/wikipedia/ru/recheckPage', postOptions({ pageId: 10, token: signToken(10, 200, SECRET, 3600) }, { Origin: 'https://example.org' }));
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'ORIGIN_NOT_ALLOWED');
  assert.equal(forbidden.headers.get('access-control-allow-origin'), null);
  assert.equal((await jsonRequest(base, '/wikipedia/ru/recheckPage', { method: 'OPTIONS', headers: { Origin: 'https://example.org' } })).status, 403);
  assert.deepEqual(calls, []);
});

test('health check is cheap, readiness reflects initialized analyzer, stats are briefly cached', async (t) => {
  const { base, calls } = await serve(t);
  assert.equal((await jsonRequest(base, '/healthz')).status, 200);
  assert.deepEqual(calls, []);
  assert.equal((await jsonRequest(base, '/wikipedia/ru/readyz')).body.analyzerRevisionId, 501);
  assert.deepEqual((await jsonRequest(base, '/wikipedia/ru/stats')).body, { pages: { pending: 1 }, queue: 0 });
  await jsonRequest(base, '/wikipedia/ru/stats');
  assert.equal(calls.filter((call) => call.name === 'status').length, 1);
  const unready = await serve(t, { state: async () => null });
  assert.equal((await jsonRequest(unready.base, '/wikipedia/ru/readyz')).status, 503);
});

test('scan session status is current, read-only and fails closed on database errors', async t => {
  let active = true;
  const {base, calls} = await serve(t, {scanSessionActive: async () => active});
  const path = '/wikipedia/ru/scanSession';
  const first = await jsonRequest(base, path);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, {active: true});
  assert.equal(first.headers.get('cache-control'), 'no-store');
  active = false;
  assert.deepEqual((await jsonRequest(base, path)).body, {active: false});
  assert.deepEqual(calls.map(call => call.name), ['scanSessionActive', 'scanSessionActive']);
  const unavailable = await serve(t, {scanSessionActive: async () => {throw new Error('DB unavailable');}});
  assert.equal((await jsonRequest(unavailable.base, path)).status, 503);
});

test('leaderboard failures return a localized retry page for browsers and JSON for the API',async t=>{
  const {base}=await serve(t,{transaction:async()=>{throw new Error('DB unavailable');}});
  const path='/wikipedia/ru/leaderboard';
  for(const [ui,message] of [['ru','Лидерборд временно недоступен.'],['en','The leaderboard is temporarily unavailable.']]){
    const response=await fetch(`${base}${path}?ui=${ui}`,{headers:{Accept:'text/html'}});
    assert.equal(response.status,503);
    assert.equal(response.headers.get('retry-after'),'60');
    const html=await response.text();
    assert.ok(html.includes(message));
    assert.match(html,/data-account-i18n="leaderboardRetry"/);
    assert.doesNotMatch(html,/class="leaderboard-summary"/);
  }
  const api=await jsonRequest(base,path,{headers:{Accept:'application/json'}});
  assert.equal(api.status,503);
  assert.deepEqual(api.body,{error:'SERVICE_UNAVAILABLE'});
});

test('at most two requests can be waiting on database work', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { base, calls } = await serve(t, { randomPage: async () => { await gate; return { ...candidate }; } });
  const first = jsonRequest(base, '/wikipedia/ru/randomPageName');
  const second = jsonRequest(base, '/wikipedia/ru/randomPageName');
  for (let i = 0; calls.length < 2 && i < 100; i += 1) await tick();
  assert.equal(calls.length, 2);
  const busy = await jsonRequest(base, '/wikipedia/ru/randomPageName');
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get('retry-after'), '60');
  assert.equal(calls.length, 2);
  release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
});

test('request rate limit stops the sixty-first normal request without database work', async (t) => {
  const { base, calls } = await serve(t);
  for (let i = 0; i < 60; i += 1) assert.equal((await jsonRequest(base, '/')).status, 200);
  const limited = await jsonRequest(base, '/');
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error, 'RATE_LIMITED');
  const leaderboard=await fetch(`${base}/wikipedia/ru/leaderboard?ui=ru`,{headers:{Accept:'text/html'}});
  assert.equal(leaderboard.status,429);
  assert.match(await leaderboard.text(),/Слишком много запросов/);
  assert.deepEqual(calls, []);
  assert.equal((await jsonRequest(base, '/healthz')).status, 200);
});

test('bad request targets and unknown routes return errors without crashing the service', async (t) => {
  const { server, base, calls } = await serve(t);
  const invalid = await rawRequest(server, 'http://[');
  assert.equal(invalid.status, 400);
  assert.equal((await jsonRequest(base, '/unknown')).status, 404);
  assert.equal((await jsonRequest(base, '/wikipedia/ru/randomPageName', { method: 'DELETE' })).status, 404);
  assert.equal((await jsonRequest(base, '/healthz')).status, 200);
  assert.deepEqual(calls, []);
});

test('randomPage is an HTML launcher, never a same-tab redirect; safely encodes title and provides a new-tab fallback', async t => {
  const title = 'Тест " & <script> / #?';
  const { base, calls } = await serve(t, { randomPage: async () => ({ ...candidate, title }) });
  const response = await fetch(base + '/wikipedia/ru/randomPage', { redirect: 'manual' });
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/html/);
  assert.equal(response.headers.get('location'), null);
  assert.match(response.headers.get('content-security-policy'), /script-src 'nonce-[^']+'/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.ok(html.includes(`href="https://ru.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g,'_')).replace(/'/g,'&#39;')}?edit-with-pairifier"`));
  assert.ok(!html.includes(title));
  assert.match(html, /data-recheck="\/wikipedia\/ru\/recheckPage"/);
  assert.deepEqual(calls.map(call => call.name), ['randomPage']);

  // Execute the exact delivered launcher script with a minimal browser model.
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  const vm = require('node:vm');
  const url = `https://ru.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g,'_'))}?edit-with-pairifier`;
  for (const blocked of [true, false]) {
    const posted = [], navigated = [], handlers = {};
    const tab = { opener: {}, location: { replace: value => { assert.equal(tab.opener,null); navigated.push(value); } } };
    const link = { href: url, dataset: { token: 'test-token', recheck: '/wikipedia/ru/recheckPage' }, addEventListener: (name,fn) => { handlers[name]=fn; } };
    const message = {};
    vm.runInNewContext(script, {
      document: { getElementById: id => id==='article'?link:message },
      window: { open: (target,name) => { assert.equal(target,'about:blank'); assert.equal(name,'_blank'); return blocked?null:tab; } },
      fetch: async (path,opts) => { posted.push([path,JSON.parse(opts.body)]); return {ok:true}; }
    });
    assert.deepEqual(navigated, blocked?[]:[url]);
    assert.equal(posted.length, blocked?0:1);
    handlers.click(); // The actual HTML anchor handles the user's new-tab gesture.
    assert.deepEqual(posted,[['/wikipedia/ru/recheckPage',{token:'test-token',deferred:true}]]);
  }
});

test('new routes isolate languages, tokens, CORS and stats; disabled and old routes return 404', async t => {
  const calls=[];
  const repo=language=>({
    randomPage:async()=>({...candidate,title:language==='ru'?'Русская статья':'English article'}),
    state:async()=>501,
    status:async()=>({language}),
    enqueue:async(...args)=>{calls.push([language,...args]);return 'queued';}
  });
  const server=createServer({...config,languages:['ru','en'],publicUrl:'http://localhost:8000'},new Map([['ru',repo('ru')],['en',repo('en')]]));
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base=`http://127.0.0.1:${server.address().port}`;
  const ru=(await jsonRequest(base,'/wikipedia/ru/randomPageName')).body;
  const en=(await jsonRequest(base,'/wikipedia/en/randomPageName')).body;
  assert.equal(ru.wiki,'ruwiki'); assert.equal(en.wiki,'enwiki');
  assert.equal(en.editUrl,'https://en.wikipedia.org/wiki/English_article?edit-with-pairifier');
  assert.equal((await jsonRequest(base,'/wikipedia/en/recheckPage',postOptions({token:ru.token}))).status,403);
  assert.equal((await jsonRequest(base,'/wikipedia/en/recheckPage',postOptions({token:en.token},{Origin:'https://ru.wikipedia.org'}))).status,403);
  assert.equal((await jsonRequest(base,'/wikipedia/en/recheckPage',postOptions({token:en.token,deferred:true},{Origin:'http://localhost:8000'}))).status,202);
  assert.deepEqual(calls,[['en',10,true]]);
  assert.equal((await jsonRequest(base,'/wikipedia/ru/stats')).body.language,'ru');
  assert.equal((await jsonRequest(base,'/wikipedia/en/stats')).body.language,'en');
  for(const path of ['/wikipedia/randomPageName','/wikipedia/recheckPage','/stats','/readyz','/wikipedia/fr/randomPageName']) assert.equal((await jsonRequest(base,path)).status,404);
  const disabled=await serve(t);
  assert.equal((await jsonRequest(disabled.base,'/wikipedia/en/randomPageName')).status,404);
});


test('homepage offers AGPL or later and source links in HTML and preserves default JSON', async t => {
  const {base,calls}=await serve(t);
  const source='https://github.com/petsernik/pairification';
  const json=await jsonRequest(base,'/');
  assert.equal(json.body.version,'0.3.6');
  assert.equal(json.body.license,'AGPL-3.0-or-later');
  assert.equal(json.body.sourceUrl,source);
  assert.equal(json.headers.get('vary'),'Accept');
  const htmlResponse=await fetch(base+'/',{headers:{Accept:'text/html,application/xhtml+xml'}});
  assert.match(htmlResponse.headers.get('content-type'),/^text\/html/);
  assert.equal(htmlResponse.headers.get('vary'),'Accept');
  const html=await htmlResponse.text();
  assert.ok(html.includes(`href="${source}"`));
  assert.ok(html.includes('AGPL-3.0-or-later'));
  assert.ok(html.includes('href="/wikipedia/ru/randomPage?ui=en"'));
  assert.equal((await jsonRequest(base,'/',{headers:{Accept:'text/html;q=0,application/json'}})).body.sourceUrl,source);
  assert.equal((await jsonRequest(base,'/wikipedia/ru/')).body.license,'AGPL-3.0-or-later');
  assert.deepEqual(calls,[]);
  const launcher=await fetch(base+'/wikipedia/ru/randomPage');
  const launcherHtml=await launcher.text();
  assert.ok(launcherHtml.includes(`href="${source}"`));
  assert.match(launcherHtml,/<html lang="en">/);
});

test('random article launcher supports English independently of Wikipedia edition',async t=>{
  const {base,calls}=await serve(t);
  const response=await fetch(base+'/wikipedia/ru/randomPage?ui=en');
  const html=await response.text();
  assert.equal(response.status,200);assert.match(html,/<html lang="en">/);
  assert.match(html,/Random article with pairing errors/);assert.match(html,/Choose another article/);
  assert.match(html,/action="\/wikipedia\/ru\/randomPage" method="get"/);assert.match(html,/name="ui" value="en" data-ui-field/);assert.match(html,/https:\/\/ru\.wikipedia\.org\/wiki\//);
  assert.match(html,/data-recheck="\/wikipedia\/ru\/recheckPage"/);
  assert.deepEqual(calls.map(call=>call.name),['randomPage']);
});


test('public recheck requires the page-bound ticket from random selection, not a title or public check route', async t=>{
  const {base,calls}=await serve(t);
  const path='/wikipedia/ru/recheckPage';
  assert.equal((await jsonRequest(base,'/wikipedia/ru/checkPage',postOptions({title:candidate.title}))).status,404);
  assert.equal((await jsonRequest(base,path,postOptions({title:candidate.title}))).status,403);
  assert.equal((await jsonRequest(base,path,postOptions({pageId:10}))).status,403);
  assert.equal(calls.length,0);
  const selected=(await jsonRequest(base,'/wikipedia/ru/randomPageName')).body;
  assert.equal((await jsonRequest(base,path,postOptions({pageId:11,token:selected.token}))).status,403);
  assert.equal((await jsonRequest(base,path,postOptions({token:selected.token}))).status,202);
  assert.deepEqual(calls.map(call=>call.name),['randomPage','enqueue']);
});

test('successful immediate POST wakes the background worker without waiting; deferred and invalid requests do not',async t=>{
    let unblock,started;const began=new Promise(resolve=>started=resolve),waiting=new Promise(resolve=>unblock=resolve);const runs=[];
    const {base}=await serve(t,{}, {runImmediate:async(language,options)=>{runs.push({language,options});started();await waiting;return {checked:1};}});
    t.after(()=>unblock());
    const token=signToken(10,200,SECRET,60);
    const deferred=await jsonRequest(base,'/wikipedia/ru/recheckPage',postOptions({token,deferred:true}));assert.equal(deferred.status,202);
    const denied=await jsonRequest(base,'/wikipedia/ru/recheckPage',postOptions({pageId:11,token}));assert.equal(denied.status,403);assert.equal(runs.length,0);
    const accepted=await jsonRequest(base,'/wikipedia/ru/recheckPage',postOptions({token}));assert.equal(accepted.status,202);await began;
    assert.equal(runs.length,1);assert.equal(runs[0].language,'ru');assert.equal(runs[0].options.immediateOnly,true);unblock();
});


test('token-only recheck authenticates claims before using page identity; legacy clients still work', async t=>{
  const {base,calls}=await serve(t);
  const path='/wikipedia/ru/recheckPage';
  const token=signToken(10,200,SECRET,3600);
  for (const bad of [token.replace(/^10\./,'11.'),token.replace('.200.','.201.'),
      signToken(10,200,SECRET,3600,Date.now(),'en'),
      signToken(10,200,SECRET,1,Date.now()-5000),
      signToken(9999999999999999,200,SECRET,3600)]) {
    assert.equal((await jsonRequest(base,path,postOptions({token:bad}))).status,403);
  }
  assert.equal(verifyTokenClaims(token,SECRET).pageId,10);
  assert.equal((await jsonRequest(base,path,postOptions({token,pageId:11}))).status,403);
  assert.equal(calls.length,0);
  const queued=await jsonRequest(base,path,postOptions({token}));
  assert.equal(queued.status,202);assert.equal(queued.body.pageId,10);
  assert.equal((await jsonRequest(base,path,postOptions({token,pageId:10,observedRevisionId:201}))).status,202);
  assert.equal((await jsonRequest(base,path,postOptions({token,deferred:true}))).status,202);
  assert.deepEqual(calls,[{name:'enqueue',args:[10]},{name:'enqueue',args:[10]},{name:'enqueue',args:[10,true]}]);
});

test('dashboard HTML is bilingual, links home and shares the existing JSON snapshot', async t=>{
    const data={pages:{pending:100,resolved:25,unavailable:5},queue:12,queueDetails:{pending:10,ready:4,pendingReady:3},deferredRecheckHours:5,latestScan:{scan_id:7,dump_date:'20261101',engine_revision_id:501,status:'running',cursor_json:'{"fileIndex":0,"offset":250,"lastPageId":123}',stats_json:'{"pages":2000,"issues":130,"skipped":500,"failed":0,"rollovers":0}'},dumpProgress:{totalBytes:1000,positionBytes:250,percent:25,basis:'compressed_xml_bytes'},state:{active_engine:501},generatedAt:'2026-11-29T12:00:00Z'};
    const {base,calls}=await serve(t,{status:async()=>data});
    const en=await fetch(base+'/wikipedia/ru/stats',{headers:{Accept:'text/html'}});
    assert.equal(en.status,200);assert.match(en.headers.get('content-type'),/^text\/html/);
    assert.equal(en.headers.get('vary'),'Accept');
    const html=await en.text();assert.match(html,/Pairification statistics/);assert.match(html,/10%/);assert.match(html,/25%/);
    assert.match(html,/class="brand-link" data-launch="\/" href="\/\?ui=en"/);
    assert.match(html,/\/wikipedia\/ru\/stats\.json/);
    assert.match(html,/after 5 hours/);assert.match(html,/Total in queue<\/dt><dd>12<\/dd>/);
    assert.match(html,/donut-pending/);assert.match(html,/donut-resolved/);assert.match(html,/donut-unavailable/);assert.doesNotMatch(html,/donut-queue/);
    const ru=await (await fetch(base+'/wikipedia/ru/stats?ui=ru',{headers:{Accept:'text/html'}})).text();assert.match(ru,/Статистика парофикации/);assert.match(ru,/Проблемных статей в очереди/);assert.match(ru,/через 5 часов/);assert.match(ru,/href="\/\?ui=ru"/);
    assert.deepEqual((await jsonRequest(base,'/wikipedia/ru/stats')).body,data);
    assert.deepEqual((await jsonRequest(base,'/wikipedia/ru/stats.json',{headers:{Accept:'text/html'}})).body,data);
    assert.deepEqual(calls.map(c=>c.name),['status']);
    const home=await (await fetch(base+'/?ui=ru',{headers:{Accept:'text/html'}})).text();
    assert.match(home,/href="\/wikipedia\/ru\/stats\?ui=ru"/);
    assert.doesNotMatch(home,/href="\/wikipedia\/ru\/(?:randomPageName|readyz|stats\.json)"/);
    for(const file of ['stats.js','stats.css','page-ui.js'])assert.equal((await fetch(base+'/assets/'+file)).status,200);
});

test('dashboard escapes database strings and its inert JSON cannot be broken out of',async t=>{
    const injection='</script><script>alert(1)</script><img src=x onerror=alert(2)>';
    const {base}=await serve(t,{status:async()=>({pages:{pending:1},state:{engine_sync:{version:injection,error:injection}}})});
    const html=await (await fetch(base+'/wikipedia/ru/stats',{headers:{Accept:'text/html'}})).text();
    assert.ok(!html.includes(injection));assert.ok(!html.includes('<img src=x'));
    const payload=html.match(/<script id="stats-data" type="application\/json">(.*?)<\/script>/s)[1];
    assert.equal(JSON.parse(payload).data.state.engine_sync.version,injection);
});

test('formatted routes show a localized error page when no article or statistics is available',async t=>{
    const {base}=await serve(t,{randomPage:async()=>null,status:async()=>{throw Error('hidden internal DB detail');}});
    const request={headers:{Accept:'text/html'}};
    const random=await fetch(base+'/wikipedia/ru/randomPage?ui=ru',request);assert.equal(random.status,404);
    assert.match(await random.text(),/Пока нет доступных статей/);
    const stats=await fetch(base+'/wikipedia/ru/stats?ui=ru',request);assert.equal(stats.status,503);
    const html=await stats.text();assert.match(html,/Статистика временно недоступна/);assert.doesNotMatch(html,/hidden internal DB detail/);
    assert.equal((await jsonRequest(base,'/wikipedia/ru/stats.json')).status,503);
});

test('a stats read invalidated by recheck does not repopulate the stale cache',async t=>{
    let release,entered;
    const begin=new Promise(r=>entered=r),hold=new Promise(r=>release=r);let count=0;
    const {base}=await serve(t,{status:async()=>{if(++count===1){entered();await hold;return {queue:0};}return {queue:1};}});
    const pending=jsonRequest(base,'/wikipedia/ru/stats');await begin;
    const token=signToken(10,200,SECRET,3600);
    assert.equal((await jsonRequest(base,'/wikipedia/ru/recheckPage',postOptions({token,deferred:true}))).status,202);
    release();assert.equal((await pending).body.queue,0);
    assert.equal((await jsonRequest(base,'/wikipedia/ru/stats.json')).body.queue,1);assert.equal(count,2);
});


test('minimum issue count is passed to both random routes; form keeps the filter and UI language',async t=>{
    const {base,calls}=await serve(t,{randomPage:async minimum=>({...candidate,issue_count:minimum??2})});
    const json=await jsonRequest(base,'/wikipedia/ru/randomPageName?issueCountAtLeast=12');
    assert.equal(json.status,200);assert.equal(json.body.issueCount,12);
    assert.ok(verifyToken(json.body.token,10,SECRET));
    const page=await fetch(base+'/wikipedia/ru/randomPage?issueCountAtLeast=12&ui=ru',{headers:{Accept:'text/html'}});
    assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/form-action 'self'/);
    const html=await page.text();
    assert.match(html,/Минимальное количество нарушений/);
    assert.match(html,/name="issueCountAtLeast" min="1" max="4294967295" step="1" value="12"/);
    assert.match(html,/name="ui" value="ru" data-ui-field/);
    assert.match(html,/Нарушений при последней проверке<\/span>: <strong>12<\/strong>/);
    assert.match(html,/type="submit" data-i18n="randomAgain"/);
    const old=await jsonRequest(base,'/wikipedia/ru/randomPageName');assert.equal(old.body.issueCount,2);
    assert.deepEqual(calls,[{name:'randomPage',args:[12]},{name:'randomPage',args:[12]},{name:'randomPage',args:[]}]);
});

test('invalid minimum issue counts fail without any database work; valid maximum is accepted',async t=>{
    const {base,calls}=await serve(t,{randomPage:async minimum=>({...candidate,issue_count:minimum})});
    for(const value of ['0', '-1', '1.5', '1e2', 'NaN', '4294967296', '3&issueCountAtLeast=4', '1%20OR%201=1']) {
        const result=await jsonRequest(base+'/','wikipedia/ru/randomPageName?issueCountAtLeast='+value);
        assert.equal(result.status,400,value);
        assert.equal(result.body.error,'INVALID_ISSUE_COUNT_AT_LEAST');
    }
    const html=await fetch(base+'/wikipedia/ru/randomPage?issueCountAtLeast=-1&ui=ru',{headers:{Accept:'text/html'}});
    assert.equal(html.status,400);assert.match(await html.text(),/должно быть целым числом/);
    assert.deepEqual(calls,[]);
    assert.equal((await jsonRequest(base,'/wikipedia/ru/randomPageName?issueCountAtLeast=4294967295')).body.issueCount,4294967295);
    assert.deepEqual(calls,[{name:'randomPage',args:[4294967295]}]);
});

test('empty filtered selection never falls back to unfiltered candidates and keeps a usable form',async t=>{
    const {base,calls}=await serve(t,{randomPage:async (minimum,maximum)=>minimum==null&&maximum==null?candidate:null});
    const path='/wikipedia/ru/randomPage';
    const page=await fetch(base+path+'?issueCountAtLeast=50&ui=en',{headers:{Accept:'text/html'}});
    assert.equal(page.status,404);assert.match(page.headers.get('content-security-policy'),/form-action 'self'/);
    const html=await page.text();assert.match(html,/No articles meet these issue count limits/);
    assert.match(html,/action="\/wikipedia\/ru\/randomPage" method="get"/);
    assert.match(html,/name="issueCountAtLeast" min="1" max="4294967295" step="1" value="50"/);
    assert.doesNotMatch(html,/data-token=|window\.open/);
    assert.deepEqual((await jsonRequest(base,path+'Name?issueCountAtLeast=50')).body,{error:'NO_CANDIDATES'});
    assert.deepEqual(calls,[{name:'randomPage',args:[50]},{name:'state',args:['active_engine']},{name:'randomPage',args:[50]},{name:'state',args:['active_engine']}]);
});

test('launcher language switch keeps the chosen threshold and submits the newly selected UI language',async t=>{
    const {base}=await serve(t,{randomPage:async minimum=>({...candidate,issue_count:minimum})});
    const html=await (await fetch(base+'/wikipedia/ru/randomPage?issueCountAtLeast=8&issueCountAtMost=20&ui=en')).text();
    const script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
    const handlers={}, uiField={value:'en'}, numberField={value:'17'}, heading={dataset:{i18n:'randomHeading'}}, saved=[];
    const btn={dataset:{language:'ru'},addEventListener:(name,fn)=>{handlers[name]=fn;},setAttribute(){}};
    const link={dataset:{token:'test',recheck:'/wikipedia/ru/recheckPage'},addEventListener(){}};
    const message={};let currentUrl='http://localhost/wikipedia/ru/randomPage?issueCountAtLeast=8&issueCountAtMost=20&ui=en';
    const i18n={...require('../public/i18n.js'),saveLanguage:v=>saved.push(v),loadLanguage:()=>null};
    require('node:vm').runInNewContext(script,{
        pairificationI18n:i18n, URL,URLSearchParams, location:{href:currentUrl,search:'?issueCountAtLeast=8&issueCountAtMost=20&ui=en'},history:{replaceState:(_a,_b,url)=>{currentUrl=String(url);}},
        document:{documentElement:{lang:'en'},getElementById:id=>id==='article'?link:message,querySelectorAll:sel=>({'[data-i18n]':[heading],'[data-launch]':[],'[data-language]':[btn],'[data-ui-field]':[uiField]})[sel]||[],querySelector:()=>({setAttribute(){}})},
        window:{open:()=>null}
    });
    handlers.click();assert.equal(uiField.value,'ru');assert.equal(numberField.value,'17');
    assert.equal(new URL(currentUrl).searchParams.get('issueCountAtLeast'),'8');assert.equal(new URL(currentUrl).searchParams.get('issueCountAtMost'),'20');assert.equal(new URL(currentUrl).searchParams.get('ui'),'ru');
    assert.equal(heading.textContent,i18n.messages.ru.randomHeading);assert.deepEqual(saved,['en','ru']);
});


test('maintainer contacts use one localized sidebar card at home and common footers elsewhere',async t=>{
    const {base}=await serve(t);
    const {messages}=require('../public/i18n.js');
    for(const ui of ['en','ru']){
        for(const path of ['/','/wikipedia/ru/randomPage','/wikipedia/ru/stats','/wikipedia/ru/register','/wikipedia/ru/login','/wikipedia/ru/account']){
            const response=await fetch(base+path+'?ui='+ui,{headers:{Accept:'text/html'}});
            const html=await response.text();
            assert.equal(response.status,200,path);
            const card=(path==='/'?html.match(/<section class="side-card contacts-card"[^>]*>.*?<\/section>/s):html.match(/<p class="footer-contacts">.*?<\/p>/s))?.[0];
            assert.ok(card,path);
            for(const key of ['contacts','contactEmail','contactTalk'])assert.ok(card.includes(`data-i18n="${key}">${messages[ui][key]}`));
            for(const url of ['https://ru.wikipedia.org/wiki/Special:EmailUser/Petsernik','https://ru.wikipedia.org/wiki/User_talk:Petsernik']){
                assert.ok(card.includes(`href="${url}" target="_blank" rel="noopener noreferrer"`));
                assert.equal(html.split(url).length-1,1);
            }
            if(path==='/'){assert.match(html,/<span data-i18n="about">.*<section class="side-card contacts-card".*<\/aside>/s);}
            else {
                assert.match(html,/<footer class="footer[^"]*"><p><span data-i18n="license">.*?<\/p><p class="footer-contacts">.*?<\/p><\/footer>/s);
                assert.ok(card.startsWith(`<p class="footer-contacts"><span data-i18n="contacts">${messages[ui].contacts}</span>: `));
                assert.match(card,/<\/a> · <a /);
                const notice=html.match(/<footer class="footer[^"]*"><p><span data-i18n="license">.*?<\/p>/s)?.[0];
                assert.match(notice,/<\/a> · <a /);
                assert.match(notice,/<\/a>\.<\/p>$/);
                assert.match(card,/<\/a>\.<\/p>$/);
                assert.doesNotMatch(card,/<h[1-6]\b/);
            }
        }
    }
    const {base:emptyBase}=await serve(t,{randomPage:async()=>null});
    const html=await (await fetch(emptyBase+'/wikipedia/ru/randomPage?ui=ru',{headers:{Accept:'text/html'}})).text();
    assert.match(html,/<footer class="footer"><p><span data-i18n="license">.*?<\/p><p class="footer-contacts">.*Special:EmailUser\/Petsernik.*<\/p><\/footer>/s);
});


test('random routes accept independent inclusive bounds and omit empty inputs',async t=>{
    const {base,calls}=await serve(t,{randomPage:async(minimum,maximum)=>({...candidate,issue_count:minimum??maximum??2})});
    const cases=[['',[]],['?issueCountAtLeast=&issueCountAtMost=',[]],['?issueCountAtLeast=5&issueCountAtMost=',[5]],['?issueCountAtLeast=&issueCountAtMost=9',[null,9]],['?issueCountAtMost=7',[null,7]],['?issueCountAtLeast=5&issueCountAtMost=9',[5,9]],['?issueCountAtLeast=6&issueCountAtMost=6',[6,6]],['?issueCountAtMost=4294967295',[null,4294967295]]];
    for(const [query,args] of cases){
        const json=await jsonRequest(base,'/wikipedia/ru/randomPageName'+query);
        assert.equal(json.status,200,query);assert.deepEqual(calls.at(-1),{name:'randomPage',args});
        assert.equal(json.body.issueCount,args[0]??args[1]??2);
        const page=await fetch(base+'/wikipedia/ru/randomPage'+query,{headers:{Accept:'text/html'}});
        assert.equal(page.status,200,query);assert.deepEqual(calls.at(-1),{name:'randomPage',args});
        const html=await page.text();
        assert.match(html,/<body class="secondary-page launcher-page">/);
        for(const [name,value] of [['issueCountAtLeast',args[0]],['issueCountAtMost',args[1]]]){
            const input=html.match(new RegExp('<input[^>]+name="'+name+'"[^>]*>'))[0];
            assert.ok(input.includes('value="'+(value??'')+'"'));assert.doesNotMatch(input,/\brequired\b/);
        }
        assert.match(html,/Leave either field empty to omit that limit/);
    }
});

test('bad maximum, duplicates and inverted ranges return 400 without DB access',async t=>{
    const {base,calls}=await serve(t);
    for(const query of ['0','-1','1.5','1e2','NaN','4294967296','3&issueCountAtMost=4','&issueCountAtMost=','1%20OR%201=1']){
        const result=await jsonRequest(base,'/wikipedia/ru/randomPageName?issueCountAtMost='+query);
        assert.equal(result.status,400,query);assert.equal(result.body.error,'INVALID_ISSUE_COUNT_AT_MOST');
    }
    const result=await jsonRequest(base,'/wikipedia/ru/randomPageName?issueCountAtLeast=10&issueCountAtMost=5');
    assert.equal(result.status,400);assert.equal(result.body.error,'INVALID_ISSUE_COUNT_RANGE');
    const page=await fetch(base+'/wikipedia/ru/randomPage?issueCountAtLeast=10&issueCountAtMost=5&ui=ru',{headers:{Accept:'text/html'}});
    assert.equal(page.status,400);const html=await page.text();
    assert.match(html,/Минимальное количество нарушений не может быть больше максимального/);
    assert.match(html,/name="issueCountAtLeast"[^>]*value="10"/);assert.match(html,/name="issueCountAtMost"[^>]*value="5"/);
    assert.match(html,/<body class="secondary-page launcher-page"/);assert.deepEqual(calls,[]);
});

test('no candidate under an upper bound keeps the two limits and never retries unfiltered',async t=>{
    const {base,calls}=await serve(t,{randomPage:async()=>null});
    const query='?issueCountAtLeast=3&issueCountAtMost=4';
    const page=await fetch(base+'/wikipedia/ru/randomPage'+query,{headers:{Accept:'text/html'}});
    assert.equal(page.status,404);const html=await page.text();
    assert.match(html,/name="issueCountAtLeast"[^>]*value="3"/);assert.match(html,/name="issueCountAtMost"[^>]*value="4"/);
    assert.match(html,/<body class="secondary-page launcher-page"/);assert.doesNotMatch(html,/data-token=|window\.open/);
    assert.deepEqual(calls,[{name:'randomPage',args:[3,4]},{name:'state',args:['active_engine']}]);
    assert.deepEqual((await jsonRequest(base,'/wikipedia/ru/randomPageName?issueCountAtMost=1')).body,{error:'NO_CANDIDATES'});
    assert.deepEqual(calls.slice(-2),[{name:'randomPage',args:[null,1]},{name:'state',args:['active_engine']}]);
});
