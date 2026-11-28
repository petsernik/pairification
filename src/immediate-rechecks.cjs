// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// The database queue is authoritative. This is only a bounded, coalescing
// wakeup mechanism; no article text, tickets or request bodies are retained.
// The same DB maintenance lease serializes this and scheduled CLI jobs.
function createImmediateRechecks(run, {onComplete=()=>{},onError=()=>{},retryMs=15000,maxBusyRetries=40,
    schedule=setTimeout,cancel=clearTimeout}={}) {
    const pending=new Map();
    const abort=new AbortController();
    let active=null,timer=null,closed=false;
    function arm(delay=0) {
        if(closed || active || timer!==null || !pending.size) return;
        timer=schedule(()=>{timer=null;start();},delay);
        timer?.unref?.();
    }
    function start() {
        if(closed || active || !pending.size) return;
        const [language,attempts]=pending.entries().next().value;
        pending.delete(language);
        let delay=0;
        active=Promise.resolve().then(()=>run(language,{signal:abort.signal,immediateOnly:true})).then(result=>{
            if(closed) return;
            if(result?.skipped) {
                // The hourly job or the inter-process cooldown owns the lease.
                // Retry for a bounded time; a durable queued row survives a restart.
                if(attempts<maxBusyRetries) pending.set(language,attempts+1);
                else pending.delete(language);
                delay=Math.min(retryMs,3000*(attempts+1));
            } else {
                onComplete(language,result);
                if(result?.more && !pending.has(language)) pending.set(language,0);
            }
        }).catch(error=>{
            // Do not spin on a DB outage. The scheduled job can recover the row.
            if(!closed) onError(language,error);
        }).finally(()=>{active=null;arm(delay);});
    }
    return {
        notify(language) {
            if(closed) return;
            if(!pending.has(language)) pending.set(language,0);
            arm();
        },
        close() {
            closed=true;pending.clear();abort.abort();
            if(timer!==null) {cancel(timer);timer=null;}
            return active || Promise.resolve();
        }
    };
}
module.exports={createImmediateRechecks};
