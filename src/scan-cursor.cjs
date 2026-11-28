// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

function rolloverCursor(previous) {
    // If interrupted before the first replacement block, retain its original
    // target across another rollover. Untrusted/legacy order means full replay.
    const candidate = previous.seekPageId || (previous.pageIdOrdered === true ? previous.lastPageId : 0);
    const seekPageId = Number.isSafeInteger(candidate) && candidate > 0 ? candidate : 0;
    return {fileIndex:0,offset:0,lastPageId:0,pageIdOrdered:true,...(seekPageId?{seekPageId}:{})};
}

function checkpointAfterGroup(previous,group) {
    const previousId=previous.lastPageId || 0;
    const pageIdOrdered=(previous.pageIdOrdered ?? (previous.fileIndex===0 && previous.offset===0)) && group.indexMatches && group.minPageId>previousId;
    return {...group.cursor,lastPageId:Math.max(previousId,group.maxPageId),pageIdOrdered:!!pageIdOrdered};
}

function createPageIdSeek(target) {
    let active=target || 0;
    let prefixMax=0;
    return {
        // Only skip whole index groups strictly below the previous watermark.
        // If that ID was deleted, the first following group is enough. If the
        // entire new dump is shorter, replay its final group and finish.
        skip(group,isFinal) {
            if(!active) return false;
            if(group.minPageId<=prefixMax) {
                const error=new Error('Replacement index is not ordered by page ID; restart the pass from the beginning');
                error.code='UNORDERED_ROLLOVER_INDEX';
                throw error;
            }
            prefixMax=group.maxPageId;
            if(group.maxPageId<active && !isFinal) return true;
            active=0;
            return false;
        }
    };
}
module.exports={rolloverCursor,checkpointAfterGroup,createPageIdSeek};
