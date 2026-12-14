import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { cleanupOrgTransferStaging } from './staging-cleanup.ts'

export async function sweepOrgTransferStaging(env: Env, now: number) {
	const { results } = await env.APP_DB.prepare(
		`SELECT transfer_id FROM org_transfer_staging
		 WHERE cleaned_at_ms IS NULL AND (state = 'committed' OR expires_at_ms <= ?)
		 ORDER BY expires_at_ms, transfer_id LIMIT 8`,
	)
		.bind(now)
		.all<{ transfer_id: string }>()
	for (const { transfer_id: transferId } of results) {
		try {
			await cleanupOrgTransferStaging({ env, transferId, now })
		} catch (error) {
			reportHandledError('org-transfer-janitor-cleanup', error)
		}
	}
}
