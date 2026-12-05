/**
 * The publish placement gate and its approval page find a package's own
 * secret with the run-time lookup, so the link it prints approves that secret.
 */
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { insertFixtureGrant } from '#worker/test-support/resource-grant-fixture.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { findSecret, saveSecret } from '#mcp/secrets/service.ts'
import {
	approveCredentialPlacement,
	loadCredentialPlacementApprovalView,
	pinnedCredentialMismatchFor,
} from '#app/credential-placement-approval.ts'
import { partitionSecretPlaceholderRequestPlacementHits } from './secret-placeholder-request-placement-allowance.ts'
import { findSecretPlaceholderRequestPlacements } from './secret-placeholder-request-placement.ts'

const now = '2026-12-04T00:00:00.000Z'
const baseUrl = 'https://heykody.dev'
const packageId = 'pkg-qub-poll'
const sourceId = 'src-qub-poll'

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const ownerId = testStableUserIdFromEmail('owner@example.com')!
	await db
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, created_at, updated_at, stable_user_id)
			 VALUES (1, 'owneruser', 'owneruser@example.com', 'h', ?, ?, ?)`,
		)
		.bind(now, now, ownerId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneruser',
		createdAt: now,
	})
	await db
		.prepare(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, 'repo-qub-poll', ?, ?)`,
		)
		.bind(sourceId, ownerId, packageId, now, now)
		.run()
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl,
		user: {
			userId: personIdFromStored(ownerId),
			email: 'owneruser@example.com',
			displayName: 'owneruser',
			username: 'owneruser',
		},
		orgBinding: {
			org: { id: ownerIdFromStored(ownerId), slug: 'owneruser' },
			role: 'owner',
		},
	})
	const user = {
		request: callerContext.request,
		mcpUser: callerContext.user,
	} as never
	/** Saves a headers-only secret in the org's own scope or the package's. */
	const secret = async (name: string, scope: 'user' | 'package') => {
		const storageContext =
			scope === 'package' ? { packageId, sessionId: null, appId: null } : null
		await saveSecret({
			env,
			userId: ownerIdFromStored(ownerId),
			scope,
			name,
			value: `${name}_${scope}_value`,
			storageContext,
			audit: null,
		})
		const { credentialId } = await findSecret({
			env,
			userId: ownerIdFromStored(ownerId),
			name,
			scope,
			storageContext,
		})
		insertFixtureGrant(sqlite, {
			orgId: ownerId,
			personId: ownerId,
			resourceType: 'credential',
			resourceId: credentialId!,
			permissions: ['secret:write'],
		})
		await db
			.prepare(`UPDATE secret_entries SET placement_json = ? WHERE id = ?`)
			.bind(JSON.stringify({ headers: true }), credentialId)
			.run()
		return credentialId!
	}
	const partition = async (source: string, from: string | null = sourceId) =>
		await partitionSecretPlaceholderRequestPlacementHits({
			env,
			ownerId,
			sourceId: from,
			baseUrl,
			hits: await findSecretPlaceholderRequestPlacements({
				'src/index.ts': source,
			}),
		})
	return { env, user, secret, partition }
}

const pathFetch = (name: string) =>
	`export const go = () => fetch('https://api.example.com/automations/webhook/{{secret:${name}}}', { method: 'POST' })`

/** The approval target the `/connect/secrets` page reads from the link. */
function linkTarget(link: URL) {
	return {
		scope: link.searchParams.get('scope') ?? 'user',
		...(link.searchParams.get('packageId')
			? { storagePackageId: link.searchParams.get('packageId')! }
			: {}),
	}
}

test('a package-scope secret refuses until approved, and its link approves that secret', async () => {
	const t = await setup()
	const id = await t.secret('webhookPath', 'package')
	const refused = await t.partition(pathFetch('webhookPath'))
	expect(refused.allowed).toEqual([])
	expect(refused.blocked).toHaveLength(1)
	const link = new URL(refused.blocked[0]!.approvalUrl!)
	expect(link.pathname).toBe('/@owneruser/-/connect/secrets')
	expect(Object.fromEntries(link.searchParams)).toEqual({
		name: 'webhookPath',
		scope: 'package',
		packageId,
		placement: 'path',
		credential: id,
	})
	const request = {
		env: t.env,
		user: t.user,
		names: [link.searchParams.get('name')!],
		parts: [link.searchParams.get('placement')!],
		credentialId: link.searchParams.get('credential'),
		target: linkTarget(link),
	}
	await expect(loadCredentialPlacementApprovalView(request)).resolves.toEqual({
		parts: ['path'],
		credentials: [
			{
				name: 'webhookPath',
				placement: { headers: true },
				pendingParts: ['path'],
				placementAfter: { headers: true, path: true },
			},
		],
		missingNames: [],
	})
	await expect(
		pinnedCredentialMismatchFor({ ...request, target: request.target }),
	).resolves.toBeNull()
	await expect(approveCredentialPlacement(request)).resolves.toMatchObject({
		status: 200,
		data: { ok: true, approved: ['webhookPath'] },
	})
	const passed = await t.partition(pathFetch('webhookPath'))
	expect(passed.blocked).toEqual([])
	expect(passed.allowed).toHaveLength(1)
})

test('an expired secret keeps the placement its owner approved', async () => {
	const t = await setup()
	const id = await t.secret('webhookPath', 'package')
	const refused = await t.partition(pathFetch('webhookPath'))
	const link = new URL(refused.blocked[0]!.approvalUrl!)
	await expect(
		approveCredentialPlacement({
			env: t.env,
			user: t.user,
			names: ['webhookPath'],
			parts: ['path'],
			credentialId: id,
			target: linkTarget(link),
		}),
	).resolves.toMatchObject({ status: 200 })
	await t.env.APP_DB.prepare(
		`UPDATE secret_entries SET expires_at = ? WHERE id = ?`,
	)
		.bind('2000-01-01T00:00:00.000Z', id)
		.run()
	const passed = await t.partition(pathFetch('webhookPath'))
	expect(passed.blocked).toEqual([])
	expect(passed.allowed).toHaveLength(1)
})

test("a package's own secret wins over a same-named org Key, as at run time", async () => {
	const t = await setup()
	const orgKey = await t.secret('webhookPath', 'user')
	const packageKey = await t.secret('webhookPath', 'package')
	const fromPackage = await t.partition(pathFetch('webhookPath'))
	const packageLink = new URL(fromPackage.blocked[0]!.approvalUrl!)
	expect(packageLink.searchParams.get('credential')).toBe(packageKey)
	expect(packageLink.searchParams.get('scope')).toBe('package')
	// Before the package's first publish there is no package secret to find.
	const firstPublish = await t.partition(pathFetch('webhookPath'), null)
	const orgLink = new URL(firstPublish.blocked[0]!.approvalUrl!)
	expect(orgLink.searchParams.get('credential')).toBe(orgKey)
	expect(orgLink.searchParams.has('scope')).toBe(false)
	// Approving the package secret leaves the org Key's placement alone.
	await approveCredentialPlacement({
		env: t.env,
		user: t.user,
		names: ['webhookPath'],
		parts: ['path'],
		credentialId: packageKey,
		target: linkTarget(packageLink),
	})
	expect((await t.partition(pathFetch('webhookPath'))).allowed).toHaveLength(1)
	expect(
		(await t.partition(pathFetch('webhookPath'), null)).blocked,
	).toHaveLength(1)
})

test('a placement link reaches only the package and scope it names', async () => {
	const t = await setup()
	const id = await t.secret('webhookPath', 'package')
	const base = {
		env: t.env,
		user: t.user,
		names: ['webhookPath'],
		parts: ['path'],
	}
	await expect(
		loadCredentialPlacementApprovalView({
			...base,
			target: { scope: 'package', storagePackageId: 'pkg-other' },
		}),
	).resolves.toMatchObject({ credentials: [], missingNames: ['webhookPath'] })
	await expect(
		approveCredentialPlacement({
			...base,
			credentialId: id,
			target: { scope: 'user' },
		}),
	).resolves.toMatchObject({ status: 409 })
	await expect(
		approveCredentialPlacement({
			...base,
			target: { scope: 'session', sessionId: 'session-1' },
		}),
	).resolves.toMatchObject({ status: 400 })
	await expect(
		approveCredentialPlacement({
			...base,
			target: { scope: 'package' },
		}),
	).resolves.toMatchObject({ status: 400 })
	const stillRefused = await t.partition(pathFetch('webhookPath'))
	expect(stillRefused.blocked).toHaveLength(1)
})
