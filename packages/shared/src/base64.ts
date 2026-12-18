type Base64Options = {
	alphabet?: 'base64' | 'base64url'
	omitPadding?: boolean
}

type Uint8ArrayWithBase64 = Uint8Array & {
	toBase64?: (options?: Base64Options) => string
}

type Uint8ArrayConstructorWithBase64 = Uint8ArrayConstructor & {
	fromBase64?: (
		value: string,
		options?: Base64Options,
	) => Uint8Array<ArrayBuffer>
}

const base64ChunkSize = 0x8000
const utf8Encoder = new TextEncoder()

export function bytesToBase64(bytes: Uint8Array) {
	const nativeToBase64 = (bytes as Uint8ArrayWithBase64).toBase64
	if (typeof nativeToBase64 === 'function') {
		return nativeToBase64.call(bytes)
	}
	if (bytes.byteLength === 0) return ''
	const parts: Array<string> = []
	for (let offset = 0; offset < bytes.byteLength; offset += base64ChunkSize) {
		parts.push(
			String.fromCharCode.apply(
				null,
				bytes.subarray(
					offset,
					offset + base64ChunkSize,
				) as unknown as Array<number>,
			),
		)
	}
	return btoa(parts.join(''))
}

export function base64ToBytes(value: string) {
	const nativeFromBase64 = (Uint8Array as Uint8ArrayConstructorWithBase64)
		.fromBase64
	if (typeof nativeFromBase64 === 'function') {
		return nativeFromBase64(value)
	}
	const binary = atob(value)
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes
}

export function bytesToBase64Url(bytes: Uint8Array) {
	const nativeToBase64 = (bytes as Uint8ArrayWithBase64).toBase64
	if (typeof nativeToBase64 === 'function') {
		return nativeToBase64.call(bytes, {
			alphabet: 'base64url',
			omitPadding: true,
		})
	}
	return bytesToBase64(bytes)
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '')
}

export function base64UrlToBytes(value: string) {
	const nativeFromBase64 = (Uint8Array as Uint8ArrayConstructorWithBase64)
		.fromBase64
	if (typeof nativeFromBase64 === 'function') {
		if (!value.includes('+') && !value.includes('/')) {
			return nativeFromBase64(value, { alphabet: 'base64url' })
		}
		const normalized = value.replaceAll('-', '+').replaceAll('_', '/')
		return nativeFromBase64(normalized)
	}
	const normalized = value.replaceAll('-', '+').replaceAll('_', '/')
	const padded = normalized.padEnd(
		normalized.length + ((4 - (normalized.length % 4)) % 4),
		'=',
	)
	return base64ToBytes(padded)
}

export function utf8ToBase64Url(value: string) {
	return bytesToBase64Url(utf8Encoder.encode(value))
}
