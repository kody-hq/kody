import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { buildJobAutoDisabledEmail } from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { joinAppUrl } from '#worker/app-base-url.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import {
	loadOrgOwnerRecipientEmails,
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'
import { routes } from '#universal/routes.ts'

export type JobAutoDisabledNoticeResult = {
	recipients: number
	delivered: number
}

/**
 * Kody turned a recurring job off on its own (it could not compute the next
 * run). Log the reason and email the org owners, since nobody on the account
 * made the change and the job stays off until they act. Never throws: a
 * failed notice must not undo or retry the scheduler transition.
 */
export const notifyOwnersOfJobAutoDisabled = Effect.fn(
	'job-auto-disabled-notice.notifyOwnersOfJobAutoDisabled',
)(function* (input: {
	env: Env
	ownerId: string
	jobId: string
	jobName: string
	reason: string
}): Effect.fn.Return<JobAutoDisabledNoticeResult, unknown> {
	console.warn('job-auto-disabled', {
		ownerId: input.ownerId,
		jobId: input.jobId,
		reason: input.reason,
	})
	const result: JobAutoDisabledNoticeResult = { recipients: 0, delivered: 0 }
	{
		const attempt1 = yield* Effect.exit(
			Effect.gen(function* () {
				const db = input.env.APP_DB
				const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
				if (!db || !emailConfig)
					return { kind: 'return' as const, value: result }
				const slug =
					(yield* legacy(
						'job-auto-disabled-notice.notifyOwnersOfJobAutoDisabled.loadOrgSlug',
						() => loadOrgSlug(db, input.ownerId),
					)) ??
					(yield* legacy(
						'job-auto-disabled-notice.notifyOwnersOfJobAutoDisabled.loadOrgUsernameFallback',
						() => loadOrgUsernameFallback(db, input.ownerId),
					))
				const jobsPath = slug ? `/@${slug}/-/jobs` : '/account/jobs'
				const email = buildJobAutoDisabledEmail({
					appBaseUrl: emailConfig.appBaseUrl,
					jobsUrl: joinAppUrl({ env: input.env, path: jobsPath }),
					supportUrl: joinAppUrl({
						env: input.env,
						path: routes.support.href(),
					}),
					ownerLabel: slug ? `@${slug}` : 'your account',
					jobName: input.jobName,
					reason: input.reason,
				})
				const recipients = yield* legacy(
					'job-auto-disabled-notice.notifyOwnersOfJobAutoDisabled.loadOrgOwnerRecipientEmails',
					() => loadOrgOwnerRecipientEmails(db, input.ownerId),
				)
				result.recipients = recipients.length
				for (const recipient of recipients) {
					{
						const attempt2 = yield* Effect.exit(
							Effect.gen(function* () {
								const sent = yield* legacy(
									'job-auto-disabled-notice.notifyOwnersOfJobAutoDisabled.sendGatedTransactionalEmail',
									() =>
										sendGatedTransactionalEmail({
											db,
											config: {
												accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
												apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
												apiToken: input.env.CLOUDFLARE_API_TOKEN,
											},
											category: 'holdable',
											kind: 'job_auto_disabled',
											message: {
												to: recipient.email,
												from: emailConfig.fromEmail,
												subject: email.subject,
												html: email.html,
												text: email.text,
											},
										}),
								)
								if (sent.ok) result.delivered += 1
								else {
									console.warn('job-auto-disabled-email-skipped', {
										ownerId: input.ownerId,
										jobId: input.jobId,
										reason: sent.error ?? 'unconfigured',
									})
								}
							}),
						)
						if (Exit.isFailure(attempt2)) {
							const error = Cause.squash(attempt2.cause)

							console.warn('job-auto-disabled-email-failed', {
								ownerId: input.ownerId,
								jobId: input.jobId,
								error,
							})
						}
					}
				}
			}),
		)
		if (Exit.isFailure(attempt1)) {
			const error = Cause.squash(attempt1.cause)

			console.warn('job-auto-disabled-notice-failed', {
				ownerId: input.ownerId,
				jobId: input.jobId,
				error,
			})
		} else {
			if (attempt1.value?.kind === 'return') {
				return attempt1.value.value
			}
		}
	}
	return result
})
