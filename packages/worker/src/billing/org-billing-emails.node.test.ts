import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import {
	loadOrgBillingRecipientEmails,
	sendToOrgBillingRecipients,
} from './org-billing-emails.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

async function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await runEdge(ensureOrgsTestSchema(db))
	await db
		.prepare(
			`CREATE TABLE users (
				id INTEGER PRIMARY KEY,
				stable_user_id TEXT NOT NULL UNIQUE,
			personal_org_id TEXT,
				email TEXT NOT NULL,
				username TEXT NOT NULL,
				deleting_at TEXT,
				deleted_at TEXT
			)`,
		)
		.run()
	return db
}

const now = '2026-01-02T00:00:00.000Z'

async function seedUser(
	db: D1Database,
	input: {
		userId: string
		email: string
		personalOrgId?: string | null
		deletingAt?: string | null
	},
) {
	await db
		.prepare(
			`INSERT INTO users (stable_user_id, personal_org_id, email, username, deleting_at)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(
			input.userId,
			input.personalOrgId ?? input.userId,
			input.email,
			input.email.split('@')[0] ?? 'user',
			input.deletingAt ?? null,
		)
		.run()
}

test('loadOrgBillingRecipientEmails joins owners and billing members to email', async () => {
	const db = await createDb()
	const orgId = ownerIdFromStored('org-mail')
	const owner = testStableUserIdFromEmail('owner@example.com')
	const billing = testStableUserIdFromEmail('billing@example.com')
	const member = testStableUserIdFromEmail('member@example.com')
	await db
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, ?, 'pro', ?, ?)`,
		)
		.bind(orgId, 'mail-org', now, now)
		.run()
	for (const [userId, role] of [
		[owner, 'owner'],
		[billing, 'billing'],
		[member, 'member'],
	] as const) {
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.bind(orgId, userId, role, now)
			.run()
	}
	await seedUser(db, { userId: owner, email: 'owner@example.com' })
	await seedUser(db, { userId: billing, email: 'billing@example.com' })
	await seedUser(db, { userId: member, email: 'member@example.com' })

	const recipients = await runEdge(loadOrgBillingRecipientEmails(db, orgId))
	expect(recipients.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual(
		[
			{ userId: billing, email: 'billing@example.com' },
			{ userId: owner, email: 'owner@example.com' },
		].sort((a, b) => a.userId.localeCompare(b.userId)),
	)
})

test('sendToOrgBillingRecipients fans out and throws when no recipients', async () => {
	const db = await createDb()
	const orgId = ownerIdFromStored('org-empty')
	await db
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, ?, 'pro', ?, ?)`,
		)
		.bind(orgId, 'empty', now, now)
		.run()

	await expect(
		runEdge(
			sendToOrgBillingRecipients({
				db,
				orgId,
				sendOne: () => Effect.void,
			}),
		),
	).rejects.toThrow(/No billing recipients/)

	const owner = testStableUserIdFromEmail('fanout@example.com')
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'owner', ?)`,
		)
		.bind(orgId, owner, now)
		.run()
	await seedUser(db, { userId: owner, email: 'fanout@example.com' })

	const sent: Array<string> = []
	const count = await runEdge(
		sendToOrgBillingRecipients({
			db,
			orgId,
			sendOne: (recipient) =>
				Effect.sync(() => {
					sent.push(recipient.email)
				}),
		}),
	)
	expect(count).toBe(1)
	expect(sent).toEqual(['fanout@example.com'])
})

test('personal org billing fallback resolves distinct personal_org_id to the person email', async () => {
	const db = await createDb()
	const personId = testStableUserIdFromEmail('distinct-owner@example.com')
	const orgId = ownerIdFromStored('distinct-personal-org')
	expect(personId).not.toBe(orgId)
	await db
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, ?, 'free', ?, ?)`,
		)
		.bind(orgId, 'distinct', now, now)
		.run()
	await seedUser(db, {
		userId: personId,
		personalOrgId: orgId,
		email: 'distinct-owner@example.com',
	})

	const recipients = await runEdge(loadOrgBillingRecipientEmails(db, orgId))
	expect(recipients).toEqual([
		{ userId: personId, email: 'distinct-owner@example.com' },
	])
})
