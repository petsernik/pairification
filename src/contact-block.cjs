// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const {messages,normalize}=require('../public/i18n.js');

// The project maintainer's contacts are on Russian Wikipedia regardless of
// which Wikipedia edition or interface language the visitor is using.
function contactBlock(ui,sidebar=false) {
    const t=messages[normalize(ui)];
    const tr=key=>`<span data-i18n="${key}">${t[key]}</span>`;
    const email=`<a href="https://ru.wikipedia.org/wiki/Special:EmailUser/Petsernik" target="_blank" rel="noopener noreferrer">${tr('contactEmail')}</a>`;
    const talk=`<a href="https://ru.wikipedia.org/wiki/User_talk:Petsernik" target="_blank" rel="noopener noreferrer">${tr('contactTalk')}</a>`;
    if(sidebar) return `<section class="side-card contacts-card" aria-labelledby="contacts-heading"><h2 id="contacts-heading">${tr('contacts')}</h2><div class="source-links">${email}${talk}</div></section>`;
    return `<p class="footer-contacts">${tr('contacts')}: ${email} · ${talk}.</p>`;
}
module.exports={contactBlock};
