// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {dumpProgress}=require('../src/stats-progress.cjs');
const {model,render,ratio}=require('../public/stats.js');
const {Repository}=require('../src/db.cjs');
const {loadConfig}=require('../src/config.cjs');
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
    const result=await repo.status();assert.equal(queries.length,4);assert.deepEqual(result.pages,{pending:8,resolved:2});assert.equal(result.queue,4);assert.deepEqual(result.queueDetails,{ready:2,pending:1,pendingReady:0});assert.equal(result.deferredRecheckHours,loadConfig({}).deferredRecheckHours);assert.equal(result.dumpProgress.percent,50);assert.equal(result.latestScan.manifest,undefined);assert.equal(result.state.active_engine,501);assert.ok(result.generatedAt);
});

test('dashboard labels distinguish articles remaining to fix, fixed and awaiting recheck in both languages',()=>{
    const info={language:'ru',languages:['ru'],data:{pages:{pending:8,resolved:10,unavailable:2},queue:2,queueDetails:{pending:2,ready:1,pendingReady:1}}};
    for(const [ui,labels] of [['en',['Remaining to fix','Fixed','Unavailable','Awaiting recheck']],['ru',['Осталось исправить','Исправлено','Недоступно','В очереди на перепроверку']]]){
        const html=render(info,ui);
        for(const label of labels)assert.ok(html.includes('>'+label+'<'),`${ui}: ${label}`);
    }
});


test('dump coverage shows the current release as its sixth KPI in both interface languages',()=>{
    const info={language:'ru',languages:['ru'],data:{latestScan:{dump_date:'20261201',status:'running',stats_json:JSON.stringify({firstDumpDate:'20261101',rollovers:1,pages:100,issues:10,skipped:20,failed:0})}}};
    for(const [ui,label,date] of [['en','Current dump release','1 Dec 2026'],['ru','Текущий выпуск дампа','01.12.2026']]){
        const html=render(info,ui);
        const grid=html.split('<div class="stat-mini-grid">')[1].split('</div><p class="stat-note">')[0];
        assert.equal((grid.match(/class="stat-kpi /g)||[]).length,6);
        assert.ok(grid.includes('<span class="stat-kpi-label">'+label+'</span><strong>'+date+'</strong></div>'));
        assert.ok(!grid.includes('2026-11-01'));
        assert.ok(html.includes('2026-11-01')); // The first release is still in scan details.
    }
    for(const dump_date of [null,'bad','20260231']){
        info.data.latestScan.dump_date=dump_date;
        assert.match(render(info,'ru'),/Текущий выпуск дампа<\/span><strong>—<\/strong>/);
    }
    info.data.latestScan=null;
    assert.doesNotMatch(render(info,'ru'),/class="stat-mini-grid"/);
});

test('queue card displays exactly three counts of all entries while the percentage uses pending only',()=>{
    const data={pages:{pending:8,resolved:10,unavailable:2},queue:6,queueDetails:{pending:2,ready:3,pendingReady:1},deferredRecheckHours:2};
    const info={language:'ru',languages:['ru'],data};
    for(const [ui,heading,labels,delay] of [
        ['ru','Очередь перепроверок',['Всего в очереди','Готовы к перепроверке','Ожидают срока перепроверки'],'через 2 часа'],
        ['en','Recheck queue',['Total in queue','Ready for recheck','Awaiting recheck time'],'after 2 hours']
    ]){
        const html=render(info,ui);
        const card=html.split(`<h2>${heading}</h2>`)[1].split('</section>')[0];
        const counts=[...card.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(m=>m.slice(1));
        assert.deepEqual(counts,labels.map((label,i)=>[label,['6','3','3'][i]]));
        assert.ok(card.includes('25%'));
        assert.ok(card.includes('2 / 8'));
        assert.ok(card.includes(delay));
    }
    data.deferredRecheckHours=5;
    assert.match(render(info,'ru'),/через 5 часов/);
    assert.match(render(info,'en'),/after 5 hours/);
    delete data.deferredRecheckHours;
    assert.match(render(info,'ru'),/после установленной задержки/);
    assert.match(render(info,'en'),/after the configured delay/);
});

test('queue scheduling and the statistics use the same configured delay',async()=>{
    const config={...loadConfig({}),deferredRecheckHours:5};
    const repo=new Repository(config);let insert;
    repo.transaction=async fn=>fn({query:async (sql,args)=>{
        if(sql.startsWith('SELECT page_id FROM pf_ru_pages'))return [{page_id:10}];
        if(sql.startsWith('SELECT COUNT(*) AS n'))return [{n:0}];
        if(sql.startsWith('INSERT INTO pf_ru_queue'))insert={sql,args};
        if(sql.includes('LEFT JOIN'))return [{pages:1,ready:0,pending:1,pendingReady:0}];
        return [];
    }});
    assert.equal(await repo.enqueue(10,true),'queued');
    assert.match(insert.sql,/TIMESTAMPADD\(HOUR,\?,UTC_TIMESTAMP\(\)\)/);
    assert.deepEqual(insert.args,[10,5]);
    const data=await repo.status();
    assert.equal(data.deferredRecheckHours,5);
    assert.match(render({language:'ru',data},'ru'),/через 5 часов/);
});
