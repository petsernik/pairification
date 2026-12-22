// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const words=require('../public/account-i18n.js');
const {wikipedia}=require('./wikis.cjs');
const {contactBlock}=require('./contact-block.cjs');
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function accountDocument(res,{route,language,ui,enabled,right,header,footer,data,status=200,error}){
    const t=words[ui],base=`/wikipedia/${language}`,origin=wikipedia(language).origin;
    const tr=key=>`<span data-account-i18n="${key}">${esc(t[key])}</span>`;
    const link=(route,key=route)=>`<a href="${base}/${route}?ui=${ui}" data-launch="${base}/${route}">${tr(key)}</a>`;
    const recoveryHelp=`<p class="account-note">${tr('registeredHelp')}</p>`;
    const sectionTitle=route==='register'?'registerHeading':route==='login'?'loginHeading':route==='leaderboard'?'leaderboardHeading':'accountHeading';
    const statusRegion=id=>`<div id="${id}" class="status account-status" role="status" aria-live="polite" aria-atomic="true" hidden></div>`;
    const msg=statusRegion('account-status');
    let content='';
    if(route==='leaderboard'&&error){
        content=`<div class="status account-status" data-state="error">${tr(error)}</div><p>${link('leaderboard','leaderboardRetry')}</p>`;
    }else if(route==='leaderboard'){
        const format=n=>new Intl.NumberFormat(ui==='ru'?'ru-RU':'en-US').format(n);
        const rows=(data?.users||[]).map((row,i)=>`<tr><td>${i+1}</td><td><a href="${origin}/wiki/User:${encodeURIComponent(row.username.replace(/ /g,'_'))}" rel="noopener noreferrer" target="_blank">${esc(row.username)}</a></td><td>${format(row.fixed)}</td></tr>`).join('');
        content=`<p>${tr('leaderboardIntro')}</p><div class="leaderboard-summary"><div><span>${tr('total')}</span><strong>${format(data?.total||0)}</strong></div><div><span>${tr('anonymous')}</span><strong>${format(data?.anonymous||0)}</strong></div></div><div class="leaderboard-scroll"><table><thead><tr><th>${tr('rank')}</th><th>${tr('participant')}</th><th>${tr('fixed')}</th></tr></thead><tbody>${rows||`<tr><td colspan="3">${tr('none')}</td></tr>`}</tbody></table></div>`;
    }else if(!enabled){content=`<p>${tr('ACCOUNTS_DISABLED')}</p>`;}
    else if(route==='register'){
        const copyField=(id,buttonId,label,field)=>`<div class="account-copy">
            <div class="account-copy-header">
                <label for="${id}">${tr(label)}</label>
                <button type="button" class="copy-button" id="${buttonId}" aria-controls="${id}">
                    <span class="copy-default">${tr('copy')}</span>
                    <span class="copy-done"><span aria-hidden="true">✓ </span>${tr('copied')}</span>
                </button>
            </div>
            ${field}
            <div id="${id}-feedback" class="copy-feedback" role="status" aria-atomic="true"></div>
        </div>`;
        content=`<p>${tr('registerIntro')}</p><p class="account-note">${tr('registrationPrivacy')}</p><p class="account-note">${tr('requiredRight')}: <code>${esc(right)}</code></p><form id="registration-form"><label for="username">${tr('username')}</label><input id="username" type="text" maxlength="255" required autocomplete="username"><label class="account-check"><input type="checkbox" id="recover-token"> ${tr('recover')}</label><button class="primary" type="submit">${tr('start')}</button></form>${msg}
        <section id="proof-box" class="account-step" hidden>
            <h2>${tr('proofHeading')}</h2><p>${tr('proofIntro')}</p>
            ${copyField('proof-phrase','copy-phrase','phraseLabel','<textarea id="proof-phrase" rows="3" readonly spellcheck="false"></textarea>')}
            <p><a id="proof-sandbox" target="_blank" rel="noopener noreferrer">${tr('sandbox')}</a></p>
            <p class="account-note">${tr('proofDeadline')}</p>
            <button class="primary" id="confirm-proof" type="button">${tr('confirm')}</button>
        </section>
        <section id="secret-box" class="account-step" hidden>
            <h2>${tr('secretHeading')}</h2><p>${tr('secretWarning')}</p>
            ${copyField('issued-token','copy-token','tokenLabel','<input id="issued-token" readonly autocomplete="off" spellcheck="false">')}
            <button class="primary" id="enter-account" type="button">${tr('enterAccount')}</button>
        </section>${recoveryHelp}`;
    }else if(route==='login'){
        content=`<p>${tr('loginIntro')}</p><form id="login-form"><label for="login-token">${tr('tokenLabel')}</label><input id="login-token" type="password" required minlength="64" maxlength="64" autocomplete="current-password" spellcheck="false"><button class="primary" type="submit">${tr('login')}</button></form>${msg}<p>${link('register','forgot')}</p>${recoveryHelp}`;
    }else{
        content=`${msg}<div id="account-private" hidden><div class="account-identity"><div>${tr('signedIn')}: <strong id="current-username"></strong></div></div><section class="account-step account-session-settings"><label class="account-check"><input type="checkbox" id="keep-signed-in" aria-describedby="keep-signed-in-note"> ${tr('keepSignedIn')}</label><p class="account-note" id="keep-signed-in-note">${tr('keepSignedInNote')}</p><p class="account-note" id="keep-signed-in-feedback" role="status" aria-live="polite" hidden></p></section><section class="account-step account-leaderboard-settings"><label class="account-check"><input type="checkbox" id="visible-name" aria-describedby="visible-name-note"> ${tr('showName')}</label><p class="account-note" id="visible-name-note">${tr('privacy')}</p><p class="account-note" id="visible-name-feedback" role="status" aria-live="polite" hidden></p></section></div>
        <section class="account-step account-article-check" id="article-check-section" aria-labelledby="article-check-heading" hidden>
            <h2 id="article-check-heading">${tr('checkHeading')}</h2>
            <div id="article-check-controls">
                <p class="account-rule">${tr('rule')}</p>
                <form id="article-form"><label for="article-title">${tr('articleTitle')}</label><input type="text" id="article-title" required maxlength="2048" autocomplete="off" spellcheck="false" aria-describedby="article-hint diff-warning"><p class="account-note" id="article-hint">${tr('checkHint')}</p><p class="account-diff-warning" id="diff-warning">${tr('diffWarning')}</p><button class="primary" type="submit">${tr('check')}</button></form>
            </div>
            ${statusRegion('check-notice')}
        </section><div id="account-signed-out" hidden>${recoveryHelp}</div>`;
    }
    res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Vary':'Accept','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    res.end(`<!doctype html><html lang="${ui}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(t[sectionTitle])} — Wikipedia Pairification</title><link rel="stylesheet" href="/assets/checker.css"><link rel="stylesheet" href="/assets/accounts.css"><script src="/assets/i18n.js" defer></script><script src="/assets/account-i18n.js" defer></script><script src="/assets/account-header.js" defer></script><script src="/assets/accounts.js" defer></script></head><body class="secondary-page account-page" data-account-route="${route}" data-language-section="${language}" data-wiki-origin="${origin}" data-account-enabled="${enabled}">${header}<main class="account-main"><section class="panel account-panel"><h1 data-account-i18n="${sectionTitle}">${esc(t[sectionTitle])}</h1><div class="account-section-name">${esc(language.toUpperCase())} · ${esc(wikipedia(language).database)}</div>${content}</section></main><footer class="footer">${footer}${contactBlock(ui)}</footer></body></html>`);
}
module.exports={accountDocument};
