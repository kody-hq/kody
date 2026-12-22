import { expect } from 'vitest'
import { backfillCredentialMappingHistory } from '#worker/credentials/credential-mapping-history-backfill.ts'

export const readServingMappingAudit = (db: D1Database) =>
	db
		.prepare(
			"SELECT payload_json FROM org_audit_outbox WHERE json_extract(payload_json, '$.action') = 'credential.mapping.update'",
		)
		.all<{ payload_json: string }>()

export async function expectServingMappingAuditCount(
	db: D1Database,
	scenario: string,
) {
	expect((await readServingMappingAudit(db)).results).toHaveLength(
		scenario === 'pending legacy mapping' ? 1 : 0,
	)
}

export async function seedServingCredentialHistory(
	env: Env,
	ownerId: string,
	packageId: string,
	now: string,
	scenario: string,
) {
	const db = env.APP_DB
	if (scenario === 'declined mapping' || scenario === 'denial in flight') {
		await db
			.prepare(`INSERT INTO credential_mapping_proposals
			(id, org_id, package_id, person_user_id, agent_credential_kind, agent_credential_id, proposal_json, created_at)
			VALUES ('proposal', ?, ?, 'person-owner', 'cli', 'agent', '{}', ?)`)
			.bind(ownerId, packageId, now)
			.run()
		await db
			.prepare(`INSERT INTO approval_bundles (id, org_id, person_user_id, items_json, created_at)
			VALUES ('bundle', ?, 'person-owner', '[]', ?)`)
			.bind(ownerId, now)
			.run()
		await db
			.prepare(`INSERT INTO approval_bundle_decisions
			(bundle_id, item_key, decision, decided_by_user_id, decided_at, finalized_at)
			VALUES ('bundle', 'credential-picks:proposal', 'denied', 'person-owner', ?, NULL)`)
			.bind(now)
			.run()
		if (scenario === 'declined mapping')
			await db
				.prepare(
					"UPDATE approval_bundle_decisions SET finalized_at = ? WHERE bundle_id = 'bundle'",
				)
				.bind(now)
				.run()
	}
	if (
		scenario === 'previously removed mapping' ||
		scenario === 'previously changed mapping' ||
		scenario === 'previously declined mapping' ||
		scenario === 'unique need mode'
	)
		await env.AUDIT_DB.prepare(
			`INSERT INTO org_audit_events (id, org_id, action, resource_type, resource_id, result, details_json, created_at)
			VALUES ('past-decision', ?, ?, ?, ?, 'success', ?, ?)`,
		)
			.bind(
				ownerId,
				scenario === 'previously declined mapping'
					? 'approval.bundle.deny'
					: 'credential.mapping.update',
				scenario === 'previously declined mapping'
					? 'approval_bundle'
					: 'package',
				packageId,
				JSON.stringify(
					scenario === 'previously declined mapping'
						? { type: 'credential-picks', packageId }
						: {
								needKey: 'mail',
								afterCredentialIds:
									scenario === 'previously removed mapping'
										? null
										: scenario === 'unique need mode'
											? ['legacy-mail']
											: ['old'],
							},
				),
				now,
			)
			.run()
	if (
		scenario === 'previously removed mapping' ||
		scenario === 'previously changed mapping' ||
		scenario === 'previously declined mapping' ||
		scenario === 'unique need mode'
	) {
		await db
			.prepare(`INSERT OR IGNORE INTO orgs (id, slug, created_at, updated_at)
			VALUES (?, ?, ?, ?)`)
			.bind(ownerId, ownerId, now, now)
			.run()
		await backfillCredentialMappingHistory(env, ownerId)
		await db
			.prepare(
				"UPDATE credential_mapping_history_coverage SET next_batch_at = '' WHERE org_id = ?",
			)
			.bind(ownerId)
			.run()
		expect(await backfillCredentialMappingHistory(env, ownerId)).toMatchObject({
			complete: true,
		})
	} else {
		await db
			.prepare(`INSERT INTO credential_mapping_history_coverage (org_id, cutoff_at, complete_at)
			VALUES (?, ?, ?)`)
			.bind(ownerId, now, now)
			.run()
	}
	if (scenario === 'pending legacy mapping')
		await db
			.prepare(`INSERT INTO org_audit_outbox (id, org_id, created_at, payload_json)
			VALUES ('pending-mapping', ?, ?, ?)`)
			.bind(
				ownerId,
				now,
				JSON.stringify({
					action: 'credential.mapping.update',
					resourceType: 'package',
					resourceId: packageId,
					detailsJson: JSON.stringify({
						needKey: 'mail',
						afterCredentialIds: ['legacy-mail'],
					}),
				}),
			)
			.run()
}
