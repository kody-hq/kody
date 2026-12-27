// Load the subscription double before the sign-in service.
import { emit, signInFixture } from '#worker/test-support/connection-sign-in.ts'
import { expect, test, vi } from 'vitest'
import { drainOrgAuditOutbox } from '#worker/orgs/org-audit-outbox.ts'
import { persistConnectOauthTokens } from './connect-oauth-persist.ts'
import { IntegrationConnectConflictError } from './credentials.ts'
import * as service from './service.ts'

async function memberSignInFixture() {
	const fixture = await signInFixture('browser')
	const { input, sqlite, connection } = fixture
	sqlite
		.prepare(
			"INSERT INTO orgs(id,slug,created_at,updated_at) VALUES (?,'review',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
		)
		.run(connection.userId)
	sqlite
		.prepare(
			"INSERT INTO org_memberships(org_id,user_id,role,created_at) VALUES (?,?,'member',CURRENT_TIMESTAMP)",
		)
		.run(connection.userId, input.mcpUser.userId)
	return fixture
}

test('losing the database response preserves creator access and both audits', async () => {
	const { input, db, sqlite, snapshot, audits } = await memberSignInFixture()
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await batch(statements)
		throw new Error('batch response unavailable')
	})
	await expect(persistConnectOauthTokens(input)).rejects.toThrow(
		'batch response unavailable',
	)
	expect(emit).not.toHaveBeenCalled()
	const id = snapshot().connections[0]?.id
	const grants = () =>
		sqlite
			.prepare(
				`SELECT resource_id, subject_id, preset FROM grants
				 WHERE resource_type='credential' AND origin='created' AND deleted_at IS NULL`,
			)
			.all()
	expect(grants()).toEqual([
		{ resource_id: id, subject_id: input.mcpUser.userId, preset: 'manage' },
	])
	expect(await audits()).toEqual([])
	await expect(drainOrgAuditOutbox({ env: input.env })).resolves.toMatchObject({
		delivered: 2,
		remaining: 0,
	})
	expect(await audits()).toEqual([
		expect.objectContaining({ action: 'credential.created', id }),
		expect.objectContaining({ action: 'grant.created', id }),
	])
	sqlite.exec(
		"UPDATE grants SET deleted_at=CURRENT_TIMESTAMP WHERE resource_type='credential'",
	)
	await persistConnectOauthTokens(input)
	expect(grants()).toEqual([])
	expect(emit).toHaveBeenCalledTimes(1)
})

test.each(['member', 'owner'])(
	'a change from %s before the creator grant rolls back the whole sign-in',
	async (role) => {
		const { input, db, sqlite, snapshot, audits } = await memberSignInFixture()
		const update = sqlite.prepare('UPDATE org_memberships SET role = ?')
		update.run(role)
		const batch = db.batch.bind(db)
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			update.run(role === 'owner' ? 'member' : 'owner')
			return batch(statements)
		})
		await expect(persistConnectOauthTokens(input)).rejects.toThrow(
			IntegrationConnectConflictError,
		)
		expect(snapshot()).toEqual({ apps: [], connections: [] })
		expect(sqlite.prepare('SELECT id FROM grants').all()).toEqual([])
		expect(sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
		expect(await audits()).toEqual([])
		expect(emit).not.toHaveBeenCalled()
	},
)

test.each(['member', 'owner'])(
	'an active creator profile gets its own grant when acting as %s',
	async (role) => {
		const { input, sqlite, connection, snapshot } = await memberSignInFixture()
		sqlite.prepare('UPDATE org_memberships SET role = ?').run(role)
		const profileId = 'prf-review'
		const actorId = input.mcpUser.userId
		sqlite
			.prepare(
				`INSERT INTO profiles (id, org_id, acting_user_id, name, depth,
				created_by_user_id, created_at, updated_at)
			 VALUES (?, ?, ?, 'Review', 1, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.run(profileId, connection.userId, actorId, actorId)
		const request = {
			...input.request,
			credential: {
				...input.request.credential,
				profileId,
				profileChain: [profileId],
			},
		}
		await persistConnectOauthTokens({ ...input, request })
		const id = snapshot().connections[0]?.id
		const rows = sqlite
			.prepare(
				`SELECT subject_id FROM grants
			 WHERE resource_type='credential' AND resource_id=? AND preset='manage'
			   AND origin='created' AND deleted_at IS NULL ORDER BY subject_type`,
			)
			.all(String(id))
		expect(rows).toEqual([
			{ subject_id: profileId },
			...(role === 'member' ? [{ subject_id: actorId }] : []),
		])
	},
)

test('a stale create cannot issue access to a credential it did not create', async () => {
	const { input, sqlite, snapshot, audits } = await memberSignInFixture()
	await persistConnectOauthTokens(input)
	const before = snapshot()
	const priorAudits = await audits()
	emit.mockClear()
	await expect(
		persistConnectOauthTokens({ ...input, connectTarget: null }),
	).rejects.toThrow(IntegrationConnectConflictError)
	expect(snapshot()).toEqual(before)
	expect(
		sqlite
			.prepare("SELECT id FROM grants WHERE resource_type='credential'")
			.all(),
	).toHaveLength(1)
	expect(await audits()).toEqual(priorAudits)
	expect(sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
	expect(emit).not.toHaveBeenCalled()
})

test('a failed creator audit rolls back the entire member sign-in', async () => {
	const { input, sqlite, snapshot, audits } = await memberSignInFixture()
	sqlite.exec(`CREATE TRIGGER stop_creator_audit BEFORE INSERT ON org_audit_outbox
		WHEN json_extract(NEW.payload_json,'$.action')='grant.created'
		BEGIN SELECT RAISE(ABORT,'grant audit unavailable'); END;`)
	await expect(persistConnectOauthTokens(input)).rejects.toThrow(
		'grant audit unavailable',
	)
	expect(snapshot()).toEqual({ apps: [], connections: [] })
	expect(sqlite.prepare('SELECT id FROM grants').all()).toEqual([])
	expect(sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
	expect(await audits()).toEqual([])
	expect(emit).not.toHaveBeenCalled()
})

test('creation grants access to the committed credential once, even without browser metadata', async () => {
	const { input, sqlite, snapshot, audits } = await memberSignInFixture()
	vi.spyOn(service, 'getJoinedIntegration').mockRejectedValueOnce(
		new Error('event details unavailable'),
	)
	await persistConnectOauthTokens(input)
	const id = snapshot().connections[0]?.id
	expect(
		sqlite.prepare("SELECT id FROM credentials WHERE kind='integration'").all(),
	).toEqual([{ id }])
	const grants = () =>
		sqlite
			.prepare(
				"SELECT resource_id, subject_id, preset FROM grants WHERE resource_type='credential' AND deleted_at IS NULL",
			)
			.all()
	expect(grants()).toEqual([
		{ resource_id: id, subject_id: input.mcpUser.userId, preset: 'manage' },
	])
	sqlite.exec(
		"UPDATE grants SET deleted_at=CURRENT_TIMESTAMP WHERE resource_type='credential'",
	)
	await persistConnectOauthTokens(input)
	expect(grants()).toEqual([])
	expect((await audits()).map(({ action }) => action)).toEqual([
		'credential.created',
		'credential.value_replaced',
		'grant.created',
	])
})
