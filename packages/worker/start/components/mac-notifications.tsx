/** @jsxImportSource @emotion/react */
import { useSyncExternalStore } from 'react'
import { useHydrated } from './use-hydrated.ts'
import { Inline, Stack } from './layout.tsx'
import { Switch } from './choice-controls.tsx'
import { toast } from '#client/toast.ts'

export function useMacAlerts() {
	return useHydrated() ? window.kodyDesktop?.alerts : undefined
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
	const key = 'kody.mac.alerts.' + person
	const mode = useSyncExternalStore(
		person ? subscribe : () => () => {},
		() => macAlertMode(person),
		() => null,
	)
	return {
		enabled: mode === 'sound' || mode === 'silent',
		sound: mode === 'sound',
		save(value: 'sound' | 'silent' | 'off') {
			try {
				localStorage.setItem(key, value)
				window.dispatchEvent(new Event(changed))
			} catch {
				toast.error('Couldn’t save notifications on this Mac.')
			}
		},
	}
}

export function MacNotifications({ person }: { person: string | null }) {
	const settings = useMacSettings(person)
	return (
		<Stack gap="sm">
			<Inline justify="between">
				<strong>Notifications on this Mac</strong>
				<Switch
					aria-label="Notifications on this Mac"
					checked={settings.enabled}
					onCheckedChange={(value) => settings.save(value ? 'sound' : 'off')}
				/>
			</Inline>
			{settings.enabled ? (
				<Inline justify="between">
					<span>Play a sound in Notification Center</span>
					<Switch
						aria-label="Play a sound in Notification Center"
						checked={settings.sound}
						onCheckedChange={(value) =>
							settings.save(value ? 'sound' : 'silent')
						}
					/>
				</Inline>
			) : null}
		</Stack>
	)
}
