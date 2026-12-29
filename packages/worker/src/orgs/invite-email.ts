import { renderTransactionalEmail } from '#app/email/template.ts'
import { orgRoleLabel } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'

export async function sendOrgInviteEmail(input: {
	env: Env
	requestUrl?: string
	/** Opens the invite's own accept page. */
	token: string
	inviteeEmail: string | null
	inviteeUsername: string | null
	orgName: string
	role: OrgRole
	teamNames: ReadonlyArray<string>
	expiresAt: string
}): Promise<{ sent: boolean; recipientEmail: string | null }> {
	let recipientEmail = input.inviteeEmail
	try {
		if (!recipientEmail && input.inviteeUsername) {
			const user = await input.env.APP_DB.prepare(
				`SELECT email FROM users WHERE lower(username) = ? AND deleted_at IS NULL`,
			)
				.bind(input.inviteeUsername.toLowerCase())
				.first<{ email: string | null }>()
			recipientEmail = user?.email || null
		}
		if (!recipientEmail) return { sent: false, recipientEmail }
		const config = resolveTransactionalEmailConfig(input)
		if (!config) return { sent: false, recipientEmail }
		const subject = `You're invited to join ${input.orgName} on Kody`
		const email = renderTransactionalEmail({
			appBaseUrl: config.appBaseUrl,
			subject,
			heading: subject,
			preheader: 'Review your organization invite on Kody.',
			body: [
				`You've been invited to join ${input.orgName} as ${orgRoleLabel(input.role)}.`,
				...(input.teamNames.length
					? [`Assigned teams: ${input.teamNames.join(', ')}.`]
					: []),
				`This invite expires on ${new Intl.DateTimeFormat('en', {
					dateStyle: 'long',
					timeStyle: 'short',
					timeZone: 'UTC',
				}).format(new Date(input.expiresAt))} UTC.`,
			],
			action: {
				label: 'Review invite',
				url: new URL(
					routes.orgDirectInvite.href({ token: input.token }),
					config.appBaseUrl,
				).toString(),
			},
		})
		const result = await sendGatedTransactionalEmail({
			db: input.env.APP_DB,
			config: {
				accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
				apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
				apiToken: input.env.CLOUDFLARE_API_TOKEN,
			},
			category: 'essential',
			kind: 'org_invite',
			message: { ...email, to: recipientEmail, from: config.fromEmail },
		})
		return { sent: result.ok, recipientEmail }
	} catch (error) {
		reportHandledError('org-invite-email', error)
		return { sent: false, recipientEmail }
	}
}
