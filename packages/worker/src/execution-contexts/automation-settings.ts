/**
 * Effective execution setting for one automation: the override set from the
 * API, CLI or UI, else the manifest's `execution`, else the acting person's
 * chain.
 */
import {
	type AutomationExecution,
	parseAutomationExecution,
} from './automation-execution-schema.ts'
import type { AutomationRouting } from './automation-execution.ts'
import { automationExecutionUsesContext } from './automation-handler.ts'

export const automationExecutionKinds = [
	'job',
	'webhook',
	'subscription',
] as const
export type AutomationExecutionKind = (typeof automationExecutionKinds)[number]

/** Which declared automation a package run is, to look up its setting. */
export type AutomationExecutionTarget =
	| { kind: 'job'; name: string; jobId: string }
	| { kind: 'webhook' | 'subscription'; name: string }
	/** Package workflows carry their setting from `workflows.create` (null follows the chain). */
	| {
			kind: 'workflow'
			exportName: string
			execution: AutomationExecution | null
	  }

export const automationInternalSpecifierMarker = '__kody_internal_automation__'

export type AutomationInternalHandler = {
	packageName: string
	kind: 'job' | 'subscription'
	name: string
	modulePath: string
	specifier: string
}

export function automationInternalSpecifier(
	packageName: string,
	kind: 'job' | 'subscription',
	name: string,
) {
	return `kody:${packageName}/${automationInternalSpecifierMarker}/${kind}/${encodeURIComponent(name)}`
}

export type AutomationExecutionOverride = {
	execution: AutomationExecution
	updatedAt: string
	updatedByUserId: string
}

/** Webhooks and subscriptions are keyed by package id and their name. */
export function automationTargetId(input: {
	kind: AutomationExecutionKind
	jobId?: string
	packageId?: string
	name?: string
}) {
	if (input.kind === 'job') return input.jobId ?? ''
	return `${input.packageId ?? ''}:${input.name ?? ''}`
}

export async function getAutomationExecutionOverride(
	db: D1Database,
	input: { orgId: string; kind: AutomationExecutionKind; targetId: string },
): Promise<AutomationExecutionOverride | null> {
	const row = await db
		.prepare(
			`SELECT execution_json, updated_at, updated_by_user_id
			 FROM automation_execution_settings
			 WHERE org_id = ? AND kind = ? AND target_id = ?`,
		)
		.bind(input.orgId, input.kind, input.targetId)
		.first<{
			execution_json: string
			updated_at: string
			updated_by_user_id: string
		}>()
	const execution = row ? parseAutomationExecution(row.execution_json) : null
	if (!row || !execution) return null
	return {
		execution,
		updatedAt: row.updated_at,
		updatedByUserId: row.updated_by_user_id,
	}
}

export async function setAutomationExecutionOverride(
	db: D1Database,
	input: {
		orgId: string
		kind: AutomationExecutionKind
		targetId: string
		execution: AutomationExecution | null
		userId: string
	},
) {
	if (!input.execution) {
		await db
			.prepare(
				`DELETE FROM automation_execution_settings
				 WHERE org_id = ? AND kind = ? AND target_id = ?`,
			)
			.bind(input.orgId, input.kind, input.targetId)
			.run()
		return
	}
	await db
		.prepare(
			`INSERT INTO automation_execution_settings
			   (org_id, kind, target_id, execution_json, updated_at, updated_by_user_id)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT (org_id, kind, target_id) DO UPDATE SET
			   execution_json = excluded.execution_json,
			   updated_at = excluded.updated_at,
			   updated_by_user_id = excluded.updated_by_user_id`,
		)
		.bind(
			input.orgId,
			input.kind,
			input.targetId,
			JSON.stringify(input.execution),
			new Date().toISOString(),
			input.userId,
		)
		.run()
}

/** Module a context runs to call the handler with the run's params. */
export function buildExecuteInvokePassthroughSource(specifier: string): string {
	return `import action from ${JSON.stringify(specifier)}

export default async function main(params) {
	return await action(params)
}`
}

/** `kody:@scope/pkg/<export>`; the root export is the bare package. */
export function packageExportSpecifier(packageName: string, exportKey: string) {
	const key = exportKey.replace(/^\.\/?/, '')
	return `kody:${packageName}${key ? `/${key}` : ''}`
}

/**
 * Resolve routing for a declared job, webhook, or subscription.
 *
 * A bare cloud pin returns null. Unset (`setting: null`) uses the acting
 * person's chain. Unexported job and subscription handlers use an internal
 * specifier when their declared path and name are available.
 */
export async function resolveAutomationRouting(input: {
	db: D1Database
	orgId: string
	kind: AutomationExecutionKind
	targetId: string
	declared: unknown
	packageName: string | null
	exportKey: string | null
	handlerPath?: string | null
	name?: string | null
}): Promise<AutomationRouting | null> {
	const override = await getAutomationExecutionOverride(input.db, input)
	const setting =
		override?.execution ?? parseAutomationExecution(input.declared)
	if (!automationExecutionUsesContext(setting)) return null
	if (input.packageName && input.exportKey !== null) {
		return {
			setting,
			packageName: input.packageName,
			contextCode: buildExecuteInvokePassthroughSource(
				packageExportSpecifier(input.packageName, input.exportKey),
			),
		}
	}
	if (
		input.packageName &&
		input.handlerPath &&
		input.name &&
		(input.kind === 'job' || input.kind === 'subscription')
	) {
		const specifier = automationInternalSpecifier(
			input.packageName,
			input.kind,
			input.name,
		)
		return {
			setting,
			packageName: input.packageName,
			contextCode: buildExecuteInvokePassthroughSource(specifier),
			internalHandler: {
				packageName: input.packageName,
				kind: input.kind,
				name: input.name,
				modulePath: input.handlerPath,
				specifier,
			},
		}
	}
	return {
		setting,
		contextCode: null,
	}
}
