import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { bytesToBase64Url } from '@kody-internal/shared/base64.ts'
import {
	serializePackageAppOauthScopes,
	type PackageAppOauthScope,
} from '#app/package-app-oauth-scopes.ts'

const codeTtlMs = 60_000

export type PackageAppOauthCodeRecord = {
	personId: string
	username: string
	orgUsername: string
	kodyId: string
	redirectUri: string
	codeChallenge: string
	scopes: Array<PackageAppOauthScope>
	sessionExpiresAt: number
	exp: number
}

function randomCodePlaintext() {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	return bytesToBase64Url(bytes)
}

/** Drop expired authorization codes (index-backed). Called on mint. */
export const deleteExpiredPackageAppOauthCodes = Effect.fn(
	'package-app-oauth-codes.deleteExpiredPackageAppOauthCodes',
)(function* (input: { env: Env; now?: number }) {
	const now = input.now ?? (yield* Clock.currentTimeMillis)
	yield* d1(
		'package-app-oauth-codes.deleteExpiredPackageAppOauthCodes.run',
		() =>
			input.env.APP_DB.prepare(
				`DELETE FROM package_app_oauth_codes WHERE expires_at <= ?`,
			)
				.bind(new Date(now).toISOString())
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const mintPackageAppOauthCode = Effect.fn(
	'package-app-oauth-codes.mintPackageAppOauthCode',
)(function* (input: {
	env: Env
	record: Omit<PackageAppOauthCodeRecord, 'exp'>
	now?: number
}): Effect.fn.Return<{ code: string; expiresAt: number } | null, unknown> {
	const now = input.now ?? (yield* Clock.currentTimeMillis)
	yield* deleteExpiredPackageAppOauthCodes({ env: input.env, now })
	const code = randomCodePlaintext()
	const exp = now + codeTtlMs
	const hash = yield* legacy('sha256.sha256Base64Url', () =>
		sha256Base64Url(code),
	)
	const payload = JSON.stringify({
		...input.record,
		exp,
	} satisfies PackageAppOauthCodeRecord)
	yield* d1('package-app-oauth-codes.mintPackageAppOauthCode.run', () =>
		input.env.APP_DB.prepare(
			`INSERT INTO package_app_oauth_codes
		 (code_hash, payload, expires_at, created_at)
		 VALUES (?, ?, ?, ?)`,
		)
			.bind(
				hash,
				payload,
				new Date(exp).toISOString(),
				new Date(now).toISOString(),
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return { code, expiresAt: exp }
})

export const consumePackageAppOauthCode = Effect.fn(
	'package-app-oauth-codes.consumePackageAppOauthCode',
)(function* (input: {
	env: Env
	code: string
	redirectUri: string
	codeVerifier: string
	now?: number
}): Effect.fn.Return<PackageAppOauthCodeRecord | null, unknown> {
	const now = input.now ?? (yield* Clock.currentTimeMillis)
	const hash = yield* legacy('sha256.sha256Base64Url', () =>
		sha256Base64Url(input.code),
	)
	// Atomic single-use: only one concurrent DELETE wins and receives the row.
	const deleted = yield* d1(
		'package-app-oauth-codes.consumePackageAppOauthCode.first',
		() =>
			input.env.APP_DB.prepare(
				`DELETE FROM package_app_oauth_codes
		 WHERE code_hash = ? AND expires_at > ?
		 RETURNING payload`,
			)
				.bind(hash, new Date(now).toISOString())
				.first<{ payload: string }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!deleted?.payload) return null

	const record = yield* Effect.try(
		() => JSON.parse(deleted.payload) as PackageAppOauthCodeRecord,
	).pipe(Effect.orElseSucceed(() => null))
	if (!record || typeof record !== 'object') return null
	if (record.exp <= now) return null
	if (record.redirectUri !== input.redirectUri) return null
	const challenge = yield* legacy('sha256.sha256Base64Url', () =>
		sha256Base64Url(input.codeVerifier),
	)
	if (
		!(yield* legacy('timing-safe.timingSafeEqualString', () =>
			timingSafeEqualString(challenge, record.codeChallenge),
		))
	) {
		return null
	}
	return record
})

export function packageAppOauthCodeScopesLabel(
	scopes: ReadonlyArray<PackageAppOauthScope>,
) {
	return serializePackageAppOauthScopes(scopes)
}
