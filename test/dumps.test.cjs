// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const fixture = require('./fixtures/dump-members.json');
const { discoverDump, readDump } = require('../src/dumps.cjs');

const decode = (name) => Buffer.from(fixture[name], 'base64');
const aggregate = () => Buffer.concat(['group1', 'group2', 'group3'].map(decode));

async function setup(t) {
  const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'paroficator-dumps-test-'));
  const root = path.join(temporary, 'ruwiki');
  await fsp.mkdir(root);
  t.after(() => fsp.rm(temporary, { recursive: true, force: true }));
  return root;
}

async function writeRun(root, date = '20261101', { data = aggregate(), index = decode('index'), status = 'done', split = false, extraAggregate = false } = {}) {
  const directory = path.join(root, date);
  await fsp.mkdir(directory, { recursive: true });
  const stem = `ruwiki-${date}-pages-articles-multistream`;
  const files = {};
  const add = async (name, bytes) => {
    await fsp.writeFile(path.join(directory, name), bytes);
    files[name] = { size: bytes.length, sha1: 'a'.repeat(40) };
  };
  if (split) {
    // Insert in reverse order to verify numeric manifest sorting.
    await add(`${stem}2.xml-p11p20.bz2`, decode('huge'));
    await add(`${stem}-index2.txt-p11p20.bz2`, decode('singleIndex'));
    await add(`${stem}1.xml-p1p10.bz2`, data);
    await add(`${stem}-index1.txt-p1p10.bz2`, index);
  }
  if (!split || extraAggregate) {
    await add(`${stem}.xml.bz2`, data);
    await add(`${stem}-index.txt.bz2`, index);
  }
  const manifest = { jobs: { articlesmultistreamdump: { status, files } } };
  await fsp.writeFile(path.join(directory, 'dumpstatus.json'), JSON.stringify(manifest));
  return { directory, manifest, files };
}

async function collect(dump, options = {}) {
  const groups = [];
  for await (const group of readDump(dump, { sleepMs: 0, ...options })) groups.push(group);
  return groups;
}

test('discovers a completed dated run, ignores newer unfinished and latest entries', async (t) => {
  const root = await setup(t);
  await writeRun(root, '20261101');
  await writeRun(root, '20261120', { status: 'in-progress' });
  await fsp.mkdir(path.join(root, 'latest'));
  const dump = await discoverDump(root);
  assert.equal(dump.date, '20261101');
  assert.equal(dump.wiki, 'ruwiki');
  assert.equal(dump.files.length, 1);
  assert.match(dump.identity, /^[a-f0-9]{64}$/);
  await assert.rejects(discoverDump(root, { date: 'latest' }), { code: 'INVALID_DATE' });
  await assert.rejects(discoverDump(root, { date: '20261120' }), { code: 'NO_COMPLETED_DUMP' });
});

test('parses page IDs, XML entities, main slots, empty text and explicit exclusions', async (t) => {
  const root = await setup(t);
  await writeRun(root);
  const groups = await collect(await discoverDump(root));
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.flatMap((group) => group.pages.map((page) => page.pageId)), [1, 4, 5, 9, 10]);
  assert.equal(groups[0].pages[0].revisionId, 101);
  assert.equal(groups[0].pages[0].title, 'Статья: с & знаком');
  assert.equal(groups[0].pages[0].text, 'Текст «кавычка & <nowiki>[(</nowiki>');
  assert.equal(groups[0].skipped.namespace, 1);
  assert.equal(groups[0].skipped.redirect, 1);
  assert.equal(groups[1].pages[0].text, 'Вкладка «да»');
  assert.equal(groups[1].pages[1].text, '');
  assert.equal(groups[1].skipped.missingText, 1);
  assert.equal(groups[1].skipped.missingRevision, 1);
  assert.equal(groups[1].skipped.nonWikitext, 1);
  assert.deepEqual(groups.at(-1).cursor, { fileIndex: 1, offset: 0 });
  assert.equal(groups.at(-1).done, true);
  assert.equal(groups[0].done, false);
  assert.equal(groups.reduce((sum, group) => sum + group.compressedBytes, 0), aggregate().length);
});

test('resumes at a bzip2 member boundary without replaying earlier pages', async (t) => {
  const root = await setup(t);
  await writeRun(root);
  const dump = await discoverDump(root);
  const first = await collect(dump, { maxCompressedBytes: fixture.groupLengths[0] });
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].cursor, { fileIndex: 0, offset: fixture.groupLengths[0] });
  const rest = await collect(dump, { cursor: first[0].cursor });
  assert.equal(rest.length, 2);
  assert.deepEqual(rest.flatMap((group) => group.pages.map((page) => page.pageId)), [4, 5, 9, 10]);
  assert.deepEqual(await collect(dump, { cursor: rest.at(-1).cursor }), []);
  await assert.rejects(collect(dump, { cursor: { fileIndex: 0, offset: 1 } }), { code: 'INVALID_CURSOR' });
  await assert.rejects(collect(dump, { maxCompressedBytes: 1 }), { code: 'BUDGET_TOO_SMALL' });
});

test('skipped-only groups still advance a checkpoint; per-page limits do not mark pages clean', async (t) => {
  const root = await setup(t);
  await writeRun(root);
  const groups = await collect(await discoverDump(root), { maxTextBytes: 1 });
  assert.equal(groups.length, 3);
  assert.equal(groups[0].pages.length, 0);
  assert.equal(groups[0].skipped.tooLarge, 1);
  assert.deepEqual(groups[1].pages.map((page) => page.pageId), [5]);
  assert.equal(groups[1].skipped.tooLarge, 3); // page 8 is too large before model exclusion
  assert.equal(groups[2].done, true);
});

test('split manifests pair the corresponding indexes in numeric order', async (t) => {
  const root = await setup(t);
  await writeRun(root, '20261101', { split: true });
  const dump = await discoverDump(root);
  assert.equal(dump.files.length, 2);
  assert.match(dump.files[0].dataName, /multistream1\.xml/);
  assert.match(dump.files[1].indexName, /multistream-index2\.txt/);
  const groups = await collect(dump);
  assert.equal(groups.length, 4);
  assert.deepEqual(groups[2].cursor, { fileIndex: 1, offset: 0 });
  assert.equal(groups[2].done, false);
  assert.equal(groups[3].done, true);
});

test('chooses aggregate once when both aggregate and split files exist', async (t) => {
  const root = await setup(t);
  await writeRun(root, '20261101', { split: true, extraAggregate: true });
  const dump = await discoverDump(root);
  assert.equal(dump.files.length, 1);
  assert.match(dump.files[0].dataName, /multistream\.xml\.bz2$/);
});

test('recognizes the real separate articlesmultistreamdumprecombine manifest job', async (t) => {
  const root = await setup(t);
  const run = await writeRun(root, '20261101', { split: true, extraAggregate: true });
  const splitFiles = run.manifest.jobs.articlesmultistreamdump.files;
  const aggregateFiles = {};
  for (const name of Object.keys(splitFiles)) {
    if (/multistream(?:\.xml|-index\.txt)\.bz2$/.test(name)) {
      aggregateFiles[name] = splitFiles[name];
      delete splitFiles[name];
    }
  }
  run.manifest.jobs.articlesmultistreamdumprecombine = { status: 'done', files: aggregateFiles };
  await fsp.writeFile(path.join(run.directory, 'dumpstatus.json'), JSON.stringify(run.manifest));
  const recombined = await discoverDump(root);
  assert.equal(recombined.files.length, 1);
  assert.match(recombined.files[0].dataName, /multistream\.xml\.bz2$/);
  run.manifest.jobs.articlesmultistreamdumprecombine.status = 'in-progress';
  await fsp.writeFile(path.join(run.directory, 'dumpstatus.json'), JSON.stringify(run.manifest));
  assert.equal((await discoverDump(root)).files.length, 2);
});

test('rejects manifest size mismatch, missing index and symlinks outside the dated directory', async (t) => {
  const root = await setup(t);
  const run = await writeRun(root);
  const manifestFile = path.join(run.directory, 'dumpstatus.json');
  const dataName = Object.keys(run.files).find((name) => name.endsWith('.xml.bz2'));
  run.manifest.jobs.articlesmultistreamdump.files[dataName].size += 1;
  await fsp.writeFile(manifestFile, JSON.stringify(run.manifest));
  await assert.rejects(discoverDump(root), { code: 'SIZE_MISMATCH' });
  run.manifest.jobs.articlesmultistreamdump.files[dataName].size -= 1;
  await fsp.writeFile(manifestFile, JSON.stringify(run.manifest));
  const outside = path.join(root, 'outside.bz2');
  await fsp.writeFile(outside, aggregate());
  await fsp.unlink(path.join(run.directory, dataName));
  await fsp.symlink(outside, path.join(run.directory, dataName));
  await assert.rejects(discoverDump(root), { code: 'UNSAFE_PATH' });
});

test('rejects a changed pinned file before reading', async (t) => {
  const root = await setup(t);
  await writeRun(root);
  const dump = await discoverDump(root);
  await fsp.appendFile(dump.files[0].dataPath, 'x');
  await assert.rejects(collect(dump), { code: 'DUMP_CHANGED' });
});

test('rejects DTDs, malformed XML, malformed index and decompressed memory overflow', async (t) => {
  for (const [name, code, options] of [
    ['dtd', 'UNSUPPORTED_DTD', {}], ['malformed', 'INVALID_XML', {}], ['huge', 'GROUP_TOO_LARGE', { maxGroupBytes: 100 }]
  ]) {
    const root = await setup(t);
    await writeRun(root, '20261101', { data: decode(name), index: decode('singleIndex') });
    await assert.rejects(collect(await discoverDump(root), options), { code });
  }
  const root = await setup(t);
  await writeRun(root, '20261101', { index: decode('badIndex') });
  await assert.rejects(collect(await discoverDump(root)), { code: 'INVALID_INDEX' });
});

test('a truncated bzip2 member must fail and never produce a completed checkpoint', async (t) => {
  const root = await setup(t);
  await writeRun(root, '20261101', { data: decode('huge').subarray(0, -8), index: decode('singleIndex') });
  await assert.rejects(collect(await discoverDump(root)));
});

test('aborts between groups without advancing an unprocessed group', async (t) => {
  const root = await setup(t);
  await writeRun(root);
  const abort = new AbortController();
  const groups = [];
  await assert.rejects(async () => {
    for await (const group of readDump(await discoverDump(root), { signal: abort.signal, sleepMs: 0 })) {
      groups.push(group);
      abort.abort();
    }
  }, { name: 'AbortError' });
  assert.equal(groups.length, 1);
});


test('checkpoint uses all XML page IDs, even skipped-only groups', async t => {
  const root=await setup(t); await writeRun(root);
  const groups=await collect(await discoverDump(root),{maxTextBytes:1});
  assert.equal(groups[0].pages.length,0);
  assert.equal(groups[0].maxPageId,3);
  assert.equal(groups[0].indexMatches,true);
  assert.deepEqual(groups.map(g=>g.maxPageId),[3,9,10]);
});

test('replacement seeks by ID, replays boundary group and handles a missing boundary', async t => {
  const root=await setup(t);
  await writeRun(root,'20261101',{data:Buffer.concat([decode('group1'),decode('group3')]),index:decode('rolloverGapIndex')});
  const dump=await discoverDump(root);
  const seek=pageId=>collect(dump,{cursor:{fileIndex:0,offset:0,seekPageId:pageId}});
  assert.deepEqual((await seek(3)).map(g=>g.maxPageId),[3,10]);
  assert.deepEqual((await seek(9)).map(g=>g.maxPageId),[10]);
  assert.deepEqual((await seek(11)).map(g=>g.maxPageId),[10]);
});

test('unordered replacement prefix fails closed instead of silently skipping further groups', async t => {
  const root=await setup(t);
  await writeRun(root,'20261101',{data:Buffer.concat([decode('group1'),decode('group3')]),index:decode('rolloverUnorderedIndex')});
  await assert.rejects(collect(await discoverDump(root),{cursor:{fileIndex:0,offset:0,seekPageId:9}}),{code:'UNORDERED_ROLLOVER_INDEX'});
});
