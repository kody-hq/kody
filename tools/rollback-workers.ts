import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs, promisify } from 'node:util'
import { isExecutedDirectly, resolveLocalBinary } from './node-runtime.ts'

const execute = promisify(execFile)
const order = ['kody-production', 'kody-runtime', 'kody-platform'] as const
type Worker = (typeof order)[number]
export type WorkerTuple = Record<Worker, string>

const config: Record<Worker, string> = {
	'kody-production': 'packages/worker/wrangler.jsonc',
	'kody-runtime': 'packages/runtime-worker/wrangler.jsonc',
	'kody-platform': 'packages/platform-worker/wrangler.jsonc',
}
const versionId =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const receiptPrefix = 'kody-last-good-v1:'
const confirmation = 'ROLL BACK'

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object'
		? (value as Record<string, unknown>)
		: undefined
}

function validId(value: unknown): value is string {
	return typeof value === 'string' && versionId.test(value)
}

function parseTuple(value: unknown): WorkerTuple {
	const fields = record(value)
	if (!fields || !order.every((worker) => validId(fields[worker]))) {
		throw new Error('Invalid Worker tuple: expected three version UUIDs.')
	}
	return fields as WorkerTuple
}

function tupleFromIds(ids: ReadonlyArray<string>): WorkerTuple {
	return parseTuple(
		Object.fromEntries(order.map((worker, i) => [worker, ids[i]])),
	)
}

export function lastGoodDeploymentMessage(tuple: WorkerTuple) {
	const ids = order.map((worker) =>
		parseTuple(tuple)[worker].replaceAll('-', ''),
	)
	return receiptPrefix + Buffer.from(ids.join(''), 'hex').toString('base64url')
}

function decodeReceipt(message: unknown) {
	if (typeof message !== 'string' || !message.startsWith(receiptPrefix))
		return null
	const encoded = message.slice(receiptPrefix.length)
	if (!/^[\w-]{64}$/.test(encoded)) return null
	const bytes = Buffer.from(encoded, 'base64url').toString('hex')
	const ids = order.map((_, index) =>
		bytes
			.slice(index * 32, index * 32 + 32)
			.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
	)
	return tupleFromIds(ids)
}

export function liveVersion(deployment: unknown) {
	const versions = record(deployment)?.versions
	if (!Array.isArray(versions)) return null
	const live = versions
		.map(record)
		.filter((version) => version?.percentage !== 0)
	const id = live[0]?.version_id
	return live.length === 1 && live[0]?.percentage === 100 && validId(id)
		? id
		: null
}

export function discoverLastGoodTuple(deployments: unknown): WorkerTuple {
	const sorted = Array.isArray(deployments)
		? deployments
				.map(record)
				.filter((deployment) => typeof deployment?.created_on === 'string')
				.sort((a, b) =>
					String(b?.created_on).localeCompare(String(a?.created_on)),
				)
		: []
	for (const deployment of sorted) {
		const tuple = decodeReceipt(
			record(deployment?.annotations)?.['workers/message'],
		)
		if (tuple && liveVersion(deployment) === tuple['kody-production'])
			return tuple
	}
	throw new Error(
		'No verified production tuple in Wrangler deployment history. Use the rollback runbook to identify a known-good tuple; do not guess from uploaded versions.',
	)
}

type Undo = { previous: WorkerTuple; target: WorkerTuple }
type RollbackOperations = {
	readLive: () => Promise<WorkerTuple>
	discover: () => Promise<WorkerTuple>
	validateTarget: (target: WorkerTuple) => Promise<void>
	print: (line: string) => void
	confirm: () => Promise<string>
	saveUndo: (undo: Undo) => Promise<string>
	deploy: (worker: Worker, id: string) => Promise<void>
	verify: (target: WorkerTuple) => Promise<void>
}

export async function runWorkerRollback(ops: RollbackOperations, undo?: Undo) {
	const [previous, target] = await Promise.all([
		ops.readLive(),
		undo ? undo.previous : ops.discover(),
	])
	if (
		undo &&
		order.some(
			(worker) =>
				previous[worker] !== undo.previous[worker] &&
				previous[worker] !== undo.target[worker],
		)
	)
		throw new Error(
			'Live versions have changed since this rollback record. Refusing to undo.',
		)
	await ops.validateTarget(target)
	ops.print(
		undo
			? 'Undo production worker rollback:'
			: 'Roll back production workers in this order:',
	)
	for (const worker of order) {
		ops.print(
			`${worker}: ${previous[worker]} -> ${target[worker]}${previous[worker] === target[worker] ? ' (unchanged)' : ''}`,
		)
	}
	const changed = order.filter((worker) => previous[worker] !== target[worker])
	if (!changed.length) {
		await ops.verify(target)
		ops.print('Already on the target tuple; health and package execute passed.')
		return true
	}
	if ((await ops.confirm()).trim() !== confirmation) {
		ops.print('Not confirmed; no changes made.')
		return false
	}
	const rechecked = await ops.readLive()
	if (order.some((worker) => previous[worker] !== rechecked[worker])) {
		throw new Error(
			'Live versions changed while awaiting confirmation. Nothing changed by this tool; run it again.',
		)
	}
	const undoFile = await ops.saveUndo({ previous, target })
	ops.print(
		`Pre-rollback tuple saved. Undo: npm run rollback:workers -- --undo "${undoFile}"`,
	)
	for (const worker of changed) await ops.deploy(worker, target[worker])
	await ops.verify(target)
	ops.print(
		'Rollback verified: live versions, /health, and package execute with a kody: import.',
	)
	return true
}

export async function workerVersionCommand(
	worker: Worker,
	args: ReadonlyArray<string>,
) {
	const { stdout } = await execute(
		resolveLocalBinary('wrangler'),
		[
			...args,
			'--name',
			worker,
			'--config',
			config[worker],
			...(worker === 'kody-production' ? ['--env', 'production'] : []),
		],
		{
			env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
			timeout: 90_000,
		},
	)
	return stdout
}

export async function readLiveWorkerTuple() {
	return tupleFromIds(
		await Promise.all(
			order.map(async (worker) => {
				const active = liveVersion(
					JSON.parse(
						await workerVersionCommand(worker, [
							'deployments',
							'status',
							'--json',
						]),
					),
				)
				if (!active)
					throw new Error(
						`${worker} does not have a single live version at 100%; use the rollback runbook.`,
					)
				return active
			}),
		),
	)
}

export async function recordVerifiedWorkerTuple(expected: WorkerTuple) {
	const actual = await readLiveWorkerTuple()
	if (order.some((worker) => actual[worker] !== expected[worker])) {
		throw new Error(
			'The live deployment changed before recording the verified tuple.',
		)
	}
	await workerVersionCommand('kody-production', [
		'versions',
		'deploy',
		`${expected['kody-production']}@100%`,
		'--yes',
		'--message',
		lastGoodDeploymentMessage(expected),
	])
}

async function main() {
	const { values } = parseArgs({
		options: { undo: { type: 'string' }, 'canary-package': { type: 'string' } },
	})
	const canary =
		values['canary-package'] ?? process.env.KODY_ROLLBACK_CANARY_PACKAGE
	if (!canary || !/^kody:@[^/\s]+\/[^\s]+$/.test(canary)) {
		throw new Error(
			'Set KODY_ROLLBACK_CANARY_PACKAGE or pass --canary-package with a known, read-only kody:@scope/package import.',
		)
	}
	const saved = values.undo
		? record(JSON.parse(await readFile(values.undo, 'utf8')))
		: undefined
	const undo = values.undo
		? {
				previous: parseTuple(saved?.previous),
				target: parseTuple(saved?.target),
			}
		: undefined
	const result = await runWorkerRollback(
		{
			readLive: readLiveWorkerTuple,
			async discover() {
				return discoverLastGoodTuple(
					JSON.parse(
						await workerVersionCommand('kody-production', [
							'deployments',
							'list',
							'--json',
						]),
					),
				)
			},
			async validateTarget(target) {
				await Promise.all(
					order.map(async (worker) => {
						const version = record(
							JSON.parse(
								await workerVersionCommand(worker, [
									'versions',
									'view',
									target[worker],
									'--json',
								]),
							),
						)
						if (version?.id !== target[worker])
							throw new Error(`Rollback target not found for ${worker}.`)
					}),
				)
			},
			print: console.log,
			async confirm() {
				if (!process.stdin.isTTY) return ''
				const prompt = createInterface({
					input: process.stdin,
					output: process.stdout,
				})
				try {
					return await prompt.question(
						`Verify the deploy queue is frozen and the current data and DO schema are rollback compatible. Type ${confirmation} to proceed: `,
					)
				} finally {
					prompt.close()
				}
			},
			async saveUndo(value) {
				const file = join(
					homedir(),
					`kody-worker-rollback-${randomUUID()}.json`,
				)
				await writeFile(file, JSON.stringify(value, null, 2) + '\n', {
					mode: 0o600,
					flag: 'wx',
				})
				return file
			},
			async deploy(worker, id) {
				await workerVersionCommand(worker, [
					'rollback',
					id,
					'--yes',
					'--message',
					'Operator-approved fleet rollback',
				])
			},
			async verify(target) {
				const actual = await readLiveWorkerTuple()
				if (order.some((worker) => actual[worker] !== target[worker])) {
					throw new Error(
						'Cloudflare live versions do not match the rollback target.',
					)
				}
				const health = await fetch('https://kody.codes/health?format=json', {
					redirect: 'error',
					signal: AbortSignal.timeout(10_000),
				})
				if (!health.ok || record(await health.json())?.ok !== true) {
					throw new Error('Production /health failed after rollback.')
				}
				const source = `import * as canary from ${JSON.stringify(canary)}; export default () => Object.keys(canary).length > 0 ? 42 : 0`
				const { stdout } = await execute(
					resolveLocalBinary('kody'),
					['execute', '--context', 'cloud', '--code', source, '--json'],
					{ timeout: 120_000 },
				)
				const result = record(JSON.parse(stdout))
				if (
					result?.isError !== false ||
					record(result.structuredContent)?.result !== 42
				) {
					throw new Error(
						'Production package-import canary failed after rollback.',
					)
				}
			},
		},
		undo,
	)
	if (!result) process.exitCode = 1
}

if (isExecutedDirectly(import.meta.url)) {
	await main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error))
		process.exitCode = 1
	})
}
