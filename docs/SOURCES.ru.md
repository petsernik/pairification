<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Официальные источники и границы проверенных сведений

[English](SOURCES.md) | **Русский**

Документация проверена **21 ноября 2026 года, Europe/Moscow**. Это перечень использованных первичных источников, а не гарантия неизменности платформы. Перед запуском сверяйте фактическую квоту своего инструмента командой `toolforge jobs quota`.

## Toolforge

| Источник | Что проверено и использовано |
|---|---|
| [Toolforge: Rules](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Rules) | Назначение инструмента для Wikimedia; публикация кода под лицензией OSI; тяжёлые и неинтерактивные задания вне bastion; запрет прямого доступа посетителей к произвольным shell-командам/SQL. |
| [Running jobs](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs) | Jobs, образы, Procfile-команды, cron, `--mount`, `--timeout`, `--no-filelog`, журналирование, просмотр фактических квот. Рекомендуемые макросы расписания распределяют время старта. |
| [Building container images](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Building_container_images) | Публичный Git-источник, сборка, Node.js, Procfile, запуск webservice и фоновых процессов, mounts, переменная `TOOL_DATA_DIR`. |
| [Node.js](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Node.js) | Порт берётся из `PORT`; обычное значение для Kubernetes — 8000. |
| [Web](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Web) | Устройство веб-сервиса и стандартные ресурсы; числовые квоты этой страницы расходятся с Jobs — см. пояснение ниже. |
| [Kubernetes](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Kubernetes) | Ограниченность контейнерного временного диска; `/tmp` удаляется после завершения контейнера. |
| [Shared storage](https://wikitech.wikimedia.org/wiki/Help:Shared_storage) | Read-only `/public/dumps`, ограничения общего NFS, отказ от горячих БД/логов и больших промежуточных файлов на NFS. |
| [Managing and sharing files](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Managing_and_sharing_files) | Выбор хранилища и использование дампов без собственной полной копии. |
| [ToolsDB](https://wikitech.wikimedia.org/wiki/Help:Toolforge/ToolsDB) | MariaDB `tools.db.svc.wikimedia.cloud`, префикс имени БД, ограничения общей БД, рекомендации о Trove, отсутствие offline backups. |
| [Database](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Database) | `TOOL_TOOLSDB_USER` и `TOOL_TOOLSDB_PASSWORD`. |
| [Wiki Replicas: Connection handling policy](https://wikitech.wikimedia.org/wiki/Help:Wiki_Replicas#Connection_handling_policy) | Политика прямо включает ToolsDB: не сохранять неиспользуемые соединения и простаивающие пулы. |
| [Envvars](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Envvars) | Настройки и секреты, передаваемые платформой веб-сервису и заданиям. |

## Дампы и MediaWiki API

| Источник | Что проверено и использовано |
|---|---|
| [Data dumps: Monitoring](https://meta.wikimedia.org/wiki/Data_dumps/Monitoring) | `dumpstatus.json`, статус завершения конкретной задачи, имена/размеры/контрольные суммы её файлов. |
| [Data dumps: Dump format](https://meta.wikimedia.org/wiki/Data_dumps/Dump_format) | XML, multistream, независимые bzip2-потоки и индекс смещений. |
| [Data dumps: What's available](https://meta.wikimedia.org/wiki/Data_dumps/What%27s_available_for_download) | Типы содержимого и именование полного/разбитого дампа. |
| [Живой каталог ruwiki/latest](https://dumps.wikimedia.org/ruwiki/latest/) | На дату проверки существовали aggregate-файлы и отдельные части разных дат. Каталог `latest` не используется как надёжный готовый манифест. |
| [Robot policy](https://wikitech.wikimedia.org/wiki/Robot_policy) | Идентификация клиента, gzip, последовательность запросов, реакция на перегрузку, предпочтение дампов для массового анализа. |
| [API:Etiquette](https://www.mediawiki.org/wiki/API:Etiquette) | Контактный User-Agent, последовательные запросы, пакетные чтения, кэширование. |
| [Manual:Maxlag parameter](https://www.mediawiki.org/wiki/Manual:Maxlag_parameter) | `maxlag=5`, обработка ошибки внутри HTTP 200, паузы и `Retry-After`. |
| [Wikimedia APIs: Rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) | Изменяемые лимиты 2026 года; исключения для WMCS не отменяют эксплуатационные ограничения. |
| [API:Revisions](https://www.mediawiki.org/wiki/API:Revisions) | Получение `revid`, метаданных и исходника `slots.main` в одной проверяемой ревизии. |
| [Ядро Pairifier Petsernik (Meta-Wiki)](https://meta.wikimedia.org/wiki/User:Petsernik/pairifier-core.js) | Адрес исходника (загрузку проверяет сервер при запуске); точное состояние фиксируется его MediaWiki `revision_id`, версией API и SHA-256. |

## Что не следует выдавать за официальные лимиты

- **30 дней между полными проходами, 64800 секунд и 7 GiB сжатых данных за ежедневный проход, 40 страниц/с, 1 MiB/с, 10 повторных проверок за запуск и 600 в сутки — настройки этого проекта.** В проверенных документах не найдено единого ограничения «дамп разрешено перечитывать раз в N дней» или универсального допустимого числа MiB/с для NFS.
- `Running jobs` приводит пример общей квоты **2 CPU / 8Gi**, а страница `Web` содержит отличающиеся значения. Проект выбирает небольшие ресурсы, но действующее значение необходимо смотреть в своём аккаунте.
- Упоминание **25 GB** в ToolsDB — повод рассмотреть другую инфраструктуру, а не обещание выделенных 25 GB каждой программе.
- **600 секунд у `--wait`** — время ожидания клиентской команды, не максимальная длительность всех заданий.
- Срок появления свежего дампа и завершения сканирования не гарантирован. Свежесть базы здесь сознательно уступает небольшой нагрузке.

## Лицензия wiki-скрипта

В заголовке [исходного кода Скрипта-Парофикатора на Мета-вики](https://meta.wikimedia.org/wiki/User:Petsernik/pairifier.js) явно указаны следующие сведения об авторских правах и лицензировании:

```text
Copyright (c) 2026 Petsernik
SPDX-License-Identifier: AGPL-3.0-or-later OR CC-BY-SA-4.0
```

Скрипт доступен по одной из двух лицензий на выбор получателя:

- [GNU Affero General Public License версии 3 или любой более поздней версии (AGPL-3.0-or-later)](https://www.gnu.org/licenses/agpl-3.0.html).
- [Creative Commons Attribution-ShareAlike 4.0 International (CC-BY-SA-4.0)](https://creativecommons.org/licenses/by-sa/4.0/).

Требование Toolforge об использовании программных лицензий, одобренных OSI, распространяется и на загружаемый выполняемый код. Проект Pairification использует Скрипт-Парофикатор на условиях AGPL-3.0-or-later — программной лицензии, одобренной OSI. Альтернативная лицензия CC-BY-SA-4.0 не используется для выполнения этого требования. В заголовке исходника также указано, что скрипт предоставляется «как есть» (AS IS), без каких-либо гарантий или условий, а на сторонние материалы продолжают распространяться условия применимых к ним лицензий. Эти условия необходимо сохранять. Сам проект Pairification распространяется под лицензией AGPL-3.0-or-later (см. [LICENSE](../LICENSE)); лицензия проекта и двойное лицензирование исходного скрипта учитываются отдельно.

## Дополнительные источники по нагрузке

- [Toolforge Running jobs](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs): `--timeout` задаёт секунды до остановки запланированного задания, а `--cpu` и `--mem` задают его ресурсы.
- [Grafana Tool Dashboard](https://grafana.wmcloud.org/d/TJuKfnt4z/tool-dashboard): мониторинг ресурсов контейнеров.
- [T275703](https://phabricator.wikimedia.org/T275703): историческое обсуждение скорости чтения NFS; цифры не гарантируют текущую пропускную способность.
- [T413013](https://phabricator.wikimedia.org/T413013): опыт длительного анализа дампов.
- [Node.js process.resourceUsage](https://nodejs.org/api/process.html#processresourceusage): CPU в микросекундах, maxRSS в KiB.
