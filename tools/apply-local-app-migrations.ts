import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
	isDisposableLocalPersistPath,
	listMigrationNames,
	resetDisposableE2ePersist,
} from './check-stale-local-migrations.ts'
import {
	ensureWorkerEnvFile,
	workerEnvExampleRelativePath,
	workerEnvRelativePath,
} from './ensure-dev.ts'
import {
	e2eD1File,
	localPersistEnv,
	resolveLocalD1PersistPath,
} from './local-d1-persist.ts'
import { isExecutedDirectly } from './node-runtime.ts'
import { jobsWorkerWranglerConfigPath } from './wrangler-env-config.ts'

const workerEnvFileArgument = `--env-file=${workerEnvRelativePath}`

function localPersistenceArguments(arguments_: ReadonlyArray<string>) {
	const allowed: Array<string> = []
	for (let index = 0; index < arguments_.length; index += 1) {
		const argument = arguments_[index]!
		if (argument.startsWith('--persist-to=')) {
			allowed.push(argument)
			continue
		}
		if (argument === '--persist-to' && arguments_[index + 1]) {
			allowed.push(argument, arguments_[index + 1]!)
			index += 1
			continue
		}
		throw new Error(
			`Unsupported local migration argument: ${argument}. Only --persist-to is allowed.`,
		)
	}
	return allowed
}

export function resolveLocalMigrationPersistArguments(
	argv: ReadonlyArray<string>,
	env: NodeJS.ProcessEnv = process.env,
) {
	const passthrough = localPersistenceArguments(argv)
	const hasPersist = passthrough.some(
		(argument) =>
			argument === '--persist-to' || argument.startsWith('--persist-to='),
	)
	if (hasPersist) return passthrough
	return ['--persist-to', resolveLocalD1PersistPath({ env })]
}

/**
 * Wrangler config `migrations_dir` for each local binding, resolved from the
 * repo root. The stale-name check compares `d1_migrations` against these.
 */
const localMigrationTargets = [
	{
		binding: 'APP_DB',
		migrationsDir: 'packages/worker/migrations',
		configArguments: [],
	},
	{
		binding: 'AUDIT_DB',
		migrationsDir: 'packages/worker/audit-migrations',
		configArguments: [],
	},
	{
		binding: 'JOBS_DB',
		migrationsDir: 'packages/jobs-worker/migrations',
		configArguments: ['--config', jobsWorkerWranglerConfigPath],
	},
] as const

export type LocalMigrationTarget = {
	readonly binding: string
	readonly migrationsDir: string
	readonly configArguments: ReadonlyArray<string>
}

const e2eMigrationsFingerprintFilename = 'e2e-migrations-fingerprint.sha256'

export function computeLocalMigrationsFingerprint(
	targets: ReadonlyArray<
		Pick<LocalMigrationTarget, 'binding' | 'migrationsDir'>
	> = localMigrationTargets,
) {
	const hash = createHash('sha256')
	for (const { binding, migrationsDir } of targets) {
		hash.update(`binding:${binding}\n`)
		const files = listMigrationNames(migrationsDir).sort()
		for (const file of files) {
			const content = readFileSync(path.join(migrationsDir, file))
			hash.update(`file:${file}:${content.byteLength}\n`)
			hash.update(content)
			hash.update('\n')
		}
	}
	return hash.digest('hex')
}

export function e2eMigrationsFingerprintPath(persistTo: string) {
	return path.join(persistTo, 'v3', 'd1', e2eMigrationsFingerprintFilename)
}

export function readE2eMigrationsFingerprint(persistTo: string) {
	if (!isDisposableLocalPersistPath(persistTo)) return null
	try {
		return readFileSync(e2eMigrationsFingerprintPath(persistTo), 'utf8').trim()
	} catch {
		return null
	}
}

export function writeE2eMigrationsFingerprint(
	persistTo: string,
	fingerprint: string,
) {
	if (!isDisposableLocalPersistPath(persistTo)) return
	if (!existsSync(persistTo)) return
	const targetPath = e2eMigrationsFingerprintPath(persistTo)
	mkdirSync(path.dirname(targetPath), { recursive: true })
	writeFileSync(targetPath, `${fingerprint}\n`)
}

/**
 * Rebuild a disposable e2e persist directory when pending migration SQL
 * changed under the same filename (or when an older e2e state predates the
 * fingerprint file). Never touches non-disposable development state.
 */
export function resetDisposableE2ePersistIfMigrationSqlChanged(
	persistTo: string,
	targets: ReadonlyArray<
		Pick<LocalMigrationTarget, 'binding' | 'migrationsDir'>
	> = localMigrationTargets,
) {
	if (!isDisposableLocalPersistPath(persistTo)) return false
	if (!existsSync(persistTo)) return false
	const expected = computeLocalMigrationsFingerprint(targets)
	const recorded = readE2eMigrationsFingerprint(persistTo)
	if (recorded === expected) return false
	const hasAnyDb = targets.some(({ binding }) =>
		existsSync(e2eD1File(persistTo, binding)),
	)
	if (!recorded && !hasAnyDb) return false
	resetDisposableE2ePersist(persistTo)
	return true
}

// A restored browser database has already gone through Wrangler. Check both
// the SQL content fingerprint and all three ledgers by filename. Any
// discrepancy goes through the normal stale-name checks, reset, and apply.
export function hasCurrentE2eMigrations(
	persistTo: string,
	targets: ReadonlyArray<
		Pick<LocalMigrationTarget, 'binding' | 'migrationsDir'>
	> = localMigrationTargets,
) {
	if (!isDisposableLocalPersistPath(persistTo)) return false
	try {
		if (
			readE2eMigrationsFingerprint(persistTo) !==
			computeLocalMigrationsFingerprint(targets)
		) {
			return false
		}
		return targets.every(({ binding, migrationsDir }) => {
			using db = new DatabaseSync(e2eD1File(persistTo, binding), {
				readOnly: true,
			})
			const files = listMigrationNames(migrationsDir).sort()
			const rows = db
				.prepare('SELECT name FROM d1_migrations ORDER BY name')
				.all()
			return (
				files.length > 0 &&
				rows.length === files.length &&
				rows.every(({ name }, i) => name === files[i])
			)
		})
	} catch {
		return false
	}
}

function staleCheckCommand(
	target: (typeof localMigrationTargets)[number],
	persistArguments: ReadonlyArray<string>,
) {
	return [
		'tools/check-stale-local-migrations.ts',
		'--binding',
		target.binding,
		'--migrations-dir',
		target.migrationsDir,
		...target.configArguments,
		...persistArguments,
	]
}

function applyCommand(
	target: (typeof localMigrationTargets)[number],
	persistArguments: ReadonlyArray<string>,
) {
	return [
		workerEnvFileArgument,
		'./wrangler-env.ts',
		'd1',
		'migrations',
		'apply',
		target.binding,
		'--local',
		...target.configArguments,
		...persistArguments,
	]
}

/**
 * APP_DB, AUDIT_DB, and JOBS_DB migrations for one local persist directory.
 * Bookkeeping reset stays APP_DB-only; it rewrites pre-squash `d1_migrations`
 * rows before the stale-name checks. All three stale checks run before any
 * apply so a disposable e2e reset cannot wipe a binding that already applied.
 * Durable local state still fails when it records a migration name that is
 * no longer on disk. `0090-teams-credential-org-binding.sql` rewrites API
 * token scopes in SQL. The same map lives in
 * `packages/worker/src/api-tokens/legacy-scope-rewrite.ts`.
 */
export function buildLocalMigrationCommands(input: {
	argv: ReadonlyArray<string>
	env?: NodeJS.ProcessEnv
}) {
	const persistArguments = resolveLocalMigrationPersistArguments(
		input.argv,
		input.env,
	)
	return [
		['tools/ci/reset-migration-bookkeeping.ts', '--local', ...persistArguments],
		...localMigrationTargets.map((target) =>
			staleCheckCommand(target, persistArguments),
		),
		...localMigrationTargets.map((target) =>
			applyCommand(target, persistArguments),
		),
	]
}

/**
 * Wrangler killed by a signal or a spawn error leaves no output of its own,
 * so name the step and why it ended (#5069).
 */
export function describeChildExit(
	label: string,
	result: {
		status: number | null
		signal: NodeJS.Signals | null
		error?: Error
	},
) {
	const reason = result.error
		? `failed to run: ${result.error.message}`
		: result.signal
			? `was killed by ${result.signal}`
			: `exited with code ${result.status}`
	return `${label} ${reason}.`
}

function runNode(arguments_: ReadonlyArray<string>) {
	// Stream output: Wrangler's migration tables outgrow any fixed spawnSync
	// buffer (ENOBUFS). No stdin keeps Wrangler from prompting to confirm.
	return spawnSync(process.execPath, arguments_, {
		cwd: process.cwd(),
		env: process.env,
		stdio: ['ignore', 'inherit', 'inherit'],
	})
}

function extractPersistPath(persistArguments: ReadonlyArray<string>) {
	let persistTo: string | null = null
	for (let index = 0; index < persistArguments.length; index += 1) {
		const argument = persistArguments[index]!
		if (argument.startsWith('--persist-to=')) {
			persistTo = argument.slice('--persist-to='.length)
		} else if (argument === '--persist-to' && persistArguments[index + 1]) {
			persistTo = persistArguments[index + 1]!
			index += 1
		}
	}
	return persistTo
}

function main() {
	// `pnpm run dev` loads this file with `--env-file`. Create it here so a
	// fresh `migrate:local` has the file before Wrangler starts.
	const envFile = ensureWorkerEnvFile()
	if (envFile.created) {
		console.log(
			`Created ${workerEnvRelativePath} from ${workerEnvExampleRelativePath}`,
		)
	}
	const env = localPersistEnv(process.env, envFile.path)
	const argv = process.argv.slice(2)
	const persistTo = extractPersistPath(
		resolveLocalMigrationPersistArguments(argv, env),
	)
	if (persistTo && resetDisposableE2ePersistIfMigrationSqlChanged(persistTo)) {
		console.error(
			`Local disposable e2e migration SQL changed in ${persistTo}; reset that port's state to rebuild cleanly.`,
		)
	}
	const fingerprintBefore =
		persistTo && isDisposableLocalPersistPath(persistTo)
			? computeLocalMigrationsFingerprint()
			: null
	for (const command of buildLocalMigrationCommands({ argv, env })) {
		const result = runNode(command)
		if (result.status !== 0) {
			console.error(
				describeChildExit(
					`Local migration step \`${command.join(' ')}\``,
					result,
				),
			)
			process.exitCode = result.status ?? 1
			return
		}
	}
	if (
		persistTo &&
		fingerprintBefore &&
		computeLocalMigrationsFingerprint() === fingerprintBefore
	) {
		writeE2eMigrationsFingerprint(persistTo, fingerprintBefore)
	}
}

if (isExecutedDirectly(import.meta.url)) {
	main()
}
