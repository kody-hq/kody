import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { fstatSync, readSync } from 'node:fs'
import { mkdtempDisposable, open, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveLocalBinary } from '../node-runtime.ts'
import {
	inspectOriginProductionScriptState,
	previewFleetScriptNames,
} from './origin-production-deploy-state.ts'
import { cloudflareApiRequest } from './resource-utils.ts'
import {
	deployPackageAppRelease,
	waitForPackageAppFront,
} from './package-app-release.ts'
import {
	promoteWorkerVersion,
	readLiveWorkerVersion,
	uploadWorkerVersion,
} from './split-worker-deploy.ts'
import {
	readReleaseBundles,
	releaseWorkers,
	stageReleaseConfig,
	type ReleaseWorker,
} from './worker-release-bundles.ts'

import {
	prRehearsalStackNames,
	prRehearsalStackPattern,
	releasePreviewNames,
	type PrRehearsalStack,
} from './preview-resources.ts'

export const candidateStack = releasePreviewNames.candidate
export const rehearsalStack = releasePreviewNames.rehearsal
export const rehearsalProbeStack = releasePreviewNames.rehearsalGate
export type CandidateStack =
	| typeof candidateStack
	| typeof rehearsalStack
	| typeof rehearsalProbeStack
	| PrRehearsalStack

export function resolvePrRehearsalStacks(ref: string, isolated: boolean) {
	const pr = /^refs\/pull\/([1-9]\d*)\/merge$/.exec(ref)?.[1]
	if (!pr) throw new Error('Expected a pull request merge ref for rehearsal.')
	if (!isolated) return { gate: rehearsalProbeStack, target: rehearsalStack }
	return prRehearsalStackNames(pr)
}

function assertCandidateStack(name: string): asserts name is CandidateStack {
	if (
		name !== candidateStack &&
		name !== rehearsalStack &&
		name !== rehearsalProbeStack &&
		!prRehearsalStackPattern.test(name)
	)
		throw new Error('Only isolated release preview scripts are allowed.')
}

export function candidateWorkerName(
	stack: CandidateStack,
	worker: ReleaseWorker,
) {
	assertCandidateStack(stack)
	switch (worker) {
		case 'origin':
			return stack
		case 'runtime':
			return `${stack}-runtime`
		case 'platform':
			return `${stack}-platform`
		default:
			throw new Error('Unknown release Worker.')
	}
}

export function candidateAccount() {
	const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: apiToken } =
		process.env
	if (
		!accountId ||
		accountId !== process.env.CI_CLOUDFLARE_ACCOUNT_ID ||
		!apiToken ||
		process.env.CLOUDFLARE_ENV !== 'preview'
	)
		throw new Error(
			'Candidate operations require the CI account in preview mode.',
		)
	return { accountId, apiToken }
}

export function candidateArtifactsToken() {
	const token = process.env.CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN?.trim()
	if (!token)
		throw new Error(
			'Set the repository Actions secret CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN to an Artifacts-only Cloudflare token.',
		)
	return token
}

function candidateArtifactsUploadOptions(artifactsToken: string) {
	return {
		env: {
			...process.env,
			CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN: artifactsToken,
			CLOUDFLARE_ARTIFACTS_API_TOKEN: undefined,
		},
		args: [
			'--secrets-file',
			fileURLToPath(new URL('./candidate-artifacts.env', import.meta.url)),
		],
	}
}

export async function inspectCandidateTopology(stack: CandidateStack) {
	assertCandidateStack(stack)
	const state = await inspectOriginProductionScriptState({
		...candidateAccount(),
		scriptNames: previewFleetScriptNames(stack),
		onTopology(topology) {
			console.log(`Isolated ${stack} topology: ${JSON.stringify(topology)}`)
		},
	})
	const reason = state.reason.startsWith('Cloudflare script probe failed')
		? 'Cloudflare script probe failed.'
		: state.reason
	return `${state.mode}: ${reason}`
}

const maxCandidateStderrChars = 2_000
const maxCandidateStderrLines = 40
const maxCandidateStderrReadBytes = 8_192
const sensitiveEnvNamePattern =
	/(TOKEN|SECRET|KEY|PASSWORD|PASS|AUTH|CREDENTIAL|COOKIE)/i

function readFdTail(fd: number, maxBytes: number) {
	const { size } = fstatSync(fd)
	if (size <= 0) return ''
	const length = Math.min(size, maxBytes)
	const offset = size - length
	const buffer = Buffer.allocUnsafe(length)
	const bytesRead = readSync(fd, buffer, 0, length, offset)
	const text = buffer.subarray(0, bytesRead).toString('utf8')
	if (offset === 0) return text
	const firstNewline = text.indexOf('\n')
	return firstNewline === -1 ? '' : text.slice(firstNewline + 1)
}

function redactCandidateStderr(stderr: string, env: NodeJS.ProcessEnv) {
	let redacted = stderr
		.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
		.replace(
			/\b(authorization|x-api-key|api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;]{6,}["']?/gi,
			'$1=[REDACTED]',
		)
	const secretValues = Object.entries(env)
		.filter(
			([name, value]) =>
				sensitiveEnvNamePattern.test(name) &&
				typeof value === 'string' &&
				value.length >= 6,
		)
		.map(([, value]) => value!)
		.sort((left, right) => right.length - left.length)
	for (const value of secretValues) {
		redacted = redacted.replaceAll(value, '[REDACTED]')
	}
	redacted = redacted.trim()
	if (redacted.length > maxCandidateStderrChars)
		redacted = `...\n${redacted.slice(-maxCandidateStderrChars)}`
	const lines = redacted.split(/\r?\n/)
	if (lines.length <= maxCandidateStderrLines) return redacted
	return `...\n${lines.slice(-maxCandidateStderrLines).join('\n')}`
}

// The two temporary fleets can be provisioning at the same time. Stream
// diagnostics to separate files so even large migration logs stay bounded.
export async function runCandidateCommand(
	args: Array<string>,
	{
		env = process.env,
		captureOutput = false,
		command = process.execPath,
		failurePrefix,
	}: {
		env?: NodeJS.ProcessEnv
		captureOutput?: boolean
		command?: string
		failurePrefix?: string
	} = {},
) {
	await using directory = await mkdtempDisposable(
		path.join(tmpdir(), 'kody-candidate-'),
	)
	await using stderr = await open(path.join(directory.path, 'stderr.log'), 'w+')
	const output = path.join(directory.path, 'stdout.log')
	await using stdout = captureOutput ? await open(output, 'w') : null
	let cause: Error
	try {
		const child = spawn(command, args, {
			env,
			stdio: ['ignore', stdout?.fd ?? 'ignore', stderr.fd],
		})
		const [status, signal] = await once(child, 'close')
		if (status === 0) return captureOutput ? await readFile(output, 'utf8') : ''
		cause = Object.assign(
			new Error(signal ? `signal ${signal}` : `exit ${status}`),
			{ status, signal },
		)
	} catch (error) {
		// Spawn errors can include unredacted arguments in their own properties.
		const message = error instanceof Error ? error.message : String(error)
		cause = new Error(redactCandidateStderr(message, env))
	}
	const detail = redactCandidateStderr(
		readFdTail(stderr.fd, maxCandidateStderrReadBytes),
		env,
	)
	const summary = args
		.slice(0, args[1] === 'd1' ? 5 : args[2] === '--worker-name' ? 4 : 2)
		.join(' ')
	const prefix =
		failurePrefix ?? `Isolated candidate command failed: ${summary}`
	const message = `${redactCandidateStderr(prefix, env)} (${cause.message})`
	throw new Error(detail ? `${message}:\n${detail}` : `${message}.`, { cause })
}

function outputs(stdout: string) {
	return new Map(
		stdout.split('\n').flatMap((line) => {
			const match = /^(\w+)=(.*)$/.exec(line)
			return match ? [[match[1]!, match[2]!] as const] : []
		}),
	)
}

export function assertCandidateBindings(
	config: Record<string, unknown>,
	stack: CandidateStack,
) {
	assertCandidateStack(stack)
	const bindings = [
		...((config.services ?? []) as Array<{ service: string }>).map(
			(binding) => binding.service,
		),
		...(
			(
				(config.durable_objects ?? {}) as {
					bindings?: Array<{ script_name?: string }>
				}
			).bindings ?? []
		).flatMap((binding) => (binding.script_name ? [binding.script_name] : [])),
		...((config.workflows ?? []) as Array<{ script_name?: string }>).flatMap(
			(binding) => (binding.script_name ? [binding.script_name] : []),
		),
	]
	const allowed = new Set([
		stack,
		`${stack}-platform`,
		`${stack}-runtime`,
		`${stack}-jobs`,
		`${stack}-highlight`,
		`${stack}-push-queue`,
		`${stack}-app-compute`,
	])
	if (
		bindings.some((name) => !allowed.has(name)) ||
		config.routes ||
		config.route
	)
		throw new Error(
			'Candidate config references a non-candidate script or route.',
		)
}

export class IncompatibleRehearsalMigrationHistory extends Error {}

export function needsAdditiveRehearsalMigration(
	migrations: Array<Record<string, unknown>>,
	appliedTag: unknown,
) {
	const tags = migrations.map(({ tag }) => tag)
	const applied = tags.indexOf(appliedTag)
	if (
		tags.some((tag) => typeof tag !== 'string' || !tag) ||
		new Set(tags).size !== tags.length
	)
		throw new Error(
			'Cannot establish the installed rehearsal migration history.',
		)
	if (typeof appliedTag !== 'string' || applied < 0)
		throw new IncompatibleRehearsalMigrationHistory(
			'Cannot establish the installed rehearsal migration history.',
		)

	const pending = migrations.slice(applied + 1)
	for (const { tag, ...changes } of pending) {
		const entries = Object.entries(changes)
		if (
			!entries.length ||
			entries.some(
				([kind, classes]) =>
					(kind !== 'new_sqlite_classes' && kind !== 'new_classes') ||
					!Array.isArray(classes) ||
					!classes.length ||
					classes.some((name) => typeof name !== 'string' || !name),
			)
		)
			throw new Error(
				`Refusing non-additive rehearsal migration: ${String(tag)}.`,
			)
	}
	return pending.length > 0
}

async function candidateOrigins(stack: CandidateStack) {
	assertCandidateStack(stack)
	const result = await cloudflareApiRequest<{ subdomain: string }>({
		...candidateAccount(),
		pathname: '/workers/subdomain',
	})
	const subdomain = result.result?.subdomain
	if (!subdomain || !/^[a-z\d-]+$/.test(subdomain))
		throw new Error('CI account has no workers.dev subdomain.')
	return {
		origin: `https://${stack}.${subdomain}.workers.dev`,
		api: `https://${stack}-api.${subdomain}.workers.dev`,
	}
}

export async function prepareCandidateStack(input: {
	stack: CandidateStack
	root: string
	tree: string
	commit: string
	requireExisting?: boolean
	migrateRehearsal?: boolean
	approvedPlatformTag?: string
}) {
	const { stack, root, tree, commit } = input
	const started = performance.now()
	assertCandidateStack(stack)
	if (input.migrateRehearsal && stack === candidateStack)
		throw new Error('Automatic migrations are only allowed for rehearsals.')
	const { approvedPlatformTag } = input
	if (
		approvedPlatformTag &&
		(stack !== candidateStack ||
			process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
			process.env.GITHUB_REF !== 'refs/heads/main' ||
			process.env.GITHUB_SHA !== commit)
	)
		throw new Error(
			'Candidate platform migrations require a manual Deploy of the selected main commit.',
		)
	const artifactsToken = candidateArtifactsToken()
	const account = candidateAccount()
	await readReleaseBundles(root, tree)
	const origins = await candidateOrigins(stack)
	const origin = `packages/worker/wrangler-${stack}.generated.json`
	const runtime = `packages/runtime-worker/wrangler-${stack}.generated.json`
	const platform = `packages/platform-worker/wrangler-${stack}.generated.json`
	const bootstrap = `packages/platform-worker/wrangler-${stack}-bootstrap.generated.json`
	const resources = outputs(
		await runCandidateCommand(
			[
				'tools/ci/preview-resources.ts',
				'ensure',
				'--worker-name',
				stack,
				'--out-config',
				origin,
			],
			{ captureOutput: true },
		),
	)
	const mode = resources.get('origin_deploy_mode')
	const entry = resources.get('origin_entry')
	const reason = resources.get('origin_deploy_reason')
	const plan = `${mode ?? 'unknown'} (${entry ?? 'unknown'} entry): ${reason ?? 'No classifier reason reported.'}`
	if (approvedPlatformTag && mode !== 'steady')
		throw new Error('Only an existing candidate platform can be migrated.')
	if (input.requireExisting && mode !== 'steady')
		throw new Error(
			`Run a normal rehearsal to establish a live baseline first. Preview plan: ${plan}`,
		)
	if (prRehearsalStackPattern.test(stack) && mode !== 'fresh')
		throw new Error('An isolated PR rehearsal must start with a fresh fleet.')
	if (entry !== 'slim' || (mode !== 'fresh' && mode !== 'steady'))
		throw new Error(
			`Candidate stack must be fresh or use the split Worker topology. Preview plan: ${plan}`,
		)
	for (const [worker, config, sibling] of [
		['runtime', runtime, 'platform'],
		['platform', platform, 'runtime'],
	] as const) {
		await runCandidateCommand([
			`tools/ci/${worker}-worker-config.ts`,
			'generate',
			'--env',
			'preview',
			'--main-config',
			origin,
			'--worker-name',
			`${stack}-${worker}`,
			`--${sibling}-worker-name`,
			`${stack}-${sibling}`,
			'--main-worker-name',
			stack,
			'--out-config',
			config,
			...(worker === 'platform'
				? ['--out-platform-bootstrap-config', bootstrap]
				: []),
		])
	}
	for (const binding of ['APP_DB', 'AUDIT_DB'])
		await runCandidateCommand([
			'wrangler-env.ts',
			'd1',
			'migrations',
			'apply',
			binding,
			'--remote',
			'--config',
			origin,
		])

	const generated = { origin, platform, runtime }
	const tag = `candidate-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}-${stack}`
	const command = resolveLocalBinary('wrangler')
	const artifacts = candidateArtifactsUploadOptions(artifactsToken)
	async function target(
		worker: ReleaseWorker,
		generatedPath = generated[worker],
	) {
		const config = await stageReleaseConfig({
			root,
			worker,
			generatedPath,
			buildTree: tree,
			envName: 'preview',
			configName: `release.${stack}.wrangler.json`,
		})
		const staged = JSON.parse(await readFile(config, 'utf8')) as {
			migrations?: Array<Record<string, unknown>>
		}
		assertCandidateBindings(staged, stack)
		return {
			command,
			env: artifacts.env,
			tag,
			migrations: staged.migrations,
			args: [
				'deploy',
				'--config',
				config,
				'--name',
				candidateWorkerName(stack, worker),
				'--var',
				`APP_COMMIT_SHA:${commit}`,
				...artifacts.args,
			],
		}
	}
	function deployBundle(
		prepared: Awaited<ReturnType<typeof target>>,
		failurePrefix: string,
	) {
		return runCandidateCommand(prepared.args, {
			command: prepared.command,
			env: prepared.env,
			failurePrefix,
		})
	}
	function deploy(name: string, config: string) {
		return runCandidateCommand([
			'wrangler-env.ts',
			'deploy',
			'--name',
			name,
			'--config',
			config,
			'--var',
			`APP_COMMIT_SHA:${commit}`,
		])
	}
	const jobsDatabase = resources.get('jobs_d1_database_name')
	const repoBucket = resources.get('repo_session_blobs_bucket_name')
	if (!jobsDatabase || !repoBucket)
		throw new Error('Missing isolated candidate data bindings.')
	const jobs = outputs(
		await runCandidateCommand(
			[
				'tools/ci/jobs-worker-resources.ts',
				'ensure',
				'--env',
				'preview',
				'--worker-name',
				`${stack}-jobs`,
				'--host-worker-name',
				stack,
				'--jobs-d1-name',
				jobsDatabase,
				'--out-config',
				`packages/jobs-worker/wrangler-${stack}.generated.json`,
			],
			{ captureOutput: true },
		),
	)
	const jobsConfig = jobs.get('jobs_wrangler_config')
	if (!jobsConfig) throw new Error('Missing candidate jobs configuration.')
	await runCandidateCommand([
		'wrangler-env.ts',
		'd1',
		'migrations',
		'apply',
		'JOBS_DB',
		'--remote',
		'--config',
		jobsConfig,
	])

	// Retry heals a stack interrupted between infrastructure and secrets.
	const edgeName = `${stack}-api`
	const edgeConfig = `packages/api-worker/wrangler-${stack}.generated.json`
	if (mode === 'fresh') {
		await deploy(
			`${stack}-highlight`,
			'packages/highlight-worker/wrangler.jsonc',
		)
		await deploy(
			`${stack}-push-queue`,
			'packages/push-queue-worker/wrangler.jsonc',
		)
		const jobsBootstrap = jobs.get('jobs_wrangler_bootstrap_config')
		if (!jobsBootstrap)
			throw new Error('Missing candidate jobs bootstrap configuration.')
		await deploy(`${stack}-jobs`, jobsBootstrap)
		for (const [worker, config] of [
			['platform', bootstrap],
			['runtime', runtime],
			['platform', platform],
			['origin', origin],
		] as const) {
			const prepared = await target(worker, config)
			await deployBundle(prepared, `Could not bootstrap candidate ${worker}`)
		}
	}
	const edge = await cloudflareApiRequest<{
		bindings: Array<{
			type: string
			name: string
			service?: string
			entrypoint?: string
		}>
	}>({
		...account,
		pathname: `/workers/scripts/${edgeName}/settings`,
	}).catch((error: unknown) => {
		if (
			error instanceof Error &&
			error.message.startsWith('Cloudflare API request failed (404):')
		)
			return { result: null }
		throw error
	})
	if (!edge.result) {
		await deploy(`${stack}-jobs`, jobsConfig)
		const env = {
			...artifacts.env,
			CANDIDATE_COOKIE_SECRET: randomBytes(32).toString('hex'),
			CANDIDATE_SECRET_STORE_KEY: randomBytes(32).toString('hex'),
			CANDIDATE_APP_ORIGIN: origins.origin,
		}
		for (const worker of releaseWorkers)
			await runCandidateCommand(
				[
					'tools/ci/sync-worker-secrets.ts',
					'--env',
					'',
					'--name',
					candidateWorkerName(stack, worker),
					'--config',
					generated[worker],
					'--require-live',
					'--set-from-env',
					'CLOUDFLARE_ARTIFACTS_API_TOKEN=CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN',
					'--from-dotenv',
					'packages/worker/.env.example',
					'--generate-oidc-signing-key',
					'--set-from-env',
					'APP_BASE_URL=CANDIDATE_APP_ORIGIN',
					'--set-from-env',
					'COOKIE_SECRET=CANDIDATE_COOKIE_SECRET',
					'--set-from-env',
					'SECRET_STORE_KEY=CANDIDATE_SECRET_STORE_KEY',
					'--include-empty',
				],
				{ env },
			)
		await runCandidateCommand([
			'tools/ci/api-worker-config.ts',
			'--worker-name',
			edgeName,
			'--app-worker-name',
			stack,
			'--repo-session-blobs-bucket',
			repoBucket,
			'--out-config',
			edgeConfig,
		])
		await deploy(edgeName, edgeConfig)
	}
	const settings = await cloudflareApiRequest<{
		bindings: Array<{
			type: string
			name: string
			service?: string
			entrypoint?: string
		}>
	}>({
		...account,
		pathname: `/workers/scripts/${edgeName}/settings`,
	})
	if (
		!settings.result?.bindings.some(
			(binding) =>
				binding.type === 'service' &&
				binding.name === 'KODY_API' &&
				binding.service === stack &&
				binding.entrypoint === 'KodyApi',
		)
	)
		throw new Error('Candidate API edge does not bind to its isolated origin.')
	const targets = {
		origin: await target('origin'),
		platform: await target('platform'),
		runtime: await target('runtime'),
	}
	if (mode === 'steady' && (input.migrateRehearsal || approvedPlatformTag)) {
		// The fixed CI candidate cannot use the automatic rehearsal path.
		// A manual approval covers only the named platform tag, never siblings.
		if (
			approvedPlatformTag &&
			targets.platform.migrations?.at(-1)?.tag !== approvedPlatformTag
		)
			throw new Error(
				'The approved tag must match the candidate platform migration head.',
			)
		const pending = await Promise.all(
			releaseWorkers.map(async (worker) => {
				const { migrations } = targets[worker]
				if (approvedPlatformTag && worker !== 'platform') return false
				if (!migrations?.length) return false
				const name = candidateWorkerName(stack, worker)
				const { result } = await cloudflareApiRequest<{
					default_environment?: { script?: { migration_tag?: string } }
				}>({ ...account, pathname: `/workers/services/${name}` })
				const applied = result?.default_environment?.script?.migration_tag
				const migrate = needsAdditiveRehearsalMigration(migrations, applied)
				if (
					approvedPlatformTag &&
					migrate &&
					migrations.at(-2)?.tag !== applied
				)
					throw new Error(
						'Approval covers a single pending candidate platform migration.',
					)
				return migrate
			}),
		)
		for (const [index, worker] of releaseWorkers.entries()) {
			if (!pending[index]) continue
			const name = candidateWorkerName(stack, worker)
			console.log(`Applying additive Durable Object migrations to ${name}.`)
			await deployBundle(
				targets[worker],
				`Could not migrate isolated preview Worker ${name}`,
			)
		}
	}
	console.log(
		`Prepared ${mode} fleet ${stack} in ${Math.round((performance.now() - started) / 1000)}s.`,
	)
	return {
		...origins,
		config: origin,
		async probePackageAppFront() {
			if (!prRehearsalStackPattern.test(stack))
				throw new Error('Package-app canary requires a temporary PR fleet.')
			await deployPackageAppRelease({
				root,
				tree,
				commit,
				runtimePath: runtime,
				envName: 'preview',
				runtimeName: `${stack}-runtime`,
				frontName: `${stack}-app-front`,
				computeName: `${stack}-app-compute`,
				canary: true,
				assertBindings: (config) => assertCandidateBindings(config, stack),
			})
			const url = new URL(origins.origin)
			url.hostname = url.hostname.replace(stack + '.', stack + '-app-front.')
			await waitForPackageAppFront(url.origin, commit)
			console.log(
				'Package-app front and private compute RPC passed the canary.',
			)
		},
		async readLive() {
			const [platform, runtime, origin] = await Promise.all([
				readLiveWorkerVersion(targets.platform),
				readLiveWorkerVersion(targets.runtime),
				readLiveWorkerVersion(targets.origin),
			])
			return {
				platform: platform.versionId,
				runtime: runtime.versionId,
				origin: origin.versionId,
			}
		},
		async upload(worker: ReleaseWorker) {
			const result = await uploadWorkerVersion(targets[worker])
			if (result.status !== 0 || !result.versionId)
				throw new Error(`Candidate ${worker} upload failed.`)
			return result.versionId
		},
		async promote(worker: ReleaseWorker, versionId: string) {
			const result = await promoteWorkerVersion({
				...targets[worker],
				versionId,
				deployTriggers: false,
			})
			if (result.status !== 0)
				throw new Error(`Candidate ${worker} promotion failed.`)
		},
	}
}
