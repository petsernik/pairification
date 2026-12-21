// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Repository}=require('../src/db.cjs');
const schemaFor=require('../src/schema.cjs');

// Exercise the real repository queries without requiring a database connection.
test('filtered selection checks both disjoint random-key ranges with the same minimum and only pending pages',async()=>{
    for(const language of ['ru','en']) {
        const repo=new Repository({language}); const calls=[];
        const page={page_id:7,status:'pending',issue_count:10};
        repo.connection=fn=>fn({query:async(sql,args)=>{
            calls.push([sql,args]);
            if(sql.includes('random_key>=?'))return [];
            if(sql.includes('random_key<?'))return [page];
            if(sql.includes('state_key=?'))return [{value:'123'}];
            throw Error('Unexpected query');
        }});
        assert.deepEqual(await repo.randomPage(10),{...page,active_engine_revision_id:123});
        assert.equal(calls.length,3);
        for(const [i,[sql,args]] of calls.slice(0,2).entries()){
            assert.ok(sql.includes(`FROM pf_${language}_pages FORCE INDEX (random_candidate_issues)`));
            assert.ok(sql.includes("status='pending'"));assert.ok(sql.includes('issue_count>=? ORDER BY random_key LIMIT 1'));
            assert.ok(sql.includes(i===0?'random_key>=?':'random_key<?'));
            assert.equal(args[1],10);assert.ok(args[0]>=0&&args[0]<1);
        }
        assert.equal(calls[0][1][0],calls[1][1][0]);
        assert.ok(!calls.some(([q])=>q.includes('ORDER BY RAND()')));
    }
});

test('filtered selection with no qualifying page stops without an unfiltered lookup',async()=>{
    const repo=new Repository({language:'ru'});const calls=[];
    repo.connection=fn=>fn({query:async(sql,args)=>{calls.push([sql,args]);return [];}});
    assert.equal(await repo.randomPage(100),null);assert.equal(calls.length,2);
    assert.ok(calls.every(([sql,args])=>sql.includes('issue_count>=?')&&args[1]===100));
});

test('unfiltered selection retains original query; bad thresholds cannot reach DB',async()=>{
    const repo=new Repository({language:'ru'});const calls=[];
    repo.connection=fn=>fn({query:async(sql,args)=>{calls.push([sql,args]);return [];}});
    assert.equal(await repo.randomPage(),null);assert.equal(calls.length,2);
    assert.ok(calls.every(([q])=>!q.includes('issue_count')));
    for(const value of [0,-1,1.2,NaN,Infinity,'10',4294967296])await assert.rejects(repo.randomPage(value),RangeError);
    assert.equal(calls.length,2);
});

test('initialization adds idempotent, language-scoped indexes to existing pages',async()=>{
    for(const language of ['ru','en']){
        const statements=schemaFor(language);
        const alter=statements.filter(q=>q.startsWith('ALTER TABLE'));
        assert.deepEqual(alter,[`ALTER TABLE pf_${language}_pages ADD INDEX IF NOT EXISTS random_candidate_issues (status, random_key, issue_count)`,`ALTER TABLE pf_${language}_pages ADD INDEX IF NOT EXISTS account_title(title)`]);
        const repo=new Repository({language,db:{user:'pf_test',database:'pf_test__db'}});const calls=[];
        repo.connection=fn=>fn({query:async sql=>{
            calls.push(sql);
            if(sql.startsWith('SHOW INDEX')) return [{Column_name:'page_id'},{Column_name:'episode_revision_id'}];
        }});
        await repo.initialize();await repo.initialize();
        assert.equal(calls.filter(q=>q===alter[0]).length,2);
        assert.ok(!calls.some(q=>/^(?:DROP|TRUNCATE|DELETE|UPDATE)\b/i.test(q)));
    }
});


test('maximum-only and interval queries apply inclusive bounds in both random-key ranges',async()=>{
    for(const language of ['ru','en']) for(const [minimum,maximum,condition,bounds] of [[null,5,'issue_count<=?',[5]],[3,7,'issue_count>=? AND issue_count<=?',[3,7]],[4,4,'issue_count>=? AND issue_count<=?',[4,4]]]){
        const repo=new Repository({language});const calls=[];
        repo.connection=fn=>fn({query:async(sql,args)=>{calls.push([sql,args]);return [];}});
        assert.equal(await repo.randomPage(minimum,maximum),null);
        assert.equal(calls.length,2);
        for(const [i,[sql,args]] of calls.entries()){
            assert.ok(sql.includes(`FROM pf_${language}_pages FORCE INDEX (random_candidate_issues)`));
            assert.ok(sql.includes("status='pending'"));assert.ok(sql.includes(condition+' ORDER BY random_key LIMIT 1'));
            assert.ok(sql.includes(i===0?'random_key>=?':'random_key<?'));assert.deepEqual(args.slice(1),bounds);
        }
        assert.equal(calls[0][1][0],calls[1][1][0]);
    }
});

test('invalid upper bounds and reversed intervals cannot reach the database',async()=>{
    const repo=new Repository({language:'ru'});repo.connection=()=>{throw Error('Unexpected DB access');};
    for(const value of [0,-1,1.2,NaN,Infinity,'10',4294967296]) await assert.rejects(repo.randomPage(null,value),RangeError);
    await assert.rejects(repo.randomPage(7,6),RangeError);
});
