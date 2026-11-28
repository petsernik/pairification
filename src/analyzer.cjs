// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const { fork } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

class AnalyzerError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'AnalyzerError';
        this.code = code;
    }
}

function integerOption(name, value, minimum, maximum) {
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
        throw new TypeError(`${name} must be an integer from ${minimum} to ${maximum}`);
    }
    return value;
}

/**
 * Load one immutable wiki revision in a separate, resource-limited Node process.
 * The Node permission model is a guard against accidental resource access, not
 * a security sandbox for hostile source. This wrapper does not guarantee
 * network isolation on any supported Node version. Only trusted author code belongs
 * here. No database credentials or inherited NODE_OPTIONS reach the child.
 */
async function createAnalyzer({
    source,
    revisionId,
    timeoutMs = 8000,
    maxTextBytes = 2100000,
    memoryMb = 192,
    onUsage
} = {}) {
    if (typeof source !== 'string' || source.length === 0 ||
            Buffer.byteLength(source, 'utf8') > 2000000) {
        throw new TypeError('source must be a nonempty UTF-8 string of at most 2000000 bytes');
    }
    if (!/^[1-9][0-9]*$/.test(String(revisionId)) ||
            !Number.isSafeInteger(Number(revisionId))) {
        throw new TypeError('revisionId must be a positive, safe integer');
    }
    integerOption('timeoutMs', timeoutMs, 50, 120000);
    integerOption('maxTextBytes', maxTextBytes, 1, 10000000);
    integerOption('memoryMb', memoryMb, 32, 1024);

    if (onUsage !== undefined && typeof onUsage !== 'function') throw new TypeError('onUsage must be a function');

    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 13)) {
        throw new AnalyzerError('ANALYZER_NODE_VERSION', 'Node.js 22.13 or newer is required');
    }

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'paroficator-checker-'));
    const sourcePath = path.join(directory, 'source.cjs');
    let child;
    try {
        await fs.writeFile(sourcePath, source, { encoding: 'utf8', mode: 0o400, flag: 'wx' });
        const runner = await fs.realpath(path.join(__dirname, 'analyzer-child.cjs'));
        child = fork(runner, [sourcePath, String(maxTextBytes)], {
            cwd: directory,
            env: { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TZ: 'UTC' },
            execArgv: [
                '--permission',
                `--allow-fs-read=${runner}`,
                `--allow-fs-read=${sourcePath}`,
                `--max-old-space-size=${memoryMb}`
            ],
            stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
            serialization: 'json'
        });
    } catch (error) {
        await fs.rm(directory, { recursive: true, force: true });
        throw error;
    }

    let state = 'starting';
    let pending = null;
    let sequence = 0;
    let stderr = '';
    let closePromise;
    let finishExit;
    const exited = new Promise(resolve => { finishExit = resolve; });
    const sha256 = createHash('sha256').update(source, 'utf8').digest('hex');

    // Drain stderr continuously, but retain only a small diagnostic prefix.
    child.stderr.on('data', chunk => {
        if (stderr.length < 4096) { stderr += chunk.toString('utf8').slice(0, 4096 - stderr.length); }
    });

    function failPending(error) {
        if (!pending) { return; }
        const current = pending;
        pending = null;
        clearTimeout(current.timer);
        current.reject(error);
    }

    function terminate(error) {
        state = 'failed';
        failPending(error);
        if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); }
    }

    child.on('error', error => {
        terminate(new AnalyzerError('ANALYZER_PROCESS', String(error.message).slice(0, 512)));
        // A failed spawn emits close without exit; close is our lifecycle signal.
    });
    child.on('close', (code, signal) => {
        if (state !== 'closed') {
            state = 'failed';
            const detail = stderr.trim().slice(0, 800);
            failPending(new AnalyzerError('ANALYZER_PROCESS',
                `Analyzer exited (code ${code}, signal ${signal || 'none'})${detail ? ': ' + detail : ''}`));
        }
        finishExit();
    });
    child.on('message', message => {
        if (!pending || !message || typeof message !== 'object' || message.id !== pending.id) { return; }
        const current = pending;
        const usage = message.usage;
        if (onUsage && usage && Number.isSafeInteger(usage.cpuMicros) && usage.cpuMicros >= 0 &&
                Number.isSafeInteger(usage.peakRssBytes) && usage.peakRssBytes > 0) {
            onUsage(usage);
        }
        if (message.type === 'error') {
            const knownCodes = new Set([
                'ANALYZER_SYNTAX', 'ANALYZER_API', 'ANALYZER_RUNTIME',
                'ANALYZER_REPORT', 'ANALYZER_SMOKE', 'ANALYZER_INPUT'
            ]);
            const code = knownCodes.has(message.code) ? message.code : 'ANALYZER_RUNTIME';
            terminate(new AnalyzerError(code, String(message.message || 'Analyzer failed').slice(0, 512)));
            return;
        }
        if (message.type !== current.expected) {
            terminate(new AnalyzerError('ANALYZER_PROTOCOL', 'Unexpected analyzer response'));
            return;
        }
        pending = null;
        clearTimeout(current.timer);
        current.resolve(message);
    });

    function request(type, expected, data = {}) {
        if (pending) { return Promise.reject(new AnalyzerError('ANALYZER_BUSY', 'Only one check may be in flight')); }
        if (state === 'closed' || state === 'failed') {
            return Promise.reject(new AnalyzerError('ANALYZER_CLOSED', 'Analyzer is no longer running'));
        }
        const id = ++sequence;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                terminate(new AnalyzerError('ANALYZER_TIMEOUT', `Analyzer exceeded ${timeoutMs} ms`));
            }, timeoutMs);
            pending = { id, expected, resolve, reject, timer };
            child.send({ type, id, ...data }, error => {
                if (error) { terminate(new AnalyzerError('ANALYZER_PROCESS', String(error.message).slice(0, 512))); }
            });
        });
    }

    async function close() {
        if (closePromise) { return closePromise; }
        closePromise = (async () => {
            state = 'closed';
            failPending(new AnalyzerError('ANALYZER_CLOSED', 'Analyzer was closed'));
            if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); }
            await exited;
            await fs.rm(directory, { recursive: true, force: true });
        })();
        return closePromise;
    }

    let ready;
    try {
        ready = await request('initialize', 'ready');
        if (ready.apiVersion !== 1 || typeof ready.version !== 'string' ||
                !ready.version || ready.version.length > 160) {
            throw new AnalyzerError('ANALYZER_API', 'Invalid analyzer API metadata');
        }
        state = 'ready';
    } catch (error) {
        await close();
        throw error;
    }

    return Object.freeze({
        version: ready.version,
        apiVersion: ready.apiVersion,
        revisionId: Number(revisionId),
        sha256,
        async check(text) {
            if (typeof text !== 'string') { throw new TypeError('wikitext must be a string'); }
            if (Buffer.byteLength(text, 'utf8') > maxTextBytes) {
                throw new AnalyzerError('ANALYZER_INPUT', `wikitext exceeds ${maxTextBytes} UTF-8 bytes`);
            }
            const reply = await request('check', 'result', { text });
            const report = reply.report;
            if (!report || typeof report.balanced !== 'boolean' ||
                    !Number.isSafeInteger(report.issueCount) || report.issueCount < 0 ||
                    report.balanced !== (report.issueCount === 0) ||
                    !Array.isArray(report.errors) || report.errors.length > 32 ||
                    !Array.isArray(report.lines) || report.lines.length > 32) {
                terminate(new AnalyzerError('ANALYZER_PROTOCOL', 'Invalid compact analyzer report'));
                throw new AnalyzerError('ANALYZER_PROTOCOL', 'Invalid compact analyzer report');
            }
            return report;
        },
        close
    });
}

module.exports = { createAnalyzer, AnalyzerError };
