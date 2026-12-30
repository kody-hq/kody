import type { PackageInvocationStoredResponse } from './repo.ts'

export const packageSubscriptionDispatchCapabilityName =
	'packageSubscriptionDispatch'

export const syntheticPackageSubscriptionSource = 'synthetic'

export const internalSyntheticSubscriptionTokenId =
	'internal:synthetic-subscriptions'

const syntheticSubscriptionDispatchBrand = Symbol(
	'synthetic-subscription-dispatch',
)

export type TrustedSyntheticSubscriptionDispatch = {
	readonly [syntheticSubscriptionDispatchBrand]: true
}

export const trustedSyntheticSubscriptionDispatch: TrustedSyntheticSubscriptionDispatch =
	Object.freeze({
		[syntheticSubscriptionDispatchBrand]: true,
	})

export function isTrustedSyntheticSubscriptionDispatch(
	value: TrustedSyntheticSubscriptionDispatch | undefined,
) {
	return value === trustedSyntheticSubscriptionDispatch
}

const untrustedSubscriptionEnvelopeFields = ['synthetic', 'replay_of'] as const

/**
 * Remove caller-controlled trust markers from subscription handler envelopes.
 * Real dispatch paths must strip these so handlers cannot be tricked into
 * treating forged events as platform-synthetic or replayed.
 */
export function stripUntrustedSubscriptionEnvelopeFields<
	T extends Record<string, unknown> | undefined,
>(params: T): T {
	if (!params) return params
	const stripped = { ...params }
	for (const field of untrustedSubscriptionEnvelopeFields) {
		delete stripped[field]
	}
	return stripped as T
}

export function buildPackageSubscriptionNotFoundMessage(input: {
	kodyId: string
	topic: string
}) {
	return `Package "${input.kodyId}" does not declare subscription "${input.topic}" in package.json#kody.subscriptions. Inspect handlers with packageSubscriptionsList, or smoke-test the handler from interactive MCP with ${packageSubscriptionDispatchCapabilityName} once a handler is declared.`
}

/**
 * Fresh idempotency key for platform-synthetic subscription smoke tests.
 * Each call gets a new key so repeated dispatches exercise real side effects
 * instead of replaying a prior ledger row.
 */
export function buildFreshSyntheticSubscriptionIdempotencyKey() {
	return `synthetic:${crypto.randomUUID()}`
}

export function buildSubscriptionInvocationRunMetadata(input: {
	exportName: string
	isSubscription: boolean
	source: string | null
	topic: string | null
	params?: Record<string, unknown>
}) {
	const metadata: Record<string, unknown> = {
		exportName: input.exportName,
		source: input.source,
		topic: input.topic,
	}
	if (
		input.isSubscription &&
		input.source === syntheticPackageSubscriptionSource
	) {
		metadata.synthetic = true
		const replayOf = input.params?.['replay_of']
		if (typeof replayOf === 'string' && replayOf.trim().length > 0) {
			metadata.replay_of = replayOf.trim()
		}
	}
	return metadata
}

/** A declared subscription with no live enablement ran no handler. */
export function subscriptionRanNoHandler(response: {
	status: number
	body: unknown
}) {
	if (response.status !== 202) return false
	const body = response.body as { skipped?: { reason?: unknown } } | null
	return body?.skipped?.reason === 'no_enablement_on'
}

/** Only the router knows whether a run was queued. The handler owns result. */
export function subscriptionQueued(response: PackageInvocationStoredResponse) {
	const attempts = response.executionContext?.attempts
	return Array.isArray(attempts) && attempts.at(-1)?.outcome === 'queued'
}

export function subscriptionDeliveryAccepted(
	response: PackageInvocationStoredResponse | null,
) {
	return (
		response !== null &&
		response.status >= 200 &&
		response.status < 400 &&
		!subscriptionRanNoHandler(response) &&
		!subscriptionQueued(response)
	)
}
