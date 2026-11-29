import { createCookie } from 'remix/cookie'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

/**
 * Short-lived signed cookie held by a person who proved the sign-in for an
 * account they deleted. It only opens the restore page and its three
 * actions (restore, sign out, start a new account). It never grants a
 * session; the account stays deleted until they choose to restore it.
 */
const accountRecoveryMaxAgeSeconds = 60 * 15

export type AccountRecoveryProof = 'password' | 'provider' | 'passkey'

export type AccountRecoverySession = {
	stableUserId: string
	/** The `deleted_at` the proof was issued against; a new deletion voids it. */
	deletedAt: string
	proof: AccountRecoveryProof
	/** "Keep me signed in" from the sign-in that proved the account. */
	rememberMe: boolean
	csrf: string
	issuedAt: number
}

type StoredAccountRecoverySession = AccountRecoverySession & { v: 1 }

const recoveryCookies = isolateMemoByKey((secret) =>
	Promise.resolve(
		createCookie('kody_account_recovery', {
			httpOnly: true,
			sameSite: 'Lax',
			path: '/',
			maxAge: accountRecoveryMaxAgeSeconds,
			secrets: [secret],
		}),
	),
)

function recoveryCookie(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for account recovery signing.')
	}
	return recoveryCookies(secret)
}

function isStoredAccountRecoverySession(
	value: unknown,
): value is StoredAccountRecoverySession {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 1 &&
		typeof record.stableUserId === 'string' &&
		record.stableUserId.length > 0 &&
		typeof record.deletedAt === 'string' &&
		record.deletedAt.length > 0 &&
		(record.proof === 'password' ||
			record.proof === 'provider' ||
			record.proof === 'passkey') &&
		typeof record.rememberMe === 'boolean' &&
		typeof record.csrf === 'string' &&
		record.csrf.length > 0 &&
		typeof record.issuedAt === 'number' &&
		Number.isFinite(record.issuedAt)
	)
}

export async function createAccountRecoveryCookie(
	secret: string,
	input: {
		stableUserId: string
		deletedAt: string
		proof: AccountRecoveryProof
		rememberMe: boolean
	},
	secure: boolean,
	now: Date = new Date(),
) {
	const stored: StoredAccountRecoverySession = {
		v: 1,
		stableUserId: input.stableUserId,
		deletedAt: input.deletedAt,
		proof: input.proof,
		rememberMe: input.rememberMe,
		csrf: crypto.randomUUID(),
		issuedAt: now.getTime(),
	}
	const cookie = await recoveryCookie(secret)
	return cookie.serialize(JSON.stringify(stored), { secure })
}

export async function destroyAccountRecoveryCookie(
	secret: string,
	secure: boolean,
) {
	const cookie = await recoveryCookie(secret)
	return cookie.serialize('', { secure, maxAge: 0, expires: new Date(0) })
}

export async function readAccountRecoverySession(
	secret: string,
	request: Request,
	now: Date = new Date(),
): Promise<AccountRecoverySession | null> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null
	const cookie = await recoveryCookie(secret)
	const stored = await cookie.parse(cookieHeader)
	if (!stored || typeof stored !== 'string') return null
	try {
		const parsed: unknown = JSON.parse(stored)
		if (!isStoredAccountRecoverySession(parsed)) return null
		const ageMs = now.getTime() - parsed.issuedAt
		if (ageMs < 0 || ageMs > accountRecoveryMaxAgeSeconds * 1000) return null
		return {
			stableUserId: parsed.stableUserId,
			deletedAt: parsed.deletedAt,
			proof: parsed.proof,
			rememberMe: parsed.rememberMe,
			csrf: parsed.csrf,
			issuedAt: parsed.issuedAt,
		}
	} catch {
		return null
	}
}
