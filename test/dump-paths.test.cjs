// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {discoverDump,manifestForStorage,resolvePinnedDump}=require('../src/dumps.cjs');
const {loadConfig}=require('../src/config.cjs');
const cursor={fileIndex:0,offset:4,lastPageId:42,pageIdOrdered:true};

// Path tests do not need a bzip2 decoder or a database; the content is a
// small opaque fixture. Actual multistream resumption is in jobs.test.cjs.
async function setup(t,split=false) {
    const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'pairifier-paths-'));
    t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
    const root=path.join(tmp,'old-project','tmp','ruwiki');
    const date='20261101';
    const directory=path.join(root,date);
    await fs.mkdir(directory,{recursive:true});
    const stem=`ruwiki-${date}-pages-articles-multistream`;
    const names=split?[`${stem}1.xml-p1p100.bz2`,`${stem}-index1.txt-p1p100.bz2`,`${stem}2.xml-p101p200.bz2`,`${stem}-index2.txt-p101p200.bz2`]:[`${stem}.xml.bz2`,`${stem}-index.txt.bz2`];
    const files={};
    for(const [i,name] of names.entries()) {
        const bytes=Buffer.from(`opaque fixture ${i}`);
        const sha1=createHash('sha1').update(bytes).digest('hex');
        await fs.writeFile(path.join(directory,name),bytes);
        files[name]={size:bytes.length,sha1};
    }
    const manifest={jobs:{articlesmultistreamdump:{status:'done',files}}};
    const manifestPath=path.join(directory,'dumpstatus.json');
    await fs.writeFile(manifestPath,JSON.stringify(manifest));
    const dump=await discoverDump(root);
    const move=async()=>{
        await fs.rename(path.join(tmp,'old-project'),path.join(tmp,'new-project'));
        return path.join(tmp,'new-project','tmp','ruwiki');
    };
    return {tmp,root,date,directory,dump,manifest,manifestPath,move};
}

test('relative dump roots resolve from the project, including English overrides',()=>{
    assert.equal(loadConfig({PAIRIFIER_DUMPS_ROOT:'./tmp/real/ruwiki'}).dumpsRoot,path.resolve(__dirname,'../tmp/real/ruwiki'));
    assert.equal(loadConfig({PAIRIFIER_LANGUAGES:'ru,en',PAIRIFIER_DUMPS_ROOT_EN:'./tmp/enwiki'},'en').dumpsRoot,path.resolve(__dirname,'../tmp/enwiki'));
    const absolute=path.resolve(os.tmpdir(),'ruwiki');
    assert.equal(loadConfig({PAIRIFIER_DUMPS_ROOT:absolute}).dumpsRoot,absolute);
});

test('new manifests store stable root-relative paths, never the installation directory',async t=>{
    const {dump,date,move}=await setup(t);
    const stored=manifestForStorage(dump);
    assert.equal(stored.directory,date);
    assert.equal(stored.pathFormat,'relative-to-dumps-root-v1');
    assert.equal(stored.files[0].dataPath,`${date}/${dump.files[0].dataName}`);
    assert.equal(stored.files[0].indexPath,`${date}/${dump.files[0].indexName}`);
    assert.ok(!JSON.stringify(stored).includes('old-project'));
    const newRoot=await move();
    const rebound=await resolvePinnedDump(newRoot,stored,cursor);
    assert.equal(rebound.identity,dump.identity);
    assert.equal(rebound.files[0].dataPath,path.join(await fs.realpath(newRoot),date,dump.files[0].dataName));
    assert.deepEqual(manifestForStorage(rebound),stored);
});

test('legacy absolute paths from another OS are ignored when resolving the exact pinned release',async t=>{
    const {dump,move}=await setup(t);
    const legacy=structuredClone(dump);
    legacy.directory='C:\\old\\project\\tmp\\ruwiki\\20261101';
    for(const f of legacy.files) {f.dataPath=`${legacy.directory}\\${f.dataName}`;f.indexPath=`${legacy.directory}\\${f.indexName}`;}
    const root=await move();
    const rebound=await resolvePinnedDump(root,legacy,cursor);
    assert.equal(rebound.identity,legacy.identity);
    assert.deepEqual(manifestForStorage(rebound),manifestForStorage(dump));
});

test('a missing required file returns unavailable, not a guessed path or a new byte offset',async t=>{
    const {root,dump}=await setup(t);
    await fs.unlink(dump.files[0].indexPath);
    assert.equal(await resolvePinnedDump(root,manifestForStorage(dump),cursor),null);
});

test('a moved file with a different timestamp is refused even at the same size',async t=>{
    const {dump,move,date}=await setup(t);
    const root=await move();
    const filename=path.join(root,date,dump.files[0].dataName);
    const altered=new Date(dump.files[0].dataMtimeMs+100000);
    await fs.utimes(filename,altered,altered);
    await assert.rejects(resolvePinnedDump(root,manifestForStorage(dump),cursor),{code:'DUMP_CHANGED'});
});

test('changed declared checksums are refused even when the files retain their size and timestamp',async t=>{
    const {dump,manifest,manifestPath,root}=await setup(t);
    manifest.jobs.articlesmultistreamdump.files[dump.files[0].dataName].sha1='b'.repeat(40);
    await fs.writeFile(manifestPath,JSON.stringify(manifest));
    await assert.rejects(resolvePinnedDump(root,manifestForStorage(dump),cursor),{code:'DUMP_CHANGED'});
});

test('already processed parts need not remain on disk after the move',async t=>{
    const {dump,move,date}=await setup(t,true);
    await fs.unlink(dump.files[0].dataPath);
    await fs.unlink(dump.files[0].indexPath);
    const root=await move();
    const rebound=await resolvePinnedDump(root,manifestForStorage(dump),{fileIndex:1,offset:0});
    assert.equal(rebound.identity,dump.identity);
    assert.equal(rebound.files[1].dataPath,path.join(await fs.realpath(root),date,dump.files[1].dataName));
});

test('pinned split representation survives the later publication of an aggregate manifest',async t=>{
    const {dump,manifest,manifestPath,root}=await setup(t,true);
    const stem=`ruwiki-${dump.date}-pages-articles-multistream`;
    manifest.jobs.articlesmultistreamdumprecombine={status:'done',files:{[`${stem}.xml.bz2`]:{size:100},[`${stem}-index.txt.bz2`]:{size:20}}};
    await fs.writeFile(manifestPath,JSON.stringify(manifest));
    const rebound=await resolvePinnedDump(root,manifestForStorage(dump),cursor);
    assert.equal(rebound.files.length,2);
    assert.equal(rebound.identity,dump.identity);
});

test('path traversal, different wiki roots, invalid cursor and changed pinned metadata are refused',async t=>{
    const {dump,root,tmp}=await setup(t);
    const unsafe=structuredClone(dump);unsafe.files[0].dataName='..\\escape.bz2';
    await assert.rejects(resolvePinnedDump(root,unsafe,cursor),{code:'INVALID_MANIFEST'});
    const bad=structuredClone(dump);bad.files[0].dataSize++;
    await assert.rejects(resolvePinnedDump(root,bad,cursor),{code:'INVALID_MANIFEST'});
    await assert.rejects(resolvePinnedDump(root,dump,{fileIndex:99,offset:0}),{code:'INVALID_CURSOR'});
    const en=path.join(tmp,'enwiki');await fs.mkdir(en);
    await assert.rejects(resolvePinnedDump(en,dump,cursor),{code:'INVALID_MANIFEST'});
});

test('resolved filenames cannot escape the dated directory via symlink',async t=>{
    const {dump,root,tmp}=await setup(t);
    const file=dump.files[0].dataPath;
    const outside=path.join(tmp,'outside.bz2');
    await fs.rename(file,outside);
    try {await fs.symlink(outside,file,'file');}
    catch(error) {if(process.platform==='win32' && ['EPERM','EACCES'].includes(error.code)) {t.skip('Windows symlink privilege unavailable');return;}throw error;}
    await assert.rejects(resolvePinnedDump(root,dump,cursor),{code:'UNSAFE_PATH'});
});
