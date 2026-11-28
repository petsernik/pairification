// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(function(root){
    // Identical to paragraphRanges() in Pairifier 1.2.2. In particular,
    // whitespace and complete HTML comments on a separator line are allowed.
    function split(text){
        const breaks=/(?:\r?\n)(?:[\p{Zs}\t\f\v]|<!--(?:[^-]|-(?!->))*-->)*(?:\r?\n)/gu;
        const paragraphs=[];
        let from=0,match;
        while((match=breaks.exec(text))){
            paragraphs.push({from,to:match.index,text:text.slice(from,match.index)});
            from=breaks.lastIndex;
        }
        paragraphs.push({from,to:text.length,text:text.slice(from)});
        return paragraphs;
    }
    function plan(text,cache){
        return split(text).map(p=>({...p,result:cache?.get(p.text)||null}));
    }
    // Invalidate by paragraph occurrence, not just by its string value. A
    // dirty paragraph stays dirty even after undo or if it matches another.
    function remap(before,after,previous,hint){
        if(before===after)return previous;
        let start=0,end=before.length,newEnd=after.length;
        let hinted=false;
        if(hint && Number.isInteger(hint.start) && Number.isInteger(hint.end)){
            let a=hint.start,b=hint.end;
            const delta=after.length-before.length;
            if(a===b && delta<0){
                if(/Backward$/.test(hint.type||''))a+=delta;
                else if(/Forward$/.test(hint.type||''))b-=delta;
            }
            const c=b+delta;
            if(a>=0 && b>=a && b<=before.length && c>=a && c<=after.length &&
                before.slice(0,a)===after.slice(0,a) && before.slice(b)===after.slice(c)){
                start=a;end=b;newEnd=c;hinted=true;
            }
        }
        if(!hinted){
            const common=Math.min(before.length,after.length);
            while(start<common && before[start]===after[start])start++;
            while(end>start && newEnd>start && before[end-1]===after[newEnd-1]){end--;newEnd--;}
        }
        const delta=newEnd-end, reusable=new Map();
        for(const p of previous){
            const shift=p.to<=start?0:p.from>=end?delta:null;
            if(shift!==null)reusable.set(`${p.from+shift}:${p.to+shift}`,p);
        }
        return split(after).map(p=>{
            const old=reusable.get(`${p.from}:${p.to}`);
            return old && old.text===p.text?{...old,...p}:{...p,result:null};
        });
    }
    const api={split,plan,remap};
    if(typeof module==='object' && module.exports)module.exports=api;else root.pairificationParagraphs=api;
})(globalThis);
