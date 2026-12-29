import type { QueryClient } from '@tanstack/react-query'
import { listenForMobileAlerts } from './mobile-alerts.ts'
import type { AnyRouter } from '@tanstack/react-router'
import { authuserParam, stripAccountHint } from '#universal/authuser-link.ts'
import { listenForMobileDrags } from './mobile-gestures.ts'
import { syncMobilePush } from './mobile-push.ts'
import {
	mobileBackEvent,
	mobileOpenEvent,
	mobileShell,
} from './mobile-shell.ts'

/** Handles the phone's events until stopped; foreground alerts require a signed-in person. */
export function startMobileApp(
	router: AnyRouter,
	person: string | null,
	client: QueryClient,
) {
	const stopDrags = listenForMobileDrags()
	const stopAlerts = person
		? listenForMobileAlerts(
				person,
				client,
				(href) => void router.navigate({ href }),
			)
		: undefined
	function open(event: Event) {
		const target = new URL(
			(event as CustomEvent<{ url: string }>).detail.url,
			location.origin,
		)
		if (target.origin !== location.origin) return
		const hint = target.searchParams.get(authuserParam)
		// Someone else's notification needs the server's account switch.
		if (!person || (hint && hint !== person)) return
		event.preventDefault()
		target.search = stripAccountHint(target)
		void router.navigate({
			href: target.pathname + target.search + target.hash,
		})
	}
	// "New tab" would leave the app for a browser that is not signed in.
	function keepInApp(event: MouseEvent) {
		const link =
			event.target instanceof Element
				? event.target.closest<HTMLAnchorElement>('a[target=_blank]')
				: null
		if (
			link &&
			!link.download &&
			!link.hasAttribute('data-app-launch') &&
			link.origin === location.origin
		)
			link.removeAttribute('target')
	}
	// Escape already closes whatever is on top, in every overlay we have.
	function back(event: Event) {
		if (
			!document.querySelector(
				':is([role=dialog], [role=alertdialog], [role=menu], [role=listbox])[data-open]',
			)
		) {
			const backToApps = document.querySelector<HTMLButtonElement>(
				'[data-app-immersive="app"] [data-app-back]:not([hidden] *)',
			)
			if (backToApps) {
				event.preventDefault()
				backToApps.click()
			}
			return
		}
		event.preventDefault()
		const target = document.activeElement ?? document.body
		target.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
		)
	}
	const sync = () => {
		if (document.hidden) return
		syncMobilePush(person).catch((error: unknown) =>
			console.warn('phone notification sync failed', error),
		)
	}
	window.addEventListener(mobileBackEvent, back)
	window.addEventListener(mobileOpenEvent, open)
	document.addEventListener('click', keepInApp, true)
	// Permission can change in Settings while the app is in the background.
	document.addEventListener('visibilitychange', sync)
	mobileShell()
		?.setAccount?.(person)
		.catch((error: unknown) => console.warn('phone account sync failed', error))
	sync()
	return () => {
		stopDrags()
		stopAlerts?.()
		window.removeEventListener(mobileBackEvent, back)
		window.removeEventListener(mobileOpenEvent, open)
		document.removeEventListener('click', keepInApp, true)
		document.removeEventListener('visibilitychange', sync)
	}
}
