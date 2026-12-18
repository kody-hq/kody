import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { defaultProductionEntryPath } from '../check-origin-production-exports.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import {
	getCloudflareWorkerScriptExists,
	inspectOriginProductionScriptState,
	planOriginPreviewDeploy,
	previewFleetScriptNames,
	stripOriginDurableObjectMigrations,
	type OriginProductionScriptState,
} from './origin-production-deploy-state.ts'
import { planPreviewOriginQueues } from './preview-queue-plan.ts'
import {
	CloudflareResourceError,
	assertDurableObjectNamespaceHeadroom,
	deleteArtifactsNamespace,
	deleteCloudflareQueue,
	deleteR2Bucket,
	deleteWorkerScript,
	ensureArtifactsNamespace,
	ensureCloudflareQueue,
	ensureD1Database,
	ensureR2Bucket,
	ensureR2BucketLifecycle,
	packageRunStagingLifecyclePolicy,
	packageWasmStagingLifecyclePolicy,
	fail,
	isWranglerNotFoundOutput,
	listD1Databases,
	listCloudflareQueues,
	listKvNamespaces,
	listWithRetry,
	parseJsonc,
	removeCloudflareQueueConsumers,
	runWranglerWithRetry,
	truncateWithSuffix,
	writeGeneratedWranglerConfig,
} from './resource-utils.ts'
import { isRetryableCloudflareApiError } from './retry-classifiers.ts'
import {
	deleteVectorizeIndex,
	ensureVectorizeIndex,
} from './vectorize-resources.ts'
import {
	applyVectorIndexLayout,
	splitVectorIndexCount,
} from './vectorize-split-config.ts'

type Command = 'ensure' | 'cleanup' | 'reset-d1'

export type PreviewResourceKind =
	| 'worker'
	| 'd1'
	| 'kv'
	| 'r2'
	| 'queue'
	| 'artifacts'
	| 'vectorize'

/**
 * Every preview resource name derives from the worker name the preview
 * workflow resolves (`kody-pr-<number>` for pull requests, `kody-branch-<slug>`
 * for manual branch previews) plus a lowercase kebab suffix: `-runtime`,
 * `-platform`, `-jobs`, `-highlight`, `-push-queue`, `-api`, `-mock-<service>`, `-db`, `-audit-db`,
 * `-jobs-db`, `-vectors`, `-vectors-<shard>`, `-oauth-kv`, `-bundle-artifacts-kv`, `-credential-use-cache-kv`, `-community-assets`, `-email-blobs`,
 * `-repo-session-blobs`, `-operator-backups`, `-recap-archive`, and one queue plus dead-letter queue for each origin
 * producer preview provisions (`tools/ci/preview-queue-plan.ts`;
 * `truncateWithSuffix` may shorten the base but keeps this shape). The
 * Artifacts namespace uses the bare worker name (`kody-pr-<n>` /
 * `kody-branch-<slug>`) with no suffix. Production names (`kody`,
 * `kody-platform`, `kody-runtime`, `kody-jobs`, `kody-audit`, `kody-oauth`,
 * `kody-webhook-dispatch`, ...) and the committed preview-env placeholder
 * names (`kody-preview*`) never carry a `-pr-<number>` or `-branch-<slug>`
 * segment.
 */
export const previewResourceNamePattern =
	/^kody-(?:pr-\d+|branch-[a-z0-9]+)(?:-[a-z0-9]+)*$/

export const releasePreviewNames = {
	candidate: 'kody-release-candidate',
	rehearsal: 'kody-release-rehearsal',
	rehearsalGate: 'kody-release-gate',
} as const

export const prRehearsalStackPattern = /^kody-pr-[1-9]\d*-rehearsal(?:-gate)?$/
export type PrRehearsalStack = `kody-pr-${number}-rehearsal${'' | '-gate'}`

export function prRehearsalStackNames(pr: string) {
	if (!/^[1-9]\d*$/.test(pr)) throw new Error('Expected a PR number.')
	return {
		gate: `kody-pr-${pr as `${number}`}-rehearsal-gate`,
		target: `kody-pr-${pr as `${number}`}-rehearsal`,
	} satisfies Record<'gate' | 'target', PrRehearsalStack>
}

export function isPreviewProvisioningName(name: string, workerName: string) {
	return (
		previewResourceNamePattern.test(name) ||
		((Object.values(releasePreviewNames) as ReadonlyArray<string>).includes(
			workerName,
		) &&
			(name === workerName || name.startsWith(`${workerName}-`)))
	)
}

/**
 * Hard guard for every destructive operation in this script. Cleanup runs
 * automatically when a PR closes, so a bug or a mis-set env var (for example
 * an empty PR number) must never be able to compute a production resource
 * name and delete it. Call this immediately before each delete.
 */
export function assertPreviewResourceName(
	name: string,
	kind: PreviewResourceKind,
) {
	if (!previewResourceNamePattern.test(name)) {
		throw new Error(
			`Refusing to delete ${kind} "${name}": it does not match the preview resource naming scheme ${String(previewResourceNamePattern)}. Preview cleanup only deletes kody-pr-<number>* and kody-branch-<slug>* resources.`,
		)
	}
}

/** Default wall-clock budget for Cloudflare cleanup inside the 4-minute job. */
export const previewCleanupBudgetMsDefault = 150_000

// Bound all pages and retries in one phase to one normal request timeout.
const queueInventoryBudgetMs = 30_000

type CliOptions = {
	workerName: string
	wranglerConfigPath: string
	outConfigPath: string
	dryRun: boolean
	d1Location?: string
	createdRecordPath?: string
	onlyCreatedPath?: string
}

export function readPreviewPathArg(
	argv: Array<string>,
	index: number,
	flag: string,
) {
	const value = argv[index + 1]?.trim()
	if (!value || value.startsWith('-')) fail(`Missing value for ${flag} <path>`)
	return value
}

function parseArgs(argv: Array<string>): {
	command: Command
	options: CliOptions
} {
	const command = argv[0]
	if (command !== 'ensure' && command !== 'cleanup' && command !== 'reset-d1') {
		fail(
			`Missing or invalid command. Usage: node tools/ci/preview-resources.ts <ensure|cleanup|reset-d1> --worker-name <name>`,
		)
	}

	const options: CliOptions = {
		workerName: '',
		wranglerConfigPath: 'packages/worker/wrangler.jsonc',
		outConfigPath: 'packages/worker/wrangler-preview.generated.json',
		dryRun: false,
		d1Location: undefined,
	}

	for (let index = 1; index < argv.length; index += 1) {
		const arg = argv[index]
		if (!arg) continue
		switch (arg) {
			case '--worker-name': {
				options.workerName = argv[index + 1] ?? ''
				index += 1
				break
			}
			case '--wrangler-config': {
				options.wranglerConfigPath = argv[index + 1] ?? ''
				index += 1
				break
			}
			case '--out-config': {
				options.outConfigPath = argv[index + 1] ?? ''
				index += 1
				break
			}
			case '--d1-location': {
				options.d1Location = argv[index + 1] ?? ''
				index += 1
				break
			}
			case '--dry-run': {
				options.dryRun = true
				break
			}
			case '--record-created': {
				options.createdRecordPath = readPreviewPathArg(
					argv,
					index,
					'--record-created',
				)
				index += 1
				break
			}
			case '--only-created': {
				options.onlyCreatedPath = readPreviewPathArg(
					argv,
					index,
					'--only-created',
				)
				index += 1
				break
			}
			default: {
				if (arg.startsWith('-')) {
					fail(`Unknown flag: ${arg}`)
				}
			}
		}
	}

	if (!options.workerName) {
		fail('Missing required flag: --worker-name <name>')
	}

	if (command === 'ensure' && !options.outConfigPath) {
		fail('Missing required flag: --out-config <path>')
	}

	return { command, options }
}

export function buildPreviewResourceNames(workerName: string) {
	const maxLen = 63
	const d1Suffix = '-db'
	const auditD1Suffix = '-audit-db'
	const jobsD1Suffix = '-jobs-db'
	const vectorizeIndexSuffix = '-vectors'
	const oauthKvSuffix = '-oauth-kv'
	const bundleKvSuffix = '-bundle-artifacts-kv'
	const credentialUseCacheKvSuffix = '-credential-use-cache-kv'
	const communityAssetsSuffix = '-community-assets'
	const emailBlobsSuffix = '-email-blobs'
	const repoSessionBlobsSuffix = '-repo-session-blobs'
	const operatorBackupsSuffix = '-operator-backups'
	const recapArchiveSuffix = '-recap-archive'
	const d1DatabaseName = truncateWithSuffix(workerName, d1Suffix, maxLen)
	const auditD1DatabaseName = truncateWithSuffix(
		workerName,
		auditD1Suffix,
		maxLen,
	)
	const jobsD1DatabaseName = truncateWithSuffix(
		workerName,
		jobsD1Suffix,
		maxLen,
	)
	const vectorizeIndexName = truncateWithSuffix(
		workerName,
		vectorizeIndexSuffix,
		maxLen,
	)
	const splitVectorizeIndexNames = Array.from(
		{ length: splitVectorIndexCount },
		(_, shard) =>
			truncateWithSuffix(
				workerName,
				`${vectorizeIndexSuffix}-${shard}`,
				maxLen,
			),
	)
	const oauthKvTitle = truncateWithSuffix(workerName, oauthKvSuffix, maxLen)
	const bundleArtifactsKvTitle = truncateWithSuffix(
		workerName,
		bundleKvSuffix,
		maxLen,
	)
	const credentialUseCacheKvTitle = truncateWithSuffix(
		workerName,
		credentialUseCacheKvSuffix,
		maxLen,
	)
	const emailBlobsBucketName = truncateWithSuffix(
		workerName,
		emailBlobsSuffix,
		maxLen,
	)
	const repoSessionBlobsBucketName = truncateWithSuffix(
		workerName,
		repoSessionBlobsSuffix,
		maxLen,
	)
	const fileBlobsBucketName = truncateWithSuffix(
		workerName,
		'-file-blobs',
		maxLen,
	)
	const packageWasmBucketName = truncateWithSuffix(
		workerName,
		'-package-wasm',
		maxLen,
	)
	const operatorBackupsBucketName = truncateWithSuffix(
		workerName,
		operatorBackupsSuffix,
		maxLen,
	)
	const recapArchiveBucketName = truncateWithSuffix(
		workerName,
		recapArchiveSuffix,
		maxLen,
	)
	const communityAssetsBucketName = truncateWithSuffix(
		workerName,
		communityAssetsSuffix,
		maxLen,
	)
	const webhookQueue = planPreviewOriginQueues(workerName).bindings.find(
		(binding) => binding.binding === 'WEBHOOK_DISPATCH_QUEUE',
	)
	if (!webhookQueue) {
		throw new Error(
			'Preview queue plan is missing WEBHOOK_DISPATCH_QUEUE. Origin production queues must keep that producer.',
		)
	}
	const webhookDispatchQueueName = webhookQueue.queue
	const webhookDispatchDeadLetterQueueName = webhookQueue.deadLetterQueue

	return {
		d1DatabaseName,
		auditD1DatabaseName,
		/** Per-preview JOBS_DB, created by `jobs-worker-resources.ts --jobs-d1-name`. */
		jobsD1DatabaseName,
		/** Per-preview `CAPABILITY_VECTOR_INDEX` shared by origin, platform, and runtime. */
		vectorizeIndexName,
		/**
		 * Per-preview `CAPABILITY_VECTOR_INDEX_<shard>` (decision 0047 split).
		 * Created only when the preview layout is not `single`.
		 */
		splitVectorizeIndexNames,
		oauthKvTitle,
		bundleArtifactsKvTitle,
		credentialUseCacheKvTitle,
		communityAssetsBucketName,
		emailBlobsBucketName,
		repoSessionBlobsBucketName,
		fileBlobsBucketName,
		packageWasmBucketName,
		operatorBackupsBucketName,
		recapArchiveBucketName,
		webhookDispatchQueueName,
		webhookDispatchDeadLetterQueueName,
		/** Cloudflare Artifacts namespace: bare preview worker name. */
		artifactsNamespace: workerName,
	}
}

export async function deletePreviewD1Database({
	name,
	dryRun,
	sleep,
	maxAttempts,
	deadlineMs,
	now,
}: {
	name: string
	dryRun: boolean
	sleep?: (ms: number) => Promise<void>
	maxAttempts?: number
	deadlineMs?: number
	now?: () => number
}) {
	assertPreviewResourceName(name, 'd1')
	if (dryRun) {
		console.error(`[dry-run] delete D1 database: ${name}`)
		return
	}

	const existing = listD1Databases().some((db) => db.name === name)
	if (!existing) {
		console.error(`D1 database already deleted: ${name}`)
		return
	}

	const result = await runWranglerWithRetry(
		['d1', 'delete', name, '--skip-confirmation'],
		{ quiet: true, sleep, maxAttempts, deadlineMs, now },
	)
	if (result.status !== 0) {
		const output =
			`${result.stdout}${result.stderr} ${result.errorMessage}`.trim()
		if (isWranglerNotFoundOutput(output)) {
			console.error(`D1 database already deleted: ${name}`)
			return
		}
		throw new CloudflareResourceError(
			'd1',
			name,
			`Failed to delete D1 database: ${name}${output ? `: ${output}` : ''}`,
		)
	}
	console.error(`Deleted D1 database: ${name}`)
}

async function ensureKvNamespace({
	title,
	dryRun,
}: {
	title: string
	dryRun: boolean
}) {
	if (dryRun) {
		console.error(`[dry-run] ensure KV namespace: ${title}`)
		return { title, id: `dry-run-${title}`, created: false }
	}

	const existing = (await listWithRetry(listKvNamespaces)).find(
		(ns) => ns.title === title,
	)
	if (existing) {
		console.error(`KV namespace exists: ${title} (${existing.id})`)
		return { title, id: existing.id, created: false }
	}

	// If Wrangler prompts to update config, always answer "no".
	const createResult = await runWranglerWithRetry(
		['kv', 'namespace', 'create', title],
		{ input: 'n\n', quiet: true },
	)
	const created = (await listWithRetry(listKvNamespaces)).find(
		(ns) => ns.title === title,
	)
	if (!created) {
		fail(
			createResult.status === 0
				? `Created KV namespace "${title}" but could not find it via list.`
				: `Failed to create KV namespace: ${title}`,
		)
	}
	// A failed create that still left the namespace (an earlier attempt landed)
	// is not recorded as created, so a failed-deploy cleanup keeps it.
	console.error(`Created KV namespace: ${title} (${created.id})`)
	return { title, id: created.id, created: createResult.status === 0 }
}

export async function deletePreviewKvNamespace({
	title,
	dryRun,
	sleep,
	maxAttempts,
	deadlineMs,
	now,
}: {
	title: string
	dryRun: boolean
	sleep?: (ms: number) => Promise<void>
	maxAttempts?: number
	deadlineMs?: number
	now?: () => number
}) {
	assertPreviewResourceName(title, 'kv')
	if (dryRun) {
		console.error(`[dry-run] delete KV namespace: ${title}`)
		return
	}

	const existing = listKvNamespaces().find((ns) => ns.title === title)
	if (!existing) {
		console.error(`KV namespace already deleted: ${title}`)
		return
	}

	const result = await runWranglerWithRetry(
		[
			'kv',
			'namespace',
			'delete',
			'--namespace-id',
			existing.id,
			'--skip-confirmation',
		],
		{ quiet: true, sleep, maxAttempts, deadlineMs, now },
	)
	if (result.status !== 0) {
		const output =
			`${result.stdout}${result.stderr} ${result.errorMessage}`.trim()
		if (isWranglerNotFoundOutput(output)) {
			console.error(`KV namespace already deleted: ${title}`)
			return
		}
		throw new CloudflareResourceError(
			'kv',
			title,
			`Failed to delete KV namespace: ${title}${output ? `: ${output}` : ''}`,
		)
	}
	console.error(`Deleted KV namespace: ${title} (${existing.id})`)
}

export async function deletePreviewWorkerScript({
	name,
	dryRun,
	sleep,
	maxAttempts,
	deadlineMs,
	now,
}: {
	name: string
	dryRun: boolean
	sleep?: (ms: number) => Promise<void>
	maxAttempts?: number
	deadlineMs?: number
	now?: () => number
}) {
	assertPreviewResourceName(name, 'worker')
	await deleteWorkerScript({
		name,
		dryRun,
		sleep,
		maxAttempts,
		deadlineMs,
		now,
	})
}

export async function deletePreviewR2Bucket({
	name,
	dryRun,
	accountId,
	apiToken,
	fetcher,
	sleep,
	maxAttempts,
	deadlineMs,
	now,
}: {
	name: string
	dryRun: boolean
	accountId?: string
	apiToken?: string
	fetcher?: typeof fetch
	sleep?: (ms: number) => Promise<void>
	maxAttempts?: number
	deadlineMs?: number
	now?: () => number
}) {
	assertPreviewResourceName(name, 'r2')
	await deleteR2Bucket({
		name,
		dryRun,
		emptyIfNonEmpty: true,
		accountId,
		apiToken,
		fetcher,
		sleep,
		maxAttempts,
		deadlineMs,
		now,
	})
}

type PreviewQueueInput = Parameters<typeof deleteCloudflareQueue>[0]

export async function removePreviewQueueConsumers(input: PreviewQueueInput) {
	assertPreviewResourceName(input.name, 'queue')
	await removeCloudflareQueueConsumers(input)
}

export async function deletePreviewQueue(input: PreviewQueueInput) {
	assertPreviewResourceName(input.name, 'queue')
	await deleteCloudflareQueue(input)
}

export async function deletePreviewArtifactsNamespace({
	namespace,
	dryRun,
	accountId,
	apiToken,
	fetcher,
	sleep,
	maxAttempts,
	deadlineMs,
	now,
}: {
	namespace: string
	dryRun: boolean
	accountId?: string
	apiToken?: string
	fetcher?: typeof fetch
	sleep?: (ms: number) => Promise<void>
	maxAttempts?: number
	deadlineMs?: number
	now?: () => number
}) {
	assertPreviewResourceName(namespace, 'artifacts')
	if (dryRun) {
		console.error(`[dry-run] delete Artifacts namespace: ${namespace}`)
		return
	}
	const resolvedAccountId =
		accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const resolvedApiToken = apiToken ?? process.env.CLOUDFLARE_API_TOKEN?.trim()
	if (!resolvedAccountId || !resolvedApiToken) {
		throw new CloudflareResourceError(
			'artifacts',
			namespace,
			`Failed to delete Artifacts namespace ${namespace}: missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN.`,
		)
	}
	await deleteArtifactsNamespace({
		accountId: resolvedAccountId,
		apiToken: resolvedApiToken,
		namespace,
		dryRun,
		fetcher,
		sleep,
		maxAttempts,
		deadlineMs,
		now,
	})
}

export async function deletePreviewVectorizeIndex(
	input: Parameters<typeof deleteVectorizeIndex>[0],
) {
	assertPreviewResourceName(input.name, 'vectorize')
	await deleteVectorizeIndex(input)
}

/**
 * Point the generated config's `CAPABILITY_VECTOR_INDEX` at this preview's own
 * index. Platform and runtime configs copy `index_name` from this config.
 */
export function setPreviewVectorizeIndexName(
	config: Record<string, unknown>,
	indexName: string,
) {
	const envs = config.env as Record<string, Record<string, unknown>> | undefined
	const vectorize = envs?.preview?.vectorize
	const entry = Array.isArray(vectorize)
		? (vectorize as Array<Record<string, unknown>>).find(
				(candidate) => candidate?.binding === 'CAPABILITY_VECTOR_INDEX',
			)
		: undefined
	if (!entry) {
		fail(
			'Generated preview config has no env.preview vectorize binding for "CAPABILITY_VECTOR_INDEX".',
		)
	}
	entry.index_name = indexName
}

/**
 * Resources one `ensure` created, keyed like cleanup's resource labels
 * (`d1 <name>`, `worker <name>`, ...). Written after every creation so a
 * failed run's cleanup deletes only what this run added, never resources an
 * earlier deploy created that are still serving.
 */
export type PreviewCreatedRecord = {
	workerName: string
	created: Array<string>
}

export function createPreviewCreatedRecorder(input: {
	workerName: string
	path?: string
}) {
	const record: PreviewCreatedRecord = {
		workerName: input.workerName,
		created: [],
	}
	const write = () => {
		if (input.path)
			writeFileSync(input.path, `${JSON.stringify(record, null, '\t')}\n`)
	}
	write()
	return {
		record,
		add(kind: string, name: string, created: boolean) {
			if (!created) return
			record.created.push(`${kind} ${name}`)
			write()
		},
	}
}

/**
 * A Worker missing now is one this run's deploy creates. Each script is
 * probed on its own: the fleet classifier only looks at origin, platform and
 * runtime, and a jobs or mock Worker can outlive a half-deployed fleet.
 */
export async function recordCreatedPreviewWorkers(input: {
	workerName: string
	recorder: Pick<ReturnType<typeof createPreviewCreatedRecorder>, 'add'>
	accountId: string
	apiToken: string
	fetcher?: typeof fetch
}) {
	const workerNames = listPreviewWorkerNames(input.workerName)
	const exists = await Promise.all(
		workerNames.map((scriptName) =>
			getCloudflareWorkerScriptExists({
				accountId: input.accountId,
				apiToken: input.apiToken,
				scriptName,
				...(input.fetcher ? { fetcher: input.fetcher } : {}),
			}),
		),
	)
	workerNames.forEach((name, index) => {
		input.recorder.add('worker', name, !exists[index])
	})
}

export function readPreviewCreatedRecord(path: string, workerName: string) {
	if (!existsSync(path)) return new Set<string>()
	const record = JSON.parse(readFileSync(path, 'utf8')) as PreviewCreatedRecord
	if (record.workerName !== workerName)
		throw new Error(
			`${path} records resources for ${record.workerName}, not ${workerName}.`,
		)
	return new Set(record.created)
}

async function ensurePreviewResources(options: CliOptions) {
	const {
		d1DatabaseName,
		auditD1DatabaseName,
		jobsD1DatabaseName,
		vectorizeIndexName,
		splitVectorizeIndexNames,
		oauthKvTitle,
		bundleArtifactsKvTitle,
		credentialUseCacheKvTitle,
		communityAssetsBucketName,
		emailBlobsBucketName,
		repoSessionBlobsBucketName,
		fileBlobsBucketName,
		packageWasmBucketName,
		operatorBackupsBucketName,
		recapArchiveBucketName,
		webhookDispatchQueueName,
		webhookDispatchDeadLetterQueueName,
		artifactsNamespace,
	} = buildPreviewResourceNames(options.workerName)
	const queuePlan = planPreviewOriginQueues(options.workerName)
	for (const name of [
		jobsD1DatabaseName,
		vectorizeIndexName,
		...queuePlan.queueNames,
	]) {
		if (!isPreviewProvisioningName(name, options.workerName)) {
			fail(
				`Refusing to create "${name}": it does not match the preview resource naming scheme ${String(previewResourceNamePattern)}.`,
			)
		}
	}
	if (!isPreviewProvisioningName(artifactsNamespace, options.workerName)) {
		fail(
			`Refusing to create Artifacts namespace "${artifactsNamespace}": it does not match the preview resource naming scheme ${String(previewResourceNamePattern)}. Preview ensure only creates kody-pr-<number>* and kody-branch-<slug>* Artifacts namespaces.`,
		)
	}
	const recorder = createPreviewCreatedRecorder({
		workerName: options.workerName,
		path: options.createdRecordPath,
	})
	const d1 = await ensureD1Database({
		name: d1DatabaseName,
		location: options.d1Location,
		dryRun: options.dryRun,
	})
	recorder.add('d1', d1.name, d1.created)
	const auditD1 = await ensureD1Database({
		name: auditD1DatabaseName,
		location: options.d1Location,
		dryRun: options.dryRun,
	})
	recorder.add('d1', auditD1.name, auditD1.created)
	const oauthKv = await ensureKvNamespace({
		title: oauthKvTitle,
		dryRun: options.dryRun,
	})
	recorder.add('kv', oauthKv.title, oauthKv.created)
	const bundleArtifactsKv = await ensureKvNamespace({
		title: bundleArtifactsKvTitle,
		dryRun: options.dryRun,
	})
	recorder.add('kv', bundleArtifactsKv.title, bundleArtifactsKv.created)
	const credentialUseCacheKv = await ensureKvNamespace({
		title: credentialUseCacheKvTitle,
		dryRun: options.dryRun,
	})
	recorder.add('kv', credentialUseCacheKv.title, credentialUseCacheKv.created)
	const emailBlobs = await ensureR2Bucket({
		name: emailBlobsBucketName,
		dryRun: options.dryRun,
	})
	recorder.add('r2', emailBlobs.name, emailBlobs.created)
	const repoSessionBlobs = await ensureR2Bucket({
		name: repoSessionBlobsBucketName,
		dryRun: options.dryRun,
	})
	recorder.add('r2', repoSessionBlobs.name, repoSessionBlobs.created)
	await ensureR2BucketLifecycle({
		name: repoSessionBlobs.name,
		policy: packageRunStagingLifecyclePolicy,
		dryRun: options.dryRun,
	})
	const fileBlobs = await ensureR2Bucket({
		name: fileBlobsBucketName,
		dryRun: options.dryRun,
	})
	recorder.add('r2', fileBlobs.name, fileBlobs.created)
	const packageWasm = await ensureR2Bucket({
		name: packageWasmBucketName,
		dryRun: options.dryRun,
	})
	recorder.add('r2', packageWasm.name, packageWasm.created)
	await ensureR2BucketLifecycle({
		name: packageWasm.name,
		policy: packageWasmStagingLifecyclePolicy,
		dryRun: options.dryRun,
	})
	const operatorBackups = await ensureR2Bucket({
		name: operatorBackupsBucketName,
		dryRun: options.dryRun,
	})
	recorder.add('r2', operatorBackups.name, operatorBackups.created)
	const recapArchive = await ensureR2Bucket({
		name: recapArchiveBucketName,
		dryRun: options.dryRun,
	})
	recorder.add('r2', recapArchive.name, recapArchive.created)
	const communityAssets = await ensureR2Bucket({
		name: communityAssetsBucketName,
		dryRun: options.dryRun,
	})
	recorder.add('r2', communityAssets.name, communityAssets.created)
	const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim()
	if ((!accountId || !apiToken) && !options.dryRun) {
		fail(
			'Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN for Queue provisioning.',
		)
	}
	const queueClient = {
		accountId: accountId ?? 'dry-run-account',
		apiToken: apiToken ?? 'dry-run-token',
		queueNames: queuePlan.queueNames,
		dryRun: options.dryRun,
	}
	// Refuse to provision more Workers when the account is near the Durable
	// Object namespace cap; leftover previews fill it and every ensure then
	// fails mid-deploy with 10067/10090 (#3707).
	if (!options.dryRun && accountId && apiToken) {
		try {
			await assertDurableObjectNamespaceHeadroom({
				accountId,
				apiToken,
			})
		} catch (error) {
			if (error instanceof CloudflareResourceError) {
				fail(error.message)
			}
			throw error
		}
	}
	const existingQueues = options.dryRun
		? []
		: await listCloudflareQueues(queueClient)
	for (const name of queuePlan.queueNames) {
		const queue = await ensureCloudflareQueue({
			...queueClient,
			name,
			existingQueues,
		})
		recorder.add('queue', name, queue.created)
	}
	const artifacts = await ensureArtifactsNamespace({
		...queueClient,
		namespace: artifactsNamespace,
	})
	recorder.add('artifacts', artifactsNamespace, artifacts.created)
	const vectorize = await ensureVectorizeIndex({
		...queueClient,
		name: vectorizeIndexName,
	})
	recorder.add('vectorize', vectorizeIndexName, vectorize.created)

	// Same classifier as production (tools/ci/production-resources.ts), run
	// against this preview's three script names. A dry run has no live fleet
	// to probe and nothing to protect, so it plans as a fresh preview.
	const deployState: OriginProductionScriptState =
		options.dryRun || !accountId || !apiToken
			? {
					mode: 'fresh',
					reason: 'Dry run; plan as a fresh preview fleet.',
					originOwnedTransferredClassNames: [],
				}
			: await inspectOriginProductionScriptState({
					accountId,
					apiToken,
					scriptNames: previewFleetScriptNames(options.workerName),
				})
	const deployPlan = planOriginPreviewDeploy(deployState)
	if (!options.dryRun && accountId && apiToken) {
		await recordCreatedPreviewWorkers({
			workerName: options.workerName,
			recorder,
			accountId,
			apiToken,
		})
	}
	console.error(
		`Origin preview deploy state: ${deployPlan.mode} (${deployPlan.originEntry} entry). ${deployPlan.reason}`,
	)

	const generatedConfigPath = await writeGeneratedWranglerConfig({
		baseConfigPath: options.wranglerConfigPath,
		outConfigPath: options.outConfigPath,
		envName: 'preview',
		workerName: options.workerName,
		// Preview uploads the same slim origin entry as steady-state
		// production: platform and runtime own every Durable Object class, so
		// the origin never needs the full `index.ts` bootstrap. The full entry
		// is only the fallback for a legacy preview script that still owns
		// transferred classes (see planOriginPreviewDeploy).
		// Permanent: stored data or clients from before this change still exist.
		...(deployPlan.originEntry === 'slim'
			? { mainEntryPath: defaultProductionEntryPath }
			: {}),
		d1DatabaseName: d1.name,
		d1DatabaseId: d1.id,
		auditD1DatabaseName: auditD1.name,
		auditD1DatabaseId: auditD1.id,
		oauthKvId: oauthKv.id,
		bundleArtifactsKvId: bundleArtifactsKv.id,
		credentialUseCacheKvId: credentialUseCacheKv.id,
		communityAssetsBucketName: communityAssets.name,
		emailBlobsBucketName: emailBlobs.name,
		repoSessionBlobsBucketName: repoSessionBlobs.name,
		fileBlobsBucketName: fileBlobs.name,
		packageWasmBucketName: packageWasm.name,
		operatorBackupsBucketName: operatorBackups.name,
		recapArchiveBucketName: recapArchive.name,
		artifactsNamespace,
		workerVars: {
			CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
		},
		queueBindings: queuePlan.bindings,
		serviceBindings: [
			{
				binding: 'JOBS',
				service: `${options.workerName}-jobs`,
			},
			{
				binding: 'HIGHLIGHT',
				service: `${options.workerName}-highlight`,
			},
			{
				binding: 'REPO_PUSH_QUEUE',
				service: `${options.workerName}-push-queue`,
			},
		],
	})

	const generatedConfig = parseJsonc<Record<string, unknown>>(
		await readFile(generatedConfigPath, 'utf8'),
	)
	stripOriginDurableObjectMigrations(generatedConfig, 'preview')
	setPreviewVectorizeIndexName(generatedConfig, vectorizeIndexName)
	// PREVIEW_VECTORIZE_LAYOUT comes from the `preview-vectorize-split` label.
	const vectorLayout = applyVectorIndexLayout({
		config: generatedConfig,
		envName: 'preview',
		layoutOverride: process.env.PREVIEW_VECTORIZE_LAYOUT,
		splitIndexName: (shard) => {
			const name = splitVectorizeIndexNames[shard]
			if (!name)
				fail(`No preview split Vectorize index name for shard ${shard}.`)
			return name
		},
	})
	for (const name of vectorLayout.splitIndexNames) {
		const index = await ensureVectorizeIndex({ ...queueClient, name })
		recorder.add('vectorize', name, index.created)
	}
	await writeFile(
		generatedConfigPath,
		`${JSON.stringify(generatedConfig, null, '\t')}\n`,
		'utf8',
	)

	// Emit GitHub Actions-friendly outputs (stdout only).
	console.log(`wrangler_config=${generatedConfigPath}`)
	console.log(`origin_deploy_mode=${deployPlan.mode}`)
	console.log(`origin_entry=${deployPlan.originEntry}`)
	console.log(
		`origin_deploy_reason=${deployState.reason.startsWith('Cloudflare script probe failed') ? 'Cloudflare script probe failed; script topology is unknown.' : deployPlan.reason}`,
	)
	console.log(`d1_database_name=${d1.name}`)
	console.log(`d1_database_id=${d1.id}`)
	console.log(`audit_d1_database_name=${auditD1.name}`)
	console.log(`audit_d1_database_id=${auditD1.id}`)
	console.log(`jobs_d1_database_name=${jobsD1DatabaseName}`)
	console.log(`vectorize_index_name=${vectorizeIndexName}`)
	console.log(`vectorize_layout=${vectorLayout.layout}`)
	console.log(`oauth_kv_title=${oauthKv.title}`)
	console.log(`oauth_kv_id=${oauthKv.id}`)
	console.log(`bundle_artifacts_kv_title=${bundleArtifactsKv.title}`)
	console.log(`bundle_artifacts_kv_id=${bundleArtifactsKv.id}`)
	console.log(`credential_use_cache_kv_title=${credentialUseCacheKv.title}`)
	console.log(`credential_use_cache_kv_id=${credentialUseCacheKv.id}`)
	console.log(`community_assets_bucket_name=${communityAssets.name}`)
	console.log(`email_blobs_bucket_name=${emailBlobs.name}`)
	console.log(`repo_session_blobs_bucket_name=${repoSessionBlobs.name}`)
	console.log(`operator_backups_bucket_name=${operatorBackups.name}`)
	console.log(`recap_archive_bucket_name=${recapArchive.name}`)
	console.log(`webhook_dispatch_queue_name=${webhookDispatchQueueName}`)
	console.log(
		`webhook_dispatch_dead_letter_queue_name=${webhookDispatchDeadLetterQueueName}`,
	)
	console.log(`artifacts_namespace=${artifactsNamespace}`)
}

function listMockServerNames() {
	const mockServersRoot = path.resolve('packages/mock-servers')
	let entries: Array<string>
	try {
		entries = readdirSync(mockServersRoot)
	} catch {
		return []
	}

	return entries.filter((entry) => {
		const dir = path.join(mockServersRoot, entry)
		try {
			if (!statSync(dir).isDirectory()) {
				return false
			}
		} catch {
			return false
		}
		return readdirSync(dir).some((file) => file === 'wrangler.jsonc')
	})
}

export function listPreviewWorkerNames(workerName: string) {
	return [
		...(prRehearsalStackPattern.test(workerName)
			? [`${workerName}-app-front`, `${workerName}-app-compute`]
			: []),
		`${workerName}-api`,
		`${workerName}-runtime`,
		`${workerName}-platform`,
		workerName,
		`${workerName}-jobs`,
		`${workerName}-highlight`,
		`${workerName}-push-queue`,
		...listMockServerNames().map((service) => `${workerName}-mock-${service}`),
	]
}

export type PreviewCleanupFailure = {
	resource: string
	message: string
}

export type PreviewCleanupOptions = {
	workerName: string
	dryRun: boolean
	/** Delete only these resources (keys from a `PreviewCreatedRecord`). */
	only?: ReadonlySet<string>
	/** Record path behind `only`, repeated in the re-run hint. */
	onlyCreatedPath?: string
	sleep?: (ms: number) => Promise<void>
	deadlineMs?: number
	now?: () => number
	fetcher?: typeof fetch
	accountId?: string
	apiToken?: string
}

export function formatPreviewCleanupFailure(
	workerName: string,
	failures: ReadonlyArray<PreviewCleanupFailure>,
	onlyCreatedPath?: string,
) {
	const lines = failures.map(
		(failure) => `  - ${failure.resource}: ${failure.message}`,
	)
	return [
		`Preview cleanup failed for ${String(failures.length)} resource(s) of ${workerName}. Already-missing resources were treated as success. Re-run:`,
		`  node tools/ci/preview-resources.ts cleanup --worker-name ${workerName}${onlyCreatedPath ? ` --only-created ${onlyCreatedPath}` : ''}`,
		'or the preview workflow_dispatch cleanup action targeting this PR.',
		'Failed resources:',
		...lines,
	].join('\n')
}

export async function cleanupPreviewResources(options: PreviewCleanupOptions) {
	const {
		d1DatabaseName,
		auditD1DatabaseName,
		jobsD1DatabaseName,
		vectorizeIndexName,
		splitVectorizeIndexNames,
		oauthKvTitle,
		bundleArtifactsKvTitle,
		credentialUseCacheKvTitle,
		communityAssetsBucketName,
		emailBlobsBucketName,
		repoSessionBlobsBucketName,
		fileBlobsBucketName,
		packageWasmBucketName,
		operatorBackupsBucketName,
		recapArchiveBucketName,
		artifactsNamespace,
	} = buildPreviewResourceNames(options.workerName)
	const queuePlan = planPreviewOriginQueues(options.workerName)
	const workerNames = listPreviewWorkerNames(options.workerName)
	for (const [name, kind] of [
		...workerNames.map((name) => [name, 'worker'] as const),
		[d1DatabaseName, 'd1'] as const,
		[auditD1DatabaseName, 'd1'] as const,
		[jobsD1DatabaseName, 'd1'] as const,
		[vectorizeIndexName, 'vectorize'] as const,
		...splitVectorizeIndexNames.map((name) => [name, 'vectorize'] as const),
		[oauthKvTitle, 'kv'] as const,
		[bundleArtifactsKvTitle, 'kv'] as const,
		[credentialUseCacheKvTitle, 'kv'] as const,
		[communityAssetsBucketName, 'r2'] as const,
		[emailBlobsBucketName, 'r2'] as const,
		[repoSessionBlobsBucketName, 'r2'] as const,
		[fileBlobsBucketName, 'r2'] as const,
		[packageWasmBucketName, 'r2'] as const,
		[operatorBackupsBucketName, 'r2'] as const,
		[recapArchiveBucketName, 'r2'] as const,
		...queuePlan.queueNames.map((name) => [name, 'queue'] as const),
		[artifactsNamespace, 'artifacts'] as const,
	]) {
		assertPreviewResourceName(name, kind)
	}

	const accountId =
		options.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = options.apiToken ?? process.env.CLOUDFLARE_API_TOKEN?.trim()
	if ((!accountId || !apiToken) && !options.dryRun) {
		fail(
			'Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN for Queue cleanup.',
		)
	}
	const now = options.now ?? Date.now
	const deadlineMs = options.deadlineMs ?? now() + previewCleanupBudgetMsDefault
	const retry = {
		sleep: options.sleep,
		deadlineMs,
		now,
	}
	const queueClient = {
		accountId: accountId ?? 'dry-run-account',
		apiToken: apiToken ?? 'dry-run-token',
		queueNames: queuePlan.queueNames,
		dryRun: options.dryRun,
		fetcher: options.fetcher,
		...retry,
	}
	const failures: Array<PreviewCleanupFailure> = []

	const kept: Array<string> = []
	async function attempt(
		resource: string,
		operation: () => Promise<void>,
		key = resource,
	) {
		if (options.only && !options.only.has(key)) {
			if (!kept.includes(key)) kept.push(key)
			return
		}
		try {
			await operation()
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			console.error(`Cleanup failed for ${resource}: ${message}`)
			failures.push({ resource, message })
		}
	}

	// Give a transient failure one fresh listing after the API's normal retries.
	// Share that limit across the phase so an outage can't spend the cleanup
	// budget once per queue. The signal also bounds requests already in flight.
	async function listCleanupQueues() {
		if (options.dryRun) return []
		const client = {
			...queueClient,
			deadlineMs: Math.min(deadlineMs, now() + queueInventoryBudgetMs),
			signal: AbortSignal.timeout(queueInventoryBudgetMs),
		}
		try {
			return await listCloudflareQueues(client)
		} catch (error) {
			if (
				!isRetryableCloudflareApiError(error) ||
				client.signal.aborted ||
				now() >= client.deadlineMs
			) {
				throw error
			}
			console.error('Retrying preview queue listing from the first page.')
			return listCloudflareQueues({ ...client, maxAttempts: 1 })
		}
	}

	// Order matters, both directions: a Worker cannot be deleted while it is
	// registered as a queue consumer (code 10064), and a queue cannot be
	// deleted while a Worker still binds it as a producer (400 "still
	// referenced by a binding in a Worker"). So: consumers → Workers → queues.
	// Independent leftovers (R2 / KV / D1 / Artifacts) run after that chain so
	// a Worker 504 cannot strand them. Permanent failures are recorded and the
	// rest of the sweep continues.
	// Refresh after deleting Workers to pick up changes during the teardown.
	async function cleanQueues(phase: 'consumers' | 'queues') {
		const remove =
			phase === 'consumers' ? removePreviewQueueConsumers : deletePreviewQueue
		// Start only for an in-scope queue. If even the fresh listing fails,
		// report each affected queue without restarting the phase's retries.
		let inventory: ReturnType<typeof listCleanupQueues> | undefined
		for (const name of queuePlan.queueNames) {
			const key = `queue ${name}`
			await attempt(
				phase === 'consumers' ? `queue consumers ${name}` : key,
				async () => {
					inventory ??= listCleanupQueues()
					await remove({
						...queueClient,
						name,
						existingQueues: await inventory,
					})
				},
				key,
			)
		}
	}
	await cleanQueues('consumers')
	for (const workerName of workerNames) {
		await attempt(`worker ${workerName}`, async () => {
			await deletePreviewWorkerScript({
				name: workerName,
				dryRun: options.dryRun,
				...retry,
			})
		})
	}
	await cleanQueues('queues')
	for (const name of [
		communityAssetsBucketName,
		emailBlobsBucketName,
		repoSessionBlobsBucketName,
		fileBlobsBucketName,
		packageWasmBucketName,
		operatorBackupsBucketName,
		recapArchiveBucketName,
	]) {
		await attempt(`r2 ${name}`, async () => {
			await deletePreviewR2Bucket({
				name,
				dryRun: options.dryRun,
				accountId,
				apiToken,
				fetcher: options.fetcher,
				...retry,
			})
		})
	}
	for (const title of [
		bundleArtifactsKvTitle,
		credentialUseCacheKvTitle,
		oauthKvTitle,
	]) {
		await attempt(`kv ${title}`, async () => {
			await deletePreviewKvNamespace({
				title,
				dryRun: options.dryRun,
				...retry,
			})
		})
	}
	for (const name of [
		jobsD1DatabaseName,
		auditD1DatabaseName,
		d1DatabaseName,
	]) {
		await attempt(`d1 ${name}`, async () => {
			await deletePreviewD1Database({
				name,
				dryRun: options.dryRun,
				...retry,
			})
		})
	}
	for (const name of [vectorizeIndexName, ...splitVectorizeIndexNames]) {
		await attempt(`vectorize ${name}`, async () => {
			await deletePreviewVectorizeIndex({ ...queueClient, name })
		})
	}
	await attempt(`artifacts ${artifactsNamespace}`, async () => {
		await deletePreviewArtifactsNamespace({
			namespace: artifactsNamespace,
			dryRun: options.dryRun,
			accountId,
			apiToken,
			fetcher: options.fetcher,
			...retry,
		})
	})

	if (kept.length > 0) {
		console.error(
			`Kept ${kept.length} preview resources this run did not create: ${kept.join(', ')}`,
		)
	}
	if (failures.length > 0) {
		throw new Error(
			formatPreviewCleanupFailure(
				options.workerName,
				failures,
				options.onlyCreatedPath,
			),
		)
	}
}

/**
 * Delete only the per-PR app, audit, and jobs D1 databases so the next preview
 * ensure / migrations apply bootstraps a fresh ledger. Used when rename-aware
 * `d1_migrations` rewrite cannot match (#2776). Never touches production or
 * `kody-branch-*` previews (docs and this guard are PR-only).
 */
export const resetPreviewD1WorkerNamePattern = /^kody-pr-\d+$/

export async function resetPreviewD1Databases(options: {
	workerName: string
	dryRun: boolean
	sleep?: (ms: number) => Promise<void>
	maxAttempts?: number
	deadlineMs?: number
	now?: () => number
}) {
	if (!resetPreviewD1WorkerNamePattern.test(options.workerName)) {
		throw new Error(
			`Refusing to reset D1 databases for "${options.workerName}": reset-d1 is limited to kody-pr-<number> (not branch previews or production).`,
		)
	}
	const { d1DatabaseName, auditD1DatabaseName, jobsD1DatabaseName } =
		buildPreviewResourceNames(options.workerName)
	const names = [jobsD1DatabaseName, auditD1DatabaseName, d1DatabaseName]
	// Validate every name before deleting any so a truncation mismatch cannot
	// remove one database and then fail on another.
	for (const name of names) {
		assertPreviewResourceName(name, 'd1')
	}
	for (const name of names) {
		await deletePreviewD1Database({
			name,
			dryRun: options.dryRun,
			sleep: options.sleep,
			maxAttempts: options.maxAttempts,
			deadlineMs: options.deadlineMs,
			now: options.now,
		})
	}
	console.error(
		`Preview D1 reset for ${options.workerName}: deleted ${names.join(', ')}. Re-run Deploy Preview Resources (or ensure + migrations apply + seed).`,
	)
}

async function main() {
	const { command, options } = parseArgs(process.argv.slice(2))

	if (!process.env.CLOUDFLARE_API_TOKEN && !options.dryRun) {
		fail(
			'Missing CLOUDFLARE_API_TOKEN (required for Wrangler resource operations).',
		)
	}

	if (command === 'ensure') {
		await ensurePreviewResources(options)
		return
	}

	if (command === 'reset-d1') {
		await resetPreviewD1Databases(options)
		return
	}

	await cleanupPreviewResources({
		...options,
		...(options.onlyCreatedPath
			? {
					only: readPreviewCreatedRecord(
						options.onlyCreatedPath,
						options.workerName,
					),
				}
			: {}),
	})
}

if (isExecutedDirectly(import.meta.url)) {
	try {
		await main()
	} catch (error) {
		fail(error instanceof Error ? error.message : String(error))
	}
}
