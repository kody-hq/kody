import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import {
	orgAuditWriterForPerson,
	runAppDbBatchWithOrgAudit,
} from '#worker/orgs/org-audit.ts'

/** Keep the tombstone for delayed chat.deleted delivery. The actor is persisted
 * in the same transaction as the last event, so the alarm can retry this batch. */
export async function archiveChat(
	env: Env,
	orgId: OwnerId,
	roomId: string,
	userId: string,
) {
	const db = env.APP_DB
	await runAppDbBatchWithOrgAudit({
		appDb: db,
		audit: orgAuditWriterForPerson(env, { userId }),
		onlyIfChanged: true,
		statements: [
			bumpAccessEpochStatement(db, orgId),
			db
				.prepare(
					`UPDATE chat_rooms SET deleted_at=?,name='',topic='',section_id=NULL,inherit_permissions=0 WHERE org_id=? AND id=? AND deleted_at IS NULL`,
				)
				.bind(new Date().toISOString(), orgId, roomId),
		],
		event: {
			orgId,
			action: 'chat.deleted',
			resourceType: 'chat',
			resourceId: roomId,
		},
	})
}
