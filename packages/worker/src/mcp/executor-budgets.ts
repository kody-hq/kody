import type { PackageModuleSelector } from '#worker/package-invocations/common.ts'

/**
 * Sandbox budget for interactive runs: MCP and ad-hoc execute, package export
 * HTTP invokes, and synchronous webhooks.
 */
export const defaultExecutorTimeoutMs = 90_000

/**
 * Sandbox budget for background runs nobody waits on: jobs (and package exports
 * they import), async webhook deliveries, package subscriptions, and workflow
 * steps. Same on every plan. Long enough for one fetch to use its full
 * 5-minute deadline.
 */
export const backgroundExecutorTimeoutMs = 5 * 60_000

export const mcpTaskWorkflowTimeoutSeconds = 6 * 60

const backgroundDeliveryRunSurfaces = ['subscription', 'webhook'] as const

/** Webhook records cover both sync and background deliveries. */
export function isBackgroundDeliveryRunSurface(
	surface: string,
): surface is (typeof backgroundDeliveryRunSurfaces)[number] {
	return backgroundDeliveryRunSurfaces.some(
		(candidate) => candidate === surface,
	)
}

/** Exports inherit the caller's budget or the interactive executor default. */
export function packageModuleDefaultTimeoutMs(
	kind: PackageModuleSelector['kind'],
) {
	return isBackgroundDeliveryRunSurface(kind)
		? backgroundExecutorTimeoutMs
		: undefined
}
