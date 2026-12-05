import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fleetCanaryImportPattern } from '@kody-internal/shared/fleet-canary.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import {
	readLiveWorkerTuple,
	recordVerifiedWorkerTuple,
	workerVersionCommand,
	type WorkerTuple,
} from '../rollback-workers.ts'
import { promoteWorkerTuple } from './promote-worker-tuple.ts'
import { cloudflareApiRequest } from './resource-utils.ts'
import { verifyFleetMigrationWindow } from './worker-fleet-schema-gate.ts'
import {
	liveFleetCanaryInput,
	runFleetCanaries,
} from './worker-fleet-canaries.ts'
import {
	assertWorkerTupleCompatibility,
	fleetUploadMessage,
	readFleetUploadMessage,
} from './worker-tuple-compatibility.ts'

const execute = promisify(execFile)
const workers = ['kody-platform', 'kody-runtime', 'kody-production'] as const
type FleetWorker = (typeof workers)[number]

type Health = {
	ok?: boolean
	status?: string
	commitSha?: string
	versionId?: string
}

export function fleetHealthMatches(
	worker: FleetWorker,
	health: Health,
	version: string,
	commit: string,
) {
	return (
		health.versionId === version &&
		health.commitSha === commit &&
		(worker === 'kody-production' ? health.ok === true : health.status === 'ok')
	)
}

async function readHealth(url: string): Promise<Health> {
	const response = await fetch(url, {
		headers: { Accept: 'application/json' },
		redirect: 'error',
		signal: AbortSignal.timeout(10_000),
	})
	if (!response.ok)
		throw new Error(`Fleet health returned HTTP ${response.status}.`)
	return (await response.json()) as Health
}

async function readVersion(worker: FleetWorker, id: string) {
	const version = JSON.parse(
		await workerVersionCommand(worker, ['versions', 'view', id, '--json']),
	) as { id?: string; annotations?: Record<string, unknown> }
	if (version.id !== id)
		throw new Error(`Cannot identify version of ${worker}.`)
	return {
		tag: version.annotations?.['workers/tag'],
		message: version.annotations?.['workers/message'],
	}
}

async function main() {
	const {
		DEPLOY_COMMIT_SHA: sha,
		FLEET_REHEARSED_SHA: rehearsedSha,
		FLEET_DEPLOY_TAG: tag,
		CLOUDFLARE_ACCOUNT_ID: accountId,
		CLOUDFLARE_API_TOKEN: apiToken,
		ORIGIN_CONFIG: originConfig,
	} = process.env
	if (
		!sha ||
		!tag ||
		!accountId ||
		!apiToken ||
		!originConfig ||
		sha !== rehearsedSha
	) {
		throw new Error(
			'Fleet deployment requires a successful rehearsal of this commit and configured Cloudflare access.',
		)
	}
	const canaries = liveFleetCanaryInput(process.env)
	if (
		!canaries.executeToken.trim() ||
		!canaries.cliToken.trim() ||
		!fleetCanaryImportPattern.test(canaries.packageImport)
	) {
		throw new Error(
			'Provision the production fleet canary package and scoped tokens first.',
		)
	}
	const staged: WorkerTuple = {
		'kody-platform': process.env.STAGED_PLATFORM ?? '',
		'kody-runtime': process.env.STAGED_RUNTIME ?? '',
		'kody-production': process.env.STAGED_ORIGIN ?? '',
	}
	if (workers.some((worker) => !/^[0-9a-f-]{36}$/i.test(staged[worker]))) {
		throw new Error('All three staged Worker version IDs are required.')
	}
	const { result } = await cloudflareApiRequest<{ subdomain: string }>({
		accountId,
		apiToken,
		pathname: '/workers/subdomain',
	})
	if (!result || !/^[a-z0-9-]+$/.test(result.subdomain)) {
		throw new Error('Cloudflare workers.dev subdomain is unavailable.')
	}
	const healthUrls: Record<FleetWorker, string> = {
		'kody-production': new URL(
			'/health?format=json',
			process.env.APP_BASE_URL || 'https://kody.codes',
		).href,
		'kody-platform': `https://kody-platform.${result.subdomain}.workers.dev/__platform/health`,
		'kody-runtime': `https://kody-runtime.${result.subdomain}.workers.dev/__runtime/health`,
	}
	const expectedMessage = fleetUploadMessage(sha)
	await promoteWorkerTuple(staged, {
		readLive: readLiveWorkerTuple,
		async verifyStaged(previous) {
			const [live, ...versions] = await Promise.all([
				readVersion('kody-production', previous['kody-production']),
				...workers.map((worker) => readVersion(worker, staged[worker])),
			])
			if (
				versions.some(
					(version) =>
						version.tag !== tag || version.message !== expectedMessage,
				)
			) {
				throw new Error(
					'The staged versions do not all belong to this run and commit.',
				)
			}
			const declared = readFleetUploadMessage(versions[2]?.message)
			if (!declared)
				throw new Error('Staged origin compatibility was not declared.')
			assertWorkerTupleCompatibility(
				readFleetUploadMessage(live.message)?.origin ?? 1,
				declared,
			)
		},
		async verifySchema(previous) {
			const health = await readHealth(healthUrls['kody-production'])
			if (
				!health.ok ||
				!health.commitSha ||
				(health.versionId && health.versionId !== previous['kody-production'])
			) {
				throw new Error('Cannot determine the live origin for the schema gate.')
			}
			await verifyFleetMigrationWindow(health.commitSha, sha)
			for (const binding of ['APP_DB', 'AUDIT_DB']) {
				try {
					await execute(
						process.execPath,
						[
							'./wrangler-env.ts',
							'd1',
							'migrations',
							'apply',
							binding,
							'--remote',
							'--config',
							originConfig,
						],
						{ timeout: 180_000 },
					)
				} catch {
					throw new Error(
						`The ${binding} expand migration step failed before promotion.`,
					)
				}
			}
		},
		async rehearseCanaries() {
			console.log(
				'Isolated fleet canaries already passed for the staged commit.',
			)
		},
		async promote(worker, version) {
			await workerVersionCommand(worker, [
				'versions',
				'deploy',
				`${version}@100%`,
				'--yes',
				'--message',
				`Fleet promotion ${tag}`,
			])
		},
		async verifyLiveCanaries(tuple) {
			if (tuple === staged) {
				await Promise.all(
					workers.map(async (worker) => {
						const health = await readHealth(healthUrls[worker])
						if (!fleetHealthMatches(worker, health, tuple[worker], sha)) {
							throw new Error(
								`Live ${worker} health did not report the staged version and commit.`,
							)
						}
					}),
				)
			}
			await runFleetCanaries(canaries)
		},
		async restore(worker, version) {
			await workerVersionCommand(worker, [
				'rollback',
				version,
				'--yes',
				'--message',
				`Automatic fleet rollback ${tag}`,
			])
		},
		recordVerified: recordVerifiedWorkerTuple,
	})
}

if (isExecutedDirectly(import.meta.url)) {
	if (process.argv[2] === '--upload-message') {
		console.log(fleetUploadMessage(process.env.DEPLOY_COMMIT_SHA ?? ''))
	} else {
		await main().catch((error: unknown) => {
			if (error instanceof AggregateError) {
				console.error(error.message)
			} else {
				console.error(
					error instanceof Error ? error.message : 'Fleet deployment failed.',
				)
			}
			process.exitCode = 1
		})
	}
}
