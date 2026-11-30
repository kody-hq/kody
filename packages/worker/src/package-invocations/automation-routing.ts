import type { AutomationRouting } from '#worker/execution-contexts/automation-execution.ts'
import {
	type AutomationExecutionTarget,
	automationTargetId,
	buildExecuteInvokePassthroughSource,
	packageExportSpecifier,
	resolveAutomationRouting,
} from '#worker/execution-contexts/automation-settings.ts'
import { declaredAutomationHandler } from '#worker/execution-contexts/automation-handler.ts'
import { normalizePackageExportKey } from '#worker/package-registry/manifest.ts'
import { loadInvokeManifestBySourceId } from './module-artifacts.ts'

/** The automation as its manifest declares it (cached invoke manifest). */
export async function loadDeclaredAutomation(input: {
	env: Env
	orgId: string
	sourceId: string
	target: Exclude<AutomationExecutionTarget, { kind: 'workflow' }>
}) {
	const { manifest } = await loadInvokeManifestBySourceId({
		env: input.env,
		userId: input.orgId,
		sourceId: input.sourceId,
	})
	return {
		...declaredAutomationHandler(manifest, input.target),
		packageName: manifest.name,
	}
}

/**
 * Execution setting for a declared package automation: the API/UI override,
 * else the manifest's `execution`. Null runs on Kody cloud as before.
 */
export async function resolvePackageAutomationRouting(input: {
	env: Env
	orgId: string
	packageId: string
	sourceId: string
	target: AutomationExecutionTarget
}): Promise<AutomationRouting | null> {
	if (input.target.kind === 'workflow') {
		const { manifest } = await loadInvokeManifestBySourceId({
			env: input.env,
			userId: input.orgId,
			sourceId: input.sourceId,
		})
		return {
			setting: input.target.execution,
			needsResult: true,
			contextCode: buildExecuteInvokePassthroughSource(
				packageExportSpecifier(
					manifest.name,
					normalizePackageExportKey(input.target.exportName),
				),
			),
		}
	}
	const declared = await loadDeclaredAutomation({
		env: input.env,
		orgId: input.orgId,
		sourceId: input.sourceId,
		target: input.target,
	})
	return await resolveAutomationRouting({
		db: input.env.APP_DB,
		orgId: input.orgId,
		kind: input.target.kind,
		targetId: automationTargetId({
			kind: input.target.kind,
			packageId: input.packageId,
			name: input.target.name,
			...(input.target.kind === 'job' ? { jobId: input.target.jobId } : {}),
		}),
		declared: declared.declared,
		packageName: declared.packageName,
		exportKey: declared.exportKey,
	})
}
