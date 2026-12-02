<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Project tests

**English** | [Русский](TESTING.ru.md)

## Ordinary tests without a network or database

Use Node.js 24.x or 26.x in the local checkout:

```sh
npm ci
npm test
```

Connection and transaction tests use a mock MariaDB connector in the test process only. They check closure after success/errors, rollback and preservation of the original error, disposal of failed connections and failure before network access when configuration is missing. Real MariaDB integration tests are skipped unless explicitly configured. The optional real analyzer test also requires `PAIRIFIER_REAL_SOURCE` pointing to the downloaded script; it is not part of the archive. Skipped tests do not count as real-world verification.

## Integration tests with a disposable MariaDB instance

Use your own separate temporary server, private datadir and UNIX socket. Never point tests at Toolforge, production or another user's socket. `--skip-networking` avoids exposing a TCP port. Set up a disposable user with permission to create test databases:

```sql
CREATE USER 'pf_test'@'localhost' IDENTIFIED BY 'local-integration-only';
GRANT ALL PRIVILEGES ON `pf\_test\_\_%`.* TO 'pf_test'@'localhost';
```

These credentials are for local tests only. Restrict access to the datadir/socket. The test creates `pf_test__integration_PID_TIMESTAMP` and removes only its own database.

```sh
PF_TEST_MARIADB_SOCKET=/absolute/private/test/mariadb.sock \
PF_TEST_MARIADB_ALLOW_DDL=yes \
node --test test/db.integration.test.cjs
```

`test/dump-paths.test.cjs` tests portable manifests, project relocation, legacy absolute paths (including Windows paths), and refusal of changed or unsafe files without needing MariaDB or compression dependencies. `test/jobs.test.cjs` also verifies resuming a real small multistream fixture at its saved offset after moving the root.

The suite covers DDL, batch UPSERT, prevention of stale dump overwrites, analyzer changes with unchanged text, tombstones, queue generations, lease ownership and expiration, atomic checkpoints/results, concurrent budgets and queue bounds. Normally test databases are deleted at completion. If interrupted, remaining `pf_test__integration_` names belong to the disposable environment. Stop the temporary server and remove its datadir after testing; do not delete working databases.

## SQL verification without a listening server

If even UNIX sockets are blocked, offline bootstrap can check DDL and part of SQL semantics, not connector or concurrency behavior.

1. Initialize a disposable datadir with `mariadb-install-db`.
2. Generate SQL:

```sh
node test/db-bootstrap.cjs > /absolute/private/test/bootstrap.sql
```

3. Run the server binary against only that datadir:

```sh
mariadbd --no-defaults --bootstrap \
  --datadir=/absolute/private/test/data \
  --skip-networking --innodb-buffer-pool-size=64M \
  < /absolute/private/test/bootstrap.sql
```

For an extracted MariaDB distribution supply `--basedir` if needed. The generator uses actual schema and batch-write SQL. CHECK/NOT NULL constraints flag mismatches in table creation, Unicode, batch writes, live timestamps, rollback, queue generations and sequential budgets. This mode has no concurrent connections. Actual connector and Toolforge verification remain separate.

## Web interface

`node --test test/server.test.cjs test/checker.test.cjs` verifies HTML and JSON, both UI languages, assets, Worker behavior and no text submission. Open `/?ui=ru` and `/?ui=en` in a browser; switch languages after checking a text and confirm text and highlights remain. Test long text, scrollbar, viewport resizing, dark mode and narrow mobile widths. Browser-model tests are not a substitute for visual verification.

With automatic rechecking off, check several paragraphs, edit only one, and verify the others keep their colors immediately and after the next explicit check. The edited paragraph must remain uncolored while idle, after undo, and after toggling matched pairs; none of these actions may start a check. Split and merge paragraphs using blank lines, insert text before existing paragraphs, and type rapidly to verify stale responses cannot replace the current highlights. The optional `PAIRIFIER_REAL_SOURCE` test compares the incremental results with the full report from the supplied Pairifier source.

Enable automatic rechecking with the default 500 ms delay. Make two edits less than 500 ms apart and confirm that the result updates after the second edit. Set the delay to 0 ms and edit again to check the immediate update. With a longer delay, edit the text and turn off automatic rechecking before the delay expires. The edited paragraph should stay uncolored until you select “Check text”.

Paste a long draft, select text near the end, open Statistics and return to the homepage in the same tab. Confirm that the text, selection and scroll position are restored. On the account page switch “Stay signed in after closing the tab” on and off and verify that the draft stays exclusively in `sessionStorage`. Clear the editor, reload and confirm that it is empty.

## Immediate rechecks

`node --test test/immediate-rechecks.test.cjs test/server.test.cjs test/wiki.test.cjs` covers coalesced wakeups, signed immediate versus deferred POST, bounded lock retries, priority filtering and global cooldown. For a local smoke test, run the webservice, obtain a token with `randomPageName`, and send a normal `recheckPage` POST. Expect HTTP 202 before the background result and `immediate_maintenance_finished` in the server console; no manual maintain command is required for that immediate request. Real concurrent DB integration is opt-in as above.

### Minimum issue count

`node --test test/random-filter.test.cjs test/server.test.cjs` checks both endpoints, the inclusive minimum, query validation, empty selections, language switching and the non-destructive index migration with mocked connections. The optional MariaDB integration test also verifies the real index migration and selection.
