/**
 * Package app visitor leak tests. Real boundaries: a migrated APP_DB with a
 * team org, real accounts and memberships, the real package app caller
 * context, the real runtime bridge and capability registry, and the real
 * `orgMemberUpdate` handler. The app's server code is the bridge call itself.
 */
import type * as PackageAppProfileModule from './package-app-profile.ts'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { DatabaseSync } from 'node:sqlite'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import { expect, test, vi } from 'vitest'
import { upsertPackageAppOauthGrant } from '#app/package-app-oauth-grants.ts'
import { orgMemberUpdateCapability } from '#mcp/capabilities/access/org-members.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { recordPackageAppPublisher } from './package-app-authority.ts'
import {
	createPackageAppCallerContext,
	PackageAppRuntimeBridge,
} from './package-app.ts'
import { mintPackageAppVisitTicket } from './package-app-visit-ticket.ts'

const now = '2026-10-11T00:00:00.000Z'
const baseUrl = 'https://kody.example'

async function insertAccount(
	db: D1Database,
	input: { email: string; username: string; orgId?: string },
) {
	const stableUserId = testStableUserIdFromEmail(input.email)
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, email_verified_at, stable_user_id, personal_org_id)
			 VALUES (?, ?, 'test-password-hash', ?, ?, ?)`,
		)
		.bind(
			input.username,
			input.email,
			now,
			stableUserId,
			input.orgId ?? stableUserId,
		)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId,
		orgId: input.orgId ?? stableUserId,
		username: input.username,
		createdAt: now,
	})
	return personIdFromStored(stableUserId)
}

async function setup(workspace: 'team' | 'personal' = 'team') {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const personalOrgId = ownerIdFromStored('a'.repeat(64))
	const ownerId = await insertAccount(db, {
		email: 'owner@acme.example',
		username: 'owner',
		orgId: personalOrgId,
	})
	const beaId = await insertAccount(db, {
		email: 'bea@acme.example',
		username: 'bea',
	})
	const created = await createOrganization(
		db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId: ownerId,
			audit: createTestOrgAuditWriter(),
			slug: 'quillworks',
			displayName: 'Acme',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const teamOrg = await db
		.prepare(`SELECT id FROM orgs WHERE slug = 'quillworks'`)
		.first<{ id: string }>()
	const orgId = ownerIdFromStored(teamOrg!.id)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(orgId, beaId, now)
		.run()
	const appOrgId = workspace === 'personal' ? personalOrgId : orgId
	const slug = workspace === 'personal' ? 'owner' : 'quillworks'
	await db
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES ('pkg-app', ?, ?, 'app', '', 'source-pkg-app')`,
		)
		.bind(appOrgId, `@${slug}/app`)
		.run()
	await recordPackageAppPublisher({
		db,
		scope: { orgId: appOrgId, packageId: 'pkg-app' },
		personId: ownerId,
	})
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		APP_BASE_URL: baseUrl,
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env

	const owner = {
		userId: appOrgId,
		username: slug,
		email: workspace === 'personal' ? 'owner@acme.example' : 'bea@acme.example',
		displayName: workspace === 'personal' ? 'Owner' : 'Bea',
	}
	const visitors = {
		owner: { userId: ownerId, username: 'owner', role: 'owner' },
		bea: { userId: beaId, username: 'bea', role: 'member' },
	} satisfies Record<string, RuntimePackageAppVisitor>
	const visitAudience = {
		host: baseUrl,
		packageId: 'pkg-app',
		kodyId: 'app',
		sourceId: 'source-pkg-app',
		publishedCommit: 'commit-1',
	}

	const bridgeFor = (visitor: RuntimePackageAppVisitor | null) =>
		new PackageAppRuntimeBridge(
			{
				props: {
					baseUrl,
					userId: owner.userId,
					orgSlug: owner.username,
					visitor,
					email: owner.email,
					displayName: owner.displayName,
					packageId: 'pkg-app',
					kodyId: 'app',
					sourceId: 'source-pkg-app',
					publishedCommit: 'commit-1',
					packageStorageGrantIds: ['pkg-app'],
					declaredCapabilities: ['orgMemberUpdate'],
					visitorNeeds: {
						packages: {
							capability: 'packageList',
							description: 'List packages',
						},
						integrations: {
							capability: 'integrationList',
							description: 'List integrations',
						},
						insights: {
							capability: 'adminInsightsGet',
							description: 'Read insights',
						},
					},
					visitAudience,
				},
				waitUntil: () => {},
			} as never,
			env,
		)

	const beasRole = async () =>
		(
			await db
				.prepare(
					`SELECT role FROM org_memberships
					 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(orgId, beaId)
				.first<{ role: string }>()
		)?.role

	return { env, orgId, owner, visitors, visitAudience, bridgeFor, beasRole }
}

const promoteBea = {
	name: 'orgMemberUpdate',
	args: { username: 'bea', role: 'owner' },
}

// The Owner's app has a ready profile, so these calls reach the live-person
// check instead of failing on a missing profile.
vi.mock('./package-app-profile.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PackageAppProfileModule>()),
	loadPackageAppProfile: async () => ({
		status: 'ready',
		profileId: 'prf_app',
		chain: ['prf_app'],
	}),
}))

test('a Member visiting an Owner-published app cannot promote anyone', async () => {
	const t = await setup()

	const callerContext: McpCallerContext = await createPackageAppCallerContext({
		baseUrl,
		owner: t.owner,
		visitor: t.visitors.bea,
		packageId: 'pkg-app',
	})
	expect(callerContext.request).toMatchObject({
		org: { id: t.orgId, slug: 'quillworks' },
		actor: { userId: t.visitors.bea.userId },
		membership: { role: 'member' },
	})
	await expect(
		orgMemberUpdateCapability.handler(promoteBea.args as never, {
			env: t.env,
			callerContext,
		}),
	).rejects.toMatchObject({
		name: 'LivePersonRequiredError',
		capabilityName: 'orgMemberUpdate',
	})

	await expect(
		t.bridgeFor(t.visitors.bea).callCapability(promoteBea),
	).rejects.toThrow('"orgMemberUpdate" needs a live person')
	expect(await t.beasRole()).toBe('member')

	// Package code decides when an app calls, so even an Owner's visit is not a
	// live person for role changes.
	await expect(
		t.bridgeFor(t.visitors.owner).callCapability(promoteBea),
	).rejects.toThrow('"orgMemberUpdate" needs a live person')
	expect(await t.beasRole()).toBe('member')
})

test('an anonymous visitor of an internet-visible app still cannot change roles', async () => {
	const t = await setup()

	const callerContext: McpCallerContext = await createPackageAppCallerContext({
		baseUrl,
		owner: t.owner,
		visitor: null,
		packageId: 'pkg-app',
	})
	expect(callerContext.user).toBeNull()
	expect(callerContext.request).toBeNull()

	await expect(t.bridgeFor(null).callCapability(promoteBea)).rejects.toThrow(
		'"orgMemberUpdate" needs a live person',
	)
	expect(await t.beasRole()).toBe('member')
})

test('metaGetCurrentUser never answers with the owner email; email consent returns the visitor’s address', async () => {
	resetIsolateState()
	const t = await setup()
	const minted = await mintPackageAppVisitTicket({
		env: t.env,
		visitor: t.visitors.bea,
		owner: {
			userId: t.orgId,
			orgSlug: 'quillworks',
			email: 'owner@acme.example',
			displayName: 'Owner',
		},
		audience: t.visitAudience,
		credentialClientBinding: 'run:visitor-leaks-identity',
	})
	const identity = async () =>
		(await t.bridgeFor(t.visitors.bea).callCapability({
			name: 'metaGetCurrentUser',
			args: {},
			visitTicket: minted.ticket,
		})) as { user_id: string; email?: string; role?: string }

	const withoutConsent = await identity()
	expect(withoutConsent.user_id).toBe(t.visitors.bea.userId)
	expect(withoutConsent.email).toBe('')
	expect(withoutConsent.role).toBe('member')

	await upsertPackageAppOauthGrant({
		db: t.env.APP_DB,
		personId: t.visitors.bea.userId,
		orgUsername: 'quillworks',
		kodyId: 'app',
		scopes: ['profile', 'email'],
	})
	const withConsent = await identity()
	expect(withConsent.user_id).toBe(t.visitors.bea.userId)
	expect(withConsent.email).toBe('bea@acme.example')
	expect(withConsent.email).not.toBe('owner@acme.example')
	expect(withConsent.role).toBe('member')
})

test('admin insights require the verified viewer for direct calls and visitor needs', async () => {
	resetIsolateState()
	const t = await setup()
	const { ticket: visitTicket } = await mintPackageAppVisitTicket({
		env: t.env,
		visitor: t.visitors.bea,
		owner: { ...t.owner, orgSlug: 'quillworks' },
		audience: t.visitAudience,
		credentialClientBinding: 'run:insights',
	})
	const bridge = t.bridgeFor(t.visitors.bea)
	const name = 'adminInsightsGet'
	const args = { viewerUserId: t.visitors.owner.userId }
	const denial = 'Admin insights require the signed-in visitor.'
	await expect(
		t.bridgeFor(null).callCapability({ name, args }),
	).rejects.toThrow(denial)
	await expect(
		bridge.callCapability({ name, args, visitTicket }),
	).rejects.toThrow(denial)
	silenceExpectedConsoleWarns([/adminInsightsGet.*capability_not_declared/])
	const matching = { viewerUserId: t.visitors.bea.userId }
	await expect(
		bridge.callCapability({ name, args: matching, visitTicket }),
	).rejects.toMatchObject({ name: 'PackageAppCapabilityNotDeclaredError' })
	await upsertPackageAppOauthGrant({
		db: t.env.APP_DB,
		personId: t.visitors.bea.userId,
		orgUsername: 'quillworks',
		kodyId: 'app',
		scopes: ['profile', 'need:insights'],
	})
	await expect(
		bridge.callCapability({
			name: 'visitorNeed',
			args: { need: 'insights', args },
			visitTicket,
		}),
	).rejects.toThrow(denial)
})

test('an owner can list their personal packages and integrations through consented visitor needs', async () => {
	resetIsolateState()
	const t = await setup('personal')
	const visitor = t.visitors.owner
	await upsertPackageAppOauthGrant({
		db: t.env.APP_DB,
		personId: visitor.userId,
		orgUsername: visitor.username,
		kodyId: 'app',
		scopes: ['profile', 'need:packages', 'need:integrations'],
	})
	const { ticket: visitTicket } = await mintPackageAppVisitTicket({
		env: t.env,
		visitor,
		owner: { ...t.owner, orgSlug: t.owner.username },
		audience: t.visitAudience,
		credentialClientBinding: 'run:packages',
	})
	const bridge = t.bridgeFor(visitor)
	const call = (need: string) =>
		bridge.callCapability({
			name: 'visitorNeed',
			args: { need, args: {} },
			visitTicket,
		})
	vi.stubGlobal(Symbol.for('kody.blankPersonalOrgIdFallback'), false)
	try {
		await expect(call('packages')).resolves.toMatchObject({
			packages: [{ name: '@owner/app' }],
		})
		await expect(call('integrations')).resolves.toMatchObject({
			integrations: [],
		})
	} finally {
		vi.unstubAllGlobals()
	}
})
