import { setSelfServeExperimentForUser } from '#worker/feature-flags/self-serve-experiments.ts'
import { addOrgMember } from '#worker/orgs/access-writes.ts'
import { orgAuditWriterForPerson } from '#worker/orgs/org-audit.ts'
import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'
import { sendPartnerEmail } from './partner-email.ts'

export async function notifyPartner(
	env: Env,
	email: string,
	kind: 'signup' | 'confirm' | 'welcome',
) {
	const column = kind === 'welcome' ? 'welcome_sent_at' : 'invitation_sent_at'
	const condition =
		kind === 'welcome' ? 'accepted_at IS NOT NULL' : 'accepted_at IS NULL'
	const now = new Date().toISOString()
	const claim =
		await env.APP_DB.prepare(`UPDATE partner_applications SET ${column} = ?
 WHERE email = ? AND clients IS NOT NULL AND ${column} IS NULL AND ${condition}`)
			.bind(now, email)
			.run()
	if (!claim.meta.changes) return
	try {
		await sendPartnerEmail(env, email, kind)
	} catch (error) {
		await env.APP_DB.prepare(
			`UPDATE partner_applications SET ${column} = NULL WHERE email = ? AND clients IS NOT NULL AND ${column} = ?`,
		)
			.bind(email, now)
			.run()
		throw error
	}
}

// The caller supplies either the live session principal and submitted address,
// or the principal from a completed signup. Only signup invitations auto-enroll.
export async function acceptPartner(
	env: Env,
	personId: string,
	submittedEmail?: string,
) {
	const db = env.APP_DB
	const partner = await db
		.prepare(`SELECT u.id, a.email, a.accepted_at
 FROM users u JOIN partner_applications a ON a.email = lower(u.email)
 WHERE u.stable_user_id = ? AND u.email_verified_at IS NOT NULL
 AND u.deleted_at IS NULL AND u.suspended_at IS NULL AND u.deleting_at IS NULL
 AND u.guest_expires_at IS NULL AND a.clients IS NOT NULL
 AND (a.person_id IS NULL OR a.person_id = u.stable_user_id)
 AND ${submittedEmail ? 'a.email = ?' : 'a.signup_invited = 1'}`)
		.bind(personId, ...(submittedEmail ? [submittedEmail] : []))
		.first<{ id: number; email: string; accepted_at: string | null }>()
	if (!partner) return false
	if (!partner.accepted_at) {
		const program = await db
			.prepare(`SELECT p.org_id,p.person_id FROM partner_program p
 JOIN orgs o ON o.id = p.org_id JOIN org_memberships m ON m.org_id = p.org_id
 WHERE m.user_id = p.person_id AND m.role = 'owner' AND m.deleted_at IS NULL
 AND o.profile_visibility = 'private'${andActiveOrgSql('o')}`)
			.first<{ org_id: string; person_id: string }>()
		if (!program) throw new Error('Partner organization unavailable.')
		const now = new Date()
		const lease = now.toISOString()
		const stale = new Date(now.getTime() - 5 * 60_000).toISOString()
		const claimed = await db
			.prepare(`UPDATE partner_applications SET person_id = ?, accepting_at = ?
 WHERE email = ? AND clients IS NOT NULL AND accepted_at IS NULL
 AND (person_id IS NULL OR person_id = ?)
 AND (accepting_at IS NULL OR accepting_at < ?)`)
			.bind(personId, lease, partner.email, personId, stale)
			.run()
		if (!claimed.meta.changes) return false
		try {
			await addOrgMember({
				db,
				orgId: program.org_id,
				userId: personId,
				role: 'member',
				invitedByUserId: program.person_id,
				audit: orgAuditWriterForPerson(env, { userId: personId }),
			})
			await setSelfServeExperimentForUser(db, {
				userId: partner.id,
				id: 'chat',
				enabled: true,
			})
			const finalized = await db
				.prepare(
					`UPDATE partner_applications SET accepted_at = ?,accepting_at = NULL WHERE email = ? AND person_id = ? AND accepting_at = ?`,
				)
				.bind(new Date().toISOString(), partner.email, personId, lease)
				.run()
			if (!finalized.meta.changes) return false
		} catch (error) {
			await db
				.prepare(
					`UPDATE partner_applications SET accepting_at = NULL WHERE email = ? AND person_id = ? AND accepting_at = ?`,
				)
				.bind(partner.email, personId, lease)
				.run()
			throw error
		}
	}
	await notifyPartner(env, partner.email, 'welcome')
	return true
}

export async function acceptInvitedPartner(env: Env, personId: string) {
	try {
		await acceptPartner(env, personId)
	} catch (error) {
		// A signed-in resubmission can retry provisioning or delivery.
		console.warn('partner-enrollment-failed', error)
	}
}
