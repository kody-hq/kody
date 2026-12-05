import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	constants,
	createHmac,
	createPrivateKey,
	createVerify,
	generateKeyPairSync,
	timingSafeEqual,
	verify,
} from 'node:crypto'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { seedActivatedPermissionCoverage } from '#worker/test-support/activated-permission-coverage.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { lookupSecretsThroughResolveSecret } from '#worker/test-support/secret-lookup.ts'
import { isMcpCallerError, McpCallerError } from '#mcp/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createSecretScopeUnavailableMessage } from '#mcp/secrets/errors.ts'
import * as secretService from '#mcp/secrets/service.ts'
import * as unresolvedSecret from '#mcp/secrets/unresolved-secret.ts'
import * as sealedToken from '#worker/credentials/sealed-token.ts'
import * as anyHostCallers from '#worker/credentials/jwt-sign-any-host.ts'
import { jwtSignCapability } from './jwt-sign.ts'
import { decodeHmacKeyMaterial, extractSecretMaterial } from './jwt-signing.ts'

const pem = { type: 'pkcs8', format: 'pem' } as const
const spki = { type: 'spki', format: 'pem' } as const
const ctx = {
	env: {
		SENTRY_ENVIRONMENT: 'test',
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env,
	callerContext: createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://heykody.dev',
		user: {
			userId: personIdFromStored('user-123'),
			email: 'user@example.com',
			displayName: 'User',
		},
	}),
}
type SignInput = Parameters<typeof jwtSignCapability.handler>[0]

beforeAll(async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	ctx.env.APP_DB = db
	await provisionPersonalOrg(db, {
		stableUserId: 'user-123',
		username: 'user-123',
	})
	await seedActivatedPermissionCoverage(db, 'user-123')
	await upsertGrant({
		db,
		orgId: 'user-123',
		resourceType: 'credential',
		resourceId: 'cred-signing-key',
		family: 'secret',
		subject: { type: 'user', id: 'user-123' },
		preset: null,
		permissions: ['secret:use'],
		createdByUserId: 'user-123',
		audit: createTestOrgAuditWriter(),
	})
})

// Most cases sign without an https aud; pin the clock before enforcement
// and grandfather the caller so they keep running. The enforcement tests
// change both.
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(sealedToken.jwtSignSendToHostRequiredAt - 1)
	vi.spyOn(
		anyHostCallers,
		'isJwtSignAnyHostCallerGrandfathered',
	).mockResolvedValue(true)
})
afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
})

function createKeyPair() {
	return generateKeyPairSync('rsa', {
		modulusLength: 2048,
		publicKeyEncoding: spki,
		privateKeyEncoding: pem,
	})
}

function createEcKeyPair(namedCurve: 'prime256v1' | 'secp384r1' | 'secp521r1') {
	return generateKeyPairSync('ec', {
		namedCurve,
		publicKeyEncoding: spki,
		privateKeyEncoding: pem,
	})
}

function stubSecret(value: string | null) {
	return vi.spyOn(secretService, 'resolveSecret').mockResolvedValue({
		credentialId: value === null ? null : 'cred-signing-key',
		found: value !== null,
		value,
		scope: value === null ? null : 'user',
		allowedHosts: [],
		allowedPackages: [],
		placement: null,
	})
}

/** Signs, checks the result is sealed, and returns the JWT it sealed. */
async function signWith(
	value: string,
	input: SignInput,
	context: Parameters<typeof jwtSignCapability.handler>[1] = ctx,
) {
	stubSecret(value)
	const seal = vi.spyOn(sealedToken, 'sealToken')
	const result = await jwtSignCapability.handler(input, context)
	const sealedInput = seal.mock.calls.at(-1)?.[0]
	seal.mockRestore()
	if (!sealedInput) throw new Error('secretJwtSign returned an unsealed JWT.')
	expect(result.jwt).not.toContain(sealedInput.value)
	expect(result.jwt).toMatch(
		/^\{\{integration-token:kody-sealed\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\}\}$/,
	)
	return { ...result, jwt: sealedInput.value, sealedTo: sealedInput.to }
}

function decodeJwtPart(value: string | undefined) {
	return JSON.parse(
		Buffer.from(value ?? '', 'base64url').toString('utf8'),
	) as Record<string, unknown>
}

function jwtParts(jwt: string) {
	const [header, claims, signature] = jwt.split('.')
	return {
		header: decodeJwtPart(header),
		claims: decodeJwtPart(claims),
		data: `${header}.${claims}`,
		signature: Buffer.from(signature ?? '', 'base64url'),
	}
}

function verifyRsaJwt(jwt: string, publicKey: string, hash: string) {
	const { data, signature } = jwtParts(jwt)
	return createVerify(`RSA-${hash}`).update(data).verify(publicKey, signature)
}

function verifyHmacJwt(
	jwt: string,
	keyBytes: Uint8Array,
	hash: 'sha256' | 'sha384' | 'sha512',
) {
	const { data, signature } = jwtParts(jwt)
	const expected = createHmac(hash, keyBytes).update(data).digest()
	return (
		expected.length === signature.length && timingSafeEqual(expected, signature)
	)
}

function rejectsWithoutLeaking(fragment: string, leaked: string) {
	return (error: unknown) => {
		const message = error instanceof Error ? error.message : String(error)
		return message.includes(fragment) && !message.includes(leaked)
	}
}

test('secretJwtSign resolves keys and never leaks key material', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey, publicKey } = createKeyPair()
	const signed = await signWith(privateKey, {
		private_key_secret_name: 'serviceAccountKey',
		algorithm: 'RS256',
		header: { kid: 'key-1' },
		claims: {
			iss: 'service@example.com',
			sub: 'user@example.com',
			aud: 'https://example.com/token',
			iat: 1,
			exp: 3601,
		},
	})
	const rs256 = jwtParts(signed.jwt)
	expect(signed.jwt.split('.').every(Boolean)).toBe(true)
	expect(signed.algorithm).toBe('RS256')
	expect(rs256.header).toMatchObject({
		alg: 'RS256',
		typ: 'JWT',
		kid: 'key-1',
	})
	expect(rs256.claims).toMatchObject({
		iss: 'service@example.com',
		sub: 'user@example.com',
	})
	expect(verifyRsaJwt(signed.jwt, publicKey, 'SHA256')).toBe(true)
	expect(signed.jwt).not.toContain('PRIVATE KEY')

	const ed25519 = generateKeyPairSync('ed25519', {
		publicKeyEncoding: spki,
		privateKeyEncoding: pem,
	})
	const edSigned = await signWith(ed25519.privateKey, {
		private_key_secret_name: 'originAppPrivateKey',
		algorithm: 'EdDSA',
		header: { kid: 'app_01example' },
		claims: { iss: 'app_01example', aud: 'origin-apps', iat: 1, exp: 301 },
	})
	const ed = jwtParts(edSigned.jwt)
	expect(edSigned.algorithm).toBe('EdDSA')
	expect(ed.header).toMatchObject({
		alg: 'EdDSA',
		typ: 'JWT',
		kid: 'app_01example',
	})
	expect(ed.claims).toEqual({
		iss: 'app_01example',
		aud: 'origin-apps',
		iat: 1,
		exp: 301,
	})
	expect(
		verify(null, Buffer.from(ed.data), ed25519.publicKey, ed.signature),
	).toBe(true)
	expect(edSigned.jwt).not.toContain(ed25519.privateKey)

	const jsonSigned = await signWith(
		JSON.stringify({
			client_email: 'service@example.com',
			private_key: privateKey,
		}),
		{
			private_key_secret_name: 'serviceAccountJson',
			private_key_json_field: 'private_key',
			algorithm: 'RS256',
			claims: { iss: 'service@example.com' },
		},
	)
	expect(verifyRsaJwt(jsonSigned.jwt, publicKey, 'SHA256')).toBe(true)

	stubSecret(null)
	await expect(
		jwtSignCapability.handler(
			{
				private_key_secret_name: 'missingKey',
				algorithm: 'RS256',
				claims: { iss: 'service@example.com' },
			},
			ctx,
		),
	).rejects.toThrow('Missing secret:use on secret missingKey.')

	const scopeUnavailableMessage = createSecretScopeUnavailableMessage([
		{
			secretName: 'cortexReadKey',
			scope: 'package',
			packageId: 'pkg-cortex-read',
			packageName: 'cortex-read',
			sessionId: null,
			editorUrl: null,
		},
	])
	vi.spyOn(unresolvedSecret, 'createUnresolvedSecretMessage').mockResolvedValue(
		scopeUnavailableMessage,
	)
	vi.spyOn(secretService, 'findSecretForUse').mockResolvedValue({
		found: {
			credentialId: 'cred-signing-key',
			found: false,
			scope: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
		},
		readValue: async () => ({
			credentialId: 'cred-signing-key',
			found: false,
			value: null,
			scope: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
		}),
	})
	await expect(
		jwtSignCapability.handler(
			{
				private_key_secret_name: 'cortexReadKey',
				algorithm: 'RS256',
				claims: { iss: 'service@example.com' },
			},
			ctx,
		),
	).rejects.toSatisfy(
		(error: unknown) =>
			error instanceof McpCallerError &&
			isMcpCallerError(error) &&
			error.message === scopeUnavailableMessage,
	)

	expect(() =>
		extractSecretMaterial({
			secretValue: JSON.stringify({ private_key: 'super-secret-key' }),
			jsonField: 'missing_key',
		}),
	).toThrow(
		'Signing key secret JSON field "missing_key" must be a non-empty string.',
	)
})

test('secretJwtSign signs HMAC JWTs from encoded secrets', async () => {
	lookupSecretsThroughResolveSecret()
	const hmacKey = Buffer.from('doordash-test-signing-key-32byte')
	const utf8Secret = 'door-dash-utf8-hmac-secret-padded-to-48-bytes!!!'
	const hs512Key = Buffer.alloc(64, 7)
	const invalidBase64 = '%%%not-valid-base64%%%'
	const doorDashClaims = {
		aud: 'doordash',
		iss: 'developer-id',
		kid: 'key-id',
		iat: 1,
		exp: 301,
	}
	const hs256 = {
		private_key_secret_name: 'doorDashSigningSecret',
		algorithm: 'HS256',
		claims: { aud: 'doordash' },
	} as const

	const signed = await signWith(hmacKey.toString('base64'), {
		...hs256,
		header: { 'dd-ver': 'DD-JWT-V1' },
		claims: doorDashClaims,
	})
	expect(signed.jwt.split('.').every(Boolean)).toBe(true)
	expect(signed.algorithm).toBe('HS256')
	expect(jwtParts(signed.jwt).header).toEqual({
		alg: 'HS256',
		typ: 'JWT',
		'dd-ver': 'DD-JWT-V1',
	})
	expect(jwtParts(signed.jwt).claims).toEqual(doorDashClaims)
	expect(verifyHmacJwt(signed.jwt, hmacKey, 'sha256')).toBe(true)
	expect(signed.jwt).not.toContain(hmacKey.toString('base64'))
	expect(signed.jwt).not.toContain(hmacKey.toString('utf8'))
	await expect(
		jwtSignCapability.handler({ ...hs256, header: { alg: 'RS256' } }, ctx),
	).rejects.toThrow('JWT header alg must match the requested algorithm.')

	const utf8Signed = await signWith(utf8Secret, {
		private_key_secret_name: 'utf8HmacSecret',
		algorithm: 'HS384',
		key_encoding: 'utf8',
		claims: { aud: 'example' },
	})
	expect(utf8Signed.algorithm).toBe('HS384')
	expect(jwtParts(utf8Signed.jwt).header).toMatchObject({ alg: 'HS384' })
	expect(
		verifyHmacJwt(utf8Signed.jwt, Buffer.from(utf8Secret, 'utf8'), 'sha384'),
	).toBe(true)
	expect(utf8Signed.jwt).not.toContain(utf8Secret)

	const base64urlSigned = await signWith(hs512Key.toString('base64url'), {
		private_key_secret_name: 'base64urlHmacSecret',
		algorithm: 'HS512',
		key_encoding: 'base64url',
		claims: { aud: 'example' },
	})
	expect(base64urlSigned.algorithm).toBe('HS512')
	expect(verifyHmacJwt(base64urlSigned.jwt, hs512Key, 'sha512')).toBe(true)

	const jsonSigned = await signWith(
		JSON.stringify({ signing_secret: hmacKey.toString('base64') }),
		{ ...hs256, private_key_json_field: 'signing_secret' },
	)
	expect(verifyHmacJwt(jsonSigned.jwt, hmacKey, 'sha256')).toBe(true)

	const shortHs256Secret = 'too-short-for-hs256'
	await expect(
		signWith(Buffer.from(shortHs256Secret).toString('base64'), hs256),
	).rejects.toSatisfy(
		rejectsWithoutLeaking(
			'HMAC signing key for HS256 must be at least 32 bytes.',
			shortHs256Secret,
		),
	)
	await expect(
		signWith(hmacKey.toString('utf8'), {
			...hs256,
			algorithm: 'HS512',
			key_encoding: 'utf8',
		}),
	).rejects.toThrow('HMAC signing key for HS512 must be at least 64 bytes.')
	await expect(signWith(invalidBase64, hs256)).rejects.toSatisfy(
		rejectsWithoutLeaking(
			'HMAC signing key secret is not valid base64.',
			invalidBase64,
		),
	)
	await expect(
		signWith(invalidBase64, { ...hs256, key_encoding: 'hex' } as never),
	).rejects.toSatisfy(
		rejectsWithoutLeaking(
			'Invalid input for capability "secretJwtSign"',
			invalidBase64,
		),
	)
	await expect(
		signWith(invalidBase64, { ...hs256, key_encoding: 'base64url' }),
	).rejects.toThrow('HMAC signing key secret is not valid base64url.')
	await expect(
		signWith(hmacKey.toString('base64'), {
			private_key_secret_name: 'rsaKey',
			algorithm: 'RS256',
			key_encoding: 'base64',
			claims: { iss: 'service@example.com' },
		}),
	).rejects.toThrow(
		'key_encoding is only valid when algorithm is HS256, HS384, or HS512.',
	)
	await expect(
		signWith(hmacKey.toString('base64'), {
			...hs256,
			algorithm: 'none',
		} as never),
	).rejects.toThrow(/Invalid input for capability "secretJwtSign"/)
})

test('secretJwtSign signs RS, PS, and ES JWTs from PKCS#8 PEM secrets', async () => {
	lookupSecretsThroughResolveSecret()
	const rsa = createKeyPair()
	const p256 = createEcKeyPair('prime256v1')
	const p384 = createEcKeyPair('secp384r1')
	const p521 = createEcKeyPair('secp521r1')
	const claims = { iss: 'service@example.com', aud: 'example' }
	const signWithPem = (
		privateKey: string,
		algorithm: 'RS384' | 'RS512' | 'PS256' | 'ES256' | 'ES384' | 'ES512',
	) =>
		signWith(privateKey, {
			private_key_secret_name: 'signingKey',
			algorithm,
			claims,
		})
	const verifyEc = (jwt: string, hash: string, publicKey: string): boolean => {
		const { data, signature } = jwtParts(jwt)
		return verify(
			hash,
			Buffer.from(data),
			{ key: publicKey, dsaEncoding: 'ieee-p1363' },
			signature,
		)
	}

	const rs384 = await signWithPem(rsa.privateKey, 'RS384')
	expect(rs384.algorithm).toBe('RS384')
	expect(jwtParts(rs384.jwt).header).toMatchObject({ alg: 'RS384' })
	expect(verifyRsaJwt(rs384.jwt, rsa.publicKey, 'SHA384')).toBe(true)
	expect(rs384.jwt).not.toContain('PRIVATE KEY')
	const rs512 = await signWithPem(rsa.privateKey, 'RS512')
	expect(verifyRsaJwt(rs512.jwt, rsa.publicKey, 'SHA512')).toBe(true)

	const ps256 = await signWithPem(rsa.privateKey, 'PS256')
	const ps256Parts = jwtParts(ps256.jwt)
	expect(ps256.algorithm).toBe('PS256')
	expect(
		verify(
			'sha256',
			Buffer.from(ps256Parts.data),
			{
				key: rsa.publicKey,
				padding: constants.RSA_PKCS1_PSS_PADDING,
				saltLength: 32,
			},
			ps256Parts.signature,
		),
	).toBe(true)

	const es256 = await signWithPem(p256.privateKey, 'ES256')
	expect(es256.algorithm).toBe('ES256')
	expect(verifyEc(es256.jwt, 'sha256', p256.publicKey)).toBe(true)
	const es384 = await signWithPem(p384.privateKey, 'ES384')
	expect(verifyEc(es384.jwt, 'sha384', p384.publicKey)).toBe(true)
	const es512 = await signWithPem(p521.privateKey, 'ES512')
	expect(verifyEc(es512.jwt, 'sha512', p521.publicKey)).toBe(true)

	await expect(
		signWith(p256.privateKey, {
			private_key_secret_name: 'signingKey',
			algorithm: 'ES256',
			key_encoding: 'utf8',
			claims,
		}),
	).rejects.toThrow(
		'key_encoding is only valid when algorithm is HS256, HS384, or HS512.',
	)
})

test('secretJwtSign signs with PKCS#1 RSA and SEC1 EC PEM secrets', async () => {
	lookupSecretsThroughResolveSecret()
	const claims = { iss: 'app-123', aud: 'example' }
	const rsa = createKeyPair()
	const rsaPkcs1 = createPrivateKey(rsa.privateKey).export({
		type: 'pkcs1',
		format: 'pem',
	}) as string
	expect(rsaPkcs1).toContain('BEGIN RSA PRIVATE KEY')
	const rs256 = await signWith(rsaPkcs1, {
		private_key_secret_name: 'githubAppKey',
		algorithm: 'RS256',
		claims,
	})
	expect(verifyRsaJwt(rs256.jwt, rsa.publicKey, 'SHA256')).toBe(true)
	const escaped = await signWith(rsaPkcs1.replace(/\n/g, '\\n'), {
		private_key_secret_name: 'githubAppKey',
		algorithm: 'RS256',
		claims,
	})
	expect(verifyRsaJwt(escaped.jwt, rsa.publicKey, 'SHA256')).toBe(true)

	const curves = [
		['prime256v1', 'ES256', 'sha256'],
		['secp384r1', 'ES384', 'sha384'],
		['secp521r1', 'ES512', 'sha512'],
	] as const
	for (const [curve, algorithm, hash] of curves) {
		const ec = createEcKeyPair(curve)
		const sec1 = createPrivateKey(ec.privateKey).export({
			type: 'sec1',
			format: 'pem',
		}) as string
		expect(sec1).toContain('BEGIN EC PRIVATE KEY')
		const signed = await signWith(sec1, {
			private_key_secret_name: 'ecKey',
			algorithm,
			claims,
		})
		const { data, signature } = jwtParts(signed.jwt)
		expect(
			verify(
				hash,
				Buffer.from(data),
				{ key: ec.publicKey, dsaEncoding: 'ieee-p1363' },
				signature,
			),
		).toBe(true)
	}
})

test('secretJwtSign refuses unusable key material as a caller error without leaking it', async () => {
	lookupSecretsThroughResolveSecret()
	const rsa = createKeyPair()
	const body = rsa.privateKey.split('\n')[1]!
	const sign = (
		value: string,
		algorithm: SignInput['algorithm'] = 'RS256',
		extra: Partial<SignInput> = {},
	) =>
		signWith(value, {
			private_key_secret_name: 'signingKey',
			algorithm,
			claims: { aud: 'example' },
			...extra,
		}).then(
			() => {
				throw new Error('expected secretJwtSign to refuse')
			},
			(error: unknown) => error as Error,
		)
	const cases: Array<[() => Promise<Error>, string]> = [
		[
			() =>
				sign(
					'-----BEGIN PRIVATE KEY-----\ngarbage!!\n-----END PRIVATE KEY-----',
				),
			'is not valid base64',
		],
		[
			() =>
				sign(
					`-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----`,
				),
			'BEGIN OPENSSH PRIVATE KEY',
		],
		[
			() => sign(rsa.privateKey, 'ES256'),
			'could not be imported for ES256, which needs an EC P-256 key',
		],
		[
			() =>
				sign(rsa.privateKey, 'RS256', {
					private_key_json_field: 'private_key',
				}),
			'not valid JSON',
		],
		[
			() => sign(rsa.privateKey, 'RS256', { header: { alg: 'none' } }),
			'header alg must match',
		],
		[
			() => sign('short', 'HS256', { key_encoding: 'utf8' }),
			'at least 32 bytes',
		],
	]
	for (const [run, expected] of cases) {
		const error = await run()
		expect(isMcpCallerError(error)).toBe(true)
		expect(error.message).toContain(expected)
		expect(error.message).not.toContain(body)
	}
})

test('decodeHmacKeyMaterial accepts encodings and rejects invalid input without leaking the key', () => {
	lookupSecretsThroughResolveSecret()
	const hmacKey = Buffer.from('doordash-test-signing-key-32byte')
	const utf8Secret = 'plain-hmac-secret-32-bytes-long!'
	const decode = (
		secretValue: string,
		encoding: 'base64' | 'base64url' | 'utf8',
		algorithm: 'HS256' | 'HS384' = 'HS256',
	) => decodeHmacKeyMaterial({ secretValue, encoding, algorithm })

	const accepted = [
		[hmacKey.toString('base64'), 'base64', hmacKey],
		[` ${hmacKey.toString('base64')}\n`, 'base64', hmacKey],
		[hmacKey.toString('base64url'), 'base64url', hmacKey],
		[utf8Secret, 'utf8', Buffer.from(utf8Secret)],
	] as const
	for (const [secretValue, encoding, expected] of accepted) {
		expect(Buffer.from(decode(secretValue, encoding))).toEqual(expected)
	}

	const invalid = '%%%not-valid-base64%%%'
	const rejected = [
		[
			invalid,
			'base64',
			'HS256',
			'HMAC signing key secret is not valid base64.',
		],
		[
			invalid,
			'base64url',
			'HS256',
			'HMAC signing key secret is not valid base64url.',
		],
		[
			'',
			'utf8',
			'HS256',
			'HMAC signing key secret must be a non-empty string.',
		],
		[
			hmacKey.toString('base64'),
			'base64',
			'HS384',
			'HMAC signing key for HS384 must be at least 48 bytes.',
		],
	] as const
	for (const [secretValue, encoding, algorithm, message] of rejected) {
		expect(() => decode(secretValue, encoding, algorithm)).toThrow(message)
	}
	expect(() => decode(invalid, 'base64')).toThrow(
		expect.objectContaining({
			message: expect.not.stringContaining(invalid),
		}),
	)
})

test('secretJwtSign accepts opaque {{secret:…}} refs and remaps share-grant guests to the package owner', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	const refInput = {
		private_key_secret_name: '{{secret:serviceAccountKey|scope=user}}',
		algorithm: 'RS256',
		claims: { iss: 'service@example.com', iat: 1, exp: 3601 },
	} as const
	const signed = await signWith(privateKey, refInput)
	expect(signed.jwt.split('.')).toHaveLength(3)
	expect(secretService.resolveSecret).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-123'),
			name: 'serviceAccountKey',
			scope: 'user',
		}),
	)
	expect(JSON.stringify(signed)).not.toContain('PRIVATE KEY')
})

test('secretJwtSign seals the JWT to the aud URL or send_to_host domain', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	const claims = { iss: 'app', iat: 1, exp: 3601 }
	const byAudience = await signWith(privateKey, {
		private_key_secret_name: 'serviceAccountKey',
		algorithm: 'RS256',
		claims: { ...claims, aud: 'https://oauth2.example.com/token' },
	})
	expect(byAudience.sealedTo).toMatchObject({
		binding: null,
		domains: ['example.com'],
	})
	const byHost = await signWith(privateKey, {
		private_key_secret_name: 'serviceAccountKey',
		algorithm: 'RS256',
		send_to_host: 'api.example.org',
		claims: { ...claims, aud: 'not-a-url' },
	})
	expect(byHost.sealedTo.domains).toEqual(['example.org'])
	expect(byAudience.warning).toBeUndefined()
	expect(byHost.warning).toBeUndefined()
})

test('secretJwtSign records the signing secret and its approved hosts on the sealed JWT', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue({
		credentialId: 'cred-signing-key',
		found: true,
		value: privateKey,
		scope: 'user',
		allowedHosts: ['run.googleapis.com', 'sqladmin.googleapis.com'],
		allowedPackages: [],
		placement: null,
	})
	const seal = vi.spyOn(sealedToken, 'sealToken')
	await jwtSignCapability.handler(
		{
			private_key_secret_name: 'gcpReadonlyServiceAccount',
			algorithm: 'RS256',
			claims: {
				iss: 'sa@project.iam.gserviceaccount.com',
				aud: 'https://oauth2.googleapis.com/token',
				iat: 1,
				exp: 3601,
			},
		},
		ctx,
	)
	expect(seal.mock.calls.at(-1)?.[0].to).toMatchObject({
		domains: ['oauth2.googleapis.com'],
		source: 'jwt-sign',
		mintedWith: [
			{
				secret: 'gcpReadonlyServiceAccount',
				scope: 'user',
				hosts: ['run.googleapis.com', 'sqladmin.googleapis.com'],
			},
		],
	})
})

const anyHostInput = {
	private_key_secret_name: 'serviceAccountKey',
	algorithm: 'RS256',
	claims: { iss: 'app', aud: 'not-a-url', iat: 1, exp: 3601 },
} as const

function countedContext() {
	const writeDataPoint = vi.fn()
	const context = {
		...ctx,
		env: { ...ctx.env, JWT_SIGN_ANY_HOST_EVENTS: { writeDataPoint } },
	} as typeof ctx
	const kinds = () =>
		writeDataPoint.mock.calls.map(
			(call: Array<unknown>) => (call[0] as { blobs: Array<string> }).blobs[0],
		)
	return { context, writeDataPoint, kinds }
}

function refusal(pattern: RegExp) {
	return (error: unknown) =>
		error instanceof McpCallerError && pattern.test(error.message)
}

test('secretJwtSign gives a grandfathered caller an any-host JWT with a dated warning before 2026-12-02', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	const { context, writeDataPoint } = countedContext()
	const anyHost = await signWith(privateKey, anyHostInput, context)
	expect(anyHost.sealedTo).toMatchObject({
		domains: [sealedToken.anySealedTokenDomain],
		anyHostPackageId: '',
	})
	expect(anyHost.warning).toMatch(
		/Deprecated: .*Pass send_to_host.*Starting 2026-12-02 \(America\/Denver\), secretJwtSign refuses this call\./,
	)
	expect(
		anyHostCallers.isJwtSignAnyHostCallerGrandfathered,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			caller: { ownerId: ownerIdFromStored('user-123'), packageId: '' },
		}),
	)
	expect(writeDataPoint).toHaveBeenCalledWith({
		indexes: [ownerIdFromStored('user-123')],
		blobs: ['jwt_sign_any_host', ownerIdFromStored('user-123'), ''],
		doubles: [1],
	})
})

test('secretJwtSign refuses an any-host caller first seen after the cutoff and still signs with send_to_host', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	const { context, kinds } = countedContext()
	vi.mocked(
		anyHostCallers.isJwtSignAnyHostCallerGrandfathered,
	).mockResolvedValue(false)
	const seal = vi.spyOn(sealedToken, 'sealToken')
	stubSecret(privateKey)
	await expect(
		jwtSignCapability.handler(anyHostInput, context),
	).rejects.toSatisfy(
		refusal(
			/^secretJwtSign needs send_to_host .*only callers that used it before 2026-11-10 keep it, until 2026-12-02/,
		),
	)
	expect(seal).not.toHaveBeenCalled()
	expect(kinds()).toEqual(['jwt_sign_any_host_refused'])
	seal.mockRestore()
	const bound = await signWith(
		privateKey,
		{ ...anyHostInput, send_to_host: 'api.example.org' },
		context,
	)
	expect(bound.sealedTo.domains).toEqual(['example.org'])
	expect(bound.sealedTo.anyHostPackageId).toBeUndefined()
	expect(bound.warning).toBeUndefined()
})

test('from 2026-12-02 secretJwtSign fills in the only host a caller sent any-host JWTs to and refuses the rest', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	const { context, kinds } = countedContext()
	vi.setSystemTime(sealedToken.jwtSignSendToHostRequiredAt)
	const infer = vi
		.spyOn(anyHostCallers, 'inferJwtSignSendToHost')
		.mockResolvedValueOnce('api.example.net')
		.mockResolvedValueOnce(null)
	const inferred = await signWith(privateKey, anyHostInput, context)
	expect(inferred.sealedTo.domains).toEqual(['example.net'])
	expect(inferred.sealedTo.anyHostPackageId).toBeUndefined()
	expect(inferred.warning).toMatch(
		/bound this sealed JWT to the domain of api\.example\.net.*send_to_host: "api\.example\.net"/,
	)

	stubSecret(privateKey)
	await expect(
		jwtSignCapability.handler(anyHostInput, context),
	).rejects.toSatisfy(
		refusal(/^secretJwtSign needs send_to_host .*Since 2026-12-02/),
	)
	expect(infer).toHaveBeenCalledTimes(2)
	expect(
		anyHostCallers.isJwtSignAnyHostCallerGrandfathered,
	).not.toHaveBeenCalled()
	expect(kinds()).toEqual([
		'jwt_sign_any_host_inferred',
		'jwt_sign_any_host_refused',
	])
})

test('secretJwtSign rejects a send_to_host that is not a bare host', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	for (const sendToHost of [' ', 'https://api.example.com/x']) {
		await expect(
			signWith(privateKey, {
				private_key_secret_name: 'serviceAccountKey',
				algorithm: 'RS256',
				send_to_host: sendToHost,
				claims: { iss: 'app', aud: 'not-a-url' },
			}),
		).rejects.toThrow(/send_to_host must be a bare host/)
	}
})

test('secretJwtSign binds the sealed JWT to the host-set run binding', async () => {
	lookupSecretsThroughResolveSecret()
	const { privateKey } = createKeyPair()
	const signed = await signWith(
		privateKey,
		{
			private_key_secret_name: 'serviceAccountKey',
			algorithm: 'RS256',
			claims: { iss: 'app', aud: 'https://api.example.com/' },
		},
		{ ...ctx, credentialClientBinding: 'run:example' },
	)
	expect(signed.sealedTo.binding).toBe('run:example')
})
