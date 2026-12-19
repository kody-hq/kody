import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { downstreamMcpContentExceedsSizeLimits } from '#mcp/downstream-mcp-result.ts'

/**
 * Durable Object RPC refuses a structured-clone value over 32 MiB. A result
 * whose estimated clone size stays under this budget returns whole, so
 * execute code still sees the full object; only larger ones are saved.
 */
export const mcpResultRpcBudgetBytes = 24 * 1024 * 1024
/** Largest result the hub retains; larger ones fail with a narrowing hint. */
export const mcpResultMaxStoredBytes = 64 * 1024 * 1024
export const mcpResultRetentionMs = 60 * 60 * 1000
export const mcpResultSliceMaxChars = 16_384

export type McpResultScope = {
	serverId: string
	packageId: string | null
}

export type McpResultReadInput = McpResultScope & {
	handle: string
	offset: number
	length: number
}

export type McpResultSlice = {
	text: string
	offset: number
	nextOffset: number | null
	totalChars: number
	bytes: number
	expiresAt: number
}

export type McpResultStore = {
	/**
	 * Persist the JSON produced by `pieces()` (called once). The hub never
	 * holds the whole serialized result as one string.
	 */
	save(
		input: McpResultScope & {
			pieces: () => Iterable<string>
			bytes: number
			chars: number
		},
	): { handle: string; expiresAt: number }
}

/** UTF-8 size without allocating an encoded copy. */
export function utf8ByteLength(value: string) {
	let bytes = 0
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index)
		if (code < 0x80) bytes += 1
		else if (code < 0x800) bytes += 2
		else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
			const next = value.charCodeAt(index + 1)
			if (next >= 0xdc00 && next <= 0xdfff) {
				bytes += 4
				index++
			} else bytes += 3
		} else bytes += 3
	}
	return bytes
}

/**
 * Yields the same text as `JSON.stringify(value)` for JSON-shaped data in
 * bounded pieces. A string literal is always one whole piece.
 */
export function* jsonPieces(value: unknown): Generator<string> {
	if (value === null || typeof value === 'boolean') {
		yield String(value)
		return
	}
	if (typeof value === 'number') {
		yield Number.isFinite(value) ? JSON.stringify(value) : 'null'
		return
	}
	if (typeof value === 'string') {
		yield JSON.stringify(value)
		return
	}
	if (Array.isArray(value)) {
		yield '['
		for (let index = 0; index < value.length; index++) {
			if (index > 0) yield ','
			const item: unknown = value[index]
			if (
				item === undefined ||
				typeof item === 'function' ||
				typeof item === 'symbol'
			) {
				yield 'null'
			} else yield* jsonPieces(item)
		}
		yield ']'
		return
	}
	if (isRecord(value)) {
		yield '{'
		let first = true
		for (const [key, entry] of Object.entries(value)) {
			if (
				entry === undefined ||
				typeof entry === 'function' ||
				typeof entry === 'symbol'
			) {
				continue
			}
			if (!first) yield ','
			first = false
			yield JSON.stringify(key)
			yield ':'
			yield* jsonPieces(entry)
		}
		yield '}'
		return
	}
	// bigint and other non-JSON values: match JSON.stringify's failure.
	yield JSON.stringify(value)
}

const escapeChars: Record<string, number> = {
	'"': 0x22,
	'\\': 0x5c,
	'/': 0x2f,
	b: 0x08,
	f: 0x0c,
	n: 0x0a,
	r: 0x0d,
	t: 0x09,
}

/** Read one logical UTF-16 code unit of a JSON string body at `index`. */
function readStringUnit(
	text: string,
	index: number,
): { code: number; next: number } | null {
	if (index >= text.length) return null
	const char = text[index]!
	if (char !== '\\') return { code: text.charCodeAt(index), next: index + 1 }
	const escape = text[index + 1]
	if (escape === undefined) return null
	if (escape === 'u') {
		const hex = text.slice(index + 2, index + 6)
		if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null
		return { code: Number.parseInt(hex, 16), next: index + 6 }
	}
	const code = escapeChars[escape]
	return code === undefined ? null : { code, next: index + 2 }
}

function isJsonWhitespace(code: number) {
	return code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09
}

/**
 * True when `text` is the same JSON as `value`, allowing whitespace and
 * escape-style differences (for example Go's `\u003c` for `<`). It compares
 * against streamed pieces and never builds a second copy of the value.
 */
export function isJsonMirrorOf(text: string, value: unknown) {
	let cursor = 0
	const skipWhitespace = () => {
		while (cursor < text.length && isJsonWhitespace(text.charCodeAt(cursor))) {
			cursor++
		}
	}
	for (const piece of jsonPieces(value)) {
		skipWhitespace()
		if (piece.startsWith('"')) {
			if (text[cursor] !== '"') return false
			cursor++
			// Compare decoded code units between the quotes.
			let index = 1
			const end = piece.length - 1
			while (index < end) {
				const expected = readStringUnit(piece, index)
				const actual = readStringUnit(text, cursor)
				if (!expected || !actual || expected.code !== actual.code) {
					return false
				}
				index = expected.next
				cursor = actual.next
			}
			if (text[cursor] !== '"') return false
			cursor++
			continue
		}
		for (let index = 0; index < piece.length; index++) {
			if (text.charCodeAt(cursor) !== piece.charCodeAt(index)) return false
			cursor++
		}
	}
	skipWhitespace()
	return cursor === text.length
}

/** Drop only a successful result's JSON text copy of `structuredContent`. */
export function deduplicateMcpResult(result: CallToolResult): CallToolResult {
	if (result.isError || !isRecord(result.structuredContent)) return result
	const structured = result.structuredContent
	const content = result.content.filter(
		(block) => block.type !== 'text' || !isJsonMirrorOf(block.text, structured),
	)
	return content.length === result.content.length
		? result
		: { ...result, content }
}

// V8 stores a string one-byte only when every code unit is Latin-1. JSON
// string pieces escape everything below U+0020, so the class starts there.
const nonLatin1 = /[^\u0020-\u00ff]/

/**
 * Upper bound on the V8 structured-clone size of a JSON-shaped value, from
 * its JSON pieces: two bytes per code unit for strings V8 stores two-byte,
 * plus per-value tag/length overhead (numbers clone as 8-byte doubles).
 */
function pieceCloneBytes(piece: string) {
	const first = piece.charCodeAt(0)
	if (first === 0x22) {
		return 6 + (nonLatin1.test(piece) ? 2 : 1) * piece.length
	}
	if (first === 0x2d || (first >= 0x30 && first <= 0x39)) return 10
	return piece.length + 2
}

export function measureMcpResult(value: unknown) {
	let bytes = 0
	let chars = 0
	let cloneBytes = 0
	for (const piece of jsonPieces(value)) {
		bytes += utf8ByteLength(piece)
		chars += piece.length
		cloneBytes += pieceCloneBytes(piece)
	}
	return { bytes, chars, cloneBytes }
}

const omitted = '[omitted; read saved result]'

/** Bounded head+tail previews; the exact value stays in the saved JSON. */
function previewValue(
	value: unknown,
	budget: { chars: number; nodes: number },
	depth = 0,
): unknown {
	if (budget.chars <= 0 || --budget.nodes <= 0 || depth >= 12) return omitted
	if (typeof value === 'string') {
		const take = Math.min(2048, budget.chars)
		budget.chars -= Math.min(value.length, take)
		if (value.length <= take) return value
		const half = Math.floor(take / 2)
		if (half === 0) return omitted
		return `${value.slice(0, half)}\n[${value.length - half * 2} UTF-16 code units omitted; read saved result]\n${value.slice(-half)}`
	}
	if (Array.isArray(value)) {
		const items =
			value.length > 20
				? [
						...value.slice(0, 10),
						'[middle items omitted; read saved result]',
						...value.slice(-10),
					]
				: value
		const preview: Array<unknown> = []
		for (const item of items) {
			if (budget.nodes <= 0) {
				preview.push('[remaining items omitted; read saved result]')
				break
			}
			preview.push(previewValue(item, budget, depth + 1))
		}
		return preview
	}
	if (isRecord(value)) {
		const entries = Object.entries(value)
		const selected =
			entries.length > 40
				? [...entries.slice(0, 20), ...entries.slice(-20)]
				: entries
		const preview: Array<[string, unknown]> = []
		for (const [key, entry] of selected) {
			if (budget.nodes <= 0) break
			preview.push([
				key.length > 128 ? `${key.slice(0, 64)}…${key.slice(-64)}` : key,
				previewValue(entry, budget, depth + 1),
			])
		}
		return Object.fromEntries(preview)
	}
	return value
}

/** Runs inside the hub so no oversized value crosses Durable Object RPC. */
export function prepareMcpResult(
	input: McpResultScope & {
		result: CallToolResult
		store: McpResultStore
	},
): CallToolResult {
	const result = deduplicateMcpResult(input.result)
	const { bytes, chars, cloneBytes } = measureMcpResult(result)
	if (
		cloneBytes <= mcpResultRpcBudgetBytes &&
		!downstreamMcpContentExceedsSizeLimits(result.content)
	) {
		return result
	}
	if (bytes > mcpResultMaxStoredBytes) {
		throw new Error(
			`MCP tool result is ${bytes} bytes after deduplication; Kody can retain at most ${mcpResultMaxStoredBytes} bytes. Narrow the query, lower the tool's message/result limit, or fetch individual records. The tool has already run; do not automatically retry a mutating tool.`,
		)
	}
	let saved: { handle: string; expiresAt: number }
	try {
		saved = input.store.save({
			serverId: input.serverId,
			packageId: input.packageId,
			pieces: () => jsonPieces(result),
			bytes,
			chars,
		})
	} catch (cause) {
		throw new Error(
			'The MCP tool ran, but Kody could not retain its large result. Narrow the query or fetch individual records. Do not automatically retry a mutating tool.',
			{ cause },
		)
	}
	return {
		...(result.isError ? { isError: true } : {}),
		content: [
			{
				type: 'text',
				text: `Large MCP result saved (${bytes} bytes). This is a head+tail preview, not the complete result. Read the original JSON with kody.mcpServerResultRead({ server: ${JSON.stringify(input.serverId)}, handle: ${JSON.stringify(saved.handle)}, offset: 0 }) and follow nextOffset. The handle expires at ${new Date(saved.expiresAt).toISOString()}.`,
			},
		],
		structuredContent: {
			_kodyLargeResult: {
				...saved,
				bytes,
				totalChars: chars,
				server: input.serverId,
				readCapability: 'mcpServerResultRead',
				format:
					'CallToolResult JSON; a successful result’s duplicate JSON text copy of structuredContent is removed',
				truncated: true,
			},
			preview: previewValue(result.structuredContent ?? result, {
				chars: 12_000,
				nodes: 128,
			}),
		},
	}
}
