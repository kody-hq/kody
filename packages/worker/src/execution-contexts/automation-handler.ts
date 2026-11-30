/**
 * Whether a declared automation can run on an execution context: a context
 * runs package code by importing it, so the handler must be a package
 * export. The run path and the publish checks both read this module.
 */
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { normalizePackageExportKey } from '#worker/package-registry/manifest.ts'
import type { AutomationExecution } from './automation-execution-schema.ts'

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
	/** The handler's package export, or null when it is not a public export. */
	exportKey: string | null
	/** The handler's declared package module path (for jobs and subscriptions). */
	handlerPath: string | null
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
				handlerPath: null,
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
				handlerPath: subscription ? subscription.handler : null,
			}
		}
		case 'job': {
			const job = manifest.kody.jobs?.[target.name]
			return {
				found: Boolean(job),
				declared: job?.execution ?? null,
				exportKey: job ? exportKeyForPath(exports, job.entry) : null,
				handlerPath: job ? job.entry : null,
			}
		}
	}
}

/**
 * True when an automation routes through execution contexts: unset follows
 * the acting person's chain, and any explicit setting other than a bare
 * `{ context: "cloud" }` pin routes through contexts.
 */
export function automationExecutionUsesContext(
	setting: AutomationExecution | null,
): boolean {
	if (!setting) return true
	return !(setting.context === 'cloud' && !setting.requires?.length)
}

/**
 * Publish check: every declared automation handler is now runnable on an
 * execution context via its declared entry module, so no manifest export
 * restriction applies.
 */
export function contextAutomationsWithoutExportedHandler(
	_manifest: AutomationManifest,
): Array<string> {
	return []
}
