// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const { performance } = require('node:perf_hooks');
const round = n => Math.round(n * 1000) / 1000;
const nonnegative = n => Number.isFinite(n) && n >= 0 ? n : 0;

// Metrics describe committed work, not OS I/O or the entire Kubernetes pod.
// Child CPU is cumulative for each child; keep only its largest sample and
// accumulate deltas so repeated samples and restarted analyzers do not double count.
function createScanMetrics(priorStats = {}, {
    now = () => performance.now(), cpu = () => process.cpuUsage(),
    peakRss = () => process.resourceUsage().maxRSS * 1024
} = {}) {
    const previous = priorStats.metrics || {};
    const includesUnmeasuredHistory = Boolean(previous.includesUnmeasuredHistory || (!priorStats.metrics && priorStats.compressedBytes > 0));
    const start = now(), startCpu = cpu();
    const startedAt = new Date().toISOString();
    let childCpu = 0, childPeak = 0, incomplete = false;
    let childProcesses = 0;
    function newChild() {
        childProcesses++;
        let lastCpu = 0;
        return usage => {
            const next = Math.max(lastCpu, nonnegative(usage.cpuMicros));
            childCpu += next - lastCpu;
            lastCpu = next;
            childPeak = Math.max(childPeak, nonnegative(usage.peakRssBytes));
        };
    }
    function markIncomplete() { incomplete = true; }
    function snapshot({runPages,runBytes,groups,totalReadBytes}) {
        const duration = Math.max(0, (now() - start) / 1000);
        const current = cpu();
        const parentCpu = Math.max(0, current.user - startCpu.user + current.system - startCpu.system);
        const sessionCpu = (parentCpu + childCpu) / 1e6;
        // Peaks of separate processes need not occur simultaneously. Their sum
        // is an estimate, not exact peak RSS or cgroup memory (page cache etc.).
        const parentPeak = nonnegative(peakRss());
        const sessionPeak = parentPeak + childPeak;
        const lastSession = {
            startedAt, sampledAt: new Date().toISOString(), groups,
            attemptedPages: runPages, totalReadBytes: runBytes,
            cpuSeconds: round(sessionCpu), parentCpuSeconds: round(parentCpu/1e6),
            analyzerCpuSeconds: round(childCpu/1e6), peakMemoryBytes: sessionPeak,
            parentPeakRssBytes: parentPeak, analyzerPeakRssBytes: childPeak,
            scanDurationSeconds: round(duration), childProcesses,
            averagePagesPerSecond: duration > 0 ? round(runPages / duration) : 0,
            averageReadBytesPerSecond: duration > 0 ? round(runBytes / duration) : 0,
            incompleteAnalyzerUsage: incomplete
        };
        const totalSeconds = nonnegative(previous.scanDurationSeconds) + duration;
        const measuredBytes = nonnegative(previous.measuredReadBytes) + runBytes;
        const attemptedPages = nonnegative(previous.attemptedPages) + runPages;
        return {
            cpuSeconds: round(nonnegative(previous.cpuSeconds) + sessionCpu),
            peakMemoryBytes: Math.max(nonnegative(previous.peakMemoryBytes), sessionPeak),
            scanDurationSeconds: round(totalSeconds), attemptedPages,
            totalReadBytes, measuredReadBytes: measuredBytes,
            averagePagesPerSecond: totalSeconds > 0 ? round(attemptedPages / totalSeconds) : 0,
            averageReadBytesPerSecond: totalSeconds > 0 ? round(measuredBytes / totalSeconds) : 0,
            sessions: nonnegative(previous.sessions) + 1,
            incompleteAnalyzerUsage: Boolean(previous.incompleteAnalyzerUsage || incomplete),
            includesUnmeasuredHistory,
            lastSession
        };
    }
    return {newChild,markIncomplete,snapshot};
}
module.exports = { createScanMetrics };
