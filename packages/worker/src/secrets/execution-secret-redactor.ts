import {
	apiTokenPrefix,
	redactApiTokens,
	redactKodyCredentials,
} from '@kody-internal/shared/api-token-format.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import {
	minSubstringRedactionDistinctCharacters,
	minSubstringRedactionLength,
	redactFormsInText,
	type RedactionForm,
	redactionForm,
} from './secret-text-redaction.ts'

export const redactedSecretText = '[REDACTED SECRET]'

function base64Encode(value: string) {
	let binary = ''
	for (const byte of new TextEncoder().encode(value)) {
		binary += String.fromCharCode(byte)
	}
	return btoa(binary)
}

/** `value` plus its URL-encoded and base64 forms, for tracking. */
export function secretValueForms(value: string) {
	if (value.length === 0) return []
	// JSON permits lone surrogates. Keep the exact input and also cover the
	// replacement character that UTF-8 encoders use for those code units.
	// Unicode mode leaves valid surrogate pairs intact.
	const unicode = value.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
	return [
		...new Set([
			value,
			unicode,
			encodeURIComponent(unicode),
			base64Encode(unicode),
		]),
	]
}

export function trackSecretValueForms(
	track: ((value: string) => void) | undefined,
	value: unknown,
) {
	if (!track || typeof value !== 'string') return
	for (const form of secretValueForms(value)) track(form)
}

export type ExecutionSecretRedactor = {
	track(value: string): void
	/** Errors are never parsed, so every value is redacted wherever it appears. */
	redactErrorMessage(value: string): string
	/** A log line: weak values are redacted only where they stand alone. */
	redactLogMessage(value: string): string
	/** Returned data: weak values are redacted only where they stand alone. */
	redactUnknown(value: unknown): unknown
	/**
	 * {@link weakSecretRedactionNote} once a weak value was left in place
	 * inside a longer value of the output redacted so far, else null.
	 */
	weakRedactionNote(): string | null
}

/** Run log line written when a weak value was only redacted standalone. */
export const weakSecretRedactionNote = `[warn] A secret used in this run is shorter than ${minSubstringRedactionLength} characters or has fewer than ${minSubstringRedactionDistinctCharacters} distinct characters, so it was redacted from the run output only where it stands alone (a whole value or word; in JSON text, only inside a string), not inside longer values such as ids, numbers, or timestamps. Use a longer, random secret for full redaction.`

type RedactionMode = 'standalone-weak' | 'everywhere'

type TrackedSecrets = {
	values: ReadonlySet<string>
	forms(mode: RedactionMode): ReadonlyArray<RedactionForm>
	noteStandaloneSkip(): void
}

export function createExecutionSecretRedactor(): ExecutionSecretRedactor {
	const secretValues = new Set<string>()
	const formsByMode = new Map<RedactionMode, Array<RedactionForm>>()
	let weakValueLeftInPlace = false
	const tracked: TrackedSecrets = {
		values: secretValues,
		forms(mode) {
			let forms = formsByMode.get(mode)
			if (!forms) {
				forms = [...secretValues]
					.sort((left, right) => right.length - left.length)
					.map((value) =>
						mode === 'everywhere'
							? redactionForm(value, false)
							: redactionForm(value),
					)
				formsByMode.set(mode, forms)
			}
			return forms
		},
		noteStandaloneSkip() {
			weakValueLeftInPlace = true
		},
	}
	return {
		track(value: string) {
			if (value.length > 0 && !secretValues.has(value)) {
				secretValues.add(value)
				formsByMode.clear()
			}
		},
		redactErrorMessage(value: string) {
			return redactKodyCredentials(
				redactSecretValuesInString(value, tracked, 'everywhere'),
			)
		},
		redactLogMessage(value: string) {
			return redactKodyCredentials(
				redactSecretValuesInString(value, tracked, 'standalone-weak'),
			)
		},
		redactUnknown(value: unknown) {
			if (secretValues.size === 0 && !mayContainApiToken(value)) return value
			return redactUnknownSecretValues(value, tracked)
		},
		weakRedactionNote() {
			return weakValueLeftInPlace ? weakSecretRedactionNote : null
		},
	}
}

function redactUnknownSecretValues(
	value: unknown,
	tracked: TrackedSecrets,
	seen = new WeakMap<object, unknown>(),
): unknown {
	if (typeof value === 'string') {
		return redactSecretValuesInString(value, tracked, 'standalone-weak')
	}
	if (value instanceof Error) {
		const existing = seen.get(value)
		if (existing) return existing
		const next = new Error(
			redactSecretValuesInString(value.message, tracked, 'everywhere'),
			value.cause !== undefined ? { cause: undefined } : undefined,
		)
		seen.set(value, next)
		if (value.cause !== undefined) {
			next.cause = redactUnknownSecretValues(value.cause, tracked, seen)
		}
		next.name = value.name
		if (value.stack) {
			next.stack = redactSecretValuesInString(
				value.stack,
				tracked,
				'everywhere',
			)
		}
		return next
	}
	if (Array.isArray(value)) {
		const existing = seen.get(value)
		if (existing) return existing
		const next: Array<unknown> = []
		seen.set(value, next)
		for (const entry of value) {
			next.push(redactUnknownSecretValues(entry, tracked, seen))
		}
		return next
	}
	if (isRecord(value)) {
		const existing = seen.get(value)
		if (existing) return existing
		const next: Record<string, unknown> = {}
		seen.set(value, next)
		for (const [key, entry] of Object.entries(value)) {
			const redactedKey = redactSecretValuesInString(
				key,
				tracked,
				'standalone-weak',
			)
			next[redactedKey] = redactUnknownSecretValues(entry, tracked, seen)
		}
		return next
	}
	return value
}

/** Console capture prefixes a log line with its level, for example `[warn] `. */
const logLevelPrefix = /^\[[a-z]+\] /

/**
 * True when `value` is a JSON object or array written as text, with or
 * without a log level prefix.
 */
function isJsonText(value: string) {
	const json = value.replace(logLevelPrefix, '').trimStart()
	if (json[0] !== '{' && json[0] !== '[') return false
	try {
		JSON.parse(json)
		return true
	} catch {
		return false
	}
}

function redactSecretValuesInString(
	value: string,
	tracked: TrackedSecrets,
	mode: RedactionMode,
) {
	if (value.length === 0) return value
	const nextValue = redactApiTokens(value)
	let mentioned = false
	for (const secretValue of tracked.values) {
		if (nextValue.includes(secretValue)) {
			mentioned = true
			break
		}
	}
	if (!mentioned) return nextValue
	return redactFormsInText(nextValue, tracked.forms(mode), {
		replacement: redactedSecretText,
		json: mode === 'standalone-weak' && isJsonText(nextValue),
		onStandaloneSkip: tracked.noteStandaloneSkip,
	})
}

/**
 * Kody API tokens (`kody_at_…`) are redacted from run output even when the
 * run never read them through a secret, so a token a module prints or
 * returns never lands in run history.
 */
function mayContainApiToken(value: unknown) {
	if (typeof value === 'string') return value.includes(apiTokenPrefix)
	if (value === null || typeof value !== 'object') return false
	try {
		return (
			JSON.stringify(value, (_key, entry: unknown) =>
				entry instanceof Error
					? { message: entry.message, stack: entry.stack, cause: entry.cause }
					: entry,
			)?.includes(apiTokenPrefix) ?? false
		)
	} catch {
		return true
	}
}
