export const defaultExecutionResponseLimitBytes = 102_400

export function limitExecutionResultValue(
	value: unknown,
	responseLimitBytes: number,
) {
	if (typeof value === 'string') {
		const returnedBytes = getUtf8ByteLength(value)
		if (returnedBytes <= responseLimitBytes) {
			return {
				value,
				displayText: value,
				returnedBytes,
				truncated: false,
			} as const
		}
		const note = `Returned value was ${returnedBytes.toLocaleString()} bytes, exceeding responseLimit ${responseLimitBytes.toLocaleString()} bytes; output was truncated. Project fields before returning.`
		return {
			value: truncateUtf8String(value, responseLimitBytes),
			returnedBytes,
			truncated: true,
			note,
		} as const
	}

	const compactSerialized = JSON.stringify(value) ?? 'undefined'
	const returnedBytes = getUtf8ByteLength(compactSerialized)

	if (returnedBytes <= responseLimitBytes) {
		const prettySerialized = stringifyExecutionValueForOutput(value)
		return {
			value,
			displayText:
				getUtf8ByteLength(prettySerialized) <= responseLimitBytes
					? prettySerialized
					: compactSerialized,
			returnedBytes,
			truncated: false,
		} as const
	}

	const note = `Returned value was ${returnedBytes.toLocaleString()} bytes, exceeding responseLimit ${responseLimitBytes.toLocaleString()} bytes; output was truncated. Project fields before returning.`
	const truncatedValue = {
		truncated: true,
		type: describeExecutionValue(value),
	}

	return {
		value: truncatedValue,
		displayText: JSON.stringify(truncatedValue, null, 2) ?? 'undefined',
		returnedBytes,
		truncated: true,
		note,
	} as const
}

export function formatLimitedExecutionOutput(input: {
	value: unknown
	truncated: boolean
	note?: string
	displayText?: string
}) {
	const text =
		input.displayText ?? stringifyExecutionValueForOutput(input.value)
	if (!input.truncated) return text
	return `${text}\n\n--- TRUNCATED ---\n${input.note}`
}

/**
 * Applies the same result-size truncation contract as cloud `execute` to an
 * execution-context run result. Non-error results whose `structuredContent.result`
 * exceeds `responseLimitBytes` are truncated in place with `truncated: true`,
 * `returnedBytes`, and `note`, instead of failing with `payload_too_large`.
 */
export function limitExecutionContextRunResult<
	T extends {
		isError: boolean
		content: Array<unknown>
		structuredContent?: Record<string, unknown>
	},
>(
	result: T,
	responseLimitBytes = defaultExecutionResponseLimitBytes,
	options?: { structuredOnly?: boolean },
): T {
	if (options?.structuredOnly) result = { ...result, content: [] }
	if (result.isError) return result
	const structured = result.structuredContent
	if (!structured || !Object.hasOwn(structured, 'result')) return result
	if (structured.result === undefined) return result
	const limited = limitExecutionResultValue(
		structured.result,
		responseLimitBytes,
	)
	if (!limited.truncated) {
		const firstBlock = result.content[0]
		if (
			typeof firstBlock === 'object' &&
			firstBlock !== null &&
			'type' in firstBlock &&
			firstBlock.type === 'text' &&
			'text' in firstBlock &&
			firstBlock.text !== limited.displayText &&
			firstBlock.text === stringifyExecutionValueForOutput(structured.result)
		) {
			return {
				...result,
				content: [
					{ ...firstBlock, text: limited.displayText },
					...result.content.slice(1),
				],
			}
		}
		return result
	}
	const outputText = formatLimitedExecutionOutput(limited)
	const trailingBlocks = result.content.slice(1)
	return {
		...result,
		content: options?.structuredOnly
			? []
			: [{ type: 'text', text: outputText }, ...trailingBlocks],
		structuredContent: {
			...structured,
			result: limited.value,
			truncated: true,
			returnedBytes: limited.returnedBytes,
			note: limited.note,
		},
	}
}

export function stringifyExecutionValueForOutput(value: unknown) {
	if (typeof value === 'string') return value
	return JSON.stringify(value, null, 2) ?? 'undefined'
}

function truncateUtf8String(value: string, maxBytes: number) {
	const encoder = new TextEncoder()
	let usedBytes = 0
	let result = ''
	for (const character of value) {
		const characterBytes = encoder.encode(character).byteLength
		if (usedBytes + characterBytes > maxBytes) break
		result += character
		usedBytes += characterBytes
	}
	return result
}

function getUtf8ByteLength(value: string) {
	return new TextEncoder().encode(value).byteLength
}

function describeExecutionValue(value: unknown) {
	if (value === null) return 'null'
	if (Array.isArray(value)) return 'array'
	return typeof value
}
