// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// Wikimedia page/revision IDs are local to a wiki. Only explicit, trusted
// entries may be used in SQL identifiers, hostnames and public routes.
const WIKIPEDIAS = Object.freeze({
    ru: Object.freeze({ language: 'ru', database: 'ruwiki', origin: 'https://ru.wikipedia.org', mobileOrigin: 'https://ru.m.wikipedia.org' }),
    en: Object.freeze({ language: 'en', database: 'enwiki', origin: 'https://en.wikipedia.org', mobileOrigin: 'https://en.m.wikipedia.org' })
});
function wikipedia(language) {
    if (!Object.hasOwn(WIKIPEDIAS, language)) throw new Error(`Unsupported Wikipedia language: ${language}`);
    return WIKIPEDIAS[language];
}
function enabledLanguages(env = process.env) {
    const languages = (env.PAIRIFIER_LANGUAGES || 'ru').split(',').map(v => v.trim());
    if (!languages.length || !languages.includes('ru') || new Set(languages).size !== languages.length) {
        throw Object.assign(new Error('PAIRIFIER_LANGUAGES must contain ru and no duplicates'), {code:'INVALID_PAIRIFIER_LANGUAGES'});
    }
    for (const language of languages) wikipedia(language);
    return languages;
}
function tablesFor(language = 'ru') {
    wikipedia(language);
    return Object.freeze(Object.fromEntries(['state','engines','pages','queue','scans','credits'].map(name => [name, `pf_${language}_${name}`])));
}
function pairifierUrl(language, title) {
    const wiki = wikipedia(language);
    if (typeof title !== 'string' || !title.trim() || ['.','..'].includes(title)) throw new Error('Invalid Wikipedia article title');
    return `${wiki.origin}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}?edit-with-pairifier`;
}
module.exports = { wikipedia, enabledLanguages, tablesFor, pairifierUrl };
