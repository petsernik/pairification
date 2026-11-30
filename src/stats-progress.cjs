// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// The byte cursor describes the pinned dump, not cumulative bytes read across
// rollovers. The dump manifest has no count of eligible namespace-0 articles.
// Do not read the XML or index again just to display a progress percentage.
function dumpProgress(scan) {
    if (!scan) return null;
    try {
        const manifest = typeof scan.manifest === 'string' ? JSON.parse(scan.manifest) : scan.manifest;
        const cursor = typeof scan.cursor_json === 'string' ? JSON.parse(scan.cursor_json) : scan.cursor_json;
        const files = manifest?.files;
        if (!Array.isArray(files) || !files.length || !cursor) return null;
        const sizes = files.map(f => f.dataSize);
        if (sizes.some(s => !Number.isSafeInteger(s) || s <= 0)) return null;
        const totalBytes = sizes.reduce((a, b) => a + b, 0);
        if (!Number.isSafeInteger(totalBytes)) return null;
        const {fileIndex, offset, seekPageId} = cursor;
        if (!Number.isSafeInteger(fileIndex) || fileIndex < 0 || fileIndex > sizes.length ||
            !Number.isSafeInteger(offset) || offset < 0 ||
            (fileIndex === sizes.length ? offset !== 0 : offset >= sizes[fileIndex])) return null;
        if (seekPageId) return {totalBytes, positionBytes:null, percent:null, basis:'compressed_xml_bytes', seeking:true};
        const positionBytes = sizes.slice(0,fileIndex).reduce((a,b)=>a+b,0)+offset;
        return {totalBytes,positionBytes,percent:positionBytes/totalBytes*100,basis:'compressed_xml_bytes',seeking:false};
    } catch { return null; }
}
module.exports = {dumpProgress};
