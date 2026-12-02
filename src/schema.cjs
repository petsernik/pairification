// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const { tablesFor } = require('./wikis.cjs');
function schemaFor(language = 'ru') {
const t = tablesFor(language);
return [
`CREATE TABLE IF NOT EXISTS ${t.state} (
 state_key VARCHAR(64) NOT NULL PRIMARY KEY, value MEDIUMTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS ${t.engines} (
 revision_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
 version VARCHAR(128) NOT NULL, api_version INT NOT NULL, sha256 CHAR(64) NOT NULL,
 source MEDIUMTEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS ${t.pages} (
 page_id BIGINT UNSIGNED NOT NULL PRIMARY KEY, title VARCHAR(512) NOT NULL,
 page_revision_id BIGINT UNSIGNED NOT NULL, engine_revision_id BIGINT UNSIGNED NOT NULL,
 status ENUM('pending','resolved','unavailable') NOT NULL,
 issue_count INT UNSIGNED NOT NULL, issue_lines TEXT NOT NULL,
 origin ENUM('dump','live') NOT NULL, checked_at DATETIME NOT NULL,
 live_checked_at DATETIME NULL, last_requested_at DATETIME NULL,
 random_key DOUBLE NOT NULL,
 KEY random_candidate (status, random_key),
 KEY recheck_order (status, checked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
// Idempotent migration for existing installations: no rows are rewritten by the application.
`ALTER TABLE ${t.pages} ADD INDEX IF NOT EXISTS random_candidate_issues (status, random_key, issue_count)`,
`CREATE TABLE IF NOT EXISTS ${t.queue} (
 page_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
 priority TINYINT NOT NULL DEFAULT 1, attempts INT UNSIGNED NOT NULL DEFAULT 0,
 generation INT UNSIGNED NOT NULL DEFAULT 1,
 due_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 KEY queue_order (due_at, priority)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS ${t.scans} (
 scan_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 dump_date CHAR(8) NOT NULL, identity CHAR(64) NOT NULL, manifest MEDIUMTEXT NOT NULL,
 engine_revision_id BIGINT UNSIGNED NOT NULL, cursor_json TEXT NOT NULL,
 status ENUM('running','completed','abandoned') NOT NULL,
 stats_json TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 finished_at DATETIME NULL, KEY scan_state(status, scan_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
// Public wiki identities, not passwords. Only hashes of bearer credentials are stored.
`CREATE TABLE IF NOT EXISTS pf_${language}_eligible_users (
 user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
 username VARCHAR(255) COLLATE utf8mb4_bin NOT NULL, UNIQUE KEY username_key(username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS pf_${language}_accounts (
 user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
 username VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
 token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 generation INT UNSIGNED NOT NULL DEFAULT 1,
 visible TINYINT NOT NULL DEFAULT 0, warnings TINYINT UNSIGNED NOT NULL DEFAULT 0,
 banned TINYINT NOT NULL DEFAULT 0, last_violation_page BIGINT UNSIGNED NULL,
 last_violation_revision BIGINT UNSIGNED NULL, last_violation_request CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL, last_violation_at DATETIME NULL,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE KEY token_key(token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS pf_${language}_registration (
 secret_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL, username VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
 phrase VARCHAR(255) NOT NULL, generation INT UNSIGNED NOT NULL,
 created_at DATETIME NOT NULL, expires_at DATETIME NOT NULL,
 KEY expires_key(expires_at), KEY user_key(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS pf_${language}_credits (
 page_id BIGINT UNSIGNED NOT NULL PRIMARY KEY, user_id BIGINT UNSIGNED NULL,
 revision_id BIGINT UNSIGNED NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 KEY credit_user(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`ALTER TABLE ${t.pages} ADD INDEX IF NOT EXISTS account_title(title)`,
// Idempotent: old resolved articles have unknown authorship.
`INSERT IGNORE INTO pf_${language}_credits(page_id,user_id,revision_id)
 SELECT page_id,NULL,page_revision_id FROM ${t.pages} WHERE status='resolved'`,
`CREATE TABLE IF NOT EXISTS pf_leases (
 lease_name VARCHAR(64) NOT NULL PRIMARY KEY, owner CHAR(36) NOT NULL,
 expires_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS pf_budgets (
 budget_name VARCHAR(64) NOT NULL, period CHAR(10) NOT NULL,
 used BIGINT UNSIGNED NOT NULL DEFAULT 0,
 PRIMARY KEY (budget_name, period)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];
}
module.exports = schemaFor;
