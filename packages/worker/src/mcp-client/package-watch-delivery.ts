/**
 * How the hub reaches packages for the remote-server topics. The hub runs
 * on an alarm with no user request, so it loads subscriptions and invokes
 * handlers itself, through the same code the connection topics use.
 * Imports are deferred so the hub does not load the package runtime until
 * a delivery happens.
 */
import {
	mcpPackageTopics,
	type McpHubPackageDelivery,
	type McpPackageTopic,
	type McpPackageWatch,
} from './hub-features.ts'
import type { McpChangeListKind } from './change-log.ts'

type DeliveryEnv = Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>

const listKinds = ['tools', 'prompts', 'resources'] as const

/** Reads one manifest subscription's filters. Null when it names no server. */
export function toMcpPackageWatch(input: {
	packageId: string
	topic: McpPackageTopic
	filters: Record<string, unknown> | null
}): McpPackageWatch | null {
	const filters = input.filters ?? {}
	const server = filters['server']
	if (typeof server !== 'string' || !server.trim()) return null
	const base = { packageId: input.packageId, topic: input.topic, server }
	if (input.topic === mcpPackageTopics.catalog) {
		const kinds = Array.isArray(filters['kinds'])
			? filters['kinds'].filter((kind): kind is McpChangeListKind =>
					listKinds.includes(kind as McpChangeListKind),
				)
			: null
		return kinds ? { ...base, kinds } : base
	}
	if (input.topic === mcpPackageTopics.resource) {
		const uri = filters['uri']
		return typeof uri === 'string' && uri ? { ...base, uri } : null
	}
	const event = filters['event']
	if (typeof event !== 'string' || !event) return null
	const args = filters['arguments']
	return {
		...base,
		event,
		...(args && typeof args === 'object' && !Array.isArray(args)
			? { arguments: args as Record<string, unknown> }
			: {}),
	}
}

export function createMcpHubPackageDelivery(input: {
	env: DeliveryEnv
	ownerId: () => string
}): McpHubPackageDelivery {
	return {
		async load() {
			const [
				{ getAppBaseUrl },
				{ loadMatchingPackageSubscriptions },
				{ listEnabledMcpServerSettingRows },
				{ canCallerUseMcpServer },
			] = await Promise.all([
				import('#worker/app-base-url.ts'),
				import('#worker/package-invocations/admin-package-subscriptions.ts'),
				import('./settings-repo.ts'),
				import('./package-access.ts'),
			])
			const userId = input.ownerId()
			const baseUrl = getAppBaseUrl({ env: input.env })
			const servers = await listEnabledMcpServerSettingRows({
				db: input.env.APP_DB,
				userId,
			})
			const watches: Array<McpPackageWatch> = []
			let complete = true
			for (const topic of Object.values(mcpPackageTopics)) {
				const { subscriptions, discoveryErrors } =
					await loadMatchingPackageSubscriptions({
						env: input.env,
						baseUrl,
						userId,
						topic,
					})
				if (discoveryErrors.length > 0) complete = false
				for (const { savedPackage, subscription } of subscriptions) {
					const watch = toMcpPackageWatch({
						packageId: savedPackage.id,
						topic,
						filters: subscription.filters,
					})
					if (!watch) continue
					// The same rule a package tool call passes: the server must
					// be enabled and its usage setting must allow this package.
					const server = servers.find(
						(row) => row.id === watch.server || row.name === watch.server,
					)
					if (
						!server ||
						!canCallerUseMcpServer({
							usageMode: server.usage_mode,
							allowedPackageIds: server.allowedPackageIds,
							packageId: savedPackage.id,
						})
					) {
						continue
					}
					watches.push({ ...watch, server: server.id })
				}
			}
			return { complete, watches }
		},
		async invoke(delivery) {
			const [
				{ getAppBaseUrl },
				{ readPreExecutionPackageInvocationInfrastructureCode },
				{ invokePackageSubscription },
				{ runQueueableDynamicWorkerWork },
				{ listSavedPackagesByIds },
			] = await Promise.all([
				import('#worker/app-base-url.ts'),
				import('#worker/package-invocations/admin-package-subscriptions.ts'),
				import('#worker/package-invocations/service.ts'),
				import('#worker/dynamic-worker-evaluation-budget.ts'),
				import('#worker/package-registry/repo.ts'),
			])
			const [savedPackage] = await listSavedPackagesByIds(input.env.APP_DB, {
				userId: input.ownerId(),
				packageIds: [delivery.packageId],
			})
			// A package that is gone has nothing left to deliver to.
			if (!savedPackage) return true
			const response = await runQueueableDynamicWorkerWork(() =>
				invokePackageSubscription({
					env: input.env as Env,
					baseUrl: getAppBaseUrl({ env: input.env }),
					savedPackage,
					topic: delivery.topic,
					params: delivery.payload,
					idempotencyKey: delivery.idempotencyKey,
					source: 'mcp-client',
					request: { kind: 'platform-event', sourceId: 'mcp-client' },
				}),
			)
			return !readPreExecutionPackageInvocationInfrastructureCode(response)
		},
	}
}
