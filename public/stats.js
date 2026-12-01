// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';
(function(root){
    // The renderer is shared by the server and browser. All values from the
    // database are escaped, and no inline script/style or chart library is needed.
    const words={
        en:{
            heading:'Pairification statistics', subheading:'Dump coverage, article reviews and background service activity.', russian:'Russian Wikipedia', english:'English Wikipedia',
            refresh:'Refresh', updated:'Snapshot', cache:'Cached for up to 60 seconds.', raw:'JSON data', random:'Random article ↗',
            checked:'Articles checked', pending:'Remaining to fix', resolved:'Fixed', unavailable:'Unavailable', queued:'Awaiting recheck', known:'Indexed candidates',
            scan:'Dump coverage', scanSub:'Position in the current dump release', progressNote:'Coverage is measured by compressed XML position. The dump manifest does not contain a total of eligible articles.',
            scanCountsNote:'Counts refer to the current logical pass, including any earlier dump segments. A replay can count an article again.',
            seekNote:'Waiting to locate the previous page ID in the replacement dump.', noScan:'The first scan has not started yet.', noMetrics:'No scan metrics are available yet.',
            clean:'No errors detected', issues:'Articles with errors', skipped:'Skipped pages', failed:'Analysis failures',
            candidates:'Article review status', candidateNote:'Current states of articles recorded in the database, not all Wikipedia articles. Fixed is not a lifetime count of edits.',
            queueTitle:'Recheck queue', queueNote:'The percentage covers pending articles only; the three counts include all queue entries.',
            queueDelayNote:delay=>`A new deferred entry created when opening a random article becomes due ${delay?'after '+delay:'after the configured delay'}, whether or not the article has been fixed. A notification of a saved edit removes the delay. Due entries are processed when maintenance runs, subject to the service limits.`,
            queuePending:'Pending articles queued', queueTotal:'Total in queue', readyNow:'Ready for recheck', delayed:'Awaiting recheck time',
            details:'Scan details', running:'Running pass', completed:'Completed', abandoned:'Abandoned', unknown:'Not available', notStarted:'Not started',
            scanId:'Pass ID', firstDump:'First dump release', currentDump:'Current dump release', rollovers:'Dump changes', lastRollover:'Last dump change', seekId:'Seek page ID',
            started:'Started (UTC)', finished:'Finished (UTC)', scanRevision:'Pinned analyzer revision', activeRevision:'Active analyzer revision', cursor:'Checkpoint', fileIndex:'File index', offset:'File offset', lastPageId:'Last page ID', ordered:'Ordered page IDs',
            metrics:'Scan performance', total:'Whole pass', lastSession:'Last session', duration:'Elapsed scan time', cpu:'CPU time', peak:'Estimated peak RSS', pagesRate:'Articles per second', readRate:'Average read rate', bytesRead:'Compressed XML read', measuredBytes:'Measured bytes', attempted:'Attempted articles', sessions:'Sessions', groups:'Groups', sampled:'Last sample (UTC)', children:'Analyzer processes', parentCPU:'Scanner CPU', childCPU:'Analyzer CPU', parentPeak:'Scanner peak RSS', childPeak:'Analyzer peak RSS',
            metricsNote:'CPU includes the scanner and analyzer when measured. Peak RSS is an estimate, not the exact container peak. XML bytes exclude the index.',
            incomplete:'Some analyzer usage could not be measured.', unmeasured:'The pass includes history without measurements.',
            service:'Analyzer and maintenance', readiness:'Analyzer readiness', ready:'Initialized', notReady:'Not initialized', sync:'Analyzer update', syncAt:'Last update check (UTC)', syncStatus:'Update result', version:'Analyzer version', revision:'Revision', retained:'Retained revision', checksum:'SHA-256', syncError:'Update error',
            activated:'Activated', unchanged:'Unchanged', checking:'Checking', syncFailed:'Failed', maintenance:'Last maintenance', maintChecked:'Checked', maintFailed:'Failed', maintExcluded:'Excluded from random selection', maintenanceNote:'This is the last recorded run, which may have checked no pages. The excluded count also includes unavailable pages.',
            noMaintenance:'No recorded maintenance yet.', unavailableStats:'Statistics are temporarily unavailable.', retry:'Try again in a moment.', yes:'Yes', no:'No',
            perSecond:'/s', hours:'h', minutes:'min', seconds:'s', snapshotNote:'A running pass may be paused between sessions. Coverage does not imply a worker is running right now.'
        },
        ru:{
            heading:'Статистика парофикации', subheading:'Прогресс обхода дампа, состояния статей и работа сервиса.', russian:'Русская Википедия', english:'Английская Википедия',
            refresh:'Обновить', updated:'Снимок данных', cache:'Кэшируется до 60 секунд.', raw:'Данные JSON', random:'Случайная статья ↗',
            checked:'Проверено статей', pending:'Осталось исправить', resolved:'Исправлено', unavailable:'Недоступно', queued:'В очереди на перепроверку', known:'Учтено кандидатов',
            scan:'Прогресс обхода дампа', scanSub:'Позиция в текущем выпуске дампа', progressNote:'Процент обхода рассчитан по позиции в сжатом XML. Манифест не содержит общего количества подходящих статей.',
            scanCountsNote:'Счётчики относятся ко всему текущему логическому проходу, включая прежние выпуски. При повторном обходе статья может учитываться снова.',
            seekNote:'Ожидается поиск прежнего ID страницы в новом выпуске дампа.', noScan:'Первый проход ещё не начат.', noMetrics:'Метрики сканирования пока отсутствуют.',
            clean:'Без обнаруженных нарушений', issues:'Статей с нарушениями', skipped:'Пропущено страниц', failed:'Ошибок анализа',
            candidates:'Состояние проблемных статей', candidateNote:'Текущие состояния статей, учтённых в базе, а не всей Википедии. «Исправлено» — не историческое число правок.',
            queueTitle:'Очередь перепроверок', queueNote:'Процент рассчитан только для проблемных статей, а три счётчика учитывают все записи очереди.',
            queueDelayNote:delay=>`Новая отложенная запись, созданная при открытии случайной статьи, становится готовой к перепроверке ${delay?'через '+delay:'после установленной задержки'} — независимо от того, была ли статья исправлена. Уведомление о сохранении правки снимает задержку. Готовые записи обрабатываются при запуске обслуживания с учётом лимитов сервиса.`,
            queuePending:'Проблемных статей в очереди', queueTotal:'Всего в очереди', readyNow:'Готовы к перепроверке', delayed:'Ожидают срока перепроверки',
            details:'Сведения о проходе', running:'Незавершённый проход', completed:'Завершён', abandoned:'Прерван', unknown:'Нет данных', notStarted:'Не начат',
            scanId:'ID прохода', firstDump:'Первый выпуск дампа', currentDump:'Текущий выпуск дампа', rollovers:'Смены выпуска', lastRollover:'Последняя смена дампа', seekId:'ID для поиска',
            started:'Начало (UTC)', finished:'Завершение (UTC)', scanRevision:'Закреплённая ревизия анализатора', activeRevision:'Активная ревизия анализатора', cursor:'Контрольная точка', fileIndex:'Индекс файла', offset:'Смещение в файле', lastPageId:'Последний ID страницы', ordered:'ID по возрастанию',
            metrics:'Производительность сканирования', total:'Весь проход', lastSession:'Последний сеанс', duration:'Время сканирования', cpu:'Процессорное время', peak:'Оценка пикового RSS', pagesRate:'Статей в секунду', readRate:'Средняя скорость чтения', bytesRead:'Прочитано сжатого XML', measuredBytes:'Измерено байт', attempted:'Попыток анализа статей', sessions:'Сеансов', groups:'Групп', sampled:'Последний замер (UTC)', children:'Процессов анализатора', parentCPU:'CPU сканера', childCPU:'CPU анализатора', parentPeak:'Пик RSS сканера', childPeak:'Пик RSS анализатора',
            metricsNote:'CPU включает сканер и анализатор, если их использование измерено. RSS — оценка, а не точный пик всего контейнера. Объём XML не включает индекс.',
            incomplete:'Часть использования ресурсов анализатора не измерена.', unmeasured:'В проходе есть история без измерений.',
            service:'Анализатор и обслуживание', readiness:'Готовность анализатора', ready:'Инициализирован', notReady:'Не инициализирован', sync:'Обновление анализатора', syncAt:'Последняя проверка обновления (UTC)', syncStatus:'Результат обновления', version:'Версия анализатора', revision:'Ревизия', retained:'Сохранённая ревизия', checksum:'SHA-256', syncError:'Ошибка обновления',
            activated:'Активирована', unchanged:'Без изменений', checking:'Проверяется', syncFailed:'Ошибка', maintenance:'Последнее обслуживание', maintChecked:'Проверено', maintFailed:'Ошибок', maintExcluded:'Исключено из случайной выдачи', maintenanceNote:'Последний записанный запуск мог не проверить ни одной статьи. Число исключённых включает и недоступные страницы.',
            noMaintenance:'Обслуживание ещё не записано.', unavailableStats:'Статистика временно недоступна.', retry:'Попробуйте ещё раз немного позже.', yes:'Да', no:'Нет',
            perSecond:'/с', hours:'ч', minutes:'мин', seconds:'с', snapshotNote:'Между сеансами незавершённый проход может быть приостановлен. Прогресс не означает, что сканер работает прямо сейчас.'
        }
    };
    function esc(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
    function parse(value){if(typeof value!=='string')return value||{};try{return JSON.parse(value)||{};}catch{return {};}}
    function num(value){return value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value))&&Number(value)>=0?Number(value):null;}
    const count=value=>num(value)??0;
    function ratio(part,total){return num(part)!==null&&num(total)>0?Math.min(100,Math.max(0,part/total*100)):null;}
    function model(data){
        const pending=count(data?.pages?.pending),resolved=count(data?.pages?.resolved),unavailable=count(data?.pages?.unavailable),queue=count(data?.queue);
        const known=pending+resolved+unavailable;
        const queuedPending=num(data?.queueDetails?.pending),ready=num(data?.queueDetails?.ready),pendingReady=num(data?.queueDetails?.pendingReady);
        const scan=data?.latestScan||null, stats=parse(scan?.stats_json),cursor=parse(scan?.cursor_json);
        return {pending,resolved,unavailable,known,queue,queuedPending,ready,pendingReady,queueShare:ratio(queuedPending,pending),
            scan,stats,cursor,progress:data?.dumpProgress||null,metrics:data?.scanMetrics||stats.metrics||null,state:data?.state||{},
            deferredRecheckHours:num(data?.deferredRecheckHours),generatedAt:data?.generatedAt||null};
    }
    function render(info,ui){
        ui=ui==='ru'?'ru':'en'; const t=words[ui], e=esc;
        const f=new Intl.NumberFormat(ui==='ru'?'ru-RU':'en-US',{maximumFractionDigits:2});
        const n=value=>num(value)===null?'—':f.format(Number(value));
        const pct=value=>num(value)===null?'—':value>0&&value<.01?'<0.01%':f.format(value)+'%';
        const formatBytes=value=>{const x=num(value);if(x===null)return '—';let unit=0,v=x;const units=ui==='ru'?['Б','КиБ','МиБ','ГиБ','ТиБ']:['B','KiB','MiB','GiB','TiB'];while(v>=1024&&unit<units.length-1){unit++;v/=1024;}return `${f.format(v)} ${units[unit]}`;};
        const time=value=>{let x=num(value);if(x===null)return '—';if(x<60)return `${f.format(x)} ${t.seconds}`;x=Math.round(x);return `${x>=3600?`${n(Math.floor(x/3600))} ${t.hours} `:''}${Math.floor(x%3600/60)} ${t.minutes} ${x%60} ${t.seconds}`;};
        const utc=value=>{if(!value||typeof value!=='string')return '—';const normalized=value.includes('T')?value:value.replace(' ','T')+'Z';const date=new Date(normalized);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat(ui==='ru'?'ru-RU':'en-GB',{dateStyle:'medium',timeStyle:'medium',timeZone:'UTC'}).format(date):'—';};
        const dumpDate=value=>typeof value==='string'&&/^\d{8}$/.test(value)?`${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}`:'—';
        const releaseDate=value=>{
            const iso=dumpDate(value);
            if(iso==='—')return iso;
            const date=new Date(iso+'T00:00:00Z');
            if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==iso)return '—';
            return new Intl.DateTimeFormat(ui==='ru'?'ru-RU':'en-GB',{day:ui==='ru'?'2-digit':'numeric',month:ui==='ru'?'2-digit':'short',year:'numeric',timeZone:'UTC'}).format(date);
        };
        const title=language=>language==='ru'?t.russian:language==='en'?t.english:language;
        const lang=info.language==='en'?'en':'ru', base=`/wikipedia/${lang}`, m=model(info.data);
        const link=(path,label,cls='')=>`<a class="${cls}" href="${e(path)}?ui=${ui}">${e(label)}</a>`;
        const rev=value=>Number.isSafeInteger(Number(value))&&Number(value)>0?`<a href="https://meta.wikimedia.org/w/index.php?title=User%3APetsernik%2Fpairifier.js&amp;oldid=${Number(value)}" target="_blank" rel="noopener noreferrer">${e(String(value))}</a>`:'—';
        const kv=(label,value,html=false)=>`<div><dt>${e(label)}</dt><dd>${html?value:e(value??'—')}</dd></div>`;
        const dl=rows=>`<dl class="stat-dl">${rows.join('')}</dl>`;
        const detail=(label,rows)=>`<div class="stat-detail"><h3>${e(label)}</h3>${dl(rows)}</div>`;
        const card=(title,body,cls='')=>`<section class="stat-card ${cls}"><h2>${e(title)}</h2>${body}</section>`;
        const note=text=>`<p class="stat-note">${e(text)}</p>`;
        const bar=(value, label,kind='')=>`<progress class="stat-progress ${kind}" max="100"${num(value)!==null?` value="${Math.min(100,Number(value))}"`:''} aria-label="${e(label)}"></progress>`;
        const kpi=(label,value,caption,kind='')=>`<div class="stat-kpi ${kind}"><span class="stat-kpi-label">${e(label)}</span><strong>${e(value)}</strong>${caption?`<span class="stat-kpi-caption">${e(caption)}</span>`:''}</div>`;
        const stateName=value=>({running:t.running,completed:t.completed,abandoned:t.abandoned,activated:t.activated,unchanged:t.unchanged,checking:t.checking,failed:t.syncFailed}[value]||value||t.unknown);
        const bool=value=>typeof value==='boolean'?(value?t.yes:t.no):'—';
        const tabs=(info.languages||[lang]).map(l=>l==='ru'||l==='en'?`<a href="/wikipedia/${l}/stats?ui=${ui}"${l===lang?' aria-current="page"':''}>${e(title(l))}</a>`:'').join('');
        const head=`<div class="stat-heading"><div><p class="eyebrow">${e(title(lang))}</p><h1>${e(t.heading)}</h1><p>${e(t.subheading)}</p></div><div class="stat-actions">${link(base+'/randomPage',t.random,'stat-action')}${link(base+'/stats',t.refresh,'stat-action primary')}</div></div><div class="stat-toolbar"><nav class="stat-tabs" aria-label="Wikipedia">${tabs}</nav><span>${e(t.updated)}: ${e(utc(m.generatedAt||info.cachedAt))} UTC · ${e(t.cache)}</span></div>`;
        if(!info.data)return head+card(t.unavailableStats,`<p>${e(t.retry)}</p>`);
        const issueShare=ratio(count(m.stats.issues),num(m.stats.pages));
        const pendingShare=ratio(m.pending,m.known), resolvedShare=ratio(m.resolved,m.known);
        let cursor=0;
        const pieRows=[['pending',t.pending,m.pending],['resolved',t.resolved,m.resolved],['unavailable',t.unavailable,m.unavailable]];
        const slices=pieRows.map(([kind,,value])=>{if(!value||!m.known)return '';const length=value/m.known*100, start=cursor;cursor+=length;return `<circle class="donut-${kind}" cx="60" cy="60" r="47" fill="none" stroke-width="15" pathLength="100" stroke-dasharray="${length} ${Math.max(0,100-length)}" stroke-dashoffset="${-start}" transform="rotate(-90 60 60)"/>`;}).join('');
        const pie=`<div class="stat-donut"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="donut-track" cx="60" cy="60" r="47" fill="none" stroke-width="15"/>${slices}</svg><div class="donut-center"><strong>${e(n(m.known))}</strong><span>${e(t.known)}</span></div></div>`;
        const legend=`<div class="stat-pie-legend">${pieRows.map(([kind,label,value])=>`<div><span class="dot dot-${kind}"></span><span>${e(label)}</span><strong>${e(n(value))}</strong><span class="stat-percent">${e(pct(ratio(value,m.known)))}</span></div>`).join('')}</div>`;
        const overview=card(t.candidates,`<div class="stat-pie-layout">${pie}${legend}</div>${note(t.candidateNote)}`);
        const q=m.queuedPending===null?'—':n(m.queuedPending);
        const queueDelay=m.deferredRecheckHours!==null?new Intl.NumberFormat(ui==='ru'?'ru-RU':'en-US',{style:'unit',unit:'hour',unitDisplay:'long'}).format(m.deferredRecheckHours):null;
        const queueCard=card(t.queueTitle,`<div class="progress-caption"><strong>${e(pct(m.queueShare))}</strong><span>${e(q)} / ${e(n(m.pending))} · ${e(t.queuePending)}</span></div>${m.queueShare!==null?bar(m.queueShare,t.queueTitle,'queue-progress'):''}${dl([kv(t.queueTotal,n(m.queue)),kv(t.readyNow,n(m.ready)),kv(t.delayed,m.ready===null?'—':n(Math.max(0,m.queue-m.ready)))])}${note(t.queueNote)}${note(t.queueDelayNote(queueDelay))}`);
        const progress=m.progress, coverage=progress?.percent;
        const scanCard=card(t.scan,m.scan?`<div class="progress-caption"><strong>${e(pct(coverage))}</strong><span class="stat-chip">${e(stateName(m.scan.status))}</span></div>${num(coverage)!==null?bar(coverage,t.scan):''}<p class="stat-note">${e(t.scanSub)} · ${e(formatBytes(progress?.positionBytes))} / ${e(formatBytes(progress?.totalBytes))}</p>${progress?.seeking?note(t.seekNote):''}${note(t.progressNote)}<div class="stat-mini-grid">${kpi(t.checked,n(m.stats.pages),'')}${kpi(t.issues,n(m.stats.issues),pct(issueShare),'pending')}${kpi(t.clean,num(m.stats.pages)===null?'—':n(Math.max(0,count(m.stats.pages)-count(m.stats.issues))),pct(ratio(Math.max(0,count(m.stats.pages)-count(m.stats.issues)),num(m.stats.pages))),'resolved')}${kpi(t.failed,n(m.stats.failed),'')}${kpi(t.skipped,n(m.stats.skipped),'')}${kpi(t.currentDump,releaseDate(m.scan.dump_date),'')}</div>${note(t.scanCountsNote)}${note(t.snapshotNote)}`:`<p>${e(t.noScan)}</p>`);
        const scanDetails=card(t.details,m.scan?`<div class="stat-detail-grid">${detail(t.scan,[kv(t.scanId,n(m.scan.scan_id)),kv(t.firstDump,dumpDate(m.stats.firstDumpDate||m.scan.dump_date)),kv(t.currentDump,dumpDate(m.scan.dump_date)),kv(t.started,utc(m.scan.created_at)),kv(t.finished,utc(m.scan.finished_at)),kv(t.scanRevision,rev(m.scan.engine_revision_id),true),kv(t.rollovers,n(m.stats.rollovers)),...(m.stats.lastRollover?[kv(t.lastRollover,`${dumpDate(m.stats.lastRollover.from)} → ${dumpDate(m.stats.lastRollover.to)}`),kv(t.seekId,n(m.stats.lastRollover.seekPageId))]:[])])}${detail(t.cursor,[kv(t.fileIndex,n(m.cursor.fileIndex)),kv(t.offset,formatBytes(m.cursor.offset)),kv(t.lastPageId,n(m.cursor.lastPageId)),kv(t.ordered,bool(m.cursor.pageIdOrdered)),...(m.cursor.seekPageId?[kv(t.seekId,n(m.cursor.seekPageId))]:[])])}</div>`:`<p>${e(t.noScan)}</p>`);
        const metrics=m.metrics, last=metrics?.lastSession||{};
        const metricRows=[[t.duration,'scanDurationSeconds',time],[t.cpu,'cpuSeconds',time],[t.peak,'peakMemoryBytes',formatBytes],[t.attempted,'attemptedPages',n],[t.bytesRead,'totalReadBytes',formatBytes],[t.pagesRate,'averagePagesPerSecond',n],[t.readRate,'averageReadBytesPerSecond',v=>num(v)===null?'—':formatBytes(v)+t.perSecond]];
        const metricsCard=card(t.metrics,metrics?`<div class="stat-table-wrap"><table class="stat-table"><thead><tr><th scope="col">${e(t.metrics)}</th><th scope="col">${e(t.total)}</th><th scope="col">${e(t.lastSession)}</th></tr></thead><tbody>${metricRows.map(([label,key,format])=>`<tr><th scope="row">${e(label)}</th><td>${e(format(metrics[key]))}</td><td>${e(format(last[key]))}</td></tr>`).join('')}</tbody></table></div>${note(t.metricsNote)}<div class="stat-detail-grid">${detail(t.total,[kv(t.sessions,n(metrics.sessions)),kv(t.measuredBytes,formatBytes(metrics.measuredReadBytes))])}${detail(t.lastSession,[kv(t.started,utc(last.startedAt)),kv(t.sampled,utc(last.sampledAt)),kv(t.groups,n(last.groups)),kv(t.children,n(last.childProcesses)),kv(t.parentCPU,time(last.parentCpuSeconds)),kv(t.childCPU,time(last.analyzerCpuSeconds)),kv(t.parentPeak,formatBytes(last.parentPeakRssBytes)),kv(t.childPeak,formatBytes(last.analyzerPeakRssBytes))])}</div>${metrics.incompleteAnalyzerUsage||last.incompleteAnalyzerUsage?note(t.incomplete):''}${metrics.includesUnmeasuredHistory?note(t.unmeasured):''}`:`<p>${e(t.noMetrics)}</p>`);
        const sync=m.state.engine_sync||{}, maint=m.state.last_maintenance;
        const service=card(t.service,`<div class="stat-detail-grid">${detail(t.sync,[kv(t.readiness,m.state.active_engine?t.ready:t.notReady),kv(t.activeRevision,rev(m.state.active_engine),true),kv(t.syncAt,utc(sync.checkedAt)),kv(t.syncStatus,stateName(sync.status)),...(sync.version?[kv(t.version,sync.version)]:[]),...(sync.revisionId?[kv(t.revision,rev(sync.revisionId),true)]:[]),...(sync.retainedRevisionId?[kv(t.retained,rev(sync.retainedRevisionId),true)]:[]),...(sync.sha256?[kv(t.checksum,sync.sha256)]:[]),...(sync.error?[kv(t.syncError,sync.error)]:[])])}<div class="stat-detail"><h3>${e(t.maintenance)}</h3>${maint?dl([kv(t.finished,utc(maint.finishedAt)),kv(t.maintChecked,n(maint.checked)),kv(t.maintFailed,n(maint.failed)),kv(t.maintExcluded,n(maint.resolved))])+note(t.maintenanceNote):note(t.noMaintenance)}</div></div>`);
        return head+`<div class="stat-kpis">${kpi(t.checked,n(m.stats.pages),t.scan)}${kpi(t.pending,n(m.pending),pct(pendingShare),'pending')}${kpi(t.resolved,n(m.resolved),pct(resolvedShare),'resolved')}${kpi(t.queued,n(m.queuedPending??m.queue),`${pct(m.queueShare)} · ${t.queuePending}`,'queue')}</div><div class="stat-grid"><div class="stat-stack">${scanCard}${scanDetails}</div><div class="stat-stack">${overview}${queueCard}</div></div>${metricsCard}${service}<div class="stat-raw"><a href="${base}/stats.json" target="_blank" rel="noopener noreferrer">${e(t.raw)} ↗</a></div>`;
    }
    const api={words,render,model,ratio};
    if(typeof module==='object'&&module.exports)module.exports=api;
    else {
        root.pairificationStats=api;
        const target=document.getElementById('stats-content'), payload=document.getElementById('stats-data');
        if(target&&payload){
            const info=parse(payload.textContent),i18n=root.pairificationI18n;
            const explicit=new URLSearchParams(location.search).get('ui');
            function setLanguage(value,save=false){
                const ui=i18n.normalize(value),t=i18n.messages[ui];
                document.documentElement.lang=ui;document.title=words[ui].heading+' — Wikipedia Pairification';
                target.innerHTML=render(info,ui);
                for(const item of document.querySelectorAll('[data-i18n]'))item.textContent=t[item.dataset.i18n];
                for(const item of document.querySelectorAll('[data-launch]'))item.href=item.dataset.launch+'?ui='+ui;
                for(const button of document.querySelectorAll('[data-language]'))button.setAttribute('aria-pressed',String(button.dataset.language===ui));
                document.querySelector('.language-switch').setAttribute('aria-label',t.language);
                if(save){i18n.saveLanguage(ui);try{const url=new URL(location.href);url.searchParams.set('ui',ui);history.replaceState(null,'',url);}catch{}}
            }
            for(const button of document.querySelectorAll('[data-language]'))button.addEventListener('click',()=>setLanguage(button.dataset.language,true));
            setLanguage(explicit==='ru'||explicit==='en'?explicit:i18n.loadLanguage()||document.documentElement.lang);
        }
    }
})(globalThis);
