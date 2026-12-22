// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const http=require('node:http');
const {randomBytes,createHash}=require('node:crypto');
const fs=require('node:fs');
const nodePath=require('node:path');
const assets=new Map(['checker.css','checker.js','checker-worker.js','i18n.js','paragraphs.js','stats.css','stats.js','page-ui.js','accounts.js','account-i18n.js','accounts.css','line-numbers.js','account-header.js'].map(name=>[`/assets/${name}`,{body:fs.readFileSync(nodePath.join(__dirname,'..','public',name)),type:name.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'}]));
const {wikipedia,pairifierUrl}=require('./wikis.cjs');
const {version,license,homepage:sourceUrl}=require('../package.json');
const {messages,normalize}=require('../public/i18n.js');
const {render:renderStats,words:statsWords}=require('../public/stats.js');
const licenseUrl='https://www.gnu.org/licenses/agpl-3.0.html';
const {loadConfig}=require('./config.cjs');
const {Repository}=require('./db.cjs');
const {signToken,verifyTokenClaims}=require('./tokens.cjs');
const {createImmediateRechecks}=require('./immediate-rechecks.cjs');
const {AccountService,AccountError,authHeader}=require('./accounts.cjs');
const {accountDocument}=require('./account-page.cjs');
const {headerWords}=require('../public/account-header.js');
const {contactBlock}=require('./contact-block.cjs');

class HttpError extends Error { constructor(status,code){super(code);this.status=status;this.code=code;} }

async function requestBody(req,maxBytes=2048) {
    if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json') throw new HttpError(415,'JSON_REQUIRED');
    if(Number(req.headers['content-length']||0)>maxBytes) throw new HttpError(413,'BODY_TOO_LARGE');
    const chunks=[];let bytes=0;
    for await(const chunk of req.iterator({destroyOnReturn:false})) {
        bytes+=chunk.length;
        if(bytes>maxBytes) {req.resume();throw new HttpError(413,'BODY_TOO_LARGE');}
        chunks.push(chunk);
    }
    try {
        const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error();
        return value;
    } catch {throw new HttpError(400,'INVALID_JSON');}
}

// No article title or token is interpolated into executable JavaScript.
function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function sourceNotice(ui) {
    const t=messages[ui];
    return `<p><span data-i18n="license">${t.license}</span>: <a href="${escapeHtml(licenseUrl)}">${escapeHtml(license)}</a> · <a href="${escapeHtml(sourceUrl)}"><span data-i18n="source">${t.source}</span></a>.</p>`;
}
function sectionNavigation(ui,language,route) {
    const t=headerWords[ui];
    const links=['home','account','randomPage','stats','leaderboard'].map(page=>{
        const href=`${page==='home'?'/':`/wikipedia/${language}/${page}`}?ui=${ui}`;
        return `<a href="${href}" data-section-route="${page}"${page==='account'?' hidden':''}${page===route?' aria-current="page"':''}>${escapeHtml(t[page])}</a>`;
    });
    return `<nav id="section-nav" class="section-nav" data-wiki="${language}" data-route="${route}" aria-label="${escapeHtml(t.sections)}">${links.join(' ')}</nav>`;
}
function languageHeader(ui,languages=['ru'],current=null,route=null) {
    const t=messages[ui], selected=languages.includes(current)?current:languages[0];
    const base=`/wikipedia/${selected}`;
    const options=languages.map(language=>`<option value="${escapeHtml(language)}"${language===selected?' selected':''}>${escapeHtml(wikipedia(language).database)}</option>`).join('');
    return `<header><div class="header-inner"><a class="brand-link" data-launch="/" href="/?ui=${ui}"><span class="brand-mark" aria-hidden="true">«»</span><span class="brand">Wikipedia Pairification</span></a><div class="header-account" id="header-account"><select id="header-wiki" aria-label="${ui==='ru'?'Раздел Википедии':'Wikipedia edition'}">${options}</select><nav id="header-signed-out" data-session-pending class="header-account-links" aria-label="${ui==='ru'?'Аккаунт':'Account'}"><a id="header-login" href="${base}/login?ui=${ui}">${escapeHtml(t.login)}</a><a id="header-register" href="${base}/register?ui=${ui}">${escapeHtml(t.register)}</a></nav><nav id="header-signed-in" class="header-account-links" aria-label="${ui==='ru'?'Аккаунт':'Account'}" hidden><a id="header-profile" href="${base}/account?ui=${ui}">${ui==='ru'?'Личный кабинет':'Account'}</a><button id="header-logout" type="button">${ui==='ru'?'Выйти':'Sign out'}</button></nav></div><span class="version">v${escapeHtml(version)}</span><nav class="language-switch" aria-label="${t.language}"><button type="button" data-language="en" aria-pressed="${ui==='en'}">EN</button><button type="button" data-language="ru" aria-pressed="${ui==='ru'}">RU</button></nav></div>${route?sectionNavigation(ui,selected,route):''}</header>`;
}
function homeDocument(res,info,maxTextBytes,ui) {
    const t=messages[ui];
    const tr=key=>`<span data-i18n="${key}">${escapeHtml(t[key])}</span>`;
    const sections=Object.entries(info.languages).map(([language,links])=>`<div class="wiki-group">
<div class="wiki-label">${escapeHtml(links.wiki)}</div>
<a class="wiki-link" href="${escapeHtml(links.randomPage)}?ui=${ui}" data-launch="${escapeHtml(links.randomPage)}"><span class="wiki-link-copy">${tr('random')} ${tr('randomDescription')}</span><span aria-hidden="true">↗</span></a>
<div class="wiki-sub"><a href="${escapeHtml(links.login)}?ui=${ui}" data-wiki-account="${escapeHtml(language)}" data-session-pending>${escapeHtml(t.login)}</a><a href="${escapeHtml(links.stats)}?ui=${ui}" data-launch="${escapeHtml(links.stats)}">${tr('stats')}</a><a href="${escapeHtml(links.leaderboard)}?ui=${ui}" data-launch="${escapeHtml(links.leaderboard)}">${tr('leaderboard')}</a></div>
</div>`).join('');
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Vary':'Accept','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    res.end(`<!doctype html><html lang="${ui}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t.title}</title><link rel="stylesheet" href="/assets/checker.css"><script src="/assets/i18n.js" defer></script><script src="/assets/account-header.js" defer></script><script src="/assets/paragraphs.js" defer></script><script src="/assets/checker.js" defer></script><script src="/assets/line-numbers.js" defer></script></head><body>
${languageHeader(ui,Object.keys(info.languages))}
<main class="layout"><section><div class="hero"><p class="eyebrow">${tr('eyebrow')}</p><h1>${tr('heading')}</h1><p>${tr('intro')}</p></div>
<div class="panel"><div class="editor-top"><label for="wikitext">${tr('textLabel')}</label><span id="text-size" class="text-size"></span></div>
<div class="editor numbered-editor"><div id="line-numbers" aria-hidden="true" class="line-numbers"><div id="line-number-inner"></div></div><textarea id="wikitext" data-max-bytes="${Number(maxTextBytes)}" placeholder="${t.placeholder}" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="check-status" wrap="soft"></textarea><div id="highlight-layer" class="highlight-layer" aria-hidden="true" hidden><pre id="highlight-mirror" class="mirror"></pre></div></div>
<div class="actions"><button id="check-text" class="primary" type="button" disabled>${t.check}</button>
<div class="checker-options"><label class="check-option"><input type="checkbox" id="green-pairs" checked> ${tr('green')}</label>
<div class="live-options"><label class="check-option"><input type="checkbox" id="live-check"> ${tr('liveCheck')}</label>
<label class="live-delay">${tr('liveDelay')} <input type="number" id="live-delay" min="0" step="1" value="500" disabled> ${tr('milliseconds')}</label></div></div></div>
<div id="check-status" class="status" role="status" aria-live="polite" data-state="idle">${t.idle}</div><div class="engine"><span id="engine-info">${t.engine}</span> <a id="engine-revision" hidden target="_blank" rel="noopener noreferrer"></a></div><p class="privacy">${tr('privacy')}</p><p id="draft-warning" class="status" data-state="error" role="status" hidden>${tr('draftWarning')}</p><noscript><p>${tr('noscript')}</p></noscript></div></section>
<aside class="sidebar" aria-label="${t.sidebar}"><section class="side-card"><h2>${tr('legend')}</h2><ul class="legend"><li><span class="swatch pf-error"></span>${tr('error')}</li><li><span class="swatch pf-near"></span>${tr('near')}</li><li><span class="swatch pf-context"></span>${tr('context')}</li><li><span class="swatch pf-marker"></span>${tr('marker')}</li><li><span class="swatch pf-matched"></span>${tr('matched')}</li></ul></section><section class="side-card"><h2>${tr('articles')}</h2>${sections}</section><section class="side-card"><h2>${tr('about')}</h2><div class="source-links"><a id="script-description" href="${escapeHtml(t.scriptUrl)}">${tr('script')}</a><a href="${escapeHtml(sourceUrl)}">${tr('source')}</a><div>${tr('license')}: <a href="${escapeHtml(licenseUrl)}">${escapeHtml(license)}</a></div></div></section>${contactBlock(ui,true)}</aside></main><footer class="footer">Wikipedia Pairification · Wikimedia Toolforge</footer></body></html>`);
}
const MAX_ISSUE_COUNT=0xffffffff;
function issueCountBound(params,name,errorCode) {
    const values=params.getAll(name);
    if(!values.length || (values.length===1 && values[0]==='')) return null;
    if(values.length!==1 || !/^[0-9]{1,10}$/.test(values[0])) throw new HttpError(400,errorCode);
    const value=Number(values[0]);
    if(value<1 || value>MAX_ISSUE_COUNT) throw new HttpError(400,errorCode);
    return value;
}
function issueCountFilters(params) {
    // Parse independently so a valid bound remains editable even if the other is invalid.
    const filters={minimum:null,maximum:null,error:null};
    try {filters.minimum=issueCountBound(params,'issueCountAtLeast','INVALID_ISSUE_COUNT_AT_LEAST');}
    catch(error) {filters.error=error;}
    try {filters.maximum=issueCountBound(params,'issueCountAtMost','INVALID_ISSUE_COUNT_AT_MOST');}
    catch(error) {filters.error??=error;}
    if(!filters.error && filters.minimum!==null && filters.maximum!==null && filters.minimum>filters.maximum)
        filters.error=new HttpError(400,'INVALID_ISSUE_COUNT_RANGE');
    return filters;
}
const filterErrorMessages={INVALID_ISSUE_COUNT_AT_LEAST:'invalidMinimumIssues',INVALID_ISSUE_COUNT_AT_MOST:'invalidMaximumIssues',INVALID_ISSUE_COUNT_RANGE:'invalidIssueRange'};
function randomFilterForm(language,ui,{minimum=null,maximum=null}={}) {
    const t=messages[ui];
    const field=(id,name,key,value)=>`<div class="random-filter-field"><label for="${id}" data-i18n="${key}">${escapeHtml(t[key])}</label><input type="number" id="${id}" name="${name}" min="1" max="${MAX_ISSUE_COUNT}" step="1" value="${value??''}" inputmode="numeric" aria-describedby="random-filter-hint"></div>`;
    return `<form class="random-filter" action="/wikipedia/${language}/randomPage" method="get"><div class="random-filter-controls">${field('issue-count-at-least','issueCountAtLeast','minimumIssues',minimum)}${field('issue-count-at-most','issueCountAtMost','maximumIssues',maximum)}</div><p id="random-filter-hint" class="random-filter-hint" data-i18n="issueRangeHint">${escapeHtml(t.issueRangeHint)}</p><input type="hidden" name="ui" value="${ui}" data-ui-field><button class="primary" type="submit" data-i18n="randomAgain">${escapeHtml(t.randomAgain)}</button></form>`;
}
function randomPageDocument(res,page,language,token,ui,filters={},languages=[language]) {
    const t=messages[ui];
    const nonce=randomBytes(18).toString('base64');
    const url=pairifierUrl(language,page.title);
    const recheck=`/wikipedia/${language}/recheckPage`;
    res.writeHead(200,{
        'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}' 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
    });
    res.end(`<!doctype html>
<html lang="${ui}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t.randomTitle}</title><link rel="stylesheet" href="/assets/checker.css"><script src="/assets/i18n.js"></script><script src="/assets/account-header.js"></script></head>
<body class="secondary-page launcher-page">${languageHeader(ui,languages,language,'randomPage')}<main class="launcher panel"><h1 data-i18n="randomHeading">${t.randomHeading}</h1>
<p><a id="article" target="_blank" rel="noopener noreferrer" href="${escapeHtml(url)}" data-token="${escapeHtml(token)}" data-recheck="${escapeHtml(recheck)}">${escapeHtml(page.title)}</a></p>
<p class="recorded-issues"><span data-i18n="recordedIssues">${escapeHtml(t.recordedIssues)}</span>: <strong>${escapeHtml(page.issue_count)}</strong></p>
<p id="message">${t.randomFallback}</p>
${randomFilterForm(language,ui,filters)}<p><a data-launch="/wikipedia/${language}/stats" data-i18n="stats" href="/wikipedia/${language}/stats?ui=${ui}">${t.stats}</a></p><p><a data-launch="/" data-i18n="home" href="/?ui=${ui}">${t.home}</a></p></main><footer class="footer">${sourceNotice(ui)}${contactBlock(ui)}</footer>
<script nonce="${nonce}">
(() => {
    const link=document.getElementById('article');
    const message=document.getElementById('message');
    let requested=false, opened=false;
    let selected=${JSON.stringify(ui)};
    const i18n=globalThis.pairificationI18n;
    function setLanguage(value) {
        selected=i18n.normalize(value);
        const t=i18n.messages[selected];
        document.documentElement.lang=selected; document.title=t.randomTitle;
        for(const item of document.querySelectorAll('[data-i18n]'))item.textContent=t[item.dataset.i18n];
        for(const item of document.querySelectorAll('[data-launch]'))item.href=item.dataset.launch+'?ui='+selected;
        for(const field of document.querySelectorAll('[data-ui-field]'))field.value=selected;
        for(const button of document.querySelectorAll('[data-language]'))button.setAttribute('aria-pressed',String(button.dataset.language===selected));
        document.querySelector('.language-switch').setAttribute('aria-label',t.language);
        message.textContent=opened?t.randomOpened:t.randomFallback;
        i18n.saveLanguage(selected);
        try{const url=new URL(location.href);url.searchParams.set('ui',selected);history.replaceState(null,'',url);}catch{}
    }
    if(i18n){
        for(const button of document.querySelectorAll('[data-language]'))button.addEventListener('click',()=>setLanguage(button.dataset.language));
        const explicit=new URLSearchParams(location.search).get('ui');
        const saved=i18n.loadLanguage();
        if(explicit==='ru' || explicit==='en') i18n.saveLanguage(selected);
        else if(saved && saved!==selected)setLanguage(saved);
    }
    function scheduleRecheck() {
        if(requested) return;
        requested=true;
        fetch(link.dataset.recheck,{method:'POST',headers:{'Content-Type':'application/json'},
            credentials:'omit',cache:'no-store',keepalive:true,
            body:JSON.stringify({token:link.dataset.token,deferred:true})
        }).then(response=>{if(!response.ok) requested=false;}).catch(()=>{requested=false;});
    }
    link.addEventListener('click',scheduleRecheck);
    // Opening a blank tab lets us distinguish popup blocking. Sever the opener
    // before navigating; the original Toolforge page remains in place.
    try {
        const tab=window.open('about:blank','_blank');
        if(tab) {
            tab.opener=null;
            tab.location.replace(link.href);
            opened=true;
            message.textContent=i18n?i18n.messages[selected].randomOpened:${JSON.stringify(t.randomOpened)};
            scheduleRecheck();
        }
    } catch { /* The normal target=_blank link is always available. */ }
})();
</script></body></html>`);
}

function wantsHtml(req) {
    return (req.headers.accept || '').split(',').some(value=>{
        const [media,...parameters]=value.trim().toLowerCase().split(';');
        return media.trim()==='text/html' && !parameters.some(parameter=>/^q\s*=\s*0(?:\.0*)?$/.test(parameter.trim()));
    });
}
const visualHeaders={'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"};
function dashboardDocument(res,info,ui,status=200) {
    // Inert JSON script data; escape every '<' to prevent closing the tag.
    const payload=JSON.stringify(info).replace(/</g,'\\u003c');
    const t=statsWords[ui];
    res.writeHead(status,{...visualHeaders,'Vary':res.hasHeader('Vary')?'Accept, Origin':'Accept',...(status===429||status===503?{'Retry-After':'60'}:{})});
    res.end(`<!doctype html><html lang="${ui}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(t.heading)} — Wikipedia Pairification</title><link rel="stylesheet" href="/assets/checker.css"><link rel="stylesheet" href="/assets/stats.css"><script src="/assets/i18n.js" defer></script><script src="/assets/account-header.js" defer></script><script src="/assets/stats.js" defer></script></head><body class="dashboard-page">${languageHeader(ui,info.languages,info.language,'stats')}<main class="dashboard" id="stats-content">${renderStats(info,ui)}</main><script id="stats-data" type="application/json">${payload}</script><footer class="footer dashboard-footer">${sourceNotice(ui)}${contactBlock(ui)}</footer></body></html>`);
}
function launcherErrorDocument(res,language,ui,key,status,filters={},languages=[language]) {
    const t=messages[ui], base=`/wikipedia/${language}`;
    res.writeHead(status,{...visualHeaders,'Content-Security-Policy':visualHeaders['Content-Security-Policy'].replace("form-action 'none'","form-action 'self'"),...(status===429||status===503?{'Retry-After':'60'}:{})});
    res.end(`<!doctype html><html lang="${ui}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(t.randomTitle)}</title><link rel="stylesheet" href="/assets/checker.css"><script src="/assets/i18n.js" defer></script><script src="/assets/account-header.js" defer></script><script src="/assets/page-ui.js" defer></script></head><body class="secondary-page launcher-page" data-page-title="randomTitle">${languageHeader(ui,languages,language,'randomPage')}<main class="launcher panel"><h1 data-i18n="randomHeading">${escapeHtml(t.randomHeading)}</h1><p data-i18n="${key}">${escapeHtml(t[key])}</p>${randomFilterForm(language,ui,filters)}<p><a data-launch="${base}/stats" data-i18n="stats" href="${base}/stats?ui=${ui}">${escapeHtml(t.stats)}</a></p><p><a data-launch="/" data-i18n="home" href="/?ui=${ui}">${escapeHtml(t.home)}</a></p></main><footer class="footer">${sourceNotice(ui)}${contactBlock(ui)}</footer></body></html>`);
}

function createServer(config,repositories,{runImmediate,immediateOptions}={}) {
    if(Buffer.byteLength(config.secret,'utf8')<32) throw Object.assign(new Error('PAIRIFIER_API_SECRET must contain at least 32 bytes'), {code:'PAIRIFIER_API_SECRET_INVALID'});
    const languages=config.languages || ['ru'];
    const accounts=new Map(languages.map(language=>{const repo=repositories.get(language);return [language,new AccountService(repo?.config||{...config,language},repo)];}));
    // A single global HTTP limit, even when additional languages are enabled.
    let inFlight=0,windowStart=Date.now(),requests=0;
    const statsCache=new Map(), statsEpoch=new Map();
    function invalidateStats(language) { statsCache.delete(language);statsEpoch.set(language,(statsEpoch.get(language)||0)+1); }
    async function cachedStats(language,repository) {
        let cached=statsCache.get(language);
        if(!cached || Date.now()-cached.at>=60000) {
            const epoch=statsEpoch.get(language)||0, at=Date.now();
            cached={data:await repository.status(),at};
            // A recheck may have invalidated this snapshot during the read.
            if((statsEpoch.get(language)||0)===epoch) statsCache.set(language,cached);
        }
        return cached;
    }
    const immediate=runImmediate && createImmediateRechecks(runImmediate,{...immediateOptions,
        onComplete(language) { invalidateStats(language); },
        onError(language,error) { console.error(JSON.stringify({event:'immediate_maintenance_failed',language,code:String(error.code||error.name)})); }
    });
    let engineCache=null;
    const maxTextBytes=config.maxTextBytes || 2100000;
    const send=(res,status,data,headers={})=>{
        res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
            'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',...headers});
        res.end(JSON.stringify(data));
    };
    const routes=language=>{
        const base=`/wikipedia/${language}`;
        return {wiki:wikipedia(language).database,randomPage:`${base}/randomPage`,randomPageName:`${base}/randomPageName`,
            recheckPage:`${base}/recheckPage`,stats:`${base}/stats`,statsJson:`${base}/stats.json`,readyz:`${base}/readyz`,scanSession:`${base}/scanSession`,register:`${base}/register`,login:`${base}/login`,account:`${base}/account`,leaderboard:`${base}/leaderboard`,accountPageStatus:`${base}/account/pageStatus`,accountCheckPage:`${base}/account/checkPage`};
    };
    const server=http.createServer({maxHeaderSize:8192},async(req,res)=>{
        let path,ui,params,filters={minimum:null,maximum:null};
        try {const url=new URL(req.url,'http://localhost');path=url.pathname;params=url.searchParams;ui=normalize(params.get('ui'));}
        catch {send(res,400,{error:'INVALID_REQUEST_TARGET'});return;}
        const match=/^\/wikipedia\/([a-z]+)(?:\/(.*))?$/.exec(path);
        const language=match?.[1];
        const repository=languages.includes(language) && repositories.get(language);
        const wiki=repository?wikipedia(language):null;
        const route=match?.[2] || '';
        const service=accounts.get(language);
        const leaderboardPage=repository&&req.method==='GET'&&route==='leaderboard'&&wantsHtml(req);
        const renderAccount=options=>accountDocument(res,{route,language,ui,enabled:Boolean(service.config.accountRight),right:service.config.accountRight,header:languageHeader(ui,languages,language,route),footer:sourceNotice(ui),...options});
        const leaderboardError=(status,error)=>{
            res.setHeader('Retry-After','60');
            renderAccount({status,error});
        };
        const origin=req.headers.origin;
        const origins=new Set(wiki?[wiki.origin,wiki.mobileOrigin,config.publicUrl].filter(Boolean):[]);
        if(origin && origins.has(origin)) {
            res.setHeader('Access-Control-Allow-Origin',origin);
            res.setHeader('Vary','Origin');
        }
        if(req.method==='OPTIONS') {
            if(!repository) {send(res,404,{error:'NOT_FOUND'});return;}
            if(!origins.has(origin)) {send(res,403,{error:'ORIGIN_NOT_ALLOWED'});return;}
            res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':route.startsWith('account/')?'Content-Type, Authorization':'Content-Type','Access-Control-Max-Age':'600'});
            res.end();return;
        }
        if(req.method==='GET' && assets.has(path)) {
            const asset=assets.get(path);
            res.writeHead(200,{'Content-Type':asset.type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'none'; worker-src 'none'"});
            res.end(asset.body);return;
        }
        if(path==='/healthz' && req.method==='GET') {send(res,200,{status:'ok'});return;}
        if(Date.now()-windowStart>=60000) {windowStart=Date.now();requests=0;}
        if(++requests>60 || inFlight>=2) {
            if(repository && req.method==='GET' && route==='stats' && wantsHtml(req)) dashboardDocument(res,{language,languages,data:null},ui,429);
            else if(leaderboardPage)leaderboardError(429,'RATE_LIMITED');
            else if(repository && req.method==='GET' && route==='randomPage' && wantsHtml(req)) {
                filters=issueCountFilters(params);
                launcherErrorDocument(res,language,ui,'rateLimited',429,filters,languages);
            }
            else send(res,429,{error:'RATE_LIMITED'},{'Retry-After':'60'});return;
        }
        inFlight++;
        try {
            if(req.method==='GET' && path==='/assets/pairifier-engine.js') {
                // Only public, validated code is served. Never accept article text here.
                // Reuse the same active revision as the first enabled wiki; cache briefly.
                const primary=languages[0];
                if(!engineCache || Date.now()-engineCache.at>=60000) {
                    const engine=await repositories.get(primary).engine();
                    if(!engine) {send(res,503,{error:'NOT_INITIALIZED'},{'Retry-After':'60'});return;}
                    const revisionId=Number(engine.revision_id);
                    if(!Number.isSafeInteger(revisionId) || revisionId<1 || typeof engine.version!=='string' || Number(engine.api_version)!==1 || typeof engine.source!=='string' || Buffer.byteLength(engine.source,'utf8')>2000000 || createHash('sha256').update(engine.source,'utf8').digest('hex')!==engine.sha256) throw new Error('Invalid stored analyzer');
                    const metadata={revisionId,version:engine.version,maxTextBytes,language:primary};
                    engineCache={at:Date.now(),body:`${engine.source}\n;globalThis.__pairificationEngine=Object.freeze(${JSON.stringify(metadata)});\n`};
                }
                res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'none'"});
                res.end(engineCache.body);return;
            }
            if(req.method==='GET' && path==='/') {
                const info={name:'Pairifier Toolforge',version,license,licenseUrl,sourceUrl,languages:Object.fromEntries(languages.map(lang=>[lang,routes(lang)])),
                    description:messages[ui].description};
                // Preserve JSON for clients without an explicit HTML request.
                if (wantsHtml(req)) homeDocument(res,info,maxTextBytes,ui);
                else send(res,200,info,{'Vary':'Accept'});
                return;
            }
            if(!repository) {send(res,404,{error:'NOT_FOUND'});return;}
            if(req.method==='GET' && route==='') {send(res,200,{version,license,licenseUrl,sourceUrl,language,...routes(language)});return;}
            // Account routes are isolated per wiki. Credentials never enter URLs or logs.
            if(req.method==='GET' && ['register','login','account','leaderboard'].includes(route)) {
                const data=route==='leaderboard'?await service.leaderboard():null;
                if(route==='leaderboard'&&!leaderboardPage){send(res,200,data);return;}
                renderAccount({data});return;
            }
            if(req.method==='POST' && route.startsWith('account/')) {
                if(origin && !origins.has(origin))throw new HttpError(403,'ORIGIN_NOT_ALLOWED');
                const body=await requestBody(req,route==='account/checkPage'?16384:2048);
                let result;
                switch(route){
                case 'account/register': result=await service.start(body,ui);break;
                case 'account/confirm': result=await service.confirm(body);break;
                case 'account/login': result=await service.current(body.token);break;
                case 'account/me': result=await service.current(authHeader(req));break;
                case 'account/preference': result=await service.preference(authHeader(req),body);break;
                case 'account/pageStatus': result=await service.pageStatus(authHeader(req),body);break;
                case 'account/checkPage': result=await service.checkPage(authHeader(req),body);invalidateStats(language);break;
                default: throw new HttpError(404,'NOT_FOUND');
                }
                send(res,200,result);return;
            }
            if(req.method==='GET' && route==='readyz') {
                const revision=await repository.state('active_engine');
                send(res,revision?200:503,{ready:Boolean(revision),language,analyzerRevisionId:revision});return;
            }
            if(req.method==='GET' && route==='scanSession') {
                send(res,200,{active:await repository.scanSessionActive()});return;
            }
            if(req.method==='GET' && ['stats','stats.json'].includes(route)) {
                const cached=await cachedStats(language,repository);
                if(route==='stats' && wantsHtml(req)) dashboardDocument(res,{language,languages,data:cached.data,cachedAt:new Date(cached.at).toISOString()},ui);
                else send(res,200,cached.data,route==='stats'?{'Vary':origin&&origins.has(origin)?'Accept, Origin':'Accept'}:{});
                return;
            }
            if(req.method==='GET' && ['randomPageName','randomPage'].includes(route)) {
                filters=issueCountFilters(params);
                if(filters.error) {
                    if(route==='randomPage' && wantsHtml(req)) {launcherErrorDocument(res,language,ui,filterErrorMessages[filters.error.code],400,filters,languages);return;}
                    throw filters.error;
                }
                const {minimum,maximum}=filters;
                const page=await (maximum!==null?repository.randomPage(minimum,maximum):minimum!==null?repository.randomPage(minimum):repository.randomPage());
                if(!page) {
                    const ready=await repository.state('active_engine');
                    if(route==='randomPage' && wantsHtml(req)) launcherErrorDocument(res,language,ui,ready?(minimum!==null||maximum!==null?'noFilteredCandidates':'noCandidates'):'notReady',ready?404:503,filters,languages);
                    else send(res,ready?404:503,{error:ready?'NO_CANDIDATES':'NOT_INITIALIZED'});return;
                }
                const pageId=Number(page.page_id),revisionId=Number(page.page_revision_id);
                const token=signToken(pageId,revisionId,config.secret,config.tokenTtlSeconds,Date.now(),language);
                if(route==='randomPage') {randomPageDocument(res,page,language,token,ui,filters,languages);return;}
                send(res,200,{
                    language,wiki:wiki.database,title:page.title,pageId,revisionId,issueCount:page.issue_count,
                    analyzerRevisionId:Number(page.engine_revision_id),activeAnalyzerRevisionId:page.active_engine_revision_id,
                    checkedAt:`${page.checked_at.replace(' ','T')}Z`,
                    lastLiveCheckedAt:page.live_checked_at?`${page.live_checked_at.replace(' ','T')}Z`:null,
                    source:page.origin,
                    needsRecheck:page.origin!=='live' || Number(page.engine_revision_id)!==Number(page.active_engine_revision_id),
                    token,editUrl:pairifierUrl(language,page.title)
                });return;
            }
            if(req.method==='POST' && route==='recheckPage') {
                if(origin && !origins.has(origin)) throw new HttpError(403,'ORIGIN_NOT_ALLOWED');
                const body=await requestBody(req);
                // Older clients may still include a pageId; it is never the source of identity.
                if(body.pageId!==undefined && (!Number.isSafeInteger(body.pageId) || body.pageId<1)) throw new HttpError(400,'INVALID_PAGE_ID');
                if(body.observedRevisionId!==undefined && (!Number.isSafeInteger(body.observedRevisionId) || body.observedRevisionId<1)) throw new HttpError(400,'INVALID_REVISION_ID');
                if(body.deferred!==undefined && typeof body.deferred!=='boolean') throw new HttpError(400,'INVALID_DEFERRED');
                const claims=verifyTokenClaims(body.token,config.secret,Date.now(),language);
                if(!claims || (body.pageId!==undefined && body.pageId!==claims.pageId)) throw new HttpError(403,'INVALID_TOKEN');
                // The signed page ID is authoritative; the optional legacy revision hint is ignored.
                // A delayed request never postpones an existing immediate request.
                const pageId=claims.pageId;
                const result=await (body.deferred?repository.enqueue(pageId,true):repository.enqueue(pageId));
                if(result==='missing') throw new HttpError(404,'PAGE_NOT_INDEXED');
                if(result==='full') {send(res,503,{error:'QUEUE_FULL'},{'Retry-After':'3600'});return;}
                invalidateStats(language);
                send(res,202,{status:'queued',language,pageId,message:messages[ui].queued});
                // Only a validated, committed immediate request wakes the worker.
                // HTTP never waits for upstream fetch or analysis.
                if(!body.deferred) immediate?.notify(language);
                return;
            }
            send(res,404,{error:'NOT_FOUND'});
        } catch(error) {
            if(error instanceof HttpError || error instanceof AccountError) {
                if(error.status===413) {res.setHeader('Connection','close');req.resume();}
                send(res,error.status,{error:error.code});
            }
            else {
                console.error(JSON.stringify({event:'http_failed',language,code:String(error.code||error.name)}));
                if(req.method==='GET' && route==='stats' && repository && wantsHtml(req)) dashboardDocument(res,{language,languages,data:null},ui,503);
                else if(leaderboardPage)leaderboardError(503,'leaderboardUnavailable');
                else if(req.method==='GET' && route==='randomPage' && repository && wantsHtml(req)) launcherErrorDocument(res,language,ui,'serviceUnavailable',503,filters,languages);
                else send(res,503,{error:'SERVICE_UNAVAILABLE'},{'Retry-After':'60'});
            }
        } finally {inFlight--;}
    });
    server.requestTimeout=15000;
    server.headersTimeout=10000;
    server.keepAliveTimeout=5000;
    server.stopImmediateRechecks=()=>immediate?.close() || Promise.resolve();
    server.once('close',()=>{void server.stopImmediateRechecks();});
    return server;
}

async function main(startup) {
    const config=loadConfig();
    const repositories=new Map(config.languages.map(language=>[language,new Repository(loadConfig(process.env,language))]));
    startup.stage='credit_schema';
    for(const [language,repository] of repositories) {
        startup.language=language;
        await repository.migrateCredits();
    }
    startup.stage='webservice';
    delete startup.language;
    const {maintain}=require('./jobs.cjs');
    const server=createServer(config,repositories,{runImmediate:(language,options)=>
        maintain(loadConfig(process.env,language),repositories.get(language),options)});
    server.listen(config.port,'0.0.0.0',()=>console.log(JSON.stringify({event:'listening',port:config.port})));
    const shutdown=()=>{
        const stopped=server.stopImmediateRechecks();
        server.close(()=>{void stopped.finally(()=>process.exit(0));});
        setTimeout(()=>{server.closeAllConnections();process.exit(0);},10000).unref();
    };
    process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}

if(require.main===module) {
    const startup={stage:'configuration'};
    main(startup).catch(error=>{
        // Configuration values and SQL error messages may contain credentials.
        console.error(JSON.stringify({event:'startup_failed',...startup,code:String(error.code||error.name)}));
        process.exitCode=1;
    });
}

module.exports={createServer,requestBody};
