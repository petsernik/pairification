<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Wikipedia button for random articles with pairing errors

**English** | [Русский](BROWSER.ru.md)

`browser/pairifier-toolforge.js` is an optional add-on to [`User:Petsernik/pairifier.js` on Meta-Wiki](https://meta.wikimedia.org/wiki/User:Petsernik/pairifier.js). The original script and API do not need modification. The add-on is included here, not automatically published or installed.

The add-on follows the MediaWiki interface language (English or Russian); it still targets Russian Wikipedia.

## Installation

1. Deploy the server, activate the analyzer and populate candidates by scanning a dump. The default tool name is `pairification`.
2. If the tool has a different name, set `BASE` in the add-on to your HTTPS Toolforge service.
3. Publish the add-on, for example at `Участник:Petsernik/pairifier-toolforge.js`.
4. Add to your `common.js`:

```js
mw.loader.load('https://meta.wikimedia.org/w/index.php?title=User:Petsernik/pairifier.js&action=raw&ctype=text/javascript');
importScript('Участник:Petsernik/pairifier-toolforge.js');
```

Skip the first import if already installed. The asynchronous loading order does not matter; the add-on does not call Pairifier methods. Reload Wikipedia: a “Random article with pairing errors” link appears in Tools. It obtains a candidate and navigates in the current tab to the article with `?edit-with-pairifier`; Pairifier itself opens the editor and starts according to its implementation. The add-on neither edits nor publishes text, changes summaries, nor assigns hotkeys.

The add-on targets `https://ru.wikipedia.org`; it does not run on other domains, including `ru.m.wikipedia.org`, which has separate session storage. Mobile browsers using the canonical domain are supported.

## Without the add-on

Open `https://pairification.toolforge.org/wikipedia/ru/randomPage?ui=en`. Use `?issueCountAtLeast=3&issueCountAtMost=10&ui=en` to require 3–10 recorded issues (inclusive), or edit the two bounds in the launcher form. Leave either field empty to omit that bound. The launcher attempts to open a candidate in a new tab; click the fallback link if blocked. Pairifier itself must be installed. The launcher queues a delayed recheck (two hours) without requiring publication confirmation. The server checks actual published text; subsequent stale-candidate checks can pick up later edits subject to available budget.

## When a recheck is requested

On selection, the add-on remembers page ID, server-checked revision ID and signed token. It does not need article text, username, cookies or account access. It sends `POST /wikipedia/ru/recheckPage` when either:

- The current published page has `wgRevisionId` newer than the stored revision and equal to `wgCurRevisionId`.
- MediaWiki fires `postEdit` after successful publication and updated revision numbers confirm it (including AJAX saves).

Edit, preview, old revisions and diffs are excluded from ordinary page-load checks. Null edits do not notify the server. See [MediaWiki postEdit documentation](https://doc.wikimedia.org/mediawiki-core/master/js/Hooks.html#event:postEdit). Finishing Pairifier, skipping a paragraph, closing its panel, or adding a summary does not mean publication.

Only the signed token is sent (the page and revision IDs are still stored locally for publication detection):

```json
{"token":"server-token"}
```

`202 Accepted` means queued, not corrected. The webservice wakes a background worker immediately after accepting this notification. It fetches and checks published wikitext independently; if unavailable, scheduled maintenance remains the fallback. Another editor's new revision may also trigger a valid recheck.

## Storage and retries

Only `sessionStorage` is used, under `petsernik.pairifier.toolforge.assignments.v2.ru`. Up to 20 recent assignments are retained for seven days. Account preferences and `userjs-*` are unchanged. Storage is per tab; closing the tab, clearing storage or opening an independent editor tab may prevent notification, but does not delete server candidates.

After `202` the assignment is removed. A network failure retains it for another page view, with at least five minutes between attempts and at most six attempts. No endless background polling. Exhausted assignments remain until expiration. Stale-candidate rechecks and new dumps are independent fallback mechanisms. If storage is blocked, a warning and a regular “Open article for pairing review” link are offered; automatic notification will not survive navigation.

## Responses

| Code | Meaning |
|---|---|
| `404` on selection | No candidates yet; try later |
| `503` | Service unavailable or not ready |
| `429` | Wait before retrying |
| `202` on recheck | Queued; DB updates after checking published text |

The edit URL is built from the validated article title on the fixed `ru.wikipedia.org` origin. The API-provided `editUrl` is not used to navigate, preventing arbitrary external redirects.

## Verify installation

1. Select the Tools link; the article should open in edit mode and Pairifier should start if installed.
2. Previewing, skipping or closing Pairifier must not send `recheckPage`.
3. Publish a normal edit; on viewing the current revision, expect a queued notification and a POST containing page ID, token and new revision.
4. Viewing an old revision via `oldid` must not trigger a new request.

Actual wiki publication and deployed-service verification are separate from local tests.
