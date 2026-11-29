/**
 * Login sessions persisted across isolates and runs (ADR 0068, 2026-10-29).
 * The session token is encrypted with its own purpose and bound to the
 * credential id and revision, so an edit to the value, exchange, hosts, or
 * inject strands it. One exchange runs at a time per credential: the caller
 * that wins the D1 lease runs it and writes the session; the others poll and
 * reuse that session, so a rotating provider never sees one refresh token
 * twice. A crashed holder's lease lapses after `leaseMs`. Credential ids are
 * global, so a claim re-points `user_id` after an org transfer; the old
 * owner's ciphertext is bound to that owner and never decrypts for the new one.
 *
 * A failed exchange is recorded on the row for the revision that failed
 * (ADR 0090, 2026-10-30): until `retry_after` passes, callers fail fast with a
 * retry-after instead of running the exchange again, and `invalid_grant`
 * stops the exchange until a new revision (a saved value) replaces it.
 */
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	decryptLoginCredentialSession,
	encryptLoginCredentialSession,
	loginCredentialSessionContext,
} from '#mcp/secrets/crypto.ts'
import {
	CredentialLoginFailedError,
	CredentialLoginNeedsReconnectError,
	CredentialLoginRetryLaterError,
} from './credential-request.ts'

/**
 * A replacement login value the exchange returned (a rotated refresh token):
 * `valueStatement` writes it only while the credential is unchanged, and the
 * session is stored under `revision` only when that write landed.
 */
/** The credential changed after the caller read it; re-read and retry. */
export class StaleLoginCredentialError extends Error {
	constructor() {
		super('The login credential changed while waiting for its session.')
		this.name = 'StaleLoginCredentialError'
	}
}

export type LoginValueReplacement = {
	valueStatement: D1PreparedStatement
	credentialId: string
	encryptedValue: string
	revision: string
}

/** `expiresAt` is null when the response says the token is already expired. */
export type LoginSession = {
	token: string
	expiresAt: number | null
	replacement?: LoginValueReplacement
}

export type ObtainedLoginSession = {
	session: LoginSession
	source: 'stored' | 'new'
	/** Null when the session was not stored (already expired). */
	sessionId: string | null
	/** Whether a replacement login value from the exchange was saved. */
	valueReplaced: boolean
}

export type StoredLoginSession = {
	sessionId: string
	token: string
	expiresAt: number
}

type SessionEnv = Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>

type SessionKey = {
	ownerId: OwnerId
	credentialId: string
	revision: string
}

const defaultLeaseMs = 60_000
const defaultPollMs = 250

/** The first wait after a failed exchange; it doubles per failure in a row. */
export const loginFailureBaseMs = 30_000
/** The longest wait between exchange attempts while failures continue. */
export const loginFailureMaxMs = 15 * 60_000
/** A provider's `Retry-After` beyond this is capped. */
const maxProviderRetryAfterMs = 60 * 60_000

type LoginFailureKind =
	/** The exchange failed (network, timeout, HTTP error, no token). */
	| 'exchange'
	/** A host answered 401 again to a freshly exchanged session. */
	| 'rejected'
	/** The provider answered `invalid_grant`; only a new revision clears it. */
	| 'needs_reconnect'

type LoginFailure = {
	kind: LoginFailureKind
	count: number
	retryAfter: number | null
}

export function loginFailureBackoffMs(count: number) {
	return Math.min(
		loginFailureBaseMs * 2 ** Math.min(Math.max(count, 1) - 1, 16),
		loginFailureMaxMs,
	)
}

function secondsUntil(at: number, now: number) {
	return Math.max(1, Math.ceil((at - now) / 1000))
}

function isFailureKind(value: unknown): value is LoginFailureKind {
	return (
		value === 'exchange' || value === 'rejected' || value === 'needs_reconnect'
	)
}

const readLoginFailure = Effect.fn('login-session-store.readLoginFailure')(
	function* (
		db: D1Database,
		input: SessionKey,
	): Effect.fn.Return<LoginFailure | null, unknown> {
		const row = yield* d1('login-session-store.readLoginFailure.first', () =>
			db
				.prepare(
					`SELECT failure_kind, failure_count, retry_after
			FROM login_credential_sessions
			WHERE credential_id = ? AND user_id = ? AND failure_revision = ?`,
				)
				.bind(input.credentialId, input.ownerId, input.revision)
				.first<{
					failure_kind: string | null
					failure_count: number | null
					retry_after: number | null
				}>(),
		).pipe(Effect.mapError(outboundCause))
		if (!row || !isFailureKind(row.failure_kind)) return null
		return {
			kind: row.failure_kind,
			count: row.failure_count ?? 1,
			retryAfter: row.retry_after,
		}
	},
)

/**
 * Throws when a recorded failure means this caller must not run the exchange
 * yet. A `rejected` failure only holds back callers retrying after a 401.
 */
function refuseWhileCoolingDown(
	failure: LoginFailure | null,
	input: { now: number; rejected: boolean },
) {
	if (!failure) return
	if (failure.kind === 'needs_reconnect') {
		throw new CredentialLoginNeedsReconnectError()
	}
	if (failure.retryAfter === null || failure.retryAfter <= input.now) return
	if (failure.kind === 'exchange' || input.rejected) {
		throw new CredentialLoginRetryLaterError(
			secondsUntil(failure.retryAfter, input.now),
		)
	}
}

/**
 * Records a failed exchange for this revision while `leaseId` holds the lease,
 * and releases the lease. Returns the error callers see: needs-reconnect for
 * `invalid_grant`, otherwise the failure with its retry-after.
 */
const recordFailureUnderLease = Effect.fn(
	'login-session-store.recordFailureUnderLease',
)(function* (
	input: SessionKey & {
		db: D1Database
		leaseId: string
		error: CredentialLoginFailedError
		previous: LoginFailure | null
		now: number
	},
) {
	const count =
		input.previous?.kind === 'exchange' ? input.previous.count + 1 : 1
	const providerMs =
		input.error.providerRetryAfterSeconds === null
			? 0
			: Math.min(
					input.error.providerRetryAfterSeconds * 1000,
					maxProviderRetryAfterMs,
				)
	const delayMs = Math.max(loginFailureBackoffMs(count), providerMs)
	const needsReconnect = input.error.invalidGrant
	const result = yield* d1(
		'login-session-store.recordFailureUnderLease.run',
		() =>
			input.db
				.prepare(
					`UPDATE login_credential_sessions
			SET failure_revision = ?, failure_kind = ?, failure_count = ?,
				retry_after = ?, lease_id = NULL, lease_expires_at = NULL,
				updated_at = ?
			WHERE credential_id = ? AND user_id = ? AND lease_id = ?`,
				)
				.bind(
					input.revision,
					needsReconnect ? 'needs_reconnect' : 'exchange',
					count,
					needsReconnect ? null : input.now + delayMs,
					new Date(input.now).toISOString(),
					input.credentialId,
					input.ownerId,
					input.leaseId,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return {
		recorded: (result.meta.changes ?? 0) > 0,
		error: needsReconnect
			? new CredentialLoginNeedsReconnectError()
			: new CredentialLoginFailedError(input.error.status, {
					retryAfterSeconds: Math.ceil(delayMs / 1000),
				}),
	}
})

/**
 * After the gateway retried a request with a freshly exchanged session:
 * another 401 records a `rejected` failure (with backoff) so the next 401
 * does not run the exchange again until it passes; success clears it.
 */
export const recordRetriedLoginSession = Effect.fn(
	'login-session-store.recordRetriedLoginSession',
)(function* (
	env: Pick<SessionEnv, 'APP_DB'>,
	input: { sessionId: string; rejected: boolean; now?: number },
) {
	const db = env.APP_DB
	if (!input.rejected) {
		yield* d1('login-session-store.recordRetriedLoginSession.run', () =>
			db
				.prepare(
					`UPDATE login_credential_sessions
				SET failure_revision = NULL, failure_kind = NULL, failure_count = NULL,
					retry_after = NULL
				WHERE session_id = ? AND failure_kind = 'rejected'`,
				)
				.bind(input.sessionId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return
	}
	const row = yield* d1(
		'login-session-store.recordRetriedLoginSession.first',
		() =>
			db
				.prepare(
					`SELECT revision, failure_revision, failure_kind, failure_count
			FROM login_credential_sessions WHERE session_id = ?`,
				)
				.bind(input.sessionId)
				.first<{
					revision: string | null
					failure_revision: string | null
					failure_kind: string | null
					failure_count: number | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row?.revision) return
	const now = input.now ?? (yield* Clock.currentTimeMillis)
	const count =
		row.failure_kind === 'rejected' && row.failure_revision === row.revision
			? (row.failure_count ?? 0) + 1
			: 1
	yield* d1('login-session-store.recordRetriedLoginSession.run', () =>
		db
			.prepare(
				`UPDATE login_credential_sessions
			SET failure_revision = revision, failure_kind = 'rejected',
				failure_count = ?, retry_after = ?, updated_at = ?
			WHERE session_id = ?`,
			)
			.bind(
				count,
				now + loginFailureBackoffMs(count),
				new Date(now).toISOString(),
				input.sessionId,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const readStoredLoginSession = Effect.fn(
	'login-session-store.readStoredLoginSession',
)(function* (
	input: SessionKey & { env: SessionEnv; now?: number },
): Effect.fn.Return<StoredLoginSession | null, unknown> {
	const row = yield* d1(
		'login-session-store.readStoredLoginSession.first',
		() =>
			input.env.APP_DB.prepare(
				`SELECT revision, session_id, session_encrypted, expires_at
		FROM login_credential_sessions
		WHERE credential_id = ? AND user_id = ?`,
			)
				.bind(input.credentialId, input.ownerId)
				.first<{
					revision: string | null
					session_id: string | null
					session_encrypted: string | null
					expires_at: number | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (
		!row ||
		row.revision !== input.revision ||
		!row.session_id ||
		!row.session_encrypted ||
		row.expires_at === null ||
		row.expires_at <= (input.now ?? (yield* Clock.currentTimeMillis))
	) {
		return null
	}
	const {
		session_id: sessionId,
		session_encrypted: encrypted,
		expires_at: expiresAt,
	} = row
	return yield* Effect.gen(function* () {
		const token = yield* legacy('decryptLoginCredentialSession', () =>
			decryptLoginCredentialSession(
				input.env,
				encrypted,
				loginCredentialSessionContext(input),
			),
		)
		return { sessionId, token, expiresAt }
	}).pipe(
		Effect.catchCauseIf(
			(cause) => !Cause.hasInterruptsOnly(cause),
			() => Effect.succeed(null),
		),
	)
})

/** The credential still exists, undeleted, under this owner. */
const liveCredentialSql = `SELECT 1 FROM secret_entries AS e
	JOIN secret_buckets AS b ON b.id = e.bucket_id
	WHERE e.id = ? AND b.user_id = ?
		AND e.deleted_at IS NULL AND b.deleted_at IS NULL`

const credentialIsLive = Effect.fn('login-session-store.credentialIsLive')(
	function* (db: D1Database, input: SessionKey) {
		const row = yield* d1('login-session-store.credentialIsLive.first', () =>
			db
				.prepare(liveCredentialSql)
				.bind(input.credentialId, input.ownerId)
				.first(),
		).pipe(Effect.mapError(outboundCause))
		return row !== null
	},
)

const claimLease = Effect.fn('login-session-store.claimLease')(function* (
	input: SessionKey & {
		db: D1Database
		leaseId: string
		now: number
		leaseMs: number
	},
) {
	const result = yield* d1('login-session-store.claimLease.run', () =>
		input.db
			.prepare(
				`INSERT INTO login_credential_sessions
				(credential_id, user_id, lease_id, lease_expires_at, updated_at)
			SELECT ?, ?, ?, ?, ?
			WHERE EXISTS (${liveCredentialSql})
			ON CONFLICT (credential_id) DO UPDATE SET
				user_id = excluded.user_id,
				lease_id = excluded.lease_id,
				lease_expires_at = excluded.lease_expires_at,
				updated_at = excluded.updated_at
			WHERE login_credential_sessions.lease_id IS NULL
				OR login_credential_sessions.lease_expires_at IS NULL
				OR login_credential_sessions.lease_expires_at <= ?`,
			)
			.bind(
				input.credentialId,
				input.ownerId,
				input.leaseId,
				input.now + input.leaseMs,
				new Date(input.now).toISOString(),
				input.credentialId,
				input.ownerId,
				input.now,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

const releaseLease = Effect.fn('login-session-store.releaseLease')(function* (
	db: D1Database,
	credentialId: string,
	leaseId: string,
) {
	yield* d1('login-session-store.releaseLease.run', () =>
		db
			.prepare(
				`UPDATE login_credential_sessions
			SET lease_id = NULL, lease_expires_at = NULL
			WHERE credential_id = ? AND lease_id = ?`,
			)
			.bind(credentialId, leaseId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

/** A success clears exchange failures but keeps a `rejected` one's backoff. */
const keepRejectedFailure = [
	'failure_revision',
	'failure_kind',
	'failure_count',
	'retry_after',
]
	.map(
		(column) =>
			`${column} = CASE WHEN failure_kind = 'rejected' THEN ${column} END`,
	)
	.join(', ')

/**
 * Writes the session only while `leaseId` still holds the lease. With a
 * replacement value, the value write and the session write run in one batch,
 * and the session lands only when the value write did.
 */
const writeSessionUnderLease = Effect.fn(
	'login-session-store.writeSessionUnderLease',
)(function* (
	input: SessionKey & {
		env: SessionEnv
		leaseId: string
		session: LoginSession
	},
): Effect.fn.Return<
	{ sessionId: string | null; valueReplaced: boolean },
	unknown
> {
	const db = input.env.APP_DB
	const { replacement, expiresAt } = input.session
	const revision = replacement?.revision ?? input.revision
	const sessionId = expiresAt === null ? null : crypto.randomUUID()
	const encrypted =
		expiresAt === null
			? null
			: yield* legacy('encryptLoginCredentialSession', () =>
					encryptLoginCredentialSession(
						input.env,
						input.session.token,
						loginCredentialSessionContext({ ...input, revision }),
					),
				)
	const guard = replacement
		? `AND EXISTS (SELECT 1 FROM secret_entries WHERE id = ? AND encrypted_value = ?)`
		: ''
	const guardBindings = replacement
		? [replacement.credentialId, replacement.encryptedValue]
		: []
	const sessionWrite = db
		.prepare(
			`UPDATE login_credential_sessions
			SET revision = ?, session_id = ?, session_encrypted = ?, expires_at = ?,
				lease_id = NULL, lease_expires_at = NULL, updated_at = ?,
				${keepRejectedFailure}
			WHERE credential_id = ? AND user_id = ? AND lease_id = ? ${guard}`,
		)
		.bind(
			revision,
			sessionId,
			encrypted,
			expiresAt,
			new Date(yield* Clock.currentTimeMillis).toISOString(),
			input.credentialId,
			input.ownerId,
			input.leaseId,
			...guardBindings,
		)
	if (!replacement) {
		const result = yield* d1(
			'login-session-store.writeSessionUnderLease.run',
			() => sessionWrite.run(),
		).pipe(Effect.mapError(outboundCause))
		return {
			sessionId: (result.meta.changes ?? 0) > 0 ? sessionId : null,
			valueReplaced: false,
		}
	}
	const [valueResult, sessionResult] = yield* d1(
		'login-session-store.writeSessionUnderLease.batch',
		() => db.batch([replacement.valueStatement, sessionWrite]),
	).pipe(Effect.mapError(outboundCause))
	const valueReplaced = (valueResult?.meta.changes ?? 0) > 0
	if (!valueReplaced) yield* releaseLease(db, input.credentialId, input.leaseId)
	return {
		sessionId:
			valueReplaced && (sessionResult?.meta.changes ?? 0) > 0
				? sessionId
				: null,
		valueReplaced,
	}
})

/** Drops the stored session only if it is still the one a host rejected. */
const dropRejectedSession = Effect.fn(
	'login-session-store.dropRejectedSession',
)(function* (db: D1Database, credentialId: string, sessionId: string) {
	yield* d1('login-session-store.dropRejectedSession.run', () =>
		db
			.prepare(
				`UPDATE login_credential_sessions
			SET session_id = NULL, session_encrypted = NULL, expires_at = NULL
			WHERE credential_id = ? AND session_id = ?`,
			)
			.bind(credentialId, sessionId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * The credential's live session: a stored one for this revision, or one
 * `exchange` mints while this caller holds the lease. Callers that lose the
 * lease wait (up to twice the lease) for the holder's session. A
 * `rejectedSessionId` (a host answered 401 to it) is dropped first, unless
 * another caller already replaced it, in which case its session is reused.
 */
export const obtainLoginSession = Effect.fn(
	'login-session-store.obtainLoginSession',
)(function* (
	input: SessionKey & {
		env: SessionEnv
		exchange: () => Effect.Effect<LoginSession, unknown>
		/** A single-request exchange shares throttling, but never reads or saves a token. */
		cacheSession?: false
		/** Whether the credential still matches what the caller read. */
		isCurrent?: () => Effect.Effect<boolean, unknown>
		rejectedSessionId?: string | null
		leaseMs?: number
		pollMs?: number
	},
): Effect.fn.Return<ObtainedLoginSession, unknown> {
	const leaseMs = input.leaseMs ?? defaultLeaseMs
	const pollMs = input.pollMs ?? defaultPollMs
	const deadline = (yield* Clock.currentTimeMillis) + leaseMs * 2
	const leaseId = crypto.randomUUID()
	const rejected = Boolean(input.rejectedSessionId)
	const cacheSession = input.cacheSession !== false
	if (input.rejectedSessionId) {
		refuseWhileCoolingDown(yield* readLoginFailure(input.env.APP_DB, input), {
			now: yield* Clock.currentTimeMillis,
			rejected,
		})
		yield* dropRejectedSession(
			input.env.APP_DB,
			input.credentialId,
			input.rejectedSessionId,
		)
	}
	for (;;) {
		const stored = cacheSession ? yield* readStoredLoginSession(input) : null
		if (stored) {
			return {
				session: stored,
				source: 'stored',
				sessionId: stored.sessionId,
				valueReplaced: false,
			}
		}
		refuseWhileCoolingDown(yield* readLoginFailure(input.env.APP_DB, input), {
			now: yield* Clock.currentTimeMillis,
			rejected,
		})
		const now = yield* Clock.currentTimeMillis
		if (
			yield* claimLease({
				...input,
				db: input.env.APP_DB,
				leaseId,
				now,
				leaseMs,
			})
		) {
			let leaseCleared = false
			{
				const completion2 = yield* Effect.gen(function* () {
					// The holder may have published between the read and the claim.
					const storedAfterClaim = cacheSession
						? yield* readStoredLoginSession(input)
						: null
					if (storedAfterClaim) {
						return {
							kind: 'return' as const,
							value: {
								session: storedAfterClaim,
								source: 'stored' as const,
								sessionId: storedAfterClaim.sessionId,
								valueReplaced: false,
							},
						}
					}
					// A rotation may have committed after the caller read the credential.
					const failure = yield* readLoginFailure(input.env.APP_DB, input)
					refuseWhileCoolingDown(failure, {
						now: yield* Clock.currentTimeMillis,
						rejected,
					})
					if (input.isCurrent && !(yield* input.isCurrent())) {
						return yield* Effect.fail(new StaleLoginCredentialError())
					}

					const session = yield* Effect.suspend(input.exchange).pipe(
						Effect.catch((error) =>
							Effect.gen(function* () {
								if (!(error instanceof CredentialLoginFailedError))
									return yield* Effect.fail(error)
								const recorded = yield* recordFailureUnderLease({
									...input,
									db: input.env.APP_DB,
									leaseId,
									error,
									previous: failure,
									now: yield* Clock.currentTimeMillis,
								})
								leaseCleared = recorded.recorded
								return yield* Effect.fail(recorded.error)
							}),
						),
					)
					if (!cacheSession) {
						yield* d1('login-session-store.obtainLoginSession.run', () =>
							input.env.APP_DB.prepare(
								`DELETE FROM login_credential_sessions
						WHERE credential_id = ? AND user_id = ? AND lease_id = ?`,
							)
								.bind(input.credentialId, input.ownerId, leaseId)
								.run(),
						).pipe(Effect.mapError(outboundCause))
						leaseCleared = true
					}
					if (
						!cacheSession ||
						(session.expiresAt === null && !session.replacement)
					) {
						return {
							kind: 'return' as const,
							value: {
								session,
								source: 'new' as const,
								sessionId: null,
								valueReplaced: false,
							},
						}
					}
					const written = yield* writeSessionUnderLease({
						...input,
						leaseId,
						session,
					})
					leaseCleared = true
					return {
						kind: 'return' as const,
						value: { session, source: 'new' as const, ...written },
					}
				}).pipe(
					Effect.onExit(() =>
						leaseCleared
							? Effect.void
							: releaseLease(input.env.APP_DB, input.credentialId, leaseId),
					),
				)
				if (completion2.kind === 'return') return completion2.value
			}
		}
		if (!(yield* credentialIsLive(input.env.APP_DB, input))) {
			return yield* Effect.fail(new CredentialLoginFailedError(null))
		}
		if ((yield* Clock.currentTimeMillis) + pollMs > deadline)
			return yield* Effect.fail(new CredentialLoginFailedError(null))
		yield* Effect.sleep(pollMs)
	}
})

/** Statement that deletes the sessions of the credentials `credentialIdSql` selects. */
export function deleteLoginSessionsStatement(
	db: D1Database,
	input: { credentialIdSql: string; credentialIdBindings: Array<unknown> },
): D1PreparedStatement {
	return db
		.prepare(
			`DELETE FROM login_credential_sessions
			WHERE credential_id IN (${input.credentialIdSql})`,
		)
		.bind(...input.credentialIdBindings)
}
