// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createScanMetrics} = require('../src/scan-metrics.cjs');
const {loadConfig} = require('../src/config.cjs');
const {Repository} = require('../src/db.cjs');

function clock() {
    const s={time:0,user:100000,system:20000,rss:1000};
    return {s, options:{now:()=>s.time,cpu:()=>({user:s.user,system:s.system}),peakRss:()=>s.rss}};
}

test('scan, recheck and API limits use the configured defaults and bounds',()=>{
    const c=loadConfig({});
    assert.equal(c.scanSeconds,64800);
    assert.equal(c.scanBytes,7*1024**3);
    assert.equal(c.scanPagesPerSecond,40);
    assert.equal(c.readBytesPerSecond,1024**2);
    assert.equal(c.minScanDays,30);
    assert.equal(c.apiDailyLimit,1200);
    assert.equal(c.apiGapMs,2000);
    assert.equal(c.recheckDailyLimit,600);
    assert.equal(c.recheckLimit,10);
    assert.equal(c.engineRefreshHours,24);
    assert.equal(loadConfig({PAIRIFIER_SCAN_SECONDS:'3600'}).scanSeconds,3600);
    assert.equal(loadConfig({PAIRIFIER_SCAN_BYTES:'2147483648'}).scanBytes,2*1024**3);
    assert.equal(loadConfig({PAIRIFIER_SCAN_SECONDS:'64800',PAIRIFIER_SCAN_BYTES:'7516192768'}).scanBytes,7*1024**3);
    assert.equal(loadConfig({PAIRIFIER_SCAN_SECONDS:'64800',PAIRIFIER_SCAN_BYTES:'7516192768'}).scanSeconds,64800);
    assert.equal(loadConfig({PAIRIFIER_RECHECK_DAILY_LIMIT:'1000'}).recheckDailyLimit,1000);
    assert.equal(loadConfig({PAIRIFIER_API_DAILY_LIMIT:'2000'}).apiDailyLimit,2000);
    for(const [key,value] of Object.entries({PAIRIFIER_SCAN_SECONDS:'64801',PAIRIFIER_SCAN_BYTES:'7516192769',PAIRIFIER_SCAN_PAGES_PER_SECOND:'51',PAIRIFIER_RECHECK_DAILY_LIMIT:'1001',PAIRIFIER_API_DAILY_LIMIT:'2001'})) {
        assert.throws(()=>loadConfig({[key]:value}));
    }
});

test('snapshots use child CPU deltas, count restarts and avoid double counting checkpoints',()=>{
    const {s,options}=clock(), prior={compressedBytes:0};
    const m=createScanMetrics(prior,options), c1=m.newChild();
    c1({cpuMicros:200000,peakRssBytes:2000});
    c1({cpuMicros:200000,peakRssBytes:2000});
    s.time=2000;s.user=300000;
    const first=m.snapshot({runPages:20,runBytes:2000,groups:1,totalReadBytes:2000});
    assert.equal(first.cpuSeconds,0.4);
    assert.equal(first.peakMemoryBytes,3000);
    prior.metrics=first;prior.compressedBytes=2000;
    c1({cpuMicros:500000,peakRssBytes:2500});
    const c2=m.newChild(); c2({cpuMicros:100000,peakRssBytes:1500});
    s.time=4000;s.user=500000;
    const second=m.snapshot({runPages:50,runBytes:5000,groups:2,totalReadBytes:5000});
    assert.equal(second.cpuSeconds,1);
    assert.equal(second.peakMemoryBytes,3500);
    assert.equal(second.sessions,1);
    assert.equal(second.lastSession.childProcesses,2);
    assert.equal(second.averagePagesPerSecond,12.5);
    assert.equal(second.averageReadBytesPerSecond,1250);
    assert.equal(second.includesUnmeasuredHistory,false);
    const nextClock=clock();
    const next=createScanMetrics({metrics:second,compressedBytes:5000},nextClock.options);
    next.newChild()({cpuMicros:100000,peakRssBytes:1000});
    next.markIncomplete();nextClock.s.time=1000;nextClock.s.user+=100000;
    const third=next.snapshot({runPages:10,runBytes:1000,groups:1,totalReadBytes:6000});
    assert.equal(third.cpuSeconds,1.2);
    assert.equal(third.scanDurationSeconds,5);
    assert.equal(third.totalReadBytes,6000);
    assert.equal(third.measuredReadBytes,6000);
    assert.equal(third.attemptedPages,60);
    assert.equal(third.sessions,2);
    assert.equal(third.peakMemoryBytes,3500);
    assert.equal(third.incompleteAnalyzerUsage,true);
    assert.equal(third.lastSession.cpuSeconds,0.2);
});

test('previous unmeasured bytes do not distort measured throughput',()=>{
    const {s,options}=clock(), m=createScanMetrics({compressedBytes:9000},options);
    s.time=1000;
    const r=m.snapshot({runPages:10,runBytes:1000,groups:1,totalReadBytes:10000});
    assert.equal(r.totalReadBytes,10000);
    assert.equal(r.measuredReadBytes,1000);
    assert.equal(r.averageReadBytesPerSecond,1000);
    assert.equal(r.includesUnmeasuredHistory,true);
});

test('status exposes persisted metrics without additional queries, including empty and old DB',async()=>{
    const repo=new Repository({language:'ru'});
    for (const stats of [null,{pages:0},{metrics:{cpuSeconds:3,totalReadBytes:20}}]) {
        let queries=0;
        repo.transaction=fn=>fn({query:async sql=>{
            queries++;
            if(sql.includes('COUNT(*)') && sql.includes('_queue'))return [{pages:0,ready:0,pending:0,pendingReady:0}];
            if(sql.includes('_scans'))return stats?[{stats_json:JSON.stringify(stats)}]:[];
            return [];
        }});
        const r=await repo.status();
        assert.deepEqual(r.scanMetrics,stats?.metrics||null);
        assert.equal(queries,4);
    }
});
