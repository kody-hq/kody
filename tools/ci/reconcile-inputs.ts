import {
	createCipheriv,
	createDecipheriv,
	createHmac,
	randomBytes,
} from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { isExecutedDirectly } from '../node-runtime.ts'
import { inspectOriginProductionScriptState } from './origin-production-deploy-state.ts'
import { cloudflareApiRequest } from './resource-utils.ts'

export function secretInputHash(
	key: Buffer,
	account: string,
	target: string,
	payload: string,
) {
	return createHmac('sha256', key)
		.update(JSON.stringify([account, target, payload]))
		.digest('hex')
}

export async function resourceInputHash(
	lane: string,
	env: NodeJS.ProcessEnv = process.env,
) {
	if (lane !== 'origin' && lane !== 'jobs')
		throw new Error('Unknown reconcile lane.')
	const config = lane === 'origin' ? 'worker' : 'jobs-worker'
	const files = [
		`packages/${config}/wrangler.jsonc`,
		'package-lock.json',
		'tools/ci/reconcile-inputs.ts',
		'tools/check-origin-production-exports.ts',
		'tools/ci/production-resources.ts',
		'tools/ci/jobs-worker-resources.ts',
		'tools/ci/preview-resources.ts',
		'tools/ci/resource-utils.ts',
		'tools/ci/production-queue-resources.ts',
		'tools/ci/origin-production-deploy-state.ts',
		'tools/ci/vectorize-resources.ts',
		'tools/ci/vectorize-split-config.ts',
		'packages/worker/src/vectorize/embedding.ts',
	]
	const names = [
		'CLOUDFLARE_ACCOUNT_ID',
		'CLOUDFLARE_ZONE_ID',
		'PACKAGE_APP_ZONE_ID',
		'APP_BASE_URL',
		'APP_LEGACY_HOSTS',
		'APP_LEGACY_REDIRECT',
		'PACKAGE_APP_LEGACY_HOSTS',
		'PACKAGE_APP_LEGACY_REDIRECT',
		'USER_EMAIL_DOMAIN',
		'SYSTEM_EMAIL_DOMAIN',
		'LEGACY_USER_EMAIL_DOMAINS',
		'LEGACY_SYSTEM_EMAIL_DOMAINS',
		'DMARC_REPORT_FORWARD_TO',
	]
	const hash = createHmac('sha256', productionStateKey()).update(
		JSON.stringify([lane, names.map((name) => [name, env[name] ?? ''])]),
	)
	for (const file of files) {
		const contents = await readFile(file)
		hash.update(JSON.stringify([file, contents.length])).update(contents)
	}
	return hash.digest('hex')
}

export function productionStateKey() {
	const secret = process.env.DEPLOY_STATE_SECRET
	if (!secret || Buffer.byteLength(secret) < 32)
		throw new Error(
			'Production reconciliation requires the production cookie secret.',
		)
	return createHmac('sha256', secret)
		.update('kody:deploy-reconcile:v1')
		.digest()
}

export function sealState(key: Buffer, scope: string, value: string) {
	const iv = randomBytes(12)
	const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(
		Buffer.from(scope),
	)
	const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
	return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

export function openState(key: Buffer, scope: string, value: string) {
	const data = Buffer.from(value, 'base64')
	const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
		.setAAD(Buffer.from(scope))
		.setAuthTag(data.subarray(12, 28))
	return Buffer.concat([
		decipher.update(data.subarray(28)),
		decipher.final(),
	]).toString('utf8')
}

export function readProductionState(lane: string) {
	const ref = `refs/heads/deploy-state/reconcile-${lane}`
	const remote = git(
		['ls-remote', '--exit-code', 'origin', ref],
		undefined,
		true,
	)
	if (remote.status === 2) return { ref, parent: '', value: '' }
	if (remote.status !== 0)
		throw new Error('Could not read production reconcile state.')
	git(['fetch', '--no-tags', 'origin', ref])
	const parent = git(['rev-parse', 'FETCH_HEAD']).stdout.trim()
	return { ref, parent, value: git(['show', `${parent}:state`]).stdout }
}

function runGit(args: Array<string>, input?: string, captureStderr = false) {
	return spawnSync('git', args, {
		input,
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', captureStderr ? 'pipe' : 'inherit'],
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'Kody Deploy',
			GIT_COMMITTER_NAME: 'Kody Deploy',
			GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
			GIT_COMMITTER_EMAIL:
				'41898282+github-actions[bot]@users.noreply.github.com',
		},
	})
}

function gitFailure(command: string | undefined, cause?: Error) {
	return new Error(
		`Could not update production reconcile state (git ${command}).`,
		cause ? { cause } : undefined,
	)
}

function git(args: Array<string>, input?: string, allowFailure = false) {
	const result = runGit(args, input)
	if (result.status !== 0 && !(allowFailure && result.status === 2)) {
		if (result.stdout) process.stdout.write(result.stdout)
		if (allowFailure) return result
		throw gitFailure(args[0], result.error)
	}
	return result
}

function isRetryableGitPushFailure(stderr: string) {
	if (
		/\b(?:non-fast-forward|fetch first|stale info|cannot lock ref|failed to update ref|pre-(?:push|receive) hook|hook declined|authentication failed|permission denied|repository not found)\b/i.test(
			stderr,
		) ||
		/\b(?:The requested URL returned error:|RPC failed; HTTP)\s*40[13]\b/i.test(
			stderr,
		)
	) {
		return false
	}
	return (
		/^remote:\s*(?:Internal Server Error|Service Unavailable|Bad Gateway)\b/im.test(
			stderr,
		) ||
		/\b(?:The requested URL returned error:|RPC failed; HTTP)\s*5\d{2}\b/i.test(
			stderr,
		)
	)
}

export async function writeProductionState(
	state: ReturnType<typeof readProductionState>,
	value: string,
	options: {
		sleep?: (ms: number) => Promise<void>
		runPush?: (
			args: Array<string>,
		) => Pick<
			ReturnType<typeof runGit>,
			'status' | 'stdout' | 'stderr' | 'error'
		>
	} = {},
) {
	const blob = git(['hash-object', '-w', '--stdin'], value).stdout.trim()
	const tree = git(['mktree'], `100644 blob ${blob}\tstate\n`).stdout.trim()
	const commit = git([
		'commit-tree',
		tree,
		...(state.parent ? ['-p', state.parent] : []),
		'-m',
		'Record production reconcile state',
	]).stdout.trim()
	const push = options.runPush ?? ((args) => runGit(args, undefined, true))
	const wait = options.sleep ?? sleep
	const maxAttempts = 3
	for (let attempt = 1; ; attempt++) {
		const result = push(['push', 'origin', `${commit}:${state.ref}`])
		if (result.stderr) process.stderr.write(result.stderr)
		if (result.status === 0) break
		if (result.stdout) process.stdout.write(result.stdout)
		if (
			attempt >= maxAttempts ||
			!isRetryableGitPushFailure(result.stderr ?? '')
		) {
			// GitHub can store the ref and still answer the push with an error.
			const remote = runGit(['ls-remote', 'origin', state.ref])
			if (remote.status === 0 && remote.stdout.split('\t')[0] === commit) {
				console.log(
					'git push reported an error, but origin already has the new reconcile state.',
				)
				break
			}
			throw gitFailure('push', result.error)
		}
		const delayMs = 1_000 * 2 ** (attempt - 1)
		console.log(`Retrying production reconcile state push in ${delayMs}ms.`)
		await wait(delayMs)
	}
	return commit
}

const resourceLanes = {
	origin: {
		config: 'packages/worker/wrangler-production.generated.json',
		tool: 'production-resources',
		configOutput: 'wrangler_config',
	},
	jobs: {
		config: 'packages/jobs-worker/wrangler-production.generated.json',
		tool: 'jobs-worker-resources',
		configOutput: 'jobs_wrangler_config',
	},
} as const

async function reconcileResources(
	lane: keyof typeof resourceLanes,
	full: boolean,
) {
	const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: apiToken } =
		process.env
	const key = productionStateKey()
	if (
		!accountId ||
		!apiToken ||
		(lane === 'origin' && !process.env.CLOUDFLARE_ZONE_ID)
	)
		throw new Error('Missing required Cloudflare reconciliation configuration.')
	const target = resourceLanes[lane]
	const hash = await resourceInputHash(lane)
	const state = readProductionState(lane)
	let stateCommit = state.parent
	const prior = state.value
		? (JSON.parse(openState(key, state.ref, state.value)) as {
				hash: string
				config: string
				reindex?: boolean
			})
		: null
	let config = prior?.config ?? ''
	let reindex = prior?.reindex ?? false
	let drift = false
	if (full || prior?.hash !== hash || !config) {
		const result = spawnSync(
			process.execPath,
			[`tools/ci/${target.tool}.ts`, 'ensure', '--out-config', target.config],
			{ encoding: 'utf8' },
		)
		if (result.status !== 0)
			throw new Error(`Production ${lane} resource reconciliation failed.`)
		const outputs = new Map(
			result.stdout
				.trim()
				.split('\n')
				.map((line) => [
					line.slice(0, line.indexOf('=')),
					line.slice(line.indexOf('=') + 1),
				]),
		)
		if (lane === 'origin' && outputs.get('origin_deploy_mode') !== 'steady')
			throw new Error(
				'Automatic reconciliation requires steady-state Worker topology. Use the approved bootstrap or migration procedure.',
			)
		config = await readFile(target.config, 'utf8')
		reindex ||= outputs.get('capability_vector_reindex_required') === 'true'
		drift =
			Number(outputs.get('resource_mutations')) > 0 ||
			(prior?.hash === hash && prior.config !== config)
		if (
			prior?.hash !== hash ||
			prior.config !== config ||
			(prior.reindex ?? false) !== reindex
		)
			stateCommit = await writeProductionState(
				state,
				sealState(key, state.ref, JSON.stringify({ hash, config, reindex })),
			)
	} else {
		if (
			lane === 'origin' &&
			(
				await inspectOriginProductionScriptState({ accountId, apiToken }).catch(
					() => {
						throw new Error('Could not inspect production Worker topology.')
					},
				)
			).mode !== 'steady'
		)
			throw new Error(
				'Automatic reconciliation requires steady-state Worker topology. Use the approved bootstrap or migration procedure.',
			)
		await writeFile(target.config, config)
		console.log(`Skipping unchanged ${lane} resource inputs.`)
	}
	if (full) {
		if (drift)
			throw new Error(
				`Production ${lane} resource drift detected during daily reconciliation.`,
			)
		return
	}
	await appendFile(
		process.env.GITHUB_OUTPUT!,
		`${target.configOutput}=${target.config}\n${lane === 'origin' ? `origin_deploy_mode=steady\ncapability_vector_reindex_required=${reindex}\nreindex_state=${stateCommit}\n` : ''}`,
	)
}

if (isExecutedDirectly(import.meta.url)) {
	const lane = process.argv[2]
	if (lane === 'secrets') await auditSecretBindings()
	else if (lane === 'reindex-complete') {
		const key = productionStateKey()
		const state = readProductionState('origin')
		if (state.parent && state.parent === process.env.REINDEX_STATE) {
			const prior = JSON.parse(openState(key, state.ref, state.value))
			if (prior.reindex)
				await writeProductionState(
					state,
					sealState(
						key,
						state.ref,
						JSON.stringify({ ...prior, reindex: false }),
					),
				)
		}
	} else if (lane === 'origin' || lane === 'jobs')
		await reconcileResources(lane, process.argv[3] === '--full')
	else throw new Error('Unknown reconcile lane.')
}

async function auditSecretBindings() {
	const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: apiToken } =
		process.env
	if (!accountId || !apiToken)
		throw new Error('Missing Cloudflare secret audit credentials.')
	const key = productionStateKey()
	let missing = 0
	for (const target of [
		'kody-production',
		'kody-runtime',
		'kody-platform',
		'kody-jobs',
	]) {
		const state = readProductionState(`secrets-${target}`)
		if (!state.value) {
			if (target !== 'kody-jobs')
				throw new Error('Missing production secret reconciliation baseline.')
			continue
		}
		const desired = JSON.parse(openState(key, state.ref, state.value)) as {
			names: Array<string>
		}
		const response = await cloudflareApiRequest<Array<{ name: string }>>({
			accountId,
			apiToken,
			pathname: `/workers/scripts/${target}/secrets`,
		}).catch(() => {
			throw new Error('Could not inspect production Worker secret bindings.')
		})
		const actual = new Set(response.result!.map(({ name }) => name))
		missing += desired.names.filter((name) => !actual.has(name)).length
	}
	if (missing)
		throw new Error(
			`Production Worker secret drift: ${missing} managed bindings missing.`,
		)
}
