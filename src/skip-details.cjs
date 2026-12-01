// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// Mutually exclusive parser outcomes. Analyzer failures are counted in
// stats.failed, not in this breakdown. Old passes retained only stats.skipped.
const REASONS = Object.freeze([
    'namespace', 'redirect', 'missingRevision', 'missingText',
    'tooLarge', 'nonWikitext', 'invalidMetadata'
]);

function emptySkipCounts() {
    return Object.fromEntries(REASONS.map(reason => [reason, 0]));
}

function validCount(n) { return Number.isSafeInteger(n) && n >= 0; }

// Read-only projection, including old completed passes. Never invent a
// historical classification: the residual is explicitly unclassified.
function skippedDetails(stats) {
    if (!stats || !validCount(stats.skipped)) return null;
    const details = emptySkipCounts();
    for (const reason of REASONS) {
        const count = stats.skippedDetails?.[reason] ?? 0;
        if (!validCount(count)) return null;
        details[reason] = count;
    }
    const classified = Object.values(details).reduce((sum, count) => sum + count, 0);
    if (!validCount(classified) || classified > stats.skipped) return null;
    return { ...details, unclassified: stats.skipped - classified };
}

// This runs in the existing checkpoint transaction's preparation, so both
// totals are persisted together with the cursor and article results. Resuming
// a legacy pass preserves all its previous skips in the residual bucket.
function recordSkipped(stats, groupCounts) {
    const details = skippedDetails(stats);
    if (!details) throw new Error('Invalid scan skip counters');
    let total = stats.skipped;
    for (const [reason, count] of Object.entries(groupCounts)) {
        if (!validCount(count)) throw new Error('Invalid group skip count');
        total += count;
        details[REASONS.includes(reason) ? reason : 'unclassified'] += count;
    }
    if (!validCount(total)) throw new Error('Scan skip count overflow');
    stats.skipped = total;
    stats.skippedDetails = details;
}

module.exports = { emptySkipCounts, skippedDetails, recordSkipped };
