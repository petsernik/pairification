// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {rolloverCursor,checkpointAfterGroup,createPageIdSeek}=require('../src/scan-cursor.cjs');
const group=(minPageId,maxPageId,indexMatches=true)=>({minPageId,maxPageId,indexMatches,cursor:{fileIndex:0,offset:42}});
test('checkpoint advances on all pages even when no article was checked; untrusted order disables seek',()=>{
    const start={fileIndex:0,offset:0,lastPageId:0,pageIdOrdered:true};
    const checkpoint=checkpointAfterGroup(start,{...group(1,100),pages:[]});
    assert.deepEqual(checkpoint,{fileIndex:0,offset:42,lastPageId:100,pageIdOrdered:true});
    assert.equal(rolloverCursor(checkpoint).seekPageId,100);
    const unordered=checkpointAfterGroup(checkpoint,group(2,200));
    assert.equal(unordered.pageIdOrdered,false);
    assert.equal(rolloverCursor(unordered).seekPageId,undefined);
    assert.equal(rolloverCursor(checkpointAfterGroup(start,group(1,100,false))).seekPageId,undefined);
});
test('rollover retains a pending seek on a second missing release; legacy cursor safely replays',()=>{
    const newCursor=rolloverCursor({fileIndex:2,offset:35,lastPageId:50,pageIdOrdered:true});
    assert.deepEqual(newCursor,{fileIndex:0,offset:0,lastPageId:0,pageIdOrdered:true,seekPageId:50});
    assert.deepEqual(rolloverCursor(newCursor),newCursor);
    assert.deepEqual(rolloverCursor({fileIndex:1,offset:10}),{fileIndex:0,offset:0,lastPageId:0,pageIdOrdered:true});
});
test('seek skips only preceding groups, replays boundary and never skips after reaching it',()=>{
    const seek=createPageIdSeek(40);
    assert.equal(seek.skip(group(1,10),false),true);
    assert.equal(seek.skip(group(20,50),false),false);
    assert.equal(seek.skip(group(51,60),false),false);
    const gap=createPageIdSeek(40);
    assert.equal(gap.skip(group(1,10),false),true);
    assert.equal(gap.skip(group(50,60),false),false);
    const shorter=createPageIdSeek(100);
    assert.equal(shorter.skip(group(1,10),false),true);
    assert.equal(shorter.skip(group(11,20),true),false);
});
test('unordered prefix fails closed',()=>{
    const seek=createPageIdSeek(100);
    assert.equal(seek.skip(group(1,10),false),true);
    assert.throws(()=>seek.skip(group(2,30),false),{code:'UNORDERED_ROLLOVER_INDEX'});
});
