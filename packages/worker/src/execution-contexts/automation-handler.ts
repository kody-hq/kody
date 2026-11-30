/**
 * Whether a declared automation can run on an execution context: a context
 * runs package code by importing it, so the handler must be a package
 * export. The run path and the publish checks both read this module.
 */
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { normalizePackageExportKey } from '#worker/package-registry/manifest.ts'
import {
	type AutomationExecution,
	parseAutomationExecution,
} from './automation-execution-schema.ts'

type ManifestExports = Record<string, unknown>

/**
 * The export whose runtime target is `path`. A context runs package code by
 * importing it, so a job or subscription handler on a context must also be
 * an export.
 */
export function exportKeyForPath(exports: ManifestExports, path: string) {
	const wanted = normalizePath(path)
	for (const [key, target] of Object.entries(exports)) {
		const runtime =
			typeof target === 'string'
				? target
				: target && typeof target === 'object'
					? ((target as { import?: unknown; default?: unknown }).import ??
						(target as { default?: unknown }).default)
					: null
		if (typeof runtime === 'string' && normalizePath(runtime) === wanted) {
			return key
		}
	}
	return null
}

function normalizePath(path: string) {
	return path.trim().replace(/^\.\//, '')
}

type AutomationManifest = {
	exports?: AuthoredPackageJson['exports']
	kody: Pick<AuthoredPackageJson['kody'], 'jobs' | 'webhooks' | 'subscriptions'>
}

type DeclaredAutomationKind = 'job' | 'webhook' | 'subscription'

export type DeclaredAutomationHandler = {
	found: boolean
	declared: unknown
	/** The handler's package export, or null when it is not one. */
	exportKey: string | null
}

export const automationHandlerNotExportedReason =
	'its handler is not a package export, so a context cannot import it'

export const automationHandlerNotExportedFix =
	'Export the handler from the package, or remove its execution setting.'

/** One declared job, webhook, or subscription and its handler's export. */
export function declaredAutomationHandler(
	manifest: AutomationManifest,
	target: { kind: DeclaredAutomationKind; name: string },
): DeclaredAutomationHandler {
	const exports = manifest.exports ?? {}
	switch (target.kind) {
		case 'webhook': {
			const webhook = manifest.kody.webhooks?.find(
				(entry) => entry.name === target.name,
			)
			return {
				found: Boolean(webhook),
				declared: webhook?.execution ?? null,
				exportKey: webhook ? normalizePackageExportKey(webhook.export) : null,
			}
		}
		case 'subscription': {
			const subscription = manifest.kody.subscriptions?.[target.name]
			return {
				found: Boolean(subscription),
				declared: subscription?.execution ?? null,
				exportKey: subscription
					? exportKeyForPath(exports, subscription.handler)
					: null,
			}
		}
		case 'job': {
			const job = manifest.kody.jobs?.[target.name]
			return {
				found: Boolean(job),
				declared: job?.execution ?? null,
				exportKey: job ? exportKeyForPath(exports, job.entry) : null,
			}
		}
	}
}

/** False for no setting and for an explicit cloud pin; both run on Kody cloud. */
export function automationExecutionUsesContext(
	setting: AutomationExecution | null,
): setting is AutomationExecution {
	if (!setting) return false
	return !(setting.context === 'cloud' && !setting.requires?.length)
}

/**
 * Publish check: every declared automation whose own `execution` routes it to
 * a context but whose handler no context can import. Such a run always fails.
 */
export function contextAutomationsWithoutExportedHandler(
	manifest: AutomationManifest,
): Array<string> {
	const targets: Array<{
		kind: DeclaredAutomationKind
		name: string
		field: string
	}> = [
		...Object.keys(manifest.kody.jobs ?? {}).map((name) => ({
			kind: 'job' as const,
			name,
			field: `kody.jobs.${name}`,
		})),
		...(manifest.kody.webhooks ?? []).map((webhook, index) => ({
			kind: 'webhook' as const,
			name: webhook.name,
			field: `kody.webhooks[${index}] ("${webhook.name}")`,
		})),
		...Object.keys(manifest.kody.subscriptions ?? {}).map((topic) => ({
			kind: 'subscription' as const,
			name: topic,
			field: `kody.subscriptions[${JSON.stringify(topic)}]`,
		})),
	]
	return targets.flatMap((target) => {
		const handler = declaredAutomationHandler(manifest, target)
		if (handler.exportKey !== null) return []
		if (
			!automationExecutionUsesContext(
				parseAutomationExecution(handler.declared),
			)
		) {
			return []
		}
		return [
			`${target.field} asks for an execution context, but ${automationHandlerNotExportedReason} and every run would fail. ${automationHandlerNotExportedFix}`,
		]
	})
}
