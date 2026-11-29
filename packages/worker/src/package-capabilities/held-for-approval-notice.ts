import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { buildPublishHeldForApprovalEmail } from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import {
	loadOrgOwnerRecipientEmails,
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { buildPackageCapabilityApprovalUrl } from './capability-approval-url.ts'
import { loadHeldForApproval } from './held-for-approval.ts'

export type HeldPublishNoticeResult = {
	recipients: number
	delivered: number
}

/**
 * A publish of an internet-visible app was just held for capability
 * approval. Email the owners of the account that owns the package: whoever
 * caused the publish (an agent, a member, or an automatic republish) may not
 * be someone who can approve it. The Waiting page lists the same package
 * until it is approved. Never throws: a failed notice must not fail or retry
 * the serving update.
 */
export const notifyOwnersOfHeldPublish = Effect.fn(
	'package-capabilities.held-for-approval-notice.notifyOwnersOfHeldPublish',
)(function* (input: { env: Env; ownerUserId: string; packageId: string }) {
	const result: HeldPublishNoticeResult = { recipients: 0, delivered: 0 }
	yield* Effect.gen(function* () {
		const db = input.env.APP_DB
		const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
		if (!db || !emailConfig) return
		const [held, savedPackage] = yield* Effect.all(
			[
				loadHeldForApproval(input),
				legacy('package-registry.getSavedPackageById', () =>
					getSavedPackageById(db, {
						userId: input.ownerUserId,
						packageId: input.packageId,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		if (!held || !savedPackage) return
		const slug =
			(yield* legacy('owner-emails.loadOrgSlug', () =>
				loadOrgSlug(db, input.ownerUserId),
			)) ??
			(yield* legacy('owner-emails.loadOrgUsernameFallback', () =>
				loadOrgUsernameFallback(db, input.ownerUserId),
			))
		if (!slug) return
		const email = buildPublishHeldForApprovalEmail({
			appBaseUrl: emailConfig.appBaseUrl,
			packageName: savedPackage.name,
			servingCommit: held.servingCommit,
			heldCommit: held.heldCommit,
			approvalUrl: buildPackageCapabilityApprovalUrl({
				baseUrl: getAppBaseUrl({ env: input.env }),
				username: slug,
				kodyId: savedPackage.kodyId,
			}),
		})
		const recipients = yield* legacy(
			'owner-emails.loadOrgOwnerRecipientEmails',
			() => loadOrgOwnerRecipientEmails(db, input.ownerUserId),
		)
		result.recipients = recipients.length
		for (const recipient of recipients) {
			yield* legacy('email.sendGatedTransactionalEmail', () =>
				sendGatedTransactionalEmail({
					db,
					config: {
						accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
						apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
						apiToken: input.env.CLOUDFLARE_API_TOKEN,
					},
					category: 'holdable',
					kind: 'publish_held_for_approval',
					message: {
						to: recipient.email,
						from: emailConfig.fromEmail,
						subject: email.subject,
						html: email.html,
						text: email.text,
					},
				}),
			).pipe(
				Effect.tap((sent) =>
					Effect.sync(() => {
						if (sent.ok) result.delivered += 1
						else {
							console.warn('publish-held-email-skipped', {
								packageId: input.packageId,
								reason: sent.error ?? 'unconfigured',
							})
						}
					}),
				),
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn('publish-held-email-failed', {
							packageId: input.packageId,
							error,
						})
					}),
				),
			)
		}
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('publish-held-notice-failed', {
					packageId: input.packageId,
					error,
				})
			}),
		),
	)
	return result
})
