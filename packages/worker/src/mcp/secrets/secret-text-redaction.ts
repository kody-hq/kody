/**
 * Secret redaction inside text, shared by the fetch gateway's response
 * redaction and the run-output redactor so both follow one policy.
 *
 * A strong value (long and varied) is redacted wherever it appears. A weak
 * one (short or repetitive, like a PIN) is redacted only where it stands
 * alone between delimiters (and, in JSON text, only inside a string), so it
 * cannot rewrite the digits of an unrelated id or timestamp or break JSON.
 */
const encoder = new TextEncoder()
/** Keeps a leading byte-order mark, so redaction never drops one. */
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

/** Shortest value redacted inside surrounding text. */
export const minSubstringRedactionLength = 12
export const minSubstringRedactionDistinctCharacters = 5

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
export function bytesToBinary(bytes: Uint8Array) {
	let binary = ''
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
	}
	return binary
}

export function binaryToBytes(binary: string) {
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes
}

export type RedactionForm = {
	text: string
	/** Redact only where both neighbors are delimiters (weak values). */
	standaloneOnly: boolean
}

/**
 * Bytes that end a standalone value: whitespace, quotes, and the separators of
 * headers, query strings, and JSON. `.`, `:`, `-`, `/`, and alphanumerics do
 * not, so ids, decimals, dates, times, and paths stay whole.
 */
export const bodyDelimiters = new Set(' \t\r\n\f\v"\'`,;=&?()[]{}<>|\\')

/**
 * Headers and URLs also end a value at `/`, so a weak value echoed as a whole
 * path segment (a redirect `Location`, say) is redacted there.
 */
export const urlDelimiters = new Set([...bodyDelimiters, '/'])

/**
 * JSON string state at a byte offset, so weak values in a JSON body are
 * redacted only inside strings, where the marker stays valid JSON.
 */
export type JsonStringState = { inString: boolean; escaped: boolean }

/**
 * Advances `state` over `text[0, end)`, marking bytes inside a string: 1 for a
 * literal, 2 for an escape's backslash, 3 for the escaped byte.
 */
export function advanceJsonState(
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
 * Replaces matches in `text` from left to right. `before` is the source byte
 * just before `text` (`undefined` at the start). Unless `final`, a match is
 * only taken once one byte past the longest form is visible, so a longer
 * form or a standalone check is never decided early; `consumed` is how much
 * of `text` was settled.
 */
export function redactBinary(input: {
	text: string
	forms: ReadonlyArray<RedactionForm>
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
	const acceptableIndex = (form: RedactionForm, from: number) => {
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
 * `text` with every form replaced by `replacement`. With `json`, weak forms
 * are redacted only inside JSON strings. `onStandaloneSkip` runs when a weak
 * form is still in the result because it is part of a longer value.
 */
export function redactFormsInText(
	text: string,
	forms: ReadonlyArray<RedactionForm>,
	options: {
		replacement: string
		delimiters?: ReadonlySet<string>
		json?: boolean
		onStandaloneSkip?: () => void
	},
) {
	const binary = bytesToBinary(encoder.encode(text))
	let insideJsonString: Uint8Array | undefined
	if (options.json) {
		insideJsonString = new Uint8Array(binary.length)
		advanceJsonState(
			{ inString: false, escaped: false },
			binary,
			binary.length,
			insideJsonString,
		)
	}
	const replacement = bytesToBinary(encoder.encode(options.replacement))
	const { output } = redactBinary({
		text: binary,
		forms,
		before: undefined,
		final: true,
		replacementFor: () => replacement,
		delimiters: options.delimiters ?? bodyDelimiters,
		insideJsonString,
	})
	if (
		options.onStandaloneSkip &&
		forms.some((form) => form.standaloneOnly && output.includes(form.text))
	) {
		options.onStandaloneSkip()
	}
	return output === binary ? text : decoder.decode(binaryToBytes(output))
}

/** `value` as a form: weak values are redacted only where they stand alone. */
export function redactionForm(
	value: string,
	standaloneOnly = isWeakSecretValue(value),
): RedactionForm {
	return { text: bytesToBinary(encoder.encode(value)), standaloneOnly }
}
