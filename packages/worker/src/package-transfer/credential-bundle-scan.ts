import {
	parseBasicAuthSecretPlaceholders,
	parseSecretPlaceholders,
} from '#worker/secrets/placeholders.ts'
import { readPublishedPayloadStream } from '#worker/package-runtime/published-payload-kv.ts'

const decodeWindowBytes = 64 * 1024
const maxBundleScanBytes = 32 * 1024 * 1024

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function createCredentialBundleScanner(input: {
	placeholderNames: ReadonlySet<string>
	literalNames: ReadonlyArray<string>
}) {
	const maxWord = [...input.placeholderNames].reduce(
		(max, name) => Math.max(max, name.length),
		'secret-basic'.length,
	)
	const maxLiteral = input.literalNames.reduce(
		(max, name) => Math.max(max, name.length + 2),
		0,
	)
	const literalPattern = maxLiteral
		? new RegExp(
				`(['"\`])(${input.literalNames
					.toSorted((a, b) => b.length - a.length || a.localeCompare(b))
					.map(escapeRegExp)
					.join('|')})\\1`,
				'g',
			)
		: null
	return async (kv: KVNamespace, key: string, signal: AbortSignal) => {
		const stream = await readPublishedPayloadStream(kv, key)
		if (signal.aborted) {
			await stream?.cancel(signal.reason)
			signal.throwIfAborted()
		}
		if (!stream) return 'missing' as const
		const placeholders = new Set<string>()
		const userScoped = new Set<string>()
		const literals = new Set<string>()
		const addName = (name: string, scope: string | null) => {
			if (!input.placeholderNames.has(name)) return
			if (scope === 'user') userScoped.add(name)
			else if (scope !== 'session' && scope !== 'package')
				placeholders.add(name)
		}
		const scanPlaceholders = createPlaceholderScanner(maxWord, addName)
		let literalTail = ''
		function scanLiterals(text: string, done: boolean) {
			if (!literalPattern) return
			const window = literalTail + text
			const safeStart = done
				? window.length
				: Math.max(0, window.length - maxLiteral + 1)
			let consumed = safeStart
			for (const match of window.matchAll(literalPattern)) {
				if (match.index >= safeStart) break
				literals.add(match[2]!)
				consumed = Math.max(consumed, match.index + match[0].length)
			}
			literalTail = window.slice(consumed)
		}
		const reader = stream.getReader()
		const cancel = () => {
			// The deadline already reports this read as failed.
			reader.cancel(signal.reason).catch(() => {})
		}
		signal.addEventListener('abort', cancel, { once: true })
		const decoder = new TextDecoder()
		let bytes = 0
		try {
			while (true) {
				const next = await reader.read()
				if (next.done) {
					const text = decoder.decode()
					scanPlaceholders(text)
					scanLiterals(text, true)
					return bytes > 0
						? { placeholders, userScoped, literals }
						: ('missing' as const)
				}
				bytes += next.value.byteLength
				if (bytes > maxBundleScanBytes) {
					await reader.cancel()
					return 'oversized' as const
				}
				for (
					let offset = 0;
					offset < next.value.length;
					offset += decodeWindowBytes
				) {
					const text = decoder.decode(
						next.value.subarray(offset, offset + decodeWindowBytes),
						{ stream: true },
					)
					scanPlaceholders(text)
					scanLiterals(text, false)
				}
			}
		} finally {
			signal.removeEventListener('abort', cancel)
			reader.releaseLock()
		}
	}
}

function createPlaceholderScanner(
	maxWord: number,
	addName: (name: string, scope: string | null) => void,
) {
	const identifier = /[a-zA-Z0-9._-]+/y
	// Each grammar has at most two unbounded fields; fixed syntax fits in 64.
	const maxBody = 2 * (maxWord + 1) + 64
	let prefix = ''
	let body: string | null = null
	let closing = false
	let word = ''
	let wordHasDot = false
	function finishWord() {
		// Beyond every relevant name. Keep dot validity for opaque refs, whose
		// grammar disallows dots even though names allow them.
		const compact =
			word.length > maxWord
				? 'x'.repeat(maxWord) + (wordHasDot ? '.' : 'x')
				: word
		const result = body! + compact
		word = ''
		wordHasDot = false
		return result
	}
	function reset() {
		body = null
		closing = false
		word = ''
		wordHasDot = false
	}
	return (chunk: string) => {
		const text = prefix + chunk
		prefix = ''
		let offset = 0
		while (offset < text.length) {
			if (body === null) {
				const open = text.indexOf('{{', offset)
				if (open === -1) {
					if (text.endsWith('{')) prefix = '{'
					break
				}
				body = ''
				offset = open + 2
				continue
			}
			const char = text[offset]!
			if (char === '{') {
				if (body === '' && word === '' && !closing) offset += 1
				else reset()
				continue
			}
			if (closing) {
				if (char === '}') {
					const token = `{{${body}}}`
					for (const secret of parseSecretPlaceholders(token))
						addName(secret.name, secret.scope)
					for (const basic of parseBasicAuthSecretPlaceholders(token)) {
						addName(basic.username.name, basic.scope)
						addName(basic.password.name, basic.scope)
					}
				}
				reset()
				offset += 1
				continue
			}
			identifier.lastIndex = offset
			const name = identifier.exec(text)
			if (name) {
				word += name[0].slice(0, maxWord + 1 - word.length)
				wordHasDot ||= name[0].includes('.')
				offset = identifier.lastIndex
				continue
			}
			if (char === '}') {
				body = finishWord()
				closing = true
			} else if ('|:=,'.includes(char)) {
				body = finishWord() + char
				if (body.length > maxBody) reset()
			} else reset()
			offset += 1
		}
	}
}
