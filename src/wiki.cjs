// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const { id } = require('./domain.cjs');
const { version } = require('../package.json');

class WikiError extends Error {
    constructor(code, message) { super(message); this.name='WikiError'; this.code=code; }
}

function retryDelay(value, now = Date.now()) {
    if (value === null || value === undefined) return 0;
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    const time = Date.parse(value);
    return Number.isFinite(time) ? Math.max(0, time-now) : 0;
}

async function readJson(response, maxBytes) {
    const length = Number(response.headers.get('content-length') || 0);
    if (length > maxBytes) {
        await response.body?.cancel();
        throw new WikiError('RESPONSE_TOO_LARGE','MediaWiki response exceeds size budget');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new WikiError('BAD_JSON','Empty MediaWiki response');
    const chunks=[];
    let bytes=0;
    try {
        for (;;) {
            const {done,value}=await reader.read();
            if(done) break;
            bytes+=value.byteLength;
            if(bytes>maxBytes) throw new WikiError('RESPONSE_TOO_LARGE','MediaWiki response exceeds size budget');
            chunks.push(value);
        }
    } finally { await reader.cancel().catch(()=>{}); }
    try { return JSON.parse(Buffer.concat(chunks,bytes).toString('utf8')); }
    catch { throw new WikiError('BAD_JSON','MediaWiki did not return JSON'); }
}

class WikiClient {
    constructor(config, repository, {fetchImpl=fetch, sleepImpl=sleep, now=Date.now}={}) {
        this.config=config; this.repository=repository;
        this.fetch=fetchImpl; this.sleep=sleepImpl; this.now=now;
        this.nextAllowed=0; this.busy=false;
    }

    async query(parameters,{maxBytes=16*1024*1024,apiUrl=this.config.wikiApi,raw=false}={}) {
        if(this.busy) throw new WikiError('CONCURRENT_REQUEST','Only one MediaWiki request at a time');
        this.busy=true;
        try {
            const url=new URL(apiUrl);
            url.search=new URLSearchParams({action:'query',format:'json',formatversion:'2',maxlag:'5',maxage:'0',smaxage:'0',...parameters});
            for(let attempt=0;attempt<3;attempt++) {
                const wait=Math.max(0,this.nextAllowed-this.now());
                if(wait>60000) throw new WikiError('RETRY_LATER','MediaWiki busy; retry deferred to another maintenance run');
                if(wait) await this.sleep(wait);
                if(!await this.repository.budget('wiki_requests',1,this.config.apiDailyLimit)) {
                    throw new WikiError('DAILY_BUDGET','Daily MediaWiki request budget reached');
                }
                const started=this.now();
                let response, body, networkError;
                try {
                    response=await this.fetch(url,{
                        headers:{'User-Agent':`PairifierToolforge/${version} (${new URL(this.config.contactUrl).href}; ${this.config.publicUrl})`,Accept:'application/json'},
                        signal:AbortSignal.timeout(20000), redirect:'error'
                    });
                    // Busy responses may be HTML. Their HTTP status still controls backoff.
                    if(response.status===429 || response.status===503) await response.body?.cancel();
                    else body=await readJson(response,maxBytes);
                } catch(error) { networkError=error; }
                finally {
                    this.nextAllowed=this.now()+(this.now()-started>1000?Math.max(5000,this.config.apiGapMs):this.config.apiGapMs);
                }
                const code=body?.error?.code;
                const retryable=Boolean(networkError && !['RESPONSE_TOO_LARGE','BAD_JSON'].includes(networkError.code)) ||
                    response?.status===429 || response?.status===503 || ['maxlag','ratelimited','readonly'].includes(code);
                if(retryable) {
                    const pause=Math.max(5000*2**attempt,retryDelay(response?.headers.get('retry-after'),this.now()));
                    // Retain the cooldown even on the final attempt, so another
                    // maintenance process cannot immediately retry upstream.
                    this.nextAllowed=Math.max(this.nextAllowed,this.now()+Math.min(Number.isFinite(pause)?pause:86400000,86400000));
                    if(attempt===2 || pause>60000) throw new WikiError('RETRY_LATER','MediaWiki busy; retry deferred to another maintenance run');
                    continue;
                }
                if(networkError) throw networkError;
                if(!response.ok) throw new WikiError('HTTP_ERROR',`MediaWiki HTTP ${response.status}`);
                if(body.error) throw new WikiError('API_ERROR',`MediaWiki API ${String(body.error.code).slice(0,80)}`);
                if(raw) { if(!body.query || typeof body.query!=='object') throw new WikiError('BAD_RESPONSE','Missing query'); return body; }
                if(!body.query || !Array.isArray(body.query.pages)) throw new WikiError('BAD_RESPONSE','Missing query.pages');
                return body.query.pages;
            }
            throw new WikiError('RETRY_LATER','MediaWiki request failed');
        } finally { this.busy=false; }
    }

    async scriptMetadata() {
        const pages=await this.query({prop:'revisions',titles:this.config.scriptTitle,rvprop:'ids|timestamp'}, {maxBytes:256000,apiUrl:this.config.scriptApi});
        const page=pages[0];
        if(!page || page.missing || page.title!==this.config.scriptTitle || !page.revisions?.[0]) {
            throw new WikiError('SCRIPT_MISSING','Configured analyzer wiki page is unavailable');
        }
        return {pageId:id(page.pageid),revisionId:id(page.revisions[0].revid),timestamp:page.revisions[0].timestamp};
    }

    async scriptSource(revisionId) {
        const pages=await this.query({prop:'revisions',revids:String(id(revisionId)),rvprop:'ids|content|contentmodel',rvslots:'main'}, {maxBytes:8000000,apiUrl:this.config.scriptApi});
        const page=pages[0], revision=page?.revisions?.[0], slot=revision?.slots?.main;
        if(page?.title!==this.config.scriptTitle || revision?.revid!==revisionId ||
            !slot || typeof slot.content!=='string' || slot.texthidden!==undefined || revision.texthidden!==undefined) {
            throw new WikiError('SCRIPT_UNAVAILABLE','Exact analyzer revision was not returned');
        }
        if(Buffer.byteLength(slot.content,'utf8')>2000000) throw new WikiError('SCRIPT_TOO_LARGE','Analyzer source exceeds size budget');
        return slot.content;
    }

    async page(pageId) {
        const pages=await this.query({prop:'info|revisions',pageids:String(id(pageId)),rvprop:'ids|timestamp|content|contentmodel',rvslots:'main'});
        const page=pages.find(p=>Number(p.pageid)===pageId) || pages[0];
        if(!page || page.missing===true || page.invalid===true) return {unavailable:true,reason:'missing'};
        if(Number(page.pageid)!==pageId) throw new WikiError('WRONG_PAGE','MediaWiki returned a different page');
        if(page.ns!==0 || page.redirect===true) return {unavailable:true,reason:page.ns!==0?'namespace':'redirect',title:page.title,revisionId:page.lastrevid};
        const revision=page.revisions?.[0],slot=revision?.slots?.main;
        if(!revision || !slot || typeof slot.content!=='string' || slot.texthidden!==undefined || revision.texthidden!==undefined) {
            throw new WikiError('TEXT_UNAVAILABLE','Published wikitext could not be read');
        }
        if((slot.contentmodel || revision.contentmodel || page.contentmodel)!=='wikitext') {
            return {unavailable:true,reason:'contentmodel',title:page.title,revisionId:revision.revid};
        }
        if(Buffer.byteLength(slot.content,'utf8')>this.config.maxTextBytes) throw new WikiError('TEXT_TOO_LARGE','Published page exceeds configured text budget');
        return {pageId,title:page.title,revisionId:id(revision.revid),text:slot.content,timestamp:revision.timestamp};
    }
}

module.exports={WikiClient,WikiError,readJson,retryDelay};
