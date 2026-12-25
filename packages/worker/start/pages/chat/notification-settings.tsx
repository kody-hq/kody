/** @jsxImportSource @emotion/react */
import {
	MacNotifications,
	useMacAlerts,
} from '../../components/mac-notifications.tsx'
import { PhoneDevices } from '../account-notifications-phones.tsx'
import { useInMobileApp } from '../../use-in-mobile-app.ts'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
	browserPushSupport,
	currentBrowserPushEndpoint,
	subscribeThisBrowser,
} from '#client/browser-push.ts'
import {
	loadNotificationsPage,
	setNotificationPreference,
	setBrowserPushDevice,
	subscribeBrowserPush,
} from '#start/server/notification-settings'
import { notificationCategories } from '#universal/notification-catalog.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { createPageQuery } from '../../page-query.ts'
import { useMatchedPageScope } from '../../use-matched-page-scope.ts'
import { Button } from '../../components/button.tsx'
import { Switch } from '../../components/choice-controls.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { ChatError, muted, useChatTask } from './shared.tsx'

const preferences = createPageQuery(
	'loadNotificationsPage',
	loadNotificationsPage,
	{ staleTime: 0 },
)
const kinds = notificationCategories.find(
	(category) => category.id === 'chat',
)!.kinds

function deviceHint() {
	const appleMobile =
		/iPhone|iPad|iPod/.test(navigator.userAgent) ||
		(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
	if (appleMobile && !matchMedia('(display-mode: standalone)').matches)
		return 'Add Kody to your Home Screen from the Share menu, then open it there to turn on notifications.'
	return 'This browser doesn’t support push notifications. Try another browser or device.'
}

export function ChatNotificationSettings({
	mutedRoom,
}: {
	mutedRoom: boolean
}) {
	const { actorKey } = useMatchedPageScope()
	const settings = useQuery(preferences(actorKey, {}))
	const task = useChatTask()
	const inApp = useInMobileApp()
	const mac = useMacAlerts()
	const channel = inApp || mac ? 'app' : 'browser'
	const [endpoint, setEndpoint] = useState<string | null>()
	const [support, setSupport] = useState(browserPushSupport)
	useResourceLifetime(() => {
		if (inApp || mac) return () => {}
		let active = true
		function check() {
			setSupport(browserPushSupport())
			void currentBrowserPushEndpoint().then(
				(value) => {
					if (active) setEndpoint(value)
				},
				() => {
					if (active) setEndpoint(null)
				},
			)
		}
		check()
		window.addEventListener('focus', check)
		return () => {
			active = false
			window.removeEventListener('focus', check)
		}
	}, [inApp, mac])
	if (settings.isError)
		return (
			<Stack gap="sm">
				<ChatError message="Couldn’t load notification settings." />
				<Button variant="secondary" onClick={() => void settings.refetch()}>
					Try again
				</Button>
			</Stack>
		)
	if (!settings.data || (!mac && !inApp && endpoint === undefined))
		return <LoadingIndicator label="Checking notifications" />
	const {
		devices,
		phones,
		vapidPublicKey,
		settings: choices,
	} = settings.data.payload
	const device = devices.find((item) => item.endpoint === endpoint)
	const allowed =
		!inApp && support === 'supported' && Notification.permission === 'granted'
	const enabled = allowed && device?.enabled
	const problem =
		support === 'denied'
			? 'Notifications are blocked. Allow them in site settings, then return here.'
			: support === 'unsupported'
				? deviceHint()
				: !vapidPublicKey
					? 'Push notifications aren’t configured on this server.'
					: null
	const busy = task.pending || settings.isFetching
	function save(change: () => Promise<unknown>) {
		void task.run(async () => {
			await change()
			await settings.refetch({ throwOnError: true })
		})
	}
	return (
		<Stack gap="lg">
			{mac ? (
				<MacNotifications person={actorKey} />
			) : inApp ? (
				<Stack gap="xs">
					<strong>Phone notifications</strong>
					<PhoneDevices
						phones={phones}
						onError={(error, fallback) =>
							task.setError(error instanceof Error ? error.message : fallback)
						}
					/>
				</Stack>
			) : (
				<Stack gap="xs">
					<Inline justify="between" wrap={false}>
						<strong>This device</strong>
						{!problem && vapidPublicKey ? (
							<Switch
								aria-label="Push notifications on this device"
								disabled={busy}
								checked={!!enabled}
								onCheckedChange={(next) =>
									save(async () => {
										if (device && allowed)
											return setBrowserPushDevice({
												data: { id: device.id, enabled: next },
											})
										if (!next) return
										try {
											const keys = await subscribeThisBrowser(vapidPublicKey)
											await subscribeBrowserPush({ data: keys })
											setEndpoint(keys.endpoint)
										} finally {
											setSupport(browserPushSupport())
										}
									})
								}
							/>
						) : null}
					</Inline>
					<p css={muted}>
						{problem ??
							(enabled
								? 'This browser can receive Kody alerts. Chat hides message text on the lock screen.'
								: 'Turn on push for this browser to receive the Kody alerts you choose.')}
					</p>
				</Stack>
			)}
			<Stack
				gap="md"
				css={{
					borderTop: '1px solid ' + colors.borderSubtle,
					paddingTop: spacing.md,
				}}
			>
				<strong>
					{inApp || mac
						? 'Chat alerts in Kody apps'
						: 'Chat alerts on enabled browsers'}
				</strong>
				{kinds.map((kind) => (
					<Inline key={kind.id} wrap={false} justify="between">
						<Stack gap="xs">
							<span>{kind.label}</span>
							<span css={muted} id={kind.id}>
								{kind.hint}
							</span>
						</Stack>
						<Switch
							aria-label={kind.label}
							aria-describedby={kind.id}
							checked={choices[kind.id]?.[channel] === 'on'}
							disabled={busy}
							onCheckedChange={(value) =>
								save(() =>
									setNotificationPreference({
										data: { kind: kind.id, channel, enabled: value },
									}),
								)
							}
						/>
					</Inline>
				))}
			</Stack>
			{mutedRoom ? (
				<p css={muted}>
					This conversation stays muted until you change its bell setting.
				</p>
			) : null}
			{task.error ? (
				<ChatError message={task.error} dismiss={() => task.setError(null)} />
			) : null}
			<Button href={routes.accountNotifications.href()} variant="secondary">
				Manage all devices
			</Button>
		</Stack>
	)
}
