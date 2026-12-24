import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { setNotificationPreferences } from '#worker/notifications/preferences.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { deliverPushNotification } from './deliver.ts'
import {
	isAllowedPushEndpoint,
	listBrowserPushDevices,
	removeBrowserPushDevice,
	saveBrowserPushSubscription,
	setBrowserPushDeviceEnabled,
} from './subscriptions.ts'
import { base64UrlEncode } from './web-push.ts'

const userId = 'user-push'

async function browserKeys() {
	const pair = (await crypto.subtle.generateKey(
		{ name: 'ECDH', namedCurve: 'P-256' },
		true,
		['deriveBits'],
	)) as CryptoKeyPair
	return {
		p256dh: base64UrlEncode(
			new Uint8Array(
				(await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer,
			),
		),
		auth: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
	}
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const laptop = await saveBrowserPushSubscription(db, {
		userId,
		endpoint: 'https://fcm.googleapis.com/fcm/send/laptop',
		...(await browserKeys()),
		label: 'Chrome on macOS',
	})
	const phone = await saveBrowserPushSubscription(db, {
		userId,
		endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/phone',
		...(await browserKeys()),
		label: 'Firefox on Android',
	})
	const env = {
		APP_DB: db,
		VAPID_PRIVATE_KEY: base64UrlEncode(
			crypto.getRandomValues(new Uint8Array(32)),
		),
	}
	const fetchImpl = vi.fn(
		async (_url: RequestInfo | URL, _init?: RequestInit) =>
			new Response(null, { status: 201 }),
	)
	const deliver = (kind: 'device_sign_in' | 'credit_activity') =>
		deliverPushNotification(env, {
			userId,
			kind,
			title: 'Kody',
			body: 'Something happened',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		})
	return { sqlite, db, laptop, phone, fetchImpl, deliver, env }
}

test('only push service endpoints are accepted', () => {
	expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/x')).toBe(
		true,
	)
	expect(isAllowedPushEndpoint('https://web.push.apple.com/QGx')).toBe(true)
	expect(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/x')).toBe(
		false,
	)
	expect(isAllowedPushEndpoint('https://evil.example.com/push')).toBe(false)
	expect(isAllowedPushEndpoint('not a url')).toBe(false)
})

test('a locked Browser kind pushes an encrypted VAPID message to every enabled device', async () => {
	const { deliver, fetchImpl } = await setup()
	expect(await deliver('device_sign_in')).toEqual({ sent: 2, removed: 0 })
	const [url, init] = fetchImpl.mock.calls[0]!
	expect(String(url)).toBe('https://fcm.googleapis.com/fcm/send/laptop')
	const headers = init!.headers as Record<string, string>
	expect(headers['Content-Encoding']).toBe('aes128gcm')
	expect(headers.Authorization).toMatch(/^vapid t=.+, k=.+$/)
	expect(init!.body).toBeInstanceOf(Uint8Array)
})

test('an optional kind pushes only after the account turns Browser on', async () => {
	const { db, deliver, fetchImpl } = await setup()
	expect(await deliver('credit_activity')).toEqual({ sent: 0, removed: 0 })
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'credit_activity', channel: 'browser', enabled: true }],
		source: 'settings',
	})
	expect(await deliver('credit_activity')).toEqual({ sent: 2, removed: 0 })
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'credit_activity', channel: 'browser', enabled: false }],
		source: 'settings',
	})
	expect(await deliver('credit_activity')).toEqual({ sent: 0, removed: 0 })
	expect(fetchImpl).toHaveBeenCalledTimes(2)
})

test('a disabled device is skipped and can be turned back on', async () => {
	const { db, laptop, deliver, fetchImpl } = await setup()
	expect(
		await setBrowserPushDeviceEnabled(db, {
			userId,
			id: laptop.id,
			enabled: false,
		}),
	).toBe(true)
	expect(
		await setBrowserPushDeviceEnabled(db, {
			userId: 'someone-else',
			id: laptop.id,
			enabled: true,
		}),
	).toBe(false)
	expect(await deliver('device_sign_in')).toEqual({ sent: 1, removed: 0 })
	expect(String(fetchImpl.mock.calls[0]![0])).toContain('mozilla.com')
	await setBrowserPushDeviceEnabled(db, {
		userId,
		id: laptop.id,
		enabled: true,
	})
	expect(await deliver('device_sign_in')).toEqual({ sent: 2, removed: 0 })
})

test('an expired subscription is removed and other failures never throw', async () => {
	consoleWarn.mockImplementation(() => {})
	const { db, deliver, fetchImpl } = await setup()
	fetchImpl
		.mockResolvedValueOnce(new Response(null, { status: 410 }))
		.mockResolvedValueOnce(new Response(null, { status: 500 }))
	expect(await deliver('device_sign_in')).toEqual({ sent: 0, removed: 1 })
	expect(
		(await listBrowserPushDevices(db, userId)).map((d) => d.label),
	).toEqual(['Firefox on Android'])
	expect(consoleWarn).toHaveBeenCalledWith('browser-push-send-failed', {
		status: 500,
	})
})

test('a browser that signs in to another account moves its subscription', async () => {
	const { db, laptop } = await setup()
	await saveBrowserPushSubscription(db, {
		userId: 'user-other',
		endpoint: 'https://fcm.googleapis.com/fcm/send/laptop',
		...(await browserKeys()),
		label: 'Chrome on macOS',
	})
	expect(
		(await listBrowserPushDevices(db, userId)).map((d) => d.id),
	).not.toContain(laptop.id)
	const [moved] = await listBrowserPushDevices(db, 'user-other')
	expect(
		await removeBrowserPushDevice(db, { userId: 'user-other', id: moved!.id }),
	).toBe(true)
	expect(await listBrowserPushDevices(db, 'user-other')).toEqual([])
})

test('a late push response cannot remove or mark another account’s device as used', async () => {
	const { db, deliver, fetchImpl } = await setup()
	const nextOwner = 'user-other'
	for (const status of [410, 201]) {
		fetchImpl.mockImplementationOnce(async (url) => {
			await saveBrowserPushSubscription(db, {
				userId: nextOwner,
				endpoint: String(url),
				...(await browserKeys()),
				label: 'New owner',
			})
			return new Response(null, { status })
		})
	}
	expect(await deliver('device_sign_in')).toEqual({ sent: 1, removed: 0 })
	const devices = await listBrowserPushDevices(db, nextOwner)
	expect(devices.map(({ lastUsedAt }) => lastUsedAt)).toEqual([null, null])
})

test('only a confirmed Mac delivery suppresses Chat push, and an idle Mac yields to other devices', async () => {
	const { db, env, fetchImpl } = await setup()
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'chat_mention', channel: 'browser', enabled: true }],
		source: 'settings',
	})
	const offer = vi
		.fn()
		.mockResolvedValueOnce('shown')
		.mockResolvedValueOnce('away')
		.mockResolvedValueOnce('unavailable')
	const desktop = {
		getByName: () => ({ offer }),
	} as unknown as Env['DESKTOP_ALERTS']
	const deliver = () =>
		deliverPushNotification(
			{ ...env, DESKTOP_ALERTS: desktop },
			{
				userId,
				kind: 'chat_mention',
				title: 'Kody Chat',
				body: 'Message',
				action: 'reply',
				url: '/@home/-/chat?room=1',
				fetchImpl: fetchImpl as unknown as typeof fetch,
			},
		)
	expect((await deliver()).sent).toBe(1)
	expect(fetchImpl).not.toHaveBeenCalled()
	expect((await deliver()).sent).toBe(2)
	expect((await deliver()).sent).toBe(2)
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'chat_mention', channel: 'app', enabled: false }],
		source: 'settings',
	})
	expect((await deliver()).sent).toBe(2)
	expect(offer).toHaveBeenCalledTimes(3)
})

test('a new invitation to the same room has a distinct delivery ID', async () => {
	const { env } = await setup()
	const offer = vi.fn().mockResolvedValue('shown')
	const desktop = {
		getByName: () => ({ offer }),
	} as unknown as Env['DESKTOP_ALERTS']
	for (const sequence of [4, 4, 8])
		await deliverPushNotification(
			{ ...env, DESKTOP_ALERTS: desktop },
			{
				userId,
				kind: 'chat_invite',
				action: 'invite',
				title: 'Chat',
				body: 'Invitation',
				url: '/@home/-/chat?room=1',
				tagScope: ['org', 'room', sequence],
			},
		)
	const ids = offer.mock.calls.map(([alert]) => alert.id)
	expect(ids).toHaveLength(3)
	expect(ids[0]).toBe(ids[1])
	expect(ids[1]).not.toBe(ids[2])
})

test('account notices enqueue desktop delivery independently of both browser pushes', async () => {
	const { env, fetchImpl } = await setup()
	const notify = vi.fn()
	const desktop = {
		getByName: () => ({ notify }),
	} as unknown as Env['DESKTOP_ALERTS']
	const result = await deliverPushNotification(
		{ ...env, DESKTOP_ALERTS: desktop },
		{
			userId,
			kind: 'device_sign_in',
			title: 'Kody',
			body: 'Sign in',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		},
	)
	expect(notify).toHaveBeenCalledOnce()
	expect(result.sent).toBe(2)
})
