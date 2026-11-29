import * as Effect from 'effect/Effect'
import { toHex } from './hex.ts'
import { timingSafeEqualBytes } from './timing-safe.ts'
import { webCrypto } from './web-crypto.ts'

const passwordHashPrefix = 'pbkdf2_sha256'
const passwordSaltBytes = 16
const passwordHashBytes = 32
// Iterations used when creating new hashes. Cloudflare's production Workers
// runtime rejects PBKDF2 above 100,000 iterations (crypto.subtle.deriveBits
// throws NotSupportedError; local workerd does not enforce the cap), so this
// is the maximum strength available on Workers. Older (lower-iteration)
// hashes still verify and are transparently upgraded on successful login.
const passwordHashIterations = 100_000
// Ceiling on iterations accepted during verification. Anything above the
// Workers runtime cap can never derive successfully in production, so such
// hashes are rejected up front instead of throwing inside deriveBits.
const maxAcceptedPasswordHashIterations = 100_000

function fromHex(value: string): Uint8Array<ArrayBuffer> | null {
	const normalized = value.trim().toLowerCase()
	if (!/^[0-9a-f]+$/.test(normalized) || normalized.length % 2 !== 0) {
		return null
	}
	const bytes = new Uint8Array(normalized.length / 2)
	for (let index = 0; index < normalized.length; index += 2) {
		const byte = Number.parseInt(normalized.slice(index, index + 2), 16)
		if (Number.isNaN(byte)) return null
		bytes[index / 2] = byte
	}
	return bytes
}

const derivePasswordKey = Effect.fn('password-hash.derivePasswordKey')(
	function* (
		password: string,
		salt: Uint8Array<ArrayBuffer>,
		iterations: number,
		length: number,
	) {
		const key = yield* webCrypto('crypto.subtle.importKey', () =>
			crypto.subtle.importKey(
				'raw',
				new TextEncoder().encode(password),
				'PBKDF2',
				false,
				['deriveBits'],
			),
		)
		const derivedBits = yield* webCrypto('crypto.subtle.deriveBits', () =>
			crypto.subtle.deriveBits(
				{
					name: 'PBKDF2',
					salt,
					iterations,
					hash: 'SHA-256',
				},
				key,
				length * 8,
			),
		)
		return new Uint8Array(derivedBits)
	},
)

export const createPasswordHash = Effect.fn('password-hash.createPasswordHash')(
	function* (password: string) {
		const salt = new Uint8Array(new ArrayBuffer(passwordSaltBytes))
		crypto.getRandomValues(salt)
		const hash = yield* derivePasswordKey(
			password,
			salt,
			passwordHashIterations,
			passwordHashBytes,
		)
		return `${passwordHashPrefix}$${passwordHashIterations}$${toHex(salt)}$${toHex(
			hash,
		)}`
	},
)

export function passwordHashNeedsUpgrade(storedHash: string): boolean {
	const normalizedHash = storedHash.trim()
	if (!normalizedHash.startsWith(`${passwordHashPrefix}$`)) return false
	const iterationsRaw = normalizedHash.split('$')[1]
	if (!iterationsRaw || !/^\d+$/.test(iterationsRaw)) return false
	const iterations = Number(iterationsRaw)
	if (!Number.isSafeInteger(iterations) || iterations < 1) return false
	return iterations < passwordHashIterations
}

export const verifyPassword = Effect.fn('password-hash.verifyPassword')(
	function* (password: string, storedHash: string) {
		if (!storedHash) {
			return false
		}
		const normalizedHash = storedHash.trim()
		if (normalizedHash.startsWith(`${passwordHashPrefix}$`)) {
			const [prefix, iterationsRaw, saltHex, hashHex, ...extra] =
				normalizedHash.split('$')
			if (prefix !== passwordHashPrefix || extra.length > 0) {
				return false
			}
			if (!iterationsRaw || !/^\d+$/.test(iterationsRaw)) return false
			const iterations = Number(iterationsRaw)
			const salt = saltHex ? fromHex(saltHex) : null
			const hash = hashHex ? fromHex(hashHex) : null
			if (
				!Number.isSafeInteger(iterations) ||
				iterations < 1 ||
				!salt ||
				!hash
			) {
				return false
			}
			if (iterations > maxAcceptedPasswordHashIterations) {
				return false
			}
			const derived = yield* derivePasswordKey(
				password,
				salt,
				iterations,
				hash.length,
			)
			return timingSafeEqualBytes(derived, hash)
		}

		return false
	},
)
