import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { firstPartyOrgIds } from '#worker/first-party-orgs.ts'
import { subscriptionDeliveryAccepted } from '#worker/package-invocations/subscription-envelope.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'

/**
 * Generic ops alert topic: each event carries the factory card to file. The
 * kody-ops org's `@kody-ops/kody-factory` (`subscriptions/on-ops-alert`) files one
 * card per `card.idempotencyKey`; no person or agent is woken here.
 */
export const opsAlertTopic = 'ops.alert'

export type OpsAlertCard = {
	/** `ops-alert-<alert>-<incident>` (factory create keys allow `[A-Za-z0-9_-]{8,80}`), one card per key. */
	idempotencyKey: string
	title: string
	/** Must start with `Ops alert:`; says the threshold, the current value, and the first thing to do. */
	body: string
	priority: 1 | 2
	labels: Array<string>
}

export type OpsAlertEvent = {
	event: typeof opsAlertTopic
	/** Stable alert family in `[a-z0-9_]`, such as `vectorize_accounts` or `app_db_storage`. */
	alert: string
	threshold: string
	current_value: string
	first_action: string
	details: Record<string, unknown>
	card: OpsAlertCard & { projectId: 'kody'; repoRef: 'kody-hq/kody' }
	observed_at: string
}

function opsAlertIdempotencyKey(alert: string, incident: string) {
	const slug = (value: string) =>
		value
			.toLowerCase()
			.replace(/[^a-z0-9_]+/g, '-')
			.replace(/^-+|-+$/g, '')
	return `ops-alert-${slug(alert)}-${slug(incident)}`.slice(0, 80)
}

export function buildOpsAlertEvent(input: {
	alert: string
	incident: string
	title: string
	threshold: string
	currentValue: string
	firstAction: string
	summary: string
	extraLines?: Array<string>
	details?: Record<string, unknown>
	priority?: 1 | 2
	now: Date
}): OpsAlertEvent {
	const body = [
		`Ops alert: ${input.summary}`,
		'',
		`Threshold: ${input.threshold}.`,
		`Current value: ${input.currentValue}.`,
		...(input.extraLines ?? []),
		'',
		`First thing to do: ${input.firstAction}`,
	].join('\n')
	return {
		event: opsAlertTopic,
		alert: input.alert,
		threshold: input.threshold,
		current_value: input.currentValue,
		first_action: input.firstAction,
		details: input.details ?? {},
		card: {
			projectId: 'kody',
			repoRef: 'kody-hq/kody',
			idempotencyKey: opsAlertIdempotencyKey(input.alert, input.incident),
			title: input.title,
			body,
			priority: input.priority ?? 1,
			labels: ['area:platform', 'observability', 'agent-ready'],
		},
		observed_at: input.now.toISOString(),
	}
}

type OpsAlertEnv = Pick<
	Env,
	'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'
> & {
	FIRST_PARTY_ORG_IDS?: string
}

/** Cooldown state per alert key, so a stable value does not file a card each scan. */
export async function readOpsAlertCooldown(
	env: Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
	key: string,
): Promise<number | null> {
	const raw = await env.BUNDLE_ARTIFACTS_KV?.get(`ops-alert:v1:${key}`)
	const value = raw ? Number(raw) : Number.NaN
	return Number.isFinite(value) ? value : null
}

/**
 * Fan an ops alert to admin packages and the first-party orgs. Returns
 * whether a handler accepted it; the cooldown starts only on delivery.
 */
export async function dispatchOpsAlert(input: {
	env: OpsAlertEnv
	event: OpsAlertEvent
	/** Cooldown key; null skips the cooldown (each event is its own incident). */
	cooldown: { key: string; seconds: number } | null
	source: string
}): Promise<'notified' | 'notify_failed'> {
	let delivered = false
	try {
		const responses = await dispatchAdminPackageSubscriptionEvent({
			env: input.env,
			baseUrl: getAppBaseUrl({ env: input.env }),
			topic: opsAlertTopic,
			getParams: () => input.event as unknown as Record<string, unknown>,
			source: input.source,
			buildIdempotencyKey: (savedPackage) =>
				`${input.event.card.idempotencyKey}:${input.event.observed_at}:${savedPackage.id}`,
			actorTokenId: `internal:${input.source}`,
			additionalOwnerIds: firstPartyOrgIds(input.env),
		})
		delivered = responses.some(subscriptionDeliveryAccepted)
	} catch (error) {
		console.warn('ops-alert-notification-failed', input.event.alert, error)
		return 'notify_failed'
	}
	if (!delivered) {
		console.warn(
			'ops-alert-notification-failed: no subscribed handler accepted the event',
			input.event.alert,
		)
		return 'notify_failed'
	}
	if (input.cooldown) {
		await input.env.BUNDLE_ARTIFACTS_KV?.put(
			`ops-alert:v1:${input.cooldown.key}`,
			String(Date.parse(input.event.observed_at)),
			{ expirationTtl: input.cooldown.seconds },
		)
	}
	return 'notified'
}
