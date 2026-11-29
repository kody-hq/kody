import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import {
	buildCustomDomainActiveEmail,
	buildCustomDomainNeedsAttentionEmail,
} from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { joinAppUrl } from '#worker/app-base-url.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import {
	loadOrgOwnerRecipientEmails,
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'
import {
	describePackageAppCustomDomainStatus,
	isPackageAppCustomDomainFailedStatus,
} from '#universal/package-app-custom-domain-status.ts'
import { routes } from '#universal/routes.ts'
import type { PackageAppCustomHostnameRow } from '#worker/package-app-custom-hostnames/types.ts'

export type CustomHostnameStatusNoticeEvent = 'active' | 'needs_attention'

export type CustomHostnameStatusNoticeResult = {
	recipients: number
	delivered: number
}

const resolveOwner = Effect.fn(
	'package-app-custom-hostnames.status-notice.resolveOwner',
)(function* (db: D1Database, row: PackageAppCustomHostnameRow) {
	if (row.orgId) return { ownerId: row.orgId, kodyId: null }
	if (!row.packageId) return null
	const packageId = row.packageId
	const saved = yield* d1('custom-hostnames.resolve-owner', () =>
		db
			.prepare(
				`SELECT user_id, kody_id FROM saved_packages WHERE id = ? AND deleted_at IS NULL`,
			)
			.bind(packageId)
			.first<{ user_id: string; kody_id: string }>(),
	)
	if (!saved) return null
	return { ownerId: saved.user_id, kodyId: saved.kody_id }
})

/**
 * Email the owners of the package (app binding) or organization (org
 * binding) when Kody's own re-check finds a custom hostname active, or gives
 * up on one that never went active. Never throws: a failed notice must not
 * fail the sync or the reconcile tick.
 */
export const notifyOwnersOfCustomHostnameStatus = Effect.fn(
	'package-app-custom-hostnames.status-notice.notifyOwnersOfCustomHostnameStatus',
)(function* (input: {
	env: Env
	row: PackageAppCustomHostnameRow
	event: CustomHostnameStatusNoticeEvent
}) {
	const result: CustomHostnameStatusNoticeResult = {
		recipients: 0,
		delivered: 0,
	}
	console.info('package-app-custom-hostname-status-notice', {
		id: input.row.id,
		event: input.event,
	})
	yield* Effect.gen(function* () {
		const db = input.env.APP_DB
		const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
		if (!db || !emailConfig) return
		const owner = yield* resolveOwner(db, input.row)
		if (!owner) return
		const slug =
			(yield* legacy('orgs.loadOrgSlug', () =>
				loadOrgSlug(db, owner.ownerId),
			)) ??
			(yield* legacy('orgs.loadOrgUsernameFallback', () =>
				loadOrgUsernameFallback(db, owner.ownerId),
			))
		const manageUrl = slug
			? owner.kodyId
				? joinAppUrl({
						env: input.env,
						path: routes.communityPackageSettings.href({
							username: slug,
							kodyId: owner.kodyId,
						}),
					})
				: joinAppUrl({
						env: input.env,
						path: routes.orgSettings.href({ orgSlug: slug }),
					})
			: joinAppUrl({ env: input.env, path: '/account' })
		const email =
			input.event === 'active'
				? buildCustomDomainActiveEmail({
						appBaseUrl: emailConfig.appBaseUrl,
						hostname: input.row.hostname,
						servesLabel: owner.kodyId
							? `the app ${owner.kodyId}`
							: 'your organization’s private apps',
						openUrl:
							input.row.bindingKind === 'app'
								? `https://${input.row.hostname}/`
								: manageUrl,
						openLabel:
							input.row.bindingKind === 'app'
								? 'Open the app'
								: 'Review custom domains',
					})
				: buildCustomDomainNeedsAttentionEmail({
						appBaseUrl: emailConfig.appBaseUrl,
						hostname: input.row.hostname,
						reason:
							describePackageAppCustomDomainStatus(input.row).reason ??
							'The hostname is not active yet.',
						cause: isPackageAppCustomDomainFailedStatus(input.row)
							? 'failed'
							: 'timed_out',
						manageUrl,
						docsUrl: joinAppUrl({
							env: input.env,
							path: '/docs/package-app-custom-domains',
						}),
					})
		const recipients = yield* legacy('orgs.loadOrgOwnerRecipientEmails', () =>
			loadOrgOwnerRecipientEmails(db, owner.ownerId),
		)
		result.recipients = recipients.length
		for (const recipient of recipients) {
			yield* Effect.gen(function* () {
				const sent = yield* legacy('email.sendGatedTransactionalEmail', () =>
					sendGatedTransactionalEmail({
						db,
						config: {
							accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
							apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
							apiToken: input.env.CLOUDFLARE_API_TOKEN,
						},
						category: 'holdable',
						kind: 'custom_domain_status',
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
					console.warn('package-app-custom-hostname-notice-skipped', {
						id: input.row.id,
						reason: sent.error ?? 'unconfigured',
					})
				}
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn('package-app-custom-hostname-notice-failed', {
							id: input.row.id,
							error,
						})
					}),
				),
			)
		}
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('package-app-custom-hostname-notice-failed', {
					id: input.row.id,
					error,
				})
			}),
		),
	)
	return result
})
