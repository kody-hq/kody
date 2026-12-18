import { z } from 'zod'
import {
	isHtmlAuthFailureResponse,
	matchesJsonAuthFailureRule,
	type AuthFailureDetectionRule,
	type JsonAuthFailureRule,
} from './auth-failure-detection-match.ts'

export {
	isHtmlAuthFailureResponse,
	matchesJsonAuthFailureRule,
	type AuthFailureDetectionRule,
}

const MAX_JSON_EQUALS_ENTRIES = 10
const MAX_JSON_KEY_LENGTH = 64
const MAX_JSON_VALUE_LENGTH = 128
const MAX_JSON_VALUES_COUNT = 20
const MAX_HTML_RESPONSE_HOSTS = 10
const MAX_HOST_LENGTH = 253

const DISALLOWED_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isSafeJsonKey(raw: string): boolean {
	const key = raw.trim()
	return (
		key.length > 0 &&
		key.length <= MAX_JSON_KEY_LENGTH &&
		!DISALLOWED_JSON_KEYS.has(key)
	)
}

function isValidExactHostname(raw: string): boolean {
	const host = raw.trim().toLowerCase()
	if (!host || host.length > MAX_HOST_LENGTH) return false
	for (const forbidden of [
		'/',
		'?',
		'#',
		':',
		'@',
		'*',
		' ',
		'\t',
		'\r',
		'\n',
	]) {
		if (host.includes(forbidden)) return false
	}
	try {
		return new URL(`https://${host}`).hostname === host
	} catch {
		return false
	}
}

const jsonKeySchema = z
	.string()
	.min(1)
	.max(MAX_JSON_KEY_LENGTH)
	.refine(isSafeJsonKey, {
		message: 'JSON key must be a non-empty safe property name.',
	})

const jsonAuthFailureScalarSchema = z.union([
	z.string().max(MAX_JSON_VALUE_LENGTH),
	z.number().refine(Number.isFinite, {
		message: 'JSON equals number must be finite.',
	}),
	z.boolean(),
	z.null(),
])

const jsonAuthFailureRuleSchema = z
	.object({
		equals: z.record(jsonKeySchema, jsonAuthFailureScalarSchema).optional(),
		field: jsonKeySchema.optional(),
		values: z
			.array(z.string().min(1).max(MAX_JSON_VALUE_LENGTH))
			.max(MAX_JSON_VALUES_COUNT)
			.optional(),
	})
	.strict()
	.superRefine((rule, ctx) => {
		const equalsEntries = rule.equals ? Object.entries(rule.equals) : []
		if (equalsEntries.length > MAX_JSON_EQUALS_ENTRIES) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['equals'],
				message: `authFailureDetection.json.equals supports at most ${MAX_JSON_EQUALS_ENTRIES} entries.`,
			})
		}
		const hasField = rule.field !== undefined
		const hasValues = rule.values !== undefined
		if (hasField && (!hasValues || (rule.values?.length ?? 0) === 0)) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['values'],
				message:
					'authFailureDetection.json.values must be a non-empty list when field is set.',
			})
		}
		if (hasValues && !hasField) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['field'],
				message:
					'authFailureDetection.json.field is required when values is set.',
			})
		}
		if (hasValues && (rule.values?.length ?? 0) === 0) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['values'],
				message: 'authFailureDetection.json.values must not be empty.',
			})
		}
		const hasFieldValues = hasField && (rule.values?.length ?? 0) > 0
		if (equalsEntries.length === 0 && !hasFieldValues) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					'authFailureDetection.json must specify equals or field and values.',
			})
		}
	})

const htmlResponseHostSchema = z
	.string()
	.min(1)
	.max(MAX_HOST_LENGTH)
	.refine(isValidExactHostname, {
		message: 'HTML response host must be a valid exact hostname.',
	})

export const authFailureDetectionRuleSchema = z
	.object({
		json: jsonAuthFailureRuleSchema.optional(),
		htmlResponseHosts: z
			.array(htmlResponseHostSchema)
			.max(MAX_HTML_RESPONSE_HOSTS)
			.optional(),
	})
	.strict()
	.superRefine((rule, ctx) => {
		const hasJson = rule.json !== undefined
		const hasHtmlHosts = (rule.htmlResponseHosts?.length ?? 0) > 0
		if (!hasJson && !hasHtmlHosts) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					'authFailureDetection must specify json or at least one htmlResponseHosts entry.',
			})
		}
	})

export function normalizeAuthFailureDetectionRule(
	rule: AuthFailureDetectionRule | null | undefined,
): AuthFailureDetectionRule | null {
	if (!rule) return null
	let normalizedJson: JsonAuthFailureRule | undefined
	if (rule.json) {
		const equalsEntries = Object.entries(rule.json.equals ?? {})
			.map(([key, value]) => [key.trim(), value] as const)
			.filter(([key]) => key.length > 0 && !DISALLOWED_JSON_KEYS.has(key))
			.sort(([left], [right]) => left.localeCompare(right))
		const equals =
			equalsEntries.length > 0 ? Object.fromEntries(equalsEntries) : undefined
		const field = rule.json.field?.trim() || undefined
		const values =
			field && rule.json.values
				? Array.from(
						new Set(rule.json.values.filter((value) => value.length > 0)),
					).sort((left, right) => left.localeCompare(right))
				: undefined
		if (equals || (field && values && values.length > 0)) {
			normalizedJson = {
				...(equals ? { equals } : {}),
				...(field && values && values.length > 0 ? { field, values } : {}),
			}
		}
	}
	const htmlResponseHosts = rule.htmlResponseHosts
		? Array.from(
				new Set(
					rule.htmlResponseHosts
						.map((host) => host.trim().toLowerCase())
						.filter((host) => isValidExactHostname(host)),
				),
			).sort((left, right) => left.localeCompare(right))
		: []
	if (!normalizedJson && htmlResponseHosts.length === 0) return null
	return {
		...(normalizedJson ? { json: normalizedJson } : {}),
		...(htmlResponseHosts.length > 0 ? { htmlResponseHosts } : {}),
	}
}

export function parseAuthFailureDetectionJson(
	raw: string | null | undefined,
): AuthFailureDetectionRule | null {
	if (!raw) return null
	try {
		const parsed: unknown = JSON.parse(raw)
		const validated = authFailureDetectionRuleSchema.safeParse(parsed)
		if (!validated.success) return null
		return normalizeAuthFailureDetectionRule(validated.data)
	} catch {
		return null
	}
}

export function serializeAuthFailureDetectionRule(
	rule: AuthFailureDetectionRule | null | undefined,
): string | null {
	const normalized = normalizeAuthFailureDetectionRule(rule)
	return normalized ? JSON.stringify(normalized) : null
}
