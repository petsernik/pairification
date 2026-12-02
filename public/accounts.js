// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(()=>{
    const root=document.body,route=root.dataset.accountRoute,language=root.dataset.languageSection;
    const {normalize,loadLanguage,saveLanguage,messages}=globalThis.pairificationI18n;
    const words=globalThis.pairificationAccountWords,base=`/wikipedia/${language}`,session=globalThis.pairificationAccountSession;
    const $=id=>document.getElementById(id);
    let ui=normalize(document.documentElement.lang),t=words[ui],challenge=null,issued=null,issuedUsername=null,busy=false;
    const statusMessages=new Map();
    const stored=()=>session.token(language);
    const store=(credential,username)=>session.save(language,credential,username);
    const clear=credential=>session.clear(language,credential);
    const accountCredential=route==='account'?stored():null;
    function setStatus(keys,kind='idle',id='account-status'){
        const node=$(id),items=Array.isArray(keys)?keys:[keys];
        statusMessages.set(node,items);
        node.dataset.state=kind;
        node.hidden=!items.length;
        paintStatus(node,items);
    }
    function paintStatus(node,items){node.textContent=items.map(key=>t[key]||key).join(' ');}
    function setLanguage(value,persist=true){
        ui=normalize(value);t=words[ui];document.documentElement.lang=ui;
        for(const node of document.querySelectorAll('[data-account-i18n]'))node.textContent=t[node.dataset.accountI18n];
        for(const node of document.querySelectorAll('[data-i18n]'))node.textContent=messages[ui][node.dataset.i18n];
        for(const link of document.querySelectorAll('[data-launch]'))link.href=link.dataset.launch+'?ui='+ui;
        for(const button of document.querySelectorAll('[data-language]'))button.setAttribute('aria-pressed',String(button.dataset.language===ui));
        document.querySelector('.language-switch')?.setAttribute('aria-label',t.language);
        document.title=t[route==='register'?'registerHeading':route==='login'?'loginHeading':route==='leaderboard'?'leaderboardHeading':'accountHeading']+' — Wikipedia Pairification';
        for(const [node,items] of statusMessages)paintStatus(node,items);
        if(persist){saveLanguage(ui);try{const url=new URL(location.href);url.searchParams.set('ui',ui);history.replaceState(null,'',url);}catch{}}
    }
    for(const button of document.querySelectorAll('[data-language]'))button.addEventListener('click',()=>setLanguage(button.dataset.language));
    const explicit=new URLSearchParams(location.search).get('ui');
    setLanguage(explicit==='ru'||explicit==='en'?explicit:loadLanguage()||ui);
    if(root.dataset.accountEnabled!=='true'||route==='leaderboard')return;
    async function api(action,body={},credential=null){
        const response=await fetch(`${base}/account/${action}?ui=${ui}`,{method:'POST',cache:'no-store',credentials:'omit',headers:{'Content-Type':'application/json',...(credential?{Authorization:'Bearer '+credential}:{})},body:JSON.stringify(body)});
        let data;try{data=await response.json();}catch{throw new Error('SERVICE_UNAVAILABLE');}
        if(!response.ok)throw new Error(data.error||'SERVICE_UNAVAILABLE');return data;
    }
    async function run(fn,statusId='account-status'){
        if(busy)return;
        busy=true;
        const report=(keys,kind)=>setStatus(keys,kind,statusId);
        report('waiting');
        const buttons=[...document.querySelectorAll('form button,#confirm-proof,#enter-account')];
        for(const b of buttons)b.disabled=true;
        try{await fn(report);}
        catch(e){
            if(route==='account' && stored()!==accountCredential)return;
            const code=e.message;
            report(Object.hasOwn(t,code)?code:'error','error');
            if((code==='LOGIN_REQUIRED'||code==='NOT_ELIGIBLE')&&route==='account')signedOut(statusId==='check-notice');
        }finally{busy=false;for(const b of buttons)b.disabled=false;}
    }
    function signedOut(keepCheckNotice=false){
        clear(accountCredential??undefined);
        $('account-private').hidden=true;
        $('account-signed-out').hidden=false;
        $('article-check-controls').hidden=true;
        $('article-check-section').hidden=!keepCheckNotice;
    }
    function bindCopy(buttonId,fieldId){
        const button=$(buttonId),field=$(fieldId),feedback=$(fieldId+'-feedback');
        let attempt=0,timer;
        function reset(){
            attempt++;
            clearTimeout(timer);
            delete button.dataset.copied;
            delete feedback.dataset.accountI18n;
            feedback.textContent='';
        }
        button.addEventListener('click',async()=>{
            reset();
            const current=attempt;
            try{
                await navigator.clipboard.writeText(field.value);
            }catch{
                if(current!==attempt)return;
                field.focus();
                field.select();
                feedback.dataset.accountI18n='manualCopy';
                feedback.textContent=t.manualCopy;
                return;
            }
            if(current!==attempt)return;
            button.dataset.copied='true';
            feedback.dataset.accountI18n='copied';
            feedback.textContent=t.copied;
            timer=setTimeout(reset,2500);
        });
        return reset;
    }
    function goAccount(credential,username){if(!store(credential,username)){setStatus('error','error');return;}location.assign(`${base}/account?ui=${ui}`);}
    if(route==='register'){
        const resetPhrase=bindCopy('copy-phrase','proof-phrase');
        const resetToken=bindCopy('copy-token','issued-token');
        $('registration-form').addEventListener('submit',e=>{e.preventDefault();void run(async()=>{
            resetPhrase();resetToken();
            challenge=null;$('proof-box').hidden=true;$('secret-box').hidden=true;issued=null;issuedUsername=null;$('issued-token').value='';
            const result=await api('register',{username:$('username').value,reset:$('recover-token').checked});challenge=result.challenge;$('proof-phrase').value=result.phrase;
            const sandbox=new URL('/w/index.php',root.dataset.wikiOrigin);sandbox.search=new URLSearchParams({title:result.sandboxTitle,action:'edit'});$('proof-sandbox').href=sandbox.href;$('proof-box').hidden=false;setStatus([]);
        });});
        $('confirm-proof').addEventListener('click',()=>void run(async()=>{if(!challenge)throw new Error('CHALLENGE_EXPIRED');const result=await api('confirm',{challenge});resetPhrase();challenge=null;issued=result.token;issuedUsername=result.username;$('proof-box').hidden=true;$('issued-token').value=issued;$('secret-box').hidden=false;$('registration-form').hidden=true;setStatus([]);}));
        $('enter-account').addEventListener('click',()=>{if(issued)goAccount(issued,issuedUsername);});
    }else if(route==='login'){
        $('login-form').addEventListener('submit',e=>{e.preventDefault();void run(async()=>{const credential=$('login-token').value.trim();const user=await api('login',{token:credential});$('login-token').value='';goAccount(credential,user.username);});});
        if(stored())void run(async()=>{const credential=stored();try{const user=await api('me',{},credential);if(session.remember(language,credential,user.username))location.assign(`${base}/account?ui=${ui}`);}catch(e){if(e.message==='LOGIN_REQUIRED'||e.message==='NOT_ELIGIBLE'){clear(credential);setStatus([]);}else throw e;}});
    }else if(route==='account'){
        const credential=accountCredential;
        if(!credential){signedOut();setStatus('LOGIN_REQUIRED','error');return;}
        const keep=$('keep-signed-in'),keepFeedback=$('keep-signed-in-feedback');
        const visible=$('visible-name'),visibleFeedback=$('visible-name-feedback');
        let confirmedVisible=false,preferenceSaving=false;
        function preferenceFeedback(key){
            visibleFeedback.dataset.accountI18n=key;visibleFeedback.textContent=t[key];visibleFeedback.hidden=false;
        }
        function syncRemember(){keep.checked=session.isPersistent(language);}
        function currentSession(){
            if(stored()===credential)return true;
            $('account-private').hidden=true;
            if($('account-signed-out').hidden)$('article-check-section').hidden=true;
            return false;
        }
        function storageChanged(){
            if(!currentSession())location.assign(`${base}/${stored()?'account':'login'}?ui=${ui}`);
            else syncRemember();
        }
        globalThis.addEventListener('storage',storageChanged);
        globalThis.addEventListener('pageshow',storageChanged);
        keep.addEventListener('change',()=>{
            if(!currentSession()){storageChanged();return;}
            const enabled=keep.checked;
            const ok=session.setPersistent(language,credential,enabled);
            syncRemember();
            const key=ok?(enabled?'keepSignedInSaved':'keepSignedInDisabled'):'keepSignedInError';
            keepFeedback.dataset.accountI18n=key;keepFeedback.textContent=t[key];keepFeedback.hidden=false;
        });
        function showUser(user){if(!session.remember(language,credential,user.username))return;$('current-username').textContent=user.username;confirmedVisible=Boolean(user.visible);visible.checked=confirmedVisible;syncRemember();$('account-private').hidden=false;$('article-check-section').hidden=false;}
        visible.addEventListener('change',async()=>{
            if(!currentSession()){storageChanged();return;}
            // Serialize preference writes, independently of article checks.
            // The confirmed value is never changed by an unacknowledged write.
            if(preferenceSaving)return;
            const requested=visible.checked;
            preferenceSaving=true;visible.disabled=true;preferenceFeedback('preferenceSaving');
            try{
                const user=await api('preference',{visible:requested},credential);
                if(!currentSession())return;
                if(typeof user.visible!=='boolean')throw new Error('SERVICE_UNAVAILABLE');
                showUser(user);
                preferenceFeedback(confirmedVisible===requested?'saved':'preferenceError');
            }catch(e){
                if(!currentSession())return;
                visible.checked=confirmedVisible;
                preferenceFeedback('preferenceError');
                if(e.message==='LOGIN_REQUIRED'||e.message==='NOT_ELIGIBLE'){
                    setStatus(e.message,'error');signedOut();
                }
            }finally{preferenceSaving=false;visible.disabled=false;}
        });
        $('article-form').addEventListener('submit',e=>{e.preventDefault();if(!currentSession()){storageChanged();return;}void run(async report=>{
            const input=$('article-title').value.trim();
            const selector=/^https?:\/\//i.test(input)?{diffUrl:input}:{title:input};
            const result=await api('checkPage',{...selector,...(globalThis.crypto?.randomUUID?{requestId:crypto.randomUUID()}:{})},credential);
            if(!currentSession())return;
            const extra=result.credit==='verified'?'verified':result.credit==='anonymous'?'anonymousCredit':result.credit==='already_counted'?'already_counted':null;
            const outcome=result.status==='warning'&&['diff_other_author','diff_not_fixed'].includes(result.reason)?result.reason:
                result.status==='pending'&&['regressed','regressed_uncertain','diff_regressed','diff_uncertain'].includes(result.correction)?result.correction:result.status;
            report([outcome,...(result.status==='resolved'&&result.correction==='diff_uncertain'?['diff_uncertain']:[]),...(extra?[extra]:[])],result.status==='resolved'?'success':result.status==='warning'||result.status==='banned'?'error':'idle');
            if(result.status==='banned')signedOut(true);
        },'check-notice');});
        void run(async()=>{showUser(await api('me',{},credential));setStatus([]);});
    }
})();
