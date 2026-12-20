<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Official sources and limits of verification

**English** | [Русский](SOURCES.ru.md)

References were checked on 21 November 2026 (Europe/Moscow). These primary sources are not a guarantee that platform rules remain unchanged. Check your actual quota with `toolforge jobs quota` before deployment.

## Toolforge

| Source | Relevant information |
|---|---|
| [Rules](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Rules) | Wikimedia purpose, OSI-approved licensing, heavy/noninteractive work away from bastion, no direct arbitrary visitor shell/SQL access |
| [Running jobs](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs) | Jobs, images, Procfile, cron, mounts, timeout, `--no-filelog`, logs, actual quotas; recommended schedule macros distribute start times |
| [Building container images](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Building_container_images) | Public Git source, Node.js, Procfile, webservice and jobs, mounts, `TOOL_DATA_DIR` |
| [Node.js](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Node.js) | `PORT`, typically 8000 for Kubernetes |
| [Web](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Web) | Webservice and standard resources; numerical quotas differ from Jobs documentation |
| [Kubernetes](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Kubernetes) | Limited ephemeral container disk; `/tmp` disappears after container exit |
| [Shared storage](https://wikitech.wikimedia.org/wiki/Help:Shared_storage) | Read-only `/public/dumps`, shared NFS constraints, avoid hot DB/log storage and large intermediates on NFS |
| [Managing and sharing files](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Managing_and_sharing_files) | Storage selection and use of dumps without a complete copy |
| [ToolsDB](https://wikitech.wikimedia.org/wiki/Help:Toolforge/ToolsDB) | MariaDB host, database prefix, shared limitations, Trove guidance, no offline backups |
| [Database](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Database) | `TOOL_TOOLSDB_USER` and `TOOL_TOOLSDB_PASSWORD` |
| [Connection handling policy](https://wikitech.wikimedia.org/wiki/Help:Wiki_Replicas#Connection_handling_policy) | Includes ToolsDB: do not keep unused connections or idle pools |
| [Envvars](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Envvars) | Settings and secrets injected into webservices and jobs |

## Dumps and MediaWiki API

| Source | Relevant information |
|---|---|
| [Dump monitoring](https://meta.wikimedia.org/wiki/Data_dumps/Monitoring) | `dumpstatus.json`, job status, filenames, sizes and checksums |
| [Dump format](https://meta.wikimedia.org/wiki/Data_dumps/Dump_format) | XML, independent bzip2 streams and offset index |
| [Available downloads](https://meta.wikimedia.org/wiki/Data_dumps/What%27s_available_for_download) | Content types and aggregate/split filenames |
| [ruwiki/latest directory](https://dumps.wikimedia.org/ruwiki/latest/) | Aggregate and split files can have different dates; not a reliable complete manifest |
| [Robot policy](https://wikitech.wikimedia.org/wiki/Robot_policy) | Client identification, gzip, serial requests, overload response, prefer dumps for bulk analysis |
| [API etiquette](https://www.mediawiki.org/wiki/API:Etiquette) | Contact User-Agent, sequential requests, batching and caching |
| [Maxlag](https://www.mediawiki.org/wiki/Manual:Maxlag_parameter) | `maxlag=5`, errors inside HTTP 200, pauses and `Retry-After` |
| [API rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) | Changing limits; WMCS exemptions do not remove operational constraints |
| [API revisions](https://www.mediawiki.org/wiki/API:Revisions) | `revid`, metadata, exact `slots.main` content |
| [Pairifier core on Meta-Wiki](https://meta.wikimedia.org/wiki/User:Petsernik/pairifier-core.js) | Analyzer source; exact accepted revision, API version and SHA-256 stored |

## Not official limits

- 30 days between full passes, 64,800 s and 7 GiB compressed XML per daily session, 40 pages/s, 1 MiB/s, 10 rechecks per run and 600/day are project limits. No universal allowed dump reread interval or NFS throughput was found in the checked documentation.
- Jobs documentation gives an example quota of 2 CPU / 8 GiB; Web documentation differs. Check your actual quota.
- The 25 GB figure in ToolsDB is a reason to consider another database service, not an allocation guarantee.
- The 600-second `--wait` is a client waiting limit, not the maximum duration of all jobs.
- Dump publication and scan completion dates are not guaranteed; freshness is intentionally secondary to restrained resource use.

## Wiki script license

The [Pairifier source on Meta-Wiki](https://meta.wikimedia.org/wiki/User:Petsernik/pairifier.js) explicitly declares the following copyright and license information in its source header:

```text
Copyright (c) 2026 Petsernik
SPDX-License-Identifier: AGPL-3.0-or-later OR CC-BY-SA-4.0
```

The script is available under either of the following licenses, at the recipient's option:

- [GNU Affero General Public License, version 3 or any later version (AGPL-3.0-or-later)](https://www.gnu.org/licenses/agpl-3.0.html).
- [Creative Commons Attribution-ShareAlike 4.0 International (CC-BY-SA-4.0)](https://creativecommons.org/licenses/by-sa/4.0/).

Toolforge's requirement for OSI-approved software licensing also applies to downloaded executable code. Pairification uses the Pairifier script under the AGPL-3.0-or-later option, which is an OSI-approved software license. The alternative CC-BY-SA-4.0 option is not relied upon to satisfy this requirement. The source header also states that the script is distributed on an "AS IS" basis, without warranties or conditions of any kind, and that third-party material remains subject to its applicable license terms. Those terms must be preserved. The Pairification project itself is licensed under AGPL-3.0-or-later (see [LICENSE](../LICENSE)); its license and the dual licensing of the upstream script are distinct.

## Additional resource references

- [Running jobs](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs): `--timeout` in seconds, `--cpu` and `--mem` resource requests.
- [Grafana Tool Dashboard](https://grafana.wmcloud.org/d/TJuKfnt4z/tool-dashboard): container resource monitoring.
- [T275703](https://phabricator.wikimedia.org/T275703): historical NFS throughput discussion, not a guarantee of current speed.
- [T413013](https://phabricator.wikimedia.org/T413013): long-running dump analysis experience.
- [Node.js process.resourceUsage](https://nodejs.org/api/process.html#processresourceusage): CPU microseconds and maxRSS in KiB.
