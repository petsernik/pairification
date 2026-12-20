<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Deploying Pairifier on Toolforge

**English** | [Русский](TOOLFORGE.ru.md)

Platform references were checked on 21 November 2026 (Europe/Moscow); webservice job instructions were updated on 8 December 2026; see [Sources](SOURCES.md) and verify current quotas before deployment. The tool consists of a web service, hourly maintenance and a daily scan continuation. HTTP does not download dumps or execute the analyzer for visitors' text.

## 1. Prerequisites

Obtain Toolforge access and create a tool named `pairification` to use `https://pairification.toolforge.org/`. This archive does not reserve the name. Publish the source in a public Git repository. Node.js 24.x or 26.x is required. Use a version supported by your Toolforge build environment. The analyzer comes from `User:Petsernik/pairifier-core.js` on Meta-Wiki; by default articles are from Russian Wikipedia. All operational routes are scoped by wiki (`/wikipedia/ru/`). Experimental `en` can be enabled separately; scheduled jobs rotate within shared limits. Analyzer source, SHA-256, script version and API version are stored; a full pass pins the analyzer revision.

Both the tool and downloaded executable script must have suitable open-source licenses. The tool is `AGPL-3.0-or-later`; see [Sources](SOURCES.md#wiki-script-license). No Wikipedia login credentials are needed; the service never publishes edits.

```sh
ssh YOUR_UNIX_USERNAME@login.toolforge.org
become pairification
toolforge jobs quota
```

Substitute your UNIX username. Do not run the scanner or heavy Node processes on the login/bastion host; use Jobs. Short administrative commands are fine.

## 2. Configuration and ToolsDB

See `.env.example` and [README](../README.md). Toolforge injects `TOOL_TOOLSDB_USER` and `TOOL_TOOLSDB_PASSWORD`. The default database is `${TOOL_TOOLSDB_USER}__pairifier`, using the credential username (e.g. `s12345`), not the tool name. Host: `tools.db.svc.wikimedia.cloud`. `pf-init` creates missing schema without deleting existing data. To check or create a database manually, use `sql tools`, then:

```sql
SELECT SUBSTRING_INDEX(CURRENT_USER(), '@', 1) AS credential_user;
CREATE DATABASE s12345__pairifier CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
```

Substitute the actual prefix. Use `PAIRIFIER_DB_NAME` for a nondefault name. Do not append `_p` unless public read access is intentional.

Create a random signing secret of at least 32 bytes through Envvars on initial setup only:

```sh
openssl rand -hex 32 | toolforge envvars create PAIRIFIER_API_SECRET >/dev/null
```

Retain it across restarts. Replacing it invalidates old tokens. To supply an existing value use the hidden interactive prompt; do not publish the output. Never commit secrets, put them in command arguments, or include them in browser code. Visitors only receive scoped tokens.

The default URL is already correct for `pairification`. If necessary:

```sh
toolforge envvars create PAIRIFIER_PUBLIC_URL 'https://pairification.toolforge.org'
```

Do not change platform `TOOL_*` variables. Restart processes after Envvars changes. Avoid publishing `envvars list` output, as it may contain credentials. Local `.env` is ignored by Git.

## 3. Build

Publish `package-lock.json`, `Procfile`, code, tests and license alongside documentation. From the tool account:

```sh
toolforge build start https://github.com/petsernik/pairification.git
toolforge build show
toolforge jobs images
```

Wait for success and copy the exact short image name from `jobs images`; do not guess it. The Procfile defines `web`, `pf-maintain`, `pf-bootstrap`, `pf-scan`, `pf-init` and `pf-status`. Dependencies are installed during the build, not on every runtime start.

## 4. Install and update

Copy `deploy.sh` into the tool account; see `bash deploy.sh --help`.

```sh
bash deploy.sh install --image 'EXACT_IMAGE_FROM_TOOLFORGE_JOBS_IMAGES'
```

It displays quotas, runs initialization and bootstrap as jobs, confirms completion using log markers (up to 12 attempts, 5 seconds apart), registers schedules and loads a `webservice` job with `webservice: true`. If `--wait` times out or the markers cannot be confirmed, it stops before changing schedules or the webservice job. The job may still be running; inspect `toolforge jobs show` and `toolforge jobs logs`. The helper neither prints secrets nor flushes all jobs. `PAIRIFIER_MAINTAIN_OK` marks completion, not necessarily successful processing of every page; inspect failure counts.

After a new build:

```sh
bash deploy.sh update --image 'EXACT_IMAGE_FROM_TOOLFORGE_JOBS_IMAGES'
```

Only the three project job definitions are managed (`pairification-maintain`, `pairification-scan`, `webservice`). The update explicitly restarts `webservice` even if its job definition is unchanged, for example after a new build under the same `latest` tag. For changes affecting schema or checkpoint format, let the active daily portion finish first.

### One-time migration from the legacy webservice CLI

Toolforge recommends [webservice jobs](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs#Creating_webservice_jobs) instead of the deprecated standalone `toolforge webservice` interface. For a fresh install the helper already uses the new interface. If the old webservice is still running and the database and schedules have already been initialized, migrate only the web process as follows (substitute the exact short image name):

```sh
toolforge webservice stop
toolforge jobs run --webservice \
  --image 'EXACT_IMAGE_FROM_TOOLFORGE_JOBS_IMAGES' \
  --mount none --cpu 250m --mem 512Mi
```

The legacy stop command is needed only for this one-time transition. If the webservice job already exists, do not create it again. The old and new services cannot own the same public domain at the same time, so expect a brief interruption. The build service uses the `web` process from `Procfile` and the default job name `webservice`. The URL, signing secret, database, scan checkpoints and existing schedules are unchanged; no rebuild or repeat of initialization is necessary for this migration. Verify `toolforge jobs show webservice` and the health endpoints below. Subsequent deployments use only Jobs. If upgrading the application from 0.3.0 to 0.3.1, build the new release before running `deploy.sh update`; migration of an unchanged image alone does not update the application version.

| Process | Schedule | CPU | RAM | NFS |
|---|---|---:|---:|---|
| Web (`webservice`) | Continuous | 0.25 (`250m`) | 512Mi | No |
| Maintenance | `@hourly` | 0.1 | 512Mi | No |
| Scan continuation | `@daily` | 0.5 | 1Gi | `--mount=all` |

These are chosen project resources, not guaranteed quotas. Cron macros distribute start times; `@daily` is not necessarily midnight. Small progress messages go to stdout; file logging is disabled for the batch jobs to avoid persistent NFS writes. Webservice jobs use the standard platform logs and do not accept file logging options. No continuous EventStreams subscription.

## 5. Dumps and resumption

Toolforge mounts read-only `/public/dumps`; Russian Wikipedia usually resides in `/public/dumps/public/ruwiki`. If the layout changes, configure the root. For inspection, use a short one-off job with NFS mounted, e.g. `toolforge jobs run pairification-dump-inspect --image bookworm --command 'ls -ld /public/dumps/public/ruwiki' --mount all --no-filelog --wait 60` and inspect `toolforge jobs logs pairification-dump-inspect`. Do not copy a complete dump into `$TOOL_DATA_DIR` or extract it to NFS. A dated completed `dumpstatus.json` describes the multistream files and index. Do not mix aggregate and split files.

The paths stored in a scan manifest are relative to the configured dump root. Relative root settings resolve from the project directory. Relocating the installation or dump root preserves the pinned date and offset, provided the original files retain their sizes and modification timestamps. The scanner lazily migrates legacy absolute paths under its lease (`dump_paths_rebased`); no database reset is needed. It checks the pinned metadata against the current dated manifest if present, without hashing all compressed data. Previously processed split parts need not remain on disk. If a required file is missing, normal rollover applies; changed files are an error.

The scanner commits each completed stream and resumes at the saved offset. A crashed job may repeat the last uncommitted block; DB updates are idempotent. The analyzer revision and manifest are pinned. A fresh pass is allowed only after the minimum interval and when the dump or analyzer changes; no overlapping pass. If a pinned file disappears, a newer completed dump is selected and the same logical pass resumes at its saved page ID, rechecking the boundary group. No new release means wait. Corruption or changed files remain explicit errors. Do not substitute `latest` or pin an old `PAIRIFIER_DUMP_DATE` if you want automatic rollover.

| Limit | Default | Configuration |
|---|---|---|
| Interval between new full passes | 30 days | `PAIRIFIER_MIN_SCAN_DAYS` |
| Daily scan time | 64,800 s (18 hours) | `PAIRIFIER_SCAN_SECONDS` |
| Compressed XML per session | 7 GiB | `PAIRIFIER_SCAN_BYTES=7516192768` |
| Read rate | 1 MiB/s | `PAIRIFIER_READ_BYTES_PER_SECOND=1048576` |
| Analysis rate | 40 pages/s | `PAIRIFIER_SCAN_PAGES_PER_SECOND` |
| Concurrent scanners | 1 | DB lease |
| Script refresh | Once per 24 h | `PAIRIFIER_ENGINE_REFRESH_HOURS` |
| Rechecks per maintenance | 10 | `PAIRIFIER_RECHECK_LIMIT` |
| Rechecks per day | 600 | `PAIRIFIER_RECHECK_DAILY_LIMIT` |
| All API requests per day | 1200 | `PAIRIFIER_API_DAILY_LIMIT` |
| Minimum request gap | 2,000 ms | `PAIRIFIER_API_GAP_MS` |

When upgrading from 0.3.1, explicitly configured `PAIRIFIER_SCAN_SECONDS` and `PAIRIFIER_SCAN_BYTES` still override the new defaults. Update those Envvars if set, or remove the overrides to use the defaults. Wait for any active scanner to finish before deployment. The existing scan checkpoint and daily session budget are preserved.

The scan finishes at a safe group boundary; job timeout is 66,600 seconds (18 hours 30 minutes). Index/metadata and repeated groups are additional to the XML budget. Full scans may take days or weeks; candidates appear before completion. Measure `scanMetrics` (see [README](../README.md#scan-metrics)); avoid parallel reads to catch up.

## 6. Candidate freshness and corrections

New analyzer revisions must pass API and smoke tests before activation. Random selection uses an indexed key; it returns article and analyzer revisions and a signed recheck token. No reservation: two users may receive the same page. A dump result can be old. The optional wiki add-on observes a published revision; the HTML launcher queues a delayed check. The server verifies the actual published wikitext independently. Only clean results remove candidates; skipped paragraphs, closed windows and unsuccessful saves are not fixes. Input and tokens are validated, queue size is bounded, duplicate requests merge, and older results cannot overwrite newer ones. Visitors cannot execute arbitrary commands or SQL.

Explicit signed notifications wake a background worker in the webservice immediately. Deferred launcher requests still become due in two hours and use hourly maintenance. Both workers share the database maintenance lease and daily budgets; the final API cooldown (including upstream backoff, capped at 24 hours) is carried across runs. Busy wakeups retry for about ten minutes; durable queued work falls back to the hourly job. The webservice runs at most one analyzer child for rechecks. Observe webservice CPU/RSS as well as the scheduled jobs. Stale candidates and later dump passes address other edits; there is no instant coverage of all edits.

## 7. MediaWiki API and database

Sequential requests use an identifying User-Agent, minimum 2-second gaps (longer after slow requests), `maxlag=5`, `Retry-After` and bounded retries. ToolsDB stores results and checkpoints, not full article text. Connections are short-lived; no idle pool, no hot SQL storage in NFS. ToolsDB does not provide automatic offline backups; use limited external backups if independent history is needed. No mass daily NFS SQL export is planned.

## 8. Monitoring and maintenance

```sh
bash deploy.sh status
toolforge jobs logs pairification-maintain
toolforge jobs logs pairification-scan
toolforge jobs show webservice
toolforge jobs logs webservice
curl -fsS https://pairification.toolforge.org/healthz
curl -fsS https://pairification.toolforge.org/wikipedia/ru/readyz
```

Check progress, active analyzer revision, error counts and queue size. Occasional maxlag means deferred work, not a reason to remove limits. After fixing configuration a job can be restarted once:

```sh
toolforge jobs restart pairification-maintain
```

To restart the webservice job without changing its definition: `toolforge jobs restart webservice`. To follow its output: `toolforge jobs logs webservice -f`.

Do not repeatedly run scans to bypass the daily budget. Measure speed, memory and queue first; adjust one parameter at a time. Increased quotas require Toolforge's standard process. Actual operation must be checked on the platform.

### Stop

```sh
toolforge jobs delete pairification-scan
toolforge jobs delete pairification-maintain
toolforge jobs delete webservice
```

These commands preserve ToolsDB and scan data. Reinstalling recreates schedules. Database deletion is a separate deliberate operation, never performed by `deploy.sh`.
