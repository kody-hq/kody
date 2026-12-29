import { createMcpCallerContext } from '#mcp/context.ts'
import {
	inviteCreateCapability,
	inviteRevokeCapability,
} from '#mcp/capabilities/access/invites.ts'
import { orgCreateCapability } from '#mcp/capabilities/access/org-members.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'

const viewer = vi.hoisted(() => ({
	current: null as null | {
		username: string
		email: string
		emailVerified: boolean
		personId: string
	},
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: async () =>
		viewer.current
			? {
					username: viewer.current.username,
					email: viewer.current.email,
					emailVerified: viewer.current.emailVerified,
					mcpUser: { userId: viewer.current.personId },
				}
			: null,
}))

const { loadDirectInvitePageData } = await import('./org-direct-invite.ts')

beforeEach(() => {
	viewer.current = null
})

async function setup() {
	const db = createD1FromSqlite(new DatabaseSync(':memory:'))
	await ensureOrgsTestSchema(db)
	await ensureUsersTestSchema({ db })
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	const kevinId = testStableUserIdFromEmail('kevin@example.com')
	await provisionPersonalOrg(db, { stableUserId: ownerId, username: 'owner' })
	await provisionPersonalOrg(db, { stableUserId: kevinId, username: 'kevin' })
	const context = (org?: { id: string; slug: string }) => ({
		env: { APP_DB: db, AUDIT_DB: createAuditTestDb() } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(ownerId),
				email: 'owner@example.com',
				displayName: 'owner',
				username: 'owner',
			},
			orgBinding: org
				? {
						org: { id: ownerIdFromStored(org.id), slug: org.slug },
						role: 'owner',
					}
				: undefined,
		}),
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'valley' },
		context(),
	)
	const onOrg = context({ id: created.org.id, slug: created.org.slug })
	const invited = await inviteCreateCapability.handler(
		{ kind: 'membership', username: 'kevin', role: 'owner' },
		onOrg,
	)
	const load = () =>
		loadDirectInvitePageData({
			env: onOrg.env,
			request: new Request(invited.accept_url!),
			token: invited.token,
		})
	return { db, invited, onOrg, load, kevinId, ownerId }
}

test('the invite page names who it is for and asks a signed-out viewer to sign in', async () => {
	const { invited, load } = await setup()
	expect(invited.accept_url).toBe(
		`https://heykody.dev/invites/${invited.token}`,
	)
	expect(await load()).toMatchObject({
		ok: true,
		inviteId: invited.invite.id,
		label: 'Join as Owner',
		addressedTo: '@kevin',
		org: { slug: 'valley', homeHref: expect.stringContaining('valley') },
		viewer: null,
	})
})

test('the invite page tells the wrong account which account it is for', async () => {
	const { load, ownerId } = await setup()
	viewer.current = {
		username: 'owner',
		email: 'owner@example.com',
		emailVerified: true,
		personId: ownerId,
	}
	expect(await load()).toMatchObject({
		ok: true,
		addressedTo: '@kevin',
		viewer: { label: '@owner', state: 'wrong_account' },
	})
})

test('the invited account can accept from the invite page', async () => {
	const { load, kevinId } = await setup()
	viewer.current = {
		username: 'kevin',
		email: 'kevin@example.com',
		emailVerified: true,
		personId: kevinId,
	}
	expect(await load()).toMatchObject({
		ok: true,
		viewer: { label: '@kevin', state: 'can_accept' },
	})
})

test('email invites mask the address and wait for a verified email', async () => {
	const { onOrg, kevinId } = await setup()
	const invited = await inviteCreateCapability.handler(
		{ kind: 'membership', email: 'kevin@example.com', role: 'member' },
		onOrg,
	)
	viewer.current = {
		username: 'kevin',
		email: 'kevin@example.com',
		emailVerified: false,
		personId: kevinId,
	}
	expect(
		await loadDirectInvitePageData({
			env: onOrg.env,
			request: new Request(invited.accept_url!),
			token: invited.token,
		}),
	).toMatchObject({
		ok: true,
		addressedTo: 'k***@example.com',
		viewer: { state: 'verify_email' },
	})
})

test('unknown and revoked invite tokens explain why the page cannot be used', async () => {
	const { onOrg, invited, load } = await setup()
	expect(
		await loadDirectInvitePageData({
			env: onOrg.env,
			request: new Request('https://heykody.dev/invites/nope'),
			token: 'nope',
		}),
	).toMatchObject({ ok: false, reason: 'invalid' })
	await inviteRevokeCapability.handler({ invite_id: invited.invite.id }, onOrg)
	expect(await load()).toMatchObject({ ok: false, reason: 'revoked' })
})
