import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { firstPartyOrgIds } from '#worker/first-party-orgs.ts'
import {
	runOrgResourceTransfer,
	type OrgTransferMode,
	type OrgTransferScope,
} from '#worker/org-transfer/apply.ts'
import { defaultOrgTransferEffects } from '#worker/org-transfer/effects.ts'
import type { OrgTransferPlan } from '#worker/org-transfer/plan.ts'
import type { OrgTransferSnapshot } from '#worker/org-transfer/snapshot.ts'
import { listPackageEmittedEvents } from '#worker/package-registry/manifest.ts'
import { loadServingPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { storageRunnerTransferStub } from '#worker/storage-runner.ts'
import { narrowOrgTransferSnapshotToPackages } from './narrow.ts'
import {
	reviewPackageTransfer,
	type PackageOwnerRedirectRow,
	type PackageTransferDetails,
} from './review.ts'

/** Long enough for one package's storage copy and the commit. */
const storageFreezeTtlMs = 120_000

async function selectedIdRows<T>(
	db: D1Database,
	sql: string,
	ownerId: string,
	packageIds: Array<string>,
) {
	const { results } = await db
		.prepare(sql)
		.bind(ownerId, JSON.stringify(packageIds))
		.all<T>()
	return results ?? []
}

export function buildPackageTransferStatements(input: {
	db: D1Database
	transferId: string
	fromOrgId: string
	toOrgId: string
	actorUserId: string
	fingerprint: string
	backupKey: string | null
	details: PackageTransferDetails
	now: string
}): Array<D1PreparedStatement> {
	const { db, details, now } = input
	const statements: Array<D1PreparedStatement> = []
	for (const redirect of [
		...details.redirects_restored,
		...details.redirects_ended,
	]) {
		statements.push(
			db
				.prepare(
					`DELETE FROM package_owner_redirects
					 WHERE old_owner_id = ? AND old_slug = ? AND package_id = ?`,
				)
				.bind(redirect.old_owner_id, redirect.old_slug, redirect.package_id),
			db
				.prepare(
					`DELETE FROM package_slug_redirects
					 WHERE user_id = ? AND old_slug = ? AND package_id = ?`,
				)
				.bind(redirect.old_owner_id, redirect.old_slug, redirect.package_id),
		)
	}
	for (const redirect of details.redirects_added) {
		statements.push(
			db
				.prepare(
					`INSERT INTO package_owner_redirects
						(old_owner_id, old_slug, package_id, transfer_id, created_at)
					 VALUES (?, ?, ?, ?, ?)
					 ON CONFLICT (old_owner_id, old_slug) DO UPDATE SET
						package_id = excluded.package_id,
						transfer_id = excluded.transfer_id,
						created_at = excluded.created_at`,
				)
				.bind(
					redirect.old_owner_id,
					redirect.old_slug,
					redirect.package_id,
					input.transferId,
					now,
				),
		)
	}
	statements.push(
		db
			.prepare(
				`INSERT INTO package_transfers (
					id, from_org_id, to_org_id, actor_user_id, package_ids_json,
					redirects_json, fingerprint, backup_key, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				input.transferId,
				input.fromOrgId,
				input.toOrgId,
				input.actorUserId,
				JSON.stringify(details.package_ids),
				JSON.stringify({
					added: details.redirects_added,
					restored: details.redirects_restored,
					ended: details.redirects_ended,
				}),
				input.fingerprint,
				input.backupKey,
				now,
			),
	)
	return statements
}

export function packageTransferScope(input: {
	env: Env
	baseUrl: string
	packageIds: Array<string>
	transferId: string
}): OrgTransferScope {
	const { env } = input
	const packageIds = new Set(input.packageIds)
	return {
		narrow: (snapshot) =>
			narrowOrgTransferSnapshotToPackages(snapshot, packageIds),
		async review({ plan, snapshot }) {
			const ids = [...packageIds]
			const [credentialMappings, ownerRedirects, follows] = await Promise.all([
				selectedIdRows<Record<string, unknown>>(
					env.APP_DB,
					`SELECT package_id, need_key FROM credential_mappings
					 WHERE org_id = ? AND package_id IN (SELECT value FROM json_each(?))
					 ORDER BY package_id, need_key`,
					plan.from.id,
					ids,
				),
				env.APP_DB.prepare(
					`SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects
					 WHERE old_owner_id IN (?, ?) ORDER BY old_owner_id, old_slug`,
				)
					.bind(plan.from.id, plan.to.id)
					.all<PackageOwnerRedirectRow>()
					.then((result) => result.results ?? []),
				selectedIdRows<{ target_id: string; count: number }>(
					env.APP_DB,
					`SELECT target_id, COUNT(*) AS count FROM follows
					 WHERE target_owner_id = ? AND target_kind = 'package'
					   AND target_id IN (SELECT value FROM json_each(?))
					 GROUP BY target_id`,
					plan.from.id,
					ids,
				),
			])
			const emittedTopics = new Map<string, Array<string>>()
			for (const row of plan.moves.saved_packages) {
				const sourceId = row['source_id']
				if (typeof sourceId !== 'string' || !sourceId) continue
				const loaded = await loadServingPackageManifestBySourceId({
					env,
					baseUrl: input.baseUrl,
					userId: plan.from.id,
					sourceId,
				})
				emittedTopics.set(
					String(row['id']),
					listPackageEmittedEvents(loaded.manifest).map((event) => event.topic),
				)
			}
			const sourceReferences = await scanOldOrgSourceReferences({
				env,
				snapshot,
				plan,
			})
			const firstParty = new Set(firstPartyOrgIds(env))
			return reviewPackageTransfer({
				sourceReferences,
				snapshot,
				plan,
				packageIds,
				emittedTopics,
				firstParty: {
					from: firstParty.has(plan.from.id),
					to: firstParty.has(plan.to.id),
				},
				credentialMappings,
				ownerRedirects,
				followCounts: new Map(
					follows.map((row) => [row.target_id, Number(row.count)]),
				),
				baseUrl: input.baseUrl,
			})
		},
		cleanupOrphans: true,
		keepInternetVisibility: false,
		statements: ({
			db,
			plan,
			details,
			backupKey,
			actorUserId,
			fingerprint,
			now,
		}) =>
			buildPackageTransferStatements({
				db,
				transferId: input.transferId,
				fromOrgId: plan.from.id,
				toOrgId: plan.to.id,
				actorUserId,
				fingerprint,
				backupKey,
				details: details as PackageTransferDetails,
				now,
			}),
		auditActions: {
			out: 'org.packages_transferred_out',
			in: 'org.packages_transferred_in',
		},
		freezeStorage: {
			async freeze({ userId, storageId }) {
				await withDeadline(
					{
						label: 'storageRunner.freezeForTransfer',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						storageRunnerTransferStub({
							env,
							userId,
							storageId,
						}).freezeForTransfer({
							ttlMs: storageFreezeTtlMs,
						}),
				)
			},
			async unfreeze({ userId, storageId }) {
				await withDeadline(
					{
						label: 'storageRunner.unfreezeForTransfer',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						storageRunnerTransferStub({
							env,
							userId,
							storageId,
						}).unfreezeForTransfer(),
				)
			},
		},
	}
}

/** Move selected packages between orgs (adminPackageTransfer). */
export async function runPackageTransfer(input: {
	env: Env
	baseUrl: string
	actor: { userId: string; username: string | null }
	fromOrgId: string
	toOrgId: string
	packageIds: Array<string>
	mode: OrgTransferMode
	expectedFingerprint?: string
}) {
	const transferId = crypto.randomUUID()
	return await runOrgResourceTransfer({
		db: input.env.APP_DB,
		effects: defaultOrgTransferEffects({
			env: input.env,
			baseUrl: input.baseUrl,
			actor: input.actor,
		}),
		actorUserId: input.actor.userId,
		fromOrgId: input.fromOrgId,
		toOrgId: input.toOrgId,
		mode: input.mode,
		skipOrphans: false,
		expectedFingerprint: input.expectedFingerprint,
		scope: packageTransferScope({
			env: input.env,
			baseUrl: input.baseUrl,
			packageIds: input.packageIds,
			transferId,
		}),
	})
}

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Greps the published code of packages that stay in the source org for a
 * moved package's `kody:` specifier, static or dynamic import alike.
 */
async function scanOldOrgSourceReferences(input: {
	env: Env
	snapshot: OrgTransferSnapshot
	plan: OrgTransferPlan
}) {
	const movedSourceIds = new Set(
		input.plan.moves.entity_sources.map((row) => String(row['id'])),
	)
	const movedIds = new Set(
		input.plan.moves.saved_packages.map((row) => String(row['id'])),
	)
	const patterns = input.plan.moves.saved_packages.map((row) => ({
		packageId: String(row['id']),
		pattern: new RegExp(
			`kody:${escapeRegExp(String(row['name']))}(?![\\w-])`,
			'i',
		),
	}))
	const packageBySourceId = new Map(
		input.snapshot.source.entity_sources
			.filter((row) => row['entity_kind'] === 'package')
			.map((row) => [String(row['id']), String(row['entity_id'])]),
	)
	const hits: Array<{ importerId: string; packageId: string }> = []
	const seen = new Set<string>()
	for (const artifact of input.snapshot.source.published_bundle_artifacts) {
		const sourceId = String(artifact['source_id'])
		const importerId = packageBySourceId.get(sourceId)
		if (!importerId || movedSourceIds.has(sourceId) || movedIds.has(importerId))
			continue
		const code = await withDeadline(
			{ label: 'bundle_artifacts.get', timeoutMs: outboundTimeoutMs.kv },
			() =>
				input.env.BUNDLE_ARTIFACTS_KV.get(String(artifact['kv_key']), 'text'),
		)
		if (!code) continue
		for (const { packageId, pattern } of patterns) {
			const key = `${importerId}\u0000${packageId}`
			if (seen.has(key) || !pattern.test(code)) continue
			seen.add(key)
			hits.push({ importerId, packageId })
		}
	}
	return hits
}
