// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {setImmediate:tick}=require('node:timers/promises');
const {createImmediateRechecks}=require('../src/immediate-rechecks.cjs');
const {Repository}=require('../src/db.cjs');

function fixture(run,extra={}) {
    const timers=[];
    const controller=createImmediateRechecks(run,{schedule(fn,delay){const timer={fn,delay};timers.push(timer);return timer;},
        cancel(timer){const i=timers.indexOf(timer);if(i>=0)timers.splice(i,1);},retryMs:5,maxBusyRetries:2,...extra});
    return {controller,timers,async next(){assert.ok(timers.length);timers.shift().fn();await tick();}};
}
test('wakeups coalesce per language and only one batch can run at once',async()=>{
    const calls=[];let finish;
    const first=new Promise(resolve=>finish=resolve);
    const f=fixture(async(language,options)=>{calls.push(language);assert.equal(options.immediateOnly,true);if(calls.length===1)await first;return {checked:1};});
    f.controller.notify('ru');f.controller.notify('ru');assert.equal(f.timers.length,1);
    await f.next();f.controller.notify('en');f.controller.notify('ru');f.controller.notify('ru');assert.equal(f.timers.length,0);
    finish();await tick();await f.next();await f.next();assert.deepEqual(calls,['ru','en','ru']);assert.equal(f.timers.length,0);await f.controller.close();
});
test('busy shared lease retries with a delay, then falls back to durable queue',async()=>{
    let calls=0;const f=fixture(async()=>{calls++;return {skipped:true};});
    f.controller.notify('ru');await f.next();assert.equal(f.timers[0].delay,5);await f.next();await f.next();assert.equal(calls,3);assert.equal(f.timers.length,0);await f.controller.close();
});
test('a full batch requests another batch; an empty or failed batch stops',async()=>{
    let calls=0;const completed=[];const f=fixture(async()=>({more:++calls===1}),{onComplete:lang=>completed.push(lang)});
    f.controller.notify('ru');await f.next();await f.next();assert.equal(calls,2);assert.deepEqual(completed,['ru','ru']);assert.equal(f.timers.length,0);await f.controller.close();
});
test('shutdown aborts current batch, clears pending languages and rejects new wakeups',async()=>{
    let signal,finish;const waiting=new Promise(resolve=>finish=resolve);
    const f=fixture(async(lang,options)=>{signal=options.signal;await waiting;return {more:true};});
    f.controller.notify('ru');await f.next();f.controller.notify('en');const closing=f.controller.close();assert.equal(signal.aborted,true);finish();await closing;f.controller.notify('ru');assert.equal(f.timers.length,0);
});
test('DB failure does not cause an unbounded retry loop',async()=>{
    let errors=0;const f=fixture(async()=>{throw new Error('DB unavailable');},{onError:()=>errors++});
    f.controller.notify('ru');await f.next();assert.equal(errors,1);assert.equal(f.timers.length,0);await f.controller.close();
});
test('immediate work list selects only due priority-zero queue rows, never stale candidates',async()=>{
    const r=new Repository({language:'ru'});const queries=[];
    r.connection=fn=>fn({query:async(sql,params)=>{queries.push({sql,params});return [];}});
    await r.workList(10,{immediateOnly:true});assert.equal(queries.length,1);assert.match(queries[0].sql,/due_at<=UTC_TIMESTAMP\(\) AND q\.priority=0/);assert.deepEqual(queries[0].params,[10]);
    queries.length=0;await r.workList(10);assert.equal(queries.length,2);assert.doesNotMatch(queries[0].sql,/AND q\.priority=0/);
});
test('cross-process cooldown is owner-fenced and rounded upward without retaining a connection',async()=>{
    const r=new Repository({leaseSeconds:7200});const queries=[];r.connection=fn=>fn({query:async(sql,params)=>{queries.push({sql,params});}});
    await r.releaseLease({name:'maintenance',owner:'owner'},2001);assert.match(queries[0].sql,/UPDATE pf_leases.*WHERE lease_name=\? AND owner=\?/);assert.deepEqual(queries[0].params,[4,'maintenance','owner']);
    await r.releaseLease({name:'scan',owner:'owner'});assert.match(queries[1].sql,/DELETE FROM pf_leases/);assert.equal(r.leaseDuration('maintenance'),600);assert.equal(r.leaseDuration('scan'),7200);
});
