// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const path = require('node:path');
const { wikipedia, enabledLanguages } = require('./wikis.cjs');

// Shared by queue scheduling and the public explanation of the delay.
const DEFERRED_RECHECK_HOURS = 2;

function invalidSetting(name, message) {
    return Object.assign(new Error(message), {code:`INVALID_${name}`});
}

function integer(env, name, fallback, min, max) {
    const value = env[name] === undefined ? fallback : Number(env[name]);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw invalidSetting(name, `${name} must be an integer in [${min}, ${max}]`);
    }
    return value;
}

function loadConfig(env = process.env, language = 'ru') {
    const languages = enabledLanguages(env);
    if (!languages.includes(language)) throw new Error(`Wikipedia ${language} is not enabled`);
    const wiki = wikipedia(language);
    const suffix = language === 'ru' ? '' : `_${language.toUpperCase()}`;
    const user = env.TOOL_TOOLSDB_USER || '';
    const database = env.PAIRIFIER_DB_NAME || (user ? `${user}__pairifier` : '');
    if (database && !/^[a-zA-Z0-9_]{1,64}$/.test(database)) {
        throw invalidSetting('PAIRIFIER_DB_NAME', 'Invalid PAIRIFIER_DB_NAME');
    }
    const publicUrl = new URL(env.PAIRIFIER_PUBLIC_URL || 'https://pairification.toolforge.org');
    if (publicUrl.protocol !== 'https:' && publicUrl.hostname !== 'localhost') {
        throw invalidSetting('PAIRIFIER_PUBLIC_URL', 'PAIRIFIER_PUBLIC_URL must use HTTPS');
    }
    const cfg = {
        db: {
            host: env.PAIRIFIER_DB_HOST || 'tools.db.svc.wikimedia.cloud',
            port: integer(env, 'PAIRIFIER_DB_PORT', 3306, 1, 65535),
            user, password: env.TOOL_TOOLSDB_PASSWORD || '', database,
            socketPath: env.PAIRIFIER_DB_SOCKET || undefined
        },
        port: integer(env, 'PORT', 8000, 1, 65535),
        publicUrl: publicUrl.origin,
        secret: env.PAIRIFIER_API_SECRET || '',
        language, languages, wikiDatabase: wiki.database,
        // enwiki does not use FlaggedRevs; its analogous explicit right is opt-in.
        accountRight: language === 'ru' ? 'autoreview' : (env.PAIRIFIER_ACCOUNT_RIGHT_EN === 'autopatrol' ? 'autopatrol' : null),
        accountRefreshDays: 7,
        wikiApi: `${wiki.origin}/w/api.php`,
        scriptApi: 'https://meta.wikimedia.org/w/api.php',
        scriptTitle: 'User:Petsernik/pairifier-core.js',
        contactUrl: 'https://meta.wikimedia.org/wiki/User:Petsernik',
        // Relative roots follow the installation, not the invoking shell.
        dumpsRoot: path.resolve(__dirname, '..', env[`PAIRIFIER_DUMPS_ROOT${suffix}`] || `/public/dumps/public/${wiki.database}`),
        dumpDate: env[`PAIRIFIER_DUMP_DATE${suffix}`] || undefined,
        scanSeconds: integer(env, 'PAIRIFIER_SCAN_SECONDS', 64800, 1, 64800),
        scanBytes: integer(env, 'PAIRIFIER_SCAN_BYTES', 7516192768, 1, 7516192768),
        scanPagesPerSecond: integer(env, 'PAIRIFIER_SCAN_PAGES_PER_SECOND', 40, 1, 50),
        readBytesPerSecond: integer(env, 'PAIRIFIER_READ_BYTES_PER_SECOND', 1048576, 1024, 2097152),
        minScanDays: integer(env, 'PAIRIFIER_MIN_SCAN_DAYS', 30, 30, 365),
        recheckLimit: integer(env, 'PAIRIFIER_RECHECK_LIMIT', 10, 1, 20),
        recheckDailyLimit: integer(env, 'PAIRIFIER_RECHECK_DAILY_LIMIT', 600, 1, 1000),
        apiDailyLimit: integer(env, 'PAIRIFIER_API_DAILY_LIMIT', 1200, 2, 2000),
        engineRefreshHours: integer(env, 'PAIRIFIER_ENGINE_REFRESH_HOURS', 24, 24, 720),
        apiGapMs: integer(env, 'PAIRIFIER_API_GAP_MS', 2000, 2000, 60000),
        maxTextBytes: integer(env, 'PAIRIFIER_MAX_TEXT_BYTES', 2100000, 1000, 2100000),
        analyzerTimeoutMs: integer(env, 'PAIRIFIER_ANALYZER_TIMEOUT_MS', 8000, 1000, 15000),
        maxQueue: 1000,
        deferredRecheckHours: DEFERRED_RECHECK_HOURS,
        tokenTtlSeconds: 7 * 86400,
        leaseSeconds: 7200
    };
    if (cfg.dumpDate && !/^20\d{6}$/.test(cfg.dumpDate)) throw invalidSetting(`PAIRIFIER_DUMP_DATE${suffix}`, 'Invalid PAIRIFIER_DUMP_DATE');
    return cfg;
}

module.exports = { loadConfig, DEFERRED_RECHECK_HOURS };
