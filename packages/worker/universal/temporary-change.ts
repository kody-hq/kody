/**
 * The optional expiration a person can put on a change that adds a host, a
 * package, or a fill placement part to a secret. Empty means the change stays
 * until someone removes it.
 */
import { z } from 'zod'

/** An ISO time, or nothing for a change that does not expire. */
export const temporaryExpiresAtSchema = z.string().max(64).nullable().optional()

export const temporaryChangeChoices = [
	{ value: 'none', label: 'Until I remove it', ms: null },
	{ value: '1h', label: 'For 1 hour', ms: 60 * 60 * 1000 },
	{ value: '1d', label: 'For 1 day', ms: 24 * 60 * 60 * 1000 },
	{ value: '7d', label: 'For 7 days', ms: 7 * 24 * 60 * 60 * 1000 },
	{ value: 'custom', label: 'Until a time I pick', ms: null },
] as const

export type TemporaryChangeChoice =
	(typeof temporaryChangeChoices)[number]['value']

export type TemporaryChangeDraft = {
	choice: TemporaryChangeChoice
	/** A `datetime-local` value, used by the `custom` choice. */
	customTime: string
}

export const noTemporaryChange: TemporaryChangeDraft = {
	choice: 'none',
	customTime: '',
}

/**
 * The expiration to send for `draft`, or null when the change does not
 * expire. Throws a message for the form when a custom time is missing or past.
 */
export function temporaryChangeExpiresAt(
	draft: TemporaryChangeDraft,
	now = Date.now(),
): string | null {
	if (draft.choice === 'none') return null
	if (draft.choice === 'custom') {
		const time = draft.customTime ? new Date(draft.customTime).getTime() : NaN
		if (!Number.isFinite(time)) {
			throw new Error('Pick the time this change expires.')
		}
		if (time <= now) {
			throw new Error('Pick an expiration in the future.')
		}
		return new Date(time).toISOString()
	}
	const choice = temporaryChangeChoices.find(
		(candidate) => candidate.value === draft.choice,
	)
	if (!choice?.ms) return null
	return new Date(now + choice.ms).toISOString()
}

/** A host, package, or placement part that expires, as pages show it. */
export type TemporaryGrantView = {
	dimension: 'placement' | 'host' | 'package'
	value: string
	expiresAt: string
}
