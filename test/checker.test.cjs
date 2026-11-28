// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {once}=require('node:events');
const vm=require('node:vm');
const path=require('node:path');
const {createServer}=require('../src/server.cjs');
const workerSource=readFileSync(path.join(__dirname,'../public/checker-worker.js'),'utf8');
const paragraphSource=readFileSync(path.join(__dirname,'../public/paragraphs.js'),'utf8');
const {split,plan,remap}=require('../public/paragraphs.js');
const uiSource=readFileSync(path.join(__dirname,'../public/checker.js'),'utf8');
const source=`module.exports={apiVersion:1,version:'fixture',check(text){
    if(text==='balanced') return {balanced:true,errors:[],markers:[],pairs:[{from:0,to:1}]};
    if(text==='bad') return {balanced:true,errors:[{}]};
    const n=text.length;return {balanced:false,errors:Array(80).fill({index:1}),markers:[{from:4,to:5,rank:4}],pairs:[{from:0,to:1},{from:1,to:2},{from:2,to:3},{from:3,to:4},{from:4,to:5},{from:5,to:6}]};
},core:{highlightRanges(report,text){if(report.balanced)return [];return [{from:1,to:2,rank:3},{from:2,to:3,rank:2},{from:3,to:4,rank:1},...report.markers];}}};`;
const row={revision_id:123,version:'fixture',api_version:1,source,sha256:createHash('sha256').update(source).digest('hex')};
async function serve(t, engine=row) {
    let reads=0;const repository={engine:async()=>{reads++;return engine;}};
    const server=createServer({secret:'a'.repeat(64),languages:['ru'],maxTextBytes:2100000},new Map([['ru',repository]]));
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
    return {base:`http://127.0.0.1:${server.address().port}`,reads:()=>reads};
}
function workerSession(engineScript) {
    let result,imports=0;const context=vm.createContext({TextEncoder,postMessage:r=>{result=r;}});
    context.self=context;context.importScripts=url=>{
        if(url==='/assets/paragraphs.js'){vm.runInContext(paragraphSource,context);return;}
        assert.equal(url,'/assets/pairifier-engine.js');imports++;
        if(!engineScript)throw new Error('unavailable');vm.runInContext(engineScript,context);
    };
    vm.runInContext(workerSource,context);
    return {run(data){context.onmessage({data});return JSON.parse(JSON.stringify(result));},imports:()=>imports};
}
function workerRun(engineScript,data){return workerSession(engineScript).run(data);}
test('home loads local assets, reserves an editable fixed viewport and preserves JSON',async t=>{
    const {base,reads}=await serve(t);
    const html=await fetch(base+'/',{headers:{Accept:'text/html'}});
    const body=await html.text();
    assert.match(body,/<textarea id="wikitext"[^>]+data-max-bytes="2100000"/);
    assert.match(body,/<button id="check-text"[^>]+>Check text<\/button>/);
    assert.match(body,/<aside class="sidebar"/);
    assert.match(body,/https:\/\/github\.com\/petsernik\/pairification/);
    assert.match(html.headers.get('content-security-policy'),/worker-src 'self'; connect-src 'none'/);
    for(const asset of ['checker.css','checker.js','checker-worker.js','paragraphs.js']){
        const response=await fetch(base+'/assets/'+asset);assert.equal(response.status,200);assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.equal(response.headers.get('cross-origin-resource-policy'),'same-origin');
    }
    assert.match(await (await fetch(base+'/assets/checker.css')).text(),/\.editor\{[^}]+height:clamp\(/);
    assert.equal((await (await fetch(base+'/')).json()).version,'0.2.3');assert.equal(reads(),0);
});
test('active verified engine is loaded only once in the cache window and full highlights use native core',async t=>{
    const {base,reads}=await serve(t);const response=await fetch(base+'/assets/pairifier-engine.js');
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
    const js=await response.text();assert.ok(js.includes(source));
    const report=workerRun(js,{text:'😀abcdefghij',green:true});
    assert.equal(report.ok,true);assert.equal(report.issueCount,80);assert.equal(report.markerCount,1);assert.equal(report.metadata.revisionId,123);
    assert.deepEqual(report.paragraphs[0].ranges,[{from:0,to:1,rank:5},{from:1,to:2,rank:3},{from:2,to:3,rank:2},{from:3,to:4,rank:5},{from:4,to:5,rank:4},{from:5,to:6,rank:5}]);
    const noGreen=workerRun(js,{text:'😀abcdefghij',green:false});
    assert.deepEqual(noGreen.paragraphs[0].ranges,[{from:1,to:2,rank:3},{from:2,to:3,rank:2},{from:3,to:4,rank:1},{from:4,to:5,rank:4}]);
    const clean=workerRun(js,{text:'balanced',green:true});assert.equal(clean.balanced,true);assert.deepEqual(clean.paragraphs[0].ranges,[{from:0,to:1,rank:5}]);
    assert.equal((await fetch(base+'/assets/pairifier-engine.js')).status,200);assert.equal(reads(),1);
});
test('engine absence or digest mismatch fails closed; no submitted text endpoint',async t=>{
    const absent=await serve(t,null);assert.equal((await fetch(absent.base+'/assets/pairifier-engine.js')).status,503);
    const corrupt=await serve(t,{...row,sha256:'0'.repeat(64)});assert.equal((await fetch(corrupt.base+'/assets/pairifier-engine.js')).status,503);
    assert.equal((await fetch(corrupt.base+'/assets/pairifier-engine.js',{method:'POST',body:'private input'})).status,404);
    assert.deepEqual(workerRun(null,{text:'input'}),{ok:false,error:'ENGINE_UNAVAILABLE'});
});
test('checker fails clearly for incompatible API, contradictory report and oversized text',()=>{
    const prefix=`globalThis.__pairificationEngine={version:'fixture',revisionId:123,maxTextBytes:12};\n`;
    assert.deepEqual(workerRun(prefix+source,{text:'bad'}),{ok:false,error:'INVALID_REPORT'});
    assert.deepEqual(workerRun(prefix+source,{text:'я'.repeat(7)}),{ok:false,error:'TEXT_TOO_LARGE'});
    assert.deepEqual(workerRun(prefix+`module.exports={apiVersion:1,version:'fixture',check(){}};`,{text:'abc'}),{ok:false,error:'INCOMPATIBLE_ENGINE'});
    assert.deepEqual(workerRun(prefix+source.replace('from:1,to:2,rank:3','from:1,to:100,rank:3'),{text:'abcdefghij'}),{ok:false,error:'INVALID_RANGES'});
});
// The UI module must not send input to network, capture keys, or parse input as HTML.
test('UI uses a worker and ordinary textarea input/scroll listeners, not navigation keys or HTML injection',()=>{
    assert.match(uiSource,/new Worker\('\/assets\/checker-worker\.js'\)/);
    assert.match(uiSource,/worker\.postMessage\(\{text:job\.text,green:job\.green\}\)/);
    assert.match(uiSource,/input\.addEventListener\('scroll',syncScroll/);
    assert.doesNotMatch(uiSource,/addEventListener\(['"]key|preventDefault\(|\.innerHTML|\bfetch\(|XMLHttpRequest|localStorage|sessionStorage/);
    assert.match(uiSource,/document\.createTextNode/);
});

test('both interface languages render complete HTML without enabling another wiki',async t=>{
    const {base}=await serve(t);
    const get=async ui=>(await fetch(base+'/?ui='+ui,{headers:{Accept:'text/html'}})).text();
    const ru=await get('ru'),en=await get('en');
    assert.match(ru,/<html lang="ru">/);assert.match(en,/<html lang="en">/);
    assert.match(ru,/data-language="ru" aria-pressed="true"/);
    assert.match(en,/data-language="en" aria-pressed="true"/);
    assert.match(en,/>Check text<\/button>/);assert.match(en,/Highlight matched pairs/);
    assert.match(en,/Your text is not sent to the server/);
    assert.match(en,/href="\/wikipedia\/ru\/randomPage\?ui=en"/);
    assert.doesNotMatch(en,/\/wikipedia\/en\/randomPage/);
    assert.match(await get('invalid'),/<html lang="en">/);
    const defaultHtml=await (await fetch(base+'/',{headers:{Accept:'text/html'}})).text();
    assert.match(defaultHtml,/<html lang="en">/);
    assert.match(defaultHtml,/data-language="en" aria-pressed="true"/);
    assert.match(ru,/href="\/wikipedia\/ru\/randomPage\?ui=ru"/);
    assert.match(en, /id="script-description" href="https:\/\/meta\.wikimedia\.org\/wiki\/User:Petsernik\/pairifier"/);
    assert.ok(ru.includes('id="script-description" href="https://ru.wikipedia.org/wiki/'+encodeURIComponent('Участник')+':Petsernik/'+encodeURIComponent('Скрипт-Парофикатор')+'"'));
    assert.match(en, /<span data-i18n="license">License<\/span>: <a[^>]*>AGPL-3\.0-or-later<\/a>/);
    assert.match(ru, /<span data-i18n="license">Лицензия<\/span>: <a[^>]*>AGPL-3\.0-or-later<\/a>/);
    const {messages}=require('../public/i18n.js');
    assert.deepEqual(Object.keys(messages.ru).sort(),Object.keys(messages.en).sort());
    const json=await (await fetch(base+'/?ui=en')).json();assert.deepEqual(Object.keys(json.languages),['ru']);
    assert.equal(json.version,'0.2.3');
});

function uiFixture(){
    const listeners={},storage=new Map(),nodes={};
    function make(id){return {id,dataset:{},style:{},attributes:new Map(),children:[],value:'',textContent:'',hidden:false,clientWidth:600,clientHeight:280,scrollTop:0,scrollLeft:0,
        addEventListener(name,cb){listeners[id+':'+name]=cb;},setAttribute(k,v){this.attributes.set(k,v);},removeAttribute(k){this.attributes.delete(k);},hasAttribute(k){return this.attributes.has(k);},
        append(node){this.children.push(node);},replaceChildren(...nodes){this.children=nodes;}};}
    const ids=['wikitext','highlight-layer','highlight-mirror','check-text','green-pairs','check-status','engine-info','engine-revision','script-description','license','text-size','nav','aside','ru','en','title','launch'];
    for(const id of ids)nodes[id]=make(id);
    nodes.wikitext.dataset.maxBytes='2100000';nodes['green-pairs'].checked=true;nodes['check-status'].dataset.state='idle';nodes.ru.dataset.language='ru';nodes.en.dataset.language='en';nodes.title.dataset.i18n='heading';nodes.license.dataset.i18n='license';nodes.launch.dataset.launch='/wikipedia/ru/randomPage';
    const document={documentElement:{lang:'en'},getElementById:id=>nodes[id],querySelector:s=>s==='.sidebar'?nodes.aside:nodes.nav,querySelectorAll:s=>s==='[data-language]'?[nodes.ru,nodes.en]:s==='[data-i18n]'?[nodes.title,nodes.license]:[nodes.launch],createDocumentFragment:()=>make('fragment'),createTextNode:text=>({textContent:text}),createElement:()=>make('span')};
    let instance, requests=[];
    class Worker{constructor(){instance=this;}terminate(){}postMessage(value){this.input=value;requests.push(value);}}
    const context=vm.createContext({document,location:{href:'http://localhost/',search:''},history:{replaceState(){}},URL,URLSearchParams,TextEncoder,Intl,Worker,setTimeout,clearTimeout,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},window:{addEventListener(){}}});
    vm.runInContext(readFileSync(path.join(__dirname,'../public/i18n.js'),'utf8'),context);
    vm.runInContext(paragraphSource,context);
    vm.runInContext(uiSource,context);
    return {nodes,listeners,storage,requests,instance:()=>instance};
}
function fixtureResult(texts){
    const paragraphs=texts.map(text=>{
        const baseRanges=text.startsWith('«')?[{from:0,to:1,rank:3}]:[];
        const greenRanges=baseRanges.length?baseRanges:text.startsWith('(')?[{from:0,to:1,rank:5}]:[];
        return {text,issueCount:baseRanges.length,markerCount:0,ranges:greenRanges,baseRanges,greenRanges};
    });
    const issueCount=paragraphs.reduce((n,p)=>n+p.issueCount,0);
    return {ok:true,balanced:issueCount===0,issueCount,markerCount:0,paragraphs,metadata:{version:'fixture',revisionId:123}};
}
test('language switch preserves text, active highlights and result; saves only language',async()=>{
    const {nodes,listeners,storage,instance}=uiFixture();
    nodes.wikitext.value='«example';listeners['wikitext:input']();listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['«example'])});
    const painted=nodes['highlight-mirror'].children;
    listeners['en:click']();
    assert.equal(nodes.wikitext.value,'«example');assert.equal(nodes['highlight-mirror'].children,painted);assert.equal(nodes['highlight-layer'].hidden,false);
    assert.equal(nodes['check-status'].textContent,'Pairing errors: 1.');assert.equal(nodes['check-text'].textContent,'Check text');assert.equal(nodes.en.attributes.get('aria-pressed'),'true');assert.equal(nodes['engine-revision'].textContent,'revision 123');
    assert.equal(nodes.launch.href,'/wikipedia/ru/randomPage?ui=en');assert.deepEqual([...storage],[['pairification.uiLanguage','en']]);
    assert.equal(nodes['script-description'].href,'https://meta.wikimedia.org/wiki/User:Petsernik/pairifier');assert.equal(nodes.license.textContent,'License');
    listeners['ru:click']();assert.equal(nodes['script-description'].href,'https://ru.wikipedia.org/wiki/'+encodeURIComponent('Участник')+':Petsernik/'+encodeURIComponent('Скрипт-Парофикатор'));assert.equal(nodes.license.textContent,'Лицензия');assert.equal(nodes['check-status'].textContent,'Нарушений: 1.');assert.equal(nodes.ru.attributes.get('aria-pressed'),'true');
});

test('paragraph boundaries match Pairifier: whitespace, comments, CRLF and literal offsets',()=>{
    const text='😀first\ncontinued\r\n \t<!-- comment\nline -->\r\nsecond\n\nthird\n\n';
    const blocks=split(text);
    assert.deepEqual(blocks.map(p=>p.text),['😀first\ncontinued','second','third','']);
    for(const p of blocks)assert.equal(text.slice(p.from,p.to),p.text);
    const cache=new Map([['second',{ranges:[{from:0,to:1,rank:3}]}]]);
    const moved=plan('longer\n\nsecond',cache);
    assert.equal(moved[0].result,null);assert.equal(moved[1].result,cache.get('second'));assert.equal(moved[1].from,8);
});
const incrementalEngine=`globalThis.__pairificationEngine={version:'fixture',revisionId:123,maxTextBytes:2100000};
module.exports={apiVersion:1,version:'fixture',check(text){
    const error=text.startsWith('«')&&!text.endsWith('»');
    return {balanced:!error,errors:error?[{index:0}]:[],markers:[],pairs:!error&&text.startsWith('«')?[{from:0,to:1},{from:text.length-1,to:text.length}]:[]};
},core:{highlightRanges(report){return report.balanced?[]:[{from:0,to:1,rank:3}];}}};`;
test('worker checks only changed paragraphs and reuses local ranges after moves, duplicates and green toggle',()=>{
    const w=workerSession(incrementalEngine);
    const a=w.run({text:'«one\n\n«two\n\n«three»',green:true});
    assert.equal(a.checkedParagraphs,3);assert.equal(a.issueCount,2);
    const b=w.run({text:'«one is fixed»\n\n«two\n\n«three»',green:true});
    assert.equal(b.checkedParagraphs,1);assert.equal(b.issueCount,1);
    assert.deepEqual(b.paragraphs[1],a.paragraphs[1]);assert.deepEqual(b.paragraphs[2],a.paragraphs[2]);
    const moved=w.run({text:'«three»\n\n«two\n\n«two',green:true});
    assert.equal(moved.checkedParagraphs,0);assert.equal(moved.issueCount,2);
    assert.deepEqual(moved.paragraphs[0],a.paragraphs[2]);
    const toggled=w.run({text:'«three»\n\n«two\n\n«two',green:false});
    assert.equal(toggled.checkedParagraphs,0);assert.deepEqual(toggled.paragraphs[0].ranges,[]);assert.equal(toggled.issueCount,2);
    assert.equal(w.imports(),1);
});
test('split or merged paragraphs are checked afresh, unaffected paragraphs stay cached',()=>{
    const w=workerSession(incrementalEngine);
    w.run({text:'«one\ncontinued\n\n«two'});
    const divided=w.run({text:'«one\n\ncontinued\n\n«two'});
    assert.equal(divided.checkedParagraphs,2);assert.equal(divided.paragraphs.length,3);
    const merged=w.run({text:'«one\ncontinued\n\n«two'});
    assert.equal(merged.checkedParagraphs,1);assert.equal(merged.paragraphs.length,2);
    const empty=w.run({text:'\n\n'});assert.equal(empty.checkedParagraphs,0);assert.equal(empty.balanced,true);
});
test('editing clears only the changed paragraph until an explicit check; unchanged nodes survive',async()=>{
    const {nodes,listeners,requests,instance}=uiFixture();
    const spans=()=>nodes['highlight-mirror'].children[0].children.filter(n=>n.id==='span');
    nodes.wikitext.value='«one\n\n«two\n\n«three';listeners['wikitext:input']();listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['«one','«two','«three'])});
    const [one,two,three]=spans();
    nodes.wikitext.value='«one changed\n\n«two\n\n«three';listeners['wikitext:input']();
    const [dirty,keptTwo,keptThree]=spans();
    assert.notEqual(dirty,one);assert.equal(dirty.children.length,1);assert.equal(keptTwo,two);assert.equal(keptThree,three);
    assert.match(nodes['check-status'].textContent,/Unchecked paragraphs: 1/);
    assert.equal(nodes['check-text'].hasAttribute('aria-busy'),false);
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.equal(requests.length,1);
    assert.equal(spans()[0],dirty);
    listeners['check-text:click']();
    assert.equal(requests.length,2);
    assert.equal(instance().input.text,nodes.wikitext.value);
    await instance().onmessage({data:fixtureResult(['«one changed','«two','«three'])});
    const [recolored,finalTwo,finalThree]=spans();
    assert.notEqual(recolored,dirty);assert.equal(recolored.children[0].className,'pf-error');assert.equal(finalTwo,two);assert.equal(finalThree,three);
    assert.equal(nodes['check-status'].textContent,'Pairing errors: 3.');
});
test('undo and matching another paragraph never restore unchecked highlights',async()=>{
    const {nodes,listeners,requests,instance}=uiFixture();
    const spans=()=>nodes['highlight-mirror'].children[0].children.filter(n=>n.id==='span');
    const edit=text=>{nodes.wikitext.value=text;listeners['wikitext:input']();};
    edit('«one\n\n«two');listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['«one','«two'])});
    const second=spans()[1];
    edit('«two\n\n«two');assert.equal(spans()[0].children.length,1);assert.equal(spans()[1],second);
    edit('«one\n\n«two');assert.equal(spans()[0].children.length,1);assert.equal(spans()[1],second);
    assert.equal(requests.length,1);
});
test('split and merge remove only affected highlights, including after a language change',async()=>{
    const {nodes,listeners,requests,instance}=uiFixture();
    const spans=()=>nodes['highlight-mirror'].children[0].children.filter(n=>n.id==='span');
    const edit=text=>{nodes.wikitext.value=text;listeners['wikitext:input']();};
    edit('«one\ncontinued\n\n«two');listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['«one\ncontinued','«two'])});
    const last=spans()[1];
    edit('«one\n\ncontinued\n\n«two');assert.equal(spans()[0].children.length,1);assert.equal(spans()[1].children.length,1);assert.equal(spans()[2],last);
    edit('«one\ncontinued\n\n«two');assert.equal(spans()[0].children.length,1);assert.equal(spans()[1],last);
    listeners['ru:click']();assert.match(nodes['check-status'].textContent,/Непроверенных абзацев: 1/);
    assert.equal(spans()[0].children.length,1);assert.equal(requests.length,1);
});
test('green toggle uses stored ranges without checking or restoring a dirty paragraph',async()=>{
    const {nodes,listeners,requests,instance}=uiFixture();
    const spans=()=>nodes['highlight-mirror'].children[0].children.filter(n=>n.id==='span');
    const edit=text=>{nodes.wikitext.value=text;listeners['wikitext:input']();};
    edit('(one)\n\n(two)');listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['(one)','(two)'])});
    edit('(one changed)\n\n(two)');assert.equal(spans()[0].children.length,1);assert.equal(spans()[1].children[0].className,'pf-matched');
    nodes['green-pairs'].checked=false;listeners['green-pairs:change']();assert.equal(spans()[0].children.length,1);assert.equal(spans()[1].children.length,1);
    nodes['green-pairs'].checked=true;listeners['green-pairs:change']();assert.equal(spans()[0].children.length,1);assert.equal(spans()[1].children[0].className,'pf-matched');
    assert.equal(requests.length,1);
});
test('selection hint distinguishes duplicate paragraphs inserted at the beginning',()=>{
    const before='«one\n\n«one',after='«one\n\n'+before;
    const blocks=split(before).map((p,id)=>({...p,id,result:{id}}));
    const next=remap(before,after,blocks,{start:0,end:0,type:'insertFromPaste'});
    assert.equal(next[0].result,null);assert.equal(next[1].result,blocks[0].result);assert.equal(next[2].result,blocks[1].result);
});
test('editing during a manual check discards the stale response and never queues a new one',async()=>{
    const {nodes,listeners,requests,instance}=uiFixture();
    const edit=text=>{nodes.wikitext.value=text;listeners['wikitext:input']();};
    edit('«one\n\n«two');listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['«one','«two'])});
    edit('«changed\n\n«two');listeners['check-text:click']();
    edit('fixed\n\n«two');
    await instance().onmessage({data:fixtureResult(['«changed','«two'])});
    assert.equal(requests.length,2);assert.match(nodes['check-status'].textContent,/Unchecked paragraphs: 1/);
    const spans=nodes['highlight-mirror'].children[0].children.filter(n=>n.id==='span');
    assert.equal(spans[0].children.length,1);assert.equal(spans[1].children[0].className,'pf-error');
});
test('stale worker result cannot overwrite a newer edit; latest request is processed',async()=>{
    const {nodes,listeners,instance}=uiFixture();
    nodes.wikitext.value='«one\n\n«two';listeners['wikitext:input']();listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['«one','«two'])});
    nodes.wikitext.value='«old edit\n\n«two';listeners['wikitext:input']();listeners['check-text:click']();
    nodes.wikitext.value='fixed\n\n«two';listeners['wikitext:input']();listeners['check-text:click']();
    await instance().onmessage({data:fixtureResult(['«old edit','«two'])});
    assert.equal(instance().input.text,'fixed\n\n«two');assert.notEqual(nodes['check-status'].textContent,'Pairing errors: 2.');
    await instance().onmessage({data:fixtureResult(['fixed','«two'])});
    assert.equal(nodes['check-status'].textContent,'Pairing errors: 1.');
});

test('optional real Pairifier: paragraph checks agree with full-document diagnostics and highlights',
    {skip:!process.env.PAROFICATOR_REAL_SOURCE},()=>{
    const raw=readFileSync(process.env.PAROFICATOR_REAL_SOURCE,'utf8');
    const context=vm.createContext({module:{exports:{}}});vm.runInContext(raw,context);
    const api=context.module.exports;
    assert.equal(typeof api.core.highlightRanges,'function');
    const engine=`globalThis.__pairificationEngine=${JSON.stringify({version:api.version,revisionId:123,maxTextBytes:2100000})};\n`+raw;
    const w=workerSession(engine);
    const samples=[
        '😀 «незакрытая\n\n«закрытая» и (скобки)\n\n1) Первый\n2) Второй',
        '«закрытая»\n <!-- комментарий -->\n<nowiki>«</nowiki>\n\n{{шаблон|1=«текст}}\n\n<ref>[[ссылка]]</ref>',
        '1) Один\n\n2) Два\n\n1) Один\n2) Два',
        '«one\r\n\r\n(another)\r\n\r\n[[link|text]]',
        '«one\n\n<!-- x -->\n\n«two',
        '«one»\n\n«two',
        '«one»\n\n«two»'
    ];
    for(const text of samples){
        const report=api.check(text),ranges=api.core.highlightRanges(report,text);
        const incremental=w.run({text,green:false});assert.equal(incremental.ok,true);
        assert.equal(incremental.issueCount,report.errors.length);assert.equal(incremental.markerCount,report.markers.length);
        const combined=incremental.paragraphs.flatMap((p,i)=>p.ranges.map(r=>({...r,from:r.from+split(text)[i].from,to:r.to+split(text)[i].from})));
        assert.deepEqual(combined,JSON.parse(JSON.stringify(ranges)));
    }
});
