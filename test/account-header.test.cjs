// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {once}=require('node:events');
const {createServer}=require('../src/server.cjs');
const source=readFileSync(require.resolve('../public/account-header.js'),'utf8');
const sectionRoutes=['home','account','randomPage','stats','leaderboard'];
const sectionLabels={ru:['Главная страница','Личный кабинет','Случайная статья с нарушениями','Статистика','Лидерборд'],en:['Home','My account','Random article with pairing errors','Statistics','Leaderboard']};
const sectionHref=(route,language,ui)=>`${route==='home'?'/':`/wikipedia/${language}/${route}`}?ui=${ui}`;
function browser({route='',language='',stored={},saved=new Map(),blocked=false,ui='en',options=['ru','en']}={}){
    const storage=new Map(Object.entries(stored));const events={},redirects=[];let observer;
    const node=()=>({hidden:false,textContent:'',handlers:{},attributes:{},addEventListener(type,fn){this.handlers[type]=fn;},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];}});
    const nodes=Object.fromEntries(['header-wiki','header-signed-out','header-signed-in','header-login','header-register','header-profile','header-logout'].map(id=>[id,node()]));
    nodes['header-signed-out'].setAttribute('data-session-pending','');
    const sectionLinks=sectionRoutes.map(sectionRoute=>({...node(),hidden:sectionRoute==='account',dataset:{sectionRoute}}));
    const wikiAccountLinks=route?[]:options.map(wikiAccount=>({...node(),attributes:{'data-session-pending':''},dataset:{wikiAccount}}));
    if(route)nodes['section-nav']={...node(),dataset:{wiki:language,route},querySelectorAll:()=>sectionLinks};
    Object.assign(nodes['header-wiki'],{options:options.map(value=>({value})),value:language||options[0]});
    const document={readyState:'complete',body:{dataset:{accountRoute:route,languageSection:language}},documentElement:{lang:ui},getElementById:id=>nodes[id],querySelectorAll:()=>wikiAccountLinks};
    const context=vm.createContext({document,sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)},localStorage:{get length(){return saved.size;},key:i=>Array.from(saved.keys())[i]??null,getItem:k=>saved.get(k)??null,setItem:(k,v)=>{if(blocked)throw Error('storage blocked');saved.set(k,String(v));},removeItem:k=>{if(blocked)throw Error('storage blocked');saved.delete(k);}},location:{assign:url=>redirects.push(url)},addEventListener:(name,handler)=>events[name]=handler,MutationObserver:class{constructor(fn){observer=fn;}observe(){}}});
    vm.runInContext(source,context);
    return {context,api:context.pairificationAccountSession,storage,saved,nodes,sectionLinks,wikiAccountLinks,redirects,notifyStorage(){events.storage();},changeWiki(wiki){nodes['header-wiki'].value=wiki;nodes['header-wiki'].handlers.change();},changeLanguage(lang){document.documentElement.lang=lang;observer();},logout(){nodes['header-logout'].handlers.click();}};
}
test('all public header links track selected edition and interface language',()=>{
    const b=browser();const n=b.nodes;
    assert.equal(n['header-login'].href,'/wikipedia/ru/login?ui=en');assert.equal(n['header-register'].href,'/wikipedia/ru/register?ui=en');
    b.changeWiki('en');assert.equal(n['header-login'].href,'/wikipedia/en/login?ui=en');assert.equal(b.storage.get('pairification-account-wiki'),'en');assert.deepEqual(b.redirects,[]);
    b.changeLanguage('ru');assert.equal(n['header-login'].textContent,'Вход');assert.equal(n['header-register'].href,'/wikipedia/en/register?ui=ru');
    const next=browser({stored:Object.fromEntries(b.storage),ui:'ru'});assert.equal(next.nodes['header-wiki'].value,'en');
});
test('homepage account links track each edition session and the interface language',()=>{
    const b=browser({ui:'ru'});
    const [ru,en]=b.wikiAccountLinks;
    assert.equal(ru.href,'/wikipedia/ru/login?ui=ru');
    assert.equal(ru.textContent,'Вход');
    assert.equal(Object.hasOwn(ru.attributes,'data-session-pending'),false);
    assert.equal(Object.hasOwn(b.nodes['header-signed-out'].attributes,'data-session-pending'),false);
    b.api.save('ru','a'.repeat(64),'Editor');
    b.changeWiki('en');
    assert.equal(ru.href,'/wikipedia/ru/account?ui=ru');
    assert.equal(ru.textContent,'Личный кабинет');
    assert.equal(en.href,'/wikipedia/en/login?ui=ru');
    b.changeLanguage('en');
    assert.equal(ru.href,'/wikipedia/ru/account?ui=en');
    assert.equal(ru.textContent,'My account');
    b.api.clear('ru');
    assert.equal(ru.href,'/wikipedia/ru/login?ui=en');
    assert.equal(ru.textContent,'Sign in');
});
test('section navigation uses the selected wiki, and shows the account link only for its session',()=>{
    const b=browser({route:'leaderboard',language:'ru',ui:'ru',stored:{'pairification-account-wiki':'en'}});
    const account=b.sectionLinks[sectionRoutes.indexOf('account')];
    const assertTargets=(language,ui)=>assert.deepEqual(b.sectionLinks.map(link=>link.href),sectionRoutes.map(route=>sectionHref(route,language,ui)));
    assertTargets('ru','ru');
    assert.deepEqual(b.sectionLinks.map(link=>link.textContent),sectionLabels.ru);
    assert.equal(b.sectionLinks[sectionRoutes.indexOf('leaderboard')].attributes['aria-current'],'page');
    assert.equal(account.hidden,true);
    b.api.save('en','b'.repeat(64),'English editor');
    assert.equal(account.hidden,true);
    b.changeWiki('en');
    assertTargets('en','ru');
    assert.ok(b.sectionLinks.every(link=>!link.attributes['aria-current']));
    assert.equal(account.hidden,false);
    b.changeLanguage('en');
    assertTargets('en','en');
    assert.deepEqual(b.sectionLinks.map(link=>link.textContent),sectionLabels.en);
    b.api.setPersistent('en','b'.repeat(64),true);
    const anotherTab=browser({saved:b.saved});
    anotherTab.api.clear('en','b'.repeat(64));
    b.notifyStorage();
    assert.equal(account.hidden,true);
    assert.ok(b.sectionLinks.filter(link=>link!==account).every(link=>!link.hidden));
});
test('simultaneous edition sessions render distinct names; sign-out clears only the selected edition',()=>{
    const b=browser({ui:'ru'}),n=b.nodes;
    assert.equal(b.api.save('ru','a'.repeat(64),'Участник А'),true);
    b.api.save('en','b'.repeat(64),'Editor B');
    assert.equal(n['header-profile'].textContent,'Личный кабинет (Участник А)');assert.equal(n['header-signed-out'].hidden,true);
    b.changeWiki('en');assert.equal(n['header-profile'].textContent,'Личный кабинет (Editor B)');
    b.changeLanguage('en');assert.equal(n['header-profile'].textContent,'My account (Editor B)');assert.equal(n['header-logout'].textContent,'Sign out');
    b.logout();assert.equal(n['header-signed-out'].hidden,false);assert.equal(b.api.token('en'),null);assert.equal(b.api.token('ru'),'a'.repeat(64));
    assert.equal(b.storage.has('pairification-account-name-en'),false);assert.deepEqual(b.redirects,[]);
    b.changeWiki('ru');assert.equal(n['header-profile'].textContent,'My account (Участник А)');
    for(const id of ['header-profile','header-login','header-register'])assert.doesNotMatch(n[id].href,/a{64}|b{64}/);
});
test('old token sessions gain their display name only from an authenticated response; expired sessions clear safely',()=>{
    const old='a'.repeat(64),fresh='b'.repeat(64);const b=browser({stored:{'pairification-account-token-ru':old},ui:'ru'});
    assert.equal(b.nodes['header-profile'].textContent,'Личный кабинет');
    b.api.remember('ru',old,'Старый ник');assert.equal(b.nodes['header-profile'].textContent,'Личный кабинет (Старый ник)');
    b.api.save('ru',fresh,'Новый ник');assert.equal(b.api.clear('ru',old),false);assert.equal(b.api.remember('ru',old,'Старый ник'),false);
    assert.equal(b.nodes['header-profile'].textContent,'Личный кабинет (Новый ник)');b.api.clear('ru',fresh);assert.equal(b.nodes['header-signed-in'].hidden,true);
});
test('edition switch on an account form takes the user to the corresponding form or existing account',()=>{
    const b=browser({route:'register',language:'ru',stored:{'pairification-account-wiki':'en'}});
    assert.equal(b.nodes['header-wiki'].value,'ru');b.changeWiki('en');assert.deepEqual(b.redirects,['/wikipedia/en/register?ui=en']);
    const c=browser({route:'login',language:'ru'});c.api.save('en','b'.repeat(64),'Editor');c.changeWiki('en');assert.deepEqual(c.redirects,['/wikipedia/en/account?ui=en']);
    const d=browser({route:'account',language:'ru'});d.api.save('ru','a'.repeat(64),'Editor');d.api.save('en','b'.repeat(64),'Editor');d.logout();assert.deepEqual(d.redirects,['/wikipedia/ru/login?ui=en']);assert.ok(d.api.token('en'));
});
test('unavailable saved edition falls back to the enabled edition',()=>{
    const b=browser({options:['ru'],stored:{'pairification-account-wiki':'en'}});assert.equal(b.nodes['header-wiki'].value,'ru');assert.equal(b.nodes['header-login'].href,'/wikipedia/ru/login?ui=en');
});
test('remembered login survives a new tab while temporary logins do not; editions are independent',()=>{
    const a='a'.repeat(64),b='b'.repeat(64),old=browser();
    old.api.save('ru',a,'Editor A');old.api.save('en',b,'Editor B');
    assert.equal(old.saved.size,0);assert.equal(old.api.isPersistent('ru'),false);
    assert.equal(browser({saved:old.saved}).api.token('ru'),null);
    assert.equal(old.api.setPersistent('ru',a,true),true);
    assert.equal(old.storage.has('pairification-account-token-ru'),false);
    assert.equal(old.storage.has('pairification-account-name-ru'),false);
    const next=browser({saved:old.saved});assert.equal(next.api.token('ru'),a);assert.equal(next.api.token('en'),null);
    assert.equal(next.nodes['header-profile'].textContent,'My account (Editor A)');
    assert.equal(next.api.isPersistent('ru'),true);
    assert.equal(old.api.setPersistent('en',b,true),true);
    assert.equal(next.api.setPersistent('ru',a,false),true);
    assert.equal(next.api.token('ru'),a);assert.equal(next.api.isPersistent('ru'),false);
    old.notifyStorage();assert.equal(old.api.token('ru'),null);assert.equal(old.nodes['header-signed-out'].hidden,false);
    const fresh=browser({saved:old.saved});assert.equal(fresh.api.token('ru'),null);assert.equal(fresh.api.token('en'),b);
    next.changeWiki('en');next.logout();old.notifyStorage();
    assert.equal(old.api.token('en'),null);assert.equal(next.api.token('ru'),a);
});
test('logout or revoked persistent token removes the remembered credential across tabs',()=>{
    const a='a'.repeat(64),old=browser();old.api.save('ru',a,'Editor A');old.api.setPersistent('ru',a,true);
    const next=browser({saved:old.saved});assert.equal(next.api.clear('ru',a),true);old.notifyStorage();
    assert.equal(old.nodes['header-signed-in'].hidden,true);assert.equal(old.api.token('ru'),null);assert.equal(old.saved.size,0);
    old.api.save('ru',a,'Editor A');old.api.setPersistent('ru',a,true);next.notifyStorage();next.logout();
    assert.equal(browser({saved:old.saved}).api.token('ru'),null);
});
test('storage write failure does not pretend to enable persistence or lose the temporary login',()=>{
    const a='a'.repeat(64),b=browser({blocked:true});b.api.save('ru',a,'Editor A');
    assert.equal(b.api.setPersistent('ru',a,true),false);assert.equal(b.api.token('ru'),a);assert.equal(b.api.isPersistent('ru'),false);
    assert.equal(b.saved.size,0);
});
test('failure to remove persistent storage leaves the setting enabled',()=>{
    const a='a'.repeat(64),old=browser();old.api.save('ru',a,'Editor A');old.api.setPersistent('ru',a,true);
    const b=browser({saved:old.saved,blocked:true});assert.equal(b.api.setPersistent('ru',a,false),false);
    assert.equal(b.api.token('ru'),a);assert.equal(b.api.isPersistent('ru'),true);assert.equal(b.storage.has('pairification-account-token-ru'),false);
});
test('late responses cannot restore a revoked or replaced persistent token',()=>{
    const a='a'.repeat(64),b='b'.repeat(64),old=browser();old.api.save('ru',a,'Editor A');old.api.setPersistent('ru',a,true);
    const next=browser({saved:old.saved});next.api.save('ru',b,'Editor B');next.api.setPersistent('ru',b,true);
    assert.equal(old.api.remember('ru',a,'Old name'),false);assert.equal(old.api.clear('ru',a),false);assert.equal(old.api.setPersistent('ru',a,true),false);
    assert.equal(old.api.token('ru'),b);assert.equal(old.api.session('ru').username,'Editor B');
});
test('revocation of an independent temporary session preserves a different remembered credential',()=>{
    const a='a'.repeat(64),b='b'.repeat(64),old=browser();old.api.save('ru',a,'Editor A');
    const next=browser({saved:old.saved});next.api.save('ru',b,'Editor B');next.api.setPersistent('ru',b,true);
    assert.equal(old.api.clear('ru',a),true);assert.equal(next.api.token('ru'),b);assert.equal(old.api.token('ru'),b);
});
test('editor preferences, language and wiki migrate both ways, including false and zero',()=>{
    const b=browser(),{api,storage,saved}=b;
    const fields={green:'false',live:'true',delay:'0',uiLanguage:'ru'};
    for(const [name,value] of Object.entries(fields))assert.equal(api.writePreference(name,value),true);
    b.changeWiki('en');api.save('ru','A','Editor');api.save('en','B','Peer');
    storage.set('foreign.tab','keep');saved.set('foreign.local','keep');
    const temporaryReload=browser({stored:Object.fromEntries(storage),saved});
    assert.equal(temporaryReload.api.readPreference('delay'),'0');
    assert.equal(browser({saved}).api.readPreference('delay'),null);
    assert.equal(api.setPersistent('ru','A',true),true);
    const next=browser({saved});
    assert.equal(next.nodes['header-wiki'].value,'en');
    for(const [name,value] of Object.entries(fields)){
        assert.equal(storage.has('pairification.'+name),false);
        assert.equal(next.api.readPreference(name),value);
    }
    assert.equal(storage.has('pairification-account-wiki'),false);
    assert.equal(next.api.token('en'),null);
    assert.equal(next.api.writePreference('live','false'),true);
    assert.equal(api.readPreference('live'),'false');
    assert.equal(api.setPersistent('ru','A',false),true);
    for(const [name,value] of Object.entries({...fields,live:'false'}))assert.equal(storage.get('pairification.'+name),value);
    assert.deepEqual([...saved],[['foreign.local','keep']]);
    assert.equal(storage.get('foreign.tab'),'keep');
    assert.equal(storage.get('pairification-account-wiki'),'en');
    assert.equal(api.token('ru'),'A');assert.equal(api.token('en'),'B');
    assert.equal(browser({saved}).api.readPreference('live'),null);
});
test('UI settings stay shared until the last remembered edition logs out or a fresh sign-in replaces it',()=>{
    for(const replace of [false,true]){
        const b=browser();b.api.save('ru','A','Editor');b.api.save('en','B','Other');
        b.api.writePreference('delay','17');b.api.setPersistent('ru','A',true);b.api.setPersistent('en','B',true);
        const next=browser({saved:b.saved,stored:{'pairification.delay':'800'}});
        assert.equal(next.api.readPreference('delay'),'17');
        assert.equal(next.api.setPersistent('ru','A',false),true);assert.equal(b.saved.get('pairification.delay'),'17');
        if(replace)assert.equal(next.api.save('en','C','New editor'),true);
        else assert.equal(next.api.clear('en','B'),true);
        assert.equal(next.api.token('ru'),'A');
        assert.equal(next.api.token('en'),replace?'C':null);
        assert.equal(next.storage.get('pairification.delay'),'17');
        assert.equal(b.saved.size,0);
    }
});
test('legacy local language moves on initialisation, including visits with no language read',()=>{
    const saved=new Map([['pairification.uiLanguage','ru'],['foreign.local','keep']]);
    const b=browser({saved});
    assert.deepEqual([...saved],[['foreign.local','keep']]);
    assert.equal(b.storage.get('pairification.uiLanguage'),'ru');
    saved.set('pairification.uiLanguage','en');
    const next=browser({stored:Object.fromEntries(b.storage),saved});
    assert.equal(next.api.readPreference('uiLanguage'),'ru');
    assert.equal(next.saved.has('pairification.uiLanguage'),false);
});
test('upgrading a remembered login keeps the selected edition and respects existing shared preferences',()=>{
    const saved=new Map([['pairification-account-persistent-ru',JSON.stringify({token:'A',username:'Editor'})],['pairification.uiLanguage','en'],['pairification.delay','0']]);
    const b=browser({saved,stored:{'pairification-account-wiki':'en','pairification.uiLanguage':'ru','pairification.delay':'700','pairification.live':'true'}});
    assert.equal(b.nodes['header-wiki'].value,'en');
    assert.equal(b.api.readPreference('uiLanguage'),'en');assert.equal(b.api.readPreference('delay'),'0');
    assert.equal(b.api.readPreference('live'),null);assert.equal(b.storage.size,0);
    assert.equal(browser({saved}).nodes['header-wiki'].value,'en');
});
test('sign-out still removes the last remembered login if tab storage cannot hold all settings',()=>{
    const b=browser();b.api.save('ru','A','Editor');b.api.writePreference('green','false');b.api.writePreference('delay','0');
    b.api.setPersistent('ru','A',true);b.saved.set('foreign','keep');
    const temporary=b.context.sessionStorage,originalSet=temporary.setItem;
    temporary.setItem=(k,v)=>{if(k==='pairification.delay')throw Error('full');originalSet(k,v);};
    assert.equal(b.api.clear('ru','A'),true);
    assert.equal(b.api.token('ru'),null);assert.equal(b.storage.get('pairification.green'),'false');
    assert.equal(b.storage.has('pairification.delay'),false);
    assert.deepEqual([...b.saved],[['foreign','keep']]);
});
test('partial settings migration failures restore both previous stores and the account mode',()=>{
    const b=browser();b.api.save('ru','A','Editor');b.api.writePreference('green','false');b.api.writePreference('delay','0');
    const selected=()=>[...b.storage].sort();
    const before=selected(),local=b.context.localStorage;
    const originalSet=local.setItem;
    local.setItem=(k,v)=>{if(k==='pairification.delay')throw Error('quota');originalSet(k,v);};
    assert.equal(b.api.setPersistent('ru','A',true),false);
    assert.equal(b.api.isPersistent('ru'),false);assert.equal(b.saved.size,0);assert.deepEqual(selected(),before);
    local.setItem=originalSet;b.api.setPersistent('ru','A',true);
    const persisted=[...b.saved].sort(),originalRemove=local.removeItem;
    local.removeItem=k=>{if(k==='pairification.delay')throw Error('blocked');originalRemove(k);};
    assert.equal(b.api.setPersistent('ru','A',false),false);
    assert.equal(b.api.isPersistent('ru'),true);assert.equal(b.storage.size,0);assert.deepEqual([...b.saved].sort(),persisted);
    local.removeItem=originalRemove;
    assert.equal(b.api.setPersistent('ru','A',false),true);assert.deepEqual(selected(),before);
});
test('the account checkbox takes effect immediately without a server request and reports storage failures',async()=>{
    for(const blocked of [false,true]){
        const credential='a'.repeat(64),b=browser({route:'account',language:'ru',ui:'ru',blocked});
        b.api.save('ru',credential,'Editor');
        const c=b.context,doc=c.document,requests=[];
        for(const id of ['account-status','account-private','account-signed-out','current-username','visible-name','keep-signed-in','keep-signed-in-feedback','visible-name-feedback','article-check-section','article-check-controls','check-notice','article-form']){
            b.nodes[id]={hidden:true,dataset:{},checked:false,handlers:{},addEventListener(type,fn){this.handlers[type]=fn;}};
        }
        doc.body.dataset.accountEnabled='true';doc.querySelectorAll=()=>[];doc.querySelector=()=>null;
        c.URL=URL;c.URLSearchParams=URLSearchParams;c.location.search='?ui=ru';c.location.href='https://example.org/wikipedia/ru/account?ui=ru';c.history={replaceState(){}};
        c.pairificationI18n={normalize:x=>x,loadLanguage:()=>null,saveLanguage(){},messages:{ru:{},en:{}}};
        c.pairificationAccountWords=require('../public/account-i18n.js');
        c.fetch=async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>({username:'Editor',visible:false})};};
        vm.runInContext(readFileSync(require.resolve('../public/accounts.js'),'utf8'),c);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(b.nodes['account-private'].hidden,false);
        const keep=b.nodes['keep-signed-in'],feedback=b.nodes['keep-signed-in-feedback'];
        assert.equal(keep.checked,false);assert.equal(requests.length,1);
        keep.checked=true;keep.handlers.change();
        assert.equal(keep.checked,!blocked);assert.equal(b.api.isPersistent('ru'),!blocked);
        assert.equal(feedback.dataset.accountI18n,blocked?'keepSignedInError':'keepSignedInSaved');assert.equal(feedback.hidden,false);
        assert.equal(requests.length,1);assert.equal(b.nodes['visible-name'].checked,false);
        if(!blocked){keep.checked=false;keep.handlers.change();assert.equal(b.api.isPersistent('ru'),false);assert.equal(b.api.token('ru'),credential);assert.equal(feedback.dataset.accountI18n,'keepSignedInDisabled');assert.equal(requests.length,1);}
    }
});
async function preferenceBrowser(){
    const credential='a'.repeat(64),b=browser({route:'account',language:'ru',ui:'ru'});
    b.api.save('ru',credential,'Editor');
    const c=b.context,doc=c.document,requests=[],pending=[];
    for(const id of ['account-status','account-private','account-signed-out','current-username','visible-name','visible-name-feedback','keep-signed-in','keep-signed-in-feedback','article-check-section','article-check-controls','article-form','article-title','check-notice']){
        b.nodes[id]={hidden:true,dataset:{},checked:false,disabled:false,value:'Test',handlers:{},addEventListener(type,fn){this.handlers[type]=fn;}};
    }
    b.nodes['article-check-controls'].hidden=false;
    doc.body.dataset.accountEnabled='true';doc.querySelectorAll=()=>[];doc.querySelector=()=>null;
    c.URL=URL;c.URLSearchParams=URLSearchParams;c.location.search='?ui=ru';c.location.href='https://example.org/wikipedia/ru/account?ui=ru';c.history={replaceState(){}};
    c.pairificationI18n={normalize:x=>x,loadLanguage:()=>null,saveLanguage(){},messages:{ru:{},en:{}}};
    c.pairificationAccountWords=require('../public/account-i18n.js');
    c.fetch=async(url,options)=>{requests.push({url,options});if(url.includes('/me?'))return {ok:true,json:async()=>({username:'Editor',visible:false})};return new Promise((resolve,reject)=>pending.push({resolve,reject}));};
    vm.runInContext(readFileSync(require.resolve('../public/accounts.js'),'utf8'),c);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(b.nodes['account-private'].hidden,false);
    return {...b,credential,requests,pending,visible:b.nodes['visible-name'],feedback:b.nodes['visible-name-feedback']};
}
test('article submissions show progress and replace the inline result, including on errors',async()=>{
    const b=await preferenceBrowser();
    const notice=b.nodes['check-notice'],accountStatus=b.nodes['account-status'];
    const words=b.context.pairificationAccountWords.ru;
    const cases=[
        {input:'Test',response:{status:'resolved',credit:'verified'},message:words.resolved+' '+words.verified,state:'success'},
        {input:'https://ru.wikipedia.org/w/index.php?title=Test&diff=prev&oldid=42',response:{status:'warning',reason:'diff_not_fixed'},message:words.diff_not_fixed,state:'error'},
        {input:'Next article',response:{error:'SERVICE_UNAVAILABLE'},message:words.SERVICE_UNAVAILABLE,state:'error'}
    ];
    for(const {input,response,message,state} of cases){
        b.nodes['article-title'].value=input;
        b.nodes['article-form'].handlers.submit({preventDefault(){}});
        assert.equal(notice.hidden,false);
        assert.equal(notice.textContent,words.waiting);
        assert.equal(accountStatus.hidden,true);
        b.pending.shift().resolve({ok:!response.error,json:async()=>response});
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(notice.hidden,false);
        assert.equal(notice.textContent,message);
        assert.equal(notice.dataset.state,state);
        assert.equal(accountStatus.hidden,true);
    }
});
test('a check that signs the user out keeps its explanation visible alongside the hidden controls',async()=>{
    for(const response of [{status:'banned'},{error:'LOGIN_REQUIRED'}]){
        const b=await preferenceBrowser(),nodes=b.nodes;
        assert.equal(nodes['article-check-controls'].hidden,false);
        nodes['article-form'].handlers.submit({preventDefault(){}});
        b.pending.shift().resolve({ok:!response.error,json:async()=>response});
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(b.api.token('ru'),null);
        assert.equal(nodes['account-private'].hidden,true);
        assert.equal(nodes['account-signed-out'].hidden,false);
        assert.equal(nodes['article-check-section'].hidden,false);
        assert.equal(nodes['article-check-controls'].hidden,true);
        assert.equal(nodes['check-notice'].hidden,false);
        assert.equal(nodes['check-notice'].textContent,b.context.pairificationAccountWords.ru[response.error||response.status]);
        assert.equal(nodes['account-status'].hidden,true);
    }
});
test('leaderboard checkbox saves immediately and serializes writes without changing remembered login',async()=>{
    const b=await preferenceBrowser(),v=b.visible;
    assert.equal(v.checked,false);assert.equal(b.requests.length,1);
    v.checked=true;const saving=v.handlers.change();
    assert.equal(v.disabled,true);assert.equal(b.feedback.dataset.accountI18n,'preferenceSaving');
    assert.equal(b.requests.length,2);assert.equal(b.requests[1].url,'/wikipedia/ru/account/preference?ui=ru');
    assert.deepEqual(JSON.parse(b.requests[1].options.body),{visible:true});
    assert.equal(b.requests[1].options.headers.Authorization,'Bearer '+b.credential);
    await v.handlers.change();assert.equal(b.requests.length,2);
    const keep=b.nodes['keep-signed-in'];keep.checked=true;keep.handlers.change();assert.equal(b.api.isPersistent('ru'),true);
    b.pending.shift().resolve({ok:true,json:async()=>({username:'Editor',visible:true})});await saving;
    assert.equal(v.disabled,false);assert.equal(v.checked,true);assert.equal(b.feedback.dataset.accountI18n,'saved');assert.equal(keep.checked,true);
    v.checked=false;const disabling=v.handlers.change();assert.deepEqual(JSON.parse(b.requests[2].options.body),{visible:false});
    b.pending.shift().resolve({ok:true,json:async()=>({username:'Editor',visible:false})});await disabling;
    assert.equal(v.checked,false);assert.equal(v.disabled,false);assert.equal(b.api.isPersistent('ru'),true);assert.equal(b.feedback.dataset.accountI18n,'saved');
});
test('failed automatic preference save restores the last confirmed checkbox and permits retry',async()=>{
    const b=await preferenceBrowser(),v=b.visible;
    v.checked=true;let saving=v.handlers.change();b.pending.shift().resolve({ok:false,json:async()=>({error:'RATE_LIMITED'})});await saving;
    assert.equal(v.checked,false);assert.equal(v.disabled,false);assert.equal(b.feedback.dataset.accountI18n,'preferenceError');
    v.checked=true;saving=v.handlers.change();b.pending.shift().resolve({ok:true,json:async()=>({username:'Editor',visible:true})});await saving;
    v.checked=false;saving=v.handlers.change();b.pending.shift().reject(new Error('network failure'));await saving;
    assert.equal(v.checked,true);assert.equal(v.disabled,false);assert.equal(b.feedback.dataset.accountI18n,'preferenceError');
    assert.equal(b.api.token('ru'),b.credential);
});
test('a revoked token signs out, and a late preference response cannot restore an older account',async()=>{
    const b=await preferenceBrowser();b.visible.checked=true;const saving=b.visible.handlers.change();b.pending.shift().resolve({ok:false,json:async()=>({error:'LOGIN_REQUIRED'})});await saving;
    assert.equal(b.api.token('ru'),null);assert.equal(b.nodes['account-private'].hidden,true);assert.equal(b.nodes['account-signed-out'].hidden,false);
    const c=await preferenceBrowser();c.visible.checked=true;const late=c.visible.handlers.change();c.api.save('ru','b'.repeat(64),'New editor');
    c.pending.shift().resolve({ok:true,json:async()=>({username:'Old editor',visible:true})});await late;
    assert.equal(c.api.token('ru'),'b'.repeat(64));assert.equal(c.api.session('ru').username,'New editor');assert.equal(c.nodes['account-private'].hidden,true);
});
test('every formatted route exposes the same header with enabled editions and keeps the home CSP',async t=>{
    const repository=language=>({config:{language,accountRight:language==='ru'?'autoreview':null},status:async()=>({}),state:async()=>501,randomPage:async()=>({title:'Test',page_id:1,page_revision_id:2,issue_count:1}),connection:async fn=>fn({query:async()=>[]}),transaction:async fn=>fn({query:async sql=>sql.includes('COUNT(*)')?[{total:0}]:[]})});
    const server=createServer({secret:'x'.repeat(64),tokenTtlSeconds:3600,languages:['ru','en']},new Map(['ru','en'].map(lang=>[lang,repository(lang)])));
    server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
    const base=`http://127.0.0.1:${server.address().port}`;
    const paths=['/','/wikipedia/en/stats','/wikipedia/en/randomPage','/wikipedia/en/login','/wikipedia/en/register','/wikipedia/en/account','/wikipedia/ru/account','/wikipedia/en/leaderboard','/wikipedia/ru/randomPage?issueCountAtLeast=0'];
    for(const ui of ['ru','en'])for(const path of paths){
        const url=new URL(path,base);url.searchParams.set('ui',ui);
        const response=await fetch(url,{headers:{Accept:'text/html'}});assert.equal(response.status,path.includes('issueCountAtLeast=0')?400:200,path);const html=await response.text();
        assert.match(html,/<select id="header-wiki"[^>]*>.*<option value="ru"[^>]*>ruwiki<\/option>.*<option value="en"[^>]*>enwiki<\/option>/s);
        assert.match(html,/id="header-account".*id="header-login".*id="header-register".*id="header-profile".*id="header-logout".*class="version"/s);
        assert.match(html,/id="header-signed-out" data-session-pending/);
        assert.match(html,/src="\/assets\/account-header\.js"/);assert.doesNotMatch(html,/class="wiki-sub account-links"/);
        assert.equal((html.match(/id="header-logout"/g)||[]).length,1);
        const navs=[...html.matchAll(/<nav\b[^>]*\bid="section-nav"[^>]*>([\s\S]*?)<\/nav>/g)];
        if(path==='/'){
            assert.match(response.headers.get('content-security-policy'),/connect-src 'none'/);
            for(const wiki of ['ru','en']){
                assert.ok(html.includes(`<div class="wiki-sub"><a href="/wikipedia/${wiki}/login?ui=${ui}" data-wiki-account="${wiki}" data-session-pending>${ui==='ru'?'Вход':'Sign in'}</a><a href="/wikipedia/${wiki}/stats?ui=${ui}"`));
            }
            assert.equal(navs.length,0);
            continue;
        }
        const language=url.pathname.split('/')[2];
        assert.equal(navs.length,1,path);
        assert.doesNotMatch(html,/class="account-nav"/);
        const links=[...navs[0][1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
        assert.equal(links.length,sectionRoutes.length,path);
        for(const [i,[,attributes,content]] of links.entries()){
            assert.ok(attributes.includes(`href="${sectionHref(sectionRoutes[i],language,ui)}"`));
            assert.equal(/\shidden\b/.test(attributes),sectionRoutes[i]==='account');
            assert.equal(content.replace(/<[^>]+>/g,'').trim(),sectionLabels[ui][i]);
        }
        assert.ok(html.includes(`id="header-login" href="/wikipedia/${language}/login?ui=${ui}"`));
    }
    const asset=await fetch(base+'/assets/account-header.js');assert.equal(asset.status,200);
    const json=await fetch(base+'/wikipedia/en/stats.json');
    assert.match(json.headers.get('content-type'),/^application\/json/);
    assert.doesNotMatch(await json.text(),/section-nav/);
});
