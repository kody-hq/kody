/**
 * Phone push for the Kody app: Apple Push Notification service for iOS and
 * Firebase Cloud Messaging for Android, on WebCrypto so both run in Workers.
 */
import { z } from 'zod'
import { base64UrlEncode } from '@kody-internal/shared/web-push.ts'
import type { AppPushDeviceRow } from './app-devices.ts'

export type AppPushEnv = {
	/** Contents of the .p8 signing key from the Apple Developer account. */
	APNS_PRIVATE_KEY?: string
	APNS_KEY_ID?: string
	APNS_TEAM_ID?: string
	/** Firebase service account JSON. */
	FCM_SERVICE_ACCOUNT?: string
}

export type AppPushMessage = {
	title: string
	body: string
	/** Same-origin path the app opens on tap. */
	url: string
	/** Redeliveries with one id replace each other. At most 64 bytes. */
	collapseId: string
	/** Groups a conversation's alerts in the notification list. */
	threadId?: string
	/** Android notification channel. */
	channel: 'chat' | 'account'
}

export type AppPushResult = { ok: boolean; status: number; gone: boolean }

const bundleId = 'codes.kody.mobile'
const appPushTimeoutMs = 10_000
const encoder = new TextEncoder()

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
	const body = pem
		.replaceAll('\\n', '\n')
		.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
		.replace(/\s+/g, '')
	return Uint8Array.from(atob(body), (char) => char.charCodeAt(0))
}

async function signJwt(input: {
	header: Record<string, string>
	claims: Record<string, string | number>
	pem: string
	algorithm: 'ES256' | 'RS256'
}): Promise<string> {
	const key = await crypto.subtle.importKey(
		'pkcs8',
		pemToDer(input.pem),
		input.algorithm === 'ES256'
			? { name: 'ECDSA', namedCurve: 'P-256' }
			: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		false,
		['sign'],
	)
	const encode = (value: unknown) =>
		base64UrlEncode(encoder.encode(JSON.stringify(value)))
	const unsigned = `${encode({ alg: input.algorithm, typ: 'JWT', ...input.header })}.${encode(input.claims)}`
	const signature = await crypto.subtle.sign(
		input.algorithm === 'ES256'
			? { name: 'ECDSA', hash: 'SHA-256' }
			: 'RSASSA-PKCS1-v1_5',
		key,
		encoder.encode(unsigned),
	)
	return `${unsigned}.${base64UrlEncode(new Uint8Array(signature))}`
}

/** Apple rejects provider tokens refreshed more than once per 20 minutes. */
const apnsTokenLifetimeMs = 40 * 60 * 1000
let apnsToken: { key: string; value: string; expiresAt: number } | null = null

async function apnsAuthorization(
	keys: { privateKey: string; keyId: string; teamId: string },
	now: number,
): Promise<string> {
	const key = `${keys.teamId}:${keys.keyId}:${keys.privateKey}`
	if (apnsToken?.key === key && apnsToken.expiresAt > now)
		return apnsToken.value
	const value = await signJwt({
		header: { kid: keys.keyId },
		claims: { iss: keys.teamId, iat: Math.floor(now / 1000) },
		pem: keys.privateKey,
		algorithm: 'ES256',
	})
	apnsToken = { key, value, expiresAt: now + apnsTokenLifetimeMs }
	return value
}

const serviceAccountSchema = z.object({
	project_id: z.string().min(1),
	client_email: z.string().min(1),
	private_key: z.string().min(1),
})
type ServiceAccount = z.infer<typeof serviceAccountSchema>
const googleTokenUrl = 'https://oauth2.googleapis.com/token'
let fcmToken: { key: string; value: string; expiresAt: number } | null = null

async function fcmAuthorization(
	account: ServiceAccount,
	fetchImpl: typeof fetch,
	now: number,
): Promise<string> {
	const key = `${account.client_email}:${account.private_key}`
	if (fcmToken?.key === key && fcmToken.expiresAt > now) return fcmToken.value
	const issuedAt = Math.floor(now / 1000)
	const assertion = await signJwt({
		header: {},
		claims: {
			iss: account.client_email,
			scope: 'https://www.googleapis.com/auth/firebase.messaging',
			aud: googleTokenUrl,
			iat: issuedAt,
			exp: issuedAt + 3600,
		},
		pem: account.private_key,
		algorithm: 'RS256',
	})
	const response = await fetchImpl(googleTokenUrl, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
			assertion,
		}),
		signal: AbortSignal.timeout(appPushTimeoutMs),
	})
	if (!response.ok) {
		await response.body?.cancel()
		throw new Error(`Google refused the push sign-in (${response.status}).`)
	}
	const token = z
		.object({ access_token: z.string().min(1), expires_in: z.number() })
		.parse(await response.json())
	fcmToken = {
		key,
		value: token.access_token,
		expiresAt: now + (token.expires_in - 300) * 1000,
	}
	return token.access_token
}

function readApnsKeys(env: AppPushEnv) {
	const privateKey = env.APNS_PRIVATE_KEY?.trim()
	const keyId = env.APNS_KEY_ID?.trim()
	const teamId = env.APNS_TEAM_ID?.trim()
	return privateKey && keyId && teamId ? { privateKey, keyId, teamId } : null
}

/** Whether this server can reach any phone. Each platform is set up alone. */
export function appPushConfigured(env: AppPushEnv): boolean {
	return Boolean(readApnsKeys(env) || env.FCM_SERVICE_ACCOUNT?.trim())
}

async function sendApns(
	keys: NonNullable<ReturnType<typeof readApnsKeys>>,
	device: Pick<AppPushDeviceRow, 'token' | 'environment'>,
	message: AppPushMessage,
	fetchImpl: typeof fetch,
): Promise<AppPushResult> {
	const host =
		device.environment === 'sandbox'
			? 'api.sandbox.push.apple.com'
			: 'api.push.apple.com'
	const response = await fetchImpl(`https://${host}/3/device/${device.token}`, {
		method: 'POST',
		headers: {
			authorization: `bearer ${await apnsAuthorization(keys, Date.now())}`,
			'apns-topic': bundleId,
			'apns-push-type': 'alert',
			'apns-priority': '10',
			// A day late is still worth seeing; a week late is noise.
			'apns-expiration': String(Math.floor(Date.now() / 1000) + 86_400),
			'apns-collapse-id': message.collapseId,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			aps: {
				alert: { title: message.title, body: message.body },
				sound: 'default',
				// Lets the app's notification service count it on the icon.
				'mutable-content': 1,
				...(message.threadId && { 'thread-id': message.threadId }),
			},
			url: message.url,
		}),
		signal: AbortSignal.timeout(appPushTimeoutMs),
	})
	if (response.ok) {
		await response.body?.cancel()
		return { ok: true, status: response.status, gone: false }
	}
	const reason = await readReason(
		response,
		z.object({ reason: z.string() }).transform((body) => body.reason),
	)
	return {
		ok: false,
		status: response.status,
		gone: response.status === 410 || reason === 'BadDeviceToken',
	}
}

async function readReason<T>(
	response: Response,
	schema: z.ZodType<T>,
): Promise<T | null> {
	try {
		return schema.safeParse(await response.json()).data ?? null
	} catch (error) {
		// Proxies can answer with HTML. The status alone still tells the story.
		console.warn('app push refusal had no readable reason', error)
		return null
	}
}

async function sendFcm(
	account: ServiceAccount,
	device: Pick<AppPushDeviceRow, 'token'>,
	message: AppPushMessage,
	fetchImpl: typeof fetch,
): Promise<AppPushResult> {
	const response = await fetchImpl(
		`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
		{
			method: 'POST',
			headers: {
				Authorization: `Bearer ${await fcmAuthorization(account, fetchImpl, Date.now())}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				message: {
					token: device.token,
					notification: { title: message.title, body: message.body },
					data: { url: message.url },
					android: {
						priority: 'HIGH',
						ttl: '86400s',
						notification: {
							channel_id: message.channel,
							tag: message.collapseId,
						},
					},
				},
			}),
			signal: AbortSignal.timeout(appPushTimeoutMs),
		},
	)
	if (response.ok) {
		await response.body?.cancel()
		return { ok: true, status: response.status, gone: false }
	}
	const codes = await readReason(
		response,
		z
			.object({
				error: z.object({
					details: z.array(z.object({ errorCode: z.string().optional() })),
				}),
			})
			.transform((body) => body.error.details.map((item) => item.errorCode)),
	)
	// A bare 404 can also mean the wrong Firebase project, which must not
	// delete every phone. Only Google's own verdict on the token does.
	return {
		ok: false,
		status: response.status,
		gone: codes?.includes('UNREGISTERED') ?? false,
	}
}

/** Null when this device's platform is not set up on this server. */
export async function sendAppPush(input: {
	env: AppPushEnv
	device: Pick<AppPushDeviceRow, 'platform' | 'token' | 'environment'>
	message: AppPushMessage
	fetchImpl?: typeof fetch
}): Promise<AppPushResult | null> {
	const { env, device, message } = input
	const fetchImpl = input.fetchImpl ?? fetch
	if (device.platform === 'ios') {
		const keys = readApnsKeys(env)
		return keys ? sendApns(keys, device, message, fetchImpl) : null
	}
	const configured = env.FCM_SERVICE_ACCOUNT?.trim()
	if (!configured) return null
	const account = serviceAccountSchema.parse(JSON.parse(configured))
	return sendFcm(account, device, message, fetchImpl)
}
