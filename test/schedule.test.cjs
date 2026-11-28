// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {rotatedLanguages,scanAutomatically}=require('../src/schedule.cjs');
const date=new Date('2026-11-28T00:00:00Z');
const nextDay=new Date('2026-11-29T00:00:00Z');
const nextHour=new Date('2026-11-28T01:00:00Z');
test('UTC rotation is deterministic and alternates enabled languages across days and hours',()=>{
    const languages=['ru','en'];
    const a=rotatedLanguages(languages,date);
    assert.deepEqual(rotatedLanguages(['en','ru'],date),a);
    assert.deepEqual(rotatedLanguages(languages,nextDay),[...a].reverse());
    assert.deepEqual(rotatedLanguages(languages,nextHour),a);
    assert.deepEqual(rotatedLanguages(languages,nextHour,'hour'),[...rotatedLanguages(languages,date,'hour')].reverse());
    assert.deepEqual(rotatedLanguages(['ru'],date),['ru']);
});
test('auto scanner uses the first eligible section only, with fallback for an unused slot',async()=>{
    const called=[]; const languages=['ru','en'];
    const order=rotatedLanguages(languages,date);
    const result=await scanAutomatically(languages,async lang=>{
        called.push(lang);
        return lang===order[0]?{skipped:true}:{groups:1};
    },async()=>0,date);
    assert.deepEqual(called,order);
    assert.equal(result.language,order[1]);
    called.length=0;
    await scanAutomatically(languages,async lang=>{called.push(lang);return {groups:1};},async()=>0,date);
    assert.deepEqual(called,[order[0]]);
});
test('a used global budget prevents any scan and an operational error is not swallowed',async()=>{
    assert.deepEqual(await scanAutomatically(['ru','en'],()=>assert.fail('unexpected scan'),async()=>1,date),{skipped:true});
    await assert.rejects(scanAutomatically(['ru','en'],async()=>{throw new Error('read failed');},async()=>0,date),/read failed/);
});
