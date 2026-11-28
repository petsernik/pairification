// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// UTC rotation is deterministic across restarts and independent of the order
// in which the enabled languages were entered in .env. One shared DB budget
// and scan lease still enforce the actual global limit, including manual runs.
function rotatedLanguages(languages, date = new Date(), period = 'day') {
    if (!['day','hour'].includes(period)) throw new Error('Unknown rotation period');
    const ordered = [...languages].sort();
    if (!ordered.length) throw new Error('No enabled languages');
    const slot = Math.floor(date.getTime() / (period === 'day' ? 86400000 : 3600000));
    const index = ((slot % ordered.length) + ordered.length) % ordered.length;
    return [...ordered.slice(index), ...ordered.slice(0,index)];
}

async function scanAutomatically(languages, run, budgetUsed, date = new Date()) {
    const order = rotatedLanguages(languages,date);
    for (const language of order) {
        if (await budgetUsed()) return {skipped:true};
        const result = await run(language);
        if (!result.skipped) return {language,...result};
    }
    return {skipped:true};
}

module.exports = {rotatedLanguages,scanAutomatically};
