import {
	registerAppPush,
	unregisterAppPush,
} from '#start/server/notification-settings'
import { mobileShell } from './mobile-shell.ts'

const storageKey = 'kody-app-push'
/** Apple and Google can replace a token; saying hello daily keeps it current. */
const refreshAfterMs = 24 * 60 * 60 * 1000

type SavedRegistration = { person: string; token: string; at: number }

function readSaved(): SavedRegistration | null {
	try {
		const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
		return typeof saved?.person === 'string' && typeof saved.token === 'string'
			? saved
			: null
	} catch {
		// Unreadable storage only costs one extra registration.
		return null
	}
}

/** Asks for permission when needed, then sends this phone's token to Kody. */
export async function enableMobilePush(person: string) {
	const push = mobileShell()?.push
	if (!push) throw new Error('Update the Kody app to get notifications here.')
	const registration = await push.register()
	const { device } = await registerAppPush({ data: registration })
	localStorage.setItem(
		storageKey,
		JSON.stringify({ person, token: registration.token, at: Date.now() }),
	)
	return device
}

/**
 * Keeps this phone's registration in step with who is signed in. It never
 * asks for permission: that waits for a tap on an explained button.
 */
export async function syncMobilePush(person: string | null) {
	const push = mobileShell()?.push
	if (!push) return
	const saved = readSaved()
	if (!person) {
		if (!saved) return
		await unregisterAppPush({ data: { token: saved.token } })
		localStorage.removeItem(storageKey)
		await push.setBadge(0)
		return
	}
	if (saved?.person === person && Date.now() - saved.at < refreshAfterMs) return
	if ((await push.permission()) !== 'granted') return
	await enableMobilePush(person)
}
