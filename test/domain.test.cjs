// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { id, shouldAccept, asResult } = require('../src/domain.cjs');

const previous = (overrides = {}) => ({ page_revision_id: 200, engine_revision_id: 100, origin: 'live', status: 'resolved', ...overrides });
const incoming = (overrides = {}) => ({ pageRevisionId: 200, engineRevisionId: 100, origin: 'dump', status: 'pending', ...overrides });

test('an older dump cannot revive a page fixed in a newer published revision', () => {
  assert.equal(shouldAccept(previous(), incoming({ pageRevisionId: 199, engineRevisionId: 101 })), false);
  assert.equal(shouldAccept(previous(), incoming()), false);
  assert.equal(shouldAccept(previous(), incoming({ pageRevisionId: 201 })), true);
});

test('an old analyzer cannot overwrite a result from newer rules, even on newer article text', () => {
  assert.equal(shouldAccept(previous({ engine_revision_id: 110 }), incoming({ engineRevisionId: 109, pageRevisionId: 201 })), false);
  assert.equal(shouldAccept(previous({ engine_revision_id: 110 }), incoming({ engineRevisionId: 110, pageRevisionId: 201 })), true);
});

test('a newer analyzer can reconsider unchanged text without replacing an unavailable tombstone', () => {
  assert.equal(shouldAccept(previous(), incoming({ engineRevisionId: 101 })), true);
  assert.equal(shouldAccept(previous({ status: 'unavailable' }), incoming({ engineRevisionId: 101 })), false);
  assert.equal(shouldAccept(previous({ status: 'unavailable' }), incoming({ engineRevisionId: 101, origin: 'live' })), true);
});

test('a live recheck supersedes a same-revision dump and may confirm a restored page', () => {
  assert.equal(shouldAccept(previous({ origin: 'dump', status: 'pending' }), incoming({ origin: 'live', status: 'resolved' })), true);
  assert.equal(shouldAccept(previous({ status: 'unavailable' }), incoming({ origin: 'live' })), true);
  assert.equal(shouldAccept(previous({ status: 'unavailable' }), incoming({ pageRevisionId: 201 })), true);
});

test('new pages are eligible for initial findings; the two revision axes remain independent', () => {
  assert.equal(shouldAccept(null, incoming()), true);
  assert.equal(shouldAccept(previous({ origin: 'dump' }), incoming()), true);
  assert.equal(shouldAccept(previous(), incoming({ pageRevisionId: 199, engineRevisionId: 999 })), false);
  assert.equal(shouldAccept(previous(), incoming({ pageRevisionId: 999, engineRevisionId: 99 })), false);
});

test('analyzer reports turn into candidate/resolved results with both revision IDs', () => {
  const page = { pageId: 1, revisionId: 200, title: 'Пример' };
  const report = { balanced: false, issueCount: 2, lines: [1, 3] };
  assert.deepEqual(asResult(page, report, 100, 'dump'), {
    pageId: 1, title: 'Пример', pageRevisionId: 200, engineRevisionId: 100,
    status: 'pending', issueCount: 2, lines: [1, 3], origin: 'dump'
  });
  assert.equal(asResult(page, { balanced: true, issueCount: 0, lines: [] }, 100, 'live').status, 'resolved');
  assert.deepEqual(report.lines, [1, 3]);
});

test('contradictory analyzer output or invalid IDs are never interpreted as a clean page', () => {
  const page = { pageId: 1, revisionId: 200, title: 'Пример' };
  for (const report of [
    { balanced: true, issueCount: 1, lines: [] },
    { balanced: false, issueCount: 0, lines: [] },
    { balanced: false, issueCount: -1, lines: [] },
    { balanced: 'false', issueCount: 1, lines: [] },
    { balanced: false, issueCount: 0.5, lines: [] }
  ]) assert.throws(() => asResult(page, report, 100, 'dump'), /inconsistent/);
  for (const invalid of [0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => id(invalid), /Invalid/);
  assert.throws(() => asResult({ ...page, revisionId: 0 }, { balanced: true, issueCount: 0, lines: [] }, 100, 'dump'));
  assert.equal(id('156285335'), 156285335);
});
