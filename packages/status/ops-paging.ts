import {
	loadVapidKeys,
	sendWebPush,
	type WebPushSubscriptionKeys,
} from '@kody-internal/shared/web-push.ts'
import { sendAlertEmail } from './alert-email.ts'
import { composeStatusEmail } from './email-policy.ts'

export const opsChannels = ['email', 'discord', 'push'] as const
export type OpsChannel = (typeof opsChannels)[number]
export type OpsPage = {
	id: string
	openedPageId?: string
	kind: 'incident_opened' | 'incident_resolved' | 'incident_reminder' | 'sentry'
	title: string
	body: string
	emailBodyMarkdown?: string
	url: string
	severity: 'info' | 'warning' | 'critical'
}

export type OpsPagingEnv = {
	PRIMARY_ORIGIN: string
	ALERT_EMAIL_TO: string
	ALERT_EMAIL_FROM: string
	CLOUDFLARE_ACCOUNT_ID?: string
	CLOUDFLARE_API_TOKEN?: string
	CLOUDFLARE_API_BASE_URL?: string
	STATUS_OPS_DISCORD_BOT_TOKEN?: string
	STATUS_OPS_DISCORD_CHANNEL_ID?: string
	VAPID_PRIVATE_KEY?: string
	VAPID_SUBJECT?: string
}

export type DeliveryResult =
	| 'delivered'
	| 'partial'
	| 'unconfigured'
	| 'rejected'
	| 'retry'

export async function deliverOpsChannel(input: {
	channel: OpsChannel
	page: OpsPage
	env: OpsPagingEnv
	getSubscriptions: () => Array<WebPushSubscriptionKeys>
	removeSubscription: (endpoint: string) => void
	fetcher?: typeof fetch
}): Promise<DeliveryResult> {
	const { env, page } = input
	const fetcher = input.fetcher ?? fetch
	try {
		switch (input.channel) {
			case 'email': {
				const oldReminderFooter = `\n\nStatus page: ${page.url}`
				const body =
					page.kind === 'incident_reminder' &&
					page.body.endsWith(oldReminderFooter)
						? page.body.slice(0, -oldReminderFooter.length)
						: page.body
				const email = composeStatusEmail({
					subject: page.title,
					bodyMarkdown: page.emailBodyMarkdown ?? body,
					statusPageUrl: page.url,
					appBaseUrl: env.PRIMARY_ORIGIN,
					...(page.kind === 'sentry' ? { linkLabel: 'Open in Sentry' } : {}),
				})
				const result = await sendAlertEmail(
					{
						accountId: env.CLOUDFLARE_ACCOUNT_ID,
						apiToken: env.CLOUDFLARE_API_TOKEN,
						apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
						fetcher: (url, init) =>
							fetcher(url, {
								...init,
								redirect: 'manual',
								signal: AbortSignal.timeout(5_000),
							}),
					},
					{
						from: env.ALERT_EMAIL_FROM,
						to: env.ALERT_EMAIL_TO,
						...email,
					},
				)
				return result.delivered
					? 'delivered'
					: result.skipped
						? 'unconfigured'
						: 'retry'
			}
			case 'discord': {
				const token = env.STATUS_OPS_DISCORD_BOT_TOKEN?.trim()
				const channel = env.STATUS_OPS_DISCORD_CHANNEL_ID?.trim()
				if (!token || !channel || !/^\d{17,20}$/.test(channel))
					return 'unconfigured'
				const response = await fetcher(
					`https://discord.com/api/v10/channels/${channel}/messages`,
					{
						method: 'POST',
						redirect: 'manual',
						signal: AbortSignal.timeout(5_000),
						headers: {
							Authorization: `Bot ${token}`,
							'Content-Type': 'application/json',
						},
						body: JSON.stringify({
							content:
								`${page.title}\n${page.body.slice(0, 1100)}\n${page.url}`.slice(
									0,
									2000,
								),
							allowed_mentions: { parse: [] },
						}),
					},
				)
				void response.body?.cancel().catch(() => {})
				if (response.ok) return 'delivered'
				return response.status === 429 || response.status >= 500
					? 'retry'
					: 'rejected'
			}
			case 'push': {
				const subscriptions = input.getSubscriptions()
				const keys = await loadVapidKeys(env)
				if (!keys || !subscriptions.length) return 'unconfigured'
				const results = await Promise.allSettled(
					subscriptions.map(async (subscription) => {
						const result = await sendWebPush({
							subscription,
							keys,
							payload: {
								title: page.title,
								body: page.body,
								url: page.url,
								tag: page.id.slice(0, 96),
							},
							subject: env.VAPID_SUBJECT?.trim() || 'mailto:support@kody.codes',
							ttlSeconds: 15 * 60,
							urgency: page.severity === 'critical' ? 'high' : 'normal',
							fetchImpl: fetcher,
						})
						if (!result.ok && result.gone)
							input.removeSubscription(subscription.endpoint)
						return result
					}),
				)
				const delivered = results.filter(
					(entry) => entry.status === 'fulfilled' && entry.value.ok,
				).length
				if (delivered)
					return delivered === results.length ? 'delivered' : 'partial'
				return results.some(
					(entry) =>
						entry.status === 'rejected' ||
						(!entry.value.ok &&
							!entry.value.gone &&
							(entry.value.status === 429 || entry.value.status >= 500)),
				)
					? 'retry'
					: 'rejected'
			}
		}
	} catch {
		return 'retry'
	}
}
