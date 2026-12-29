import { useRouter, useRouteContext } from '@tanstack/react-router'
import { useSyncExternalStore, type MouseEvent } from 'react'
import { buildPackageAppOpenPath } from '@kody-internal/shared/public-urls.ts'
import { toast } from '#client/toast.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { workspaceAppKey } from '#universal/workspace-apps.ts'
import { isInMobileApp, mobileShell } from './mobile-shell.ts'
import { useWorkHistory } from './workspace-history.ts'

type App = {
	kodyId: string
	appId?: string | null
	name: string
	appHref: string | null
}

export function appFramePath(slug: string, app: App) {
	const path = buildPackageAppOpenPath({
		username: slug,
		kodyId: app.kodyId,
		appId: app.appId,
	})
	// Only the server's authorized handoff path can start a frame. Bare
	// mounts run inline and public links without execute access open directly.
	return app.appHref === path ? path + '?__kody_embed=1' : null
}

const changed = 'kody:app-launch-changed'
const prompted = new Set<string>()
const promptId = 'open-app-in-browser'

function subscribe(notify: () => void) {
	window.addEventListener(changed, notify)
	window.addEventListener('storage', notify)
	return () => {
		window.removeEventListener(changed, notify)
		window.removeEventListener('storage', notify)
	}
}

function readDefaults(key: string) {
	try {
		return localStorage.getItem(key)
	} catch {
		return null
	}
}

function parseDefaults(value: string | null) {
	try {
		const ids: unknown = JSON.parse(value ?? '[]')
		if (Array.isArray(ids))
			return new Set(ids.filter((id): id is string => typeof id === 'string'))
	} catch {
		// A missing or damaged preference leaves every app opening in Kody.
	}
	return new Set<string>()
}

const serverSnapshot = () => null
const subscribeNever = () => () => {}

// The website can update before the native shell. Older shells treat app
// frame redirects like top-level links and cannot open a fresh browser visit.
function supportsAppFrames() {
	if (window.kodyDesktop) return window.kodyDesktop.apps?.embedded === true
	if (!isInMobileApp()) return true
	const phone = mobileShell()
	return (
		phone?.embeddedApps === true && typeof phone.openAppInBrowser === 'function'
	)
}

export function useAppLauncher(slug: string) {
	const router = useRouter()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const work = useWorkHistory(slug)
	const frames = useSyncExternalStore(
		subscribeNever,
		supportsAppFrames,
		serverSnapshot,
	)
	const key = 'kody:apps:browser:' + JSON.stringify([actorKey, slug])
	const defaults = parseDefaults(
		useSyncExternalStore(subscribe, () => readDefaults(key), serverSnapshot),
	)

	function setBrowser(app: App, browser: boolean) {
		toast.dismiss(promptId)
		const next = parseDefaults(readDefaults(key))
		const id = workspaceAppKey(app)
		if (browser) next.add(id)
		else next.delete(id)
		try {
			if (next.size) localStorage.setItem(key, JSON.stringify([...next]))
			else localStorage.removeItem(key)
			window.dispatchEvent(new Event(changed))
		} catch {
			toast.error('Couldn’t save your choice on this device.')
			return
		}
		toast.success(
			browser
				? `${app.name} will open in your browser.`
				: `${app.name} will open in Kody.`,
		)
	}

	function suggestBrowser(app: App) {
		const id = workspaceAppKey(app)
		const promptKey = key + ':' + id
		if (defaults.has(id) || prompted.has(promptKey)) return
		prompted.add(promptKey)
		toast.info(`Always open ${app.name} in your browser on this device?`, {
			id: promptId,
			// The person may be away in the other tab for a while.
			duration: null,
			action: { label: 'Always', onClick: () => setBrowser(app, true) },
		})
	}

	/** Keep the real browser link for copy, middle click and modified clicks. */
	function link(app: App, destination?: 'browser' | 'kody') {
		const id = workspaceAppKey(app)
		const framePath = appFramePath(slug, app)
		const hosted = frames !== false && framePath !== null
		const publicLink =
			app.appHref &&
			URL.canParse(app.appHref) &&
			new URL(app.appHref).protocol === 'https:'
		const browser =
			destination === 'browser' || (!destination && defaults.has(id))
		return {
			target: hosted || publicLink ? '_blank' : undefined,
			rel: hosted || publicLink ? 'noopener noreferrer' : undefined,
			'data-app-launch': hosted || undefined,
			onClick(event: MouseEvent<HTMLAnchorElement>) {
				if (event.defaultPrevented) return
				const recorded = work.visit(id)
				if (
					publicLink ||
					event.button !== 0 ||
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.altKey
				)
					return
				const open = mobileShell()?.openAppInBrowser
				if (open && framePath && app.appHref && (browser || !hosted)) {
					event.preventDefault()
					void open(app.appHref).then(
						() => {
							if (hosted) suggestBrowser(app)
						},
						() => toast.error('Couldn’t open your browser.'),
					)
					return
				}
				if (!hosted) {
					// A full navigation cancels a queued Web Lock request. On Home
					// recording a visit can also move the link to Recently used.
					event.preventDefault()
					const from = window.location.href
					const href = event.currentTarget.href
					void recorded.finally(() => {
						if (window.location.href === from) window.location.assign(href)
					})
					return
				}
				if (browser) {
					suggestBrowser(app)
					return
				}
				event.preventDefault()
				const path = orgResourcePath(slug, 'apps')
				const location = router.latestLocation
				const search = location.pathname === path ? location.search : {}
				void router.navigate({
					href: path + router.options.stringifySearch!({ ...search, app: id }),
					resetScroll: true,
				})
			},
		}
	}
	return { slug, link, defaults, setBrowser, work, frames }
}

export type AppLauncher = ReturnType<typeof useAppLauncher>
