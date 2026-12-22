// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(() => {
    const input=document.getElementById('wikitext');
    const layer=document.getElementById('highlight-layer');
    const mirror=document.getElementById('highlight-mirror');
    const button=document.getElementById('check-text');
    const green=document.getElementById('green-pairs');
    const live=document.getElementById('live-check');
    const delay=document.getElementById('live-delay');
    const status=document.getElementById('check-status');
    const engine=document.getElementById('engine-info');
    const revisionLink=document.getElementById('engine-revision');
    const scriptDescription=document.getElementById('script-description');
    const size=document.getElementById('text-size');
    const draftWarning=document.getElementById('draft-warning');
    // These keys belong to the tab, even when account preferences move between stores.
    const draftKey='pairification.draft', viewKey='pairification.draftView';
    let savedDraft=null, draftTimer=null, draftSaveFailed=false;
    const limit=Number(input.dataset.maxBytes);
    let worker=null, timer=null, liveTimer=null, generation=0, paintGeneration=0, activated=false;
    let inflight=null, queued=null, cacheRevision=null, rendered=[];
    let previousText='', blocks=[], nextId=0, editHint=null, unchecked=0;
    const {split,remap}=globalThis.pairificationParagraphs;
    const classes=['','pf-context','pf-near','pf-error','pf-marker','pf-matched'];
    const encoder=new TextEncoder();
    const {messages,normalize}=globalThis.pairificationI18n;
    const preferences=globalThis.pairificationAccountSession;
    let ui=normalize(document.documentElement.lang), t=messages[ui];
    let statusKey='idle', statusKind='idle', result=null, metadata=null;
    const languageButtons=[...document.querySelectorAll('[data-language]')];
    function format(value){return new Intl.NumberFormat(ui==='ru'?'ru-RU':'en-US').format(value);}
    function renderStatus(){
        if(statusKey==='result' && result){
            const summary=result.balanced?t.clean:`${t.issues}: ${format(result.issueCount)}`;
            const markers=result.markerCount?`${t.markers}: ${format(result.markerCount)}`:'';
            status.textContent=result.firstIssueLine===null
                ? `${summary}${markers?` · ${markers}`:''}.`
                : `${summary}. ${t.firstIssueLine} ${format(result.firstIssueLine)}.${markers?` ${markers}.`:''}`;
        }else if(statusKey==='dirty')status.textContent=`${t.unchecked}: ${format(unchecked)}. ${live.checked?t.liveWaiting:t.checkAgain}`;
        else if(statusKey==='idle' && live.checked)status.textContent=input.value.length?t.liveWaiting:t.liveIdle;
        else status.textContent=t[statusKey] || t.CHECK_FAILED;
        status.dataset.state=statusKind;
    }
    function renderEngine(){
        engine.textContent=metadata?`${t.lastCheck} ${metadata.version}`:t.engine;
        if(metadata) revisionLink.textContent=`${t.revision} ${metadata.revisionId}`;
    }
    function setLanguage(value,save=false){
        ui=normalize(value);t=messages[ui];document.documentElement.lang=ui;document.title=t.title;
        for(const node of document.querySelectorAll('[data-i18n]'))node.textContent=t[node.dataset.i18n];
        scriptDescription.href=t.scriptUrl;
        for(const link of document.querySelectorAll('[data-launch]'))link.href=link.dataset.launch+'?ui='+ui;
        for(const b of languageButtons)b.setAttribute('aria-pressed',String(b.dataset.language===ui));
        document.querySelector('.language-switch').setAttribute('aria-label',t.language);
        document.querySelector('.sidebar').setAttribute('aria-label',t.sidebar);
        input.placeholder=t.placeholder;
        button.textContent=button.hasAttribute('aria-busy')?t.checking:t.check;
        renderStatus();renderEngine();updateSize();syncSize();
        if(save){
            try{globalThis.pairificationI18n.saveLanguage(ui);}catch{}
            try{const url=new URL(location.href);url.searchParams.set('ui',ui);history.replaceState(null,'',url);}catch{}
        }
    }
    function syncScroll(){layer.scrollTop=input.scrollTop;layer.scrollLeft=input.scrollLeft;}
    function saveDraft(){
        clearTimeout(draftTimer);draftTimer=null;
        const text=input.value;
        try{
            if(text){
                if(text!==savedDraft){
                    sessionStorage.setItem(draftKey,text);
                    savedDraft=text;
                }
                // Moving the caret or scrolling only writes this small record.
                sessionStorage.setItem(viewKey,JSON.stringify({
                    start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,
                    top:input.scrollTop,left:input.scrollLeft
                }));
            }else{
                sessionStorage.removeItem(draftKey);
                savedDraft=null;
                sessionStorage.removeItem(viewKey);
            }
            draftSaveFailed=false;
        }catch{draftSaveFailed=true;}
        draftWarning.hidden=!draftSaveFailed;
    }
    function restoreDraft(fromCache=false){
        let text,view;
        try{
            text=sessionStorage.getItem(draftKey);
            view=sessionStorage.getItem(viewKey);
        }catch{return;}
        // Keep an unsaved in-memory edit if the tab could not write it before leaving.
        if(fromCache && draftSaveFailed && text===savedDraft)return;
        savedDraft=text;
        if(!fromCache && input.value && input.value!==text)return;
        if(input.value!==(text??'')){
            input.value=text??'';
            if(fromCache)input.dispatchEvent(new Event('input',{bubbles:true}));
        }
        if(!text || !view)return;
        try{view=JSON.parse(view);}catch{return;}
        if(!view || typeof view!=='object')return;
        if(Number.isInteger(view.start) && Number.isInteger(view.end)){
            input.setSelectionRange(view.start,view.end,view.direction==='backward'?'backward':view.direction==='forward'?'forward':'none');
        }
        function restoreScroll(){
            if(Number.isFinite(view.top))input.scrollTop=view.top;
            if(Number.isFinite(view.left))input.scrollLeft=view.left;
            syncScroll();
        }
        restoreScroll();
        // The line-number gutter switches long documents to unwrapped text after
        // initialisation. Retry clamped offsets after layout, unless the user moved.
        const top=input.scrollTop,left=input.scrollLeft;
        if((top!==view.top || left!==view.left) && typeof requestAnimationFrame==='function'){
            requestAnimationFrame(()=>{
                if(input.value===text && input.scrollTop===top && input.scrollLeft===left)restoreScroll();
            });
        }
    }
    function syncSize(){layer.style.width=`${input.clientWidth}px`;layer.style.height=`${input.clientHeight}px`;syncScroll();}
    function setStatus(key,kind='idle'){statusKey=key;statusKind=kind;renderStatus();}
    function bytes(){return encoder.encode(input.value).length;}
    function updateSize(){const count=bytes();size.textContent=`${format(count)} / ${format(limit)} ${t.bytes}`;size.dataset.state=count>limit?'error':'idle';button.disabled=count>limit || !input.value.length;return count;}
    function busy(value){
        if(value)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy');
        button.textContent=value?t.checking:t.check;
    }
    function hideHighlights(){++paintGeneration;mirror.replaceChildren();layer.hidden=true;rendered=[];}
    // Keep occurrence identity and checked state separate from the rendered DOM.
    // Only a completed check can assign a result to an unchecked paragraph.
    function updateBlocks(text,hint){
        blocks=remap(previousText,text,blocks,hint).map(p=>p.id===undefined?{...p,id:++nextId}:p);
        previousText=text;
    }
    function showResult(){
        unchecked=blocks.filter(p=>p.text.length && !p.result).length;
        if(unchecked){setStatus('dirty');return;}
        const issueCount=blocks.reduce((n,p)=>n+(p.result?.issueCount||0),0);
        const markerCount=blocks.reduce((n,p)=>n+(p.result?.markerCount||0),0);
        const first=blocks.find(p=>Number.isSafeInteger(p.result?.firstIssueOffset));
        let firstIssueLine=null;
        if(first){
            const offset=first.from+first.result.firstIssueOffset;
            firstIssueLine=1;
            for(let newline=previousText.indexOf('\n');newline!==-1&&newline<offset;newline=previousText.indexOf('\n',newline+1))firstIssueLine++;
        }
        result={balanced:issueCount===0,issueCount,markerCount,firstIssueLine};
        setStatus('result',result.balanced?'success':'issues');
    }
    // Keep the same node for unchanged paragraphs. Text and separator lines
    // are always copied as text nodes, never interpreted as HTML.
    async function paint(text,items,allowYield=false){
        const serial=++paintGeneration, showGreen=green.checked;
        const old=new Map(rendered.map(p=>[p.id,p]));
        const next=[];let created=0;
        for(const p of items){
            if(paintGeneration!==serial)return false;
            const previous=old.get(p.id);
            const ranges=p.result?(showGreen?p.result.greenRanges:p.result.baseRanges):null;
            let node;
            if(previous && previous.text===p.text && previous.ranges===ranges)node=previous.node;
            else{
                node=document.createElement('span');
                let cursor=0;
                for(const r of ranges||[]){
                    if(cursor<r.from)node.append(document.createTextNode(p.text.slice(cursor,r.from)));
                    const mark=document.createElement('span');mark.className=classes[r.rank];mark.textContent=p.text.slice(r.from,r.to);node.append(mark);cursor=r.to;
                    if(allowYield && ++created%2500===0){await new Promise(resolve=>setTimeout(resolve,0));if(paintGeneration!==serial)return false;}
                }
                node.append(document.createTextNode(p.text.slice(cursor)));
            }
            next.push({...p,ranges,node});
        }
        if(paintGeneration!==serial)return false;
        const fragment=document.createDocumentFragment();let cursor=0;
        for(const p of next){
            if(cursor<p.from)fragment.append(document.createTextNode(text.slice(cursor,p.from)));
            fragment.append(p.node);cursor=p.to;
        }
        fragment.append(document.createTextNode(text.slice(cursor)+'\n'));
        mirror.replaceChildren(fragment);rendered=next;layer.hidden=false;syncSize();return true;
    }
    input.addEventListener('beforeinput',event=>{
        editHint={before:input.value,start:input.selectionStart,end:input.selectionEnd,type:event.inputType};
    });
    function changed(){
        cancelLiveCheck();
        ++generation;queued=null;
        const count=updateSize(),text=input.value;
        const hint=editHint?.before===previousText?editHint:null;editHint=null;
        busy(false);
        if(count>limit){blocks=[];previousText='';hideHighlights();setStatus('TEXT_TOO_LARGE','error');return;}
        updateBlocks(text,hint);
        if(!text.length){blocks=[];hideHighlights();setStatus('idle');return;}
        if(activated){void paint(text,blocks);showResult();}
        else setStatus('idle');
        scheduleLiveCheck();
    }
    input.addEventListener('input',()=>{
        clearTimeout(draftTimer);
        if(input.value)draftTimer=setTimeout(saveDraft,200);
        else saveDraft();
        changed();
    });
    window.addEventListener('pagehide',saveDraft);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')saveDraft();});
    input.addEventListener('scroll',syncScroll,{passive:true});
    function paintCurrentPairs(){
        if(activated && input.value.length && bytes()<=limit)void paint(input.value,blocks);
    }
    green.addEventListener('change',()=>{
        preferences.writePreference('green',String(green.checked));
        paintCurrentPairs();
    });
    if(typeof ResizeObserver==='function') new ResizeObserver(syncSize).observe(input);
    window.addEventListener('resize',syncSize);
    function destroyWorker(){if(worker)worker.terminate();worker=null;clearTimeout(timer);timer=null;inflight=null;}
    function failed(job,code){
        destroyWorker();
        if(job?.serial===generation){busy(false);setStatus(Object.hasOwn(t,code)?code:'CHECK_FAILED','error');}
        dispatch();
    }
    async function receive(job,data){
        if(job.serial!==generation)return;
        if(!data?.ok){failed(job,data?.error);return;}
        try{
            // Both display modes are returned, so toggling green pairs needs no check.
            const same=cacheRevision===data.metadata.revisionId;
            const parts=split(job.text);
            if(!Array.isArray(data.paragraphs)||parts.length!==data.paragraphs.length)throw new Error('INVALID_REPORT');
            if(parts.some((p,i)=>p.text!==data.paragraphs[i].text))throw new Error('INVALID_REPORT');
            blocks=parts.map((p,i)=>{
                const old=blocks[i], report=data.paragraphs[i];
                if(!Array.isArray(report.baseRanges)||!Array.isArray(report.greenRanges))throw new Error('INVALID_REPORT');
                return {...p,id:old?.id??++nextId,result:(same&&old?.text===p.text&&old.result)||report};
            });
            previousText=job.text;cacheRevision=data.metadata.revisionId;
            // Update state before painting, so a subsequent edit can retain
            // unaffected checked paragraphs even during a large render.
            const painted=paint(job.text,blocks,true);
            busy(false);showResult();
            metadata=data.metadata;renderEngine();
            revisionLink.href=`https://meta.wikimedia.org/wiki/Special:PermanentLink/${data.metadata.revisionId}`;
            revisionLink.hidden=false;
            await painted;
        }catch{if(job.serial===generation)failed(job,'CHECK_FAILED');}
    }
    function dispatch(){
        if(inflight||!queued)return;
        const job=queued;queued=null;
        if(job.serial!==generation)return;
        try{
            if(!worker){
                worker=new Worker('/assets/checker-worker.js');
                const active=worker;
                worker.onerror=()=>{if(worker===active)failed(inflight,'CHECK_FAILED');};
                worker.onmessage=async ({data})=>{
                    if(worker!==active||!inflight)return;
                    const done=inflight;inflight=null;clearTimeout(timer);timer=null;
                    // A stale response never paints over a newer edit. The
                    // worker still keeps its valid cache for the next request.
                    await receive(done,data);
                    dispatch();
                };
            }
            inflight=job;timer=setTimeout(()=>failed(job,'TIMEOUT'),30000);
            worker.postMessage({text:job.text,green:job.green});
        }catch{failed(job,'CHECK_FAILED');}
    }
    function check(automatic=false){
        cancelLiveCheck();
        const serial=++generation;queued=null;
        if(!input.value.length||updateSize()>limit)return;
        updateBlocks(input.value,null);
        activated=true;busy(true);setStatus('busy','busy');
        queued={serial,text:input.value,green:green.checked,automatic};dispatch();
    }
    function cancelLiveCheck(){
        clearTimeout(liveTimer);liveTimer=null;
    }
    function delayMs(){
        const value=Number(delay.value);
        return delay.value!=='' && Number.isFinite(value)?Math.max(0,Math.round(value)):Number(delay.defaultValue);
    }
    function waitForCheck(remaining){
        // Browser timers accept at most a signed 32-bit delay per call.
        const interval=Math.min(remaining,2147483647);
        liveTimer=setTimeout(()=>{
            if(remaining>interval)waitForCheck(remaining-interval);
            else check(true);
        },interval);
    }
    function scheduleLiveCheck(){
        if(!live.checked || button.disabled || statusKey==='result' ||
            queued?.serial===generation || inflight?.serial===generation)return;
        waitForCheck(delayMs());
    }
    function applyLiveMode(){
        cancelLiveCheck();
        delay.disabled=!live.checked;
        if(live.checked){
            scheduleLiveCheck();
        }else{
            if(queued?.automatic || (inflight?.automatic && inflight.serial===generation))changed();
        }
        renderStatus();
    }
    live.addEventListener('change',()=>{
        preferences.writePreference('live',String(live.checked));
        applyLiveMode();
    });
    delay.addEventListener('input',()=>{
        const ms=Number(delay.value);
        if(delay.value!=='' && Number.isInteger(ms) && ms>=0)preferences.writePreference('delay',String(ms));
        if(liveTimer!==null){cancelLiveCheck();scheduleLiveCheck();}
    });
    delay.addEventListener('change',()=>{
        delay.value=String(delayMs());
        preferences.writePreference('delay',delay.value);
    });
    function restorePreferences(){
        const showGreen=preferences.readPreference('green')!=='false';
        const auto=preferences.readPreference('live')==='true';
        const savedDelay=preferences.readPreference('delay'),ms=Number(savedDelay);
        const wait=savedDelay?.trim() && Number.isInteger(ms) && ms>=0?String(ms):delay.defaultValue;
        if(green.checked!==showGreen){
            green.checked=showGreen;
            paintCurrentPairs();
        }
        delay.disabled=!auto;
        if(live.checked!==auto || delay.value!==wait){
            live.checked=auto;delay.value=wait;
            applyLiveMode();
        }
    }
    button.addEventListener('click',()=>check());
    for(const b of languageButtons)b.addEventListener('click',()=>setLanguage(b.dataset.language,true));
    const explicit=new URLSearchParams(location.search).get('ui');
    restoreDraft();
    setLanguage(explicit==='ru'||explicit==='en'?explicit:globalThis.pairificationI18n.loadLanguage()||ui);
    restorePreferences();
    if(input.value)changed();
    window.addEventListener('pageshow',event=>{
        // History traversal can also recreate the document and restore native
        // textarea state from an older visit, without using the back/forward cache.
        const navigation=globalThis.performance?.getEntriesByType?.('navigation')?.[0];
        const fromHistory=event.persisted || navigation?.type==='back_forward';
        if(fromHistory)restoreDraft(true);
        restorePreferences();
        if(input.value!==previousText)changed();
    });
    window.addEventListener('storage',restorePreferences);
})();
