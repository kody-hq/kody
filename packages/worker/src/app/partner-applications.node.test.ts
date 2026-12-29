import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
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
	note: 'I build booking tools.',
}
function setup() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0573-partner-applications.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	const request = new Request('https://kody.codes/partners')
	const submit = (fields: Record<string, unknown>) =>
		applyForPartnership({ APP_DB: db, SENTRY_ENVIRONMENT: 'test' }, request, {
			...applicant,
			...fields,
		})
	return { db, submit }
}

test('approval is recorded immediately and admin pages show newest applications first', async () => {
	const { db, submit } = setup()
	expect(await submit({})).toEqual({ error: null })
	expect(await submit({ name: 'Taylor' })).toEqual({ error: null })
	const { applications } = await listPartnerApplications(db, null)
	expect(applications.map((row) => row.name)).toEqual(['Taylor', 'Alex Bell'])
	const first = applications[1]!
	expect(first).toMatchObject(applicant)
	expect(first.approvedAt).toEqual(first.submittedAt)
	expect(Date.parse(first.approvedAt)).toBeGreaterThan(0)
	expect(
		(await listPartnerApplications(db, applications[0]!.id)).applications,
	).toEqual([first])
})
test('honeypot, invalid submissions and throttled requests never create a partner', async () => {
	const { db, submit } = setup()
	for (const fields of [
		{ kody_hp: 'bot' },
		{ email: 'invalid' },
		{ name: ' ' },
		{ applicantType: 'other' },
		{ note: 'x'.repeat(801) },
	]) {
		expect((await submit(fields)).error).toBeTruthy()
	}
	expect((await submit({})).error).toContain('Too many')
	expect((await listPartnerApplications(db, null)).applications).toEqual([])
})
