// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(()=>{
    const input=document.getElementById('wikitext'),gutter=document.getElementById('line-numbers'),inner=document.getElementById('line-number-inner');
    if(!input||!gutter||!inner)return;
    const editor=input.parentElement;
    const LARGE_LINE_COUNT=20000; // Avoid millions of DOM nodes on pathological inputs.
    let lines=[''],large=false,frame=0,rendered=null,width=0;
    function scroll(){
        inner.style.transform=`translateY(${-input.scrollTop}px)`;
        if(large)virtual();
    }
    function virtual(){
        const lineHeight=parseFloat(getComputedStyle(input).lineHeight)||23.1;
        const first=Math.max(0,Math.floor((input.scrollTop-17)/lineHeight)-2),last=Math.min(lines.length,first+Math.ceil(input.clientHeight/lineHeight)+5);
        const signature=`${first}:${last}:${lines.length}:${lineHeight}`;
        if(signature===rendered)return;rendered=signature;
        const fragment=document.createDocumentFragment();
        for(let i=first;i<last;i++){const row=document.createElement('div');row.className='line-number-virtual';row.textContent=String(i+1);row.style.top=`${17+i*lineHeight}px`;row.style.height=`${lineHeight}px`;fragment.append(row);}
        inner.replaceChildren(fragment);inner.style.height=`${34+lines.length*lineHeight}px`;
    }
    function layout(){
        const w=input.clientWidth-34;
        if(w!==width){width=w;inner.style.setProperty('--line-text-width',`${Math.max(1,w)}px`);}
        gutter.style.height=`${input.clientHeight}px`;scroll();
    }
    function render(){
        frame=0;const text=input.value;lines=text.split('\n');
        large=lines.length>LARGE_LINE_COUNT;editor.classList.toggle('line-numbers-virtual',large);
        input.wrap=large?'off':'soft';rendered=null;inner.style.height='';
        if(large)virtual();else{
            const fragment=document.createDocumentFragment();
            for(let i=0;i<lines.length;i++){
                const row=document.createElement('div');row.className='line-number-row';
                const number=document.createElement('span');number.className='line-number-label';number.textContent=String(i+1);
                const measure=document.createElement('span');measure.className='line-number-measure';measure.textContent=lines[i]||'\u200b';
                row.append(number,measure);fragment.append(row);
            }
            inner.replaceChildren(fragment);
        }
        layout();
    }
    function schedule(){if(!frame)frame=requestAnimationFrame(render);}
    input.addEventListener('input',schedule);input.addEventListener('scroll',scroll,{passive:true});
    if(typeof ResizeObserver==='function')new ResizeObserver(layout).observe(input);
    window.addEventListener('resize',layout);render();
})();
