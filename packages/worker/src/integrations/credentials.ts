import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	decryptUserOauthAccessToken,
	decryptUserOauthClientSecret,
	decryptUserOauthRefreshToken,
	encryptUserOauthAccessToken,
	encryptUserOauthClientSecret,
	encryptUserOauthRefreshToken,
	userIntegrationCredentialContext,
	userOauthAppCredentialContext,
} from '#mcp/secrets/crypto.ts'
import {
	getIntegrationCredentialCiphertexts,
	getIntegrationCredentialId,
	getOauthAppClientSecretCiphertext,
	clearIntegrationAuthFailure,
	getIntegrationRefreshTokenCiphertextForLease,
	isIntegrationNameTaken,
	renameIntegrationConnectionRow,
	updateIntegrationCredentialCiphertexts,
	updateOauthAppClientSecretCiphertext,
} from './repo.ts'
import type { IntegrationRefreshPolicy } from './refresh-policy.ts'
import {
	credentialAuditActions,
	recordCredentialAudit,
} from '#worker/credentials/credential-audit.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import { isSealedTokenName } from '#worker/credentials/sealed-token.ts'

type CredentialEnv = Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>

export function createMissingIntegrationAccessTokenMessage(name: string) {
	return `Integration "${name}" does not have a stored access token.`
}

export const persistIntegrationTokens = Effect.fn(
	'integrations.credentials.persistIntegrationTokens',
)(function* (input: {
	env: CredentialEnv
	userId: OwnerId
	name: string
	accessToken: string
	refreshToken?: string | null
	/**
	 * Overwrites the stored policy. `/connect/oauth` passes
	 * `inferIntegrationRefreshPolicy(tokenPayload)` so a reconnect re-decides
	 * it; a successful refresh passes `required`.
	 */
	refreshPolicy: IntegrationRefreshPolicy
	/**
	 * Host-side refresh passes its lease so a holder whose lease expired cannot
	 * overwrite tokens a newer refresher already rotated.
	 */
	refreshLeaseId?: string
	/**
	 * Person-initiated connects pass the org audit writer so a reconnect over
	 * an existing token audits as a replaced value. Host-side refresh passes
	 * null: a refresh is not an org change.
	 */
	audit: OrgAuditWriter | null
}) {
	const previous = input.audit
		? yield* getIntegrationCredentialCiphertexts({
				db: input.env.APP_DB,
				userId: input.userId,
				name: input.name,
			})
		: null
	const context = userIntegrationCredentialContext(input.userId, input.name)
	const accessTokenEncrypted = yield* legacy(
		'secrets.encryptUserOauthAccessToken',
		() => encryptUserOauthAccessToken(input.env, input.accessToken, context),
	)
	const refreshToken = input.refreshToken?.trim() || null
	const refreshTokenEncrypted = refreshToken
		? yield* legacy('secrets.encryptUserOauthRefreshToken', () =>
				encryptUserOauthRefreshToken(input.env, refreshToken, context),
			)
		: null
	const { written } = yield* updateIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
		accessTokenEncrypted,
		refreshTokenEncrypted,
		refreshPolicy: input.refreshPolicy,
		...(input.refreshLeaseId === undefined
			? {}
			: { refreshLeaseId: input.refreshLeaseId }),
	})
	if (input.refreshLeaseId !== undefined && !written) {
		return yield* Effect.fail(
			new Error(
				`Token refresh lease for integration "${input.name}" expired before its tokens were saved.`,
			),
		)
	}
	if (previous?.accessTokenEncrypted) {
		yield* legacy('credentials.recordCredentialAudit', () =>
			recordCredentialAudit(input.audit, {
				orgId: input.userId,
				credential: {
					id: previous.credentialId,
					kind: 'integration',
					name: input.name,
				},
				action: credentialAuditActions.valueReplaced,
				details: { fields: ['value'] },
			}),
		)
	}
	yield* clearIntegrationAuthFailure({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	}).pipe(
		// Clearing last-failure is best-effort; token persist must still succeed.
		Effect.catch(() => Effect.void),
	)
})

/** The names an `{{integration-token:<name>}}` placeholder can reference. */
const integrationNamePattern = /^[a-z0-9._-]{1,100}$/

/**
 * Renames an OAuth connection in place. Its id stays, so grants, package
 * credential mappings, and history follow. The tokens are sealed to the
 * connection name, so they are re-sealed under the new one in the same write.
 */
export const renameIntegrationConnection = Effect.fn(
	'integrations.credentials.renameIntegrationConnection',
)(function* (input: {
	env: CredentialEnv
	userId: OwnerId
	credentialId: string
	fromName: string
	toName: string
}) {
	const toName = input.toName.trim()
	if (
		!integrationNamePattern.test(toName) ||
		canonicalIntegrationName(toName) !== toName
	) {
		return yield* Effect.fail(
			new McpCallerError(
				`"${toName}" is not a valid connection name. Use 1–100 lowercase letters, numbers, dots, underscores, or hyphens, starting and ending with a letter, number, dot, or underscore, so an {{integration-token:name}} placeholder can reference it.`,
			),
		)
	}
	if (isSealedTokenName(toName)) {
		return yield* Effect.fail(
			new McpCallerError(
				`"${toName}" starts with a prefix Kody reserves for sealed tokens. Pick another name.`,
			),
		)
	}
	if (toName === input.fromName) return
	if (
		yield* isIntegrationNameTaken({
			db: input.env.APP_DB,
			userId: input.userId,
			name: toName,
		})
	) {
		return yield* Effect.fail(
			new McpCallerError(
				`An OAuth connection or MCP server named "${toName}" already exists in this org. Pick another name.`,
			),
		)
	}
	const before = yield* getIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.fromName,
	})
	if (!before || before.credentialId !== input.credentialId) {
		return yield* Effect.fail(
			new McpCallerError('No credential with that id in this org.'),
		)
	}
	const fromContext = userIntegrationCredentialContext(
		input.userId,
		input.fromName,
	)
	const toContext = userIntegrationCredentialContext(input.userId, toName)
	const accessTokenEncrypted = before.accessTokenEncrypted
		? yield* Effect.gen(function* () {
				const plaintext = yield* legacy(
					'secrets.decryptUserOauthAccessToken',
					() =>
						decryptUserOauthAccessToken(
							input.env,
							before.accessTokenEncrypted!,
							fromContext,
						),
				)
				return yield* legacy('secrets.encryptUserOauthAccessToken', () =>
					encryptUserOauthAccessToken(input.env, plaintext, toContext),
				)
			})
		: null
	const refreshTokenEncrypted = before.refreshTokenEncrypted
		? yield* Effect.gen(function* () {
				const plaintext = yield* legacy(
					'secrets.decryptUserOauthRefreshToken',
					() =>
						decryptUserOauthRefreshToken(
							input.env,
							before.refreshTokenEncrypted!,
							fromContext,
						),
				)
				return yield* legacy('secrets.encryptUserOauthRefreshToken', () =>
					encryptUserOauthRefreshToken(input.env, plaintext, toContext),
				)
			})
		: null
	const { written } = yield* renameIntegrationConnectionRow({
		db: input.env.APP_DB,
		userId: input.userId,
		credentialId: input.credentialId,
		fromName: input.fromName,
		toName,
		before,
		after: { accessTokenEncrypted, refreshTokenEncrypted },
	})
	if (!written) {
		return yield* Effect.fail(
			new McpCallerError(
				'The connection changed while renaming it (a token refresh or reconnect). Try the rename again.',
			),
		)
	}
})

export const encryptUserOauthAppClientSecret = Effect.fn(
	'integrations.credentials.encryptUserOauthAppClientSecret',
)(function* (input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	slug: string
	value: string
}) {
	return yield* legacy('secrets.encryptUserOauthClientSecret', () =>
		encryptUserOauthClientSecret(
			input.env,
			input.value,
			userOauthAppCredentialContext(input.userId, input.slug),
		),
	)
})

export const persistUserOauthAppClientSecret = Effect.fn(
	'integrations.credentials.persistUserOauthAppClientSecret',
)(function* (input: {
	env: CredentialEnv
	userId: OwnerId
	slug: string
	value: string
}) {
	const clientSecretEncrypted = yield* encryptUserOauthAppClientSecret(input)
	yield* updateOauthAppClientSecretCiphertext({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: input.slug,
		clientSecretEncrypted,
	})
})

export type IntegrationAccessToken = {
	/** Credential id of the connection row the token was read from. */
	credentialId: string
	accessToken: string | null
}

/** Null when no connection has this name. */
export const resolveIntegrationAccessToken = Effect.fn(
	'integrations.credentials.resolveIntegrationAccessToken',
)(function* (input: {
	env: CredentialEnv
	userId: OwnerId
	name: string
}): Effect.fn.Return<IntegrationAccessToken | null, unknown> {
	const ciphertexts = yield* getIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	if (!ciphertexts) return null
	return {
		credentialId: ciphertexts.credentialId,
		accessToken: ciphertexts.accessTokenEncrypted
			? yield* legacy('secrets.decryptUserOauthAccessToken', () =>
					decryptUserOauthAccessToken(
						input.env,
						ciphertexts.accessTokenEncrypted!,
						userIntegrationCredentialContext(input.userId, input.name),
					),
				)
			: null,
	}
})

/** The connection's credential id, without reading its tokens. */
export const findIntegrationCredentialId = Effect.fn(
	'integrations.credentials.findIntegrationCredentialId',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
}) {
	return yield* getIntegrationCredentialId({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
})

export const resolveIntegrationRefreshToken = Effect.fn(
	'integrations.credentials.resolveIntegrationRefreshToken',
)(function* (input: { env: CredentialEnv; userId: OwnerId; name: string }) {
	const ciphertexts = yield* getIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	if (!ciphertexts?.refreshTokenEncrypted) return null
	return yield* legacy('secrets.decryptUserOauthRefreshToken', () =>
		decryptUserOauthRefreshToken(
			input.env,
			ciphertexts.refreshTokenEncrypted!,
			userIntegrationCredentialContext(input.userId, input.name),
		),
	)
})

export const resolveIntegrationRefreshTokenForLease = Effect.fn(
	'integrations.credentials.resolveIntegrationRefreshTokenForLease',
)(function* (input: {
	env: CredentialEnv
	userId: OwnerId
	name: string
	leaseId: string
	accessTokenEncrypted: string | null
}): Effect.fn.Return<
	| { held: true; refreshToken: string | null }
	| { held: false; savedAt: string | null },
	unknown
> {
	const read = yield* getIntegrationRefreshTokenCiphertextForLease({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
		leaseId: input.leaseId,
		accessTokenEncrypted: input.accessTokenEncrypted,
	})
	if (!read.held) return read
	if (!read.refreshTokenEncrypted) return { held: true, refreshToken: null }
	return {
		held: true,
		refreshToken: yield* legacy('secrets.decryptUserOauthRefreshToken', () =>
			decryptUserOauthRefreshToken(
				input.env,
				read.refreshTokenEncrypted!,
				userIntegrationCredentialContext(input.userId, input.name),
			),
		),
	}
})

export const resolveUserOauthAppClientSecret = Effect.fn(
	'integrations.credentials.resolveUserOauthAppClientSecret',
)(function* (input: { env: CredentialEnv; userId: OwnerId; slug: string }) {
	const encrypted = yield* getOauthAppClientSecretCiphertext({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: input.slug,
	})
	if (!encrypted) return null
	return yield* legacy('secrets.decryptUserOauthClientSecret', () =>
		decryptUserOauthClientSecret(
			input.env,
			encrypted,
			userOauthAppCredentialContext(input.userId, input.slug),
		),
	)
})
