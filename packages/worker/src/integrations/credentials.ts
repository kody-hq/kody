import {
	type OwnerId,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	decryptUserOauthAccessToken,
	decryptUserOauthClientSecret,
	decryptUserOauthRefreshToken,
	encryptUserOauthAccessToken,
	encryptUserOauthClientSecret,
	encryptUserOauthRefreshToken,
	userIntegrationCredentialContext,
	userOauthAppCredentialContext,
} from '#worker/secrets/crypto.ts'
import {
	deleteIntegrationConnection,
	deletePlatformConnectionForRevoke,
	getIntegrationCredentialCiphertexts,
	readIntegrationConnectTarget,
	type IntegrationConnectTarget,
	getIntegrationCredentialId,
	getOauthAppClientSecretCiphertext,
	getIntegrationRefreshTokenCiphertextForLease,
	isIntegrationNameTaken,
	renameIntegrationConnectionRow,
	updateIntegrationCredentialCiphertexts,
	updateOauthAppClientSecretCiphertext,
	type OauthClientSecretBinding,
} from './repo.ts'
import type { IntegrationRefreshPolicy } from './refresh-policy.ts'
import type { GrantedScopes } from './granted-scopes.ts'
import {
	IntegrationConnectConflictError,
	type ConnectionSignIn,
} from './connection-sign-in.ts'
import {
	credentialAuditActions,
	credentialAuditEvent,
	type CredentialAuditChange,
	recordCredentialAudit,
} from '#worker/credentials/credential-audit.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import { isSealedTokenName } from '#worker/credentials/sealed-token.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

import { getPlatformOauthAppClientSecret } from './platform-apps.ts'
import { needsServerExchange } from './platform-token-options.ts'
import { readIntegrationAccessGrant } from './access-grant.ts'
import type { JoinedIntegration } from './types.ts'
import {
	revokePlatformToken,
	type UpstreamRevokeResult,
} from './upstream-revoke.ts'

export { IntegrationConnectConflictError }

type CredentialEnv = Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>

export function createMissingIntegrationAccessTokenMessage(name: string) {
	return `Integration "${name}" does not have a stored access token.`
}

export async function requireIntegrationConnectTarget(input: {
	env: CredentialEnv
	userId: OwnerId
	name: string
}) {
	const target = await readIntegrationConnectTarget({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	if (!target) throw new IntegrationConnectConflictError()
	return target
}

export async function persistIntegrationTokens(input: {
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
	/** Omitted scope on renewal keeps the previous observation. A new grant starts unknown. */
	grantedScopes?: GrantedScopes | null
	connectTarget?: IntegrationConnectTarget | null
	/** Commit the app and connection together with this encrypted grant. */
	writeConnection?: (signIn: ConnectionSignIn) => Promise<unknown>
	/**
	 * Person-initiated connects pass the org audit writer so a reconnect over
	 * an existing token audits as a replaced value. Host-side refresh passes
	 * null: a refresh is not an org change.
	 */
	audit: OrgAuditWriter | null
}): Promise<void> {
	if (
		input.writeConnection &&
		(input.connectTarget === undefined || input.refreshLeaseId !== undefined)
	)
		throw new IntegrationConnectConflictError()
	const previous =
		input.refreshLeaseId !== undefined
			? null
			: input.connectTarget === undefined
				? await requireIntegrationConnectTarget(input)
				: input.connectTarget
	if (input.refreshLeaseId === undefined && !input.writeConnection && !previous)
		throw new IntegrationConnectConflictError()
	const context = userIntegrationCredentialContext(input.userId, input.name)
	const accessTokenEncrypted = await encryptUserOauthAccessToken(
		input.env,
		input.accessToken,
		context,
	)
	const refreshToken = input.refreshToken?.trim() || null
	const refreshTokenEncrypted = refreshToken
		? await encryptUserOauthRefreshToken(input.env, refreshToken, context)
		: null
	const fields = {
		userId: input.userId,
		name: input.name,
		accessTokenEncrypted,
		refreshTokenEncrypted,
		refreshPolicy: input.refreshPolicy,
	}
	const replacement: CredentialAuditChange | null =
		input.audit && previous?.hasAccessToken
			? {
					orgId: input.userId,
					credential: {
						id: previous.credentialId,
						kind: 'integration',
						name: input.name,
					},
					action: credentialAuditActions.valueReplaced,
					details: { fields: ['value'] },
				}
			: null
	if (input.writeConnection) {
		await input.writeConnection({
			replacementAudit:
				input.audit && replacement
					? { audit: input.audit, event: credentialAuditEvent(replacement) }
					: undefined,
			...fields,
			target: previous,
			grantedScopes: input.grantedScopes ?? null,
		})
	} else {
		const { written } = await updateIntegrationCredentialCiphertexts({
			...fields,
			db: input.env.APP_DB,
			grantedScopes: input.grantedScopes,
			connectTarget: previous,
			refreshLeaseId: input.refreshLeaseId,
		})
		if (input.refreshLeaseId !== undefined && !written) {
			throw new Error(
				`Token refresh lease for integration "${input.name}" expired before its tokens were saved.`,
			)
		}
		if (!written) throw new IntegrationConnectConflictError()
	}
	if (!input.writeConnection && replacement) {
		await recordCredentialAudit(input.audit, replacement)
	}
}

/** The names an `{{integration-token:<name>}}` placeholder can reference. */
const integrationNamePattern = /^[a-z0-9._-]{1,100}$/

/**
 * Renames an OAuth connection in place. Its id stays, so grants, package
 * credential mappings, and history follow. The tokens are sealed to the
 * connection name, so they are re-sealed under the new one in the same write.
 */
export async function renameIntegrationConnection(input: {
	env: CredentialEnv
	userId: OwnerId
	credentialId: string
	fromName: string
	toName: string
}): Promise<void> {
	const toName = input.toName.trim()
	if (
		!integrationNamePattern.test(toName) ||
		canonicalIntegrationName(toName) !== toName
	) {
		throw new McpCallerError(
			`"${toName}" is not a valid connection name. Use 1–100 lowercase letters, numbers, dots, underscores, or hyphens, starting and ending with a letter, number, dot, or underscore, so an {{integration-token:name}} placeholder can reference it.`,
		)
	}
	if (isSealedTokenName(toName)) {
		throw new McpCallerError(
			`"${toName}" starts with a prefix Kody reserves for sealed tokens. Pick another name.`,
		)
	}
	if (toName === input.fromName) return
	if (
		await isIntegrationNameTaken({
			db: input.env.APP_DB,
			userId: input.userId,
			name: toName,
		})
	) {
		throw new McpCallerError(
			`An OAuth connection or MCP server named "${toName}" already exists in this org. Pick another name.`,
		)
	}
	const before = await getIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.fromName,
	})
	if (!before || before.credentialId !== input.credentialId) {
		throw new McpCallerError('No credential with that id in this org.')
	}
	const fromContext = userIntegrationCredentialContext(
		input.userId,
		input.fromName,
	)
	const toContext = userIntegrationCredentialContext(input.userId, toName)
	const accessTokenEncrypted = before.accessTokenEncrypted
		? await encryptUserOauthAccessToken(
				input.env,
				await decryptUserOauthAccessToken(
					input.env,
					before.accessTokenEncrypted,
					fromContext,
				),
				toContext,
			)
		: null
	const refreshTokenEncrypted = before.refreshTokenEncrypted
		? await encryptUserOauthRefreshToken(
				input.env,
				await decryptUserOauthRefreshToken(
					input.env,
					before.refreshTokenEncrypted,
					fromContext,
				),
				toContext,
			)
		: null
	const { written } = await renameIntegrationConnectionRow({
		db: input.env.APP_DB,
		userId: input.userId,
		credentialId: input.credentialId,
		fromName: input.fromName,
		toName,
		before,
		after: { accessTokenEncrypted, refreshTokenEncrypted },
	})
	if (!written) {
		throw new McpCallerError(
			'The connection changed while renaming it (a token refresh or reconnect). Try the rename again.',
		)
	}
}

export function encryptUserOauthAppClientSecret(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	slug: string
	value: string
}): Promise<string> {
	return encryptUserOauthClientSecret(
		input.env,
		input.value,
		userOauthAppCredentialContext(input.userId, input.slug),
	)
}

export async function persistUserOauthAppClientSecret(input: {
	env: CredentialEnv
	userId: OwnerId
	slug: string
	value: string
}): Promise<void> {
	await updateOauthAppClientSecretCiphertext({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: input.slug,
		clientSecretEncrypted: await encryptUserOauthAppClientSecret(input),
	})
}

export type IntegrationAccessToken = {
	/** Credential id of the connection row the token was read from. */
	credentialId: string
	accessToken: string | null
}

/** Null when no connection has this name. */
export async function resolveIntegrationAccessToken(input: {
	env: CredentialEnv
	userId: OwnerId
	name: string
	requestOrigin?: string
}): Promise<IntegrationAccessToken | null> {
	const ciphertexts = await readIntegrationAccessGrant({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
		requestOrigin: input.requestOrigin,
	})
	if (!ciphertexts) return null
	return {
		credentialId: ciphertexts.credentialId,
		accessToken: ciphertexts.accessTokenEncrypted
			? await decryptUserOauthAccessToken(
					input.env,
					ciphertexts.accessTokenEncrypted,
					userIntegrationCredentialContext(input.userId, input.name),
				)
			: null,
	}
}

/** The connection's credential id, without reading its tokens. */
export async function findIntegrationCredentialId(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
}): Promise<string | null> {
	return await getIntegrationCredentialId({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
}

export async function resolveIntegrationRefreshToken(input: {
	env: CredentialEnv
	userId: OwnerId
	name: string
}): Promise<string | null> {
	const ciphertexts = await getIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	if (!ciphertexts?.refreshTokenEncrypted) return null
	return decryptUserOauthRefreshToken(
		input.env,
		ciphertexts.refreshTokenEncrypted,
		userIntegrationCredentialContext(input.userId, input.name),
	)
}

export async function resolveIntegrationRefreshTokenForLease(input: {
	env: CredentialEnv
	userId: OwnerId
	name: string
	leaseId: string
	accessTokenEncrypted: string | null
}): Promise<
	| { held: true; refreshToken: string | null }
	| { held: false; savedAt: string | null }
> {
	const read = await getIntegrationRefreshTokenCiphertextForLease({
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
		refreshToken: await decryptUserOauthRefreshToken(
			input.env,
			read.refreshTokenEncrypted,
			userIntegrationCredentialContext(input.userId, input.name),
		),
	}
}

export async function resolveUserOauthAppClientSecret(input: {
	env: CredentialEnv
	userId: OwnerId
	app: OauthClientSecretBinding
}): Promise<string | null> {
	const encrypted = await getOauthAppClientSecretCiphertext({
		db: input.env.APP_DB,
		userId: input.userId,
		app: input.app,
	})
	if (!encrypted) return null
	return decryptUserOauthClientSecret(
		input.env,
		encrypted,
		userOauthAppCredentialContext(input.userId, input.app.slug),
	)
}

// Built-in disconnect audit outcomes are separate from the public
// member-connection revoke API.
type DisconnectRevocation =
	| UpstreamRevokeResult
	| {
			outcome: 'token_invalidated' | 'unconfirmed'
			status: number | null
	  }

/** Explicit disconnects may attempt upstream revocation. Credential moves use the repo directly. */
export async function disconnectIntegrationConnection(input: {
	env: Pick<Env, 'APP_DB'> & Partial<Pick<Env, 'SECRET_STORE_KEY'>>
	existing: JoinedIntegration
}): Promise<{ deleted: boolean; upstream?: DisconnectRevocation }> {
	const { env, existing } = input
	const { userId, name, credentialId } = existing.connection
	const db = env.APP_DB
	if (
		existing.lane !== 'platform' ||
		existing.app.flow !== 'confidential' ||
		!existing.app.tokenOptions?.revocation
	) {
		return { deleted: await deleteIntegrationConnection({ db, userId, name }) }
	}
	const { app } = existing
	const removed = await deletePlatformConnectionForRevoke({
		db,
		userId,
		name,
		credentialId,
		platformAppSlug: app.slug,
		grantVersion: existing.grantVersion,
		verifiedGrant: needsServerExchange(app.tokenOptions),
	})
	if (!removed) return { deleted: false }

	// Local removal and grant cleanup are committed. Never keep the connection
	// alive because the provider or the encryption key is unavailable.
	const ciphertext =
		removed.refreshTokenEncrypted ?? removed.accessTokenEncrypted
	if (!ciphertext)
		return { deleted: true, upstream: { outcome: 'no_token', status: null } }
	const failed = {
		deleted: true,
		upstream: { outcome: 'failed' as const, status: null },
	}
	if (!env.SECRET_STORE_KEY) return failed
	let stage = 'client secret lookup'
	try {
		const keyed = { SECRET_STORE_KEY: env.SECRET_STORE_KEY }
		const clientSecret = await getPlatformOauthAppClientSecret({
			db,
			env: keyed,
			slug: app.slug,
			expectedApp: app,
		})
		if (!clientSecret) return failed
		stage = 'token decryption'
		const context = userIntegrationCredentialContext(
			ownerIdFromStored(userId),
			name,
		)
		const token = removed.refreshTokenEncrypted
			? await decryptUserOauthRefreshToken(keyed, ciphertext, context)
			: await decryptUserOauthAccessToken(keyed, ciphertext, context)
		stage = 'revocation request'
		const upstream = await revokePlatformToken({
			app,
			clientSecret,
			token,
			tokenTypeHint: removed.refreshTokenEncrypted
				? 'refresh_token'
				: 'access_token',
		})
		// RFC 7009 also returns 200 for an obsolete token. A rejected or
		// unfinished rotation can leave a live successor at the provider.
		if (upstream.outcome === 'revoked') {
			return {
				deleted: true,
				upstream: {
					outcome: removed.revocationUncertain
						? 'unconfirmed'
						: 'token_invalidated',
					status: upstream.status,
				},
			}
		}
		return { deleted: true, upstream }
	} catch (error) {
		// Provider and crypto errors can echo credentials. Log only known kinds.
		const kind =
			error instanceof Error &&
			[
				'AbortError',
				'TimeoutError',
				'TypeError',
				'OperationError',
				'DataError',
			].includes(error.name)
				? error.name
				: 'unknown error'
		reportHandledError(
			'platform-disconnect',
			`Failed during ${stage} (${kind}). The provider grant may still be active.`,
		)
		return failed
	}
}
