// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const {wikipedia}=require('./wikis.cjs');
const positive=n=>Number.isSafeInteger(n)&&n>0;
const number=s=>typeof s==='string'&&/^[1-9]\d{0,15}$/.test(s)&&positive(Number(s))?Number(s):null;
const props='ids|userid|user|timestamp|size';

// Parse data only; never fetch the URL submitted by the user. The API host
// remains the configured trusted host of the selected Wikipedia edition.
function parseDiffUrl(value,language){
    if(typeof value!=='string'||value.length>2048)return null;
    let url;try{url=new URL(value.trim());}catch{return null;}
    const wiki=wikipedia(language);
    if(![wiki.origin,wiki.mobileOrigin].includes(url.origin)||url.username||url.password||url.pathname!=='/w/index.php')return null;
    for(const key of ['title','oldid','diff'])if(url.searchParams.getAll(key).length!==1)return null;
    const title=url.searchParams.get('title'),oldid=number(url.searchParams.get('oldid')),raw=url.searchParams.get('diff');
    const diff=['prev','next'].includes(raw)?raw:number(raw);
    if(!title||!oldid||!diff)return null;
    if(typeof diff==='number'&&diff<=oldid)return null;
    return {title,oldid,diff};
}

// Resolve a single edit and the current page revision in ONE metadata request.
// Never treat a multi-edit comparison as proof of a single author's correction.
async function resolveDiff(wiki,pageId,parsed){
    const {oldid,diff}=parsed;
    const params=diff==='next'?
        {pageids:String(pageId),rvstartid:String(oldid),rvdir:'newer',rvlimit:'2'}:
        {revids:String(diff==='prev'?oldid:diff)};
    const data=await wiki.query({prop:'info|revisions',rvprop:props,...params},{raw:true,maxBytes:256000});
    const page=data.query.pages?.find(p=>Number(p.pageid)===pageId);
    if(!page||page.ns!==0||page.redirect||page.missing||page.invalid)return {status:'diff_invalid'};
    const latest=Number(page.lastrevid);
    if(!positive(latest))return {status:'history_uncertain'};
    const revisions=page.revisions||[];
    let edit,parent;
    if(diff==='next'){
        [parent,edit]=revisions;
        // rvstartid may use a timestamp from a different page, so require
        // that the actual anchor and immediate child were returned.
        if(parent?.revid!==oldid||edit?.parentid!==oldid)return {status:'diff_invalid'};
    }else{
        edit=revisions.find(r=>r.revid===(diff==='prev'?oldid:diff));
        if(typeof diff==='number'&&edit?.parentid!==oldid)return {status:'diff_invalid'};
    }
    if(!edit||!positive(edit.revid)||!positive(edit.parentid)||edit.revid<=edit.parentid||edit.revid>latest)return {status:'diff_invalid'};
    return {page,latest:{revid:latest},edit,parent};
}
module.exports={parseDiffUrl,resolveDiff};
