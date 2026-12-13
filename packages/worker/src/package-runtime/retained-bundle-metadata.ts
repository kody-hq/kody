import { readPublishedPayloadStream } from './published-payload-kv.ts'

const identityFields = new Set([
	'version',
	'sourceId',
	'publishedCommit',
	'kind',
	'artifactName',
	'entryPoint',
	'remixVersion',
	'remixUiVersion',
])
const identityLimit = 4 * 1024
const dependenciesLimit = 128 * 1024
const maxDepth = 64
const maxSkippedDepth = 16 * 1024

export async function readRetainedBundleMetadata(
	kv: KVNamespace,
	key: string,
	signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
	const stream = await readPublishedPayloadStream(kv, key)
	if (!stream) return null
	const reader = stream.getReader()
	// The stream may already be errored; cancellation must not mask the read error.
	const cancel = () => reader.cancel().catch(() => {})
	signal.addEventListener('abort', cancel, { once: true })
	try {
		return await projectMetadata(reader, signal)
	} finally {
		signal.removeEventListener('abort', cancel)
		await cancel()
		reader.releaseLock()
	}
}

// Validate the whole JSON envelope, including skipped values and the closing
// delimiter. Large module and Wasm strings are consumed without retaining them.
async function projectMetadata(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	signal: AbortSignal,
) {
	const decoder = new TextDecoder('utf-8', { fatal: true })
	let buffer = ''
	let offset = 0
	let finished = false
	let capture: { text: string; limit: number } | undefined
	const output: Record<string, unknown> = Object.create(null)
	const whitespace = /[\x20\t\n\r]+/y
	// oxlint-disable-next-line eslint/no-control-regex -- JSON forbids unescaped control characters.
	const stringBody = /[^"\\\x00-\x1f]+/y
	const scalarBody = /[^,\]}\x20\t\n\r]+/y

	function invalid(): never {
		throw new SyntaxError('Invalid retained bundle JSON.')
	}

	async function peek() {
		while (offset === buffer.length && !finished) {
			signal.throwIfAborted()
			const next = await reader.read()
			signal.throwIfAborted()
			finished = next.done
			buffer = decoder.decode(next.value, { stream: !finished })
			offset = 0
		}
		return buffer[offset]
	}

	function consume(length: number) {
		if (capture) {
			if (capture.text.length + length > capture.limit) {
				throw new Error('Retained bundle metadata exceeds its read budget.')
			}
			capture.text += buffer.slice(offset, offset + length)
		}
		offset += length
	}

	function match(pattern: RegExp) {
		pattern.lastIndex = offset
		if (!pattern.test(buffer)) return false
		consume(pattern.lastIndex - offset)
		return true
	}

	async function spaced() {
		while ((await peek()) !== undefined && match(whitespace)) {
			// Whitespace may span chunks.
		}
		return buffer[offset]
	}

	function expectChar(char: string | undefined, expected: string) {
		if (char !== expected) invalid()
		consume(1)
	}

	async function string() {
		expectChar(await peek(), '"')
		for (;;) {
			const char = await peek()
			if (match(stringBody)) continue
			if (char === '"') {
				consume(1)
				return
			}
			if (char !== '\\') invalid()
			consume(1)
			const escape = await peek()
			if (!escape || !'"\\/bfnrtu'.includes(escape)) invalid()
			consume(1)
			if (escape === 'u') {
				for (let i = 0; i < 4; i++) {
					const hex = await peek()
					if (!hex || !/^[0-9a-f]$/i.test(hex)) invalid()
					consume(1)
				}
			}
		}
	}

	async function scalar() {
		let token = ''
		while ((await peek()) !== undefined) {
			const start = offset
			if (!match(scalarBody)) break
			if (token.length + offset - start > 128) invalid()
			token += buffer.slice(start, offset)
		}
		if (
			!/^(?:null|false|true|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(
				token,
			)
		)
			invalid()
	}

	async function value(): Promise<void> {
		const stack: Array<'}' | ']'> = []
		for (;;) {
			if (capture && stack.length >= maxDepth) invalid()
			const first = await spaced()
			if (first === '{' || first === '[') {
				consume(1)
				const close = first === '{' ? '}' : ']'
				if ((await spaced()) !== close) {
					if (stack.length >= maxSkippedDepth) {
						throw new Error('Retained bundle JSON exceeds its nesting budget.')
					}
					stack.push(close)
					if (close === '}') {
						await string()
						expectChar(await spaced(), ':')
					}
					continue
				}
				consume(1)
			} else if (first === '"') {
				await string()
			} else {
				await scalar()
			}

			while (stack.length > 0) {
				const close = stack.at(-1)!
				const next = await spaced()
				if (next === close) {
					consume(1)
					stack.pop()
					continue
				}
				expectChar(next, ',')
				await spaced()
				if (close === '}') {
					await string()
					expectChar(await spaced(), ':')
				}
				break
			}
			if (stack.length === 0) return
		}
	}

	async function readCaptured(
		limit: number,
		read: () => Promise<void>,
	): Promise<unknown> {
		capture = { text: '', limit }
		await read()
		const text = capture.text
		capture = undefined
		return JSON.parse(text)
	}

	expectChar(await spaced(), '{')
	if ((await spaced()) !== '}') {
		for (;;) {
			const name = await readCaptured(identityLimit, string)
			if (typeof name !== 'string') invalid()
			expectChar(await spaced(), ':')
			const first = await spaced()
			if (
				name === 'dependencies' ||
				name === 'modules' ||
				identityFields.has(name)
			) {
				if (Object.hasOwn(output, name)) invalid()
				if (name === 'modules') {
					output[name] = first === '{' ? {} : null
					await value()
				} else {
					output[name] = await readCaptured(
						name === 'dependencies' ? dependenciesLimit : identityLimit,
						value,
					)
				}
			} else {
				await value()
			}
			if ((await spaced()) === '}') break
			expectChar(buffer[offset], ',')
			await spaced()
		}
	}
	consume(1)
	if ((await spaced()) !== undefined) invalid()
	return output
}
