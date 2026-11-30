// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {dumpProgress}=require('../src/stats-progress.cjs');
const {model,render,ratio}=require('../public/stats.js');
const {Repository}=require('../src/db.cjs');
const scan=(cursor)=>({manifest:JSON.stringify({files:[{dataSize:100},{dataSize:300}]}),cursor_json:JSON.stringify(cursor),stats_json:JSON.stringify({compressedBytes:999999})});

test('coverage uses pinned segment cursor and not cumulative rollover bytes',()=>{
    assert.deepEqual(dumpProgress(scan({fileIndex:1,offset:100})),{totalBytes:400,positionBytes:200,percent:50,basis:'compressed_xml_bytes',seeking:false});
    assert.equal(dumpProgress(scan({fileIndex:2,offset:0})).percent,100);
    assert.equal(dumpProgress(scan({fileIndex:0,offset:0})).percent,0);
    const seeking=dumpProgress(scan({fileIndex:0,offset:0,seekPageId:123}));assert.equal(seeking.percent,null);assert.equal(seeking.seeking,true);
    for(const cursor of [{fileIndex:3,offset:0},{fileIndex:1,offset:300},{fileIndex:2,offset:1},{fileIndex:0,offset:-1}])assert.equal(dumpProgress(scan(cursor)),null);
    assert.equal(dumpProgress(null),null);assert.equal(dumpProgress({manifest:'broken'}),null);
});

test('queue is a subset of pending and not a state slice; zero denominator is unknown',()=>{
    const m=model({pages:{pending:8,resolved:10,unavailable:2},queue:6,queueDetails:{pending:2,ready:3,pendingReady:1}});
    assert.equal(m.known,20);assert.equal(m.queueShare,25);assert.equal(m.queuedPending,2);
    assert.equal(model({pages:{pending:0},queue:4,queueDetails:{pending:0}}).queueShare,null);
    assert.equal(ratio(0,10),0);assert.equal(ratio(1,0),null);
    assert.equal(model({pages:{pending:5},queue:2}).queueShare,null);
    const html=render({language:'ru',languages:['ru'],data:{pages:{pending:0},queue:0,queueDetails:{pending:0}}},'en');
    assert.ok(!/NaN|Infinity/.test(html));assert.match(html,/first scan has not started/);
});

test('repository derives queue intersection and coverage without publishing manifest paths',async()=>{
    const repo=new Repository({language:'ru'});const queries=[];
    repo.transaction=async fn=>fn({query:async sql=>{queries.push(sql);if(sql.includes('GROUP BY status'))return [{status:'pending',pages:8},{status:'resolved',pages:2}];if(sql.includes('LEFT JOIN'))return [{pages:4,ready:'2',pending:'1',pendingReady:'0'}];if(sql.includes('SELECT scan_id'))return [{...scan({fileIndex:1,offset:100}),scan_id:5}];if(sql.includes('SELECT state_key'))return [{state_key:'active_engine',value:'501'}];throw Error('unexpected query');}});
    const result=await repo.status();assert.equal(queries.length,4);assert.deepEqual(result.pages,{pending:8,resolved:2});assert.equal(result.queue,4);assert.deepEqual(result.queueDetails,{ready:2,pending:1,pendingReady:0});assert.equal(result.dumpProgress.percent,50);assert.equal(result.latestScan.manifest,undefined);assert.equal(result.state.active_engine,501);assert.ok(result.generatedAt);
});

test('dashboard labels distinguish articles remaining to fix, fixed and awaiting recheck in both languages',()=>{
    const info={language:'ru',languages:['ru'],data:{pages:{pending:8,resolved:10,unavailable:2},queue:2,queueDetails:{pending:2,ready:1,pendingReady:1}}};
    for(const [ui,labels] of [['en',['Remaining to fix','Fixed','Unavailable','Awaiting recheck']],['ru',['Осталось исправить','Исправлено','Недоступно','В очереди на перепроверку']]]){
        const html=render(info,ui);
        for(const label of labels)assert.ok(html.includes('>'+label+'<'),`${ui}: ${label}`);
    }
});
