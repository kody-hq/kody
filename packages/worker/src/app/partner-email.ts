import { renderTransactionalEmail } from '#app/email/template.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'

const messages = {
	welcome: {
		subject: 'Welcome to Kody Partners!',
		body: [
			'Congratulations, you’re a Kody Partner!',
			'Thanks for joining us. We’ll be in touch soon.',
		],
	},
	signup: {
		subject: 'Join Kody Partners',
		body: [
			'Welcome! Thanks for applying to Kody Partners.',
			'Sign up for Kody with this email address and verify it. We’ll accept you into Kody Partners, add you to the organization and turn on Chat once you do.',
			'If you didn’t apply, you can ignore this email.',
		],
		label: 'Sign up for Kody',
		path: '/signup',
	},
	confirm: {
		subject: 'Confirm your Kody Partners application',
		body: [
			'Thanks for your interest in Kody Partners!',
			'To confirm, sign in with this email address, verify it if needed, then submit the form on the Partners page. We’ll add you to the organization and turn on Chat.',
			'If you didn’t apply, you can ignore this email.',
		],
		label: 'Sign in to Kody',
		path: '/login?redirectTo=%2Fpartners%23apply',
	},
}

export async function sendPartnerEmail(
	env: Env,
	email: string,
	kind: keyof typeof messages,
) {
	const config = resolveTransactionalEmailConfig({ env })
	if (!config) throw new Error('Partner email is unavailable.')
	const copy = messages[kind]
	const message = renderTransactionalEmail({
		appBaseUrl: config.appBaseUrl,
		subject: copy.subject,
		heading: copy.subject,
		preheader: copy.body[0]!,
		body: copy.body,
		...('path' in copy
			? {
					action: {
						label: copy.label,
						url: new URL(copy.path, config.appBaseUrl).href,
					},
				}
			: {}),
	})
	const result = await sendGatedTransactionalEmail({
		db: env.APP_DB,
		config: {
			accountId: env.CLOUDFLARE_ACCOUNT_ID,
			apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
			apiToken: env.CLOUDFLARE_API_TOKEN,
		},
		category: 'essential',
		kind: 'partner_' + kind,
		message: { ...message, to: email, from: config.fromEmail },
	})
	if (!result.ok) throw new Error('Could not send partner email.')
}
