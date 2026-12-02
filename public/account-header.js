// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(function(root){
    // Login is tab-scoped by default. A deliberate opt-in moves the bearer
    // credential into localStorage for this edition only. Display names are
    // UI-only; the server validates credentials for every protected operation.
    const tokenKey=language=>`pairification-account-token-${language}`;
    const nameKey=language=>`pairification-account-name-${language}`;
    const persistentKey=language=>`pairification-account-persistent-${language}`;
    const wikiKey='pairification-account-wiki';
    const read=(key,area='sessionStorage')=>{try{return root[area].getItem(key);}catch{return null;}};
    const write=(key,value,area='sessionStorage')=>{try{root[area].setItem(key,value);return true;}catch{return false;}};
    const remove=(key,area='sessionStorage')=>{try{root[area].removeItem(key);return true;}catch{return false;}};
    const local='localStorage';
    let repaint=()=>{};
    function persistent(language){
        try{const value=JSON.parse(read(persistentKey(language),local));
            return value&&typeof value.token==='string'&&value.token?{token:value.token,username:typeof value.username==='string'?value.username:''}:null;
        }catch{return null;}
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
        if(!write(tokenKey(language),credential))return false;
        remove(nameKey(language));
        // A fresh login is always temporary until the user explicitly opts in.
        if(persistent(language)&&!remove(persistentKey(language),local)){
            remove(tokenKey(language));repaint();return false;
        }
        remember(language,credential,username);return true;
    }
    function setPersistent(language,credential,enabled){
        const current=active(language);
        if(!credential||current?.token!==credential)return false;
        if(current.persistent===Boolean(enabled))return true;
        if(enabled){
            const previous=persistent(language);
            if(!writePersistent(language,current))return false;
            if(!remove(tokenKey(language))){
                if(previous)writePersistent(language,previous);else remove(persistentKey(language),local);
                return false;
            }
            remove(nameKey(language));
        }else{
            if(!write(tokenKey(language),credential))return false;
            remove(nameKey(language));if(current.username)write(nameKey(language),current.username);
            if(!remove(persistentKey(language),local)){
                remove(tokenKey(language));remove(nameKey(language));return false;
            }
        }
        repaint();return true;
    }
    function clear(language,expected){
        // A late response for an older credential must not sign out a newer one.
        if(expected!==undefined&&token(language)!==expected)return false;
        // Invalidating a credential removes both possible copies. Independent
        // temporary sessions of other tabs are not revoked server-side.
        if(expected===undefined||read(tokenKey(language))===expected){remove(tokenKey(language));remove(nameKey(language));}
        if(expected===undefined||persistent(language)?.token===expected)remove(persistentKey(language),local);
        repaint();return expected===undefined?!token(language):token(language)!==expected;
    }
    function session(language){const current=active(language);return current?{username:current.username}:null;}
    function preferred(available,fallback){const saved=read(wikiKey);return available.includes(saved)?saved:fallback;}
    function select(language){return write(wikiKey,language);}
    const headerWords={
        ru:{wiki:'Раздел Википедии',account:'Личный кабинет',login:'Вход',register:'Регистрация',logout:'Выйти',navigation:'Аккаунт',
            sections:'Разделы сервиса',randomPage:'Случайная статья',leaderboard:'Лидерборд',stats:'Статистика'},
        en:{wiki:'Wikipedia edition',account:'My account',login:'Sign in',register:'Register',logout:'Sign out',navigation:'Account',
            sections:'Site navigation',randomPage:'Random article',leaderboard:'Leaderboard',stats:'Statistics'}
    };
    function initHeader(){
        const doc=root.document,$=id=>doc.getElementById(id),picker=$('header-wiki');
        if(!picker)return;
        const available=Array.from(picker.options,option=>option.value);
        const route=doc.body.dataset.accountRoute;
        const accountPage=['account','login','register'].includes(route);
        const nav=$('section-nav');
        const sectionLinks=nav?nav.querySelectorAll('[data-section-route]'):[];
        // A direct link to a wiki takes precedence over the last edition selected on the home page.
        const initial=nav?.dataset.wiki || (accountPage?doc.body.dataset.languageSection:preferred(available,picker.value));
        if(available.includes(initial))picker.value=initial;
        select(picker.value);
        const ui=()=>doc.documentElement.lang==='ru'?'ru':'en';
        const url=(language,page)=>`/wikipedia/${language}/${page}?ui=${ui()}`;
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
    const api={token,save,remember,clear,session,isPersistent,setPersistent,preferred,select,initHeader,headerWords};
    if(typeof module==='object'&&module.exports)module.exports=api;
    else{root.pairificationAccountSession=api;if(root.document.readyState==='loading')root.document.addEventListener('DOMContentLoaded',initHeader,{once:true});else initHeader();}
})(globalThis);
