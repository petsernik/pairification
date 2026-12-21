#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const {loadConfig}=require('./config.cjs');
const {Repository}=require('./db.cjs');
const {maintain,scan,log}=require('./jobs.cjs');
const {enabledLanguages}=require('./wikis.cjs');
const {rotatedLanguages,scanAutomatically}=require('./schedule.cjs');
const {setTimeout:sleep}=require('node:timers/promises');

async function main() {
    const command=process.argv[2], target=process.argv[3] || 'ru';
    const abort=new AbortController();
    process.once('SIGTERM',()=>abort.abort(new Error('SIGTERM')));
    process.once('SIGINT',()=>abort.abort(new Error('SIGINT')));
    const languages=enabledLanguages();
    if(command==='scan' && target==='auto') {
        const sharedRepo=new Repository(loadConfig(process.env,'ru'));
        await scanAutomatically(languages,async language=>{
            abort.signal.throwIfAborted();
            log('scheduled_scan_language',{language});
            const config=loadConfig(process.env,language);
            const repository=new Repository(config);
            await repository.migrateCredits();
            try { return await scan(config,repository,{signal:abort.signal}); }
            catch(error) {
                if(error.code!=='NO_COMPLETED_DUMP') throw error;
                log('scheduled_scan_no_completed_dump',{language});
                return {skipped:true};
            }
        },async()=>{
            const used=await sharedRepo.budgetUsed('dump_sessions');
            if(used) log('daily_dump_session_already_used');
            return used;
        });
        return;
    }
    if(target==='all' && command==='init') {
        for(const language of languages) {
            const config=loadConfig(process.env,language);
            if(Buffer.byteLength(config.secret,'utf8')<32) throw new Error('PAIRIFIER_API_SECRET must contain at least 32 bytes');
            await new Repository(config).initialize();
        }
        console.log('PAIRIFIER_INIT_OK');
        return;
    }
    if(command==='maintain' && ['all','auto'].includes(target)) {
        const order=rotatedLanguages(languages,new Date(),'hour');
        if(target==='auto') {
            // Scheduled service: only one language per hour, same total load.
            order.splice(1);
        }
        for(let i=0;i<order.length;i++) {
            abort.signal.throwIfAborted();
            const language=order[i], config=loadConfig(process.env,language);
            if(i) await sleep(Math.max(5000,config.apiGapMs)+2000,undefined,{signal:abort.signal});
            log('scheduled_maintenance_language',{language});
            const repository=new Repository(config);
            await repository.migrateCredits();
            const result=await maintain(config,repository,{signal:abort.signal});
            if(result.skipped) {
                if(target==='auto') {log('scheduled_maintenance_deferred',{language});return;}
                throw new Error(`Maintenance for ${language} is already running or cooling down`);
            }
        }
        console.log('PAIRIFIER_MAINTAIN_OK');
        return;
    }
    const config=loadConfig(process.env,target);
    const repository=new Repository(config);
    switch(command) {
    case 'init':
        if(Buffer.byteLength(config.secret,'utf8')<32) throw new Error('PAIRIFIER_API_SECRET must contain at least 32 bytes');
        await repository.initialize();
        console.log('PAIRIFIER_INIT_OK');
        break;
    case 'maintain': {
        await repository.migrateCredits();
        const result=await maintain(config,repository,{signal:abort.signal});
        if(!result.skipped) console.log('PAIRIFIER_MAINTAIN_OK');
        break;
    }
    case 'scan':
        await repository.migrateCredits();
        await scan(config,repository,{signal:abort.signal});
        break;
    case 'refresh-users': {
        const {AccountService,refreshEligible}=require('./accounts.cjs');
        const service=new AccountService(config,repository);
        await service.withWiki((wiki,lease)=>refreshEligible(config,repository,wiki,lease));
        console.log(JSON.stringify(await repository.state('eligible_users_sync')));
        break;
    }
    case 'unban-user': {
        // Local administrative access only. Re-registration requires a new proof.
        const userId=Number(process.argv[4]);
        if(!Number.isSafeInteger(userId)||userId<1)throw new Error('Usage: unban-user ru USER_ID');
        const t=require('./accounts.cjs').tables(config.language);
        await repository.transaction(async c=>{
            await c.query(`UPDATE ${t.accounts} SET banned=0,warnings=0,token_hash=NULL,generation=generation+1,last_violation_page=NULL,last_violation_revision=NULL,last_violation_request=NULL,last_violation_at=NULL WHERE user_id=?`,[userId]);
            await c.query(`DELETE FROM ${t.registration} WHERE user_id=?`,[userId]);
        });
        console.log('PAIRIFIER_ACCOUNT_RESET_OK');break;
    }
    case 'status':
        console.log(JSON.stringify(await repository.status(),null,2));
        break;
    case 'abandon-scan': {
        const lease=await repository.acquireLease('scan');
        if(!lease) throw new Error('Scanner is running; wait for its session to finish');
        try { await repository.abandonScan(lease); }
        finally { await repository.releaseLease(lease); }
        log('scan_abandoned');
        break;
    }
    default:
        console.log('Usage: node src/cli.cjs init [ru|en|all]; maintain [ru|en|all|auto]; scan [ru|en|auto]; status|abandon-scan|refresh-users [ru|en]; unban-user [ru|en] USER_ID');
        if(process.argv[2] && !['--help','-h'].includes(process.argv[2])) process.exitCode=2;
    }
}

main().catch(error=>{
    // No SQL parameters, credentials, wikitext or full source in platform logs.
    console.error(JSON.stringify({event:'fatal',code:String(error.code||error.name),message:String(error.message).slice(0,600)}));
    process.exitCode=1;
});
