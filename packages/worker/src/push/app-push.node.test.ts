import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { setNotificationPreferences } from '#worker/notifications/preferences.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	forgetAppPushToken,
	listAppPushDevices,
	saveAppPushDevice,
	setAppPushDeviceEnabled,
} from './app-devices.ts'
import { deliverPushNotification } from './deliver.ts'

const userId = 'b7'.repeat(32)
const iosToken = 'a1'.repeat(32)
const androidToken = 'fcm-token:APA91b_example-0123456789'

function pem(der: ArrayBuffer) {
	const body = Buffer.from(der).toString('base64')
	return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`
}

function jwtPart(token: string, index: number) {
	return JSON.parse(
		Buffer.from(token.split('.')[index]!, 'base64url').toString(),
	) as Record<string, unknown>
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const apple = (await crypto.subtle.generateKey(
		{ name: 'ECDSA', namedCurve: 'P-256' },
		true,
		['sign', 'verify'],
	)) as CryptoKeyPair
	const google = (await crypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256',
		},
		true,
		['sign', 'verify'],
	)) as CryptoKeyPair
	const env = {
		APP_DB: db,
		APNS_PRIVATE_KEY: pem(
			(await crypto.subtle.exportKey('pkcs8', apple.privateKey)) as ArrayBuffer,
		),
		APNS_KEY_ID: 'KEY1234567',
		APNS_TEAM_ID: 'TEAM123456',
		FCM_SERVICE_ACCOUNT: JSON.stringify({
			project_id: 'kody-app',
			client_email: 'push@kody-app.iam.gserviceaccount.com',
			private_key: pem(
				(await crypto.subtle.exportKey(
					'pkcs8',
					google.privateKey,
				)) as ArrayBuffer,
			),
		}),
	}
	const phone = await saveAppPushDevice(db, {
		userId,
		app: 'codes.kody.mobile',
		platform: 'ios',
		environment: 'production',
		token: iosToken,
		label: 'iPhone',
	})
	const pixel = await saveAppPushDevice(db, {
		userId,
		app: 'codes.kody.mobile.beta',
		platform: 'android',
		environment: 'production',
		token: androidToken,
		label: 'Pixel 10',
	})
	const failures = new Map<string, Response>()
	const fetchImpl = vi.fn(
		async (input: RequestInfo | URL, _init?: RequestInit) => {
			const url = String(input)
			for (const [match, response] of failures)
				if (url.includes(match)) return response.clone()
			if (url.startsWith('https://oauth2.googleapis.com/'))
				return Response.json({ access_token: 'google', expires_in: 3600 })
			return Response.json({})
		},
	)
	const deliver = () =>
		deliverPushNotification(env, {
			userId,
			kind: 'chat_mention',
			title: 'Kody Chat',
			body: 'There’s a new message for you.',
			url: '/@acme/-/chat?room=r1&focus=message-4',
			action: 'reply',
			tagScope: ['acme', 'r1', 4],
			threadId: 'r1',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		})
	const sends = () =>
		fetchImpl.mock.calls
			.filter(([url]) => !String(url).startsWith('https://oauth2'))
			.map(([url, init]) => ({
				url: String(url),
				headers: init!.headers as Record<string, string>,
				body: JSON.parse(String(init!.body)) as Record<string, unknown>,
			}))
	return { db, env, apple, phone, pixel, failures, fetchImpl, deliver, sends }
}

test('a mention reaches both phones and opens the exact message under the right account', async () => {
	const { deliver, sends, apple } = await setup()
	expect(await deliver()).toEqual({ sent: 2, removed: 0 })
	const [ios, android] = sends()
	const url = `/@acme/-/chat?room=r1&focus=message-4&authuser=${userId}`

	expect(ios!.url).toBe(`https://api.push.apple.com/3/device/${iosToken}`)
	expect(ios!.headers['apns-topic']).toBe('codes.kody.mobile')
	expect(ios!.body).toEqual({
		aps: {
			alert: { title: 'Kody Chat', body: 'There’s a new message for you.' },
			sound: 'default',
			'mutable-content': 1,
			'thread-id': 'r1',
		},
		url,
	})
	const token = ios!.headers.authorization!.replace('bearer ', '')
	expect(jwtPart(token, 0)).toMatchObject({ alg: 'ES256', kid: 'KEY1234567' })
	expect(jwtPart(token, 1)).toMatchObject({ iss: 'TEAM123456' })
	const [header, claims, signature] = token.split('.')
	await expect(
		crypto.subtle.verify(
			{ name: 'ECDSA', hash: 'SHA-256' },
			apple.publicKey,
			Buffer.from(signature!, 'base64url'),
			new TextEncoder().encode(`${header}.${claims}`),
		),
	).resolves.toBe(true)

	expect(android!.url).toBe(
		'https://fcm.googleapis.com/v1/projects/kody-app/messages:send',
	)
	expect(android!.headers.Authorization).toBe('Bearer google')
	const collapseId = ios!.headers['apns-collapse-id']!
	expect(new TextEncoder().encode(collapseId).length).toBeLessThanOrEqual(64)
	expect(android!.body).toMatchObject({
		message: {
			token: androidToken,
			data: { url },
			android: { notification: { channel_id: 'chat', tag: collapseId } },
		},
	})
})

test('Apple gets the name of the app that registered', async () => {
	const { db, deliver, sends } = await setup()
	await saveAppPushDevice(db, {
		userId,
		app: 'codes.kody.mobile.beta',
		platform: 'ios',
		environment: 'production',
		token: 'c3'.repeat(32),
		label: 'iPhone',
	})
	await deliver()
	const topics = sends().flatMap(({ headers }) => headers['apns-topic'] ?? [])
	expect(topics.sort()).toEqual(['codes.kody.mobile', 'codes.kody.mobile.beta'])
})

test('the App preference and the phone switch each stop delivery', async () => {
	const { db, deliver, phone, sends } = await setup()
	await setAppPushDeviceEnabled(db, { userId, id: phone.id, enabled: false })
	expect(await deliver()).toEqual({ sent: 1, removed: 0 })
	// Relaunching the app registers again but never undoes that choice.
	const again = await saveAppPushDevice(db, {
		userId,
		app: 'codes.kody.mobile',
		platform: 'ios',
		environment: 'production',
		token: iosToken,
		label: 'iPhone',
	})
	expect(again).toMatchObject({ id: phone.id, enabled: false })
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'chat_mention', channel: 'app', enabled: false }],
		source: 'settings',
		enqueueConsentChange: async () => {},
	})
	expect(await deliver()).toEqual({ sent: 0, removed: 0 })
	expect(sends()).toHaveLength(1)
})

test('only a dead token removes a phone, never a server or setup problem', async () => {
	const { db, deliver, failures } = await setup()
	vi.spyOn(console, 'warn').mockImplementation(() => {})
	failures.set(
		'api.push.apple.com',
		Response.json({ reason: 'InvalidProviderToken' }, { status: 403 }),
	)
	failures.set(
		'messages:send',
		Response.json(
			{ error: { status: 'NOT_FOUND', details: [] } },
			{ status: 404 },
		),
	)
	expect(await deliver()).toEqual({ sent: 0, removed: 0 })
	expect(await listAppPushDevices(db, userId)).toHaveLength(2)

	failures.set(
		'api.push.apple.com',
		Response.json({ reason: 'Unregistered' }, { status: 410 }),
	)
	failures.set(
		'messages:send',
		Response.json(
			{ error: { details: [{ errorCode: 'UNREGISTERED' }] } },
			{ status: 404 },
		),
	)
	expect(await deliver()).toEqual({ sent: 0, removed: 2 })
	expect(await listAppPushDevices(db, userId)).toEqual([])
})

test('a phone follows its signed-in account and forgets it on sign-out', async () => {
	const { db, phone } = await setup()
	await setAppPushDeviceEnabled(db, { userId, id: phone.id, enabled: false })
	const moved = await saveAppPushDevice(db, {
		userId: 'someone-else',
		app: 'codes.kody.mobile',
		platform: 'ios',
		environment: 'sandbox',
		token: iosToken,
		label: 'iPhone',
	})
	expect(moved.enabled).toBe(true)
	expect(await listAppPushDevices(db, userId)).toHaveLength(1)
	await forgetAppPushToken(db, iosToken)
	expect(await listAppPushDevices(db, 'someone-else')).toEqual([])
})
