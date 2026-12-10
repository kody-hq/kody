import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	scryptSync,
} from 'node:crypto'
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { apiTokenFileStorePath } from '../api-token-store.js'
import {
	type AsyncKeyringEntry,
	KeychainTimeoutError,
	createAsyncKeyringEntry,
} from '../keyring-entry.js'

const contextKeyPassphraseEnvVar = 'KODY_CONTEXT_KEY_PASSPHRASE'

export type StoredContext = {
	version: 1
	ecid: string
	name: string
	apiUrl: string
	orgSlug: string | null
	credentialAccount?: string
	credentialSource?: 'token'
	publicKeyJwk: { kty: 'OKP'; crv: 'Ed25519'; x: string }
}

type KeyFile = {
	version: 1
	wrap: 'keyring' | 'passphrase' | 'file'
	salt?: string
	iv: string
	tag: string
	data: string
}

/** Per-API-origin directory next to the CLI's other config files. */
export function contextsDir(apiUrl: string) {
	return join(dirname(apiTokenFileStorePath(apiUrl)), 'contexts')
}

export function contextDir(apiUrl: string, ecid: string) {
	if (!/^ec_[A-Za-z0-9_-]+$/.test(ecid)) {
		throw new Error(`Not an execution context id: ${ecid}`)
	}
	return join(contextsDir(apiUrl), ecid)
}

/** Where the daemon records the workerd processes its runs start. */
export function contextWorkersDir(apiUrl: string, ecid: string) {
	return join(contextDir(apiUrl, ecid), 'workers')
}

export type WrappingKeySource = {
	kind: 'keyring' | 'passphrase' | 'file'
	/** Unwraps the AES key; keyring and file sources ignore `salt`. */
	key(salt: Buffer | null): Promise<Buffer>
	salt?: Buffer
}

/**
 * Resolve a keyring or passphrase wrapping key. The private key is encrypted
 * at rest with AES-256-GCM. On macOS the keyring path is async: it can print a
 * Keychain wait notice, time out (`KeychainTimeoutError`), and be killed on
 * signals. A passphrase in KODY_CONTEXT_KEY_PASSPHRASE uses scrypt. With
 * neither, refuse. File wrapping is `fileWrappingKey` (stored `wrap: 'file'`).
 */
export function resolveWrappingKey(input: {
	ecid: string
	env?: NodeJS.ProcessEnv
	create: boolean
	keyringFactory?: (account: string) => AsyncKeyringEntry
}): WrappingKeySource {
	const env = input.env ?? process.env
	const passphrase = env[contextKeyPassphraseEnvVar]
	if (passphrase) {
		return {
			kind: 'passphrase',
			key: async (salt) =>
				scryptSync(passphrase, salt ?? Buffer.alloc(16), 32, {
					N: 1 << 15,
					r: 8,
					p: 1,
					maxmem: 64 * 1024 * 1024,
				}),
		}
	}
	const account = `execution-context:${input.ecid}`
	let entry: AsyncKeyringEntry
	try {
		entry = input.keyringFactory
			? input.keyringFactory(account)
			: createAsyncKeyringEntry(account)
	} catch {
		throw noWrappingKeyError()
	}
	return {
		kind: 'keyring',
		key: async () => {
			let stored: string | null = null
			try {
				stored = await entry.getPassword()
			} catch (error) {
				if (error instanceof KeychainTimeoutError) throw error
				stored = null
			}
			if (stored) return Buffer.from(stored, 'base64url')
			if (!input.create) {
				throw new Error(
					'The key for this execution context is missing from the OS keyring. Re-register the machine with `kody context register`.',
				)
			}
			const fresh = randomBytes(32)
			try {
				await entry.setPassword(fresh.toString('base64url'))
			} catch (error) {
				if (error instanceof KeychainTimeoutError) throw error
				throw noWrappingKeyError()
			}
			return fresh
		},
	}
}

/**
 * A wrapping key kept in a 600-permission file next to the encrypted key.
 * Only the file permissions of this user account protect it. It exists for
 * background services on machines where no OS keyring is unlocked (a Linux
 * server after reboot), so the service never needs a passphrase.
 */
export function fileWrappingKeyPath(apiUrl: string, ecid: string) {
	return join(contextDir(apiUrl, ecid), 'wrapping-key')
}

export function fileWrappingKey(input: {
	apiUrl: string
	ecid: string
	create: boolean
}): WrappingKeySource {
	const path = fileWrappingKeyPath(input.apiUrl, input.ecid)
	return {
		kind: 'file',
		key: async () => {
			if (existsSync(path)) {
				return Buffer.from(readFileSync(path, 'utf8').trim(), 'base64url')
			}
			if (!input.create) {
				throw new Error(
					`The file key for this execution context is missing (${path}). Re-register the machine with \`kody connect\`.`,
				)
			}
			const fresh = randomBytes(32)
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
			writeFileSync(path, `${fresh.toString('base64url')}\n`, { mode: 0o600 })
			chmodSync(path, 0o600)
			return fresh
		},
	}
}

/** How the stored private key is wrapped, without decrypting it. */
export function storedKeyWrap(apiUrl: string, ecid: string) {
	try {
		const file = JSON.parse(
			readFileSync(join(contextDir(apiUrl, ecid), 'key.enc'), 'utf8'),
		) as KeyFile
		return file.wrap
	} catch {
		return null
	}
}

/** The wrapping key that opens this context's stored key. */
export function wrappingKeyForStoredContext(input: {
	apiUrl: string
	ecid: string
	env?: NodeJS.ProcessEnv
}) {
	return storedKeyWrap(input.apiUrl, input.ecid) === 'file'
		? fileWrappingKey({ ...input, create: false })
		: resolveWrappingKey({
				ecid: input.ecid,
				create: false,
				...(input.env ? { env: input.env } : {}),
			})
}

/** Re-encrypts the stored private key under another wrapping key. */
export async function rewrapContextKey(input: {
	apiUrl: string
	ecid: string
	from: WrappingKeySource
	to: WrappingKeySource
}) {
	const dir = contextDir(input.apiUrl, input.ecid)
	const keyPath = join(dir, 'key.enc')
	const file = JSON.parse(readFileSync(keyPath, 'utf8')) as KeyFile
	const privateJwk = await decryptPrivateKey(file, input.from)
	const next = `${keyPath}.next`
	writeFileSync(
		next,
		JSON.stringify(await encryptPrivateKey(privateJwk, input.to)),
		{ mode: 0o600 },
	)
	chmodSync(next, 0o600)
	renameSync(next, keyPath)
}

function noWrappingKeyError() {
	return new Error(
		`No OS keyring is available to protect this machine's execution context key. Set ${contextKeyPassphraseEnvVar} to a strong passphrase and retry.`,
	)
}

export async function encryptPrivateKey(
	privateJwk: unknown,
	wrapping: WrappingKeySource,
): Promise<KeyFile> {
	const salt = wrapping.kind === 'passphrase' ? randomBytes(16) : null
	const key = await wrapping.key(salt)
	const iv = randomBytes(12)
	const cipher = createCipheriv('aes-256-gcm', key, iv)
	const data = Buffer.concat([
		cipher.update(JSON.stringify(privateJwk), 'utf8'),
		cipher.final(),
	])
	return {
		version: 1,
		wrap: wrapping.kind,
		...(salt ? { salt: salt.toString('base64url') } : {}),
		iv: iv.toString('base64url'),
		tag: cipher.getAuthTag().toString('base64url'),
		data: data.toString('base64url'),
	}
}

export async function decryptPrivateKey(
	file: KeyFile,
	wrapping: WrappingKeySource,
): Promise<unknown> {
	if (file.wrap !== wrapping.kind) {
		throw new Error(
			file.wrap === 'passphrase'
				? `This context key is protected by a passphrase. Set ${contextKeyPassphraseEnvVar}.`
				: file.wrap === 'file'
					? 'This context key is protected by a file key.'
					: `This context key is protected by the OS keyring. Unset ${contextKeyPassphraseEnvVar}.`,
		)
	}
	const key = await wrapping.key(
		file.salt ? Buffer.from(file.salt, 'base64url') : null,
	)
	const decipher = createDecipheriv(
		'aes-256-gcm',
		key,
		Buffer.from(file.iv, 'base64url'),
	)
	decipher.setAuthTag(Buffer.from(file.tag, 'base64url'))
	try {
		const plain = Buffer.concat([
			decipher.update(Buffer.from(file.data, 'base64url')),
			decipher.final(),
		])
		return JSON.parse(plain.toString('utf8'))
	} catch {
		throw new Error(
			'Could not decrypt the execution context key. The passphrase, keyring entry, or file key does not match.',
		)
	}
}

export async function saveContext(input: {
	context: StoredContext
	privateJwk: unknown
	wrapping: WrappingKeySource
}) {
	const dir = contextDir(input.context.apiUrl, input.context.ecid)
	mkdirSync(dir, { recursive: true, mode: 0o700 })
	const keyPath = join(dir, 'key.enc')
	writeFileSync(
		keyPath,
		JSON.stringify(await encryptPrivateKey(input.privateJwk, input.wrapping)),
		{ mode: 0o600 },
	)
	chmodSync(keyPath, 0o600)
	writeFileSync(
		join(dir, 'context.json'),
		`${JSON.stringify(input.context, null, 2)}\n`,
		{ mode: 0o600 },
	)
}

/** Updates the stored name after the context was renamed in Kody. */
export function renameStoredContext(
	apiUrl: string,
	ecid: string,
	name: string,
) {
	const stored = readStoredContext(apiUrl, ecid)
	if (!stored || stored.name === name) return
	const path = join(contextDir(apiUrl, ecid), 'context.json')
	// Renamed into place, so a failed write never leaves the metadata unreadable.
	const temp = `${path}.${process.pid}.tmp`
	writeFileSync(temp, `${JSON.stringify({ ...stored, name }, null, 2)}\n`, {
		mode: 0o600,
	})
	renameSync(temp, path)
}

/** The stored context metadata, without touching its key. */
export function readStoredContext(apiUrl: string, ecid: string) {
	try {
		return JSON.parse(
			readFileSync(join(contextDir(apiUrl, ecid), 'context.json'), 'utf8'),
		) as StoredContext
	} catch {
		return null
	}
}

export async function loadContext(input: {
	apiUrl: string
	ecid: string
	wrapping: WrappingKeySource
}): Promise<{ context: StoredContext; privateJwk: unknown }> {
	const dir = contextDir(input.apiUrl, input.ecid)
	const context = JSON.parse(
		readFileSync(join(dir, 'context.json'), 'utf8'),
	) as StoredContext
	const file = JSON.parse(readFileSync(join(dir, 'key.enc'), 'utf8')) as KeyFile
	return { context, privateJwk: await decryptPrivateKey(file, input.wrapping) }
}
