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
import { encodePathSegmentData } from './placeholders.ts'

const encoder = new TextEncoder()

/** Shortest value redacted inside surrounding text. */
export const minSubstringRedactionLength = 12
const minSubstringRedactionDistinctCharacters = 5

/** Response header the gateway sets when a weak value was only redacted standalone. */
export const secretRedactionWarningHeaderName =
	'x-kody-secret-redaction-warning'

export const secretRedactionWarning = `A credential filled into this request is shorter than ${minSubstringRedactionLength} characters or has fewer than ${minSubstringRedactionDistinctCharacters} distinct characters, so the gateway redacted it from the response only where it stands alone (a whole header value, path segment, query value, or word; in a JSON body, only inside a string), not inside longer values such as ids, numbers, or timestamps. Use a longer, random credential for full echo redaction.`

/**
 * True when `value` is too short or repetitive to redact inside other text
 * without corrupting unrelated values that happen to contain it.
 */
export function isWeakSecretValue(value: string) {
	return (
		value.length < minSubstringRedactionLength ||
		new Set(value).size < minSubstringRedactionDistinctCharacters
	)
}

/** One char per byte, so string search runs on raw bytes of any encoding. */
function bytesToBinary(bytes: Uint8Array) {
	let binary = ''
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
	}
	return binary
}

function binaryToBytes(binary: string) {
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes
}

type EchoForm = {
	text: string
	/** Redact only where both neighbors are delimiters (weak values). */
	standaloneOnly: boolean
}

/**
 * Bytes that end a standalone value: whitespace, quotes, and the separators of
 * headers, query strings, and JSON. `.`, `:`, `-`, `/`, and alphanumerics do
 * not, so ids, decimals, dates, times, and paths stay whole.
 */
const bodyDelimiters = new Set(' \t\r\n\f\v"\'`,;=&?()[]{}<>|\\')

/**
 * Headers and URLs also end a value at `/`, so a weak value echoed as a whole
 * path segment (a redirect `Location`, say) is redacted there.
 */
const urlDelimiters = new Set([...bodyDelimiters, '/'])

/**
 * JSON string state at a byte offset, so weak values in a JSON body are
 * redacted only inside strings, where the marker stays valid JSON.
 */
type JsonStringState = { inString: boolean; escaped: boolean }

/**
 * Advances `state` over `text[0, end)`, marking bytes inside a string: 1 for a
 * literal, 2 for an escape's backslash, 3 for the escaped byte.
 */
function advanceJsonState(
	state: JsonStringState,
	text: string,
	end: number,
	inside?: Uint8Array,
) {
	for (let index = 0; index < end; index += 1) {
		const char = text[index]
		if (!state.inString) {
			if (char === '"') state.inString = true
			continue
		}
		let mark = 1
		if (state.escaped) {
			state.escaped = false
			mark = 3
		} else if (char === '\\') {
			state.escaped = true
			mark = 2
		} else if (char === '"') {
			state.inString = false
			continue
		}
		if (inside) inside[index] = mark
	}
	return state
}

/**
 * Each value as written, plus the forms it takes once filled into a URL, a
 * form-encoded body, or a JSON string, since a remote echoes what it got. A
 * form keeps the strength of the value it came from. Longest first.
 */
function echoedForms(values: Iterable<string>): Array<EchoForm> {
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

function hasWeakForm(forms: ReadonlyArray<EchoForm>) {
	return forms.some((form) => form.standaloneOnly)
}

/**
 * Replaces matches in `text` from left to right. `before` is the source byte
 * just before `text` (`undefined` at the start). Unless `final`, a match is
 * only taken once one byte past the longest form is visible, so a longer
 * form or a standalone check is never decided early; `consumed` is how much
 * of `text` was settled.
 */
function redactBinary(input: {
	text: string
	forms: ReadonlyArray<EchoForm>
	before: string | undefined
	final: boolean
	replacementFor: (form: string) => string
	delimiters: ReadonlySet<string>
	/** Set for JSON bodies: the marks of {@link advanceJsonState}. */
	insideJsonString?: Uint8Array
}) {
	const { text, forms, before, final, delimiters, insideJsonString } = input
	const longest = Math.max(0, ...forms.map((form) => form.text.length))
	const isDelimiter = (char: string | undefined) =>
		char === undefined || delimiters.has(char)
	let output = ''
	let position = 0
	const acceptableIndex = (form: EchoForm, from: number) => {
		let index = text.indexOf(form.text, from)
		while (index !== -1 && form.standaloneOnly) {
			const end = index + form.text.length
			// Undecided until the next byte arrives; the caller waits for it.
			if (!final && end >= text.length) return index
			const previous = index > 0 ? text[index - 1] : before
			// In JSON, a match may not split an escape sequence.
			const startMark = insideJsonString?.[index]
			const endMark = insideJsonString?.[end - 1]
			const inString =
				!insideJsonString ||
				((startMark === 1 || startMark === 2) &&
					(endMark === 1 || endMark === 3))
			if (inString && isDelimiter(previous) && isDelimiter(text[end])) {
				return index
			}
			index = text.indexOf(form.text, index + 1)
		}
		return index
	}
	// A form's next acceptable index depends only on the source text, so it is
	// found once and searched again only after a replacement passes it.
	const nextIndex = forms.map((form) => acceptableIndex(form, 0))
	for (;;) {
		let matchAt = -1
		let matched = ''
		for (const [formIndex, form] of forms.entries()) {
			let index = nextIndex[formIndex]!
			if (index !== -1 && index < position) {
				index = acceptableIndex(form, position)
				nextIndex[formIndex] = index
			}
			if (index !== -1 && (matchAt === -1 || index < matchAt)) {
				matchAt = index
				matched = form.text
			}
		}
		if (matchAt === -1) break
		if (!final && matchAt + longest + 1 > text.length) break
		output += text.slice(position, matchAt) + input.replacementFor(matched)
		position = matchAt + matched.length
	}
	// Anything before `consumed` cannot start a match that ends past `text`.
	const consumed = final
		? text.length
		: Math.max(position, text.length - longest)
	output += text.slice(position, consumed)
	return { output, consumed }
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
	forms: ReadonlyArray<EchoForm>,
	options: { preserveLength?: boolean; json?: boolean } = {},
): TransformStream<Uint8Array, Uint8Array> {
	const redactionText = bytesToBinary(encoder.encode(redactedSecretText))
	const replacementFor = (form: string) =>
		options.preserveLength ? '*'.repeat(form.length) : redactionText
	let carry = ''
	let before: string | undefined
	let jsonState: JsonStringState = { inString: false, escaped: false }
	const drain = (text: string, final: boolean) => {
		let insideJsonString: Uint8Array | undefined
		if (options.json) {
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
		if (options.json) jsonState = advanceJsonState(jsonState, text, consumed)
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
	forms: ReadonlyArray<EchoForm>,
	delimiters: ReadonlySet<string> = bodyDelimiters,
) {
	const binary = bytesToBinary(encoder.encode(text))
	const { output } = redactBinary({
		text: binary,
		forms,
		before: undefined,
		final: true,
		replacementFor: () => redactedSecretText,
		delimiters,
	})
	return output === binary
		? text
		: new TextDecoder().decode(binaryToBytes(output))
}

/** Errors are never parsed, so every form is redacted wherever it appears. */
function redactEverywhere(text: string, forms: ReadonlyArray<EchoForm>) {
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

function redactHeaders(headers: Headers, forms: ReadonlyArray<EchoForm>) {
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
	forms: ReadonlyArray<EchoForm>,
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
