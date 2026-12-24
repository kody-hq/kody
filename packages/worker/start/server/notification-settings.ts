import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	appPushRegistrationSchema,
	appPushTokenSchema,
} from '#universal/app-push.ts'
import {
	isNotificationKind,
	notificationCategories,
	notificationChannels,
	type NotificationKind,
} from '#universal/notification-catalog.ts'

const categoryIds = notificationCategories.map((category) => category.id) as [
	(typeof notificationCategories)[number]['id'],
	...Array<(typeof notificationCategories)[number]['id']>,
]

const kindSchema = z
	.string()
	.refine((value): value is NotificationKind => isNotificationKind(value), {
		message: 'Unknown notification kind.',
	})

export const loadNotificationsPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(async () => {
		const [{ loadPersonalCollection }, { loadAccountNotificationsData }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/account-notifications.ts'),
			])
		const { bindings, user } = await loadPersonalCollection(
			'/account/notifications',
		)
		return {
			payload: await loadAccountNotificationsData({
				env: bindings,
				userId: user.mcpUser.userId,
			}),
		}
	})

export const setNotificationPreference = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			kind: kindSchema,
			channel: z.enum(notificationChannels),
			enabled: z.boolean(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { updateNotificationPreference } =
			await import('../../src/app/account-notifications.ts')
		return withWebsiteMutation({}, ({ env, user }) =>
			updateNotificationPreference({
				env,
				userId: user.mcpUser.userId,
				kind: data.kind as NotificationKind,
				channel: data.channel,
				enabled: data.enabled,
			}),
		)
	})

export const setNotificationCategory = createServerFn({ method: 'POST' })
	.validator(
		z.object({ categoryId: z.enum(categoryIds), enabled: z.boolean() }),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { updateNotificationCategory } =
			await import('../../src/app/account-notifications.ts')
		return withWebsiteMutation({}, ({ env, user }) =>
			updateNotificationCategory({
				env,
				userId: user.mcpUser.userId,
				...data,
			}),
		)
	})

export const subscribeBrowserPush = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			endpoint: z.string().url().max(2048),
			p256dh: z.string().min(1).max(256),
			auth: z.string().min(1).max(64),
			replacesEndpoint: z.string().url().max(2048).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { registerBrowserPushSubscription } =
			await import('../../src/app/account-notifications.ts')
		return withWebsiteMutation({}, ({ env, request, user }) =>
			registerBrowserPushSubscription({
				env,
				request,
				userId: user.mcpUser.userId,
				...data,
			}),
		)
	})

export const setBrowserPushDevice = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().min(1).max(64), enabled: z.boolean() }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { updateBrowserPushDevice } =
			await import('../../src/app/account-notifications.ts')
		return withWebsiteMutation({}, ({ env, user }) =>
			updateBrowserPushDevice({
				env,
				userId: user.mcpUser.userId,
				...data,
			}),
		)
	})

export const registerAppPush = createServerFn({ method: 'POST' })
	.validator(appPushRegistrationSchema)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { registerAppPushDevice } =
			await import('../../src/app/account-notifications.ts')
		return withWebsiteMutation({}, ({ env, user }) =>
			registerAppPushDevice({ env, userId: user.mcpUser.userId, ...data }),
		)
	})

export const setAppPushDevice = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().min(1).max(64), enabled: z.boolean() }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { updateAppPushDevice } =
			await import('../../src/app/account-notifications.ts')
		return withWebsiteMutation({}, ({ env, user }) =>
			updateAppPushDevice({ env, userId: user.mcpUser.userId, ...data }),
		)
	})

/** Runs without a session: the app calls it once it notices it is signed out. */
export const unregisterAppPush = createServerFn({ method: 'POST' })
	.validator(z.object({ token: appPushTokenSchema }))
	.handler(async ({ data }) => {
		const [{ getStartRequestEnv }, { unregisterAppPushDevice }] =
			await Promise.all([
				import('./request-env.ts'),
				import('../../src/app/account-notifications.ts'),
			])
		return unregisterAppPushDevice({ env: getStartRequestEnv(), ...data })
	})

export const claimDesktopAlert = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.uuid(), person: z.string() }))
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead({}, async ({ env, user }) => {
			const person = user.mcpUser.userId
			if (person !== data.person) return null
			const alert = await env.DESKTOP_ALERTS.getByName(person).claim(data.id)
			if (!alert) return null
			const { id, title, body, url, token, remaining } = alert
			return { id, title, body, url, token, remaining }
		})
	})

export const setMacNotificationDevice = createServerFn({ method: 'POST' })
	.validator(
		z.object({ person: z.string(), device: z.uuid(), enabled: z.boolean() }),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation({}, async ({ env, request, user }) => {
			const person = user.mcpUser.userId
			if (
				person !== data.person ||
				request.headers.get('x-kody-client') !== 'desktop' ||
				!request.headers.get('x-kody-client-platform')?.startsWith('darwin/')
			)
				throw new Error('Enable notifications from Kody on your Mac.')
			await env.DESKTOP_ALERTS.getByName(person).register(
				data.device,
				data.enabled,
			)
			return { enabled: data.enabled }
		})
	})
