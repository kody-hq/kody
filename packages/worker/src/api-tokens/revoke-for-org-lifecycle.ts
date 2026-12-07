import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	commitOrgAuditOutbox,
	type OrgAuditOutboxPayload,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit-outbox.ts'

export async function revokeApiTokensForOrgLifecycle(
	input: {
		appDb: D1Database
		audit: OrgAuditWriter | null
		orgId: OwnerId
		at: string
	} & (
		| { reason: 'org_deleted' }
		| { reason: 'member_offboarded'; memberUserId: string }
	),
) {
	const { appDb, audit, orgId, at } = input
	const deleting = input.reason === 'org_deleted'
	const scope = `COALESCE(org_id, user_id) = ?${
		deleting ? '' : " AND org_binding = 'org' AND user_id = ?"
	}`
	const scopeParams = deleting ? [orgId] : [orgId, input.memberUserId]
	const template: Omit<
		OrgAuditOutboxPayload,
		'id' | 'resourceId' | 'targetUserId'
	> = {
		orgId,
		action: 'token.api_token.revoked',
		result: 'success',
		actorUserId: audit?.actorUserId ?? null,
		actorUsername: audit?.actorUsername ?? null,
		credentialKind: audit?.credentialKind ?? null,
		credentialId: audit?.credentialId ?? null,
		resourceType: 'api_token',
		detailsJson: JSON.stringify({
			reason: input.reason,
			...(!audit?.actorUserId ? { revoker: 'platform' } : {}),
			...(audit?.actorProfileId
				? {
						actingProfile: {
							id: audit.actorProfileId,
							chain: audit.actorProfileChain ?? [audit.actorProfileId],
						},
					}
				: {}),
		}),
		ipHash: null,
		createdAt: new Date().toISOString(),
		...(audit?.cause ? { cause: audit.cause } : {}),
	}
	const [queued, revoked] = await appDb.batch<{
		id: string
		payload_json: string
	}>([
		appDb
			.prepare(
				`INSERT INTO org_audit_outbox (id, org_id, payload_json, created_at)
			 SELECT audit_id, ?, json_set(?, '$.id', audit_id, '$.resourceId', token_id, '$.targetUserId', user_id), ?
			 FROM (
				SELECT ? || id AS audit_id, id AS token_id, user_id
				FROM api_tokens WHERE ${scope} AND revoked_at IS NULL AND deleted_at IS NULL
			 )
			 RETURNING id, payload_json`,
			)
			.bind(
				orgId,
				JSON.stringify(template),
				template.createdAt,
				`${crypto.randomUUID()}:`,
				...scopeParams,
			),
		appDb
			.prepare(
				`UPDATE api_tokens
			 SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?${deleting ? ', deleted_at = ?' : ''}
			 WHERE ${scope} AND deleted_at IS NULL${deleting ? '' : ' AND revoked_at IS NULL'}`,
			)
			.bind(at, at, ...(deleting ? [at] : []), ...scopeParams),
	])
	if (audit) {
		for (const row of queued?.results ?? []) {
			await commitOrgAuditOutbox(
				{ ...audit, appDb },
				{
					outboxId: row.id,
					payload: JSON.parse(row.payload_json) as OrgAuditOutboxPayload,
				},
			)
		}
	}
	return revoked?.meta.changes ?? 0
}
