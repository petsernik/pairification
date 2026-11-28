// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

function id(value, label = 'id') {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Invalid ${label}`);
    return number;
}

// Both independent axes are monotonic. A delayed dump or an old worker cannot
// undo a newer live article check, nor a result from a newer analyzer revision.
function shouldAccept(previous, next) {
    if (!previous) return true;
    if (Number(next.pageRevisionId) < Number(previous.page_revision_id)) return false;
    if (Number(next.engineRevisionId) < Number(previous.engine_revision_id)) return false;
    if (previous.origin === 'live' && next.origin === 'dump' &&
        Number(next.pageRevisionId) === Number(previous.page_revision_id) &&
        (previous.status === 'unavailable' || Number(next.engineRevisionId) <= Number(previous.engine_revision_id))) return false;
    return true;
}

function asResult(page, report, engineRevisionId, origin) {
    id(page.pageId, 'pageId');
    id(page.revisionId, 'revisionId');
    id(engineRevisionId, 'engineRevisionId');
    if (typeof report.balanced !== 'boolean' || !Number.isInteger(report.issueCount) ||
        report.issueCount < 0 || (report.balanced !== (report.issueCount === 0))) {
        throw new Error('Analyzer returned an inconsistent report');
    }
    return {
        pageId: page.pageId, title: page.title, pageRevisionId: page.revisionId,
        engineRevisionId, status: report.balanced ? 'resolved' : 'pending',
        issueCount: report.issueCount, lines: report.lines.slice(0, 32), origin
    };
}

module.exports = { id, shouldAccept, asResult };
