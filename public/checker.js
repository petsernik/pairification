// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(() => {
    const input=document.getElementById('wikitext');
    const layer=document.getElementById('highlight-layer');
    const mirror=document.getElementById('highlight-mirror');
    const button=document.getElementById('check-text');
    const green=document.getElementById('green-pairs');
    const status=document.getElementById('check-status');
    const engine=document.getElementById('engine-info');
    const revisionLink=document.getElementById('engine-revision');
    const scriptDescription=document.getElementById('script-description');
    const size=document.getElementById('text-size');
    const limit=Number(input.dataset.maxBytes);
    let worker=null, timer=null, generation=0, paintGeneration=0, activated=false;
    let inflight=null, queued=null, cacheRevision=null, rendered=[];
    let previousText='', blocks=[], nextId=0, editHint=null, unchecked=0;
    const {split,remap}=globalThis.pairificationParagraphs;
    const classes=['','pf-context','pf-near','pf-error','pf-marker','pf-matched'];
    const encoder=new TextEncoder();
    const {messages,normalize}=globalThis.pairificationI18n;
    let ui=normalize(document.documentElement.lang), t=messages[ui];
    let statusKey='idle', statusKind='idle', result=null, metadata=null;
    const languageButtons=[...document.querySelectorAll('[data-language]')];
    function format(value){return new Intl.NumberFormat(ui==='ru'?'ru-RU':'en-US').format(value);}
    function renderStatus(){
        if(statusKey==='result' && result){
            const markers=result.markerCount?` · ${t.markers}: ${format(result.markerCount)}`:'';
            status.textContent=(result.balanced?t.clean:`${t.issues}: ${format(result.issueCount)}`)+markers+'.';
        }else if(statusKey==='dirty')status.textContent=`${t.unchecked}: ${format(unchecked)}. ${t.checkAgain}`;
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
            // Persist only the language preference, never the user's text.
            try{globalThis.pairificationI18n.saveLanguage(ui);}catch{}
            try{const url=new URL(location.href);url.searchParams.set('ui',ui);history.replaceState(null,'',url);}catch{}
        }
    }
    function syncScroll(){layer.scrollTop=input.scrollTop;layer.scrollLeft=input.scrollLeft;}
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
    // Only an explicit check can assign a result to an unchecked paragraph.
    function updateBlocks(text,hint){
        blocks=remap(previousText,text,blocks,hint).map(p=>p.id===undefined?{...p,id:++nextId}:p);
        previousText=text;
    }
    function showResult(){
        unchecked=blocks.filter(p=>p.text.length && !p.result).length;
        if(unchecked){setStatus('dirty');return;}
        const issueCount=blocks.reduce((n,p)=>n+(p.result?.issueCount||0),0);
        const markerCount=blocks.reduce((n,p)=>n+(p.result?.markerCount||0),0);
        result={balanced:issueCount===0,issueCount,markerCount};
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
        ++generation;queued=null;
        const count=updateSize(),text=input.value;
        const hint=editHint?.before===previousText?editHint:null;editHint=null;
        busy(false);
        if(count>limit){blocks=[];previousText='';hideHighlights();setStatus('TEXT_TOO_LARGE','error');return;}
        updateBlocks(text,hint);
        if(!text.length){blocks=[];hideHighlights();setStatus('idle');return;}
        if(!activated){setStatus('idle');return;}
        // No worker request, no debounce, no recoloring of dirty paragraphs.
        // Invalidate even if the user later restores the old text.
        void paint(text,blocks);showResult();
    }
    input.addEventListener('input',changed);
    input.addEventListener('scroll',syncScroll,{passive:true});
    green.addEventListener('change',()=>{if(activated && input.value.length && bytes()<=limit)void paint(input.value,blocks);});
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
            // Only results for the current explicit request can color text.
            // Both display modes are returned, so the checkbox never checks it.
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
            revisionLink.href=`https://meta.wikimedia.org/w/index.php?title=User:Petsernik/pairifier.js&oldid=${data.metadata.revisionId}`;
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
    function enqueue(serial){
        if(serial!==generation||!input.value.length||updateSize()>limit)return;
        queued={serial,text:input.value,green:green.checked};dispatch();
    }
    function check(){
        const serial=++generation;queued=null;
        if(!input.value.length||updateSize()>limit)return;
        updateBlocks(input.value,null);
        activated=true;busy(true);setStatus('busy','busy');
        enqueue(serial);
    }
    button.addEventListener('click',check);
    for(const b of languageButtons)b.addEventListener('click',()=>setLanguage(b.dataset.language,true));
    const explicit=new URLSearchParams(location.search).get('ui');
    setLanguage(explicit==='ru'||explicit==='en'?explicit:globalThis.pairificationI18n.loadLanguage()||ui);
})();
