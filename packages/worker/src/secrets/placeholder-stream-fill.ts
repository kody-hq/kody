/**
 * Fills literal secret placeholders in a request body as it streams, with a
 * carry-over buffer so a placeholder split across chunks is still found.
 * Multipart parts use the same literal scan (placeholders inside parts fill).
 *
 * Holdback and fill operate on original body bytes only: substituted
 * credential values are never carried into a later scan, so nested
 * `{{secret:…}}` text inside a value (or a value that, with the next chunk,
 * would form a new placeholder) stays literal — same single-pass guarantee as
 * {@link replaceSecretPlaceholders}.
 *
 * Format-aware escaping matches the buffered body path: JSON values are
 * JSON-escaped, form-urlencoded values are form-encoded, text/multipart stay
 * literal. Encoded placeholder forms this path will not fill are refused via
 * {@link assertNoUnfilledEncodedPlaceholder} (forms still refuse base64).
 */
import {
	assertNoUnfilledEncodedPlaceholder,
	assertNoUnfilledBase64Placeholder,
} from './encoded-placeholder.ts'
import {
	decodeSecretPlaceholderPunctuation,
	isInertExamplePlaceholder,
	parseBasicAuthSecretPlaceholders,
	parseIntegrationTokenPlaceholders,
	parseProviderSecretPlaceholders,
	parseSecretPlaceholders,
	replaceSecretPlaceholders,
	type ReferencedBasicAuthSecretPlaceholder,
	type ReferencedProviderSecret,
	type ReferencedSecret,
} from './placeholders.ts'

/** Literal or percent-encoded `{{…}}` span (same idea as path fill). */
const placeholderSpanPattern = /(?:\{|%7B){2}.*?(?:\}|%7D){2}/gi

/** Body formats the stream filler knows how to escape. */
export type PlaceholderStreamBodyFormat = 'text' | 'json' | 'form' | 'multipart'

/**
 * Longest placeholder we will hold across chunks. Vault refs can be long;
 * past this an unclosed `{{secret…` prefix fails closed.
 */
const placeholderStreamHoldLimitBytes = 4096

function escapedPlaceholderCandidate() {
	let token = '{{'
	let identifierRun = 0
	let identifierHasDot = false
	let tooLong = false
	let providerRef: ReturnType<typeof escapedProviderReference> | undefined
	return {
		push(char: string) {
			if (providerRef) {
				providerRef.push(char)
				return
			}
			if (tooLong) return
			if (/^[A-Za-z0-9._-]$/.test(char)) {
				identifierRun = Math.min(identifierRun + 1, 33)
				// Preserve a dot even in a compacted run: refs do not allow dots.
				if (identifierRun > 32 && (char !== '.' || identifierHasDot)) return
				identifierHasDot ||= char === '.'
			} else {
				identifierRun = 0
				identifierHasDot = false
			}
			token += char
			tooLong = token.length > placeholderStreamHoldLimitBytes
			if (char === ':') {
				const provider = /^\{\{secret\/([A-Za-z0-9._-]+):$/.exec(token)?.[1]
				if (provider) providerRef = escapedProviderReference(provider)
			}
		},
		isReference: () =>
			providerRef
				? providerRef.isReference()
				: !tooLong &&
					batchHasPlaceholders(
						collectLiteralPlaceholderReferences(token + '}}'),
					),
	}
}

function escapedProviderReference(provider: string) {
	let hasRef = false
	let concreteSegment = false
	let hasSegment = false
	let segment = ''
	let trailingWhitespace = false
	let angle = 0
	let inertMarker = false
	let percent = ''
	const scanAngles = (char: string) => {
		if (char === '<') angle = angle === 0 ? 1 : 2
		else if (char === '>') {
			inertMarker ||= angle === 2
			angle = 0
		} else if (angle) angle = 2
	}
	const finishSegment = () => {
		if (segment) {
			hasSegment = true
			concreteSegment ||= !isInertExamplePlaceholder(
				`{{secret/provider:${segment}}}`,
			)
		}
		segment = ''
		trailingWhitespace = false
	}
	return {
		push(char: string) {
			if (percent || char === '%') {
				percent += char
				const lowered = percent.toLowerCase()
				if (lowered === '%3c' || lowered === '%3e') {
					scanAngles(lowered === '%3c' ? '<' : '>')
					percent = ''
				} else if (lowered !== '%' && lowered !== '%3') {
					for (const item of percent.slice(0, -1)) scanAngles(item)
					percent = char === '%' ? '%' : ''
					if (!percent) scanAngles(char)
				}
			} else scanAngles(char)
			if (char === '/') {
				// Only the whole reference is trimmed by the parser.
				if (trailingWhitespace && hasRef) concreteSegment = true
				finishSegment()
			} else if (char.trim() === '') {
				trailingWhitespace = true
			} else {
				if (trailingWhitespace && hasRef) concreteSegment = true
				trailingWhitespace = false
				if (segment.length < 32) segment += char
			}
			hasRef ||= char.trim().length > 0
		},
		isReference() {
			finishSegment()
			return (
				hasRef &&
				!inertMarker &&
				(provider.toLowerCase() !== 'provider' ||
					concreteSegment ||
					!hasSegment)
			)
		},
	}
}

function scanEscapedJsonPlaceholders(onSkipped: () => void) {
	let carry = ''
	let escaped = false
	let candidate: ReturnType<typeof escapedPlaceholderCandidate> | undefined
	let previous = ''
	let previousEscapedBrace = false
	return (chunk: string) => {
		const text = carry + chunk
		carry = ''
		for (let index = 0; index < text.length; index++) {
			let char = text[index]!
			let escapedBrace = false
			if (char === '\\') {
				if (
					index + 1 === text.length ||
					(index + 6 > text.length &&
						'\\u007'.startsWith(text.slice(index).toLowerCase()))
				) {
					carry = text.slice(index)
					break
				}
				const escape = text.slice(index, index + 6).toLowerCase()
				if (escape === '\\u007b' || escape === '\\u007d') {
					char = escape.endsWith('b') ? '{' : '}'
					escapedBrace = true
					index += 5
				} else {
					index++
				}
			}
			if (char === '"') {
				candidate = undefined
			} else if (char === '{' && previous === '{') {
				candidate = escapedPlaceholderCandidate()
				escaped = previousEscapedBrace || escapedBrace
			} else if (candidate) {
				escaped ||= escapedBrace
				if (char === '}' && previous === '}') {
					if (escaped && candidate.isReference()) onSkipped()
					candidate = undefined
				} else if (previous === '}') candidate = undefined
				else if (char !== '}') candidate.push(char)
			}
			previous = char
			previousEscapedBrace = escapedBrace
		}
	}
}

const literalSecretStarters = [
	'{{secret:',
	'{{secret-basic:',
	'{{integration-token:',
	'{{secret/',
] as const

const percentSecretStarters = [
	'%7B%7Bsecret%3A',
	'%7B%7Bsecret-basic%3A',
	'%7B%7Bintegration-token%3A',
	'%7B%7Bsecret%2F',
] as const

/** Shortest unique base64 opener stems used for end-of-chunk holdback. */
const base64HoldStems = [
	'{{secret:',
	'{{secret/',
	'{{secret-basic:',
	'{{integration-token:',
].flatMap((opener) => {
	const stem = btoa(opener).replace(/=+$/, '')
	return stem.length >= 8 ? [stem] : []
})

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

/** Escaped fill value as latin1 binary so UTF-8 secrets splice correctly. */
function escapedFillBinary(value: string, format: PlaceholderStreamBodyFormat) {
	return bytesToBinary(
		new TextEncoder().encode(escapeFilledValue(value, format)),
	)
}

function escapeFilledValue(value: string, format: PlaceholderStreamBodyFormat) {
	switch (format) {
		case 'json':
			return JSON.stringify(value).slice(1, -1)
		case 'form':
			return new URLSearchParams([['', value]]).toString().slice(1)
		case 'text':
		case 'multipart':
			return value
		default: {
			const exhaustive: never = format
			throw new Error(`Unhandled body format: ${String(exhaustive)}`)
		}
	}
}

function matchesAnyStarterPrefix(
	tail: string,
	starters: ReadonlyArray<string>,
) {
	for (const starter of starters) {
		const length = Math.min(starter.length, tail.length)
		if (length > 0 && starter.slice(0, length) === tail.slice(0, length)) {
			return true
		}
		if (tail.startsWith(starter)) return true
	}
	return false
}

function unclosedCouldBeLiteralSecret(tail: string) {
	if (!tail.includes('{{')) return false
	return matchesAnyStarterPrefix(tail, literalSecretStarters)
}

function unclosedCouldBePercentSecret(tail: string) {
	const upper = tail.toUpperCase()
	if (!upper.includes('%7B')) return false
	// Incomplete `%7B` / `%7B%7B` punctuation before the kind stem.
	if (
		upper === '%' ||
		upper === '%7' ||
		upper === '%7B' ||
		upper === '%7B%' ||
		upper === '%7B%7' ||
		upper === '%7B%7B' ||
		upper.startsWith('%7B%7B')
	) {
		return (
			matchesAnyStarterPrefix(
				upper,
				percentSecretStarters.map((s) => s.toUpperCase()),
			) ||
			upper === '%' ||
			upper === '%7' ||
			upper === '%7B' ||
			upper === '%7B%' ||
			upper === '%7B%7' ||
			upper === '%7B%7B' ||
			percentSecretStarters.some((starter) =>
				starter.toUpperCase().startsWith(upper),
			)
		)
	}
	return false
}

function unclosedCouldBeBase64Secret(tail: string) {
	for (const stem of base64HoldStems) {
		for (
			let length = 8;
			length <= Math.min(stem.length, tail.length);
			length += 1
		) {
			if (tail.endsWith(stem.slice(0, length))) return true
		}
	}
	return false
}

/**
 * Holdback for an unclosed secret-shaped opener (literal, percent, or base64),
 * or 0 when the text is safe to emit.
 */
function streamingHoldBytes(text: string): {
	reject: 'window' | null
	hold: number
} {
	const lastLiteralClose = text.lastIndexOf('}}')
	const lastPercentClose = text.toUpperCase().lastIndexOf('%7D%7D')
	let cut = -1
	if (lastLiteralClose !== -1) cut = Math.max(cut, lastLiteralClose + 2)
	if (lastPercentClose !== -1) cut = Math.max(cut, lastPercentClose + 6)
	const rest = cut === -1 ? text : text.slice(cut)

	const literalOpen = rest.lastIndexOf('{{')
	// Prefer a full `%7B%7B` opener; a lone trailing `%7B` still needs holdback.
	const restUpper = rest.toUpperCase()
	let percentOpen = restUpper.lastIndexOf('%7B%7B')
	if (percentOpen === -1) {
		const lone = restUpper.lastIndexOf('%7B')
		const partialPct = restUpper.lastIndexOf('%')
		percentOpen = lone !== -1 ? lone : partialPct
	}
	const candidates: Array<{
		start: number
		kind: 'literal' | 'percent' | 'base64'
	}> = []
	if (literalOpen !== -1) {
		candidates.push({ start: literalOpen, kind: 'literal' })
	}
	if (percentOpen !== -1) {
		candidates.push({ start: percentOpen, kind: 'percent' })
	}
	// Base64 openers have no reliable start marker; hold a suffix that could
	// complete into a known opener stem.
	if (unclosedCouldBeBase64Secret(rest)) {
		let holdLength = 0
		for (const stem of base64HoldStems) {
			for (
				let length = 8;
				length <= Math.min(stem.length, rest.length);
				length += 1
			) {
				if (rest.endsWith(stem.slice(0, length))) {
					holdLength = Math.max(holdLength, length)
				}
			}
		}
		if (holdLength > 0) {
			candidates.push({ start: rest.length - holdLength, kind: 'base64' })
		}
	}

	if (candidates.length === 0) {
		const trailing =
			rest.endsWith('{') || rest.toUpperCase().endsWith('%') ? 1 : 0
		return { reject: null, hold: trailing }
	}

	// Rightmost holdable unclosed opener wins. An earlier closed or non-secret
	// `%…` must not hide a later `{{secret` split across the next chunk.
	candidates.sort((a, b) => b.start - a.start)
	for (const candidate of candidates) {
		const tail = rest.slice(candidate.start)
		const closed =
			candidate.kind === 'literal'
				? tail.includes('}}')
				: candidate.kind === 'percent'
					? tail.toUpperCase().includes('%7D%7D')
					: false
		if (closed) continue
		const couldBe =
			candidate.kind === 'literal'
				? unclosedCouldBeLiteralSecret(tail)
				: candidate.kind === 'percent'
					? unclosedCouldBePercentSecret(tail)
					: true
		if (!couldBe) continue
		if (tail.length > placeholderStreamHoldLimitBytes) {
			return { reject: 'window', hold: 0 }
		}
		return { reject: null, hold: tail.length }
	}
	return {
		reject: null,
		hold: rest.endsWith('{') || rest.toUpperCase().endsWith('%') ? 1 : 0,
	}
}

function eofHasUnresolvedSecret(text: string) {
	const hold = streamingHoldBytes(text)
	if (hold.hold === 0) return false
	const tail = text.slice(text.length - hold.hold)
	if (tail.length <= 2 && !tail.toUpperCase().includes('%7')) return false
	return (
		unclosedCouldBeLiteralSecret(tail) ||
		unclosedCouldBePercentSecret(tail) ||
		unclosedCouldBeBase64Secret(tail)
	)
}

export type PlaceholderReferenceBatch = {
	secrets: ReadonlyArray<ReferencedSecret>
	basicAuth: ReadonlyArray<ReferencedBasicAuthSecretPlaceholder>
	integrationTokens: ReadonlyArray<string>
	providerSecrets: ReadonlyArray<ReferencedProviderSecret>
}

/** Every distinct placeholder reference in `text` (literal forms only). */
function collectLiteralPlaceholderReferences(
	text: string,
): PlaceholderReferenceBatch {
	return {
		secrets: parseSecretPlaceholders(text),
		basicAuth: parseBasicAuthSecretPlaceholders(text),
		integrationTokens: parseIntegrationTokenPlaceholders(text),
		providerSecrets: parseProviderSecretPlaceholders(text),
	}
}

export function batchHasPlaceholders(batch: PlaceholderReferenceBatch) {
	return (
		batch.secrets.length > 0 ||
		batch.basicAuth.length > 0 ||
		batch.integrationTokens.length > 0 ||
		batch.providerSecrets.length > 0
	)
}

/**
 * Resolve callback: given newly seen placeholder text, ensure
 * `replacements` holds every literal placeholder token in it. May resolve
 * credentials asynchronously. Returns values that were substituted (for echo
 * redaction), including Basic Auth encoded credentials when applicable.
 */
export type ResolveBodyPlaceholders = (
	batch: PlaceholderReferenceBatch,
) => Promise<ReadonlyArray<string>>

/**
 * A non-empty body is never forwarded empty: if filling would send no bytes
 * for a body that had some, the request fails with this instead.
 */
export class EmptiedBodyError extends Error {
	constructor(sourceBytes: number) {
		super(
			`The gateway read a ${sourceBytes}-byte request body but would have forwarded it empty, so the request was stopped. Retry it; if this repeats, send the body with x-kody-secret-resolution: headers-only and report the body size.`,
		)
		this.name = 'EmptiedBodyError'
	}
}

export type PlaceholderStreamFill = {
	stream: ReadableStream<Uint8Array>
	/** Settles when the source is fully consumed, cancelled, or failed. */
	done: Promise<void>
	/** Values filled so far (grows until {@link done}). */
	substitutedValues: Array<string>
	didFill: () => boolean
}

/**
 * Transform that fills literal placeholders chunk-by-chunk. Callers that
 * already resolved URL/header placeholders pass them in `replacements`; body
 * placeholders discovered mid-stream call `resolve`.
 */
export function createPlaceholderFillStream(input: {
	source: ReadableStream<Uint8Array>
	format: PlaceholderStreamBodyFormat
	replacements: Map<string, string>
	resolve: ResolveBodyPlaceholders
	/**
	 * When true (form bodies), percent-encoded placeholders are filled; base64
	 * encoded forms are still refused. When false, both percent and base64
	 * encoded forms are refused.
	 */
	allowPercentEncoded?: boolean
	onEncodedPlaceholderSkipped?: () => void
}): PlaceholderStreamFill {
	const substitutedValues: Array<string> = []
	const recorded = new Set<string>()
	const recordValues = (values: ReadonlyArray<string>) => {
		for (const value of values) {
			if (value.length === 0 || recorded.has(value)) continue
			recorded.add(value)
			substitutedValues.push(value)
		}
	}
	let settleDone: () => void
	let rejectDone: (error: unknown) => void
	let settled = false
	const done = new Promise<void>((resolve, reject) => {
		settleDone = () => {
			if (settled) return
			settled = true
			resolve()
		}
		rejectDone = (error) => {
			if (settled) return
			settled = true
			reject(error)
		}
	})
	// Marks done handled; callers that await done see the rejection.
	done.catch(() => {})

	let carry = ''
	let failed = false
	let didFill = false

	const fail = (error: unknown) => {
		if (failed) return
		failed = true
		rejectDone(error)
	}

	const refuseEncoded = (text: string) => {
		if (input.allowPercentEncoded) {
			assertNoUnfilledBase64Placeholder(text)
			return
		}
		assertNoUnfilledEncodedPlaceholder(text, input.onEncodedPlaceholderSkipped)
	}
	const scanEscaped =
		input.format === 'json' && input.onEncodedPlaceholderSkipped
			? scanEscapedJsonPlaceholders(input.onEncodedPlaceholderSkipped)
			: null

	const fillCompletePlaceholders = async (text: string) => {
		refuseEncoded(text)
		const batch = collectLiteralPlaceholderReferences(
			input.allowPercentEncoded
				? decodeSecretPlaceholderPunctuation(text)
				: text,
		)
		if (batchHasPlaceholders(batch)) {
			const values = await input.resolve(batch)
			recordValues(values)
		}
		recordValues([...input.replacements.values()])
		const escaped = new Map<string, string>()
		for (const [placeholder, secretValue] of input.replacements) {
			escaped.set(placeholder, escapedFillBinary(secretValue, input.format))
		}
		// Form bodies: fill literal and percent-encoded spans, same as the
		// buffered form path's decode-then-replace per component.
		const filled = input.allowPercentEncoded
			? text.replaceAll(placeholderSpanPattern, (span) => {
					const decoded = decodeSecretPlaceholderPunctuation(span)
					const next = replaceSecretPlaceholders(decoded, escaped)
					return next === decoded ? span : next
				})
			: replaceSecretPlaceholders(text, escaped)
		didFill ||= filled !== text
		return filled
	}

	let sourceBytes = 0
	let emittedBytes = 0
	const emit = (
		controller: ReadableStreamDefaultController<Uint8Array>,
		text: string,
	) => {
		if (text.length === 0) return false
		emittedBytes += text.length
		controller.enqueue(binaryToBytes(text))
		return true
	}

	const reader = input.source.getReader()
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (failed) {
				controller.close()
				settleDone()
				return
			}
			try {
				// Keep reading while a holdback emits nothing so the consumer
				// is not stalled waiting for a second pull scheduling edge.
				while (controller.desiredSize === null || controller.desiredSize > 0) {
					const { done: sourceDone, value } = await reader.read()
					if (sourceDone) {
						if (carry.length > 0) {
							if (eofHasUnresolvedSecret(carry)) {
								refuseEncoded(carry)
								throw new Error(
									'The request body ends with an unclosed credential placeholder. Close the {{…}} form or remove it.',
								)
							}
							const filled = await fillCompletePlaceholders(carry)
							carry = ''
							emit(controller, filled)
						}
						if (sourceBytes > 0 && emittedBytes === 0) {
							throw new EmptiedBodyError(sourceBytes)
						}
						controller.close()
						settleDone()
						return
					}
					// Hold and scan original body bytes only. Filling before
					// holdback would re-scan credential text on the next chunk
					// when a value ends with an unclosed `{{secret…` opener.
					sourceBytes += value.byteLength
					const chunk = bytesToBinary(value)
					scanEscaped?.(chunk)
					const text = carry + chunk
					carry = ''
					const hold = streamingHoldBytes(text)
					if (hold.reject === 'window') {
						throw new Error(
							`A credential placeholder in the request body exceeds the ${placeholderStreamHoldLimitBytes}-byte inspection window. Shorten the placeholder or buffer the body.`,
						)
					}
					const emitLength = text.length - hold.hold
					if (hold.hold > 0) {
						carry = text.slice(emitLength)
					}
					if (emitLength > 0) {
						const filled = await fillCompletePlaceholders(
							text.slice(0, emitLength),
						)
						// A chunk that filled to nothing reads on, or the stream stalls.
						if (emit(controller, filled)) return
					}
				}
			} catch (error) {
				fail(error)
				try {
					reader.releaseLock()
				} catch {
					// Reader may already be released.
				}
				throw error
			}
		},
		cancel(reason) {
			settleDone()
			return reader.cancel(reason)
		},
	})

	return {
		stream,
		done,
		substitutedValues,
		didFill: () => didFill,
	}
}
