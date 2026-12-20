<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Pairifier for Wikimedia Toolforge

[![Deploy to Toolforge](https://github.com/petsernik/pairification/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/petsernik/pairification/actions/workflows/deploy.yml)

**English** | [Русский](README.ru.md)

Version **0.3.5** checks arbitrary text and provides random Wikipedia articles in which Pairifier has detected pairing errors. The analyzer is downloaded from [`User:Petsernik/pairifier-core.js`](https://meta.wikimedia.org/wiki/User:Petsernik/pairifier-core.js); the project does not maintain a second copy of the checking rules.

Version 0.3.5 loads the standalone Pairifier core from Meta-Wiki.

Version 0.3.4 raises the daily budgets to 600 article rechecks and 1200 MediaWiki API requests.

Version 0.3.3 raises the daily limit of authenticated page checks from 20 to 75 per account per wiki edition.

Version 0.3.2 raises the daily scan session limits to 18 hours and 7 GiB of compressed XML, with an 18-hour-30-minute job timeout. CPU, memory, analysis and read rates, daily session count and the interval between full scans are unchanged. The random-article launcher adds optional minimum and maximum issue counts and keeps the common footer at the bottom of the viewport on short pages.

Version 0.3.1 migrates webservice deployment to the Toolforge Jobs Framework, uses Kubernetes CPU quantities for the webservice, and retries log retrieval before confirming initialization. Version 0.3.0 introduced live text checking, persistent editor settings and session drafts.

Version 0.2.9 adds verified wiki accounts, authenticated correction checks, an opt-in leaderboard and source line numbers. See [Accounts and correction credits](docs/ACCOUNTS.md).

```text
GET https://pairification.toolforge.org/wikipedia/ru/randomPage
GET https://pairification.toolforge.org/wikipedia/ru/randomPageName
```

`randomPage` opens the selected article in a new tab using `?edit-with-pairifier`. If automatic opening is blocked, follow the link on the launcher page. `randomPageName` returns JSON. Both accept `issueCountAtLeast` and `issueCountAtMost` as optional inclusive issue-count bounds. The launcher has two side-by-side fields; leave either empty to omit that bound.

**License:** [AGPL-3.0-or-later](LICENSE). [Source on GitHub](https://github.com/petsernik/pairification). To update, retain `.env` and `tmp`, replace the files, run `npm ci` and `npm test`, stop any running scanner, run `node --env-file=.env src/cli.cjs init all` to add the new selection index, then restart the server. Existing data and scan checkpoints are preserved; no database reset is required. Remove obsolete `docs/UPGRADE-*.md` and `docs/VALIDATION.md` files, along with the former `README.en.md` and `docs/*.en.md` translations, if extracting over an older checkout.

On the homepage, enter wikitext in the scrollable, responsive editor and select “Check text” to check it manually. To update the result as you type, select “Automatically recheck text” next to “Highlight matched pairs”. This option is off by default. Each edit restarts the delay, which defaults to 500 ms. Set it to 0 ms to check after each edit without waiting. The button remains available in either mode.

Pairifier saves the two checkboxes, the delay, the interface language and the selected Wikipedia edition in the current tab’s `sessionStorage`. If you select “Stay signed in after closing the tab” for any edition, Pairifier moves these settings to `localStorage` so they also apply in new tabs. Clearing that checkbox or signing out of the last remembered account moves the settings back to the current tab and removes their copies from `localStorage`.

The editor automatically saves a draft in the current tab’s `sessionStorage`, even when you choose to stay signed in. Reload the page or return from Statistics in the same tab to restore the text, cursor or selection, and scroll position. Empty the editor to delete the draft.

The browser loads the accepted Pairifier revision and calls its original `check()` and `core.highlightRanges()` in a Web Worker and displays the full report. The text stays in the browser. Editing immediately clears highlights in changed, new, split or merged paragraphs. Unchanged paragraphs retain their highlights and cached results. In manual mode, unchecked paragraphs stay uncolored until you select “Check text” again, even after undo or toggling matched pairs. In live mode the next automatic check refreshes them. Paragraph boundaries match Pairifier 1.2.2 (blank lines, including whitespace or complete HTML comments). The browser worker pins the accepted revision until the page is reloaded or the worker is restarted. Matched pairs can be toggled without running the pairing check again. English is the default interface language. EN/RU changes the interface without losing the text or highlights. `/?ui=ru` and `/?ui=en` explicitly select a UI language. The launcher accepts the same `ui` parameter. UI language does not enable a Wikipedia edition. The JSON representation of `/` is preserved.

This archive does not create an account, reserve the tool name, publish wiki scripts, or establish that the service is live.

## How it works

1. Explicit signed recheck notifications wake a background worker immediately. Hourly maintenance handles deferred requests, stale candidates and engine refreshes (at most daily; unchanged source is not downloaded again).
2. The analyzer loads the full source as a CommonJS module, preserving internal functions and closures. Compatibility and smoke tests precede activation.
3. A daily job processes a dated completed dump from read-only `/public/dumps`, without making a complete copy or extracting the whole XML to disk.
4. ToolsDB stores candidates, their current state, exact analyzer revisions and checkpoints, not copies of all article texts.
5. HTTP selects candidates by an indexed random key. The launcher schedules a delayed recheck; the optional wiki add-on requests a recheck after publication. Maintenance retrieves and checks the published revision independently.

Only `!report.balanced` makes a page a candidate. `markers` and `pairs` alone do not. `issueCount` counts diagnostics reported by the detector, not necessarily every individual unmatched character.

## Analyzer and compatibility

The script comes from Meta-Wiki (`https://meta.wikimedia.org/w/api.php`); articles come from the selected Wikipedia API. The module must expose synchronous `check()` and `apiVersion: 1`; browser highlighting also requires `core.highlightRanges()`. Accepted sources are stored with `revision_id`, `version`, `apiVersion` and SHA-256. A broken update does not replace a working revision. A logical dump pass keeps the same analyzer revision even across dump rollovers.

## Conservative defaults

These are **project settings**, not official Wikimedia limits. See [sources](docs/SOURCES.md).

| Operation | Project limit |
|---|---|
| New full pass | At least 30 days since previous start; requires a new dump or analyzer revision |
| Resume pass | One session per UTC day across enabled editions |
| Scan session | Up to 64,800 seconds (18 hours); finish the current group |
| Compressed XML | Up to 7 GiB per session, excluding index and small metadata |
| Analysis | Up to 40 pages/s on average, one analyzer process |
| Reading | Average 1 MiB/s, with short group bursts followed by compensating pauses |
| Script refresh | At most once per 24 hours including failures |
| Article rechecks | Up to 10 per batch, 600 per day (shared by HTTP-triggered and scheduled work) |
| MediaWiki API | Up to 1200 requests per day including retries and source checks |
| API pacing | Sequential, at least 2 s between requests; 5 s after slow requests |
| Public queue | Up to 1,000 entries per edition; duplicates merged |
| HTTP | Two concurrent requests, 60 normal requests/minute per web process; static assets and healthz exempt, engine downloads counted |
| Individual article | Up to 2,100,000 UTF-8 bytes and 8 s for analysis |

The client respects `maxlag=5`, `Retry-After`, bounded backoff and daily budgets. No persistent EventStreams subscriber. Initial scanning may take days or weeks; candidates become available as soon as groups are committed. Actual speed must be measured on Toolforge.

### Why multistream?

`pages-articles-multistream*.xml*.bz2` plus its index represents the same kind of content as `pages-articles.xml.bz2` in independently decompressible bzip2 streams. The scanner resumes at the next stream rather than rereading all preceding XML; the index is reread as necessary. Only files from a completed job in one dated `dumpstatus.json` are used. An aggregate dump is preferred, otherwise the matching set of parts is used. `latest` and files from different releases are not mixed. The exact manifest is pinned for the pass.

## Project layout

| File | Purpose |
|---|---|
| `src/server.cjs`, `public/` | HTTP API, bilingual UI, browser checker |
| `src/jobs.cjs` | Maintenance, engine updates, scanning and checkpoints |
| `src/analyzer*.cjs` | Separate Node analyzer process with timeout and compact reports |
| `src/dumps.cjs` | Manifest, multistream and XML handling |
| `src/wiki.cjs` | MediaWiki API, budgets and pacing |
| `src/db.cjs`, `src/schema.cjs` | ToolsDB, short-lived connections and revision consistency |
| `src/config.cjs`, `.env.example` | Configuration and allowed ranges |
| `Procfile`, `deploy.sh` | Processes, deployment and scheduled jobs |
| `browser/pairifier-toolforge.js` | Optional Wikipedia add-on and publication notifications |
| `test/` | Automated tests, SQL bootstrap and opt-in integration tests |
| [Toolforge](docs/TOOLFORGE.md) | Deployment and operation |
| [Browser](docs/BROWSER.md) | Wiki add-on setup |
| [Testing](docs/TESTING.md) | Tests and verification limits |
| [Sources](docs/SOURCES.md) | Platform policies and licensing |

## Deployment

See [the full guide](docs/TOOLFORGE.md). You need a tool account and a public Git repository. The tool name determines the domain. The downloaded wiki script also needs an appropriate open-source license.

### 1. Prepare the project

```sh
npm ci
npm test
```

Publish the source, then connect to Toolforge:

```sh
ssh YOUR_UNIX_USERNAME@login.toolforge.org
become pairification
toolforge jobs quota
```

Configure a random `PAIRIFIER_API_SECRET` through Envvars. Toolforge provides `TOOL_TOOLSDB_USER` and `TOOL_TOOLSDB_PASSWORD`; no Wikipedia password is needed.

### 2. Build and install

```sh
toolforge build start https://github.com/petsernik/pairification.git
toolforge build show
toolforge jobs images
```

After the build succeeds, copy the exact image name and put `deploy.sh` in the tool account:

```sh
bash deploy.sh install --image 'EXACT_IMAGE_FROM_TOOLFORGE_JOBS_IMAGES'
```

The helper initializes the database, performs maintenance, confirms completion, installs schedules and loads the `webservice` job through Toolforge Jobs. Procfile commands are `web`, `pf-init`, `pf-bootstrap`, `pf-maintain`, `pf-scan`, `pf-status`. After rebuilding, update with `bash deploy.sh update --image '...'`. If you already use the legacy standalone webservice, follow the [one-time migration](docs/TOOLFORGE.md#one-time-migration-from-the-legacy-webservice-cli) first.

### 3. Obtain initial candidates

A daily job starts scanning at the scheduled time. To start the first portion immediately, submit a one-off job:

```sh
toolforge jobs run pairification-first-scan \
  --image 'EXACT_IMAGE_FROM_TOOLFORGE_JOBS_IMAGES' \
  --command pf-scan --mount all --cpu 0.5 --mem 1Gi \
  --timeout 66600 --retry 0 --no-filelog
```

It shares the daily budget and scanner lease. Never run the actual scan on the login/bastion host. Monitor `/wikipedia/ru/readyz`, `/wikipedia/ru/stats` and `toolforge jobs logs pairification-first-scan`. Until candidates are found, the JSON endpoint returns `404 NO_CANDIDATES`.

### 4. Optional wiki add-on

Publish `browser/pairifier-toolforge.js`, e.g. at `Участник:Petsernik/pairifier-toolforge.js`, and import it alongside Pairifier. See [Browser](docs/BROWSER.md). Adjust `BASE` if the tool name differs.

## HTTP API

### GET `/wikipedia/ru/randomPage`

HTML launcher, not a 302 redirect. It attempts to open the selected article in a new tab with `?edit-with-pairifier` and retains the Toolforge tab. Browsers may block popups; a `target="_blank"` link is available. Pairifier must already be installed on Wikipedia. The launcher sends a signed `POST /wikipedia/ru/recheckPage` with `deferred: true` on opening or clicking the article. New deferred requests become due in two hours; an existing immediate request is never postponed. GET itself does not write to the database or contact MediaWiki. If notification fails, stale-candidate rechecks provide a fallback after seven days, subject to budget. The token is not in the article URL.

### Filtering random selection

Both `randomPage` and `randomPageName` accept optional inclusive bounds `issueCountAtLeast` (minimum) and `issueCountAtMost` (maximum), each a decimal integer from 1 to 4,294,967,295. For example, `/wikipedia/ru/randomPageName?issueCountAtLeast=3&issueCountAtMost=10` selects pending articles with 3–10 recorded issues, inclusive. Either parameter can be omitted or supplied as an empty string to disable its bound; both empty or omitted preserve the unfiltered selection. Counts are from the last stored check, not a fresh MediaWiki query. Invalid or repeated values return HTTP 400 (`INVALID_ISSUE_COUNT_AT_LEAST` or `INVALID_ISSUE_COUNT_AT_MOST`); a minimum above the maximum returns HTTP 400 (`INVALID_ISSUE_COUNT_RANGE`). An initialized service with no matching candidate returns 404 (`NO_CANDIDATES`), without falling back to unfiltered results. The launcher keeps the chosen bounds editable even when no candidate matches. Filters work for every enabled edition. Existing token and recheck behavior is unchanged.

The filtered lookup uses the covering index `random_candidate_issues` and walks the two disjoint ranges of the existing random-key ring, without a full-table random sort or reading every full page row. Run `init all` once when upgrading an existing installation; it adds the index if absent without resetting data, results or checkpoints. Toolforge's existing `deploy.sh update` runs this initialization.

### GET `/wikipedia/ru/randomPageName`

Illustrative JSON response:

```json
{
  "language": "ru",
  "wiki": "ruwiki",
  "title": "Название статьи",
  "pageId": 12345,
  "revisionId": 150000000,
  "issueCount": 2,
  "analyzerRevisionId": 31342049,
  "activeAnalyzerRevisionId": 31342049,
  "checkedAt": "2026-11-21T03:00:00Z",
  "lastLiveCheckedAt": null,
  "source": "dump",
  "needsRecheck": true,
  "token": "signed_token",
  "editUrl": "https://ru.wikipedia.org/wiki/Название_статьи?edit-with-pairifier"
}
```

No upstream request or reservation is made. The indexed random key avoids full-table `ORDER BY RAND()` but does not guarantee equal probabilities. Multiple users may receive the same article. `editUrl` URL-encodes the title. `revisionId` identifies the article revision; `analyzerRevisionId` identifies the Meta-Wiki analyzer revision used (the standalone core since 0.3.5). `activeAnalyzerRevisionId` can be newer. `needsRecheck` indicates a dump result or outdated analyzer; `false` does not guarantee currentness.

### POST `/wikipedia/ru/recheckPage`

Public article rechecks require a ticket from random article selection (`randomPageName` or `randomPage`). There is no public title-based check or token issuance endpoint. The ticket is not user authentication; scheduled maintenance still runs independently. The homepage text checker remains local to the browser.

```json
{"token":"signed_token"}
```

Use `Content-Type: application/json`. The server authenticates the token and obtains the page ID from its signed payload. No other field is required. Older clients may still send a matching `pageId` and an optional `observedRevisionId` (the revision hint is ignored). A mismatched page ID is rejected. `202` means queued, not fixed. An accepted POST without `deferred: true` wakes the webservice background worker immediately; it drains due priority-0 jobs in bounded batches using the same global maintenance lease and daily budgets as scheduled maintenance. A busy lease is retried with a bounded delay (up to about ten minutes); if that fails, the durable queue is handled by hourly/manual maintenance. `deferred: true` retains the two-hour delay and does not wake the worker. No separate scheduler is needed for immediate notifications during local HTTP testing. The worker invalidates its local stats cache after finishing a batch. The token is bound to page and edition and valid for seven days. The server checks the current published text: clean pages become `resolved`, remaining errors stay `pending`, deleted pages, redirects and nonarticles become `unavailable`. Operational failures are not clean results.

| Endpoint | Response |
|---|---|
| `/healthz` | HTTP process alive; not a DB readiness check |
| `/wikipedia/ru/readyz` | Active analyzer revision and DB readiness |
| `/wikipedia/ru/stats` | Visual statistics dashboard in browsers; JSON for clients without `Accept: text/html` |
| `/wikipedia/ru/stats.json` | Explicit JSON statistics endpoint; same snapshot and 60-second cache |
| `/wikipedia/ru/` | Routes for this edition |
| `/` | HTML for browser, JSON metadata for API clients |

Errors: `400` invalid input; `403` invalid token/origin; `404` no candidates or route; `413` oversized body; `415` JSON required; `429` rate limited; `503` unavailable, not ready or queue full. CORS allows the relevant desktop/mobile Wikipedia origins and the service origin. Public API does not accept unpublished wikitext.

## Wikipedia editions

Only `ru` is enabled by default. Routes are `/wikipedia/<language>/…`; old unscoped routes return 404. `src/wikis.cjs` explicitly registers `ru` and experimental `en`, with separate article API, domain and dump directory. All use the Meta-Wiki analyzer. `pf_ru_pages`, `pf_ru_queue`, `pf_ru_scans`, `pf_ru_state`, `pf_ru_engines` and their `pf_en_*` counterparts isolate page IDs and results. Tokens and stats caches are scoped by edition. `pf_budgets` and `pf_leases` remain shared; enabling English does not multiply quotas. The manifest must belong to the selected wiki.

Set `PAIRIFIER_LANGUAGES=ru,en` and, if needed, `PAIRIFIER_DUMPS_ROOT_EN` / `PAIRIFIER_DUMP_DATE_EN`. Scheduled initialization and bootstrap cover all enabled editions. Scan selection rotates by UTC day, maintenance by UTC hour. If the preferred edition has no new scan or completed dump, `scan auto` may use the free session for the other. Explicit `init en`, `maintain en`, `scan en`, `status en` also share budgets. English dumps and English diagnostic quality have not been validated end-to-end. The optional wiki add-on targets Russian Wikipedia; the UI language is independent.

## Scan metrics

`/wikipedia/ru/stats.json` (or `/wikipedia/ru/stats` with `Accept: application/json`) and `status ru` expose `scanMetrics` (null before a checkpoint). `cpuSeconds` includes scanner and child analyzer; `peakMemoryBytes` estimates RSS, not the whole container's exact peak; crashed child CPU may be missing. `scanDurationSeconds` measures session time, `averagePagesPerSecond` and `averageReadBytesPerSecond` are averages over it, `totalReadBytes` counts compressed XML excluding the index. `lastSession` describes the latest session. No extra DB or MediaWiki queries are required. For container monitoring see [Grafana](https://grafana.wmcloud.org/d/TJuKfnt4z/tool-dashboard).

## Resume across dump releases

Dump roots (`PAIRIFIER_DUMPS_ROOT`, `PAIRIFIER_DUMPS_ROOT_EN`) can be absolute or relative to the project directory, regardless of the shell working directory. For example, use `PAIRIFIER_DUMPS_ROOT=./tmp/real/ruwiki`. Since 0.2.5, the stored manifest uses paths relative to that root. On every scan, the pinned date and filenames are resolved from the current root; older absolute-path manifests are automatically converted under the scan lease, without changing the checkpoint, analyzer revision, results or daily allowance. This also works when a more recent dump is present. A successful legacy conversion logs `dump_paths_rebased`. Keep the original files, sizes and modification timestamps when moving/copying a dump; if `dumpstatus.json` is present, its declared checksums and sizes must match the pinned metadata. File hashes are not recomputed over the entire dump on resume. Changed files fail closed (`DUMP_CHANGED`), rather than reusing an unsafe byte offset. Only missing required files allow rollover; already processed split parts may be absent.

A pass may exceed 30 days. `cursor_json` stores the compressed offset and `lastPageId` (maximum ID of all pages in the committed group, including skipped pages); `pageIdOrdered` records observed ordering and index/XML agreement. If a pinned file disappears, the scanner selects a newer completed release of the same wiki and atomically updates the same pass manifest/cursor, preserving its ID, start, analyzer revision and totals. It skips only complete groups below the former ID, rechecks the boundary group (or the next group if the page is gone), and checks the last group if the new dump ends earlier. Old byte offsets are never applied to new files. `dump_rollover` and `firstDumpDate`, `rollovers`, `lastRollover` expose progress. Unreliable ordering triggers a safe restart of the same logical pass, preserving indexed results. If no newer dump exists, wait; changed or corrupt pinned files remain explicit errors. Leave date overrides unset for automatic rollover.

This is a cyclic traversal, not a single-date snapshot. Boundary groups may be counted twice in scan totals; stored page records remain unique. Earlier changes are handled by rechecks and subsequent passes.

## Consistency and limitations

Older article/analyzer results cannot replace newer results; an old dump cannot revive an already resolved live revision. A newer analyzer can reconsider the same article revision; unavailable tombstones are protected. Results and checkpoint commit together. Expired leases fence stale writers; the shared maintenance lease also carries a post-request cooldown across worker/job boundaries. A crashed maintenance process can retain the lease for up to ten minutes (or a longer upstream cooldown already recorded). Queue generations preserve notifications arriving during rechecks. Connections are closed after each operation or batch, not held during upstream requests, decompression or pauses.

This is a candidate index for manual review, not a complete MediaWiki syntax validator. There is no voting/exclusion or reservation mechanism. Explicit notifications initiate rechecks promptly, subject to available budgets, the global lease and API backoff; other changes are handled by hourly maintenance, stale rechecks and subsequent passes. Oversized inputs and individual analyzer failures are skipped, not treated as clean; corrupt XML or repeated failures stop a pass before advancing the checkpoint. `abandon-scan` is an explicit manual operation, not needed for normal rollover. The child process has no DB credentials and is constrained by time, V8 memory and Node file permissions. This is a guard for trusted code, not a sandbox for hostile arbitrary code.

## License and testing

Project code, browser add-on, tests and documentation: GNU Affero General Public License v3 or later, [LICENSE](LICENSE). The deployed service must provide its corresponding source, including local changes, under AGPL section 13; the linked [repository](https://github.com/petsernik/pairification) must match it. This does not relicense Wikipedia content or the downloaded script. The executable wiki script needs its own appropriate OSI-approved license; preserve third-party terms. See [sources](docs/SOURCES.md#wiki-script-license).

See [Testing](docs/TESTING.md) for autonomous, HTTP, browser and SQL tests. These are not a substitute for real analyzer, MariaDB and Toolforge verification; deployment and a full dump run require separate validation.

### Statistics dashboard

The homepage links to the formatted `/wikipedia/ru/stats` dashboard rather than raw endpoints. It includes dump coverage with the current dump release date, successful scans, failures, skipped pages, the distribution of indexed article states (`pending`, `resolved`, `unavailable`), the recheck queue, scan performance, analyzer readiness and last maintenance. UI language is independent of the selected Wikipedia edition, is saved in browser local storage, and is carried across visual pages. The header logo and title lead back to the homepage.

`dumpProgress` describes the saved compressed XML cursor of the current dump segment: `positionBytes`, `totalBytes`, `percent`, `basis` and `seeking`. It does **not** divide accumulated `compressedBytes` by the latest dump size; those accumulated bytes can include previous releases or replayed blocks. The manifest has no count of eligible, non-redirect articles, so dump coverage is measured in bytes without additional reads of the dump. Article percentages elsewhere are calculated from article counts. When seeking in a replacement dump, the percentage is unknown until the cursor is committed. A completed logical pass can include earlier releases and failed analyses.

Queue entries overlap article states. `queueDetails.pending` counts queued pending candidates, `ready` counts all due entries, and `pendingReady` counts due pending candidates. The queue percentage is `queueDetails.pending / pages.pending`; it is not a fourth slice in the status chart. The total queue can also contain resolved/unavailable entries. The dashboard shows three queue counts: total entries, entries ready for recheck, and entries awaiting their due time. The detailed breakdown remains in JSON. The new `deferredRecheckHours` field exposes the same configuration value used when scheduling a new deferred entry (currently 2 hours, set in `src/config.cjs`). The localized explanation reads this value rather than hardcoding a separate delay. A signed immediate notification removes the delay. A zero denominator is shown as unavailable, not a fabricated percentage. `generatedAt` identifies the DB snapshot (UTC). The HTML and JSON share the existing 60-second cache; refreshing the page does not bypass it. No new schema, dump scan, or Wikimedia API request is required. The last maintenance count `resolved` includes unavailable pages, and the latest maintenance may have checked zero pages.

### Skip reasons (JSON only)

The JSON statistics include `skippedDetails` to `/wikipedia/ru/stats.json` (also the JSON variant of `/stats` and the CLI `status ru`). The existing `latestScan.stats_json` and `skipped` total are retained. New checkpoints also store the breakdown in `stats_json.skippedDetails`. The seven parser reasons are mutually exclusive: `namespace` (outside namespace 0), `redirect`, `missingRevision`, `missingText`, `tooLarge`, `nonWikitext`, and `invalidMetadata`. The `unclassified` count covers old skips whose causes were not recorded (or any unknown future reason). All eight counts sum to `skipped`. Analyzer failures remain separate in `failed`. The projection is `null` if there is no pass or its skip counters are invalid. A zero reason count with positive `unclassified` does not establish that the reason never occurred in the previous scan. Counts refer to the current logical pass, including any replayed groups; they reset only when a normal new pass begins.

The skip-reason counters require no schema migration, database reset, or rescan. When updating to this archive, run `init all` for the random-selection index as described above. Stop the old scanner before replacing the files, keep the same `.env`, database and dump files, and restart the web service. A running pass continues with its saved cursor and pinned engine; legacy skips become `unclassified`. A completed pass stays completed and the usual minimum interval and dump/analyzer checks still govern new passes. The historical breakdown cannot be recovered without rereading the old dump. The skip-reason breakdown is JSON-only. No extra dump read, database query, or MediaWiki request is needed.
