/* oxlint-disable no-undef -- browser module served from public/ */

const form = document.querySelector('form[data-ops-notifications]')
const proofField = document.querySelector('input[data-ops-proof]')
const result = document.querySelector('[data-ops-result]')

/** @param {PushSubscription} subscription @param {string} publicKey */
function matchesApplicationServerKey(subscription, publicKey) {
	const key = subscription.options.applicationServerKey
	return (
		key &&
		btoa(String.fromCharCode(...new Uint8Array(key)))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '') === publicKey
	)
}

if (
	form instanceof HTMLFormElement &&
	proofField instanceof HTMLInputElement &&
	result &&
	'serviceWorker' in navigator &&
	'PushManager' in window &&
	'Notification' in window
) {
	form.hidden = false
	proofField.addEventListener('focus', () => {
		document.dispatchEvent(new Event('pause-status-updates'))
		// Cached pages from before in-place refresh used a plain timer.
		const refreshTimer = Number(document.documentElement.dataset.refreshTimer)
		if (refreshTimer) clearTimeout(refreshTimer)
	})
	form.addEventListener('submit', async (event) => {
		event.preventDefault()
		const action =
			event.submitter?.getAttribute('value') === 'unsubscribe'
				? 'unsubscribe'
				: 'subscribe'
		const proof = proofField.value.trim()
		proofField.value = ''
		result.textContent = 'Updating this browser…'
		try {
			if (
				action === 'subscribe' &&
				(await Notification.requestPermission()) !== 'granted'
			) {
				result.textContent = 'Allow notifications in this browser first.'
				return
			}
			const config = await fetch('/__maintenance/ops-notifications')
			if (!config.ok) throw new Error('unavailable')
			const { publicKey } = await config.json()
			await navigator.serviceWorker.register('/ops-sw.js')
			const registration = await navigator.serviceWorker.ready
			let subscription = await registration.pushManager.getSubscription()
			if (
				action === 'subscribe' &&
				subscription &&
				!matchesApplicationServerKey(subscription, publicKey)
			) {
				await subscription.unsubscribe()
				subscription = null
			}
			if (action === 'subscribe' && !subscription) {
				subscription = await registration.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: publicKey,
				})
			}
			if (!subscription) {
				result.textContent = 'This browser has no subscription.'
				return
			}
			const { keys } = subscription.toJSON()
			const response = await fetch('/__maintenance/ops-notifications', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${proof}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					action,
					endpoint: subscription.endpoint,
					...keys,
				}),
				redirect: 'error',
			})
			if (response.status === 401) {
				result.textContent =
					'Use a new Kody admin enrollment code. Codes are single-use and expire after five minutes.'
				return
			}
			if (!response.ok) throw new Error('unavailable')
			if (action === 'unsubscribe') await subscription.unsubscribe()
			result.textContent =
				action === 'subscribe'
					? 'Ops notifications are enabled for this browser.'
					: 'Ops notifications are disabled for this browser.'
		} catch {
			result.textContent =
				'Could not update ops notifications. Check browser support and try again.'
		}
	})
}
