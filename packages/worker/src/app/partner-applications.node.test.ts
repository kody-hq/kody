import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { acceptInvitedPartner } from './partner-enrollment.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { expect, test, vi, beforeEach } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	applyForPartnership,
	listPartnerApplications,
} from './partner-applications.ts'

const applicant = {
	name: 'Alex Bell',
	email: 'alex@example.org',
	company: 'Studio',
	applicantType: 'Agency',
	built: 'I build booking tools.',
	clients: 'Local businesses',
}
vi.mock('#worker/email/transactional-send-policy.ts', () => ({
	sendGatedTransactionalEmail: vi.fn(async () => ({ ok: true })),
}))
const send = vi.mocked(sendGatedTransactionalEmail)
beforeEach(() => {
	send.mockClear()
})
const owner = 'a'.repeat(64)
const person = 'b'.repeat(64)
function setup(legacy = false) {
	const sqlite = new DatabaseSync(':memory:')
	const migrations = new URL('../../migrations/', import.meta.url)
	applyAllMigrations(sqlite, migrations, { before: '0583' })
	const audit = new DatabaseSync(':memory:')
	applyAllMigrations(audit, new URL('../../audit-migrations/', import.meta.url))
	const insert =
		sqlite.prepare(`INSERT INTO users(id,username,email,stable_user_id,personal_org_id,password_hash,email_verified_at)
 VALUES(?,?,?,?,?,'unused',?)`)
	insert.run(1, 'owner', 'owner@example.org', owner, owner, 'verified')
	sqlite.exec('INSERT INTO user_roles(user_id,role_id) VALUES (1,2)')
	if (legacy)
		sqlite
			.prepare(`INSERT INTO partner_applications(name,email,applicant_type,company,note,submitted_at,approved_at)
 VALUES('Old',?,'Individual','','Original note','then','then')`)
			.run(applicant.email)
	sqlite.exec(
		readFileSync(new URL('0583-partner-enrollment.sql', migrations), 'utf8'),
	)
	const register = (verified = true) =>
		insert.run(
			2,
			'applicant',
			applicant.email,
			person,
			person,
			verified ? 'verified' : null,
		)
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		AUDIT_DB: createD1FromSqlite(audit),
		SENTRY_ENVIRONMENT: 'test',
		APP_BASE_URL: 'https://kody.codes',
	} as Env
	const submit = (
		fields: Record<string, unknown> = {},
		actor: string | null = null,
	) =>
		applyForPartnership(
			env,
			actor,
			new Request('https://kody.codes/partners'),
			{ ...applicant, ...fields },
		)
	const access = () => ({
		members: sqlite
			.prepare(
				'SELECT role FROM org_memberships WHERE user_id = ? AND deleted_at IS NULL',
			)
			.all(person),
		chat: sqlite
			.prepare(
				"SELECT enabled FROM feature_flag_user_overrides WHERE flag_key='kody-chat' AND user_id=2",
			)
			.all(),
	})
	return { db, env, register, submit, access, sqlite }
}
const none = { members: [], chat: [] }
const accepted = { members: [{ role: 'member' }], chat: [{ enabled: 1 }] }

test('a verified signed-in applicant joins once and receives one welcome', async () => {
	const { submit, register, access, db } = setup()
	register()
	expect(
		await submit({ email: applicant.email.toUpperCase() }, person),
	).toEqual({ error: null })
	await submit({}, person)
	await submit()
	expect(access()).toEqual(accepted)
	expect(send).toHaveBeenCalledTimes(1)
	expect(send.mock.calls[0]?.[0].message.text).toContain('We’ll be in touch')
	expect((await listPartnerApplications(db, null)).applications).toMatchObject([
		{ ...applicant, acceptedAt: expect.any(String) },
	])
})

test('signed-out and mismatched submissions need the existing member to confirm', async () => {
	const { submit, register, access, env } = setup()
	register()
	await submit()
	await submit({}, owner)
	await acceptInvitedPartner(env, person)
	expect(access()).toEqual(none)
	expect(send).toHaveBeenCalledTimes(1)
	expect(send.mock.calls[0]?.[0].message.text).toContain('/login')
	await submit({}, person)
	expect(access()).toEqual(accepted)
	expect(send).toHaveBeenCalledTimes(2)
})

test('a signup invitation only grants access after verification, once', async () => {
	const { submit, register, access, env, sqlite } = setup()
	await Promise.all([submit(), submit()])
	expect(send).toHaveBeenCalledTimes(1)
	expect(send.mock.calls[0]?.[0].message.text).toContain(
		'https://kody.codes/signup',
	)
	register(false)
	await submit({}, person)
	await acceptInvitedPartner(env, person)
	expect(access()).toEqual(none)
	sqlite.exec(
		'UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id=2',
	)
	await acceptInvitedPartner(env, person)
	await acceptInvitedPartner(env, person)
	expect(access()).toEqual(accepted)
	expect(send).toHaveBeenCalledTimes(2)
})

test('concurrent acceptance and failed welcome retries preserve membership and Chat choices', async () => {
	const { register, submit, access, sqlite } = setup()
	register()
	send.mockRejectedValueOnce(new Error('delivery failed'))
	await expect(submit({}, person)).rejects.toThrow('delivery failed')
	expect(access()).toEqual(accepted)
	sqlite.exec(
		'UPDATE feature_flag_user_overrides SET enabled = 0 WHERE user_id = 2',
	)
	await Promise.all([submit({}, person), submit({}, person)])
	expect(send).toHaveBeenCalledTimes(2)
	expect(access().chat).toEqual([{ enabled: 0 }])
})

test('legacy applications stay separate and cannot grant access at signup', async () => {
	const { submit, register, access, env, db } = setup(true)
	register()
	await acceptInvitedPartner(env, person)
	expect(access()).toEqual(none)
	await submit({}, person)
	const { applications } = await listPartnerApplications(db, null)
	expect(applications.map((row) => row.name)).toEqual([applicant.name, 'Old'])
	expect(
		(await listPartnerApplications(db, applications[0]!.id)).applications,
	).toMatchObject([{ built: 'Original note', clients: null, acceptedAt: null }])
})

test('honeypot, invalid submissions and throttled requests never create a partner', async () => {
	const { db, submit } = setup()
	for (const fields of [
		{ kody_hp: 'bot' },
		{ email: 'invalid' },
		{ name: ' ' },
		{ applicantType: 'other' },
		{ clients: 'x'.repeat(801) },
	]) {
		expect((await submit(fields)).error).toBeTruthy()
	}
	expect((await submit({})).error).toContain('Too many')
	expect((await listPartnerApplications(db, null)).applications).toEqual([])
})

test('an active enrollment lease asks the signed-in applicant to retry', async () => {
	const { submit, register, sqlite, access } = setup()
	register()
	await submit()
	sqlite
		.prepare('UPDATE partner_applications SET accepting_at = ?')
		.run(new Date().toISOString())
	expect((await submit({}, person)).error).toContain('try again')
	expect(access()).toEqual(none)
})

test('an existing unverified member gets verification instructions before confirming', async () => {
	const { submit, register, sqlite, access } = setup()
	register(false)
	await submit({}, person)
	expect(send.mock.calls[0]?.[0].message.text).toContain('verify it')
	expect(access()).toEqual(none)
	sqlite.exec(
		'UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id=2',
	)
	await submit({}, person)
	expect(access()).toEqual(accepted)
})
