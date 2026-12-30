const fnv1a32OffsetBasis = 2_166_136_261

/**
 * FNV-1a over UTF-16 code units. Pass an earlier result as `state` to continue
 * it: `fnv1a32(b, fnv1a32(a))` equals `fnv1a32(a + b)`.
 */
export function fnv1a32(input: string, state = fnv1a32OffsetBasis) {
	let hash = state
	for (let index = 0; index < input.length; index += 1) {
		hash ^= input.charCodeAt(index)
		hash = Math.imul(hash, 16_777_619)
	}
	return hash >>> 0
}

export function fnv1a32Hex(input: string) {
	return fnv1a32(input).toString(16).padStart(8, '0')
}
