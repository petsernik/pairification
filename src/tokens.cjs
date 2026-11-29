// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
const {createHmac,timingSafeEqual}=require('node:crypto');

function signToken(pageId,revisionId,secret,ttlSeconds,now=Date.now(),language='ru') {
    const payload=`${pageId}.${revisionId}.${Math.floor(now/1000)+ttlSeconds}`;
    const signature=createHmac('sha256',secret).update(`pairifier:${language}:${payload}`).digest('base64url');
    return `${payload}.${signature}`;
}

// Authenticate the complete payload before exposing any of its claims.
function verifyTokenClaims(token,secret,now=Date.now(),language='ru') {
    if(typeof token!=='string' || token.length>256) return null;
    const match=/^([1-9]\d{0,15})\.([1-9]\d{0,15})\.([1-9]\d{0,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if(!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[2])) || Number(match[3])<=Math.floor(now/1000)) return null;
    const payload=`${match[1]}.${match[2]}.${match[3]}`;
    const expected=createHmac('sha256',secret).update(`pairifier:${language}:${payload}`).digest();
    const supplied=Buffer.from(match[4],'base64url');
    if(supplied.length!==expected.length || !timingSafeEqual(supplied,expected)) return null;
    return {pageId:Number(match[1]),revisionId:Number(match[2]),expiresAt:Number(match[3])};
}
// Retain the old helper for clients/tests which also know the expected page.
function verifyToken(token,pageId,secret,now=Date.now(),language='ru') {
    const claims=verifyTokenClaims(token,secret,now,language);
    return claims && claims.pageId===pageId ? claims : null;
}
module.exports={signToken,verifyToken,verifyTokenClaims};
