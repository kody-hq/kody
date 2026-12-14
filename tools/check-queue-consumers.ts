import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { resolveDeadLetterQueue } from '#worker/dead-letter/queues.ts'
import { resolveWorkerQueue } from '#worker/queue-routes.ts'
import { parseJsonc } from './ci/resource-utils.ts'
import { isExecutedDirectly } from './node-runtime.ts'

/**
 * The origin worker is the only one whose `queue()` export is
 * `handleQueueBatch` (packages/worker/src/queue-handler.ts).
 */
const queueHandlerWranglerConfigPath = 'packages/worker/wrangler.jsonc'

/**
 * Workers on the origin source tree that export no `queue()` handler, so any
 * consumer they declare is unhandled. The jobs and push-queue workers have
 * their own single-queue handlers and are not checked here.
 */
const queuelessWranglerConfigPaths = [
	'packages/platform-worker/wrangler.jsonc',
	'packages/runtime-worker/wrangler.jsonc',
]

type WranglerScope = { queues?: { consumers?: Array<{ queue?: unknown }> } }
type WranglerConfig = WranglerScope & { env?: Record<string, WranglerScope> }

export type UnhandledQueueConsumer = {
	configPath: string
	scope: string
	queue: string
}

export function findUnhandledQueueConsumers(input: {
	configPath: string
	config: WranglerConfig
	/** False for a worker with no `queue()` export: every consumer is unhandled. */
	hasQueueHandler?: boolean
}): Array<UnhandledQueueConsumer> {
	const hasQueueHandler = input.hasQueueHandler ?? true
	const scopes: Array<[string, WranglerScope]> = [
		['top-level', input.config],
		...Object.entries(input.config.env ?? {}).map(
			([name, scope]): [string, WranglerScope] => [`env.${name}`, scope],
		),
	]
	const unhandled: Array<UnhandledQueueConsumer> = []
	for (const [scope, value] of scopes) {
		for (const consumer of value?.queues?.consumers ?? []) {
			const queue = typeof consumer.queue === 'string' ? consumer.queue : ''
			if (
				hasQueueHandler &&
				queue &&
				(resolveDeadLetterQueue(queue) || resolveWorkerQueue(queue))
			) {
				continue
			}
			unhandled.push({ configPath: input.configPath, scope, queue })
		}
	}
	return unhandled
}

export async function checkQueueConsumers(repoRoot = process.cwd()) {
	const unhandled: Array<UnhandledQueueConsumer> = []
	for (const configPath of [
		queueHandlerWranglerConfigPath,
		...queuelessWranglerConfigPaths,
	]) {
		const config = parseJsonc<WranglerConfig>(
			await readFile(path.join(repoRoot, configPath), 'utf8'),
		)
		unhandled.push(
			...findUnhandledQueueConsumers({
				configPath,
				config,
				hasQueueHandler: configPath === queueHandlerWranglerConfigPath,
			}),
		)
	}
	return unhandled
}

if (isExecutedDirectly(import.meta.url)) {
	const unhandled = await checkQueueConsumers()
	if (unhandled.length > 0) {
		for (const entry of unhandled) {
			console.error(
				`${entry.configPath} (${entry.scope}) declares consumer queue "${entry.queue}" with no handler in packages/worker/src/queue-handler.ts. Add it to workerQueueRoutes (queue-routes.ts) and handleQueueBatch, or to deadLetterQueues; only packages/worker/wrangler.jsonc has a queue() export.`,
			)
		}
		process.exit(1)
	}
	console.log('queue-consumers:check passed')
}
