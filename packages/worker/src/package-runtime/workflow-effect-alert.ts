import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'
import type { RunExternalWrite } from '#worker/run-records/external-writes.ts'

export const workflowFailedAfterSideEffectAlert =
	'workflow_failed_after_side_effect'

/**
 * Files one `ops.alert` factory card per workflow that failed after an
 * external write. Cooldown per owner so one broken package cannot flood it.
 */
export async function alertWorkflowFailedAfterSideEffect(input: {
	env: Parameters<typeof dispatchOpsAlert>[0]['env']
	userId: string
	workflowId: string
	workflowName: string
	step: string
	attempt: number
	effectCount: number
	writes: Array<RunExternalWrite>
	errorMessage: string
	now?: Date
}) {
	const now = input.now ?? new Date()
	const cooldownKey = `${workflowFailedAfterSideEffectAlert}:${input.userId}`
	// dispatchOpsAlert only starts the cooldown; skipping is up to the caller.
	if ((await readOpsAlertCooldown(input.env, cooldownKey)) !== null) {
		return 'cooldown' as const
	}
	return await dispatchOpsAlert({
		env: input.env,
		event: buildOpsAlertEvent({
			alert: workflowFailedAfterSideEffectAlert,
			incident: input.workflowId,
			title: `Workflow failed after an external write: ${input.workflowName}`,
			threshold: 'any workflow step that fails after an external write',
			currentValue: `${input.effectCount} external write(s) before the failure`,
			firstAction:
				'Read the run record for this workflow id (side_effect_writes lists each write), check what landed, and fix the failure that came after it. Kody did not retry the step.',
			summary: `workflow ${input.workflowId} failed in step "${input.step}" (attempt ${input.attempt}) after an external write, so Kody stopped instead of retrying the step from the start.`,
			extraLines: [
				...input.writes.map(
					(write) => `Write: ${write.method} ${write.target} (${write.status})`,
				),
				`Error: ${input.errorMessage.slice(0, 500)}`,
			],
			details: {
				owner_id: input.userId,
				workflow_id: input.workflowId,
				workflow_name: input.workflowName,
				step: input.step,
				attempt: input.attempt,
				effect_count: input.effectCount,
			},
			priority: 2,
			now,
		}),
		cooldown: {
			key: cooldownKey,
			seconds: 60 * 60,
		},
		source: 'workflow-effect-alert',
	})
}
