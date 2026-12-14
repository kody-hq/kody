import type { AutomationRouting } from '#worker/execution-contexts/automation-execution.ts'
import {
	type AutomationExecutionTarget,
	automationTargetId,
	buildExecuteInvokePassthroughSource,
	packageExportSpecifier,
	resolveAutomationRouting,
} from '#worker/execution-contexts/automation-settings.ts'
import {
	automationExecutionUsesContext,
	declaredAutomationHandler,
} from '#worker/execution-contexts/automation-handler.ts'
import { normalizePackageExportKey } from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { loadInvokeManifestBySourceId } from './module-artifacts.ts'

/** The automation as its manifest declares it (cached invoke manifest). */
export async function loadDeclaredAutomation(input: {
	env: Env
	orgId: string
	sourceId: string
	target: Exclude<AutomationExecutionTarget, { kind: 'workflow' }>
	manifest?: AuthoredPackageJson
}) {
	const manifest =
		input.manifest ??
		(
			await loadInvokeManifestBySourceId({
				env: input.env,
				userId: input.orgId,
				sourceId: input.sourceId,
			})
		).manifest
	return {
		...declaredAutomationHandler(manifest, input.target),
		packageName: manifest.name,
	}
}

/**
 * Execution routing for a declared package automation: the API/UI override,
 * else the manifest's `execution`, else unset (follows the acting person's
 * chain). Returns null only for an explicit `{ context: "cloud" }` pin.
 */
export async function resolvePackageAutomationRouting(input: {
	env: Env
	orgId: string
	packageId: string
	sourceId: string
	target: AutomationExecutionTarget
	manifest?: AuthoredPackageJson
}): Promise<AutomationRouting | null> {
	if (input.target.kind === 'workflow') {
		if (!automationExecutionUsesContext(input.target.execution)) return null
		const { manifest } = await loadInvokeManifestBySourceId({
			env: input.env,
			userId: input.orgId,
			sourceId: input.sourceId,
		})
		return {
			setting: input.target.execution,
			needsResult: true,
			packageName: manifest.name,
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
		manifest: input.manifest,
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
		handlerPath: declared.handlerPath,
		name: input.target.name,
	})
}
