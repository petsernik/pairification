// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const {randomBytes,createHash}=require('node:crypto');
const {wikipedia}=require('./wikis.cjs');
const {WikiClient}=require('./wiki.cjs');
const {createAnalyzer}=require('./analyzer.cjs');
const {asResult,shouldAccept}=require('./domain.cjs');
const {parseDiffUrl,resolveDiff}=require('./account-diff.cjs');

const CHALLENGE_MINUTES=15;
const RECENT_EDITS=50;
const token=()=>randomBytes(32).toString('hex');
const digest=value=>createHash('sha256').update(value,'utf8').digest('hex');
const validToken=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
class AccountError extends Error {
    constructor(status,code) {super(code);this.status=status;this.code=code;}
}
const fail=(status,code)=>{throw new AccountError(status,code);};
function positive(value){return Number.isSafeInteger(value)&&value>0;}
function normalizeName(value){
    if(typeof value!=='string') fail(400,'INVALID_USERNAME');
    const name=value.replace(/_/g,' ').trim().replace(/ +/g,' ').normalize('NFC');
    if(!name || Buffer.byteLength(name)>255 || /[\x00-\x1f\x7f#<>\[\]{}|]/u.test(name))fail(400,'INVALID_USERNAME');
    const [first,...rest]=Array.from(name);return first.toUpperCase()+rest.join('');
}
function pageSelector(body){
    if(positive(body.pageId))return {pageId:body.pageId};
    if(typeof body.title!=='string')fail(400,'INVALID_TITLE');
    const title=body.title.replace(/_/g,' ').trim().normalize('NFC');
    if(!title||title.length>512||/[\x00-\x1f\x7f#<>\[\]{}|]/u.test(title))fail(400,'INVALID_TITLE');
    const [first,...rest]=Array.from(title);return {title:first.toUpperCase()+rest.join('')};
}
function phraseFor(code,ui){return ui==='ru'?`Согласен на регистрацию на сайте https://pairification.toolforge.org (код: ${code}).`:`I agree to register at https://pairification.toolforge.org (code: ${code}).`;}
// Use the same explicit title for the edit link and the server-side proof.
function sandboxTitle(username, language = 'ru') {
    return language === 'ru' ? `Участник:${username}/Песочница` : `User:${username}/sandbox`;
}
function proofText(revision,maxBytes){
    const slot=revision?.slots?.main;
    if(!slot||Object.hasOwn(revision,'texthidden')||Object.hasOwn(slot,'texthidden')||
        (slot.contentmodel||revision.contentmodel)!=='wikitext'||typeof slot.content!=='string'||
        Buffer.byteLength(slot.content,'utf8')>maxBytes)return null;
    return slot.content;
}
function verifySandboxProof(pages,challenge,maxBytes){
    if(!Array.isArray(pages)||pages.length!==1)fail(503,'PROOF_UNAVAILABLE');
    const page=pages[0];
    if(page.missing||page.invalid||page.ns!==2||page.redirect)fail(409,'PROOF_NOT_FOUND');
    const recent=page.revisions,latest=recent?.[0];
    if(!Array.isArray(recent)||!latest||!positive(latest.revid)||Number(page.lastrevid)!==latest.revid)fail(503,'PROOF_UNAVAILABLE');
    const start=dateMs(challenge.created_at),end=dateMs(challenge.expires_at),edited=Date.parse(latest.timestamp);
    if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(edited))fail(503,'PROOF_UNAVAILABLE');
    if(Object.hasOwn(latest,'userhidden')||Number(latest.userid)!==Number(challenge.user_id)||edited<start||edited>end)fail(409,'PROOF_NOT_FOUND');
    // A visible exact edit summary is sufficient, regardless of the text.
    if(!Object.hasOwn(latest,'commenthidden')&&typeof latest.comment==='string'&&latest.comment.trim()===challenge.phrase)return;
    // For a text proof, require the latest editor to have introduced the phrase.
    const text=proofText(latest,maxBytes);
    if(text===null)fail(503,'PROOF_UNAVAILABLE');
    if(!text.includes(challenge.phrase))fail(409,'PROOF_NOT_FOUND');
    if(latest.parentid===0)return; // Creation of a new sandbox.
    const parent=recent[1];
    if(!positive(latest.parentid)||parent?.revid!==latest.parentid)fail(503,'PROOF_UNAVAILABLE');
    const before=proofText(parent,maxBytes);
    if(before===null)fail(503,'PROOF_UNAVAILABLE');
    if(before.includes(challenge.phrase))fail(409,'PROOF_NOT_FOUND');
}
function dateMs(value){return Date.parse(String(value).includes('T')?value:String(value).replace(' ','T')+'Z');}
function tables(language){wikipedia(language);return Object.fromEntries(['eligible_users','accounts','registration','credits','pages','queue'].map(k=>[k,`pf_${language}_${k}`]));}
function publicAccount(row){return {userId:Number(row.user_id),username:row.username,visible:Boolean(row.visible),warnings:Number(row.warnings)};}
function assertEnabled(config){if(!config.accountRight)fail(403,'ACCOUNTS_DISABLED');}
function authHeader(req){const match=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'');if(!match)fail(401,'LOGIN_REQUIRED');return match[1];}

class AccountService {
    constructor(config,repository,{wikiFactory=()=>new WikiClient(config,repository),analyzerFactory=createAnalyzer,now=Date.now}={}){
        this.config=config;this.repo=repository;this.t=tables(config.language||'ru');this.wikiFactory=wikiFactory;this.analyzerFactory=analyzerFactory;this.now=now;
    }
    async withWiki(fn){
        const lease=await this.repo.acquireLease('maintenance');
        if(!lease)fail(503,'MAINTENANCE_BUSY');
        const wiki=this.wikiFactory();
        try{return await fn(wiki,lease);}
        finally{await this.repo.releaseLease(lease,Math.max(0,(wiki.nextAllowed||0)-this.now()));}
    }
    async apiAllowance(name,limit){if(!await this.repo.budget(name,1,limit))fail(429,'ACCOUNT_LIMIT');}
    async eligible(username){
        const rows=await this.repo.connection(c=>c.query(`SELECT user_id,username FROM ${this.t.eligible_users} WHERE username=?`,[username]));
        if(rows.length)return {userId:Number(rows[0].user_id),username:rows[0].username};
        // Cache miss only. Account requests have a separate cap within the shared API budget.
        await this.apiAllowance('account_lookup',30);
        return this.withWiki(async (wiki,lease)=>{
            const response=await wiki.query({list:'users',ususers:username,usprop:'rights'},{raw:true,maxBytes:256000});
            const user=response.query.users?.[0];
            if(!user || !positive(user.userid)||!Array.isArray(user.rights)||!user.rights.includes(this.config.accountRight))fail(403,'NOT_ELIGIBLE');
            await this.repo.transaction(async c=>{
                await this.repo.assertLease(c,lease);
                await c.query(`DELETE FROM ${this.t.eligible_users} WHERE username=? AND user_id<>?`,[user.name,user.userid]);
                await c.query(`INSERT INTO ${this.t.eligible_users}(user_id,username) VALUES (?,?) ON DUPLICATE KEY UPDATE username=VALUES(username)`,[user.userid,user.name]);
            });
            return {userId:user.userid,username:user.name};
        });
    }
    async start(body,ui){
        assertEnabled(this.config);
        const username=normalizeName(body.username);
        if(body.reset!==undefined && typeof body.reset!=='boolean')fail(400,'INVALID_RESET');
        await this.apiAllowance('account_challenges',60);
        const user=await this.eligible(username);
        const secret=token(),phrase=phraseFor(randomBytes(12).toString('hex').toUpperCase(),ui);
        return this.repo.transaction(async c=>{
            const [existing]=await c.query(`SELECT generation,banned FROM ${this.t.accounts} WHERE user_id=? FOR UPDATE`,[user.userId]);
            if(existing?.banned)fail(403,'BANNED');
            if(existing&&!body.reset)fail(409,'ALREADY_REGISTERED');
            await c.query(`DELETE FROM ${this.t.registration} WHERE expires_at<=UTC_TIMESTAMP()`);
            await c.query(`INSERT INTO ${this.t.registration}(secret_hash,user_id,username,phrase,generation,created_at,expires_at) VALUES (?,?,?,?,?,UTC_TIMESTAMP(),TIMESTAMPADD(MINUTE,?,UTC_TIMESTAMP()))`,[digest(secret),user.userId,user.username,phrase,existing?Number(existing.generation):0,CHALLENGE_MINUTES]);
            return {challenge:secret,phrase,username:user.username,sandboxTitle:sandboxTitle(user.username,this.config.language),expiresIn:CHALLENGE_MINUTES*60,reset:Boolean(existing)};
        });
    }
    async confirm(body){
        assertEnabled(this.config);
        if(!validToken(body.challenge))fail(400,'INVALID_CHALLENGE');
        const hash=digest(body.challenge);
        const [challenge]=await this.repo.connection(c=>c.query(`SELECT * FROM ${this.t.registration} WHERE secret_hash=? AND expires_at>UTC_TIMESTAMP()`,[hash]));
        if(!challenge)fail(410,'CHALLENGE_EXPIRED');
        await this.apiAllowance('account_proofs',40);
        return this.withWiki(async(wiki,lease)=>{
            // Query this exact title without redirects or author filters: an
            // intervening edit by another account must invalidate the proof.
            const proof=await wiki.query({prop:'info|revisions',titles:sandboxTitle(challenge.username,this.config.language),
                rvprop:'ids|userid|timestamp|comment|content|contentmodel',rvslots:'main',rvlimit:'2',rvdir:'older'},
                {raw:true,maxBytes:16*1024*1024});
            verifySandboxProof(proof.query.pages,challenge,this.config.maxTextBytes);
            const credential=token();
            return this.repo.transaction(async c=>{
                await this.repo.assertLease(c,lease);
                const [current]=await c.query(`SELECT * FROM ${this.t.registration} WHERE secret_hash=? AND expires_at>UTC_TIMESTAMP() FOR UPDATE`,[hash]);
                if(!current)fail(410,'CHALLENGE_EXPIRED');
                const [existing]=await c.query(`SELECT * FROM ${this.t.accounts} WHERE user_id=? FOR UPDATE`,[challenge.user_id]);
                const [eligible]=await c.query(`SELECT username FROM ${this.t.eligible_users} WHERE user_id=?`,[challenge.user_id]);
                if(!eligible)fail(403,'NOT_ELIGIBLE');
                if(existing?.banned)fail(403,'BANNED');
                if(Number(existing?.generation||0)!==Number(current.generation))fail(409,'CHALLENGE_SUPERSEDED');
                if(existing){await c.query(`UPDATE ${this.t.accounts} SET token_hash=?,generation=generation+1,username=? WHERE user_id=?`,[digest(credential),eligible.username,challenge.user_id]);}
                else{await c.query(`INSERT INTO ${this.t.accounts}(user_id,username,token_hash) VALUES (?,?,?)`,[challenge.user_id,eligible.username,digest(credential)]);}
                await c.query(`DELETE FROM ${this.t.registration} WHERE user_id=?`,[challenge.user_id]);
                return {token:credential,username:eligible.username};
            });
        });
    }
    async authenticate(credential){
        assertEnabled(this.config);
        if(!validToken(credential))fail(401,'LOGIN_REQUIRED');
        const [row]=await this.repo.connection(c=>c.query(`SELECT a.*,e.username AS current_name FROM ${this.t.accounts} a LEFT JOIN ${this.t.eligible_users} e USING(user_id) WHERE a.token_hash=?`,[digest(credential)]));
        if(!row||row.banned)fail(401,'LOGIN_REQUIRED');
        if(!row.current_name)fail(403,'NOT_ELIGIBLE');
        return {...row,username:row.current_name};
    }
    async current(credential){return publicAccount(await this.authenticate(credential));}
    async preference(credential,body){
        const user=await this.authenticate(credential);
        if(typeof body.visible!=='boolean')fail(400,'INVALID_PREFERENCE');
        await this.repo.connection(c=>c.query(`UPDATE ${this.t.accounts} SET visible=? WHERE user_id=? AND token_hash=? AND banned=0`,[body.visible?1:0,user.user_id,digest(credential)]));
        // MariaDB may report zero for a no-op update; re-authenticate instead of assuming success.
        return this.current(credential);
    }
    async lookup(body){
        const selector=pageSelector(body);
        const rows=await this.repo.connection(c=>selector.pageId?c.query(`SELECT * FROM ${this.t.pages} WHERE page_id=?`,[selector.pageId]):c.query(`SELECT * FROM ${this.t.pages} WHERE title=? AND BINARY title=BINARY ? LIMIT 2`,[selector.title,selector.title]));
        if(rows.length>1)fail(409,'AMBIGUOUS_TITLE');
        return rows[0]||null;
    }
    async pageStatus(credential,body){
        await this.authenticate(credential);const row=await this.lookup(body);
        return {known:Boolean(row),pending:row?.status==='pending',...(row?{pageId:Number(row.page_id),title:row.title,issueCount:Number(row.issue_count),status:row.status}:{})};
    }
    async violation(user,credential,pageId,revisionId,lease,requestId,proof=null){
        return this.repo.transaction(async c=>{
            await this.repo.assertLease(c,lease);
            const [row]=await c.query(`SELECT * FROM ${this.t.accounts} WHERE user_id=? FOR UPDATE`,[user.user_id]);
            if(!row||row.banned||row.token_hash!==digest(credential))fail(401,'LOGIN_REQUIRED');
            if(proof){
                const [current]=await c.query(`SELECT * FROM ${this.t.pages} WHERE page_id=? FOR UPDATE`,[pageId]);
                if(!current||current.status!=='pending'||Number(current.page_revision_id)!==Number(proof.row.page_revision_id)||Number(current.engine_revision_id)!==Number(proof.row.engine_revision_id))return {status:'superseded'};
            }
            const reason=proof?{reason:proof.reason}:{};
            // Only an explicitly repeated idempotency key for the same page/revision
            // is a retry, not another violation. A distinct confirmed violation bans.
            if(requestId && row.last_violation_request===requestId && Number(row.last_violation_page)===pageId && Number(row.last_violation_revision)===revisionId && Number(row.warnings)>0 && this.now()-dateMs(row.last_violation_at)<300000)return {status:'warning',warnings:1,...reason};
            const banned=Number(row.warnings)>=1;
            await c.query(`UPDATE ${this.t.accounts} SET warnings=?,banned=?,token_hash=IF(?=1,NULL,token_hash),last_violation_page=?,last_violation_revision=?,last_violation_request=?,last_violation_at=UTC_TIMESTAMP() WHERE user_id=?`,[banned?2:1,banned?1:0,banned?1:0,pageId,revisionId,requestId||null,user.user_id]);
            return {status:banned?'banned':'warning',warnings:banned?2:1,...reason};
        });
    }
    async checkPage(credential,body){
        const requestId=body.requestId;
        if(requestId!==undefined&&(typeof requestId!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)))fail(400,'INVALID_REQUEST_ID');
        const user=await this.authenticate(credential);
        const parsed=body.diffUrl===undefined?null:parseDiffUrl(body.diffUrl,this.config.language);
        if(body.diffUrl!==undefined&&(!parsed||body.title!==undefined||body.pageId!==undefined))fail(400,'INVALID_DIFF');
        let row=await this.lookup(parsed?{title:parsed.title}:body);
        if(row?.status!=='pending')return {status:'not_pending'};
        const explicitTarget=parsed&&parsed.diff!=='next'?(parsed.diff==='prev'?parsed.oldid:parsed.diff):null;
        if(explicitTarget!==null&&explicitTarget<=Number(row.page_revision_id))return {status:'diff_outdated'};
        return this.withWiki(async(wiki,lease)=>{
            // Re-read under the global maintenance lease. The dump scanner can still advance independently.
            await this.authenticate(credential);
            row=await this.lookup({pageId:Number(row.page_id)});
            if(row?.status!=='pending')return {status:'not_pending'};
            if(explicitTarget!==null&&explicitTarget<=Number(row.page_revision_id))return {status:'diff_outdated'};
            await this.apiAllowance(`account_check_${this.config.language}_${user.user_id}`,75);
            await this.apiAllowance('rechecked_pages',this.config.recheckDailyLimit);
            const pageId=Number(row.page_id);
            const [queued]=await this.repo.connection(c=>c.query(`SELECT generation FROM ${this.t.queue} WHERE page_id=?`,[pageId]));
            const storedRevision=Number(row.page_revision_id),userId=Number(user.user_id);
            const own=rev=>!Object.hasOwn(rev,'userhidden')&&Number(rev.userid)===userId;
            let explicit=null,page,latest,recent=[];
            if(parsed){
                // Explicit proof can be older than the last 50 edits, but must
                // be newer than the bad baseline in our database.
                explicit=await resolveDiff(wiki,pageId,parsed);
                if(explicit.status)return {status:explicit.status};
                ({page,latest}=explicit);
                if(explicit.edit.revid<=storedRevision)return {status:'diff_outdated'};
                if(Object.hasOwn(explicit.edit,'userhidden')||!Number.isSafeInteger(explicit.edit.userid)||explicit.edit.userid<0)return {status:'history_uncertain'};
                if(!own(explicit.edit))return this.violation(user,credential,pageId,explicit.edit.revid,lease,requestId,{row,reason:'diff_other_author'});
            }else{
                const meta=await wiki.query({prop:'info|revisions',pageids:String(pageId),rvprop:'ids|userid|user|timestamp|size',rvlimit:String(RECENT_EDITS)},{raw:true,maxBytes:512000});
                page=meta.query.pages?.[0];
                recent=page?.revisions;
                if(!page||Number(page.pageid)!==pageId||page.missing||page.invalid||page.ns!==0||page.redirect||!Array.isArray(recent)||!recent.length) return {status:'unavailable'};
                latest=recent[0];
                if(!positive(latest.revid)||Number(page.lastrevid)!==latest.revid || recent.some(rev=>!positive(rev.revid)))fail(503,'HISTORY_UNAVAILABLE');
                if(!recent.some(own)){
                    // Hidden authors or an incomplete history cannot prove misconduct.
                    if(recent.some(rev=>Object.hasOwn(rev,'userhidden')||rev.userid===undefined)|| (meta.continue && recent.length<RECENT_EDITS))return {status:'history_uncertain'};
                    return this.violation(user,credential,pageId,latest.revid,lease,requestId);
                }
            }
            const engine=await this.repo.engine();if(!engine)fail(503,'ENGINE_UNAVAILABLE');
            // The most recent consecutive group by the requester. When it
            // straddles the stored bad revision, use only the newer suffix
            // for attribution. Follow actual parent IDs; never merge across
            // an intervening edit or an unknown author.
            const candidateIndex=explicit?-1:recent.findIndex(own);
            const candidate=explicit?explicit.edit:candidateIndex<0?null:recent[candidateIndex]; // end of group
            const afterStored=Boolean(candidate&&candidate.revid>storedRevision);
            let firstIndex=candidateIndex;
            if(candidate&&!explicit){
                while(firstIndex+1<recent.length){
                    const older=recent[firstIndex+1];
                    if(recent[firstIndex].parentid!==older.revid||(afterStored&&older.revid<=storedRevision)||!own(older))break;
                    firstIndex++;
                }
            }
            const first=explicit?candidate:candidate?recent[firstIndex]:null;
            const parentId=first?.parentid;
            const knownBadParent=Boolean(afterStored&&parentId===storedRevision&&Number(row.engine_revision_id)===Number(engine.revision_id)&&Number(row.issue_count)>0);
            const previous=candidate?recent[firstIndex+1]:null;
            const parent=explicit?explicit.parent||{revid:parentId}:previous&&previous.revid===parentId?previous:null;
            const canReadEnd=Boolean(candidate&&(candidate.revid===latest.revid||Number.isFinite(candidate.size)&&candidate.size<=this.config.maxTextBytes));
            const parentRequested=Boolean(afterStored&&canReadEnd&&!knownBadParent&&parent&&positive(parent.revid)&&((explicit&&parent.size===undefined)||(Number.isFinite(parent.size)&&parent.size<=this.config.maxTextBytes)));
            // No need to download an already checked identical baseline.
            // At most three texts, still in a single second API request.
            const ids=[...new Set([latest.revid,...(canReadEnd?[candidate.revid]:[]),...(parentRequested?[parent.revid]:[])])];
            const laterEditsByOthers=Boolean(candidateIndex>0&&recent.slice(0,candidateIndex).every((rev,i)=>
                !Object.hasOwn(rev,'userhidden')&&Number.isSafeInteger(rev.userid)&&rev.userid>=0&&!own(rev)&&rev.parentid===recent[i+1].revid));
            const texts=await wiki.query({prop:'info|revisions',revids:ids.join('|'),rvprop:'ids|content|contentmodel',rvslots:'main'},{raw:true,maxBytes:16*1024*1024});
            const source=texts.query.pages?.find(p=>Number(p.pageid)===pageId);
            if(source&&(source.ns!==0||source.redirect||source.missing||Number(source.lastrevid)!==latest.revid))return {status:'changed'};
            function textAt(revId){const revision=source?.revisions?.find(r=>r.revid===revId),slot=revision?.slots?.main;return slot&&typeof slot.content==='string'&&!Object.hasOwn(revision,'texthidden')&&!Object.hasOwn(slot,'texthidden')&&(slot.contentmodel||revision.contentmodel||page.contentmodel)==='wikitext'&&Buffer.byteLength(slot.content)<=this.config.maxTextBytes?slot.content:null;}
            const read=textAt.bind(this),text=read(latest.revid);if(text===null)fail(503,'TEXT_UNAVAILABLE');
            const analyzer=await this.analyzerFactory({source:engine.source,revisionId:Number(engine.revision_id),timeoutMs:this.config.analyzerTimeoutMs,maxTextBytes:this.config.maxTextBytes});
            try{
                const report=await analyzer.check(text);
                const result=asResult({pageId,title:page.title,revisionId:latest.revid},report,Number(engine.revision_id),'live');
                let verified=false,groupBalanced=false,explicitProof=null;
                if(canReadEnd){
                    try{
                        const edit=candidate.revid===latest.revid?text:read(candidate.revid);
                        const editReport=edit===null?null:candidate.revid===latest.revid?report:await analyzer.check(edit);
                        if(editReport&&explicit)asResult({pageId,title:page.title,revisionId:candidate.revid},editReport,Number(engine.revision_id),'live');
                        groupBalanced=editReport?.balanced===true;
                        if(explicit&&edit!==null){
                            // A specific diff is a claim about THIS edit. Only
                            // penalize after both sides can be verified; failed
                            // reads, hidden authors, or analyzer errors are not strikes.
                            let priorBad=knownBadParent?true:null;
                            if(priorBad===null&&parentRequested){const before=read(parent.revid);if(before!==null){const prior=await analyzer.check(before);asResult({pageId,title:page.title,revisionId:parent.revid},prior,Number(engine.revision_id),'live');priorBad=prior.balanced===false&&prior.issueCount>0;}}
                            if(priorBad!==null)explicitProof=priorBad&&groupBalanced;
                            verified=report.balanced&&explicitProof===true;
                        }else if(!explicit&&report.balanced&&groupBalanced){
                            verified=knownBadParent;
                            if(!verified&&parentRequested){const before=read(parent.revid);if(before!==null){const prior=await analyzer.check(before);verified=prior.balanced===false&&prior.issueCount>0;}}
                        }
                    }catch{/* Unknown attribution: anonymous if resolved. */}
                }
                // A clean group followed by a broken current revision is not
                // a violation or a credit. Keep the actual current result.
                // Do not claim later authors are known when history is hidden.
                if(explicit&&explicitProof===false)return await this.violation(user,credential,pageId,candidate.revid,lease,requestId,{row,reason:'diff_not_fixed'});
                const correction=explicit?(explicitProof===null?'diff_uncertain':!report.balanced?'diff_regressed':null):
                    !report.balanced&&groupBalanced?(laterEditsByOthers?'regressed':'regressed_uncertain'):null;
                return await this.repo.transaction(async c=>{
                    await this.repo.assertLease(c,lease);
                    const [currentUser]=await c.query(`SELECT token_hash,banned FROM ${this.t.accounts} WHERE user_id=? FOR UPDATE`,[user.user_id]);
                    if(!currentUser||currentUser.banned||currentUser.token_hash!==digest(credential))fail(401,'LOGIN_REQUIRED');
                    const [current]=await c.query(`SELECT * FROM ${this.t.pages} WHERE page_id=? FOR UPDATE`,[pageId]);
                    if(!current||current.status!=='pending'||!shouldAccept(current,result))return {status:'superseded'};
                    if(Number(current.credit_episode_revision_id??0)!==Number(row.credit_episode_revision_id??0))return {status:'superseded'};
                    const credited=await this.repo.putResults(c,[verified?{...result,creditedUserId:userId}:result]);
                    // Consume only the queue generation observed before the check.
                    if(queued)await c.query(`DELETE FROM ${this.t.queue} WHERE page_id=? AND generation=?`,[pageId,Number(queued.generation)]);
                    return {status:result.status,issueCount:result.issueCount,credit:result.status==='resolved'?(!credited.has(pageId)?'already_counted':verified?'verified':'anonymous'):null,...(correction?{correction}:{})};
                });
            }finally{await analyzer.close();}
        });
    }
    async leaderboard(){
        return this.repo.transaction(async c=>{
            const rows=await c.query(`SELECT COALESCE(e.username,a.username) AS username, COUNT(cr.page_id) AS fixed FROM ${this.t.accounts} a LEFT JOIN ${this.t.eligible_users} e ON e.user_id=a.user_id LEFT JOIN ${this.t.credits} cr ON cr.user_id=a.user_id WHERE a.visible=1 AND a.banned=0 GROUP BY a.user_id,a.username,e.username ORDER BY fixed DESC,COALESCE(e.username,a.username) ASC`);
            const [count]=await c.query(`SELECT COUNT(*) AS total FROM ${this.t.credits}`);
            const users=rows.map(r=>({username:r.username,fixed:Number(r.fixed)}));
            const total=Number(count.total);
            return {users,anonymous:Math.max(0,total-users.reduce((n,r)=>n+r.fixed,0)),total};
        });
    }
}

async function refreshEligible(config,repo,wiki,lease){
    if(!config.accountRight)return;
    const t=tables(config.language),previous=await repo.state('eligible_users_sync');
    const now=Date.now();
    if(previous && now-Date.parse(previous.checkedAt)<(previous.status==='ok'?config.accountRefreshDays*86400000:86400000))return;
    const checkedAt=new Date().toISOString();
    await repo.setState('eligible_users_sync',{checkedAt,status:'checking'});
    try{
        let continuation={},rows=[],seen=new Set();
        // A full snapshot, capped to 40 requests. Never replace a working list with a partial list.
        for(let page=0;page<40;page++){
            await repo.renewLease(lease);
            const data=await wiki.query({list:'allusers',aurights:config.accountRight,aulimit:'500',...continuation},{raw:true,maxBytes:512000});
            const users=data.query.allusers;if(!Array.isArray(users))throw new Error('Invalid eligible users response');
            for(const user of users){if(!positive(user.userid)||typeof user.name!=='string'||!user.name||seen.has(user.userid))throw new Error('Invalid eligible user');seen.add(user.userid);rows.push([user.userid,user.name]);}
            if(!data.continue){
                await repo.transaction(async c=>{await repo.assertLease(c,lease);await c.query(`DELETE FROM ${t.eligible_users}`);for(let i=0;i<rows.length;i+=500)await c.batch(`INSERT INTO ${t.eligible_users}(user_id,username) VALUES (?,?)`,rows.slice(i,i+500));});
                await repo.setState('eligible_users_sync',{checkedAt,status:'ok',count:rows.length});return;
            }
            if(typeof data.continue.aufrom!=='string'&&typeof data.continue.aucontinue!=='string')throw new Error('Invalid continuation');
            continuation=Object.fromEntries(Object.entries(data.continue).filter(([key,value])=>['continue','aufrom','aucontinue'].includes(key)&&typeof value==='string'));
        }
        throw new Error('Eligible users snapshot exceeds bounded request count');
    }catch(error){await repo.setState('eligible_users_sync',{checkedAt,status:'failed',code:String(error.code||error.name)});}
}
module.exports={AccountService,AccountError,authHeader,normalizeName,pageSelector,phraseFor,refreshEligible,tables,validToken,digest};
