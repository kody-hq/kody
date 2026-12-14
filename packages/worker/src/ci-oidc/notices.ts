import { buildCiOidcTrustNoticeEmail } from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { joinAppUrl } from '#worker/app-base-url.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import {
	loadOrgOwnerRecipientEmails,
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'
import { routes } from '#universal/routes.ts'

export type CiOidcTrustNotice =
	| { kind: 'issuer_added'; label: string; issuerUrl: string }
	| {
			kind: 'rule_added' | 'rule_changed'
			profileName: string
			issuerLabel: string
			issuerUrl: string
			conditionSummary: string
	  }
	| {
			kind: 'issuer_keys_changed'
			label: string
			issuerUrl: string
			added: number
			removed: number
	  }

function noticeCopy(notice: CiOidcTrustNotice, ownerLabel: string) {
	switch (notice.kind) {
		case 'issuer_added':
			return {
				subject: `A custom CI issuer was added to ${ownerLabel}`,
				heading: 'A custom CI issuer was added',
				body: [
					`Custom issuer "${notice.label}" (${notice.issuerUrl}) can now be used in profile trust rules for ${ownerLabel}.`,
				],
			}
		case 'rule_added':
		case 'rule_changed':
			return {
				subject:
					notice.kind === 'rule_added'
						? `CI jobs can now act as profile "${notice.profileName}"`
						: `A CI trust rule on profile "${notice.profileName}" changed`,
				heading:
					notice.kind === 'rule_added'
						? 'A CI trust rule was added'
						: 'A CI trust rule changed',
				body: [
					`CI jobs from ${notice.issuerLabel} (${notice.issuerUrl}) that match ${notice.conditionSummary} can get short-lived tokens for profile "${notice.profileName}" in ${ownerLabel}.`,
				],
			}
		case 'issuer_keys_changed':
			return {
				subject: `CI issuer "${notice.label}" changed its signing keys`,
				heading: 'A CI issuer changed its signing keys',
				body: [
					`Issuer "${notice.label}" (${notice.issuerUrl}) now publishes a different key set: ${String(notice.added)} added, ${String(notice.removed)} removed. Issuers rotate keys routinely; pin keys on the issuer if you want Kody to refuse unexpected ones.`,
				],
			}
	}
}

/**
 * Email org owners about a CI OIDC trust change. Never throws: a failed
 * notice must not undo the change or fail an exchange.
 */
export async function notifyOwnersOfCiOidcTrust(input: {
	env: Env
	orgId: string
	notice: CiOidcTrustNotice
}): Promise<{ recipients: number; delivered: number }> {
	const result = { recipients: 0, delivered: 0 }
	try {
		const db = input.env.APP_DB
		const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
		if (!db || !emailConfig) return result
		const slug =
			(await loadOrgSlug(db, input.orgId)) ??
			(await loadOrgUsernameFallback(db, input.orgId))
		const ownerLabel = slug ? `@${slug}` : 'your account'
		const copy = noticeCopy(input.notice, ownerLabel)
		const email = buildCiOidcTrustNoticeEmail({
			appBaseUrl: emailConfig.appBaseUrl,
			ownerLabel,
			...copy,
			reviewUrl: joinAppUrl({
				env: input.env,
				path: slug
					? routes.orgProfiles.href({ orgSlug: slug })
					: '/account/profiles',
			}),
			supportUrl: joinAppUrl({ env: input.env, path: routes.support.href() }),
		})
		const recipients = await loadOrgOwnerRecipientEmails(db, input.orgId)
		result.recipients = recipients.length
		for (const recipient of recipients) {
			try {
				const sent = await sendGatedTransactionalEmail({
					db,
					notificationEnv: input.env,
					config: {
						accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
						apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
						apiToken: input.env.CLOUDFLARE_API_TOKEN,
					},
					category: 'essential',
					kind: 'ci_oidc_trust_notice',
					message: {
						to: recipient.email,
						from: emailConfig.fromEmail,
						subject: email.subject,
						html: email.html,
						text: email.text,
					},
				})
				if (sent.ok) result.delivered += 1
			} catch (error) {
				console.warn('ci-oidc-trust-notice-email-failed', {
					orgId: input.orgId,
					kind: input.notice.kind,
					error,
				})
			}
		}
	} catch (error) {
		console.warn('ci-oidc-trust-notice-failed', {
			orgId: input.orgId,
			kind: input.notice.kind,
			error,
		})
	}
	return result
}
