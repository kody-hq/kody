import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'

export const vectorNamespaceLimitAlert = 'vectorize_namespace_limit'
export const vectorNamespaceLimitPerIndex = 50_000
export const vectorNamespaceLimitCooldownSeconds = 6 * 60 * 60

/**
 * Cloudflare rejects an upsert that would add a namespace past the per-index
 * cap. Match the wording rather than a numeric code so a renumbered error
 * still alerts.
 */
export function isVectorNamespaceLimitError(error: unknown) {
	const message = getErrorMessage(error)
	return (
		/namespace/i.test(message) &&
		/limit|exceed|maximum|too many|quota/i.test(message)
	)
}

/**
 * Called by the resolver when an upsert throws. A namespace-limit failure
 * files one `ops.alert` card per UTC day (cooled down for 6 hours); every
 * other failure is the caller's to handle. Never throws: the caller rethrows
 * the original upsert error.
 */
export async function reportVectorUpsertFailure(input: {
	env: Env
	error: unknown
	layout: string
	now?: Date
}): Promise<void> {
	if (!isVectorNamespaceLimitError(input.error)) return
	const message = getErrorMessage(input.error)
	console.error('vectorize-namespace-limit-upsert-failed', {
		layout: input.layout,
		error: message,
	})
	try {
		const now = input.now ?? new Date()
		const last = await readOpsAlertCooldown(
			input.env,
			vectorNamespaceLimitAlert,
		)
		if (
			last !== null &&
			now.getTime() - last < vectorNamespaceLimitCooldownSeconds * 1000
		) {
			return
		}
		const event = buildOpsAlertEvent({
			alert: vectorNamespaceLimitAlert,
			incident: now.toISOString().slice(0, 10),
			title: 'Vectorize upsert failed on the namespace limit',
			summary:
				'a Vectorize upsert failed with a namespace-limit error, so new accounts or reindexed vectors are not searchable.',
			threshold: `${vectorNamespaceLimitPerIndex.toLocaleString('en-US')} namespaces per index (Cloudflare limit)`,
			currentValue: `upsert rejected with "${message.slice(0, 200)}" (index layout ${input.layout})`,
			firstAction:
				input.layout === 'split'
					? 'Check which split index is full in the Cloudflare dashboard, then raise the split count per the runbook in docs/contributing/decisions/0047-vectorize-per-user-namespaces-until-5k-users.md.'
					: 'Switch CAPABILITY_VECTOR_INDEX_LAYOUT to backfill and follow the switch-on runbook in docs/contributing/decisions/0047-vectorize-per-user-namespaces-until-5k-users.md.',
			details: { layout: input.layout, error: message.slice(0, 500) },
			priority: 1,
			now,
		})
		await dispatchOpsAlert({
			env: input.env,
			event,
			cooldown: {
				key: vectorNamespaceLimitAlert,
				seconds: vectorNamespaceLimitCooldownSeconds,
			},
			source: 'vectorize-namespace-limit-alert',
		})
	} catch (error) {
		console.error('vectorize-namespace-limit-alert-failed', error)
	}
}
