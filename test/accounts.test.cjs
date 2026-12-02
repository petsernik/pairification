// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {AccountService,digest,refreshEligible,authHeader}=require('../src/accounts.cjs');
const {loadConfig}=require('../src/config.cjs');
const NOW='2026-12-01T10:00:00Z', credential='a'.repeat(64);
function harness({registered=false,language='ru'}={}) {
    const config=loadConfig({PAIRIFIER_LANGUAGES:'ru,en',PAIRIFIER_ACCOUNT_RIGHT_EN:'autopatrol'},language), requests=[], credits=new Map(), challenges=new Map(),states=new Map();
    let user=registered?{user_id:7,username:'Tester',token_hash:digest(credential),generation:1,visible:0,warnings:0,banned:0}:null;
    let eligible=[{user_id:7,username:'Tester'}];
    let page={page_id:42,title:'Example',page_revision_id:10,engine_revision_id:9,status:'pending',issue_count:1,origin:'dump'};
    const wiki={nextAllowed:0,sandbox:null,recent:[{revid:11,parentid:10,userid:7,size:5}],texts:{11:'clean',10:'bad'},userRows:[],async query(p){requests.push(p);if(p.titles)return {query:{pages:[this.sandbox||{ns:2,missing:true}]}};if(p.list==='allusers')return {query:{allusers:this.userRows}};if(p.list==='users')return {query:{users:this.userRows}};const latest=this.recent[0].revid;return {query:{pages:[{pageid:42,ns:0,lastrevid:latest,title:'Example',contentmodel:'wikitext',revisions:p.rvlimit?this.recent:p.revids.split('|').map(Number).map(revid=>({revid,slots:{main:{contentmodel:'wikitext',content:this.texts[revid]}}}))}]}};}};
    const conn={async query(sql,p=[]){
        if(sql.startsWith('SELECT user_id,username'))return eligible.filter(u=>u.username===p[0]);
        if(sql.startsWith('SELECT generation,banned')||sql.startsWith(`SELECT * FROM pf_${language}_accounts`)||sql.startsWith('SELECT token_hash,banned'))return user&&user.user_id===p[0]?[{...user}]:[];
        if(sql.startsWith(`SELECT username FROM pf_${language}_eligible_users`))return eligible.filter(u=>u.user_id===p[0]);
        if(sql.startsWith(`DELETE FROM pf_${language}_registration WHERE expires_at`))return [];
        if(sql.startsWith(`INSERT INTO pf_${language}_registration`)){challenges.set(p[0],{secret_hash:p[0],user_id:p[1],username:p[2],phrase:p[3],generation:p[4],created_at:'2026-12-01 10:00:00',expires_at:'2026-12-01 10:15:00'});return [];}
        if(sql.startsWith(`SELECT * FROM pf_${language}_registration`))return challenges.has(p[0])?[{...challenges.get(p[0])}]:[];
        if(sql.startsWith(`DELETE FROM pf_${language}_registration WHERE user_id`)){for(const [k,v] of challenges)if(v.user_id===p[0])challenges.delete(k);return [];}
        if(sql.startsWith(`INSERT INTO pf_${language}_accounts`)){user={user_id:p[0],username:p[1],token_hash:p[2],generation:1,visible:0,warnings:0,banned:0};return [];}
        if(sql.startsWith(`UPDATE pf_${language}_accounts SET token_hash`)){user.token_hash=p[0];user.generation++;user.username=p[1];return [];}
        if(sql.startsWith('SELECT a.*,e.username'))return user&&user.token_hash===p[0]?[{...user,current_name:eligible.find(u=>u.user_id===user.user_id)?.username}]:[];
        if(sql.startsWith(`UPDATE pf_${language}_accounts SET visible`)){user.visible=p[0];return [];}
        if(sql.startsWith(`SELECT * FROM pf_${language}_pages`))return page&&(p[0]===page.page_id||p[0]===page.title)?[{...page}]:[];
        if(sql.startsWith(`SELECT generation FROM pf_${language}_queue`))return [];
        if(sql.startsWith(`SELECT user_id FROM pf_${language}_credits`))return credits.has(p[0])?[{user_id:credits.get(p[0])}]:[];
        if(sql.startsWith(`UPDATE pf_${language}_accounts SET warnings`)){Object.assign(user,{warnings:p[0],banned:p[1],last_violation_page:p[3],last_violation_revision:p[4],last_violation_request:p[5],last_violation_at:NOW});if(p[2])user.token_hash=null;return [];}
        if(sql.startsWith('SELECT COALESCE(e.username'))return user?.visible&&!user.banned?[{username:user.username,fixed:[...credits.values()].filter(id=>id===user.user_id).length}]:[];
        if(sql.startsWith('SELECT COUNT(*) AS total'))return [{total:credits.size}];
        if(sql.startsWith(`DELETE FROM pf_${language}_eligible_users`)){eligible=[];return [];}
        throw new Error('Unexpected SQL: '+sql);
    },async batch(sql,rows){if(!sql.startsWith(`INSERT INTO pf_${language}_eligible_users`))throw Error(sql);eligible.push(...rows.map(([user_id,username])=>({user_id,username})));}};
    const repo={config,connection:fn=>fn(conn),transaction:fn=>fn(conn),acquireLease:async()=>({owner:'test'}),releaseLease:async()=>{},assertLease:async()=>{},renewLease:async()=>{},budget:async()=>true,engine:async()=>({revision_id:9,source:'fixture'}),state:async key=>states.get(key),setState:async(key,value)=>states.set(key,value),async putResults(c,[r]){if(page.status==='pending'&&r.status==='resolved'&&!credits.has(r.pageId))credits.set(r.pageId,r.creditedUserId??null);page={...page,status:r.status,page_revision_id:r.pageRevisionId,issue_count:r.issueCount};}};
    const service=new AccountService(config,repo,{wikiFactory:()=>wiki,analyzerFactory:async()=>({check:async s=>({balanced:s==='clean',issueCount:s==='clean'?0:1,lines:[]}),close:async()=>{}}),now:()=>Date.parse(NOW)+60000});
    return {service,repo,wiki,requests,credits,challenges,states,get user(){return user;},get page(){return page;},get eligible(){return eligible;}};
}
function slot(content){return {main:{contentmodel:'wikitext',content}};}
function proof(h,request,overrides={},parent={revid:98,slots:slot('Previous text')}){
    const latest={userid:7,revid:99,parentid:98,timestamp:'2026-12-01T10:01:00Z',comment:request.phrase,slots:slot('New text'),...overrides};
    h.wiki.sandbox={pageid:100,ns:2,title:request.sandboxTitle,lastrevid:latest.revid,revisions:[latest,...(parent?[parent]:[])]};
}

const rejectCode=(promise,code)=>assert.rejects(promise,e=>e.code===code);
test('cached rights do not use the wiki API; registration proof binds account, phrase and session',async()=>{
    const h=harness(),r=await h.service.start({username:'tester'},'ru');assert.equal(h.requests.length,0);assert.match(r.phrase,/Согласен.*[0-9A-F]{24}/);assert.equal(r.expiresIn,900);assert.equal(r.sandboxTitle,'Участник:Tester/Песочница');
    assert.ok(h.challenges.has(digest(r.challenge)));assert.ok(!h.challenges.has(r.challenge));
    proof(h,r,{userid:8});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r,{comment:'I agree'});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r,{timestamp:'2026-12-01T09:59:59Z'});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r);await rejectCode(h.service.confirm({challenge:'b'.repeat(64)}),'CHALLENGE_EXPIRED');
    const issued=await h.service.confirm({challenge:r.challenge});assert.match(issued.token,/^[a-f0-9]{64}$/);assert.equal(h.user.token_hash,digest(issued.token));assert.equal(h.user.visible,0);
    assert.equal((await h.service.current(issued.token)).username,'Tester');await rejectCode(h.service.confirm({challenge:r.challenge}),'CHALLENGE_EXPIRED');
    await rejectCode(h.service.start({username:'Tester'},'en'),'ALREADY_REGISTERED');
});
test('text proof checks the latest sandbox edit and immediate parent in one API request',async()=>{
    const h=harness(),r=await h.service.start({username:'Tester'},'ru');
    proof(h,r,{comment:'',slots:slot('Previous text\n\n'+r.phrase)});
    const issued=await h.service.confirm({challenge:r.challenge});assert.equal(h.user.token_hash,digest(issued.token));
    assert.equal(h.requests.length,1);assert.equal(h.requests[0].titles,r.sandboxTitle);assert.equal(h.requests[0].rvlimit,'2');assert.equal(h.requests[0].rvdir,'older');assert.ok(h.requests[0].rvprop.includes('userid'));assert.ok(h.requests[0].rvprop.includes('content'));assert.equal(h.requests[0].redirects,undefined);
});
test('registration links and proof queries follow the wiki edition when the UI language differs',async()=>{
    for(const [language,ui,title] of [
        ['ru','en','Участник:Tester/Песочница'],
        ['en','ru','User:Tester/sandbox']
    ]){
        const h=harness({language});
        const r=await h.service.start({username:'Tester'},ui);
        assert.equal(r.sandboxTitle,title);
        assert.match(r.phrase,ui==='ru'?/^Согласен/:/^I agree/);
        assert.ok(r.phrase.includes('https://pairification.toolforge.org'));
        proof(h,r);
        await h.service.confirm({challenge:r.challenge});
        assert.deepEqual(h.requests.map(p=>p.titles),[title]);
    }
});
test('new sandbox creation can establish a text proof',async()=>{
    const h=harness(),r=await h.service.start({username:'Tester'},'en');
    proof(h,r,{parentid:0,comment:'Created sandbox',slots:slot(r.phrase)},null);
    assert.match((await h.service.confirm({challenge:r.challenge})).token,/^[a-f0-9]{64}$/);
});
test('copied public code, old text and intervening edits cannot establish ownership',async()=>{
    const h=harness(),r=await h.service.start({username:'Tester'},'ru');
    proof(h,r,{comment:'',slots:slot(r.phrase+' extra')},{revid:98,slots:slot(r.phrase)});
    await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r,{userid:8,comment:'',slots:slot(r.phrase)},{revid:98,userid:7,comment:r.phrase,slots:slot(r.phrase)});
    await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r,{userhidden:true});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r,{timestamp:'2026-12-01T10:15:01Z'});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r);h.wiki.sandbox.ns=0;await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r);h.wiki.sandbox.redirect=true;await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    assert.equal(h.user,null);
});
test('missing or hidden parent fails closed, while a visible exact summary is sufficient',async()=>{
    const h=harness(),r=await h.service.start({username:'Tester'},'ru');
    proof(h,r,{comment:'',slots:slot(r.phrase)},null);await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_UNAVAILABLE');
    proof(h,r,{comment:'',slots:slot(r.phrase)},{revid:98,texthidden:true});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_UNAVAILABLE');
    proof(h,r,{comment:'',slots:slot(r.phrase)},{revid:97,slots:slot('old')});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_UNAVAILABLE');
    proof(h,r,{commenthidden:true,slots:slot('no proof')});await rejectCode(h.service.confirm({challenge:r.challenge}),'PROOF_NOT_FOUND');
    proof(h,r,{slots:undefined,texthidden:true},null);assert.match((await h.service.confirm({challenge:r.challenge})).token,/^[a-f0-9]{64}$/);
});
test('recovery rotates token without clearing warnings or leaderboard preference',async()=>{
    const h=harness({registered:true});h.user.warnings=1;h.user.visible=1;
    const r=await h.service.start({username:'Tester',reset:true},'en');proof(h,r);const issued=await h.service.confirm({challenge:r.challenge});
    await rejectCode(h.service.current(credential),'LOGIN_REQUIRED');const me=await h.service.current(issued.token);assert.equal(me.warnings,1);assert.equal(me.visible,true);assert.equal(h.user.generation,2);
});
test('database-only article eligibility check consumes no upstream API and requires login',async()=>{
    const h=harness({registered:true});assert.deepEqual(await h.service.pageStatus(credential,{pageId:42}),{known:true,pending:true,pageId:42,title:'Example',issueCount:1,status:'pending'});assert.equal((await h.service.pageStatus(credential,{title:'No article'})).pending,false);assert.equal(h.requests.length,0);await rejectCode(h.service.pageStatus('x',{pageId:42}),'LOGIN_REQUIRED');
});
test('first confirmed violation warns; retry does not ban; second distinct violation revokes credentials and prevents recovery',async()=>{
    const h=harness({registered:true});h.wiki.recent[0].userid=8;
    const req={pageId:42,requestId:'11111111-2222-3333-4444-555555555555'};
    assert.equal((await h.service.checkPage(credential,req)).status,'warning');assert.equal((await h.service.checkPage(credential,req)).status,'warning');
    assert.equal((await h.service.checkPage(credential,{pageId:42})).status,'banned');assert.equal(h.user.token_hash,null);assert.equal(h.requests.length,3);
    await rejectCode(h.service.current(credential),'LOGIN_REQUIRED');await rejectCode(h.service.start({username:'Tester',reset:true},'ru'),'BANNED');
});
test('hidden authors cannot prove misconduct',async()=>{
    const h=harness({registered:true});h.wiki.recent=[{revid:11,parentid:10,userhidden:true}];assert.equal((await h.service.checkPage(credential,{pageId:42})).status,'history_uncertain');assert.equal(h.user.warnings,0);
});
test('verified transition earns exactly one credit; opting out hides name, not total',async()=>{
    const h=harness({registered:true});const r=await h.service.checkPage(credential,{pageId:42});assert.equal(r.status,'resolved');assert.equal(r.credit,'verified');assert.equal(h.credits.get(42),7);assert.equal(h.requests.length,2);assert.equal(h.requests[0].rvlimit,'50');assert.equal(h.requests[1].revids,'11');assert.equal((await h.service.checkPage(credential,{pageId:42})).status,'not_pending');
    h.credits.set(44,null);assert.deepEqual(await h.service.leaderboard(),{users:[],anonymous:2,total:2});await h.service.preference(credential,{visible:true});assert.deepEqual(await h.service.leaderboard(),{users:[{username:'Tester',fixed:1}],anonymous:1,total:2});
});
test('a recent edit alone cannot attribute an improvement; unknown fixer gets anonymous credit',async()=>{
    const h=harness({registered:true});h.wiki.recent=[{revid:12,parentid:11,userid:8,size:5},{revid:11,parentid:10,userid:7,size:3}];h.wiki.texts={12:'clean',11:'bad'};const r=await h.service.checkPage(credential,{pageId:42});assert.equal(r.credit,'anonymous');assert.equal(h.credits.get(42),null);assert.deepEqual(await h.service.leaderboard(),{users:[],anonymous:1,total:1});
});
// Histories are newest first, just like MediaWiki's revisions response.
function history(h,edits,texts){
    h.wiki.recent=edits.map(([revid,parentid,userid])=>({revid,parentid,userid,size:10,...(userid===null?{userhidden:true}:{})}));
    h.wiki.texts=texts;
}
test('last consecutive group earns credit even after an extra clean edit by its author',async()=>{
    const h=harness({registered:true});
    history(h,[[14,13,8],[13,12,7],[12,11,7],[11,10,7],[10,9,8]],{14:'clean',13:'clean',12:'clean',11:'bad',10:'bad'});
    const result=await h.service.checkPage(credential,{pageId:42});
    assert.deepEqual(result,{status:'resolved',issueCount:0,credit:'verified'});
    assert.equal(h.credits.get(42),7);assert.equal(h.requests.length,2);
    assert.equal(h.requests[1].revids,'14|13'); // known bad baseline 10, not 12 or 11
});
test('group ending in the current revision needs only one text when baseline is cached',async()=>{
    const h=harness({registered:true});
    history(h,[[13,12,7],[12,11,7],[11,10,7]],{13:'clean'});
    assert.equal((await h.service.checkPage(credential,{pageId:42})).credit,'verified');
    assert.equal(h.requests.length,2);assert.equal(h.requests[1].revids,'13');
});
test('a clean group followed by other editors reintroducing issues remains pending without any penalty or credit',async()=>{
    const h=harness({registered:true});
    history(h,[[14,13,8],[13,12,7],[12,11,7],[11,10,7]],{14:'bad',13:'clean'});
    const result=await h.service.checkPage(credential,{pageId:42});
    assert.deepEqual(result,{status:'pending',issueCount:1,credit:null,correction:'regressed'});
    assert.equal(h.page.page_revision_id,14);assert.equal(h.page.status,'pending');
    assert.equal(h.credits.size,0);assert.equal(h.user.warnings,0);assert.equal(h.user.banned,0);
    assert.equal(h.requests.length,2);assert.equal(h.requests[1].revids,'14|13');
});
test('a later group does not inherit credit from an earlier group separated by another editor',async()=>{
    const h=harness({registered:true});
    history(h,[[15,14,8],[14,13,7],[13,12,8],[12,11,7],[11,10,7]],{15:'clean',14:'clean',13:'clean',12:'clean',11:'bad'});
    const result=await h.service.checkPage(credential,{pageId:42});
    assert.equal(result.credit,'anonymous');assert.equal(h.credits.get(42),null);
    assert.equal(h.requests[1].revids,'15|14|13');assert.equal(h.requests.length,2);
});
test('the actual bad parent of a later group is fetched instead of assuming the stored baseline',async()=>{
    const h=harness({registered:true});
    history(h,[[15,14,8],[14,13,7],[13,12,7],[12,11,8],[11,10,7]],{15:'clean',14:'clean',12:'bad'});
    assert.equal((await h.service.checkPage(credential,{pageId:42})).credit,'verified');
    assert.equal(h.requests[1].revids,'15|14|12');assert.equal(h.requests.length,2);
});
test('cached parent from a different analyzer revision must be checked again',async()=>{
    const h=harness({registered:true});h.repo.engine=async()=>({revision_id:10,source:'fixture'});
    history(h,[[13,12,8],[12,11,7],[11,10,7],[10,9,8]],{13:'clean',12:'clean',10:'clean'});
    assert.equal((await h.service.checkPage(credential,{pageId:42})).credit,'anonymous');
    assert.equal(h.requests[1].revids,'13|12|10');assert.equal(h.requests.length,2);
});
test('a known bad baseline inside the same authors group is sufficient',async()=>{
    const h=harness({registered:true});
    history(h,[[13,12,8],[12,11,7],[11,10,7],[10,9,7],[9,8,7]],{13:'clean',12:'clean'});
    assert.equal((await h.service.checkPage(credential,{pageId:42})).credit,'verified');
    assert.equal(h.requests[1].revids,'13|12');
});
test('unknown later authors get a neutral regression message, not an attribution or penalty',async()=>{
    const h=harness({registered:true});
    history(h,[[13,12,null],[12,11,7],[11,10,7]],{13:'bad',12:'clean'});
    const result=await h.service.checkPage(credential,{pageId:42});
    assert.equal(result.status,'pending');assert.equal(result.correction,'regressed_uncertain');
    assert.equal(result.credit,null);assert.equal(h.user.warnings,0);assert.equal(h.credits.size,0);
});
test('an uncorrected last group does not earn credit or trigger a regression message or penalty',async()=>{
    const h=harness({registered:true});
    history(h,[[13,12,8],[12,11,7],[11,10,7]],{13:'bad',12:'bad'});
    assert.deepEqual(await h.service.checkPage(credential,{pageId:42}),{status:'pending',issueCount:1,credit:null});
    assert.equal(h.user.warnings,0);assert.equal(h.credits.size,0);
});
test('a clean last group older than the recorded bad revision can explain regression but cannot earn credit',async()=>{
    const h=harness({registered:true});
    history(h,[[10,9,8],[9,8,7],[8,7,7]],{10:'bad',9:'clean'});
    const result=await h.service.checkPage(credential,{pageId:42});
    assert.equal(result.correction,'regressed');assert.equal(result.credit,null);assert.equal(h.user.warnings,0);
    assert.equal(h.requests[1].revids,'10|9');
    const j=harness({registered:true});
    history(j,[[11,10,8],[10,9,8],[9,8,7]],{11:'clean',9:'clean'});
    assert.equal((await j.service.checkPage(credential,{pageId:42})).credit,'anonymous');
});
test('eligible roster updates in a complete snapshot only; a failure preserves previous names',async()=>{
    const h=harness();h.wiki.userRows=[{userid:8,name:'Other'}];await refreshEligible(h.repo.config,h.repo,h.wiki,{});assert.deepEqual(h.eligible,[{user_id:8,username:'Other'}]);assert.equal(h.requests[0].aulimit,'500');assert.equal(h.states.get('eligible_users_sync').status,'ok');
    h.states.clear();h.wiki.userRows=[{userid:0,name:'Invalid'}];await refreshEligible(h.repo.config,h.repo,h.wiki,{});assert.deepEqual(h.eligible,[{user_id:8,username:'Other'}]);assert.equal(h.states.get('eligible_users_sync').status,'failed');
});
test('bearer parsing refuses malformed tokens',()=>{assert.equal(authHeader({headers:{authorization:`Bearer ${credential}`}}),credential);assert.throws(()=>authHeader({headers:{authorization:'Bearer x'}}),{code:'LOGIN_REQUIRED'});});

const {parseDiffUrl}=require('../src/account-diff.cjs');
const diffLink=(oldid,diff='prev',title='Example',host='ru.wikipedia.org')=>`https://${host}/w/index.php?${new URLSearchParams({title,diff:String(diff),oldid:String(oldid)})}`;
// Simulate exact revision metadata, chronological rvstartid enumeration and
// exact text requests independently; the current page's lastrevid is returned
// by prop=info even when the selected revision is old.
function diffHistory(h,edits,texts){
    history(h,edits,texts);
    const original=h.wiki.query;
    h.wiki.query=async function(params,options){
        if(!params.rvprop?.includes('userid')||params.list||params.titles)return original.call(this,params,options);
        h.requests.push(params);
        let revisions;
        if(params.rvstartid){const index=this.recent.findIndex(r=>r.revid===Number(params.rvstartid));revisions=index<0?[]:this.recent.slice(Math.max(0,index-1),index+1).reverse();}
        else if(params.revids){revisions=this.recent.filter(r=>r.revid===Number(params.revids));}
        else revisions=this.recent.slice(0,50);
        return {query:{pages:[{pageid:42,ns:0,title:'Example',lastrevid:this.recent[0].revid,contentmodel:'wikitext',revisions}]}};
    };
}
test('diff URL parsing is edition-scoped, decodes title and only accepts single-edit candidates',()=>{
    assert.deepEqual(parseDiffUrl(diffLink(11,'prev','Пример статьи'),'ru'),{title:'Пример статьи',oldid:11,diff:'prev'});
    assert.deepEqual(parseDiffUrl(diffLink(10,'next'),'ru'),{title:'Example',oldid:10,diff:'next'});
    assert.deepEqual(parseDiffUrl(diffLink(10,11,'Example','ru.m.wikipedia.org'),'ru'),{title:'Example',oldid:10,diff:11});
    for(const bad of [diffLink(11,'prev','Example','evil.example'),diffLink(11,'prev','Example','en.wikipedia.org'),diffLink(10,'cur'),diffLink(0),diffLink(10,9),diffLink(11)+'&oldid=12',diffLink(11).replace('https:','http:'),diffLink(11).replace('ru.wikipedia.org','evil@ru.wikipedia.org'),diffLink(11).replace('/w/index.php','/wiki/Example')])assert.equal(parseDiffUrl(bad,'ru'),null,bad);
    assert.equal(parseDiffUrl(diffLink(11,'prev','Example','en.wikipedia.org'),'en').oldid,11);
});
test('explicit prev checks exact correcting edit and current revision in two calls, reusing cached parent',async()=>{
    const h=harness({registered:true});diffHistory(h,[[14,13,8],[13,12,7],[12,11,8],[11,10,7],[10,9,8]],{14:'clean',11:'clean'});
    const result=await h.service.checkPage(credential,{diffUrl:diffLink(11)});
    assert.deepEqual(result,{status:'resolved',issueCount:0,credit:'verified'});assert.equal(h.credits.get(42),7);assert.equal(h.requests.length,2);assert.equal(h.requests[0].revids,'11');assert.equal(h.requests[0].rvlimit,undefined);assert.equal(h.requests[1].revids,'14|11');
});
test('diff=next resolves actual immediate child, even when oldid equals stored bad revision',async()=>{
    const h=harness({registered:true});diffHistory(h,[[13,12,8],[12,11,8],[11,10,7],[10,9,8]],{13:'clean',11:'clean'});
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(10,'next')})).credit,'verified');assert.equal(h.requests.length,2);assert.equal(h.requests[0].rvstartid,'10');assert.equal(h.requests[0].rvdir,'newer');assert.equal(h.requests[0].rvlimit,'2');assert.equal(h.requests[1].revids,'13|11');
});
test('explicit diff can prove an older edit outside the last 50, with no history enumeration',async()=>{
    const h=harness({registered:true});const historyRows=Array.from({length:55},(_,i)=>[66-i,65-i,8]);diffHistory(h,[...historyRows,[11,10,7],[10,9,8]],{66:'clean',11:'clean'});
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(11)})).credit,'verified');assert.equal(h.requests.length,2);
});
test('different parent requires exact parent text rather than an unrelated bad snapshot',async()=>{
    const h=harness({registered:true});diffHistory(h,[[13,12,8],[12,11,7],[11,10,8],[10,9,8]],{13:'clean',12:'clean',11:'bad'});
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(11,12)})).credit,'verified');assert.equal(h.requests[1].revids,'13|12|11');
});
test('a correct explicit edit followed by issues in current text is not a strike',async()=>{
    const h=harness({registered:true});h.user.warnings=1;diffHistory(h,[[13,12,8],[12,11,8],[11,10,7],[10,9,8]],{13:'bad',11:'clean'});
    assert.deepEqual(await h.service.checkPage(credential,{diffUrl:diffLink(11)}),{status:'pending',issueCount:1,credit:null,correction:'diff_regressed'});assert.equal(h.user.warnings,1);assert.equal(h.user.banned,0);assert.equal(h.credits.size,0);assert.equal(h.page.page_revision_id,13);
});
test('explicit unrelated or non-correcting edit warns, and next proven violation revokes the token',async()=>{
    const h=harness({registered:true});diffHistory(h,[[14,13,8],[13,12,7],[12,11,8],[11,10,7],[10,9,8]],{14:'bad',13:'clean',12:'clean'});
    const req={diffUrl:diffLink(13),requestId:'11111111-2222-3333-4444-555555555555'};
    assert.deepEqual(await h.service.checkPage(credential,req),{status:'warning',warnings:1,reason:'diff_not_fixed'}); // 0 -> 0, explicitly claimed
    assert.deepEqual(await h.service.checkPage(credential,req),{status:'warning',warnings:1,reason:'diff_not_fixed'});
    assert.deepEqual(await h.service.checkPage(credential,{diffUrl:diffLink(14)}),{status:'banned',warnings:2,reason:'diff_other_author'});assert.equal(h.user.token_hash,null);
});
test('title-mode clean-to-clean group never incurs a warning even if already warned',async()=>{
    const h=harness({registered:true});h.user.warnings=1;history(h,[[13,12,8],[12,11,7],[11,10,8],[10,9,8]],{13:'clean',12:'clean',11:'clean'});
    assert.equal((await h.service.checkPage(credential,{title:'Example'})).credit,'anonymous');assert.equal(h.user.warnings,1);assert.equal(h.user.banned,0);
});
test('invalid, nonadjacent, old, unknown and hidden diffs do not incur warnings',async()=>{
    const h=harness({registered:true});h.user.warnings=1;diffHistory(h,[[13,12,8],[12,11,null],[11,10,7],[10,9,8]],{13:'clean',11:'clean'});
    await rejectCode(h.service.checkPage(credential,{diffUrl:diffLink(11,'prev','Example','en.wikipedia.org')}),'INVALID_DIFF');
    assert.equal(h.requests.length,0);
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(11,'prev','Unknown')})).status,'not_pending');assert.equal(h.requests.length,0);
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(10)})).status,'diff_outdated');
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(12)})).status,'history_uncertain');
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(10,13)})).status,'diff_invalid');
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(13,'next')})).status,'diff_invalid');
    assert.equal(h.user.warnings,1);assert.equal(h.user.banned,0);
});
test('unreadable historical text or changed article never triggers sanctions',async()=>{
    const h=harness({registered:true});h.user.warnings=1;diffHistory(h,[[13,12,8],[12,11,7],[11,10,8],[10,9,8]],{13:'clean',12:'clean'});
    const r=await h.service.checkPage(credential,{diffUrl:diffLink(12)});assert.equal(r.credit,'anonymous');assert.equal(r.correction,'diff_uncertain');assert.equal(h.user.warnings,1);assert.equal(h.user.banned,0);
    const j=harness({registered:true});diffHistory(j,[[13,12,8],[12,11,7],[11,10,8]],{13:'bad',12:'bad',11:'bad'});const query=j.wiki.query.bind(j.wiki);j.wiki.query=async(...args)=>{const r=await query(...args);if(args[0].rvprop.includes('content'))r.query.pages[0].lastrevid=14;return r;};
    assert.equal((await j.service.checkPage(credential,{diffUrl:diffLink(12)})).status,'changed');assert.equal(j.user.warnings,0);
});
test('account form offers the title or diff field and localized warning directly below it',()=>{
    const {accountDocument}=require('../src/account-page.cjs');const words=require('../public/account-i18n.js');
    for(const ui of ['ru','en']){let html;accountDocument({writeHead(){},end(s){html=s;}},{route:'account',language:'ru',ui,enabled:true,right:'autoreview',header:'',footer:''});assert.ok(html.includes(words[ui].articleTitle));assert.ok(html.includes(words[ui].diffWarning));assert.match(html,/aria-describedby="article-hint diff-warning"/);assert.match(html,/id="diff-warning"/);assert.ok(html.includes('maxlength="2048"'));}
});
test('explicit wrong-page link and analyzer uncertainty do not trigger penalties',async()=>{
    const h=harness({registered:true});h.user.warnings=1;diffHistory(h,[[11,10,8],[10,9,8]],{11:'clean'});
    const query=h.wiki.query.bind(h.wiki);h.wiki.query=async(...args)=>{const r=await query(...args);r.query.pages[0].pageid=43;return r;};
    assert.equal((await h.service.checkPage(credential,{diffUrl:diffLink(11)})).status,'diff_invalid');assert.equal(h.user.warnings,1);assert.equal(h.user.banned,0);
    const j=harness({registered:true});diffHistory(j,[[12,11,8],[11,10,7]],{12:'clean',11:'clean'});j.service.analyzerFactory=async()=>({check:async s=>({balanced:true,issueCount:s==='clean'?0:1,lines:[]}),close:async()=>{}});
    // Force an analyzer failure for the historical edit only.
    j.wiki.texts[11]='bad';const result=await j.service.checkPage(credential,{diffUrl:diffLink(11)});assert.equal(result.correction,'diff_uncertain');assert.equal(j.user.warnings,0);assert.equal(result.credit,'anonymous');
});

test('recovery help stays signed-out only while common footer contacts are always visible',()=>{
    const {accountDocument}=require('../src/account-page.cjs');
    const words=require('../public/account-i18n.js');
    for(const ui of ['ru','en']){
        const render=route=>{let html;accountDocument({writeHead(){},end(s){html=s;}},{route,language:'ru',ui,enabled:true,right:'autoreview',header:'',footer:''});return html;};
        const html=render('account');
        const start=html.indexOf('<div id="account-signed-out" hidden>');
        assert.ok(start>=0);
        assert.ok(!html.slice(0,start).includes('data-account-i18n="registeredHelp"'));
        const signedOut=html.slice(start,html.indexOf('</section></main>',start));
        assert.match(signedOut,/^<div id="account-signed-out" hidden>.*<p class="account-note"><span data-account-i18n="registeredHelp">.*<\/span><\/p><\/div>$/s);
        assert.doesNotMatch(signedOut,/Special:EmailUser|User_talk:/);
        assert.match(html,/<footer class="footer">.*class="footer-contacts".*Special:EmailUser\/Petsernik.*User_talk:Petsernik.*<\/footer>/s);
        assert.ok(signedOut.includes(words[ui].registeredHelp));
        for(const route of ['register','login','leaderboard']){
            const page=render(route);
            if(route!=='leaderboard')assert.ok(page.includes(words[ui].registeredHelp));
            assert.equal(page.split('Special:EmailUser/Petsernik').length-1,1);
            assert.match(page,/<footer class="footer">.*class="footer-contacts".*Special:EmailUser\/Petsernik.*User_talk:Petsernik.*<\/footer>/s);
        }
    }
});


test('account page offers an unchecked, localized and independent remember-login checkbox',()=>{
    const {accountDocument}=require('../src/account-page.cjs');const words=require('../public/account-i18n.js');
    for(const ui of ['ru','en']){
        let html;accountDocument({writeHead(){},end(s){html=s;}},{route:'account',language:'ru',ui,enabled:true,right:'autoreview',header:'',footer:''});
        assert.match(html,/<div id="account-private" hidden>.*<input type="checkbox" id="keep-signed-in" aria-describedby="keep-signed-in-note">.*<section class="account-step account-leaderboard-settings"/s);
        assert.ok(html.includes(words[ui].keepSignedIn));assert.ok(html.includes(words[ui].keepSignedInNote));
        assert.match(html,/id="keep-signed-in-feedback" role="status" aria-live="polite" hidden/);
        assert.match(html,/<input type="checkbox" id="visible-name" aria-describedby="visible-name-note">/);
        assert.match(html,/id="visible-name-feedback" role="status" aria-live="polite" hidden/);
        assert.ok(html.includes(words[ui].privacy));
        assert.doesNotMatch(html,/preference-form|data-account-i18n="save"|Save preference|Сохранить настройку/);
    }
});


test('account heading and article-check subheading follow the settings in both languages',()=>{
    const {accountDocument}=require('../src/account-page.cjs');
    for(const [ui,heading,subheading] of [['ru','Личный кабинет','Проверка исправленной статьи'],['en','My account','Check an article you corrected']]){
        let html;accountDocument({writeHead(){},end(s){html=s;}},{route:'account',language:'ru',ui,enabled:true,right:'autoreview',header:'',footer:''});
        assert.ok(html.includes(`<h1 data-account-i18n="accountHeading">${heading}</h1>`));
        assert.ok(html.includes(`<h2 id="article-check-heading"><span data-account-i18n="checkHeading">${subheading}</span></h2>`));
        assert.ok(html.indexOf('id="keep-signed-in"')<html.indexOf('id="visible-name"'));
        assert.ok(html.indexOf('id="visible-name"')<html.indexOf('id="article-check-heading"'));
        const checkSection=html.slice(html.indexOf('id="article-check-heading"')).split('</section>')[0];
        assert.match(checkSection,/<form id="article-form">.*?<button[^>]*type="submit"[^>]*>.*?id="check-notice"[^>]*role="status"/s);
    }
});
