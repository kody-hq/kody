import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { vi, type Mock } from 'vitest'
import { saveSecret } from '#mcp/secrets/service.ts'
import * as needsClosure from '#worker/credentials/credential-needs-closure.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	getSavedPackageById,
	insertSavedPackage,
} from '#worker/package-registry/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'

import {
	mappingFixtureNow,
	mappingFixtureNeeds,
	type MappingFixturePerson,
} from '#worker/test-support/package-credential-mapping-fixture.ts'

export async function setupApprovalBundleFixture(input: {
	loadPackageManifestBySourceId: Mock
}) {
	const now = mappingFixtureNow
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	// Turning a cron enablement on reads its job row (jobs-worker schema).
	applyAllMigrations(
		sqlite,
		new URL('../../../jobs-worker/migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
		...createInMemoryUserMeterEnv().env,
		COOKIE_SECRET: 'test-cookie-secret',
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const people = Object.fromEntries(
		(['ann', 'bea', 'cy'] as const).map((username) => {
			const stableUserId = testStableUserIdFromEmail(`${username}@example.com`)
			return [
				username,
				{ stableUserId, personId: personIdFromStored(stableUserId) },
			]
		}),
	) as Record<
		MappingFixturePerson,
		{ stableUserId: string; personId: ReturnType<typeof personIdFromStored> }
	>
	for (const [username, person] of Object.entries(people)) {
		await runEdge(
			provisionPersonalOrg(db, {
				stableUserId: person.stableUserId,
				username,
				createdAt: now,
			}),
		)
	}
	// effect-migration: needs packages/worker/src/identity/reserved-username-settings.ts:loadReservedUsernameRecord to pass an Effect cache loader
	const created = await runEdge(
		createOrganization(db, {} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>, {
			personId: people.bea.personId,
			audit: createTestOrgAuditWriter(),
			slug: 'acme-clients',
			displayName: 'Acme',
		}),
	)
	if (!created.ok) throw new Error(created.error)
	const acme = await db
		.prepare(
			`SELECT id FROM orgs WHERE slug = 'acme-clients' AND deleted_at IS NULL`,
		)
		.first<{ id: string }>()
	const acmeId = ownerIdFromStored(acme!.id)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(acmeId, people.ann.stableUserId, now)
		.run()
	const storeKey = async (
		name: string,
		provider: string | null,
		options: { expiresAt?: string } = {},
	) => {
		await runEdge(
			saveSecret({
				env,
				userId: acmeId,
				scope: 'user',
				name,
				value: 'v',
				...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
				audit: null,
			}),
		)
		const row = await db
			.prepare(
				`UPDATE secret_entries SET provider = ?, allowed_hosts = '["api.example.com"]'
				WHERE name = ? AND deleted_at IS NULL AND bucket_id IN (
					SELECT id FROM secret_buckets WHERE user_id = ? AND scope = 'user' AND deleted_at IS NULL
				) RETURNING id`,
			)
			.bind(provider, name, acmeId)
			.first<{ id: string }>()
		return row!.id
	}
	const packageId = crypto.randomUUID()
	await runEdge(
		insertSavedPackage(
			db,
			{
				id: packageId,
				user_id: acmeId,
				name: '@acme/digest',
				kody_id: 'digest',
				description: 'test package',
				tags_json: '[]',
				search_text: null,
				source_id: `source-${packageId}`,
				has_app: 0,
				has_skills: 0,
				hidden: 0,
				is_private: 1,
				created_at: now,
				updated_at: now,
			},
			null,
			{ stamp: false },
		),
	)
	const savedPackage = await runEdge(
		getSavedPackageById(db, {
			userId: acmeId,
			packageId,
		}),
	)
	if (!savedPackage) throw new Error('Fixture package was not inserted')
	input.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: {
			name: '@acme/digest',
			kody: {
				id: 'digest',
				description: 'digest',
				jobs: {
					daily: {
						entry: './src/job.ts',
						schedule: { type: 'interval', every: '1d' },
					},
				},
				subscriptions: { 'acme.thing.happened': { handler: './src/h.ts' } },
				webhooks: [
					{ name: 'incoming', export: './webhook', responseMode: 'ack' },
				],
			},
		},
	})
	vi.spyOn(needsClosure, 'loadPublishedCredentialNeeds').mockReturnValue(
		Effect.succeed(mappingFixtureNeeds),
	)
	const requestAs = (person: MappingFixturePerson, role: OrgRole | null) =>
		deriveRequestContext({
			user: { userId: people[person].personId, username: person },
			source: { kind: 'session' },
			orgBinding: { org: { id: acmeId, slug: 'acme-clients' }, role },
		})
	return { db, env, people, acmeId, savedPackage, storeKey, requestAs }
}
