import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { claimAppGuide } from './app-guide.ts'

test('only new declarations can be claimed once across entry points', async () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`CREATE TABLE entity_sources(entity_kind TEXT,entity_id TEXT);
 CREATE TABLE saved_packages(id TEXT PRIMARY KEY,has_app INTEGER,app_ids_json TEXT,deleted_at TEXT);
 INSERT INTO saved_packages VALUES ('old',1,'["admin"]',NULL),('stub',0,NULL,NULL);`)
	sqlite.exec(
		readFileSync(
			new URL('../../../../migrations/0581-app-guide.sql', import.meta.url),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	expect(await claimAppGuide(db, 'old')).toEqual({})
	sqlite.exec("DELETE FROM package_app_guide WHERE package_id='old'")
	expect(await claimAppGuide(db, 'old')).toEqual({})
	sqlite.exec(`UPDATE saved_packages SET app_ids_json='["admin","team"]' WHERE id='old';
 UPDATE saved_packages SET has_app=1 WHERE id='stub';
 INSERT INTO saved_packages VALUES ('new',1,NULL,NULL);`)
	const results = await Promise.all([
		claimAppGuide(db, 'old', 'team'),
		claimAppGuide(db, 'old'),
	])
	expect(results.filter((r) => r.app_guide)).toHaveLength(1)
	expect(results[0]?.app_guide).toContain('"app_id":"team"')
	expect((await claimAppGuide(db, 'stub')).app_guide).toContain('default')
	expect((await claimAppGuide(db, 'new')).app_guide).toContain('default')
	sqlite.exec(
		"UPDATE saved_packages SET has_app=0 WHERE id='new'; UPDATE saved_packages SET has_app=1 WHERE id='new'",
	)
	expect(await claimAppGuide(db, 'new')).toEqual({})
	sqlite.exec(`INSERT INTO entity_sources VALUES ('package','pending');
 INSERT INTO package_app_guide(package_id,app_id) VALUES ('pending','default');
 DELETE FROM entity_sources;
 DELETE FROM saved_packages WHERE id='new';`)
	expect(
		sqlite
			.prepare(
				"SELECT * FROM package_app_guide WHERE package_id IN ('pending','new')",
			)
			.all(),
	).toEqual([])
	sqlite.close()
})
