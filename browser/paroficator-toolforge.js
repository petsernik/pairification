// SPDX-License-Identifier: AGPL-3.0-or-later
/*
 * Дополнение Toolforge к Скрипту-Парофикатору. Версия 1.0.2.
 * Исходный pairifier.js и его API изменять не требуется.
 *
 * После публикации этого файла, например, на странице
 * [[Участник:Petsernik/paroficator-toolforge.js]] добавьте в common.js:
 * mw.loader.load('https://meta.wikimedia.org/w/index.php?title=User:Petsernik/pairifier.js&action=raw&ctype=text/javascript');
 * importScript('Участник:Petsernik/paroficator-toolforge.js');
 *
 * Выдаёт статью по нажатию ссылки в «Инструментах». Текст не изменяет,
 * Открывает статью с параметром edit-with-pairifier; запуск выполняет сам Pairifier.
 * Только после наблюдения новой опубликованной ревизии ставит страницу
 * в очередь серверной перепроверки. Никакого «исправлено» от клиента нет.
 */
(function (root, mw) {
    'use strict';

    if (!mw || root.petsernikParoficatorToolforgeLoaded ||
            root.location.origin !== 'https://ru.wikipedia.org') { return; }
    root.petsernikParoficatorToolforgeLoaded = true;

    // Localize the optional wiki add-on independently of the tool's UI language.
    const english = /^en(?:$|[-_])/i.test(String(mw.config.get('wgUserLanguage') || 'ru'));
    const msg = (ru, en) => english ? en : ru;

    const BASE = 'https://pairification.toolforge.org';
    const WIKI_ORIGIN = 'https://ru.wikipedia.org';
    const API_PATH = '/wikipedia/ru';
    const STORAGE_KEY = 'petsernik.paroficator.toolforge.assignments.v2.ru';
    const MAX_ASSIGNMENTS = 20;
    const ASSIGNMENT_TTL = 7 * 24 * 60 * 60 * 1000;
    const RETRY_DELAY = 5 * 60 * 1000;
    const MAX_ATTEMPTS = 6;
    let storageWorks = true;
    let memoryAssignments = [];
    let navigating = false;
    let rechecking = false;

    function positiveId(value) {
        if (typeof value !== 'number' &&
                !(typeof value === 'string' && /^[1-9][0-9]*$/.test(value))) { return null; }
        const number = Number(value);
        return Number.isSafeInteger(number) && number > 0 ? number : null;
    }

    function normalizedAssignment(value, now) {
        if (!value || typeof value !== 'object') { return null; }
        const pageId = positiveId(value.pageId);
        const baseRevisionId = positiveId(value.baseRevisionId);
        if (!pageId || !baseRevisionId || typeof value.token !== 'string' ||
                value.token.length < 16 || value.token.length > 2048 ||
                !/^[A-Za-z0-9._~-]+$/.test(value.token) ||
                !Number.isFinite(value.assignedAt) || value.assignedAt > now + 60000 ||
                now - value.assignedAt > ASSIGNMENT_TTL) { return null; }
        return {
            pageId,
            baseRevisionId,
            token: value.token,
            assignedAt: value.assignedAt,
            lastAttemptAt: Number.isFinite(value.lastAttemptAt) ? value.lastAttemptAt : 0,
            attempts: Number.isInteger(value.attempts) && value.attempts >= 0
                ? Math.min(value.attempts, MAX_ATTEMPTS) : 0
        };
    }

    function writeAssignments(assignments) {
        memoryAssignments = assignments.slice(-MAX_ASSIGNMENTS);
        if (!storageWorks) { return false; }
        try {
            root.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(memoryAssignments));
            return true;
        } catch (error) {
            storageWorks = false;
            return false;
        }
    }

    function readAssignments() {
        let values = memoryAssignments;
        if (storageWorks) {
            try {
                const raw = root.sessionStorage.getItem(STORAGE_KEY);
                if (raw) {
                    try { values = JSON.parse(raw); } catch (error) { values = []; }
                } else { values = []; }
            } catch (error) { storageWorks = false; }
        }
        const now = Date.now();
        const assignments = (Array.isArray(values) ? values : [])
            .map(value => normalizedAssignment(value, now)).filter(Boolean).slice(-MAX_ASSIGNMENTS);
        writeAssignments(assignments);
        return assignments;
    }

    async function request(path, options) {
        const controller = new AbortController();
        const timer = root.setTimeout(() => controller.abort(), 15000);
        try {
            return await root.fetch(BASE + path, {
                credentials: 'omit',
                cache: 'no-store',
                referrerPolicy: 'no-referrer',
                ...options,
                signal: controller.signal
            });
        } finally { root.clearTimeout(timer); }
    }

    function requestMessage(status) {
        if (status === 404) {
            return msg("Сейчас в очереди нет доступных статей. Попробуйте позже: база обновляется постепенно.", "No articles are available yet. Try again later: the database is updated gradually.");
        }
        if (status === 503) {
            return msg("Сервис Парофикатора пока не готов или временно недоступен. Попробуйте позже.", "The Pairifier service is not ready or is temporarily unavailable. Try again later.");
        }
        if (status === 429) {
            return msg("Достигнут лимит запросов Парофикатора. Подождите несколько минут.", "The Pairifier request limit has been reached. Wait a few minutes.");
        }
        return msg("Не удалось получить статью для парофикации. Повторите попытку позже.", "Could not obtain an article for pairing review. Try again later.");
    }

    function makeEditUrl(title) {
        // Never navigate to an untrusted editUrl returned by the API.
        if (!title.trim() || title === '.' || title === '..') { throw new Error(msg("Некорректное название статьи.", "Invalid article title.")); }
        return WIKI_ORIGIN + '/wiki/' + encodeURIComponent(title.replace(/ /g, '_')) + '?edit-with-pairifier';
    }

    function offerWithoutStorage(url) {
        const message = root.document.createElement('span');
        message.appendChild(root.document.createTextNode(
            msg("Временное хранилище браузера недоступно: автоматическое сообщение о новой ревизии не сохранится. ", "Browser session storage is unavailable: automatic revision notification will not survive navigation. ")));
        const link = root.document.createElement('a');
        link.href = url;
        link.textContent = msg("Открыть статью для парофикации", "Open article for pairing review");
        message.appendChild(link);
        mw.notify(message, { type: 'warn', autoHide: false });
    }

    async function nextPage(event) {
        if (event) { event.preventDefault(); }
        if (navigating) { return; }
        navigating = true;
        try {
            const response = await request(API_PATH + '/randomPageName', { method: 'GET' });
            if (!response.ok) { throw new Error(requestMessage(response.status)); }
            const data = await response.json();
            if (!data || typeof data !== 'object') {
                throw new Error(msg("Сервис Парофикатора вернул неполный ответ. Статья не открыта.", "The Pairifier service returned an incomplete response. The article was not opened."));
            }
            const assignment = normalizedAssignment({
                pageId: data.pageId,
                baseRevisionId: data.revisionId,
                token: data.token,
                assignedAt: Date.now(),
                attempts: 0,
                lastAttemptAt: 0
            }, Date.now());
            if (!assignment || typeof data.title !== 'string') {
                throw new Error(msg("Сервис Парофикатора вернул неполный ответ. Статья не открыта.", "The Pairifier service returned an incomplete response. The article was not opened."));
            }
            const assignments = readAssignments().filter(item => item.pageId !== assignment.pageId);
            const saved = writeAssignments(assignments.concat(assignment));
            const url = makeEditUrl(data.title);
            if (saved) { root.location.assign(url); }
            else { offerWithoutStorage(url); }
        } catch (error) {
            const message = error.name === 'AbortError'
                ? msg("Сервис Парофикатора не ответил за 15 секунд. Попробуйте позже.", "The Pairifier service did not respond within 15 seconds. Try again later.")
                : error.message || msg("Не удалось связаться с сервисом Парофикатора.", "Could not reach the Pairifier service.");
            mw.notify(message, { type: 'warn', tag: 'paroficator-toolforge-next' });
        } finally { navigating = false; }
    }

    function publishedPage(confirmedPostEdit) {
        const url = new URL(root.location.href);
        // An old revision or a diff must never be mistaken for a newly saved page.
        if (url.searchParams.has('oldid') || url.searchParams.has('diff') ||
                mw.config.get('wgIsArticle') === false) { return null; }
        if (!confirmedPostEdit && (mw.config.get('wgAction') !== 'view' ||
                (url.searchParams.has('action') && url.searchParams.get('action') !== 'view') ||
                url.searchParams.has('veaction') || root.document.getElementById('wpTextbox1'))) {
            return null;
        }
        const pageId = positiveId(mw.config.get('wgArticleId'));
        const revisionId = positiveId(mw.config.get('wgRevisionId'));
        const currentRevisionId = positiveId(mw.config.get('wgCurRevisionId'));
        if (!pageId || !revisionId || revisionId !== currentRevisionId) { return null; }
        return { pageId, revisionId };
    }

    async function recheckPublishedPage(confirmedPostEdit) {
        if (rechecking) { return; }
        const page = publishedPage(confirmedPostEdit);
        if (!page) { return; }
        const assignments = readAssignments();
        const assignment = assignments.find(item => item.pageId === page.pageId &&
            page.revisionId > item.baseRevisionId && item.attempts < MAX_ATTEMPTS &&
            Date.now() - item.lastAttemptAt >= RETRY_DELAY);
        if (!assignment) { return; }
        rechecking = true;
        assignment.attempts += 1;
        assignment.lastAttemptAt = Date.now();
        if (!writeAssignments(assignments)) {
            rechecking = false;
            mw.notify(msg("Временное хранилище браузера недоступно. Автоматическое уведомление Парофикатора о новой ревизии не отправлено.", "Browser session storage is unavailable. The automatic revision notification was not sent."),
            { type: 'warn', tag: 'paroficator-toolforge-recheck' });
            return;
        }
        try {
            const response = await request(API_PATH + '/recheckPage', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pageId: assignment.pageId,
                    token: assignment.token,
                    observedRevisionId: page.revisionId
                })
            });
            if (response.status !== 202) {
                throw new Error(response.status === 429
                    ? msg("Сервис временно ограничил запросы.", "The service is temporarily rate limiting requests.") : msg("Сервис не принял запрос.", "The service did not accept the request."));
            }
            writeAssignments(readAssignments().filter(item =>
                item.pageId !== assignment.pageId || item.token !== assignment.token));
            mw.notify(msg("Статья поставлена в очередь перепроверки Парофикатора. База обновится после серверной проверки опубликованного текста.", "The article is queued for rechecking. The database will update after the server checks the published text."),
            { tag: 'paroficator-toolforge-recheck' });
        } catch (error) {
            // Keep the assignment. A later page load may retry, never a busy loop.
            const retryMessage = assignment.attempts < MAX_ATTEMPTS
                ? msg("Он сохранён для следующего просмотра этой статьи; повторная попытка возможна через пять минут.", "The request is retained for the next view of this article; a retry is possible in five minutes.")
                : msg("Лимит автоматических повторов исчерпан. Сервер проверит статью при следующей выдаче или обновлении базы.", "Automatic retries are exhausted. The server will recheck the article during routine maintenance or a database update.");
            mw.notify(msg("Запрос на перепроверку Парофикатора пока не доставлен. ", "The Pairifier recheck request has not been delivered yet. ") + retryMessage,
            { type: 'warn', tag: 'paroficator-toolforge-recheck' });
        } finally { rechecking = false; }
    }

    function initialize() {
        readAssignments();
        const link = mw.util.addPortletLink('p-tb', BASE + '/',
            msg("Случайная статья для парофикации", "Random article for pairing review"), 't-paroficator-random',
            msg("Открыть статью из очереди Парофикатора в редакторе викитекста", "Open an article from the Pairifier queue in the wikitext editor"));
        if (link) { link.addEventListener('click', nextPage); }
        // The documented hook fires only after a successful save. MediaWiki must
        // update wgRevisionId/wgCurRevisionId before firing it. No parser/UI events
        // (balanced, skipped, summary completed) are used as save confirmation.
        mw.hook('postEdit').add(() => { recheckPublishedPage(true); });
        recheckPublishedPage(false);
    }

    Promise.resolve(mw.loader.using('mediawiki.util')).then(() => {
        if (root.document.readyState === 'loading') {
            root.document.addEventListener('DOMContentLoaded', initialize, { once: true });
        } else { initialize(); }
    }).catch(() => {
        mw.notify(msg("Не удалось подключить дополнение Toolforge к Парофикатору.", "Could not initialize the Toolforge add-on for Pairifier."), { type: 'warn' });
    });
}(window, window.mw));
