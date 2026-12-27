import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { listMigrationNames } from './check-stale-local-migrations.ts'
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
import {
	currentManifest,
	hasLocalD1State,
	restoreMigrationSnapshot,
	saveMigrationSnapshot,
} from './local-migration-snapshots.ts'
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

// A state directory that already went through Wrangler has nothing to apply.
// Check all three ledgers by filename, just as Wrangler does. Any discrepancy
// goes through the normal stale-name checks, bookkeeping and migration
// commands.
export function hasCurrentLocalMigrations(persistTo: string) {
	return localMigrationTargets.every((target) =>
		hasCurrentLedger(persistTo, target),
	)
}

function hasCurrentLedger(
	persistTo: string,
	{ binding, migrationsDir }: (typeof localMigrationTargets)[number],
) {
	try {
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

function persistDirectory(persistArguments: ReadonlyArray<string>) {
	const last = persistArguments.at(-1)!
	return last.startsWith('--persist-to=')
		? last.slice('--persist-to='.length)
		: last
}

/**
 * GitHub runners keep their own migrated-database cache, and a from-scratch
 * run (`VALIDATE_NO_CACHE`) must replay every migration.
 */
function usesMigrationSnapshots(env: NodeJS.ProcessEnv) {
	return env.GITHUB_ACTIONS !== 'true' && env.VALIDATE_NO_CACHE !== 'true'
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

function main() {
	// `pnpm run dev` loads this file with `--env-file`. Create it here so a
	// fresh `migrate:local` has the file before Wrangler starts.
	const envFile = ensureWorkerEnvFile()
	if (envFile.created) {
		console.log(
			`Created ${workerEnvRelativePath} from ${workerEnvExampleRelativePath}`,
		)
	}
	const input = {
		argv: process.argv.slice(2),
		env: localPersistEnv(process.env, envFile.path),
	}
	const persistTo = persistDirectory(
		resolveLocalMigrationPersistArguments(input.argv, input.env),
	)
	const snapshots = usesMigrationSnapshots(process.env)
	const wasEmpty = !hasLocalD1State(persistTo)
	const manifest = currentManifest(localMigrationTargets)
	if (snapshots && wasEmpty) {
		try {
			const count = restoreMigrationSnapshot({
				persistTo,
				targets: localMigrationTargets,
			})
			if (count > 0) {
				console.log(`Restored ${count} local D1 migrations from a snapshot.`)
			}
		} catch (error) {
			console.warn('Could not restore a local D1 migration snapshot:', error)
		}
	}
	if (
		process.env.VALIDATE_NO_CACHE !== 'true' &&
		hasCurrentLocalMigrations(persistTo)
	) {
		console.log('All local D1 migrations are applied.')
		return
	}
	// The bookkeeping and stale-name steps repair state left by older checkouts.
	// A directory that started empty has none, so only pending applies run.
	const commands = wasEmpty
		? localMigrationTargets
				.filter((target) => !hasCurrentLedger(persistTo, target))
				.map((target) =>
					applyCommand(
						target,
						resolveLocalMigrationPersistArguments(input.argv, input.env),
					),
				)
		: buildLocalMigrationCommands(input)
	for (const command of commands) {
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
	if (snapshots && wasEmpty) {
		try {
			saveMigrationSnapshot({
				persistTo,
				targets: localMigrationTargets,
				manifest,
			})
		} catch (error) {
			console.warn('Could not save the local D1 migration snapshot:', error)
		}
	}
}

if (isExecutedDirectly(import.meta.url)) {
	main()
}
