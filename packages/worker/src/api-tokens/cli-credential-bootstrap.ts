// effect-edge: account write lease accepts a Promise callback
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { bytesToBase64Url } from '@kody-internal/shared/base64.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import type { UserMeterEnv } from '#worker/entitlements/user-meter-client.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'
import { cliTokenScopes, mintCliToken } from './cli-token.ts'
import { localExecuteOrgPermissions } from './legacy-scope-rewrite.ts'
import {
	apiTokenScopeIncludes,
	normalizeApiTokenScopes,
	type ApiTokenScope,
} from './scopes.ts'
import {
	apiTokenLifetimeMissingError,
	apiTokenLifetimeAliases,
	apiTokenPolicy,
	resolveApiTokenLifetime,
	type ApiTokenMintParent,
	type ApiTokenOrgBinding,
	type ApiTokenSecretView,
	type ResolvedApiTokenLifetime,
} from './service.ts'

/**
 * The narrow local-execute set: local-execute parity + `org:read` (account
 * reads) + plain-repo push (`package:write`) + stub package create via
 * `packageGetGitRemote` (`package:create`) + self-revoke (`token:delete`).
 * Bootstrap defaults to {@link cliTokenScopes} (`kody login`). Agent
 * registration still mints this set.
 */
export const cliCredentialBootstrapNarrowScopes = normalizeApiTokenScopes([
	...localExecuteOrgPermissions,
	'org:read',
	'package:write',
	'package:create',
	'token:delete',
]) as Array<ApiTokenScope>

/** Distinct from `kody_at_` so chat/logs can show the CLI command safely. */
export const cliBootstrapCodePrefix = 'kody_bc_'

const bootstrapCodeIdLength = 16
const bootstrapCodeSecretBytes = 24
const bootstrapCodeIdAlphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'

export const cliCredentialBootstrapPolicy = {
	/** Absolute redeem deadline (not sliding). */
	defaultRedeemTtlSeconds: 10 * 60,
	minRedeemTtlSeconds: 60,
	maxRedeemTtlSeconds: 15 * 60,
	maxOutstandingCodesPerUser: 5,
	defaultName: 'kody-cli-bootstrap',
	/**
	 * Same scopes as a `kody login` device token: the full org-permission
	 * vocabulary, capped by the org role at request time and by a parent
	 * token's scopes at mint. Callers narrow it only with explicit `scopes`.
	 */
	defaultScopes: normalizeApiTokenScopes([
		...cliTokenScopes,
	]) as Array<ApiTokenScope>,
	/** Same lifetime as a `kody login` device token (14 days idle / 3 months). */
	defaultLifetime: apiTokenLifetimeAliases.long,
	minIdleTtlSeconds: apiTokenPolicy.minIdleTtlSeconds,
	maxIdleTtlSeconds: apiTokenPolicy.maxIdleTtlSeconds,
	maxMaxLifetimeSeconds: apiTokenPolicy.maxMaxLifetimeSeconds,
	cliCommand: (code: string, lifetimeCliFlags: string) =>
		`npx @kodycodes/cli auth bootstrap --code ${code} ${lifetimeCliFlags}`,
} as const

const bootstrapCodePattern = /^kody_bc_([a-z0-9]{16})_([A-Za-z0-9_-]{32})$/

export type ParsedCliBootstrapCode = {
	codeId: string
	secret: string
}

export type CliCredentialBootstrapView = {
	bootstrap_code: string
	expires_at: string
	cli_command: string
	name: string
	scopes: Array<ApiTokenScope>
	idle_ttl_seconds: number
	max_lifetime_seconds: number
}

function generateBootstrapCodeId() {
	const bytes = crypto.getRandomValues(new Uint8Array(bootstrapCodeIdLength))
	let id = ''
	for (const byte of bytes) {
		id += bootstrapCodeIdAlphabet[byte % bootstrapCodeIdAlphabet.length]
	}
	return id
}

function generateBootstrapCodeSecret() {
	return bytesToBase64Url(
		crypto.getRandomValues(new Uint8Array(bootstrapCodeSecretBytes)),
	)
}

export function formatCliBootstrapCode(input: ParsedCliBootstrapCode) {
	return `${cliBootstrapCodePrefix}${input.codeId}_${input.secret}`
}

export function parseCliBootstrapCode(
	value: string,
): ParsedCliBootstrapCode | null {
	const match = bootstrapCodePattern.exec(value.trim())
	if (!match) return null
	const [, codeId, secret] = match
	if (!codeId || !secret) return null
	return { codeId, secret }
}

const hashBootstrapCode = Effect.fn(
	'cli-credential-bootstrap.hashBootstrapCode',
)(function* (code: string) {
	return yield* legacy(
		'cli-credential-bootstrap.hashBootstrapCode.sha256Hex',
		() => sha256Hex(code.trim()),
	)
})

function readTokenName(name: string) {
	const trimmed = name.trim()
	if (trimmed.length === 0) {
		throw new McpCallerError('Token name must not be empty.')
	}
	if (trimmed.length > apiTokenPolicy.maxNameLength) {
		throw new McpCallerError(
			`Token name must be at most ${apiTokenPolicy.maxNameLength} characters.`,
		)
	}
	return trimmed
}

function readRequiredInteger(input: {
	value: number
	min: number
	max: number
	field: string
}) {
	if (
		!Number.isInteger(input.value) ||
		input.value < input.min ||
		input.value > input.max
	) {
		throw new McpCallerError(
			`${input.field} must be an integer between ${input.min} and ${input.max}.`,
		)
	}
	return input.value
}

const countOutstandingBootstrapCodes = Effect.fn(
	'cli-credential-bootstrap.countOutstandingBootstrapCodes',
)(function* (input: { db: D1Database; userId: OwnerId; now: Date }) {
	const row = yield* d1(
		'cli-credential-bootstrap.countOutstandingBootstrapCodes.first',
		() =>
			input.db
				.prepare(
					`SELECT COUNT(*) AS count, MIN(expires_at) AS oldest_expires_at
			 FROM cli_credential_bootstrap_codes
			 WHERE user_id = ?
			   AND consumed_at IS NULL
			   AND expires_at > ?`,
				)
				.bind(input.userId, input.now.toISOString())
				.first<{ count: number; oldest_expires_at: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	return {
		count: row?.count ?? 0,
		oldestExpiresAt: row?.oldest_expires_at ?? null,
	}
})

const pruneExpiredBootstrapCodes = Effect.fn(
	'cli-credential-bootstrap.pruneExpiredBootstrapCodes',
)(function* (input: { db: D1Database; userId: OwnerId; now: Date }) {
	yield* d1('cli-credential-bootstrap.pruneExpiredBootstrapCodes.run', () =>
		input.db
			.prepare(
				`DELETE FROM cli_credential_bootstrap_codes
			 WHERE user_id = ?
			   AND (
			     (consumed_at IS NOT NULL AND consumed_at < ?)
			     OR (consumed_at IS NULL AND expires_at < ?)
			   )`,
			)
			.bind(
				input.userId,
				new Date(
					input.now.getTime() - apiTokenPolicy.inactiveRetentionSeconds * 1000,
				).toISOString(),
				input.now.toISOString(),
			)
			.run(),
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(Effect.catch(() => Effect.sync(() => (() => undefined)())))
})

function hasExplicitLifetime(input: {
	lifetime?: string | null
	idleTtlSeconds?: number
	maxLifetimeSeconds?: number
}) {
	return (
		(typeof input.lifetime === 'string' && input.lifetime.trim() !== '') ||
		input.idleTtlSeconds !== undefined ||
		input.maxLifetimeSeconds !== undefined
	)
}

function resolveBootstrapLifetime(input: {
	lifetime?: string | null
	idleTtlSeconds?: number
	maxLifetimeSeconds?: number
	parentRemainingSeconds: number | null
}): ResolvedApiTokenLifetime {
	const resolved = hasExplicitLifetime(input)
		? resolveApiTokenLifetime({
				lifetime: input.lifetime,
				idleTtlSeconds: input.idleTtlSeconds,
				maxLifetimeSeconds: input.maxLifetimeSeconds,
				missingError: apiTokenLifetimeMissingError('api'),
			})
		: {
				...cliCredentialBootstrapPolicy.defaultLifetime,
				cliFlags: '--lifetime long',
			}
	if (input.parentRemainingSeconds === null) return resolved
	if (!hasExplicitLifetime(input)) {
		// The default shrinks to fit a shorter-lived parent instead of failing.
		const idleTtlSeconds = Math.min(
			resolved.idleTtlSeconds,
			input.parentRemainingSeconds,
		)
		const maxLifetimeSeconds = Math.min(
			resolved.maxLifetimeSeconds,
			input.parentRemainingSeconds,
		)
		if (
			idleTtlSeconds === resolved.idleTtlSeconds &&
			maxLifetimeSeconds === resolved.maxLifetimeSeconds
		) {
			return resolved
		}
		return {
			idleTtlSeconds,
			maxLifetimeSeconds,
			cliFlags: `--idle-ttl-seconds ${idleTtlSeconds} --max-lifetime-seconds ${maxLifetimeSeconds}`,
		}
	}
	if (input.parentRemainingSeconds < resolved.idleTtlSeconds) {
		throw new McpCallerError(
			'The calling API token expires too soon to mint a CLI bootstrap code.',
		)
	}
	const maxLifetimeSeconds = Math.min(
		resolved.maxLifetimeSeconds,
		input.parentRemainingSeconds,
	)
	if (maxLifetimeSeconds === resolved.maxLifetimeSeconds) return resolved
	return {
		...resolved,
		maxLifetimeSeconds,
		cliFlags: `--idle-ttl-seconds ${resolved.idleTtlSeconds} --max-lifetime-seconds ${maxLifetimeSeconds}`,
	}
}

/**
 * Mint a one-shot bootstrap code for the CLI. Does **not** return a
 * `kody_at_` — the CLI redeems the code over HTTPS.
 */
export const mintCliCredentialBootstrap = Effect.fn(
	'cli-credential-bootstrap.mintCliCredentialBootstrap',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	/**
	 * Stored for org-bound codes only. New CLI bootstraps default to
	 * user-owned tokens (`orgBinding: 'user'`); `orgId` is kept as the
	 * personal org placeholder on the code row.
	 */
	orgId?: string
	/**
	 * Defaults to `user` so new CLI credentials cover every org the person
	 * can access (selected per request with `?org=`). Pass `org` only when
	 * deliberately minting a legacy org-bound token.
	 * Permanent: org-bound and legacy-scoped tokens stay valid until they expire or are revoked.
	 */
	orgBinding?: ApiTokenOrgBinding
	name?: string
	scopes?: ReadonlyArray<unknown>
	lifetime?: string | null
	idleTtlSeconds?: number
	maxLifetimeSeconds?: number
	redeemTtlSeconds?: number
	parent?: ApiTokenMintParent
	now?: Date
}): Effect.fn.Return<CliCredentialBootstrapView, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const name = readTokenName(
		input.name ?? cliCredentialBootstrapPolicy.defaultName,
	)
	const parent = input.parent
	const requestedScopesExplicitly = input.scopes !== undefined
	let scopes!: Array<ApiTokenScope>
	yield* Effect.sync(() => {
		const requested = normalizeApiTokenScopes(
			input.scopes ?? [...cliCredentialBootstrapPolicy.defaultScopes],
		)
		// Parents that omit `scopes` get the intersection of the login scopes
		// and what they hold, so a child never outranks its parent. Explicit
		// `scopes` still escalate-check against the parent. MCP sessions with
		// no parent keep the full set (the org role caps it per request).
		scopes =
			parent && !requestedScopesExplicitly
				? requested.filter((scope) =>
						apiTokenScopeIncludes(parent.scopes, scope),
					)
				: requested
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						return yield* Effect.fail(
							new McpCallerError(
								error instanceof Error ? error.message : String(error),
							),
						)
					}),
		),
	)
	if (scopes.length === 0) {
		return yield* Effect.fail(
			new McpCallerError('At least one scope is required.'),
		)
	}
	if (parent && requestedScopesExplicitly) {
		const missing = scopes.filter(
			(scope) => !apiTokenScopeIncludes(parent.scopes, scope),
		)
		if (missing.length > 0) {
			return yield* Effect.fail(
				new McpCallerError(
					`A token cannot grant scopes it does not hold: ${missing.join(', ')}.`,
				),
			)
		}
	}

	const parentRemainingSeconds = parent
		? Math.floor((Date.parse(parent.maxExpiresAt) - now.getTime()) / 1000)
		: null
	if (
		parentRemainingSeconds !== null &&
		parentRemainingSeconds < cliCredentialBootstrapPolicy.minIdleTtlSeconds
	) {
		return yield* Effect.fail(
			new McpCallerError(
				'The calling API token expires too soon to mint a CLI bootstrap code.',
			),
		)
	}

	const lifetime = resolveBootstrapLifetime({
		lifetime: input.lifetime,
		idleTtlSeconds: input.idleTtlSeconds,
		maxLifetimeSeconds: input.maxLifetimeSeconds,
		parentRemainingSeconds,
	})
	const redeemTtlSeconds = readRequiredInteger({
		value:
			input.redeemTtlSeconds ??
			cliCredentialBootstrapPolicy.defaultRedeemTtlSeconds,
		min: cliCredentialBootstrapPolicy.minRedeemTtlSeconds,
		max: cliCredentialBootstrapPolicy.maxRedeemTtlSeconds,
		field: 'redeem_ttl_seconds',
	})

	yield* pruneExpiredBootstrapCodes({
		db: input.db,
		userId: input.userId,
		now,
	})
	const outstanding = yield* countOutstandingBootstrapCodes({
		db: input.db,
		userId: input.userId,
		now,
	})
	if (
		outstanding.count >= cliCredentialBootstrapPolicy.maxOutstandingCodesPerUser
	) {
		const waitSeconds = outstanding.oldestExpiresAt
			? Math.max(
					1,
					Math.ceil(
						(Date.parse(outstanding.oldestExpiresAt) - now.getTime()) / 1000,
					),
				)
			: null
		return yield* Effect.fail(
			new McpCallerError(
				`This account already has ${cliCredentialBootstrapPolicy.maxOutstandingCodesPerUser} outstanding CLI bootstrap codes. Redeem one, or retry after the oldest expires${waitSeconds === null ? '' : ` in ${String(waitSeconds)}s (${outstanding.oldestExpiresAt})`}.`,
			),
		)
	}

	const codeId = generateBootstrapCodeId()
	const secret = generateBootstrapCodeSecret()
	const bootstrapCode = formatCliBootstrapCode({ codeId, secret })
	const codeHash = yield* hashBootstrapCode(bootstrapCode)
	const nowIso = now.toISOString()
	const expiresAt = new Date(
		now.getTime() + redeemTtlSeconds * 1000,
	).toISOString()

	const orgBinding: ApiTokenOrgBinding =
		input.orgBinding === 'org' ? 'org' : 'user'
	// User-owned codes keep the minting session's org so redeem can report it
	// as `login_org`, like `kody login`. The token itself is still user-owned.
	const orgId = input.orgId?.trim() || input.userId
	yield* d1('cli-credential-bootstrap.mintCliCredentialBootstrap.run', () =>
		input.db
			.prepare(
				`INSERT INTO cli_credential_bootstrap_codes (
				id, user_id, org_id, org_binding, code_hash, name, scopes_json,
				idle_ttl_seconds, max_lifetime_seconds, expires_at, created_at, consumed_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
			)
			.bind(
				codeId,
				input.userId,
				orgId,
				orgBinding,
				codeHash,
				name,
				JSON.stringify(scopes),
				lifetime.idleTtlSeconds,
				lifetime.maxLifetimeSeconds,
				expiresAt,
				nowIso,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	return {
		bootstrap_code: bootstrapCode,
		expires_at: expiresAt,
		cli_command: cliCredentialBootstrapPolicy.cliCommand(
			bootstrapCode,
			lifetime.cliFlags,
		),
		name,
		scopes,
		idle_ttl_seconds: lifetime.idleTtlSeconds,
		max_lifetime_seconds: lifetime.maxLifetimeSeconds,
	}
})

/** Stored bootstrap codes must name an org. Do not fall back to user_id. */
function requireBootstrapOrgId(orgId: unknown): string {
	const trimmed = typeof orgId === 'string' ? orgId.trim() : ''
	if (!trimmed) {
		throw new McpCallerError('CLI bootstrap code is missing an org binding.')
	}
	return trimmed
}

/**
 * Exchange a one-shot bootstrap code for a normal `kody_at_` API token.
 * Burns the code atomically before minting. Omit lifetime to use the lifetime
 * the code was minted for (login `long` by default). An explicit redeem
 * lifetime cannot exceed the idle/max authorized when the code was minted.
 * Pass `env` on the HTTP path so reclaim+mint run under the account write lease.
 */
export const redeemCliCredentialBootstrap = Effect.fn(
	'cli-credential-bootstrap.redeemCliCredentialBootstrap',
)(function* (input: {
	db: D1Database
	code: string
	lifetime?: string | null
	idleTtlSeconds?: number
	maxLifetimeSeconds?: number
	env?: UserMeterEnv
	now?: Date
}): Effect.fn.Return<
	{
		token: ApiTokenSecretView
		userId: OwnerId
		loginOrg: { slug: string } | null
	},
	unknown
> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const parsed = parseCliBootstrapCode(input.code)
	if (!parsed) {
		return yield* Effect.fail(new McpCallerError('Invalid CLI bootstrap code.'))
	}
	// No lifetime on redeem means the lifetime the code was minted for, which
	// defaults to the `kody login` lifetime. Older CLIs still send one.
	const explicitLifetime = hasExplicitLifetime(input)
		? resolveApiTokenLifetime({
				lifetime: input.lifetime,
				idleTtlSeconds: input.idleTtlSeconds,
				maxLifetimeSeconds: input.maxLifetimeSeconds,
				missingError: apiTokenLifetimeMissingError('cli'),
			})
		: null
	const codeHash = yield* hashBootstrapCode(input.code.trim())
	const row = yield* d1(
		'cli-credential-bootstrap.redeemCliCredentialBootstrap.first',
		() =>
			input.db
				.prepare(
					`SELECT id, user_id, org_id, org_binding, code_hash, name, scopes_json,
			        idle_ttl_seconds, max_lifetime_seconds, expires_at, created_at, consumed_at
			 FROM cli_credential_bootstrap_codes
			 WHERE id = ?`,
				)
				.bind(parsed.codeId)
				.first<{
					id: string
					user_id: OwnerId
					org_id: string
					org_binding: string | null
					code_hash: string
					name: string
					scopes_json: string
					idle_ttl_seconds: number
					max_lifetime_seconds: number
					expires_at: string
					created_at: string
					consumed_at: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))

	if (
		!row ||
		!(yield* legacy(
			'cli-credential-bootstrap.redeemCliCredentialBootstrap.timingSafeEqualString',
			() => timingSafeEqualString(row.code_hash, codeHash),
		))
	) {
		return yield* Effect.fail(new McpCallerError('Invalid CLI bootstrap code.'))
	}
	if (row.consumed_at) {
		return yield* Effect.fail(
			new McpCallerError('CLI bootstrap code was already redeemed.'),
		)
	}
	if (Date.parse(row.expires_at) <= now.getTime()) {
		return yield* Effect.fail(new McpCallerError('CLI bootstrap code expired.'))
	}
	const requested = explicitLifetime ?? {
		idleTtlSeconds: row.idle_ttl_seconds,
		maxLifetimeSeconds: row.max_lifetime_seconds,
	}
	if (
		requested.idleTtlSeconds > row.idle_ttl_seconds ||
		requested.maxLifetimeSeconds > row.max_lifetime_seconds
	) {
		return yield* Effect.fail(
			new McpCallerError(
				`Redeem lifetime cannot exceed the bootstrap code's authorized idle_ttl_seconds (${row.idle_ttl_seconds}) and max_lifetime_seconds (${row.max_lifetime_seconds}). Call cliCredentialBootstrap again with a longer lifetime if needed.`,
			),
		)
	}
	// Absolute expiry is anchored to code created_at + authorized max. Reject
	// before burning when that window has already ended so a late redeem does
	// not consume the code and hand back an already-expired token.
	const authorizedMaxExpiresAtMs =
		Date.parse(row.created_at) + row.max_lifetime_seconds * 1000
	if (authorizedMaxExpiresAtMs <= now.getTime()) {
		return yield* Effect.fail(
			new McpCallerError(
				`The bootstrap code's authorized token lifetime window has already ended. Call cliCredentialBootstrap again.`,
			),
		)
	}
	// Reject before burning so a code with no org binding can be repaired.
	const orgId = requireBootstrapOrgId(row.org_id)
	const orgBinding: ApiTokenOrgBinding =
		row.org_binding === 'user' ? 'user' : 'org'

	const burnAndMint = Effect.fn(
		'cli-credential-bootstrap.redeemCliCredentialBootstrap.burnAndMint',
	)(function* () {
		const user = yield* d1(
			'cli-credential-bootstrap.redeemCliCredentialBootstrap.burnAndMint.first',
			() =>
				input.db
					.prepare(
						`SELECT deleting_at, suspended_at, password_changed_at
				 FROM users
				 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(row.user_id)
					.first<{
						deleting_at: string | null
						suspended_at: string | null
						password_changed_at: string | null
					}>(),
		).pipe(Effect.mapError(outboundCause))
		const invalidated =
			!user ||
			Boolean(user.deleting_at) ||
			Boolean(user.suspended_at) ||
			isCredentialInvalidatedByStoredPasswordChange({
				issuedAtMs: Date.parse(row.created_at),
				storedPasswordChangedAt: user.password_changed_at,
			})

		const consumedAt = now.toISOString()
		const burned = yield* d1(
			'cli-credential-bootstrap.redeemCliCredentialBootstrap.burnAndMint.run',
			() =>
				input.db
					.prepare(
						`UPDATE cli_credential_bootstrap_codes
				 SET consumed_at = ?
				 WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
					)
					.bind(consumedAt, row.id, consumedAt)
					.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((burned.meta.changes ?? 0) !== 1) {
			return yield* Effect.fail(
				new McpCallerError('CLI bootstrap code was already redeemed.'),
			)
		}
		if (invalidated) {
			return yield* Effect.fail(
				new McpCallerError('Invalid CLI bootstrap code.'),
			)
		}

		let scopes!: Array<ApiTokenScope>
		yield* Effect.sync(() => {
			scopes = normalizeApiTokenScopes(
				JSON.parse(row.scopes_json) as Array<unknown>,
			)
		}).pipe(
			Effect.catchCause((cause4) =>
				Cause.hasInterrupts(cause4)
					? Effect.failCause(cause4)
					: Effect.gen(function* () {
							return yield* Effect.fail(
								new McpCallerError('Stored bootstrap scopes are invalid.'),
							)
						}),
			),
		)

		const token = yield* mintCliToken({
			db: input.db,
			userId: row.user_id,
			orgId,
			orgBinding,
			name: row.name,
			scopes,
			idleTtlSeconds: requested.idleTtlSeconds,
			maxLifetimeSeconds: requested.maxLifetimeSeconds,
			createdVia: 'cli-bootstrap',
			// Absolute expiry cannot restart past the window authorized when the
			// code was minted (parent clamps live in stored max_lifetime_seconds).
			parent: {
				scopes,
				maxExpiresAt: new Date(authorizedMaxExpiresAtMs).toISOString(),
			},
			now,
		})
		// Personal orgs may have no `orgs` row; their slug is the username.
		// Without a slug the CLI parks the token as pending behind the older login.
		const loginOrgSlug =
			(yield* legacy(
				'cli-credential-bootstrap.redeemCliCredentialBootstrap.burnAndMint.loadOrgSlug',
				() => loadOrgSlug(input.db, orgId),
			).pipe(Effect.catch(() => Effect.sync(() => (() => null)())))) ??
			(yield* legacy(
				'cli-credential-bootstrap.redeemCliCredentialBootstrap.burnAndMint.loadOrgUsernameFallback',
				() => loadOrgUsernameFallback(input.db, orgId),
			).pipe(Effect.catch(() => Effect.sync(() => (() => null)()))))
		return {
			token,
			userId: row.user_id,
			loginOrg: loginOrgSlug ? { slug: loginOrgSlug } : null,
		}
	})

	const env = input.env
	if (env) {
		return yield* legacy(
			'cli-credential-bootstrap.redeemCliCredentialBootstrap.withAccountWriteLease',
			() =>
				withAccountWriteLease({
					db: input.db,
					stableUserId: row.user_id,
					holder: 'api:cliCredentialBootstrapRedeem',
					env,
					write: () => runEdge(burnAndMint()),
				}),
		)
	}
	return yield* burnAndMint()
})
