/**
 * The one write path that adds a package to a user credential's non-empty
 * `allowed_packages` list on behalf of issue #4129 grandfathering: the admin
 * backfill and the enforcement safety window both use it.
 */
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	credentialAuditActions,
	credentialAuditEvent,
	listDelta,
} from '#worker/credentials/credential-audit.ts'
import {
	parseAllowedPackages,
	stringifyAllowedPackages,
} from '#mcp/secrets/allowed-packages.ts'
import {
	type OrgAuditWriter,
	runAppDbBatchWithOrgAudit,
} from '#worker/orgs/org-audit.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const allowedPackagesGrandfatherReason = 'grandfathered for #4129'

export type AllowedPackagesGrandfatherSource = 'static' | 'log' | 'static+log'

export type GrantOutcome =
	| 'granted'
	| 'already_allowed'
	| 'missing'
	| 'conflict'

/**
 * Add one package to a user credential's non-empty allowed list, guarded on
 * the list read so a concurrent edit is never overwritten. Audits with the
 * #4129 reason and source. Never notifies the owner.
 */
export const grantGrandfatheredPackageAccess = Effect.fn(
	'allowed-packages-grant.grantGrandfatheredPackageAccess',
)(function* (input: {
	db: D1Database
	audit: OrgAuditWriter | null
	ownerId: string
	credentialId: string
	packageId: string
	source: AllowedPackagesGrandfatherSource
}): Effect.fn.Return<GrantOutcome, unknown> {
	const row = yield* d1(
		'allowed-packages-grant.grantGrandfatheredPackageAccess.first',
		() =>
			input.db
				.prepare(
					`SELECT e.id AS id, e.name AS name, e.allowed_packages AS allowed_packages
			 FROM secret_entries e
			 JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE e.id = ? AND b.user_id = ? AND b.scope = 'user'${andLiveDeletedAtSql('e')}${andLiveDeletedAtSql('b')}`,
				)
				.bind(input.credentialId, input.ownerId)
				.first<{
					id: string
					name: string
					allowed_packages: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return 'missing'
	const before = parseAllowedPackages(row.allowed_packages)
	if (before.length === 0 || before.includes(input.packageId)) {
		return 'already_allowed'
	}
	const after = parseAllowedPackages(
		stringifyAllowedPackages([...before, input.packageId]),
	)
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const update = input.db
		.prepare(
			`UPDATE secret_entries SET allowed_packages = ?, updated_at = ?
			 WHERE id = ? AND allowed_packages = ? AND deleted_at IS NULL`,
		)
		.bind(stringifyAllowedPackages(after), now, row.id, row.allowed_packages)
	const audit = input.audit
	if (!audit) {
		const result = yield* d1(
			'allowed-packages-grant.grantGrandfatheredPackageAccess.run',
			() => update.run(),
		).pipe(Effect.mapError(outboundCause))
		return result.meta?.changes ? 'granted' : 'conflict'
	}
	// The guarded UPDATE and its audit outbox row commit together, so a grant
	// is never left without its audit row.
	const { changed } = yield* legacy('runAppDbBatchWithOrgAudit', () =>
		runAppDbBatchWithOrgAudit({
			appDb: input.db,
			audit,
			statements: [update],
			onlyIfChanged: true,
			event: credentialAuditEvent({
				orgId: ownerIdFromStored(input.ownerId),
				credential: { id: row.id, kind: 'secret', name: row.name },
				action: credentialAuditActions.allowedPackagesUpdated,
				details: {
					packages: listDelta(before, after),
					fields: ['allowed_packages'],
					reason: allowedPackagesGrandfatherReason,
					source: input.source,
				},
			}),
		}),
	)
	if (!changed) return 'conflict'
	return 'granted'
})
