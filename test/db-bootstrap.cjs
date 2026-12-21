// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

// Generate an offline MariaDB bootstrap smoke test. This does not open a
// connection. Feed it ONLY to a disposable datadir via mariadbd --bootstrap.
const { Repository } = require('../src/db.cjs');
const schemaFor = require('../src/schema.cjs');
const statements = [...schemaFor('ru'), ...schemaFor('en')];

async function main() {
    const database = `pf_test__bootstrap_${process.pid}_${Date.now()}`;
    const output = [
        `CREATE DATABASE ${database};`,
        `USE ${database};`,
        "SET time_zone = '+00:00';",
        ...statements.map(statement => `${statement};`),
        'CREATE TABLE assertions (ok INT NOT NULL CHECK (ok=1));'
    ];
    const sqlValue = value => value === null ? 'NULL' : typeof value === 'number' ? String(value)
        : "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
    const format = (query, values) => {
        let index = 0;
        const rendered = query.replace(/\?/g, () => sqlValue(values[index++]));
        if (index !== values.length) throw new Error('Unexpected SQL placeholders');
        return rendered + ';';
    };
    const connection = {
        query: async () => [],
        batch: async (query, rows) => output.push(...rows.map(values => format(query, values)))
    };
    const repository = new Repository({});
    const result = (pageId, revisionId, status = 'pending', origin = 'dump') => ({
        pageId, title: 'Проверка 😀', pageRevisionId: revisionId, engineRevisionId: 1,
        status, issueCount: status === 'pending' ? 1 : 0, lines: [3], origin
    });

    // Use the actual production batch statement, not a reimplemented UPSERT.
    await repository.putResults(connection, [result(10, 100), result(11, 101)]);
    output.push('INSERT INTO assertions VALUES ((SELECT COUNT(*)=2 FROM pf_ru_pages));');
    const enRepository = new Repository({language:'en'});
    await enRepository.putResults(connection, [{...result(10, 300),title:'English test'}]);
    output.push("INSERT INTO assertions VALUES ((SELECT COUNT(*)=1 FROM pf_en_pages WHERE page_id=10 AND page_revision_id=300));");
    output.push('INSERT INTO assertions VALUES ((SELECT page_revision_id=100 FROM pf_ru_pages WHERE page_id=10));');
    connection.query = async (query, values) => {
        if (query.startsWith('INSERT IGNORE')) {
            output.push(format(query, values));
            return {affectedRows: 1};
        }
        return [{ page_id: 10, page_revision_id: 100, engine_revision_id: 1, origin: 'dump', status: 'pending' }];
    };
    await repository.putResults(connection, [result(10, 110, 'resolved', 'live')]);
    output.push("INSERT INTO assertions VALUES ((SELECT page_revision_id=110 AND status='resolved' AND live_checked_at IS NOT NULL FROM pf_ru_pages WHERE page_id=10));");
    output.push('START TRANSACTION;');
    await repository.putResults(connection, [result(10, 111)]);
    output.push('ROLLBACK;');
    output.push('INSERT INTO assertions VALUES ((SELECT page_revision_id=110 FROM pf_ru_pages WHERE page_id=10));');
    output.push('INSERT INTO pf_ru_queue(page_id,priority) VALUES(10,0);');
    output.push('UPDATE pf_ru_queue SET generation=generation+1 WHERE page_id=10;');
    output.push('DELETE FROM pf_ru_queue WHERE page_id=10 AND generation=1;');
    output.push('INSERT INTO assertions VALUES ((SELECT COUNT(*)=1 FROM pf_ru_queue WHERE page_id=10 AND generation=2));');
    output.push("INSERT INTO pf_budgets(budget_name,period,used) VALUES('test','2099-01-01',4);");
    output.push("UPDATE pf_budgets SET used=used+1 WHERE budget_name='test' AND period='2099-01-01' AND used+1<=5;");
    output.push("UPDATE pf_budgets SET used=used+1 WHERE budget_name='test' AND period='2099-01-01' AND used+1<=5;");
    output.push("INSERT INTO assertions VALUES ((SELECT used=5 FROM pf_budgets WHERE budget_name='test'));");
    output.push(`DROP DATABASE ${database};`);
    process.stdout.write(output.join('\n') + '\n');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
