// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(function(){
    const i18n=globalThis.pairificationI18n;
    function setLanguage(value,save=false){
        const ui=i18n.normalize(value),t=i18n.messages[ui];
        document.documentElement.lang=ui;
        if(document.body.dataset.pageTitle) document.title=t[document.body.dataset.pageTitle];
        for(const node of document.querySelectorAll('[data-i18n]'))node.textContent=t[node.dataset.i18n];
        for(const link of document.querySelectorAll('[data-launch]'))link.href=link.dataset.launch+'?ui='+ui;
        for(const field of document.querySelectorAll('[data-ui-field]'))field.value=ui;
        for(const button of document.querySelectorAll('[data-language]'))button.setAttribute('aria-pressed',String(button.dataset.language===ui));
        document.querySelector('.language-switch').setAttribute('aria-label',t.language);
        if(save){i18n.saveLanguage(ui);try{const url=new URL(location.href);url.searchParams.set('ui',ui);history.replaceState(null,'',url);}catch{}}
    }
    for(const button of document.querySelectorAll('[data-language]'))button.addEventListener('click',()=>setLanguage(button.dataset.language,true));
    const explicit=new URLSearchParams(location.search).get('ui');
    setLanguage(explicit==='ru'||explicit==='en'?explicit:i18n.loadLanguage()||document.documentElement.lang,explicit==='ru'||explicit==='en');
})();
