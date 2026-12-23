/**
 * Account Notifications settings, browser subscriptions, and app push devices. See
 * `notifications/preferences.ts` for preference checks used at send time.
 */
import type {
	NotificationCategoryId,
	NotificationChannel,
	NotificationKind,
} from '#universal/notification-catalog.ts'
import { enqueueRecordedMarketingConsentChange } from '#worker/newsletter/consent-outbox.ts'
import {
	loadNotificationSettings,
	setNotificationCategory,
	setNotificationPreferences,
	type NotificationSettings,
} from '#worker/notifications/preferences.ts'
import type { AppPushRegistration } from '#universal/app-push.ts'
import {
	forgetAppPushToken,
	listAppPushDevices,
	saveAppPushDevice,
	setAppPushDeviceEnabled,
	type AppPushDevice,
} from '#worker/push/app-devices.ts'
import {
	isAllowedPushEndpoint,
	listBrowserPushDevices,
	saveBrowserPushSubscription,
	setBrowserPushDeviceEnabled,
	type BrowserPushDevice,
} from '#worker/push/subscriptions.ts'
import { loadVapidKeys } from '#worker/push/web-push.ts'

export type AccountNotificationsData = {
	ok: true
	settings: NotificationSettings
	devices: Array<BrowserPushDevice>
	/** Phones where the Kody app may notify this person. */
	phones: Array<AppPushDevice>
	/** Application server key the browser subscribes with; null without keys. */
	vapidPublicKey: string | null
}

export async function loadAccountNotificationsData(input: {
	env: Env
	userId: string
}): Promise<AccountNotificationsData> {
	const [settings, devices, phones, keys] = await Promise.all([
		loadNotificationSettings(input.env.APP_DB, input.userId),
		listBrowserPushDevices(input.env.APP_DB, input.userId),
		listAppPushDevices(input.env.APP_DB, input.userId),
		loadVapidKeys(input.env),
	])
	return {
		ok: true,
		settings,
		devices,
		phones,
		vapidPublicKey: keys?.publicKey ?? null,
	}
}

function enqueueConsentChange(env: Env) {
	return (outboxId: string, now: Date) =>
		enqueueRecordedMarketingConsentChange({ env, outboxId, now })
}

export async function updateNotificationPreference(input: {
	env: Env
	userId: string
	kind: NotificationKind
	channel: NotificationChannel
	enabled: boolean
}) {
	await setNotificationPreferences(input.env.APP_DB, {
		userId: input.userId,
		changes: [
			{ kind: input.kind, channel: input.channel, enabled: input.enabled },
		],
		source: 'settings',
		enqueueConsentChange: enqueueConsentChange(input.env),
	})
	return { ok: true as const }
}

export async function updateNotificationCategory(input: {
	env: Env
	userId: string
	categoryId: NotificationCategoryId
	enabled: boolean
}) {
	await setNotificationCategory(input.env.APP_DB, {
		...input,
		enqueueConsentChange: enqueueConsentChange(input.env),
	})
	return { ok: true as const }
}

export async function registerBrowserPushSubscription(input: {
	env: Env
	request: Request
	userId: string
	endpoint: string
	p256dh: string
	auth: string
	/** The subscription this browser had under a previous server key. */
	replacesEndpoint?: string
}) {
	if (!isAllowedPushEndpoint(input.endpoint)) {
		throw new Error('This browser uses a push service Kody does not support.')
	}
	const replaced =
		input.replacesEndpoint && input.replacesEndpoint !== input.endpoint
			? await input.env.APP_DB.prepare(
					'SELECT enabled FROM browser_push_subscriptions WHERE user_id = ? AND endpoint = ?',
				)
					.bind(input.userId, input.replacesEndpoint)
					.first<{ enabled: number }>()
			: null
	const device = await saveBrowserPushSubscription(input.env.APP_DB, {
		userId: input.userId,
		// A renewal keeps the device switch the user set.
		enabled: replaced ? replaced.enabled === 1 : true,
		endpoint: input.endpoint,
		p256dh: input.p256dh,
		auth: input.auth,
		label: browserLabel(input.request.headers.get('User-Agent') ?? ''),
	})
	if (input.replacesEndpoint && input.replacesEndpoint !== input.endpoint) {
		await input.env.APP_DB.prepare(
			'DELETE FROM browser_push_subscriptions WHERE user_id = ? AND endpoint = ?',
		)
			.bind(input.userId, input.replacesEndpoint)
			.run()
	}
	return { ok: true as const, device }
}

export async function updateBrowserPushDevice(input: {
	env: Env
	userId: string
	id: string
	enabled: boolean
}) {
	const found = await setBrowserPushDeviceEnabled(input.env.APP_DB, input)
	if (!found) throw new Error('That browser is no longer subscribed.')
	return { ok: true as const }
}

export async function registerAppPushDevice(
	input: AppPushRegistration & { env: Env; userId: string },
) {
	const { env, ...device } = input
	return {
		ok: true as const,
		device: await saveAppPushDevice(env.APP_DB, device),
	}
}

export async function updateAppPushDevice(input: {
	env: Env
	userId: string
	id: string
	enabled: boolean
}) {
	const found = await setAppPushDeviceEnabled(input.env.APP_DB, input)
	if (!found) throw new Error('That phone is no longer registered.')
	return { ok: true as const }
}

export async function unregisterAppPushDevice(input: {
	env: Env
	token: string
}) {
	await forgetAppPushToken(input.env.APP_DB, input.token)
	return { ok: true as const }
}

/** "Chrome on macOS" from a user agent, for the Browsers list. */
function browserLabel(userAgent: string): string {
	const browser = /Edg\//.test(userAgent)
		? 'Edge'
		: /Firefox\//.test(userAgent)
			? 'Firefox'
			: /Chrome\//.test(userAgent)
				? 'Chrome'
				: /Safari\//.test(userAgent)
					? 'Safari'
					: 'Browser'
	const os = /iPhone|iPad|iPod/.test(userAgent)
		? 'iOS'
		: /Android/.test(userAgent)
			? 'Android'
			: /Mac OS X|Macintosh/.test(userAgent)
				? 'macOS'
				: /Windows/.test(userAgent)
					? 'Windows'
					: /Linux|CrOS/.test(userAgent)
						? 'Linux'
						: null
	return os ? `${browser} on ${os}` : browser
}
