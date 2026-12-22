// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(function(root){
    // Login is tab-scoped by default. A deliberate opt-in moves the bearer
    // credential into localStorage for this edition only. Display names are
    // UI-only; the server validates credentials for every protected operation.
    const tokenKey=language=>`pairification-account-token-${language}`;
    const nameKey=language=>`pairification-account-name-${language}`;
    const persistentPrefix='pairification-account-persistent-';
    const persistentKey=language=>persistentPrefix+language;
    const preferenceKeys={
        green:'pairification.green',live:'pairification.live',delay:'pairification.delay',
        uiLanguage:'pairification.uiLanguage',wiki:'pairification-account-wiki'
    };
    const tab='sessionStorage',local='localStorage';
    const read=(key,area=tab)=>{try{return root[area].getItem(key);}catch{return null;}};
    const write=(key,value,area=tab)=>{try{root[area].setItem(key,value);return true;}catch{return false;}};
    const remove=(key,area)=>{try{root[area].removeItem(key);return true;}catch{return false;}};
    let repaint=()=>{};
    function persistent(language){
        try{const value=JSON.parse(read(persistentKey(language),local));
            return value&&typeof value.token==='string'&&value.token?{token:value.token,username:typeof value.username==='string'?value.username:''}:null;
        }catch{return null;}
    }
    // Only UI preferences are shared across editions. Credentials never move
    // as a side effect of enabling persistence for another edition.
    function anyRemembered(except){
        try{
            const storage=root[local];
            for(let i=0;i<storage.length;i++){
                const key=storage.key(i);
                if(!key?.startsWith(persistentPrefix))continue;
                const language=key.slice(persistentPrefix.length);
                if(language!==except && persistent(language))return true;
            }
        }catch{}
        return false;
    }
    function preferenceArea(){return anyRemembered()?local:tab;}
    function readPreference(name){
        return Object.hasOwn(preferenceKeys,name)?read(preferenceKeys[name],preferenceArea()):null;
    }
    function writePreference(name,value){
        return Object.hasOwn(preferenceKeys,name) && typeof value==='string' && write(preferenceKeys[name],value,preferenceArea());
    }
    // Web Storage has no transactions. Save all destination values first,
    // then remove old entries. Restore previous values if an operation fails.
    function applyChanges(changes){
        const undo=[];
        try{
            const writes=changes.filter(([, ,value])=>value!==null);
            const removals=changes.filter(([, ,value])=>value===null);
            for(const [area,key,value] of writes.concat(removals)){
                const storage=root[area],previous=storage.getItem(key);
                if(previous===value)continue;
                if(value===null)storage.removeItem(key);else storage.setItem(key,value);
                undo.push([storage,key,previous,value]);
            }
            return true;
        }catch{
            for(const [storage,key,previous,assigned] of undo.reverse()){
                try{
                    if(storage.getItem(key)!==assigned)continue;
                    if(previous===null)storage.removeItem(key);else storage.setItem(key,previous);
                }catch{}
            }
            return false;
        }
    }
    function preferenceMove(from,to,keepDestination=false){
        const changes=[];
        for(const key of Object.values(preferenceKeys)){
            const value=read(key,from);
            if(!keepDestination || read(key,to)===null)changes.push([to,key,value]);
            if(value!==null)changes.push([from,key,null]);
        }
        return changes;
    }
    function recoverPreferences(){
        if(!anyRemembered()){
            // Earlier versions always kept the interface language in local storage.
            applyChanges(preferenceMove(local,tab,true));
        }else{
            // The old header kept the wiki in this tab, even for remembered logins.
            // Other tabs' private settings must not overwrite shared preferences.
            const wiki=preferenceKeys.wiki,oldWiki=read(wiki,tab);
            const changes=[];
            if(oldWiki!==null && read(wiki,local)===null)changes.push([local,wiki,oldWiki]);
            for(const key of Object.values(preferenceKeys))if(read(key,tab)!==null)changes.push([tab,key,null]);
            applyChanges(changes);
        }
    }
    function lastRemembered(language){
        return Boolean(persistent(language)) && !anyRemembered(language);
    }
    function active(language){
        const credential=read(tokenKey(language));
        if(credential)return {token:credential,username:read(nameKey(language))||'',persistent:false};
        const saved=persistent(language);return saved?{...saved,persistent:true}:null;
    }
    function token(language){return active(language)?.token||null;}
    function isPersistent(language){return active(language)?.persistent===true;}
    function writePersistent(language,value){return write(persistentKey(language),JSON.stringify({token:value.token,username:value.username||''}),local);}
    function remember(language,credential,username){
        const current=active(language);
        if(!credential||current?.token!==credential)return false;
        if(typeof username==='string'&&username.length){
            if(current.persistent)writePersistent(language,{token:credential,username});
            else write(nameKey(language),username);
        }
        repaint();return true;
    }
    function save(language,credential,username){
        if(typeof credential!=='string'||!credential)return false;
        const changes=[[tab,tokenKey(language),credential],[tab,nameKey(language),typeof username==='string'&&username?username:null]];
        // A fresh login is temporary, even if it replaces a remembered token.
        if(persistent(language)){
            if(lastRemembered(language))changes.push(...preferenceMove(local,tab));
            changes.push([local,persistentKey(language),null]);
        }
        if(!applyChanges(changes))return false;
        repaint();return true;
    }
    function setPersistent(language,credential,enabled){
        const current=active(language);
        if(!credential||current?.token!==credential)return false;
        if(current.persistent===Boolean(enabled))return true;
        const changes=[];
        if(enabled){
            changes.push([local,persistentKey(language),JSON.stringify({token:credential,username:current.username})]);
            if(!anyRemembered())changes.push(...preferenceMove(tab,local));
            changes.push([tab,tokenKey(language),null],[tab,nameKey(language),null]);
        }else{
            changes.push([tab,tokenKey(language),credential],[tab,nameKey(language),current.username||null]);
            if(lastRemembered(language))changes.push(...preferenceMove(local,tab));
            changes.push([local,persistentKey(language),null]);
        }
        if(!applyChanges(changes))return false;
        repaint();return true;
    }
    function clear(language,expected){
        // A late response for an older credential must not sign out a newer one.
        if(expected!==undefined&&token(language)!==expected)return false;
        const credentials=[];
        if(expected===undefined||read(tokenKey(language))===expected){
            credentials.push([tab,tokenKey(language),null],[tab,nameKey(language),null]);
        }
        const saved=persistent(language);
        const clearRemembered=saved && (expected===undefined||saved.token===expected);
        const moveSettings=clearRemembered && !anyRemembered(language);
        if(clearRemembered)credentials.push([local,persistentKey(language),null]);
        const settings=moveSettings?preferenceMove(local,tab):[];
        if(!applyChanges([...settings,...credentials])){
            // A failed preference write must never prevent sign-out or revocation.
            for(const [area,key] of credentials)remove(key,area);
            if(moveSettings && !anyRemembered()){
                for(const key of Object.values(preferenceKeys)){
                    const value=read(key,local);
                    if(value!==null){write(key,value,tab);remove(key,local);}
                }
            }
        }
        repaint();return expected===undefined?!token(language):token(language)!==expected;
    }
    function session(language){const current=active(language);return current?{username:current.username}:null;}
    function preferred(available,fallback){const saved=readPreference('wiki');return available.includes(saved)?saved:fallback;}
    function select(language){return writePreference('wiki',language);}
    const headerWords={
        ru:{wiki:'Раздел Википедии',account:'Личный кабинет',login:'Вход',register:'Регистрация',logout:'Выйти',navigation:'Аккаунт',
            sections:'Разделы сервиса',home:'Главная страница',randomPage:'Случайная статья с нарушениями',leaderboard:'Лидерборд',stats:'Статистика'},
        en:{wiki:'Wikipedia edition',account:'My account',login:'Sign in',register:'Register',logout:'Sign out',navigation:'Account',
            sections:'Site navigation',home:'Home',randomPage:'Random article with pairing errors',leaderboard:'Leaderboard',stats:'Statistics'}
    };
    function initHeader(){
        const doc=root.document,$=id=>doc.getElementById(id),picker=$('header-wiki');
        if(!picker)return;
        const available=Array.from(picker.options,option=>option.value);
        const route=doc.body.dataset.accountRoute;
        const accountPage=['account','login','register'].includes(route);
        const nav=$('section-nav');
        const sectionLinks=nav?nav.querySelectorAll('[data-section-route]'):[];
        const wikiAccountLinks=doc.querySelectorAll('[data-wiki-account]');
        // A direct link to a wiki takes precedence over the last edition selected on the home page.
        const initial=nav?.dataset.wiki || (accountPage?doc.body.dataset.languageSection:preferred(available,picker.value));
        if(available.includes(initial))picker.value=initial;
        select(picker.value);
        const ui=()=>doc.documentElement.lang==='ru'?'ru':'en';
        const url=(language,page)=>`${page==='home'?'/':`/wikipedia/${language}/${page}`}?ui=${ui()}`;
        repaint=()=>{
            const language=picker.value;if(!available.includes(language))return;
            const t=headerWords[ui()],active=session(language);
            const signedOut=$('header-signed-out'),signedIn=$('header-signed-in');
            picker.setAttribute('aria-label',t.wiki);
            signedOut.setAttribute('aria-label',t.navigation);signedIn.setAttribute('aria-label',t.navigation);
            const login=$('header-login'),register=$('header-register'),profile=$('header-profile'),logout=$('header-logout');
            login.href=url(language,'login');login.textContent=t.login;
            register.href=url(language,'register');register.textContent=t.register;
            profile.href=url(language,'account');profile.textContent=active?.username?`${t.account} (${active.username})`:t.account;
            profile.title=profile.textContent;logout.textContent=t.logout;
            signedOut.hidden=Boolean(active);signedIn.hidden=!active;
            signedOut.removeAttribute('data-session-pending');
            for(const link of wikiAccountLinks){
                const wiki=link.dataset.wikiAccount;
                const hasSession=Boolean(session(wiki));
                link.href=url(wiki,hasSession?'account':'login');
                link.textContent=hasSession?t.account:t.login;
                link.removeAttribute('data-session-pending');
            }
            if(nav){
                nav.setAttribute('aria-label',t.sections);
                for(const link of sectionLinks){
                    const page=link.dataset.sectionRoute;
                    link.href=url(language,page);
                    link.textContent=t[page];
                    link.hidden=page==='account'&&!active;
                    if(language===nav.dataset.wiki&&page===nav.dataset.route)link.setAttribute('aria-current','page');
                    else link.removeAttribute('aria-current');
                }
            }
        };
        picker.addEventListener('change',()=>{
            const language=picker.value;if(!available.includes(language))return;
            select(language);repaint();
            if(accountPage&&language!==doc.body.dataset.languageSection){
                root.location.assign(url(language,session(language)?'account':route==='register'?'register':'login'));
            }
        });
        $('header-logout').addEventListener('click',()=>{
            const language=picker.value;if(!available.includes(language))return;
            if(!clear(language))return;
            if(accountPage&&language===doc.body.dataset.languageSection)root.location.assign(url(language,'login'));
        });
        // Existing per-page translators own the language switch. Observe the
        // common html[lang], including changes made by a page's initialisation.
        if(typeof root.MutationObserver==='function')new root.MutationObserver(repaint).observe(doc.documentElement,{attributes:true,attributeFilter:['lang']});
        root.addEventListener('pageshow',repaint);
        root.addEventListener('storage',repaint);
        repaint();
    }
    const api={token,save,remember,clear,session,isPersistent,setPersistent,readPreference,writePreference,preferred,select,initHeader,headerWords};
    if(typeof module==='object'&&module.exports)module.exports=api;
    else{recoverPreferences();root.pairificationAccountSession=api;if(root.document.readyState==='loading')root.document.addEventListener('DOMContentLoaded',initHeader,{once:true});else initHeader();}
})(globalThis);
