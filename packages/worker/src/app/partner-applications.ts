import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { acceptPartner, notifyPartner } from './partner-enrollment.ts'
import {
	application,
	type PartnerApplication,
} from '#universal/partner-applications.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import { checkRateLimit } from '#worker/rate-limit.ts'
import { checkPublicFormProtection } from './public-form-protection.ts'

export async function applyForPartnership(
	env: Env,
	personId: string | null,
	request: Request,
	body: Record<string, unknown>,
) {
	const limit = await checkRateLimit(
		env.APP_DB,
		`partner-application:ip:${getRequestIp(request) ?? 'unknown'}`,
		{ maxRequests: 5, windowSeconds: 600 },
	)
	if (!limit.allowed)
		return { error: 'Too many applications. Please try again in 10 minutes.' }
	const protection = await checkPublicFormProtection({ env, request, body })
	if (!protection.ok) return { error: protection.error }
	const result = application.safeParse(body)
	if (!result.success)
		return {
			error:
				result.error.issues[0]?.path[0] === 'email'
					? 'Enter a valid email address.'
					: 'Enter your name, select how you work and answer both questions.',
		}
	const { name, applicantType, company, built, clients } = result.data
	const email = normalizeEmail(result.data.email)
	const member =
		await env.APP_DB.prepare(`SELECT stable_user_id, email_verified_at FROM users
 WHERE lower(email) = ? AND deleted_at IS NULL AND guest_expires_at IS NULL
 ORDER BY email_verified_at IS NOT NULL DESC LIMIT 1`)
			.bind(email)
			.first<{ stable_user_id: string; email_verified_at: string | null }>()
	const ownsEmail =
		member &&
		member.stable_user_id === personId &&
		member.email_verified_at !== null
	// The old worker requires a non-null approved_at. An empty value carries no approval timestamp.
	// Only the verified owner can replace details entered by a stranger.
	await env.APP_DB.prepare(`INSERT INTO partner_applications
 (name,email,applicant_type,company,note,clients,submitted_at,signup_invited,approved_at)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, '')
 ON CONFLICT(email) WHERE clients IS NOT NULL DO UPDATE SET
 name=excluded.name, applicant_type=excluded.applicant_type,company=excluded.company,
 note=excluded.note,clients=excluded.clients
 WHERE ? AND accepted_at IS NULL`)
		.bind(
			name,
			email,
			applicantType,
			company,
			built,
			clients,
			new Date().toISOString(),
			member ? 0 : 1,
			ownsEmail ? 1 : 0,
		)
		.run()
	if (ownsEmail && personId) {
		if (!(await acceptPartner(env, personId, email))) {
			return {
				error:
					'We couldn’t finish your enrollment. Please try again in a few minutes.',
			}
		}
	} else {
		await notifyPartner(env, email, member ? 'confirm' : 'signup')
	}
	return { error: null }
}

export async function listPartnerApplications(
	db: D1Database,
	before: number | null,
) {
	const { results } = await db
		.prepare(`SELECT id,name,email,applicant_type AS applicantType,company,note AS built,clients,
 submitted_at AS submittedAt,accepted_at AS acceptedAt FROM partner_applications
 ${before === null ? '' : 'WHERE id < ?'} ORDER BY id DESC LIMIT 51`)
		.bind(...(before === null ? [] : [before]))
		.all<PartnerApplication>()
	return {
		applications: results.slice(0, 50),
		next: results.length > 50 ? results[49]!.id : null,
	}
}
