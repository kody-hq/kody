import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	decryptWebhookHmacSecret,
	encryptWebhookHmacSecret,
	userWebhookHmacSecretContext,
} from '#mcp/secrets/crypto.ts'
import { liveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	clearWebhookEndpointPreviousHmacSecret,
	listWebhookEndpointsByHmacSecretName,
	setWebhookEndpointHmacVerificationState,
} from './repo.ts'
import {
	isWebhookPreviousHmacLive,
	type WebhookEndpointRecord,
	webhookHmacSecretRotationGraceExpiresAt,
} from './types.ts'

/**
 * Package scope wins over user for webhook-secret resolution. A user-scoped
 * value change must not attach previous_* onto an endpoint whose declared
 * secretName resolves to a package secret of the same name.
 *
 * Existence only — no decrypt. Inline SQL so this module stays outside the
 * credential-storage door (`getSecretEntry` is resolveCredential-only).
 */
const packageOwnsWebhookSecretName = Effect.fn(
	'webhooks.hmac-rotation.packageOwnsWebhookSecretName',
)(function* (input: {
	db: D1Database
	userId: string
	packageId: string
	secretName: string
}): Effect.fn.Return<boolean, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const row = yield* d1(
		'webhooks.hmac-rotation.packageOwnsWebhookSecretName',
		() =>
			input.db
				.prepare(
					`SELECT 1 AS hit
			FROM secret_buckets b
			JOIN secret_entries e ON e.bucket_id = b.id
			WHERE b.user_id = ?
				AND b.scope = 'package'
				AND b.binding_key = ?
				AND e.name = ?
				AND e.kind = 'secret'
				AND (b.expires_at IS NULL OR b.expires_at > ?)
				AND ${liveDeletedAtSql('b')}
				AND ${liveDeletedAtSql('e')}
			LIMIT 1`,
				)
				.bind(input.userId, input.packageId, input.secretName, now)
				.first<{ hit: number }>(),
	)
	return row != null
})

/**
 * Snapshot of the declared signing value for change detection. Platform
 * ciphertext only — never returned to package code or MCP.
 */
export const encryptWebhookVerificationSnapshot = Effect.fn(
	'webhooks.hmac-rotation.encryptWebhookVerificationSnapshot',
)(function* (input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	endpointId: string
	plaintext: string
}): Effect.fn.Return<string, unknown> {
	return yield* legacy('secrets.encryptWebhookHmacSecret', () =>
		encryptWebhookHmacSecret(
			input.env,
			input.plaintext,
			userWebhookHmacSecretContext(input.userId, input.endpointId),
		),
	)
})

export const decryptWebhookVerificationSnapshot = Effect.fn(
	'webhooks.hmac-rotation.decryptWebhookVerificationSnapshot',
)(function* (input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	endpointId: string
	encrypted: string
}): Effect.fn.Return<string, unknown> {
	return yield* legacy('secrets.decryptWebhookHmacSecret', () =>
		decryptWebhookHmacSecret(
			input.env,
			input.encrypted,
			userWebhookHmacSecretContext(input.userId, input.endpointId),
		),
	)
})

/**
 * After a user secret value changes, keep the outgoing plaintext as a
 * co-signer on every webhook that last reconciled that secretName. Writes
 * only identity + ciphertext columns on the endpoint — never package code.
 */
export const rotateWebhookHmacSecretsForSecretValueChange = Effect.fn(
	'webhooks.hmac-rotation.rotateWebhookHmacSecretsForSecretValueChange',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	userId: OwnerId
	secretName: string
	credentialId?: string | null
	previousPlaintext: string
	/** When known, advance the verification snapshot so ingress does not
	 * treat the same value change as a second rotation. */
	nextPlaintext?: string
	/**
	 * Package-scoped secret updates must pass the package id so another
	 * package's webhook with the same secretName is not rotated.
	 */
	packageId?: string
	now?: Date | string
}): Effect.fn.Return<number, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const secretName = input.secretName.trim()
	if (!secretName || !input.previousPlaintext) return 0
	const endpoints = yield* listWebhookEndpointsByHmacSecretName({
		db: input.env.APP_DB,
		userId: input.userId,
		hmacSecretName: secretName,
		hmacCredentialId: input.credentialId ?? undefined,
		...(input.packageId ? { packageId: input.packageId } : {}),
	})
	const userScopedUpdate = !input.packageId
	let updated = 0
	for (const endpoint of endpoints) {
		if (userScopedUpdate) {
			if (
				!endpoint.hmacCredentialId &&
				(yield* packageOwnsWebhookSecretName({
					db: input.env.APP_DB,
					userId: input.userId,
					packageId: endpoint.packageId,
					secretName,
				}))
			) {
				continue
			}
			if (!endpoint.hmacVerificationSecretEncrypted) continue
			const snapshotPlaintext = yield* decryptWebhookVerificationSnapshot({
				env: input.env,
				userId: input.userId,
				endpointId: endpoint.id,
				encrypted: endpoint.hmacVerificationSecretEncrypted,
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn('webhook-rotation-snapshot-decrypt-failed', {
							endpointId: endpoint.id,
							error,
						})
						return null
					}),
				),
			)
			if (snapshotPlaintext === null) continue
			if (snapshotPlaintext !== input.previousPlaintext) continue
		} else if (endpoint.hmacVerificationSecretEncrypted) {
			const snapshotPlaintext = yield* decryptWebhookVerificationSnapshot({
				env: input.env,
				userId: input.userId,
				endpointId: endpoint.id,
				encrypted: endpoint.hmacVerificationSecretEncrypted,
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn('webhook-rotation-snapshot-decrypt-failed', {
							endpointId: endpoint.id,
							error,
						})
						return null
					}),
				),
			)
			if (snapshotPlaintext === null) continue
			if (snapshotPlaintext !== input.previousPlaintext) continue
		}
		// Always encrypt the known outgoing plaintext. Reusing a concurrent
		// ingress snapshot can store the new value as previous_* and drop grace.
		const previousEncrypted = yield* encryptWebhookVerificationSnapshot({
			env: input.env,
			userId: input.userId,
			endpointId: endpoint.id,
			plaintext: input.previousPlaintext,
		})
		const nextSnapshot = input.nextPlaintext
			? yield* encryptWebhookVerificationSnapshot({
					env: input.env,
					userId: input.userId,
					endpointId: endpoint.id,
					plaintext: input.nextPlaintext,
				})
			: null
		const saved = yield* setWebhookEndpointHmacVerificationState({
			db: input.env.APP_DB,
			userId: input.userId,
			endpointId: endpoint.id,
			hmacSecretName: endpoint.hmacSecretName,
			hmacCredentialId: endpoint.hmacCredentialId ?? input.credentialId,
			hmacVerificationSecretEncrypted: nextSnapshot,
			previousHmacSecretName: endpoint.hmacSecretName,
			previousHmacCredentialId: endpoint.hmacCredentialId ?? input.credentialId,
			previousHmacSecretEncrypted: previousEncrypted,
			previousHmacSecretExpiresAt: webhookHmacSecretRotationGraceExpiresAt(now),
		})
		if (saved) updated += 1
	}
	return updated
})

/**
 * Reconcile last-seen secretName / declared snapshot on ingress.
 * Returns the endpoint with previous_* cleared when expired, and with
 * rotation columns written when the declared identity or value changed.
 */
export const reconcileWebhookHmacVerificationRotation = Effect.fn(
	'webhooks.hmac-rotation.reconcileWebhookHmacVerificationRotation',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	endpoint: WebhookEndpointRecord
	secretName: string
	credentialId?: string | null
	declaredPlaintext: string
	now?: Date | string
}): Effect.fn.Return<WebhookEndpointRecord, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const secretName = input.secretName.trim()
	let endpoint = input.endpoint

	if (
		endpoint.previousHmacSecretEncrypted &&
		!isWebhookPreviousHmacLive(endpoint, now)
	) {
		yield* clearWebhookEndpointPreviousHmacSecret({
			db: input.env.APP_DB,
			userId: endpoint.userId,
			endpointId: endpoint.id,
			previousHmacSecretEncrypted: endpoint.previousHmacSecretEncrypted,
		})
		endpoint = {
			...endpoint,
			previousHmacSecretName: null,
			previousHmacCredentialId: null,
			previousHmacSecretEncrypted: null,
			previousHmacSecretExpiresAt: null,
		}
	}

	const nextSnapshot = yield* encryptWebhookVerificationSnapshot({
		env: input.env,
		userId: endpoint.userId,
		endpointId: endpoint.id,
		plaintext: input.declaredPlaintext,
	})

	const trackedName = endpoint.hmacSecretName?.trim() ?? ''
	const trackedId = endpoint.hmacCredentialId ?? null
	const credentialId = input.credentialId ?? null
	const identity = {
		hmacSecretName: secretName,
		hmacCredentialId: credentialId,
	}
	if (!trackedName) {
		const saved = yield* setWebhookEndpointHmacVerificationState({
			db: input.env.APP_DB,
			userId: endpoint.userId,
			endpointId: endpoint.id,
			...identity,
			hmacVerificationSecretEncrypted: nextSnapshot,
		})
		return (
			saved ?? {
				...endpoint,
				...identity,
				hmacVerificationSecretEncrypted: nextSnapshot,
			}
		)
	}

	let previousPlaintext: string | null = null
	if (endpoint.hmacVerificationSecretEncrypted) {
		previousPlaintext = yield* decryptWebhookVerificationSnapshot({
			env: input.env,
			userId: endpoint.userId,
			endpointId: endpoint.id,
			encrypted: endpoint.hmacVerificationSecretEncrypted,
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('webhook-verification-snapshot-decrypt-failed', {
						endpointId: endpoint.id,
						error,
					})
					return null
				}),
			),
		)
	}

	const credentialChanged =
		trackedId && credentialId
			? trackedId !== credentialId
			: trackedName !== secretName
	const valueChanged =
		previousPlaintext !== null && previousPlaintext !== input.declaredPlaintext
	if (!credentialChanged && !valueChanged) {
		if (
			!endpoint.hmacVerificationSecretEncrypted ||
			trackedId !== credentialId ||
			trackedName !== secretName
		) {
			const saved = yield* setWebhookEndpointHmacVerificationState({
				db: input.env.APP_DB,
				userId: endpoint.userId,
				endpointId: endpoint.id,
				...identity,
				hmacVerificationSecretEncrypted: nextSnapshot,
			})
			return (
				saved ?? {
					...endpoint,
					...identity,
					hmacVerificationSecretEncrypted: nextSnapshot,
				}
			)
		}
		return endpoint
	}

	const previousEncrypted =
		endpoint.hmacVerificationSecretEncrypted ??
		(previousPlaintext
			? yield* encryptWebhookVerificationSnapshot({
					env: input.env,
					userId: endpoint.userId,
					endpointId: endpoint.id,
					plaintext: previousPlaintext,
				})
			: null)
	if (!previousEncrypted) {
		const saved = yield* setWebhookEndpointHmacVerificationState({
			db: input.env.APP_DB,
			userId: endpoint.userId,
			endpointId: endpoint.id,
			...identity,
			hmacVerificationSecretEncrypted: nextSnapshot,
		})
		return (
			saved ?? {
				...endpoint,
				...identity,
				hmacVerificationSecretEncrypted: nextSnapshot,
			}
		)
	}

	const saved = yield* setWebhookEndpointHmacVerificationState({
		db: input.env.APP_DB,
		userId: endpoint.userId,
		endpointId: endpoint.id,
		...identity,
		hmacVerificationSecretEncrypted: nextSnapshot,
		previousHmacSecretName: trackedName,
		previousHmacCredentialId: trackedId,
		previousHmacSecretEncrypted: previousEncrypted,
		previousHmacSecretExpiresAt: webhookHmacSecretRotationGraceExpiresAt(now),
	})
	return (
		saved ?? {
			...endpoint,
			...identity,
			hmacVerificationSecretEncrypted: nextSnapshot,
			previousHmacSecretName: trackedName,
			previousHmacCredentialId: trackedId,
			previousHmacSecretEncrypted: previousEncrypted,
			previousHmacSecretExpiresAt: webhookHmacSecretRotationGraceExpiresAt(now),
		}
	)
})
