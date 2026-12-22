// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
// Pairifier's CommonJS branch also works in a classic worker: no DOM, no mw,
// no navigation or key capture. Only the validated revision from ToolsDB runs.
importScripts('/assets/paragraphs.js');
self.module = { exports: {} };
let engine=null, cache=new Map();

// Same rank priorities as Pairifier 1.2.2 withGreenPairs(). The API exports
// core.highlightRanges (diagnostics + markers), but not the green overlay.
// Prefer the native helper as soon as a later revision exports it.
function withGreenPairs(ranges, pairs) {
    if (!pairs || !pairs.length) return ranges;
    const events = [];
    for (const range of ranges) {
        if (range.from < range.to) events.push([range.from, range.rank, 1], [range.to, range.rank, -1]);
    }
    for (const pair of pairs) {
        if (pair.from < pair.to) events.push([pair.from, 5, 1], [pair.to, 5, -1]);
    }
    if (!events.length) return [];
    const priority = [0, 1, 4, 6, 5, 2];
    const counts = [0, 0, 0, 0, 0, 0];
    events.sort((a,b)=>a[0]-b[0]);
    const result = [];
    let previous = events[0][0], i = 0;
    while (i < events.length) {
        const point = events[i][0];
        let rank = 0;
        for (let r=1; r<counts.length; r++) if (counts[r] && priority[r]>priority[rank]) rank=r;
        if (rank && point>previous) {
            const last=result[result.length-1];
            if (last && last.rank===rank && last.to===previous) last.to=point;
            else result.push({from:previous,to:point,rank});
        }
        while (i<events.length && events[i][0]===point) { counts[events[i][1]]+=events[i][2]; i++; }
        previous=point;
    }
    return result;
}
function validateRanges(ranges, length) {
    if (!Array.isArray(ranges)) throw new Error('INVALID_RANGES');
    let end=0;
    for(const r of ranges) {
        if(!r || !Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from<end || r.to<=r.from || r.to>length || !Number.isInteger(r.rank) || r.rank<1 || r.rank>5) throw new Error('INVALID_RANGES');
        end=r.to;
    }
    return ranges;
}
// Retain only the most recent successful document's paragraphs. Their ranges
// are relative UTF-16 offsets, so moving a paragraph cannot invalidate them.
// One worker pins a single analyzer revision until the page is reloaded or
// the worker has to be restarted. Never mix reports from different revisions.
function loadEngine(){
    if(engine)return engine;
    try { importScripts('/assets/pairifier-engine.js'); }
    catch { throw new Error('ENGINE_UNAVAILABLE'); }
    const api=self.module.exports, metadata=self.__pairificationEngine;
    if (!metadata || api.apiVersion!==1 || typeof api.check!=='function' || typeof api.core?.highlightRanges!=='function' || api.version!==metadata.version) throw new Error('INCOMPATIBLE_ENGINE');
    engine={api,metadata};return engine;
}
function analyzeParagraph(api,text){
    if(!text.length)return {issueCount:0,markerCount:0,firstIssueOffset:null,base:[],pairs:[]};
    const report=api.check(text);
    if (!report || typeof report.balanced!=='boolean' || !Array.isArray(report.errors) || report.balanced!==(report.errors.length===0)) throw new Error('INVALID_REPORT');
    const base=validateRanges(api.core.highlightRanges(report,text),text.length);
    let firstIssueOffset=null;
    for(const {index} of report.errors){
        if(Number.isSafeInteger(index)&&index>=0&&index<=text.length&&(firstIssueOffset===null||index<firstIssueOffset))firstIssueOffset=index;
    }
    return {issueCount:report.errors.length,markerCount:Array.isArray(report.markers)?report.markers.length:0,firstIssueOffset,base,pairs:report.pairs};
}
self.onmessage = ({data}) => {
    try {
        if (typeof data?.text !== 'string') throw new Error('INVALID_TEXT');
        const {api,metadata}=loadEngine();
        if (new TextEncoder().encode(data.text).length>metadata.maxTextBytes) throw new Error('TEXT_TOO_LARGE');
        const green=data.green!==false;
        const next=new Map(), paragraphs=[];
        let issueCount=0, markerCount=0, checkedParagraphs=0;
        for(const p of self.pairificationParagraphs.split(data.text)){
            let entry=next.get(p.text)||cache.get(p.text);
            if(!entry){entry=analyzeParagraph(api,p.text);if(p.text.length)checkedParagraphs++;}
            if(!entry.green){
                entry.green=validateRanges((api.core.withGreenPairs || withGreenPairs)(entry.base,entry.pairs),p.text.length);
            }
            next.set(p.text,entry);
            paragraphs.push({text:p.text,issueCount:entry.issueCount,markerCount:entry.markerCount,firstIssueOffset:entry.firstIssueOffset,ranges:green?entry.green:entry.base,baseRanges:entry.base,greenRanges:entry.green});
            issueCount+=entry.issueCount;markerCount+=entry.markerCount;
        }
        cache=next;
        self.postMessage({ok:true,metadata,balanced:issueCount===0,issueCount,markerCount,paragraphs,checkedParagraphs});
    } catch(error) {
        const known=['ENGINE_UNAVAILABLE','INCOMPATIBLE_ENGINE','TEXT_TOO_LARGE','INVALID_TEXT','INVALID_REPORT','INVALID_RANGES'];
        self.postMessage({ok:false,error:known.includes(error.message)?error.message:'CHECK_FAILED'});
    }
};
