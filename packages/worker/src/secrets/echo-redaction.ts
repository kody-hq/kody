/**
 * Redacts credential values a remote echoes back in its response, before the
 * calling code sees it (credentials plan v4, open call 15). Each substituted
 * value becomes `[REDACTED SECRET]` in response headers and body bytes.
 *
 * A strong value (long and varied) is redacted wherever it appears. A weak
 * one (short or repetitive, like a PIN) is redacted only where it stands
 * alone between delimiters (and, in a JSON body, only inside a string), so it
 * cannot rewrite the digits of an unrelated id or timestamp or break JSON; the response then carries
 * {@link secretRedactionWarningHeaderName}.
 */
import { redactedSecretText } from './execution-secret-redactor.ts'
import {
	advanceJsonState,
	binaryToBytes,
	bodyDelimiters,
	bytesToBinary,
	isWeakSecretValue,
	type JsonStringState,
	minSubstringRedactionDistinctCharacters,
	minSubstringRedactionLength,
	redactBinary,
	redactFormsInText,
	type RedactionForm,
	urlDelimiters,
} from './secret-text-redaction.ts'
import { encodePathSegmentData } from './placeholders.ts'

const encoder = new TextEncoder()

/** Response header the gateway sets when a weak value was only redacted standalone. */
export const secretRedactionWarningHeaderName =
	'x-kody-secret-redaction-warning'

const secretRedactionWarning = `A credential filled into this request is shorter than ${minSubstringRedactionLength} characters or has fewer than ${minSubstringRedactionDistinctCharacters} distinct characters, so the gateway redacted it from the response only where it stands alone (a whole header value, path segment, query value, or word; in a JSON body, only inside a string), not inside longer values such as ids, numbers, or timestamps. Use a longer, random credential for full echo redaction.`

/**
 * Each value as written, plus the forms it takes once filled into a URL, a
 * form-encoded body, or a JSON string, since a remote echoes what it got. A
 * form keeps the strength of the value it came from. Longest first.
 */
function echoedForms(values: Iterable<string>): Array<RedactionForm> {
	const forms = new Map<string, boolean>()
	for (const value of new Set(values)) {
		if (value.length === 0) continue
		const standaloneOnly = isWeakSecretValue(value)
		for (const form of [
			value,
			encodeURIComponent(value),
			encodePathSegmentData(value),
			new URLSearchParams([['', value]]).toString().slice(1),
			JSON.stringify(value).slice(1, -1),
		]) {
			forms.set(form, (forms.get(form) ?? true) && standaloneOnly)
		}
	}
	return [...forms]
		.map(([form, standaloneOnly]) => ({
			text: bytesToBinary(encoder.encode(form)),
			standaloneOnly,
		}))
		.sort((left, right) => right.text.length - left.text.length)
}

function hasWeakForm(forms: ReadonlyArray<RedactionForm>) {
	return forms.some((form) => form.standaloneOnly)
}

/**
 * A byte stream transform that redacts every form, including one split across
 * chunks. At one position the longest form wins, so a value that begins with
 * a shorter one is redacted whole. It holds back at most the longest form's
 * length between chunks.
 *
 * `preserveLength` masks each form with as many `*` bytes instead, for
 * responses whose headers describe byte offsets (range responses).
 */
function createFormRedactionStream(
	forms: ReadonlyArray<RedactionForm>,
	options: { preserveLength?: boolean; json?: boolean } = {},
): TransformStream<Uint8Array, Uint8Array> {
	const redactionText = bytesToBinary(encoder.encode(redactedSecretText))
	const replacementFor = (form: string) =>
		options.preserveLength ? '*'.repeat(form.length) : redactionText
	let carry = ''
	let before: string | undefined
	let jsonState: JsonStringState = { inString: false, escaped: false }
	const trackJson = options.json === true && hasWeakForm(forms)
	const drain = (text: string, final: boolean) => {
		let insideJsonString: Uint8Array | undefined
		if (trackJson) {
			insideJsonString = new Uint8Array(text.length)
			advanceJsonState({ ...jsonState }, text, text.length, insideJsonString)
		}
		const { output, consumed } = redactBinary({
			text,
			forms,
			before,
			final,
			replacementFor,
			delimiters: bodyDelimiters,
			insideJsonString,
		})
		if (trackJson) jsonState = advanceJsonState(jsonState, text, consumed)
		if (consumed > 0) before = text[consumed - 1]
		carry = text.slice(consumed)
		return output
	}
	return new TransformStream({
		transform(chunk, controller) {
			const output = drain(carry + bytesToBinary(chunk), false)
			if (output) controller.enqueue(binaryToBytes(output))
		},
		flush(controller) {
			const output = drain(carry, true)
			if (output) controller.enqueue(binaryToBytes(output))
		},
	})
}

/** {@link createFormRedactionStream} for `values` and their echoed forms. */
export function createEchoRedactionStream(
	values: Iterable<string>,
	options: { preserveLength?: boolean; json?: boolean } = {},
) {
	return createFormRedactionStream(echoedForms(values), options)
}

function redactText(
	text: string,
	forms: ReadonlyArray<RedactionForm>,
	delimiters: ReadonlySet<string> = bodyDelimiters,
) {
	return redactFormsInText(text, forms, {
		replacement: redactedSecretText,
		delimiters,
	})
}

export function redactEchoedJsonFields(
	fields: Record<string, unknown>,
	values: Iterable<string>,
) {
	const forms = echoedForms(values)
	if (forms.length === 0) return fields
	const strongForms = forms.filter((form) => !form.standaloneOnly)
	type Container = Record<string, unknown> | Array<unknown>
	const pending: Array<{ source: Container; target: Container }> = []
	const redact = (value: unknown): unknown => {
		if (typeof value === 'string') return redactText(value, forms)
		if (typeof value === 'number') {
			const text = String(value)
			const redacted = redactText(text, strongForms)
			return redacted === text ? value : redacted
		}
		if (value && typeof value === 'object') {
			const target: Container = Array.isArray(value) ? [] : Object.create(null)
			pending.push({ source: value as Container, target })
			return target
		}
		return value
	}
	const result = redact(fields) as Record<string, unknown>
	for (let item = pending.pop(); item; item = pending.pop()) {
		const { source, target } = item
		if (Array.isArray(source) && Array.isArray(target)) {
			for (const value of source) target.push(redact(value))
		} else {
			const fields = target as Record<string, unknown>
			for (const [key, value] of Object.entries(source)) {
				fields[redactText(key, forms)] = redact(value)
			}
		}
	}
	return result
}

/** Errors are never parsed, so every form is redacted wherever it appears. */
function redactEverywhere(text: string, forms: ReadonlyArray<RedactionForm>) {
	return redactText(
		text,
		forms.map((form) => ({ ...form, standaloneOnly: false })),
	)
}

function isJsonResponse(response: Response) {
	const type = response.headers.get('content-type')?.split(';')[0]?.trim()
	return type != null && /^application\/(?:[\w.-]+\+)?json$/i.test(type)
}

function isRangeResponse(response: Response) {
	return response.status === 206 || response.headers.has('content-range')
}

/** Headers whose value holds URLs, so `/` ends a path segment. */
const urlHeaderNames = new Set([
	'location',
	'content-location',
	'link',
	'refresh',
])

/** Byte counts the body depends on; only strong values are redacted there. */
const framingHeaderNames = new Set(['content-length', 'content-range'])

function redactHeaders(headers: Headers, forms: ReadonlyArray<RedactionForm>) {
	const next = new Headers()
	const strongForms = forms.filter((form) => !form.standaloneOnly)
	for (const [name, value] of headers) {
		if (name === 'set-cookie') continue
		next.set(
			name,
			framingHeaderNames.has(name)
				? redactText(value, strongForms)
				: redactText(
						value,
						forms,
						urlHeaderNames.has(name) ? urlDelimiters : bodyDelimiters,
					),
		)
	}
	for (const cookie of headers.getSetCookie()) {
		next.append('set-cookie', redactText(cookie, forms))
	}
	return next
}

/**
 * `response` with every `values` entry (and its URL, form, and JSON encoded
 * forms) redacted from its URL, headers, and body: strong values everywhere,
 * weak values only where they stand alone. The body length can change, so
 * `content-length` is dropped, except on range responses: there each value is
 * masked byte for byte so `content-range` and `content-length` stay true. A
 * WebSocket upgrade keeps its socket; messages on it are not redacted.
 *
 * Only the gateway sets {@link secretRedactionWarningHeaderName}: an upstream
 * copy is dropped, and it is set when any value is weak.
 */
export function redactEchoedSecrets(
	response: Response,
	values: Iterable<string>,
): Response {
	const forms = echoedForms(values)
	if (forms.length === 0) {
		if (!response.headers.has(secretRedactionWarningHeaderName)) {
			return response
		}
		const headers = new Headers(response.headers)
		headers.delete(secretRedactionWarningHeaderName)
		return withResponseHeaders(response, headers)
	}
	const preserveLength = isRangeResponse(response)
	const headers = redactHeaders(response.headers, forms)
	headers.delete(secretRedactionWarningHeaderName)
	if (hasWeakForm(forms)) {
		headers.set(secretRedactionWarningHeaderName, secretRedactionWarning)
	}
	if (response.body && !preserveLength) headers.delete('content-length')
	const redacted = new Response(
		response.body?.pipeThrough(
			createFormRedactionStream(forms, {
				preserveLength,
				// A byte range can start inside a string, so its JSON state is
				// unknown; it falls back to delimiters.
				json: !preserveLength && isJsonResponse(response),
			}),
		) ?? null,
		{
			status: response.status,
			statusText: redactText(response.statusText, forms),
			headers,
			webSocket: response.webSocket,
			cf: response.cf,
		},
	)
	return withLanding(redacted, {
		url: redactText(response.url, forms, urlDelimiters),
		redirected: response.redirected,
	})
}

/**
 * `error` with every `values` entry redacted: a failed fetch can name the URL
 * it was sending, secret and all, in its message, its stack, a field, or a
 * `cause`. An error that mentions no value is returned as is. One that does is
 * rebuilt from its redacted message, name, string `code`, and `cause` chain;
 * its other fields are dropped.
 */
export function redactEchoedSecretsInError(
	error: unknown,
	values: Iterable<string>,
): unknown {
	const forms = echoedForms(values)
	const texts = forms.map((form) =>
		new TextDecoder().decode(binaryToBytes(form.text)),
	)
	if (forms.length === 0 || !mentionsAny(error, texts, 0)) return error
	return rebuildRedacted(error, forms, texts, 0)
}

const maxCauseDepth = 8

function errorTexts(error: Error) {
	const texts = [error.message, error.stack ?? '']
	for (const value of Object.values(error)) {
		if (typeof value === 'string') texts.push(value)
	}
	return texts
}

function mentionsAny(
	value: unknown,
	forms: ReadonlyArray<string>,
	depth: number,
): boolean {
	if (depth > maxCauseDepth || value == null) return false
	if (!(value instanceof Error)) {
		const text = typeof value === 'string' ? value : safeStringify(value)
		return forms.some((form) => text.includes(form))
	}
	return (
		errorTexts(value).some((text) =>
			forms.some((form) => text.includes(form)),
		) || mentionsAny(value.cause, forms, depth + 1)
	)
}

function rebuildRedacted(
	value: unknown,
	forms: ReadonlyArray<RedactionForm>,
	texts: ReadonlyArray<string>,
	depth: number,
): unknown {
	if (depth > maxCauseDepth || value == null) return undefined
	if (typeof value === 'string') return redactEverywhere(value, forms)
	if (!(value instanceof Error)) {
		return mentionsAny(value, texts, depth) ? undefined : value
	}
	const cause = rebuildRedacted(value.cause, forms, texts, depth + 1)
	const redacted = new Error(
		redactEverywhere(value.message, forms),
		cause === undefined ? undefined : { cause },
	)
	redacted.name = value.name
	const code: unknown = Reflect.get(value, 'code')
	if (typeof code === 'string') {
		Object.assign(redacted, { code: redactEverywhere(code, forms) })
	}
	return redacted
}

function safeStringify(value: unknown) {
	try {
		return JSON.stringify(value) ?? String(value)
	} catch {
		return String(value)
	}
}

/**
 * The Response constructor cannot set `url` or `redirected`, and callers read
 * `url` to see where a fetch landed (a redirect can carry the value in it).
 * `clone()` copies only the internal slots, so it reapplies them too.
 */
export function withLanding(
	response: Response,
	landing: { url: string; redirected: boolean },
): Response {
	const clone = response.clone.bind(response)
	return Object.defineProperties(response, {
		url: { value: landing.url },
		redirected: { value: landing.redirected },
		clone: { value: () => withLanding(clone(), landing) },
	})
}

export function withResponseHeaders(response: Response, headers: Headers) {
	return withLanding(
		new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
			webSocket: response.webSocket,
			cf: response.cf,
		}),
		{ url: response.url, redirected: response.redirected },
	)
}
