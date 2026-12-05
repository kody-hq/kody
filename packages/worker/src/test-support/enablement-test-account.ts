import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { testStableUserIdFromEmail } from './stable-user-id.ts'

export async function insertEnablementTestAccount(
	db: D1Database,
	input: { email: string; username: string; now: string },
) {
	const stableUserId = testStableUserIdFromEmail(input.email)
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, email_verified_at, stable_user_id)
			 VALUES (?, ?, 'test-password-hash', ?, ?)`,
		)
		.bind(input.username, input.email, input.now, stableUserId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId,
		username: input.username,
		createdAt: input.now,
	})
	return personIdFromStored(stableUserId)
}
