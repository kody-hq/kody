import {
	application,
	type PartnerApplication,
} from '#universal/partner-applications.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import { checkRateLimit } from '#worker/rate-limit.ts'
import { checkPublicFormProtection } from './public-form-protection.ts'

export async function applyForPartnership(
	env: Pick<Env, 'APP_DB'> &
		Parameters<typeof checkPublicFormProtection>[0]['env'],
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
					: 'Enter your name, select how you work and add a short note.',
		}
	const { name, email, applicantType, company, note } = result.data
	const now = new Date().toISOString()
	await env.APP_DB.prepare(`INSERT INTO partner_applications
 (name,email,applicant_type,company,note,submitted_at,approved_at)
 VALUES (?, ?, ?, ?, ?, ?, ?)`)
		.bind(name, email, applicantType, company, note, now, now)
		.run()
	return { error: null }
}

export async function listPartnerApplications(
	db: D1Database,
	before: number | null,
) {
	const { results } = await db
		.prepare(`SELECT id,name,email,applicant_type AS applicantType,company,note,
 submitted_at AS submittedAt,approved_at AS approvedAt FROM partner_applications
 ${before === null ? '' : 'WHERE id < ?'} ORDER BY id DESC LIMIT 51`)
		.bind(...(before === null ? [] : [before]))
		.all<PartnerApplication>()
	return {
		applications: results.slice(0, 50),
		next: results.length > 50 ? results[49]!.id : null,
	}
}
