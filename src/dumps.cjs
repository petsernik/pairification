// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// Each segment uses a completed, dated manifest. A rollover seeks by page ID,
// never by a byte offset belonging to another dump.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { PassThrough } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { StringDecoder } = require('node:string_decoder');
const { setTimeout: sleep } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const { createPageIdSeek } = require('./scan-cursor.cjs');

class DumpError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DumpError';
    this.code = code;
  }
}

function positiveInteger(value, description) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new DumpError('INVALID_MANIFEST', `Invalid ${description}`);
  }
  return number;
}

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function assertDumpName(name) {
  // Reject both separators, independent of the OS which wrote the manifest.
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]+\.bz2$/.test(name) || path.basename(name) !== name) {
    throw new DumpError('INVALID_MANIFEST', 'Unsafe dump filename');
  }
}

async function resolveDumpFile(directory, name) {
  assertDumpName(name);
  const filePath = await fsp.realpath(path.join(directory, name));
  if (!inside(directory, filePath)) throw new DumpError('UNSAFE_PATH', `Dump file escapes its dated directory: ${name}`);
  return filePath;
}

async function checkedFile(directory, name, details) {
  const filePath = await resolveDumpFile(directory, name);
  const stat = await fsp.stat(filePath);
  const size = positiveInteger(details && details.size, `${name} size`);
  if (!stat.isFile() || stat.size !== size) throw new DumpError('SIZE_MISMATCH', `Manifest size does not match ${name}`);
  return { name, path: filePath, size, mtimeMs: stat.mtimeMs, sha1: details.sha1 || null, md5: details.md5 || null };
}

async function readDumpStatus(directory) {
  const manifestPath = path.join(directory, 'dumpstatus.json');
  let stat;
  try { stat = await fsp.stat(manifestPath); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new DumpError('INVALID_MANIFEST', 'Dump manifest is too large or not a file');
  const manifestRealPath = await fsp.realpath(manifestPath);
  if (!inside(directory, manifestRealPath)) throw new DumpError('UNSAFE_PATH', 'Dump manifest escapes its dated directory');
  let status;
  try { status = JSON.parse(await fsp.readFile(manifestRealPath, 'utf8')); } catch (error) {
    throw new DumpError('INVALID_MANIFEST', `Cannot read dumpstatus.json: ${error.message}`);
  }
  return status;
}

async function inspectDate(root, date) {
  const directory = await fsp.realpath(path.join(root, date));
  if (!inside(root, directory)) throw new DumpError('UNSAFE_PATH', 'Dated dump directory escapes the dump root');
  const status = await readDumpStatus(directory);
  if (!status) return null;
  const wiki = path.basename(root);
  if (!/^[a-z0-9_]+$/.test(wiki)) throw new DumpError('INVALID_MANIFEST', 'Dump root basename must be a Wikimedia database name (e.g. ruwiki)');
  const stem = `${wiki}-${date}-pages-articles-multistream`;
  const aggregateData = `${stem}.xml.bz2`;
  const aggregateIndex = `${stem}-index.txt.bz2`;
  const recombined = status.jobs && status.jobs.articlesmultistreamdumprecombine;
  // In real Wikimedia manifests recombined and split files belong to separate
  // jobs. Only use a finished job, and never mix the two representations.
  const job = recombined && recombined.status === 'done' && recombined.files &&
    recombined.files[aggregateData] && recombined.files[aggregateIndex]
    ? recombined : status.jobs && status.jobs.articlesmultistreamdump;
  if (!job || job.status !== 'done') return null;
  if (!job.files || typeof job.files !== 'object') throw new DumpError('INVALID_MANIFEST', 'Completed multistream job has no files');
  let pairs;
  if (job.files[aggregateData] && job.files[aggregateIndex]) {
    pairs = [{ data: aggregateData, index: aggregateIndex, part: 0, firstPage: 0 }];
  } else {
    const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dataPattern = new RegExp(`^${escaped}(\\d+)\\.xml-p(\\d+)p(\\d+)\\.bz2$`);
    pairs = Object.keys(job.files).flatMap((name) => {
      const match = name.match(dataPattern);
      if (!match) return [];
      const index = `${stem}-index${match[1]}.txt-p${match[2]}p${match[3]}.bz2`;
      if (!job.files[index]) throw new DumpError('INVALID_MANIFEST', `Missing matching index for ${name}`);
      return [{ data: name, index, part: Number(match[1]), firstPage: Number(match[2]) }];
    }).sort((a, b) => a.part - b.part || a.firstPage - b.firstPage);
  }
  if (!pairs.length) throw new DumpError('NO_MULTISTREAM_FILES', 'Completed dump has no matching multistream data/index pair');
  const files = [];
  for (const pair of pairs) {
    const data = await checkedFile(directory, pair.data, job.files[pair.data]);
    const index = await checkedFile(directory, pair.index, job.files[pair.index]);
    files.push({
      dataPath: data.path, indexPath: index.path, dataName: data.name, indexName: index.name,
      dataSize: data.size, indexSize: index.size, dataMtimeMs: data.mtimeMs, indexMtimeMs: index.mtimeMs,
      dataSha1: data.sha1, indexSha1: index.sha1, dataMd5: data.md5, indexMd5: index.md5
    });
  }
  return { wiki, date, directory, files, identity: dumpIdentity({wiki,date,files}) };
}

function dumpIdentity({wiki,date,files}) {
  const identityInput = { wiki, date, files: files.map((file) => ({
    dataName: file.dataName, indexName: file.indexName, dataSize: file.dataSize,
    indexSize: file.indexSize, dataSha1: file.dataSha1, indexSha1: file.indexSha1,
    dataMd5: file.dataMd5, indexMd5: file.indexMd5
  })) };
  return crypto.createHash('sha256').update(JSON.stringify(identityInput)).digest('hex');
}

async function discoverDump(root, { date, afterDate } = {}) {
  const realRoot = await fsp.realpath(root);
  if (date !== undefined && !/^\d{8}$/.test(date)) throw new DumpError('INVALID_DATE', 'Dump date must be YYYYMMDD');
  const dates = date ? [date] : (await fsp.readdir(realRoot)).filter((name) => /^\d{8}$/.test(name)).sort().reverse();
  for (const candidate of dates) {
    if (afterDate && candidate <= afterDate) continue;
    try {
      const dump = await inspectDate(realRoot, candidate);
      if (dump) return dump;
    } catch (error) {
      // A dated directory may disappear between listing and opening.
      if (!['ENOENT','ENOTDIR'].includes(error.code)) throw error;
    }
  }
  throw new DumpError('NO_COMPLETED_DUMP', `No completed articlesmultistreamdump in ${realRoot}${date ? ` for ${date}` : ''}`);
}

function throwIfAborted(signal) {
  if (signal) signal.throwIfAborted();
}

// The transform is an older Node stream implementation; pipeline + PassThrough
// propagates source, decompression and cancellation failures to async iteration.
async function* inflate(filePath, { start = 0, end, signal, maxOutputBytes } = {}) {
  throwIfAborted(signal);
  const source = fs.createReadStream(filePath, { start, ...(end === undefined ? {} : { end }), highWaterMark: 64 * 1024 });
  const decompressor = require('unbzip2-stream')();
  if (maxOutputBytes !== undefined) {
    // through-style transforms can queue multiple output blocks synchronously
    // before an async consumer runs. Enforce the cap BEFORE that internal queue.
    const originalQueue = decompressor.queue;
    let producedBytes = 0;
    decompressor.queue = function boundedQueue(chunk) {
      if (chunk !== null) {
        producedBytes += chunk.length;
        if (producedBytes > maxOutputBytes) throw new DumpError('GROUP_TOO_LARGE', 'A decompressed multistream group exceeds the memory bound; no checkpoint was advanced');
      }
      return originalQueue.call(this, chunk);
    };
  }
  const output = new PassThrough({ highWaterMark: 64 * 1024 });
  let pipelineError;
  const finished = pipeline(source, decompressor, output, ...(signal ? [{ signal }] : [])).catch((error) => { pipelineError = error; });
  try {
    for await (const chunk of output) yield chunk;
    await finished;
    if (pipelineError) throw pipelineError;
  } finally {
    source.destroy();
    decompressor.destroy();
    output.destroy();
    await finished;
  }
}

async function* indexGroups(file, signal) {
  let remainder = '';
  let current = null;
  const decoder = new StringDecoder('utf8');
  const parseLine = (line) => {
    const match = /^(\d+):(\d+):(.*)$/.exec(line.replace(/\r$/, ''));
    if (!match) throw new DumpError('INVALID_INDEX', 'Invalid multistream index line');
    const offset = Number(match[1]), pageId = Number(match[2]);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.dataSize || !Number.isSafeInteger(pageId) || pageId <= 0) {
      throw new DumpError('INVALID_INDEX', 'Invalid multistream offset or page id');
    }
    if (current && offset < current.offset) throw new DumpError('INVALID_INDEX', 'Multistream offsets are not sorted');
    if (current && offset === current.offset) {
      current.minPageId = Math.min(current.minPageId, pageId);
      current.maxPageId = Math.max(current.maxPageId, pageId);
      current.count++;
      return null;
    }
    const previous = current;
    current = { offset, minPageId: pageId, maxPageId: pageId, count: 1 };
    return previous;
  };
  for await (const chunk of inflate(file.indexPath, { signal })) {
    remainder += decoder.write(chunk);
    let boundary;
    while ((boundary = remainder.indexOf('\n')) !== -1) {
      const line = remainder.slice(0, boundary);
      remainder = remainder.slice(boundary + 1);
      if (!line || line.length > 65536) throw new DumpError('INVALID_INDEX', 'Empty or overlong multistream index line');
      const group = parseLine(line);
      if (group) yield group;
    }
    if (remainder.length > 65536) throw new DumpError('INVALID_INDEX', 'Overlong multistream index line');
  }
  remainder += decoder.end();
  if (remainder) {
    const group = parseLine(remainder);
    if (group) yield group;
  }
  if (!current) throw new DumpError('INVALID_INDEX', 'Multistream index is empty');
  yield current;
}

async function checkUnchanged(file) {
  for (const kind of ['data', 'index']) {
    const stat = await fsp.stat(file[`${kind}Path`]);
    if (!stat.isFile() || stat.size !== file[`${kind}Size`] || stat.mtimeMs !== file[`${kind}MtimeMs`]) {
      throw new DumpError('DUMP_CHANGED', `Pinned dump ${kind} file changed after discovery`);
    }
  }
}

// A missing file permits rollover; a changed file or permission/I/O error does not.
async function pinnedDumpAvailable(dump, cursor) {
  for (const file of dump.files.slice(cursor.fileIndex)) {
    try { await checkUnchanged(file); }
    catch (error) {
      if (['ENOENT','ENOTDIR'].includes(error.code)) return false;
      throw error;
    }
  }
  return true;
}

// Persist only dump-root-relative paths. Runtime absolute paths are never
// authoritative: old databases and different OSes may contain stale paths.
const MANIFEST_PATH_FORMAT = 'relative-to-dumps-root-v1';
function manifestForStorage(dump) {
  return { ...dump, pathFormat: MANIFEST_PATH_FORMAT, directory: dump.date,
    files: dump.files.map(file => ({ ...file,
      dataPath: `${dump.date}/${file.dataName}`, indexPath: `${dump.date}/${file.indexName}` })) };
}

function matchesPinnedFiles(status, dump) {
  // Do not switch aggregate/split representation just because a recombine
  // finished later. Check the exact pinned names in one completed job.
  return ['articlesmultistreamdump','articlesmultistreamdumprecombine'].some(name => {
    const job = status.jobs?.[name];
    return job?.status === 'done' && dump.files.every(file => ['data','index'].every(kind => {
      const details = job.files?.[file[`${kind}Name`]];
      return details && Number(details.size) === file[`${kind}Size`] &&
        (details.sha1 || null) === file[`${kind}Sha1`] && (details.md5 || null) === file[`${kind}Md5`];
    }));
  });
}

// Rebind the pinned release to the configured root before considering rollover.
// Missing required files permit rollover; changed files/unsafe paths do not.
// An earlier completed part may have been removed, so only stat remaining parts.
async function resolvePinnedDump(root, stored, cursor) {
  if (!stored || !/^\d{8}$/.test(stored.date) || typeof stored.date !== 'string' ||
      typeof stored.wiki !== 'string' || !/^[a-z0-9_]+$/.test(stored.wiki) ||
      !Array.isArray(stored.files) || !stored.files.length ||
      (stored.pathFormat !== undefined && stored.pathFormat !== MANIFEST_PATH_FORMAT)) {
    throw new DumpError('INVALID_MANIFEST', 'Invalid stored dump manifest');
  }
  for (const file of stored.files) for (const kind of ['data','index']) {
    assertDumpName(file[`${kind}Name`]);
    if (!file[`${kind}Name`].startsWith(`${stored.wiki}-${stored.date}-pages-articles-multistream`)) {
      throw new DumpError('INVALID_MANIFEST', 'Stored dump filename does not belong to the pinned release');
    }
    positiveInteger(file[`${kind}Size`], 'stored file size');
    if (!Number.isFinite(file[`${kind}MtimeMs`])) throw new DumpError('INVALID_MANIFEST', 'Invalid stored file timestamp');
  }
  if (dumpIdentity(stored) !== stored.identity) throw new DumpError('INVALID_MANIFEST', 'Stored dump identity does not match its metadata');
  if (!cursor || !Number.isSafeInteger(cursor.fileIndex) || cursor.fileIndex < 0 || cursor.fileIndex > stored.files.length ||
      !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 ||
      (cursor.fileIndex === stored.files.length && cursor.offset !== 0)) {
    throw new DumpError('INVALID_CURSOR', 'Invalid dump cursor');
  }
  const realRoot = await fsp.realpath(root);
  if (path.basename(realRoot) !== stored.wiki) throw new DumpError('INVALID_MANIFEST', `Expected ${stored.wiki} dump root, got ${path.basename(realRoot)}`);
  let directory;
  try { directory = await fsp.realpath(path.join(realRoot, stored.date)); }
  catch (error) { if (['ENOENT','ENOTDIR'].includes(error.code)) return null; throw error; }
  if (!inside(realRoot, directory)) throw new DumpError('UNSAFE_PATH', 'Dated dump directory escapes the dump root');
  const {pathFormat, ...metadata} = stored;
  const dump = { ...metadata, directory, files: stored.files.map(file => ({ ...file,
    dataPath: path.join(directory, file.dataName), indexPath: path.join(directory, file.indexName) })) };
  let missing = false;
  for (const file of dump.files.slice(cursor.fileIndex)) {
    for (const kind of ['data','index']) {
      try {
        file[`${kind}Path`] = await resolveDumpFile(directory, file[`${kind}Name`]);
        const stat = await fsp.stat(file[`${kind}Path`]);
        if (!stat.isFile() || stat.size !== file[`${kind}Size`] || stat.mtimeMs !== file[`${kind}MtimeMs`]) {
          throw new DumpError('DUMP_CHANGED', `Pinned dump ${kind} file changed: ${file[`${kind}Name`]} (size or timestamp differs; restore the original file)`);
        }
      } catch (error) {
        if (['ENOENT','ENOTDIR'].includes(error.code)) { missing = true; continue; }
        throw error;
      }
    }
  }
  if (missing) return null;
  // The stored manifest is sufficient if dumpstatus.json has been removed.
  // If it is still present, additionally verify its declared file identities.
  // No expensive full-dump hash or decompression is performed here.
  const status = await readDumpStatus(directory);
  if (status && !matchesPinnedFiles(status,dump)) throw new DumpError('DUMP_CHANGED', 'Dated dump manifest no longer matches the pinned files');
  return dump;
}

function parsePages(xml, maxTextBytes) {
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xml)) throw new DumpError('UNSUPPORTED_DTD', 'DTD/entity declarations are not accepted');
  // A bzip2 member starts/ends on page boundaries. Only the first/last member
  // carries the outer XML document tags; other members are XML fragments.
  let fragment = xml.replace(/^\uFEFF/, '').replace(/^\s*<\?xml\b[\s\S]*?\?>/, '');
  fragment = fragment.replace(/^\s*<mediawiki\b(?:[^"'>]|"[^"]*"|'[^']*')*>/, '');
  fragment = fragment.replace(/<\/mediawiki>\s*$/, '');
  const pages = [];
  let minPageId = Infinity, maxPageId = 0, indexedCount = 0;
  const skipped = { namespace: 0, redirect: 0, missingRevision: 0, missingText: 0, tooLarge: 0, nonWikitext: 0, invalidMetadata: 0 };
  const stack = [];
  let current = null;
  let field = null;
  let value = '';
  let textChunks = [];
  let textBytes = 0;
  let mainSlotDepth = -1;
  let revisionCount = 0;
  const { SaxesParser } = require('saxes');
  const parser = new SaxesParser({ fragment: true });
  const route = () => stack.join('/');
  parser.on('doctype', () => { throw new DumpError('UNSUPPORTED_DTD', 'DTD not accepted'); });
  parser.on('opentag', (tag) => {
    stack.push(tag.name);
    const at = route();
    if (at === 'page') {
      current = { pageId: null, title: null, namespace: null, revisionId: null, timestamp: null, text: null, redirect: false, contentModel: null, hasText: false, tooLarge: false };
      revisionCount = 0;
    }
    if (!current) return;
    if (at === 'page/redirect') current.redirect = true;
    if (at === 'page/revision') {
      revisionCount += 1;
      if (revisionCount > 1) throw new DumpError('MULTIPLE_REVISIONS', 'Expected a current-pages dump, found multiple revisions in a page');
    }
    if (at === 'page/revision/slots/slot' && tag.attributes.role === 'main') mainSlotDepth = stack.length;
    const direct = {
      'page/title': 'title', 'page/ns': 'namespace', 'page/id': 'pageId',
      'page/revision/id': 'revisionId', 'page/revision/timestamp': 'timestamp',
      'page/revision/model': 'contentModel'
    };
    let nextField = direct[at];
    if (mainSlotDepth !== -1 && stack.length === mainSlotDepth + 1 && tag.name === 'model') nextField = 'contentModel';
    const isText = at === 'page/revision/text' || (mainSlotDepth !== -1 && stack.length === mainSlotDepth + 1 && tag.name === 'text');
    if (isText) {
      current.hasText = !Object.prototype.hasOwnProperty.call(tag.attributes, 'deleted');
      nextField = 'text';
      textChunks = [];
      textBytes = 0;
    }
    if (nextField) { field = { name: nextField, depth: stack.length }; value = ''; }
  });
  const append = (text) => {
    if (!field || !current) return;
    if (field.name === 'text') {
      textBytes += Buffer.byteLength(text, 'utf8');
      if (textBytes > maxTextBytes) { current.tooLarge = true; textChunks = []; }
      if (!current.tooLarge && current.hasText) textChunks.push(text);
    } else {
      value += text;
      if (value.length > 65536) throw new DumpError('INVALID_XML', 'Overlong page metadata');
    }
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const at = route();
    if (field && current && stack.length === field.depth) {
      current[field.name] = field.name === 'text' ? (current.hasText && !current.tooLarge ? textChunks.join('') : null) : value;
      field = null;
      value = '';
      textChunks = [];
    }
    if (at === 'page' && current) {
      const pageId = Number(current.pageId);
      if (Number.isSafeInteger(pageId) && pageId > 0) {
        minPageId = Math.min(minPageId, pageId);
        maxPageId = Math.max(maxPageId, pageId);
        indexedCount++;
      }
      const namespace = current.namespace === null || current.namespace === '' ? NaN : Number(current.namespace);
      const revisionId = Number(current.revisionId);
      if (!Number.isSafeInteger(pageId) || pageId <= 0 || !Number.isSafeInteger(namespace) || !current.title) skipped.invalidMetadata += 1;
      else if (namespace !== 0) skipped.namespace += 1;
      else if (current.redirect) skipped.redirect += 1;
      else if (!Number.isSafeInteger(revisionId) || revisionId <= 0 || !current.timestamp || !Number.isFinite(Date.parse(current.timestamp))) skipped.missingRevision += 1;
      else if (!current.hasText) skipped.missingText += 1;
      else if (current.tooLarge) skipped.tooLarge += 1;
      else if (current.contentModel && current.contentModel !== 'wikitext') skipped.nonWikitext += 1;
      else pages.push({ pageId, namespace, revisionId, title: current.title, timestamp: current.timestamp, text: current.text, redirect: false, contentModel: current.contentModel || 'wikitext' });
      current = null;
    }
    if (stack.length === mainSlotDepth) mainSlotDepth = -1;
    stack.pop();
  });
  try { parser.write(fragment).close(); } catch (error) {
    if (error instanceof DumpError) throw error;
    throw new DumpError('INVALID_XML', `Invalid multistream XML fragment: ${error.message}`);
  }
  return { pages, skipped, minPageId: maxPageId ? minPageId : 0, maxPageId, indexedCount };
}

async function readGroup(file, start, endExclusive, { signal, maxGroupBytes, maxTextBytes }) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of inflate(file.dataPath, { start, end: endExclusive - 1, signal, maxOutputBytes: maxGroupBytes })) {
    bytes += chunk.length;
    if (bytes > maxGroupBytes) throw new DumpError('GROUP_TOO_LARGE', 'A decompressed multistream group exceeds the memory bound; no checkpoint was advanced');
    chunks.push(chunk);
  }
  if (!bytes) throw new DumpError('EMPTY_GROUP', 'Multistream member produced no XML');
  return parsePages(Buffer.concat(chunks, bytes).toString('utf8'), maxTextBytes);
}

async function* readDump(dump, {
  cursor = { fileIndex: 0, offset: 0 }, maxCompressedBytes = 2 * 1024 * 1024 * 1024,
  maxSeconds = 43200, maxTextBytes = 2100000, maxGroupBytes = 64 * 1024 * 1024,
  signal, sleepMs = 50
} = {}) {
  if (!cursor || !Number.isSafeInteger(cursor.fileIndex) || cursor.fileIndex < 0 || cursor.fileIndex > dump.files.length ||
      !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || (cursor.fileIndex === dump.files.length && cursor.offset !== 0)) {
    throw new DumpError('INVALID_CURSOR', 'Invalid dump cursor');
  }
  if (cursor.seekPageId !== undefined && (!Number.isSafeInteger(cursor.seekPageId) || cursor.seekPageId <= 0 || cursor.offset !== 0 || cursor.fileIndex !== 0)) {
    throw new DumpError('INVALID_CURSOR', 'Invalid rollover page-ID cursor');
  }
  const seek = createPageIdSeek(cursor.seekPageId);
  for (const [name, number] of Object.entries({ maxCompressedBytes, maxSeconds, maxTextBytes, maxGroupBytes })) {
    if (!Number.isFinite(number) || number <= 0) throw new DumpError('INVALID_LIMIT', `${name} must be positive`);
  }
  if (!Number.isFinite(sleepMs) || sleepMs < 0) throw new DumpError('INVALID_LIMIT', 'sleepMs must be nonnegative');
  const started = performance.now();
  let bytesRead = 0;
  let groupsRead = 0;
  for (let fileIndex = cursor.fileIndex; fileIndex < dump.files.length; fileIndex += 1) {
    throwIfAborted(signal);
    const file = dump.files[fileIndex];
    await checkUnchanged(file);
    const resume = fileIndex === cursor.fileIndex ? cursor.offset : 0;
    let foundResume = resume === 0;
    let previous = null;
    const process = async (indexGroup, end, nextCursor) => {
      const start = indexGroup.offset;
      if (start < resume) return null;
      // Skip only complete index groups before the old ID. Replay the boundary
      // group (or the final group if the new dump ends before the watermark).
      if (seek.skip(indexGroup,nextCursor.fileIndex === dump.files.length)) return null;
      if (start === resume || resume === 0) foundResume = true;
      if (!foundResume) throw new DumpError('INVALID_CURSOR', 'Cursor is not a multistream boundary');
      const compressedBytes = end - start;
      if (compressedBytes > maxCompressedBytes && !groupsRead) throw new DumpError('BUDGET_TOO_SMALL', 'Compressed-byte budget is smaller than one multistream group');
      if (bytesRead + compressedBytes > maxCompressedBytes || (groupsRead > 0 && (performance.now() - started) / 1000 >= maxSeconds)) return { stop: true };
      throwIfAborted(signal);
      const parsed = await readGroup(file, start, end, { signal, maxGroupBytes, maxTextBytes });
      bytesRead += compressedBytes;
      groupsRead += 1;
      const indexMatches = parsed.minPageId === indexGroup.minPageId && parsed.maxPageId === indexGroup.maxPageId && parsed.indexedCount === indexGroup.count;
      return { ...parsed, indexMatches, cursor: nextCursor, compressedBytes, done: nextCursor.fileIndex === dump.files.length };
    };
    for await (const entry of indexGroups(file, signal)) {
      if (previous !== null) {
        const group = await process(previous, entry.offset, { fileIndex, offset: entry.offset });
        if (group && group.stop) return;
        if (group) { yield group; if (sleepMs) await sleep(sleepMs, undefined, signal ? { signal } : undefined); }
      }
      previous = entry;
    }
    if (previous !== null) {
      const group = await process(previous, file.dataSize, { fileIndex: fileIndex + 1, offset: 0 });
      if (group && group.stop) return;
      if (group) { yield group; if (sleepMs && !group.done) await sleep(sleepMs, undefined, signal ? { signal } : undefined); }
    }
    if (!foundResume) throw new DumpError('INVALID_CURSOR', 'Cursor is not present in the multistream index');
  }
}

module.exports = { discoverDump, readDump, pinnedDumpAvailable, resolvePinnedDump, manifestForStorage, DumpError };
