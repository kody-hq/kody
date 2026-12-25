import { appendFile, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
	Miniflare,
	convertV4MiniflareOptions,
	type V4ModuleDefinition,
	type V4WorkerOptions,
} from 'miniflare'
import { isExecutedDirectly } from '../node-runtime.ts'
import { parseJsonc } from './resource-utils.ts'
import {
	releaseWorkerNames,
	type ReleaseWorker,
} from './worker-release-bundles.ts'

type Migration = { tag: string; new_sqlite_classes?: Array<string> }
type Config = {
	compatibility_date: string
	compatibility_flags: Array<string>
	migrations?: Array<Migration>
	env: {
		production: {
			migrations?: Array<Migration>
			services?: Array<{
				binding: string
				service: string
				entrypoint?: string
			}>
			durable_objects?: {
				bindings: Array<{
					name: string
					class_name: string
					script_name?: string
				}>
			}
			workflows?: Array<{
				binding: string
				name: string
				class_name: string
				script_name?: string
			}>
		}
	}
}

function moduleType(file: string): V4ModuleDefinition['type'] | undefined {
	if (/\.m?js$/.test(file)) return 'ESModule'
	if (file.endsWith('.wasm')) return 'CompiledWasm'
	if (/\.(?:css|md)$/.test(file)) return 'Text'
	return undefined
}

export async function bundleModules(directory: string, main: string) {
	const files = await readdir(directory, {
		recursive: true,
		withFileTypes: true,
	})
	const mainModule = path.join(directory, main)
	const modules: Array<V4ModuleDefinition> = [
		{ type: 'ESModule', path: mainModule },
	]
	for (const file of files) {
		if (!file.isFile()) continue
		const type = moduleType(file.name)
		const filePath = path.join(file.parentPath, file.name)
		if (type && filePath !== mainModule) modules.push({ type, path: filePath })
	}
	return modules
}

export function skewBindings(
	config: Config['env']['production'],
	worker: ReleaseWorker,
) {
	const workers = new Set<string>(Object.values(releaseWorkerNames))
	return {
		serviceBindings: Object.fromEntries(
			(config.services ?? [])
				.filter((service) => workers.has(service.service))
				.map((service) => [
					service.binding,
					{ name: service.service, entrypoint: service.entrypoint },
				]),
		),
		durableObjects: Object.fromEntries(
			(config.durable_objects?.bindings ?? [])
				.filter(
					(binding) => !binding.script_name || workers.has(binding.script_name),
				)
				.map((binding) => [
					binding.name,
					{
						className: binding.class_name,
						scriptName: binding.script_name,
						useSQLite: true,
					},
				]),
		),
		workflows: Object.fromEntries(
			(config.workflows ?? [])
				.filter(
					(binding) => !binding.script_name || workers.has(binding.script_name),
				)
				.map((binding) => [
					binding.binding,
					{
						name: binding.name,
						className: binding.class_name,
						scriptName: binding.script_name ?? releaseWorkerNames[worker],
					},
				]),
		),
	}
}

async function loadWorker(
	worker: ReleaseWorker,
	checkout: string,
	bundle: string,
) {
	const origin = worker === 'origin'
	const packageDir = origin ? 'worker' : worker + '-worker'
	const config = parseJsonc<Config>(
		await readFile(
			path.join(checkout, 'packages', packageDir, 'wrangler.jsonc'),
			'utf8',
		),
	)
	const directory = path.resolve(bundle, worker, origin ? 'server' : '')
	const options: V4WorkerOptions = {
		name: releaseWorkerNames[worker],
		modulesRoot: directory,
		modules: await bundleModules(
			directory,
			origin ? 'index.js' : worker + '-worker.js',
		),
		compatibilityDate: config.compatibility_date,
		compatibilityFlags: config.compatibility_flags,
		bindings: {
			APP_BASE_URL: 'https://skew.example.com',
			PACKAGE_APP_BASE_URL: 'https://packages.example.net',
			COOKIE_SECRET: 'local-skew-fixture',
			SENTRY_ENVIRONMENT: 'test',
			APP_COMMIT_SHA: worker,
		},
		...skewBindings(config.env.production, worker),
	}
	return {
		options,
		migrations: config.env.production.migrations ?? config.migrations ?? [],
	}
}

const platformMigrationRunbookUrl =
	'https://github.com/kody-hq/kody/blob/main/docs/contributing/production-deploy-operations.md#add-a-platform-durable-object-to-an-existing-candidate'

export type PendingPlatformMigration = {
	tag: string
	classes: Array<string>
	additiveOnly: boolean
}

function isAdditiveMigration(migration: Migration) {
	return (
		Boolean(migration.new_sqlite_classes?.length) &&
		!Object.keys(migration).some(
			(key) => key !== 'tag' && key !== 'new_sqlite_classes',
		)
	)
}

export function pendingPlatformMigrations(
	previous: Array<Migration>,
	current: Array<Migration>,
): Array<PendingPlatformMigration> {
	if (
		!previous.length ||
		current.length <= previous.length ||
		!isDeepStrictEqual(current.slice(0, previous.length), previous)
	)
		return []
	return current.slice(previous.length).map((migration) => ({
		tag: migration.tag,
		classes: migration.new_sqlite_classes ?? [],
		additiveOnly: isAdditiveMigration(migration),
	}))
}

export function formatPlatformMigrationApprovalNotice(
	pending: ReadonlyArray<PendingPlatformMigration>,
) {
	if (!pending.length) return null
	const tags = pending.map((migration) => migration.tag)
	const tagList = tags.join(', ')
	const singleAdditive = pending.length === 1 && pending[0]?.additiveOnly
	const candidateStep = singleAdditive
		? `Run Deploy manually with candidate_platform_tag=${tags[0]} for the fixed CI candidate, then run Production Worker Operations (migrate-platform) for production.`
		: `The fixed CI candidate gate fails closed here (it only accepts a single additive new_sqlite_classes tag via candidate_platform_tag; multiple pending tags or removals/renames/transfers cannot be approved one at a time via candidate_platform_tag). Follow the runbook before merging.`
	const message = `Pending platform Durable Object migration tag(s): ${tagList}. Regular main deploys will stop at the fixed CI candidate until approved. ${candidateStep} Runbook: ${platformMigrationRunbookUrl}`
	const gateLines = singleAdditive
		? [
				`- **Approval gates (both required after merge):**`,
				`  1. Fixed CI candidate: run **Deploy** manually with \`candidate_platform_tag\` set to \`${tags[0]}\`.`,
				`  2. Production: run **Production Worker Operations** (\`migrate-platform\`), then rerun **Deploy** with \`candidate_platform_tag\` empty.`,
			]
		: [
				`- **Candidate gate fails closed:** \`candidate_platform_tag\` only accepts a single additive \`new_sqlite_classes\` tag; multiple pending tags or non-additive migrations (removals, renames, transfers) cannot be approved one at a time through \`candidate_platform_tag\`.`,
			]
	const summaryLines = [
		'### Platform Durable Object migration approval required',
		'',
		`- **Pending tag(s):** ${tags.map((tag) => `\`${tag}\``).join(', ')}`,
		...pending
			.filter((migration) => migration.classes.length > 0)
			.map(
				(migration) =>
					`- **New SQLite class(es) in \`${migration.tag}\`:** ${migration.classes.map((name) => `\`${name}\``).join(', ')}`,
			),
		...gateLines,
		`- **Runbook:** [Add a platform Durable Object to an existing candidate](${platformMigrationRunbookUrl})`,
		'',
	]
	return {
		warningLine: `::warning title=Platform Durable Object migration requires manual approval::${message}`,
		plainMessage: message,
		summaryMarkdown: summaryLines.join('\n'),
	}
}

// Approved platform migrations run before either caller can deploy. Allow
// only newly appended SQLite classes to be absent from the previous platform.
export function addedPlatformClasses(
	previous: Array<Migration>,
	current: Array<Migration>,
) {
	const added = new Set<string>()
	if (
		!previous.length ||
		!isDeepStrictEqual(current.slice(0, previous.length), previous)
	)
		return added
	for (const migration of current.slice(previous.length)) {
		if (
			!migration.new_sqlite_classes?.length ||
			Object.keys(migration).some(
				(key) => key !== 'tag' && key !== 'new_sqlite_classes',
			)
		)
			return new Set<string>()
		for (const name of migration.new_sqlite_classes) added.add(name)
	}
	return added
}

export function callerForPreviousPlatform(
	caller: V4WorkerOptions,
	added: ReadonlySet<string>,
) {
	if (!added.size) return caller
	const durableObjects = { ...caller.durableObjects }
	for (const [name, binding] of Object.entries(durableObjects)) {
		if (
			typeof binding === 'object' &&
			binding.scriptName === releaseWorkerNames.platform &&
			added.has(binding.className)
		)
			delete durableObjects[name]
	}
	return { ...caller, durableObjects }
}

// A request without a WebSocket upgrade initializes the SQLite storage on
// both room classes without joining a room or requiring any other services.
async function probeRoom(
	runtime: Miniflare,
	worker: string | undefined,
	binding: 'FILE_ROOM' | 'CHAT_ROOM',
) {
	const namespace = await runtime.getDurableObjectNamespace(binding, worker)
	const id = namespace.idFromName('release-skew')
	const room = await namespace.get(id).fetch('https://skew.example.com/')
	if (room.status !== 404 || (await room.text()) !== 'Not found')
		throw new Error(
			`${worker} could not reach the platform ${binding} binding.`,
		)
	return id.toString()
}

export async function checkWorkerSkew(workers: Array<V4WorkerOptions>) {
	const runtime = new Miniflare(convertV4MiniflareOptions({ workers }))
	try {
		const origin = await runtime.getWorker(releaseWorkerNames.origin)
		const response = await origin.fetch(
			'https://packages.example.net/__runtime/health',
		)
		const health = (await response.json()) as {
			status?: string
			commitSha?: string
		}
		if (
			!response.ok ||
			health.status !== 'ok' ||
			health.commitSha !== 'runtime'
		)
			throw new Error(
				'Origin did not reach the runtime Worker through its named service.',
			)
		await probeRoom(runtime, releaseWorkerNames.origin, 'FILE_ROOM')
		const chatRoomIds = new Set<string>()
		for (const { name, durableObjects } of workers) {
			if (!durableObjects?.CHAT_ROOM) continue
			chatRoomIds.add(await probeRoom(runtime, name, 'CHAT_ROOM'))
		}
		if (chatRoomIds.size > 1)
			throw new Error('Workers resolved different ChatRoom namespaces.')
	} finally {
		await runtime.dispose()
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const [current, previousCheckout, previous] = process.argv.slice(2)
	if (!current || !previousCheckout || !previous)
		throw new Error(
			'Expected current bundle, previous checkout and previous bundle paths.',
		)
	const [
		{ options: origin },
		{ options: platform, migrations },
		{ options: runtime },
		{ options: oldOrigin },
		{ options: oldPlatform, migrations: previousMigrations },
		{ options: oldRuntime },
	] = await Promise.all([
		loadWorker('origin', '.', current),
		loadWorker('platform', '.', current),
		loadWorker('runtime', '.', current),
		loadWorker('origin', previousCheckout, previous),
		loadWorker('platform', previousCheckout, previous),
		loadWorker('runtime', previousCheckout, previous),
	])
	const added = addedPlatformClasses(previousMigrations, migrations)
	const pending = pendingPlatformMigrations(previousMigrations, migrations)
	const compatibleOrigin = callerForPreviousPlatform(origin, added)
	const compatibleRuntime = callerForPreviousPlatform(runtime, added)
	if (added.size) {
		// A rollback can restore runtime before origin, but the approved
		// migration is already part of the starting platform version.
		await checkWorkerSkew([origin, platform, oldRuntime])
		await checkWorkerSkew([origin, platform, runtime])
		console.log(
			`Checked ${[...added].join(', ')} on the migrated platform with both runtime versions. Comparisons with the previous platform omit only these new classes.`,
		)
	}
	const notice = formatPlatformMigrationApprovalNotice(pending)
	if (notice) {
		console.log(
			process.env.GITHUB_ACTIONS === 'true'
				? notice.warningLine
				: notice.plainMessage,
		)
		if (process.env.GITHUB_STEP_SUMMARY) {
			await appendFile(process.env.GITHUB_STEP_SUMMARY, notice.summaryMarkdown)
		}
	}
	await checkWorkerSkew([compatibleOrigin, oldPlatform, oldRuntime])
	console.log('New origin accepted previous platform and runtime bundles.')
	await checkWorkerSkew([oldOrigin, platform, runtime])
	console.log('Previous origin accepted new platform and runtime bundles.')
	await checkWorkerSkew([oldOrigin, platform, oldRuntime])
	console.log('Previous origin accepted new platform with previous runtime.')
	await checkWorkerSkew([compatibleOrigin, oldPlatform, compatibleRuntime])
	console.log('New origin accepted previous platform with new runtime.')
}
