// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// This runner deliberately does not import any project configuration, database
// module, environment loader, or npm dependency. It receives only public source
// and article text. Node permissions are not a hostile-code sandbox.
const sourcePath = process.argv[2];
const maxTextBytes = Number(process.argv[3]);
let api = null;
const cpuUsage = process.cpuUsage.bind(process);
const resourceUsage = process.resourceUsage.bind(process);
function usage() {
    const cpu = cpuUsage();
    return { cpuMicros: cpu.user + cpu.system, peakRssBytes: resourceUsage().maxRSS * 1024 };
}

function failure(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function optionalIndex(value, textLength) {
    if (value === null || value === undefined) { return null; }
    if (!Number.isSafeInteger(value) || value < 0 || value > textLength) {
        throw failure('ANALYZER_REPORT', 'Invalid error offset');
    }
    return value;
}

function shortString(value, limit) {
    return typeof value === 'string' ? value.slice(0, limit) : null;
}

function summarize(report, text) {
    if (!report || typeof report !== 'object' || typeof report.balanced !== 'boolean' ||
            !Array.isArray(report.errors) || report.balanced !== (report.errors.length === 0) ||
            (report.balanced && report.error !== null) ||
            (!report.balanced && (!report.error || typeof report.error !== 'object')) ||
            !Array.isArray(report.lines)) {
        throw failure('ANALYZER_REPORT', 'Analyzer returned an inconsistent report');
    }
    const lines = [];
    for (let i = 0; i < Math.min(32, report.lines.length); i += 1) {
        const line = report.lines[i];
        if (!Number.isSafeInteger(line) || line < 1 || line > text.length + 1) {
            throw failure('ANALYZER_REPORT', 'Invalid report line number');
        }
        if (!lines.includes(line)) { lines.push(line); }
    }
    const errors = [];
    for (let i = 0; i < Math.min(32, report.errors.length); i += 1) {
        const error = report.errors[i];
        if (!error || typeof error !== 'object' || typeof error.type !== 'string' ||
                !Number.isSafeInteger(error.line) || error.line < 1 || error.line > text.length + 1 ||
                !Number.isSafeInteger(error.index) || error.index < 0 || error.index > text.length ||
                !Number.isSafeInteger(error.length) || error.length < 1 || error.length > text.length + 1) {
            throw failure('ANALYZER_REPORT', 'Invalid analyzer error record');
        }
        errors.push({
            type: error.type.slice(0, 64),
            index: error.index,
            length: error.length,
            line: error.line,
            symbol: shortString(error.symbol, 32),
            expected: Array.isArray(error.expected)
                ? error.expected.slice(0, 8).map(value => shortString(value, 32)).filter(value => value !== null)
                : [],
            openingIndex: optionalIndex(error.openingIndex, text.length),
            closingIndex: optionalIndex(error.closingIndex, text.length),
            nearIndex: optionalIndex(error.nearIndex, text.length),
            openingSymbol: shortString(error.openingSymbol, 32),
            closingSymbol: shortString(error.closingSymbol, 32)
        });
    }
    return { balanced: report.balanced, issueCount: report.errors.length, lines, errors };
}

function check(text, enforceInputLimit = true) {
    if (typeof text !== 'string' || (enforceInputLimit && Buffer.byteLength(text, 'utf8') > maxTextBytes)) {
        throw failure('ANALYZER_INPUT', 'Article exceeds the configured input limit');
    }
    const report = api.check(text);
    if (report && typeof report.then === 'function') {
        throw failure('ANALYZER_API', 'check(text) must be synchronous');
    }
    return summarize(report, text);
}

function initialize() {
    try {
        api = require(sourcePath);
    } catch (error) {
        throw failure(error instanceof SyntaxError ? 'ANALYZER_SYNTAX' : 'ANALYZER_RUNTIME',
            `Unable to load analyzer: ${String(error.message).slice(0, 300)}`);
    }
    if (!api || api.apiVersion !== 1 || typeof api.check !== 'function' ||
            typeof api.version !== 'string' || !api.version || api.version.length > 160) {
        throw failure('ANALYZER_API', 'Expected API version 1 with version and synchronous check(text)');
    }
    const smokeCases = [
        ['Текст «кавычки» и (скобки).', true],
        ['Текст «незакрытая кавычка', false],
        ['<nowiki>«(</nowiki> Текст', true]
    ];
    for (const [text, expected] of smokeCases) {
        const report = check(text, false);
        if (report.balanced !== expected) {
            throw failure('ANALYZER_SMOKE', 'Analyzer failed a required compatibility check');
        }
    }
}

process.on('message', message => {
    if (!message || !Number.isSafeInteger(message.id)) { return; }
    try {
        if (message.type === 'initialize' && api === null) {
            initialize();
            process.send({ type: 'ready', id: message.id, version: api.version, apiVersion: api.apiVersion, usage: usage() });
        } else if (message.type === 'check' && api !== null) {
            process.send({ type: 'result', id: message.id, report: check(message.text), usage: usage() });
        } else {
            throw failure('ANALYZER_API', 'Unexpected analyzer command');
        }
    } catch (error) {
        process.send({ type: 'error', id: message.id,
            code: typeof error.code === 'string' ? error.code : 'ANALYZER_RUNTIME',
            message: String(error.message || error).slice(0, 512), usage: usage() });
    }
});

process.on('disconnect', () => process.exit(0));
