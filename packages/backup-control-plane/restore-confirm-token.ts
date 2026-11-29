import {
	base64UrlToBytes,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { webCrypto } from '@kody-internal/shared/web-crypto.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'

import { BackupError } from './backup-policy.ts'
import type { BackupEnvironment } from './backup-types.ts'

const RESTORE_CONFIRM_TTL_MS = 10 * 60 * 1000

const requireSecret = Effect.fn('restoreConfirmToken.requireSecret')(function* (
	env: BackupEnvironment,
) {
	const secret = env.RESTORE_CONFIRM_SECRET?.trim()
	if (!secret) {
		return yield* Effect.fail(
			new BackupError(
				'restore-confirm-secret-missing',
				'RESTORE_CONFIRM_SECRET is required',
			),
		)
	}
	return secret
})

const hmacSha256 = Effect.fn('restoreConfirmToken.hmacSha256')(function* (
	secret: string,
	message: string,
) {
	const key = yield* webCrypto('restoreConfirmToken.importKey', () =>
		crypto.subtle.importKey(
			'raw',
			new TextEncoder().encode(secret),
			{ name: 'HMAC', hash: 'SHA-256' },
			false,
			['sign'],
		),
	)
	return new Uint8Array(
		yield* webCrypto('restoreConfirmToken.sign', () =>
			crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)),
		),
	)
})

export type RestoreConfirmToken = {
	day: string
	expiresAt: string
	token: string
}

export const issueRestoreConfirmToken = Effect.fn('restoreConfirmToken.issue')(
	function* (env: BackupEnvironment, day: string, now?: Date) {
		const nowMs = now?.valueOf() ?? (yield* Clock.currentTimeMillis)
		const secret = yield* requireSecret(env)
		const expiresAt = new Date(nowMs + RESTORE_CONFIRM_TTL_MS).toISOString()
		const mac = yield* hmacSha256(secret, `restore:${day}:${expiresAt}`)
		return {
			day,
			expiresAt,
			token: bytesToBase64Url(mac),
		} satisfies RestoreConfirmToken
	},
)

export const verifyRestoreConfirmToken = Effect.fn(
	'restoreConfirmToken.verify',
)(function* (
	env: BackupEnvironment,
	input: { day: string; expiresAt: string; token: string },
	now?: Date,
) {
	const nowMs = now?.valueOf() ?? (yield* Clock.currentTimeMillis)
	const secret = yield* requireSecret(env)
	if (!Number.isFinite(Date.parse(input.expiresAt))) {
		return yield* Effect.fail(
			new BackupError(
				'restore-confirm-expired',
				'restore confirmation token expiry is invalid',
			),
		)
	}
	if (Date.parse(input.expiresAt) <= nowMs) {
		return yield* Effect.fail(
			new BackupError(
				'restore-confirm-expired',
				'restore confirmation token has expired',
			),
		)
	}
	const expected = bytesToBase64Url(
		yield* hmacSha256(secret, `restore:${input.day}:${input.expiresAt}`),
	)
	if (!(yield* timingSafeEqualString(expected, input.token))) {
		return yield* Effect.fail(
			new BackupError(
				'restore-confirm-invalid',
				'restore confirmation token is invalid',
			),
		)
	}
	// Reject obviously malformed base64url tokens even if compare somehow passed.
	yield* Effect.try({
		try: () => base64UrlToBytes(input.token),
		catch: () =>
			new BackupError(
				'restore-confirm-invalid',
				'restore confirmation token is invalid',
			),
	})
})
