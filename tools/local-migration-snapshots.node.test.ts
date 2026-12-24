import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test } from 'vitest'
import { e2eD1File } from './local-d1-persist.ts'
import {
	currentManifest,
	restoreMigrationSnapshot,
	saveMigrationSnapshot,
} from './local-migration-snapshots.ts'

function workspace() {
	const directory = mkdtempSync(path.join(tmpdir(), 'kody-d1-snapshot-'))
	onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
	const targets = [
		{ binding: 'APP_DB', migrationsDir: path.join(directory, 'migrations') },
	]
	mkdirSync(targets[0]!.migrationsDir)
	const writeMigration = (name: string, sql: string) =>
		writeFileSync(path.join(targets[0]!.migrationsDir, name), sql)
	const migrated = (name: string, ...statements: Array<string>) => {
		const persistTo = path.join(directory, name)
		const file = e2eD1File(persistTo, 'APP_DB')
		mkdirSync(path.dirname(file), { recursive: true })
		using db = new DatabaseSync(file)
		db.exec(`PRAGMA journal_mode = WAL; ${statements.join(';')}`)
		return persistTo
	}
	const tables = (persistTo: string) => {
		using db = new DatabaseSync(e2eD1File(persistTo, 'APP_DB'))
		return db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
			.all()
			.map(({ name }) => name)
	}
	return {
		directory,
		root: path.join(directory, 'snapshots'),
		targets,
		writeMigration,
		migrated,
		tables,
	}
}

test('a new state directory starts from the longest snapshot its migrations extend', () => {
	const { directory, root, targets, writeMigration, migrated, tables } =
		workspace()
	writeMigration('0001-a.sql', 'CREATE TABLE a (id)')
	saveMigrationSnapshot({
		root,
		targets,
		manifest: currentManifest(targets),
		persistTo: migrated('one', 'CREATE TABLE a (id)'),
	})
	writeMigration('0002-b.sql', 'CREATE TABLE b (id)')
	saveMigrationSnapshot({
		root,
		targets,
		manifest: currentManifest(targets),
		persistTo: migrated('two', 'CREATE TABLE a (id)', 'CREATE TABLE b (id)'),
	})
	writeMigration('0003-c.sql', 'CREATE TABLE c (id)')
	const persistTo = path.join(directory, 'fresh')
	expect(restoreMigrationSnapshot({ root, targets, persistTo })).toBe(2)
	expect(tables(persistTo)).toEqual(['a', 'b'])

	// Editing an applied migration rules out every snapshot that ran the old SQL.
	writeMigration('0002-b.sql', 'CREATE TABLE b (id, name)')
	const edited = path.join(directory, 'edited')
	expect(restoreMigrationSnapshot({ root, targets, persistTo: edited })).toBe(1)
	expect(tables(edited)).toEqual(['a'])
})

test('nothing is saved when a migration file changed during the run', () => {
	const { directory, root, targets, writeMigration, migrated } = workspace()
	writeMigration('0001-a.sql', 'CREATE TABLE a (id)')
	const manifest = currentManifest(targets)
	const persistTo = migrated('one', 'CREATE TABLE a (id)')
	writeMigration('0001-a.sql', 'CREATE TABLE a (id, name)')
	saveMigrationSnapshot({ root, targets, manifest, persistTo })
	const fresh = path.join(directory, 'fresh')
	expect(restoreMigrationSnapshot({ root, targets, persistTo: fresh })).toBe(0)
})

test('restoring never replaces existing local data', () => {
	const { root, targets, writeMigration, migrated, tables } = workspace()
	writeMigration('0001-a.sql', 'CREATE TABLE a (id)')
	saveMigrationSnapshot({
		root,
		targets,
		manifest: currentManifest(targets),
		persistTo: migrated('one', 'CREATE TABLE a (id)'),
	})
	const persistTo = migrated('mine', 'CREATE TABLE personal (id)')
	expect(restoreMigrationSnapshot({ root, targets, persistTo })).toBe(0)
	expect(tables(persistTo)).toEqual(['personal'])
})

test('pruning keeps the newest snapshots', () => {
	const { directory, root, targets, writeMigration, migrated } = workspace()
	const persistTo = migrated('one', 'CREATE TABLE a (id)')
	for (let i = 1; i <= 7; i++) {
		writeMigration(`000${i}-a.sql`, `SELECT ${i}`)
		saveMigrationSnapshot({
			root,
			targets,
			manifest: currentManifest(targets),
			persistTo,
		})
	}
	expect(readdirSync(root)).toHaveLength(5)
	const restore = () =>
		restoreMigrationSnapshot({
			root,
			targets,
			persistTo: mkdtempSync(path.join(directory, 'fresh-')),
		})
	expect(restore()).toBe(7)
	// Only the third snapshot onwards is left, so nothing fits two migrations.
	for (let i = 3; i <= 7; i++) {
		rmSync(path.join(targets[0]!.migrationsDir, `000${i}-a.sql`))
	}
	expect(restore()).toBe(0)
})
