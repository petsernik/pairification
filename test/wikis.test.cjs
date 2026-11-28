// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {loadConfig}=require('../src/config.cjs');
const {tablesFor,pairifierUrl}=require('../src/wikis.cjs');
const schemaFor=require('../src/schema.cjs');
const {Repository}=require('../src/db.cjs');

test('registry is explicit and defaults to ru; en requires opt-in and uses separate dump and article API',()=>{
    const ru=loadConfig({PAROFICATOR_DUMPS_ROOT:'./tmp/ruwiki'});
    assert.deepEqual(ru.languages,['ru']);
    assert.equal(ru.dumpsRoot,'./tmp/ruwiki');
    assert.throws(()=>loadConfig({},'en'),/not enabled/);
    const en=loadConfig({PAROFICATOR_LANGUAGES:'ru,en',PAROFICATOR_DUMPS_ROOT:'./tmp/ruwiki',PAROFICATOR_DUMPS_ROOT_EN:'./tmp/enwiki'},'en');
    assert.equal(en.wikiApi,'https://en.wikipedia.org/w/api.php');
    assert.equal(en.wikiDatabase,'enwiki');
    assert.equal(en.dumpsRoot,'./tmp/enwiki');
    assert.equal(en.scriptApi,ru.scriptApi);
    assert.throws(()=>loadConfig({PAROFICATOR_LANGUAGES:'ru,../bad'}));
    assert.throws(()=>tablesFor('constructor'));
    assert.throws(()=>tablesFor('ru;DROP TABLE foo'));
    assert.equal(pairifierUrl('ru','Название статьи'), 'https://ru.wikipedia.org/wiki/%D0%9D%D0%B0%D0%B7%D0%B2%D0%B0%D0%BD%D0%B8%D0%B5_%D1%81%D1%82%D0%B0%D1%82%D1%8C%D0%B8?edit-with-pairifier');
});
test('language tables are disjoint; lease and daily quota tables stay shared',()=>{
    const ru=schemaFor('ru').join('\n'),en=schemaFor('en').join('\n');
    for (const name of ['state','engines','pages','queue','scans']) {
        assert.match(ru,new RegExp(`CREATE TABLE IF NOT EXISTS pf_ru_${name}\\b`));
        assert.match(en,new RegExp(`CREATE TABLE IF NOT EXISTS pf_en_${name}\\b`));
        assert.ok(!ru.includes(`pf_en_${name}`)); assert.ok(!en.includes(`pf_ru_${name}`));
    }
    for (const name of ['leases','budgets']) {assert.ok(ru.includes(`pf_${name}`));assert.ok(en.includes(`pf_${name}`));}
});
test('repository reads and writes the chosen wiki; delayed open never postpones existing request',async()=>{
    for(const language of ['ru','en']) {
        const repo=new Repository({language,maxQueue:3});
        let sqls=[],existing=false;
        const conn={query:async sql=>{
            sqls.push(sql);
            if(sql.startsWith(`SELECT page_id FROM pf_${language}_pages`))return [{page_id:10}];
            if(sql.startsWith(`SELECT page_id FROM pf_${language}_queue`))return existing?[{page_id:10}]:[];
            if(sql.startsWith('SELECT COUNT(*)'))return [{n:0}];
            return [];
        }};
        repo.transaction=fn=>fn(conn);
        assert.equal(await repo.enqueue(10,true),'queued');
        assert.ok(sqls.some(sql=>sql.includes(`INSERT INTO pf_${language}_queue`)&&sql.includes('TIMESTAMPADD(HOUR,2,UTC_TIMESTAMP())')));
        existing=true;sqls=[];
        assert.equal(await repo.enqueue(10,true),'queued');
        assert.ok(!sqls.some(sql=>sql.startsWith(`UPDATE pf_${language}_queue`)));
        sqls=[];assert.equal(await repo.enqueue(10),'queued');
        assert.ok(sqls.some(sql=>sql.includes(`UPDATE pf_${language}_queue SET generation=generation+1,priority=0,due_at=UTC_TIMESTAMP()`)));
        assert.ok(sqls.every(sql=>!sql.includes(language==='ru'?'pf_en_':'pf_ru_')));
    }
});

test('rollover switches manifest and cursor together under a lease without changing engine or pass ID',async()=>{
    const repo=new Repository({language:'ru'});
    const sql=[];
    const c={query:async (q,p)=>{sql.push([q,p]);return q.startsWith('UPDATE')?{affectedRows:1}:[{scan_id:3}];}};
    repo.transaction=fn=>fn(c);
    repo.assertLease=async(conn,lease)=>{assert.equal(conn,c);assert.equal(lease,'lease');};
    const dump={date:'20261201',identity:'new',files:[]};
    const cursor={fileIndex:0,offset:0,seekPageId:99};
    const stats={rollovers:1};
    assert.deepEqual(await repo.switchScanDump(3,{dump,cursor,stats,previousIdentity:'old'},'lease'),{scan_id:3});
    assert.match(sql[0][0],/UPDATE pf_ru_scans SET dump_date=\?,identity=\?,manifest=\?,cursor_json=\?,stats_json=\?/);
    assert.match(sql[0][0],/status='running' AND identity=\? AND dump_date<\?/);
    assert.deepEqual(sql[0][1],['20261201','new',JSON.stringify(dump),JSON.stringify(cursor),JSON.stringify(stats),3,'old','20261201']);
});
