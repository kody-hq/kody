import type { RequestLineage } from '@kody-internal/shared/request-context.ts'

export const reconciledPushPublishWorkflowName = 'packagePublishReconciledPush'

/**
 * Marks the durable run that publishes a pushed HEAD nobody published. The
 * workflow engine never executes this text: it runs
 * `publishReconciledPush` for a run with this name, this code, and the
 * reconcile job's lineage.
 */
export const reconciledPushPublishWorkflowCode =
	'// Built-in durable publish of a pushed Artifacts HEAD. Runs as native workflow steps.'

export const reconcileSourceId = 'artifacts-reconcile'

/** True only for the lineage the reconcile job stamps on its own runs. */
export function isReconcileLineage(lineage: RequestLineage) {
	return (
		lineage.actor === null &&
		lineage.attribution.kind === 'automation' &&
		lineage.attribution.source === 'event' &&
		lineage.attribution.sourceId === reconcileSourceId &&
		lineage.credential.kind === 'platform-event'
	)
}
