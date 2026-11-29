import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	OutboundCallError,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

const ivBytes = 12

/**
 * Ciphertext format version. Payloads are `v2.<iv>.<ciphertext>` bound to an
 * AES-GCM additional-authenticated-data (AAD) string built from the purpose
 * plus an identity context (e.g. the owning user), so a ciphertext copied
 * into another row fails to decrypt.
 */
const ciphertextVersion = 'v2'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

// effect-migration: needs packages/worker/src/isolate-memo.ts:isolateMemoByKey adapt the Promise key derivation to the Effect cache
const derivedEncryptionKeys = isolateMemoByKey((cacheKey) =>
	crypto.subtle
		.digest('SHA-256', textEncoder.encode(cacheKey))
		.then((digest) =>
			crypto.subtle.importKey('raw', digest, 'AES-GCM', false, [
				'encrypt',
				'decrypt',
			]),
		),
)

function buildAad(purpose: string, context: string) {
	return textEncoder.encode(`kody.${ciphertextVersion}|${purpose}|${context}`)
}

const deriveEncryptionKey = (secret: string, purpose: string) =>
	derivedEncryptionKeys(`${purpose}:${secret}`).pipe(
		Effect.timeoutOrElse({
			duration: Duration.seconds(10),
			orElse: () =>
				Effect.fail(
					new OutboundCallError({
						operation: 'crypto.subtle.deriveEncryptionKey',
						reason: 'timeout',
						message: 'crypto.subtle.deriveEncryptionKey timed out after 10s.',
						cause: null,
					}),
				),
		}),
	)

const encryptWithKey = Effect.fn('secrets-crypto.encryptWithKey')(function* (
	keySecret: string,
	purpose: string,
	context: string,
	value: string,
) {
	const key = yield* deriveEncryptionKey(keySecret, purpose)
	const iv = crypto.getRandomValues(new Uint8Array(ivBytes))
	const ciphertext = yield* outbound(
		'crypto.subtle.encrypt',
		() =>
			crypto.subtle.encrypt(
				{
					name: 'AES-GCM',
					iv,
					additionalData: buildAad(purpose, context),
				},
				key,
				textEncoder.encode(value),
			),
		{ timeout: Duration.seconds(10) },
	)
	return `${ciphertextVersion}.${bytesToBase64Url(iv)}.${bytesToBase64Url(
		new Uint8Array(ciphertext),
	)}`
})

const decryptWithKey = Effect.fn('secrets-crypto.decryptWithKey')(function* (
	keySecret: string,
	purpose: string,
	context: string,
	payload: string,
) {
	const parts = payload.split('.')
	const key = yield* deriveEncryptionKey(keySecret, purpose)
	if (parts.length !== 3) {
		return yield* Effect.fail(new Error('Invalid encrypted secret payload.'))
	}
	const [version, ivPart, ciphertextPart] = parts
	if (version !== ciphertextVersion || !ivPart || !ciphertextPart) {
		return yield* Effect.fail(new Error('Invalid encrypted secret payload.'))
	}
	const plaintext = yield* outbound(
		'crypto.subtle.decrypt',
		() =>
			crypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: base64UrlToBytes(ivPart),
					additionalData: buildAad(purpose, context),
				},
				key,
				base64UrlToBytes(ciphertextPart),
			),
		{ timeout: Duration.seconds(10) },
	)
	return textDecoder.decode(plaintext)
})

const decryptWithFriendlyError = (
	keySecret: string,
	purpose: string,
	context: string,
	payload: string,
	message: string,
) =>
	decryptWithKey(keySecret, purpose, context, payload).pipe(
		Effect.mapError(() => new Error(message)),
	)

const secretStorePurpose = 'mcp-secret-store'

/**
 * Platform OAuth client secrets share the SECRET_STORE_KEY KEK but use a
 * dedicated purpose so their ciphertext is never interchangeable with
 * `secret_entries` payloads. They live outside the user secret store on
 * purpose: nothing in the `{{secret:...}}` placeholder namespace can name
 * them, so sandboxed code has no resolution path to the shared credential.
 */
const platformOauthClientSecretPurpose = 'platform-oauth-client-secret'
const userOauthAccessTokenPurpose = 'user-oauth-access-token'
const userOauthRefreshTokenPurpose = 'user-oauth-refresh-token'
const userOauthClientSecretPurpose = 'user-oauth-client-secret'
const webhookUrlSecretPurpose = 'webhook-url-secret'
/** Package-owned HMAC signing material on webhook_endpoints (not user secrets). */
const webhookHmacSecretPurpose = 'webhook-hmac-secret'
/** Client-supplied `whsec_` signing secrets on mcp_event_subscriptions. */
const mcpEventSubscriptionSecretPurpose = 'mcp-event-subscription-secret'
/** Pre-registered OAuth client secrets for user-added MCP servers. */
const mcpServerOAuthClientSecretPurpose = 'mcp-server-oauth-client-secret'
/** Session tokens a `login` credential's exchange returned (never code-readable). */
const loginCredentialSessionPurpose = 'login-credential-session'

/** AAD context for a user-owned secret ciphertext. */
export function userSecretContext(userId: OwnerId) {
	return `user:${userId}`
}

/** AAD context for a platform OAuth app client secret ciphertext. */
export function platformOauthAppContext(slug: string) {
	return `app:${slug}`
}

/** AAD context for a user-lane OAuth connection token ciphertext. */
export function userIntegrationCredentialContext(
	userId: OwnerId,
	integrationName: string,
) {
	return `user:${userId}:integration:${integrationName}`
}

/** AAD context for a user-lane OAuth app client secret ciphertext. */
export function userOauthAppCredentialContext(userId: OwnerId, slug: string) {
	return `user:${userId}:oauth-app:${slug}`
}

export const encryptPlatformOauthClientSecret = Effect.fn(
	'secrets-crypto.encryptPlatformOauthClientSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		platformOauthClientSecretPurpose,
		context,
		value,
	)
})

export const decryptPlatformOauthClientSecret = Effect.fn(
	'secrets-crypto.decryptPlatformOauthClientSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		platformOauthClientSecretPurpose,
		context,
		payload,
		'Unable to decrypt platform client secret.',
	)
})

export const encryptUserOauthAccessToken = Effect.fn(
	'secrets-crypto.encryptUserOauthAccessToken',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		userOauthAccessTokenPurpose,
		context,
		value,
	)
})

export const decryptUserOauthAccessToken = Effect.fn(
	'secrets-crypto.decryptUserOauthAccessToken',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		userOauthAccessTokenPurpose,
		context,
		payload,
		'Unable to decrypt integration access token.',
	)
})

export const encryptUserOauthRefreshToken = Effect.fn(
	'secrets-crypto.encryptUserOauthRefreshToken',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		userOauthRefreshTokenPurpose,
		context,
		value,
	)
})

export const decryptUserOauthRefreshToken = Effect.fn(
	'secrets-crypto.decryptUserOauthRefreshToken',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		userOauthRefreshTokenPurpose,
		context,
		payload,
		'Unable to decrypt integration refresh token.',
	)
})

export const encryptUserOauthClientSecret = Effect.fn(
	'secrets-crypto.encryptUserOauthClientSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		userOauthClientSecretPurpose,
		context,
		value,
	)
})

export const decryptUserOauthClientSecret = Effect.fn(
	'secrets-crypto.decryptUserOauthClientSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		userOauthClientSecretPurpose,
		context,
		payload,
		'Unable to decrypt OAuth app client secret.',
	)
})

/** AAD context for a minted webhook URL secret ciphertext. */
export function userWebhookUrlSecretContext(
	userId: OwnerId,
	endpointId: string,
) {
	return `user:${userId}:webhook-endpoint:${endpointId}`
}

export const encryptWebhookUrlSecret = Effect.fn(
	'secrets-crypto.encryptWebhookUrlSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		webhookUrlSecretPurpose,
		context,
		value,
	)
})

export const decryptWebhookUrlSecret = Effect.fn(
	'secrets-crypto.decryptWebhookUrlSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		webhookUrlSecretPurpose,
		context,
		payload,
		'Unable to decrypt webhook URL secret.',
	)
})

/**
 * AAD context for package-owned webhook HMAC ciphertext. Same endpoint
 * identity as the URL secret so rotate/remint keep one binding per row.
 */
export function userWebhookHmacSecretContext(
	userId: OwnerId,
	endpointId: string,
) {
	return `user:${userId}:webhook-endpoint:${endpointId}:hmac`
}

export const encryptWebhookHmacSecret = Effect.fn(
	'secrets-crypto.encryptWebhookHmacSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		webhookHmacSecretPurpose,
		context,
		value,
	)
})

export const decryptWebhookHmacSecret = Effect.fn(
	'secrets-crypto.decryptWebhookHmacSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		webhookHmacSecretPurpose,
		context,
		payload,
		'Unable to decrypt webhook HMAC secret.',
	)
})

/** AAD context for an MCP event subscription signing secret ciphertext. */
export function userMcpEventSubscriptionSecretContext(
	userId: OwnerId,
	subscriptionId: string,
) {
	return `user:${userId}:mcp-event-subscription:${subscriptionId}`
}

export const encryptMcpEventSubscriptionSecret = Effect.fn(
	'secrets-crypto.encryptMcpEventSubscriptionSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		mcpEventSubscriptionSecretPurpose,
		context,
		value,
	)
})

export const decryptMcpEventSubscriptionSecret = Effect.fn(
	'secrets-crypto.decryptMcpEventSubscriptionSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		mcpEventSubscriptionSecretPurpose,
		context,
		payload,
		'Unable to decrypt MCP event subscription secret.',
	)
})

/**
 * AAD context for an MCP server's pre-registered OAuth client secret. The
 * MCP client hub decrypts it and knows servers only by id, which is a
 * UUID that never moves between owners.
 */
export function mcpServerOAuthClientSecretContext(serverId: string) {
	return `mcp-server:${serverId}:oauth-client`
}

export const encryptMcpServerOAuthClientSecret = Effect.fn(
	'secrets-crypto.encryptMcpServerOAuthClientSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		mcpServerOAuthClientSecretPurpose,
		context,
		value,
	)
})

export const decryptMcpServerOAuthClientSecret = Effect.fn(
	'secrets-crypto.decryptMcpServerOAuthClientSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		mcpServerOAuthClientSecretPurpose,
		context,
		payload,
		'Unable to decrypt MCP server OAuth client secret.',
	)
})

export const encryptSecretValue = Effect.fn(
	'secrets-crypto.encryptSecretValue',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		secretStorePurpose,
		context,
		value,
	)
})

export const decryptSecretValue = Effect.fn(
	'secrets-crypto.decryptSecretValue',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		secretStorePurpose,
		context,
		payload,
		'Unable to decrypt secret value.',
	)
})

/** AAD context for a login session: its credential and revision. */
export function loginCredentialSessionContext(input: {
	ownerId: OwnerId
	credentialId: string
	revision: string
}) {
	return `user:${input.ownerId}:login-session:${input.credentialId}:${input.revision}`
}

export const encryptLoginCredentialSession = Effect.fn(
	'secrets-crypto.encryptLoginCredentialSession',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	value: string,
	context: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		loginCredentialSessionPurpose,
		context,
		value,
	)
})

export const decryptLoginCredentialSession = Effect.fn(
	'secrets-crypto.decryptLoginCredentialSession',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	payload: string,
	context: string,
) {
	return yield* decryptWithFriendlyError(
		env.SECRET_STORE_KEY,
		loginCredentialSessionPurpose,
		context,
		payload,
		'Unable to decrypt login session.',
	)
})

// File sharing state is platform-owned, not an organization credential. A
// distinct purpose keeps these ciphertexts out of the secret resolver lane.
type FileSharePayload = 'public-link' | 'copy-plan' | 'asset-url'
export const sealFileShareValue = Effect.fn(
	'secrets-crypto.sealFileShareValue',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	purpose: FileSharePayload,
	context: string,
	value: string,
) {
	return yield* encryptWithKey(
		env.SECRET_STORE_KEY,
		`file-share-${purpose}`,
		context,
		value,
	)
})

export const openFileShareValue = Effect.fn(
	'secrets-crypto.openFileShareValue',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	purpose: FileSharePayload,
	context: string,
	ciphertext: string,
) {
	return yield* decryptWithKey(
		env.SECRET_STORE_KEY,
		`file-share-${purpose}`,
		context,
		ciphertext,
	)
})

/**
 * Platform-owned bearer material at rest (not organization credentials). Each
 * class gets its own purpose so ciphertexts never cross lanes, and callers
 * bind the AAD context to the owning identity so a row swap fails to open.
 */
export type PlatformSecretPurpose =
	| 'mcp-client-oauth-storage'
	| 'totp-secret'
	| 'guest-claim-code'
	| 'integration-device-session'

const requirePlatformKey = (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
): Effect.Effect<string, Error> =>
	env.SECRET_STORE_KEY
		? Effect.succeed(env.SECRET_STORE_KEY)
		: Effect.fail(new Error('SECRET_STORE_KEY is not configured.'))

export const sealPlatformSecret = Effect.fn(
	'secrets-crypto.sealPlatformSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	purpose: PlatformSecretPurpose,
	context: string,
	value: string,
) {
	const key = yield* requirePlatformKey(env)
	return yield* encryptWithKey(key, purpose, context, value)
})

export const openPlatformSecret = Effect.fn(
	'secrets-crypto.openPlatformSecret',
)(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	purpose: PlatformSecretPurpose,
	context: string,
	payload: string,
) {
	const key = yield* requirePlatformKey(env).pipe(
		Effect.mapError(() => new Error('Unable to decrypt platform secret.')),
	)
	return yield* decryptWithFriendlyError(
		key,
		purpose,
		context,
		payload,
		'Unable to decrypt platform secret.',
	)
})

/** Shape check only: `v2.<iv>.<ciphertext>`. Opening still verifies the AAD. */
export function isSealedSecretPayload(value: unknown): value is string {
	if (typeof value !== 'string') return false
	const parts = value.split('.')
	return (
		parts.length === 3 &&
		parts[0] === ciphertextVersion &&
		/^[A-Za-z0-9_-]+$/.test(parts[1] ?? '') &&
		/^[A-Za-z0-9_-]+$/.test(parts[2] ?? '')
	)
}
