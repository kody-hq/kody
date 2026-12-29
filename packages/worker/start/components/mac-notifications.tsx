/** @jsxImportSource @emotion/react */
import { setMacNotificationDevice } from '#start/server/notification-settings'
import { useState, useSyncExternalStore } from 'react'
import { desktopAlerts } from '../desktop-shell.ts'
import { useHydrated } from './use-hydrated.ts'
import { Inline, Stack } from './layout.tsx'
import { Switch } from './choice-controls.tsx'
import { toast } from '#client/toast.ts'

export function useMacAlerts() {
	return useHydrated() ? desktopAlerts() : undefined
}

const changed = 'kody:mac-alert-settings'
function subscribe(listener: () => void) {
	window.addEventListener('storage', listener)
	window.addEventListener(changed, listener)
	return () => {
		window.removeEventListener('storage', listener)
		window.removeEventListener(changed, listener)
	}
}

export function macAlertMode(person: string | null) {
	if (!person) return null
	try {
		return localStorage.getItem('kody.mac.alerts.' + person)
	} catch {
		return null
	}
}

export function useMacSettings(person: string | null) {
	const [pending, setPending] = useState(false)
	const key = 'kody.mac.alerts.' + person
	const mode = useSyncExternalStore(
		person ? subscribe : () => () => {},
		() => macAlertMode(person),
		() => null,
	)
	return {
		enabled: mode === 'sound' || mode === 'silent',
		sound: mode === 'sound',
		pending,
		async save(value: 'sound' | 'silent' | 'off') {
			if (!person || pending) return
			setPending(true)
			try {
				if (value === 'off' || !mode || mode === 'off') {
					const deviceKey = 'kody.mac.device.' + person
					const device = localStorage.getItem(deviceKey) ?? crypto.randomUUID()
					localStorage.setItem(deviceKey, device)
					await setMacNotificationDevice({
						data: { person, device, enabled: value !== 'off' },
					})
				}

				localStorage.setItem(key, value)
				window.dispatchEvent(new Event(changed))
			} catch {
				toast.error('Couldn’t save notifications on this Mac.')
			} finally {
				setPending(false)
			}
		},
	}
}

export function MacNotifications({ person }: { person: string | null }) {
	return <MacNotificationControls settings={useMacSettings(person)} />
}
export function MacNotificationControls({
	settings,
}: {
	settings: Pick<
		ReturnType<typeof useMacSettings>,
		'sound' | 'enabled' | 'pending' | 'save'
	>
}) {
	return (
		<Stack gap="sm">
			<Inline justify="between">
				<strong>Notifications on this Mac</strong>
				<Switch
					aria-label="Notifications on this Mac"
					disabled={settings.pending}
					checked={settings.enabled}
					onCheckedChange={(value) =>
						void settings.save(value ? 'sound' : 'off')
					}
				/>
			</Inline>
			{settings.enabled ? (
				<Inline justify="between">
					<span>Play a sound in Notification Center</span>
					<Switch
						aria-label="Play a sound in Notification Center"
						disabled={settings.pending}
						checked={settings.sound}
						onCheckedChange={(value) =>
							void settings.save(value ? 'sound' : 'silent')
						}
					/>
				</Inline>
			) : null}
		</Stack>
	)
}
