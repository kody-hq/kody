import { z } from 'zod'
import type { OidcIssuerPreset } from './issuers.ts'

/**
 * Trust rule claim conditions. Every condition must match. Claim values are
 * compared as strings (numbers and booleans are stringified), so a numeric
 * GitHub `repository_id` matches `"123"`. `glob` allows `*` for any run of
 * characters and never counts as the identity condition.
 */

const maxTrustRuleConditions = 20
const maxConditionValues = 50

/** Claims the exchange checks itself, so a rule cannot condition on them. */
const reservedClaims = new Set(['iss', 'aud', 'exp', 'iat', 'nbf', 'jti'])

const claimNameSchema = z
	.string()
	.trim()
	.min(1)
	.max(100)
	.regex(
		/^[A-Za-z0-9_.:/-]+$/,
		'Claim names use letters, digits, and _ . : / - only.',
	)

const claimValueSchema = z.string().min(1).max(500)

const trustConditionSchema = z.discriminatedUnion('op', [
	z.object({
		claim: claimNameSchema,
		op: z.literal('equals'),
		value: claimValueSchema,
	}),
	z.object({
		claim: claimNameSchema,
		op: z.literal('one_of'),
		values: z.array(claimValueSchema).min(1).max(maxConditionValues),
	}),
	z.object({
		claim: claimNameSchema,
		op: z.literal('glob'),
		value: claimValueSchema,
	}),
])

export type TrustCondition = z.infer<typeof trustConditionSchema>

export const trustConditionsSchema = z
	.array(trustConditionSchema)
	.min(1)
	.max(maxTrustRuleConditions)

export type TrustConditionProblem = { message: string }

/**
 * Null when the conditions are usable for this preset: no reserved claims and
 * at least one exact identity condition beyond the issuer.
 */
export function checkTrustConditions(
	conditions: ReadonlyArray<TrustCondition>,
	preset: OidcIssuerPreset,
): TrustConditionProblem | null {
	for (const condition of conditions) {
		if (reservedClaims.has(condition.claim)) {
			return {
				message: `Kody checks "${condition.claim}" itself, so a rule cannot condition on it.`,
			}
		}
	}
	const hasIdentity = conditions.some(
		(condition) =>
			condition.op !== 'glob' &&
			preset.identityClaims.includes(condition.claim),
	)
	if (!hasIdentity) {
		return {
			message: `A rule needs an exact condition on an identity claim (${preset.identityClaims.join(', ')}), not only the issuer. ${preset.label} rules should match numeric ids rather than names.`,
		}
	}
	return null
}

/** The first condition that does not match, or null when all match. */
export function firstUnmatchedCondition(
	conditions: ReadonlyArray<TrustCondition>,
	claims: Record<string, unknown>,
): TrustCondition | null {
	for (const condition of conditions) {
		const actual = claimString(claims[condition.claim])
		if (actual === null) return condition
		if (condition.op === 'equals' && actual !== condition.value) {
			return condition
		}
		if (condition.op === 'one_of' && !condition.values.includes(actual)) {
			return condition
		}
		if (condition.op === 'glob' && !globMatches(condition.value, actual)) {
			return condition
		}
	}
	return null
}

function claimString(value: unknown): string | null {
	if (typeof value === 'string') return value
	if (typeof value === 'number' && Number.isFinite(value)) return String(value)
	if (typeof value === 'boolean') return String(value)
	return null
}

function globMatches(pattern: string, value: string) {
	const parts = pattern.split('*')
	if (parts.length === 1) return pattern === value
	const first = parts[0] ?? ''
	const last = parts.at(-1) ?? ''
	if (!value.startsWith(first)) return false
	let cursor = first.length
	for (const middle of parts.slice(1, -1)) {
		const found = value.indexOf(middle, cursor)
		if (found === -1) return false
		cursor = found + middle.length
	}
	return value.length - cursor >= last.length && value.endsWith(last)
}
