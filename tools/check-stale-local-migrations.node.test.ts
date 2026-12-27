import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	computeLocalMigrationsFingerprint,
	hasCurrentE2eMigrations,
	resetDisposableE2ePersistIfMigrationSqlChanged,
	writeE2eMigrationsFingerprint,
} from './apply-local-app-migrations.ts'
import {
	disposableE2ePersistPath,
	e2ePersistPathForPort,
	formatDisposableStaleLocalMigrationsReset,
	isDisposableLocalPersistPath,
	resetDisposableE2ePersist,
	resolveStaleLocalMigrationsAction,
} from './check-stale-local-migrations.ts'
import { e2eD1File } from './local-d1-persist.ts'

const repoRoot = path.resolve(import.meta.dirname, '..')
const wranglerEnv = { ...process.env, CLOUDFLARE_ENV: 'test' }

async function createLocalD1Fixture() {
	// A space and an apostrophe prove the printed reset command is shell-safe.
	const directory = await mkdtemp(path.join(os.tmpdir(), "kody stale's-"))
	const migrationsDir = path.join(directory, 'migrations')
	const persistTo = path.join(directory, 'state')
	const configPath = path.join(directory, 'wrangler.json')
	await mkdir(migrationsDir)
	await writeFile(
		path.join(migrationsDir, '0001-widgets.sql'),
		'CREATE TABLE widgets (id INTEGER PRIMARY KEY);\n',
	)
	await writeFile(
		path.join(migrationsDir, '0002-widget-color.sql'),
		'ALTER TABLE widgets ADD COLUMN color TEXT;\n',
	)
	const d1Databases = [
		{
			binding: 'APP_DB',
			database_name: 'stale-local-fixture',
			database_id: '00000000-0000-4000-8000-000000000001',
			migrations_dir: './migrations',
		},
	]
	await writeFile(
		configPath,
		JSON.stringify({
			name: 'stale-local-fixture',
			d1_databases: d1Databases,
			env: { test: { d1_databases: d1Databases } },
		}),
	)
	return {
		migrationsDir,
		persistTo,
		configPath,
		[Symbol.asyncDispose]: () =>
			rm(directory, { recursive: true, force: true }),
	}
}

function applyMigrations(fixture: { configPath: string; persistTo: string }) {
	return spawnSync(
		path.join(repoRoot, 'node_modules', '.bin', 'wrangler'),
		[
			'd1',
			'migrations',
			'apply',
			'APP_DB',
			'--local',
			'--env',
			'test',
			'--config',
			fixture.configPath,
			'--persist-to',
			fixture.persistTo,
		],
		{ cwd: repoRoot, encoding: 'utf8', env: wranglerEnv },
	)
}

function runStaleCheck(fixture: {
	configPath: string
	persistTo: string
	migrationsDir: string
}) {
	return spawnSync(
		process.execPath,
		[
			'tools/check-stale-local-migrations.ts',
			'--binding',
			'APP_DB',
			'--migrations-dir',
			fixture.migrationsDir,
			'--config',
			fixture.configPath,
			'--persist-to',
			fixture.persistTo,
		],
		{ cwd: repoRoot, encoding: 'utf8', env: wranglerEnv },
	)
}

test('a renamed migration fails the local check with the stale name and reset step before apply re-runs it', async () => {
	await using fixture = await createLocalD1Fixture()

	const fresh = runStaleCheck(fixture)
	expect(fresh).toMatchObject({ status: 0 })

	const applied = applyMigrations(fixture)
	expect(applied).toMatchObject({ status: 0 })
	const matching = runStaleCheck(fixture)
	expect(matching).toMatchObject({ status: 0 })

	await rename(
		path.join(fixture.migrationsDir, '0002-widget-color.sql'),
		path.join(fixture.migrationsDir, '0003-widget-color.sql'),
	)
	const stale = runStaleCheck(fixture)
	expect(stale.status).toBe(1)
	expect(stale.stderr).toContain(
		`Local APP_DB state in ${fixture.persistTo} records migrations that no longer exist in ${fixture.migrationsDir}:\n  0002-widget-color.sql\n`,
	)
	const resetCommand = /^ {2}(rm -rf -- .+)$/m.exec(stale.stderr)?.[1]
	expect(resetCommand).toBe(
		`rm -rf -- '${fixture.persistTo.replaceAll("'", `'\\''`)}'`,
	)

	const reapplied = applyMigrations(fixture)
	expect(reapplied.status).not.toBe(0)
	expect(`${reapplied.stdout}\n${reapplied.stderr}`).toContain(
		'duplicate column name',
	)

	const ranReset = spawnSync('sh', ['-c', resetCommand!], { encoding: 'utf8' })
	expect(ranReset).toMatchObject({ status: 0 })
	expect(existsSync(fixture.persistTo)).toBe(false)
	expect(existsSync(fixture.migrationsDir)).toBe(true)
	const reset = runStaleCheck(fixture)
	expect(reset).toMatchObject({ status: 0 })
}, 120_000)

test('only the e2e persist path is disposable', () => {
	expect(isDisposableLocalPersistPath(disposableE2ePersistPath)).toBe(true)
	expect(isDisposableLocalPersistPath(`${disposableE2ePersistPath}/`)).toBe(
		true,
	)
	expect(
		isDisposableLocalPersistPath(`/tmp/checkout/${disposableE2ePersistPath}`),
	).toBe(true)
	expect(isDisposableLocalPersistPath('.wrangler/state')).toBe(false)
	expect(isDisposableLocalPersistPath('.wrangler/state/v3')).toBe(false)
	expect(isDisposableLocalPersistPath('.wrangler/state/e2e-backup')).toBe(false)
	expect(e2ePersistPathForPort('')).toBe(disposableE2ePersistPath)
	expect(e2ePersistPathForPort('3847')).toBe(disposableE2ePersistPath)
	expect(e2ePersistPathForPort('3901')).toBe('.wrangler/state/e2e-3901')
	expect(isDisposableLocalPersistPath(e2ePersistPathForPort('3901'))).toBe(true)
})

test('resetDisposableE2ePersist deletes only the e2e persist path', async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'kody-e2e-persist-'))
	const persistTo = path.join(directory, disposableE2ePersistPath)
	try {
		await mkdir(persistTo, { recursive: true })
		await writeFile(path.join(persistTo, 'marker'), '1')
		resetDisposableE2ePersist(persistTo)
		expect(existsSync(persistTo)).toBe(false)
		expect(() => resetDisposableE2ePersist('.wrangler/state')).toThrow(
			'non-disposable persist path',
		)
		expect(() =>
			resetDisposableE2ePersist(path.join(directory, '.wrangler/state')),
		).toThrow('non-disposable persist path')
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test('stale e2e persist resets; other persist dirs still fail', () => {
	expect(
		resolveStaleLocalMigrationsAction({
			persistTo: disposableE2ePersistPath,
			stale: [],
		}),
	).toBe('ok')
	expect(
		resolveStaleLocalMigrationsAction({
			persistTo: disposableE2ePersistPath,
			stale: ['0181-follow-recent-updates.sql'],
		}),
	).toBe('reset-disposable')
	expect(
		resolveStaleLocalMigrationsAction({
			persistTo: '.wrangler/state',
			stale: ['0181-follow-recent-updates.sql'],
		}),
	).toBe('fail')
	expect(
		formatDisposableStaleLocalMigrationsReset({
			binding: 'APP_DB',
			persistTo: disposableE2ePersistPath,
			stale: ['0181-follow-recent-updates.sql'],
		}),
	).toContain('was reset automatically')
})

test('a renamed migration in disposable e2e persist is reset before apply', async () => {
	await using fixture = await createLocalD1Fixture()
	const persistTo = path.join(
		path.dirname(fixture.persistTo),
		disposableE2ePersistPath,
	)
	const e2eFixture = { ...fixture, persistTo }

	expect(applyMigrations(e2eFixture)).toMatchObject({ status: 0 })
	await rename(
		path.join(fixture.migrationsDir, '0002-widget-color.sql'),
		path.join(fixture.migrationsDir, '0003-widget-color.sql'),
	)
	const stale = runStaleCheck(e2eFixture)
	expect(stale.status).toBe(0)
	expect(stale.stderr).toContain('was reset automatically')
	expect(existsSync(persistTo)).toBe(false)
	expect(applyMigrations(e2eFixture)).toMatchObject({ status: 0 })
}, 120_000)

test('disposable e2e persist rebuilds only that port when migration SQL changes under the same filename', async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), 'kody-e2e-sql-hash-'))
	try {
		const migrationsDir = path.join(root, 'migrations')
		await mkdir(migrationsDir, { recursive: true })
		const migrationFile = path.join(
			migrationsDir,
			'0516-platform-oauth-preview.sql',
		)
		await writeFile(
			migrationFile,
			'CREATE TABLE preview_apps (id TEXT PRIMARY KEY);\n',
		)
		const targets = [{ binding: 'APP_DB', migrationsDir }] as const

		const portA = path.join(root, e2ePersistPathForPort('3847'))
		const portB = path.join(root, e2ePersistPathForPort('3848'))
		const devPersist = path.join(root, '.wrangler/state')
		for (const dir of [portA, portB, devPersist]) {
			const dbPath = e2eD1File(dir, 'APP_DB')
			await mkdir(path.dirname(dbPath), { recursive: true })
			using db = new DatabaseSync(dbPath)
			db.exec('CREATE TABLE d1_migrations (name TEXT PRIMARY KEY);')
			db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(
				'0516-platform-oauth-preview.sql',
			)
		}

		const initialFingerprint = computeLocalMigrationsFingerprint(targets)
		writeE2eMigrationsFingerprint(portA, initialFingerprint)
		writeE2eMigrationsFingerprint(portB, initialFingerprint)
		writeE2eMigrationsFingerprint(devPersist, initialFingerprint)

		expect(hasCurrentE2eMigrations(portA, targets)).toBe(true)
		expect(hasCurrentE2eMigrations(devPersist, targets)).toBe(false)
		expect(resetDisposableE2ePersistIfMigrationSqlChanged(portA, targets)).toBe(
			false,
		)

		// Edit SQL content under the exact same filename.
		await writeFile(
			migrationFile,
			'CREATE TABLE preview_apps (id TEXT PRIMARY KEY, registration_revision INTEGER);\n',
		)

		expect(hasCurrentE2eMigrations(portA, targets)).toBe(false)
		expect(resetDisposableE2ePersistIfMigrationSqlChanged(portA, targets)).toBe(
			true,
		)
		expect(existsSync(portA)).toBe(false)
		expect(existsSync(portB)).toBe(true)
		expect(existsSync(devPersist)).toBe(true)
		expect(
			resetDisposableE2ePersistIfMigrationSqlChanged(devPersist, targets),
		).toBe(false)
		expect(existsSync(devPersist)).toBe(true)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})
