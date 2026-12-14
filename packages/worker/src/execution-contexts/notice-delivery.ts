import { buildMachineNoticeEmail } from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { joinAppUrl } from '#worker/app-base-url.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { loadOrgSlug } from '#worker/orgs/owner-emails.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { withAccountHint } from '#universal/authuser-link.ts'
import { routes } from '#universal/routes.ts'
import type { NoticeKind } from './notices.ts'

const emailKinds = {
	elevation: 'machine_access_warning',
	misconfigured: 'machine_misconfigured',
	open_shell: 'machine_open_shell',
} as const satisfies Record<NoticeKind, string>

/**
 * A machine notice was newly raised for `userId`: send it on that person's
 * Email and Browser channels (the Agent channel is read at search and execute
 * time). Never throws, so a failed send cannot break the change that raised
 * the notice.
 */
export async function deliverRaisedMachineNotice(
	env: Env,
	input: {
		kind: NoticeKind
		userId: string
		contextId: string
		orgId: string
		machineName: string
	},
) {
	try {
		const db = env.APP_DB
		const emailConfig = resolveTransactionalEmailConfig({ env })
		if (!db || !emailConfig) return
		const user = await db
			.prepare(
				`SELECT email FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(input.userId)
			.first<{ email: string }>()
		const slug = await loadOrgSlug(db, input.orgId)
		if (!user?.email || !slug) return
		const machinePath = orgResourcePath(
			slug,
			'execution-contexts',
			input.contextId,
		)
		const email = buildMachineNoticeEmail({
			appBaseUrl: emailConfig.appBaseUrl,
			kind: input.kind,
			machineName: input.machineName,
			machineUrl: withAccountHint(
				joinAppUrl({ env, path: machinePath }),
				input.userId,
			),
			settingsUrl: joinAppUrl({
				env,
				path: routes.accountNotifications.href(),
			}),
		})
		const sent = await sendGatedTransactionalEmail({
			db,
			notificationEnv: env,
			notificationUrl: withAccountHint(machinePath, input.userId),
			config: {
				accountId: env.CLOUDFLARE_ACCOUNT_ID,
				apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
				apiToken: env.CLOUDFLARE_API_TOKEN,
			},
			category: 'holdable',
			kind: emailKinds[input.kind],
			message: {
				to: user.email,
				from: emailConfig.fromEmail,
				subject: email.subject,
				html: email.html,
				text: email.text,
			},
		})
		if (!sent.ok && sent.error) {
			console.info('machine-notice-email-skipped', {
				kind: input.kind,
				reason: sent.error,
			})
		}
	} catch (error) {
		console.error('machine-notice-delivery-failed', error)
	}
}
