import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from 'cloudflare:workers'
import {
	markBackfillFailed,
	readBackfillProgress,
	startOrResumeBackfill,
	type BackfillProgress,
} from './unified-permission-backfill-ledger.ts'
import {
	applyNextUnifiedPermissionPage,
	stageNextUnifiedPermissionInventory,
	verifyNextUnifiedPermissionPage,
} from './unified-permissions-backfill.ts'

type BackfillPayload = { orgId: string; actorUserId?: string }
const stepConfig = {
	retries: { limit: 3, delay: '5 seconds', backoff: 'exponential' },
	timeout: '1 minute',
} as const

export class UnifiedPermissionBackfillWorkflow extends WorkflowEntrypoint<
	Env,
	BackfillPayload
> {
	async run(event: WorkflowEvent<BackfillPayload>, step: WorkflowStep) {
		const { orgId, actorUserId } = event.payload
		const db = this.env.APP_DB
		const workflowId = event.instanceId
		let progress = await step.do('claim organization', stepConfig, () =>
			startOrResumeBackfill({ db, orgId, workflowId }),
		)
		try {
			while (progress && progress.phase !== 'complete') {
				const previous: BackfillProgress = progress
				progress = await step.do(
					`${previous.phase} ${previous.sequence}`,
					stepConfig,
					async () => {
						let current = await readBackfillProgress(db, orgId)
						if (
							!current ||
							current.workflow_id !== workflowId ||
							current.failed_at
						)
							return null
						if (current.sequence !== previous.sequence) return current
						for (
							let pages = 0;
							pages < 4 && current?.phase === previous.phase;
							pages++
						) {
							switch (current.phase) {
								case 'inventory':
									return stageNextUnifiedPermissionInventory(this.env, current)
								case 'apply':
									current = await applyNextUnifiedPermissionPage(
										this.env,
										current,
										actorUserId,
									)
									break
								case 'verify':
									current = await verifyNextUnifiedPermissionPage(
										this.env,
										current,
									)
									break
								case 'complete':
									return current
							}
						}
						return current
					},
				)
			}
		} catch (error) {
			await step.do('record organization failure', stepConfig, async () => {
				const current = await readBackfillProgress(db, orgId)
				if (current?.workflow_id === workflowId)
					await markBackfillFailed(db, current)
				return null
			})
			throw error
		}
	}
}
