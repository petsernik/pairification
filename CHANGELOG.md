<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Release history

Version 0.3.6 awards one credit per resolved period of pairing issues. Existing credits are preserved. The web service, maintenance and scanner apply the database migration automatically before they start.

Version 0.3.5 loads the standalone Pairifier core from Meta-Wiki.

Version 0.3.4 raises the daily budgets to 600 article rechecks and 1200 MediaWiki API requests.

Version 0.3.3 raises the daily limit of authenticated page checks from 20 to 75 per account per wiki edition.

Version 0.3.2 raises the daily scan session limits to 18 hours and 7 GiB of compressed XML, with an 18-hour-30-minute job timeout. CPU, memory, analysis and read rates, daily session count and the interval between full scans are unchanged. The random-article launcher adds optional minimum and maximum issue counts and keeps the common footer at the bottom of the viewport on short pages.

Version 0.3.1 migrates webservice deployment to the Toolforge Jobs Framework, uses Kubernetes CPU quantities for the webservice, and retries log retrieval before confirming initialization. Version 0.3.0 introduced live text checking, persistent editor settings and session drafts.

Version 0.2.9 adds verified wiki accounts, authenticated correction checks, an opt-in leaderboard and source line numbers. See [Accounts and correction credits](docs/ACCOUNTS.md).
