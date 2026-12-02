// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');
const { createAnalyzer } = require('./analyzer.cjs');
const { WikiClient } = require('./wiki.cjs');
const { discoverDump, readDump, resolvePinnedDump, manifestForStorage } = require('./dumps.cjs');
const { asResult } = require('./domain.cjs');
const {rolloverCursor,checkpointAfterGroup}=require('./scan-cursor.cjs');
const {createScanMetrics}=require('./scan-metrics.cjs');
const {recordSkipped}=require('./skip-details.cjs');
const {refreshEligible}=require('./accounts.cjs');

function log(event, details={}) { console.log(JSON.stringify({time:new Date().toISOString(),event,...details})); }
function timestampMs(value) { return Date.parse(value.includes('T')?value:`${value.replace(' ','T')}Z`); }
function errorCode(error) { return String(error.code || error.name || 'ERROR').slice(0,100); }
function analyzerOptions(engine, config) {
    return {source:engine.source,revisionId:Number(engine.revision_id),timeoutMs:config.analyzerTimeoutMs,maxTextBytes:config.maxTextBytes};
}

async function syncEngine(config, repository, wiki, lease) {
    const previous=await repository.state('engine_sync');
    const current=await repository.engine();
    if(previous && Date.now()-Date.parse(previous.checkedAt)<config.engineRefreshHours*3600000) {
        if(!current) throw new Error('No validated analyzer; previous sync failed, inspect engine_sync and retry after refresh interval');
        return current;
    }
    const checkedAt=new Date().toISOString();
    // Record even failed attempts so a broken wiki edit does not cause a retry storm.
    await repository.setState('engine_sync',{checkedAt,status:'checking'});
    let analyzer;
    try {
        const metadata=await wiki.scriptMetadata();
        if(current && Number(current.revision_id)===metadata.revisionId) {
            await repository.setState('engine_sync',{checkedAt,status:'unchanged',revisionId:metadata.revisionId});
            return current;
        }
        const source=await wiki.scriptSource(metadata.revisionId);
        analyzer=await createAnalyzer({source,revisionId:metadata.revisionId,timeoutMs:config.analyzerTimeoutMs,maxTextBytes:config.maxTextBytes});
        if(analyzer.version.length>128) throw new Error('Analyzer version string exceeds database limit');
        await repository.activateEngine({source,revisionId:metadata.revisionId,version:analyzer.version,apiVersion:analyzer.apiVersion,sha256:analyzer.sha256},lease);
        await repository.setState('engine_sync',{checkedAt,status:'activated',revisionId:metadata.revisionId,version:analyzer.version,sha256:analyzer.sha256});
        log('engine_activated',{revisionId:metadata.revisionId,version:analyzer.version});
        return await repository.engine(metadata.revisionId);
    } catch(error) {
        await repository.setState('engine_sync',{checkedAt,status:'failed',error:errorCode(error),retainedRevisionId:current?.revision_id || null});
        log('engine_update_failed',{error:errorCode(error),retainedRevisionId:current?.revision_id || null});
        if(!current) throw error;
        return current;
    } finally { await analyzer?.close(); }
}

async function maintain(config, repository, {signal, immediateOnly=false}={}) {
    const lease=await repository.acquireLease('maintenance');
    if(!lease) { log('maintenance_already_running'); return {skipped:true}; }
    let analyzer;
    const summary={checked:0,failed:0,resolved:0};
    const wiki=new WikiClient(config,repository);
    let stopped=false;
    try {
        // HTTP wakeups drain only explicit, due notifications. Never trigger
        // engine refreshes or the seven-day stale sweep from a public POST.
        let rows, engine;
        if(immediateOnly) {
            rows=await repository.workList(config.recheckLimit,{immediateOnly:true});
            if(!rows.length || signal?.aborted) return {...summary,more:false};
            engine=await repository.engine();
            if(!engine) return {...summary,more:false};
        } else {
            engine=await syncEngine(config,repository,wiki,lease);
            rows=await repository.workList(config.recheckLimit);
        }
        for(const row of rows) {
            if(signal?.aborted) {stopped=true;break;}
            if(!await repository.budget('rechecked_pages',1,config.recheckDailyLimit)) { log('recheck_daily_budget_reached'); stopped=true;break; }
            await repository.renewLease(lease);
            try {
                const page=await wiki.page(Number(row.page_id));
                let result;
                if(page.unavailable) {
                    result={pageId:Number(row.page_id),title:page.title || row.title,
                        pageRevisionId:Number(page.revisionId || row.page_revision_id),engineRevisionId:Number(engine.revision_id),
                        status:'unavailable',issueCount:0,lines:[],origin:'live'};
                } else {
                    if(!analyzer) analyzer=await createAnalyzer(analyzerOptions(engine,config));
                    result=asResult(page,await analyzer.check(page.text),Number(engine.revision_id),'live');
                }
                await repository.liveResult(result,lease,Number(row.queue_generation));
                summary.checked++;
                if(result.status!=='pending') summary.resolved++;
            } catch(error) {
                summary.failed++;
                await repository.recheckFailed(Number(row.page_id),Number(row.attempts),Number(row.queue_generation));
                log('recheck_failed',{pageId:Number(row.page_id),error:errorCode(error)});
                await analyzer?.close(); analyzer=null;
                if(['DAILY_BUDGET','RETRY_LATER'].includes(error.code) || summary.failed>=3) {stopped=true;break;}
            }
        }
        // Do not spend interactive wakeups on roster refresh. Run after page work.
        if(!immediateOnly && !stopped && !signal?.aborted && repository.config?.accountRight) await refreshEligible(config,repository,wiki,lease);
        await repository.setState('last_maintenance',{finishedAt:new Date().toISOString(),...summary});
        log(immediateOnly?'immediate_maintenance_finished':'maintenance_finished',summary);
        return immediateOnly?{...summary,more:!stopped && rows.length===config.recheckLimit}:summary;
    } finally {
        try { await analyzer?.close(); }
        finally { await repository.releaseLease(lease,Math.max(0,wiki.nextAllowed-Date.now())); }
    }
}

async function scan(config, repository, {signal}={}) {
    const lease=await repository.acquireLease('scan');
    if(!lease) { log('scan_already_running'); return {skipped:true}; }
    let analyzer;
    try {
        let scanRow=await repository.latestScan();
        let dump, engine, rollover = null;
        if(scanRow?.status==='running') {
            // Keep the analyzer pinned throughout the logical pass. Byte offsets are dump-local.
            dump=JSON.parse(scanRow.manifest);
            if(dump.identity!==scanRow.identity || dump.date!==scanRow.dump_date || (config.wikiDatabase && dump.wiki!==config.wikiDatabase)) throw new Error('Stored dump manifest is inconsistent');
            engine=await repository.engine(Number(scanRow.engine_revision_id));
            const cursor=JSON.parse(scanRow.cursor_json);
            const stored=dump;
            const rebound=await resolvePinnedDump(config.dumpsRoot,stored,cursor);
            if (rebound) {
                dump=rebound;
                // Lazy migration of 0.2.4 and earlier rows; keep the original
                // cursor, stats, engine and pass ID. No scanning budget needed.
                if (JSON.stringify(manifestForStorage(dump))!==JSON.stringify(stored)) {
                    await repository.rebaseScanManifest(scanRow.scan_id,dump,lease);
                    log('dump_paths_rebased',{scanId:scanRow.scan_id,dumpDate:dump.date,directory:dump.directory});
                }
            } else {
                const replacement=await discoverDump(config.dumpsRoot,{date:config.dumpDate,afterDate:dump.date});
                if(replacement.wiki!==dump.wiki || replacement.date<=dump.date) throw new Error('Replacement dump is not a newer release of the same wiki');
                const nextCursor=rolloverCursor(cursor);
                const seekPageId=nextCursor.seekPageId || 0;
                const stats=JSON.parse(scanRow.stats_json);
                stats.firstDumpDate=stats.firstDumpDate || dump.date;
                stats.rollovers=(stats.rollovers || 0)+1;
                stats.lastRollover={from:dump.date,to:replacement.date,seekPageId};
                rollover={dump:replacement,cursor:nextCursor,stats,previousIdentity:dump.identity};
                dump=replacement;
            }
        } else {
            if(scanRow && Date.now()-timestampMs(scanRow.created_at)<config.minScanDays*86400000) {
                log('new_scan_interval_not_elapsed'); return {skipped:true};
            }
            engine=await repository.engine();
            if(!engine) throw new Error('Run maintenance successfully before starting a dump scan');
            dump=await discoverDump(config.dumpsRoot,{date:config.dumpDate});
            if(config.wikiDatabase && dump.wiki!==config.wikiDatabase) throw new Error(`Expected ${config.wikiDatabase} dump, got ${dump.wiki}`);
            if(scanRow?.status==='completed' && dump.date<=scanRow.dump_date && Number(engine.revision_id)===Number(scanRow.engine_revision_id)) {
                log('no_new_dump_or_engine'); return {skipped:true};
            }
        }
        if(!engine) throw new Error('Pinned analyzer source missing from database');
        // Even manual repeated invocations cannot repeatedly consume the daily scan allowance.
        if(!await repository.budget('dump_sessions',1,1)) { log('daily_dump_session_already_used'); return {skipped:true}; }
        if(!scanRow || scanRow.status!=='running') scanRow=await repository.startScan(dump,Number(engine.revision_id),lease);
        if(rollover) {
            scanRow=await repository.switchScanDump(scanRow.scan_id,rollover,lease);
            log('dump_rollover',{scanId:scanRow.scan_id,...rollover.stats.lastRollover,engineRevisionId:Number(engine.revision_id)});
        }
        const stats=JSON.parse(scanRow.stats_json);
        const metrics=createScanMetrics(stats);
        const startAnalyzer=()=>createAnalyzer({...analyzerOptions(engine,config),onUsage:metrics.newChild()});
        const started=performance.now();
        analyzer=await startAnalyzer();
        let runPages=0, runBytes=0, groups=0, lastProgress=started;
        let checkpoint=JSON.parse(scanRow.cursor_json);
        try {
            for await(const group of readDump(dump,{
                cursor:checkpoint,maxCompressedBytes:config.scanBytes,maxSeconds:config.scanSeconds,
                maxTextBytes:config.maxTextBytes,signal,sleepMs:0
            })) {
                const results=[];
                let consecutiveErrors=0;
                for(const page of group.pages) {
                    signal?.throwIfAborted();
                    try {
                        if(!analyzer) analyzer=await startAnalyzer();
                        const report=await analyzer.check(page.text);
                        results.push(asResult(page,report,Number(engine.revision_id),'dump'));
                        stats.pages++;
                        if(!report.balanced) stats.issues++;
                        consecutiveErrors=0;
                    } catch(error) {
                        stats.failed++;
                        metrics.markIncomplete();
                        log('dump_page_failed',{pageId:page.pageId,error:errorCode(error)});
                        await analyzer?.close(); analyzer=null;
                        // One pathological page is reported and skipped, never declared balanced.
                        // Repeated failures stop before advancing the checkpoint for this group.
                        if(++consecutiveErrors>=3) throw new Error('Repeated analyzer failures; group checkpoint retained');
                    }
                    runPages++;
                    const wait=runPages*1000/config.scanPagesPerSecond-(performance.now()-started);
                    if(wait>0) await sleep(wait,undefined,{signal});
                }
                runBytes+=group.compressedBytes;
                stats.compressedBytes+=group.compressedBytes;
                recordSkipped(stats,group.skipped);
                const readWait=runBytes*1000/config.readBytesPerSecond-(performance.now()-started);
                if(readWait>0) await sleep(readWait,undefined,{signal});
                checkpoint=checkpointAfterGroup(checkpoint,group);
                stats.metrics=metrics.snapshot({runPages,runBytes,groups:groups+1,totalReadBytes:stats.compressedBytes});
                await repository.commitScan(scanRow.scan_id,results,checkpoint,stats,group.done,lease);
                groups++;
                if(group.done || performance.now()-lastProgress>=60000) {
                    log('scan_progress',{scanId:scanRow.scan_id,dumpDate:dump.date,engineRevisionId:Number(engine.revision_id),done:group.done,...stats});
                    lastProgress=performance.now();
                }
            }
        } catch(error) {
            if(error.code!=='UNORDERED_ROLLOVER_INDEX' || !checkpoint.seekPageId || groups) throw error;
            // No group was committed in the replacement dump. Reset its seek
            // cursor; keep the pass, statistics, daily budget and pinned engine.
            stats.rolloverRestarts=(stats.rolloverRestarts || 0)+1;
            stats.metrics=metrics.snapshot({runPages,runBytes,groups,totalReadBytes:stats.compressedBytes});
            await repository.commitScan(scanRow.scan_id,[],{fileIndex:0,offset:0,lastPageId:0,pageIdOrdered:true},stats,false,lease);
            log('dump_rollover_restart_next_session',{scanId:scanRow.scan_id,dumpDate:dump.date});
        }
        log('scan_session_finished',{scanId:scanRow.scan_id,groups,runPages,runCompressedBytes:runBytes,metrics:metrics.snapshot({runPages,runBytes,groups,totalReadBytes:stats.compressedBytes}).lastSession});
        return {groups,runPages,runBytes};
    } finally {
        await analyzer?.close();
        await repository.releaseLease(lease);
    }
}

module.exports={maintain,scan,syncEngine,log,timestampMs};
