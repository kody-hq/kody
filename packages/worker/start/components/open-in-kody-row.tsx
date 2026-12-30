import { useLocation } from '@tanstack/react-router'
import { isDesktopPage } from '../../../desktop/app-link-routes.mjs'
import { renderIconWell, renderSwitcherRow } from './switcher-menu.tsx'
import { useHydrated } from './use-hydrated.ts'

export function OpenInKodyRow({ preview = false }: { preview?: boolean }) {
	const hydrated = useHydrated()
	const href = useLocation({ select: (location) => location.href })
	if (preview) return renderRow('#account-switcher', false)
	if (
		!hydrated ||
		window.kodyDesktop ||
		window.location.origin !== 'https://kody.codes' ||
		!/Macintosh/.test(navigator.userAgent) ||
		navigator.maxTouchPoints > 1
	)
		return null
	const page = new URL(href, window.location.origin)
	if (page.origin !== window.location.origin || !isDesktopPage(page.pathname))
		return null
	return renderRow(
		`kody://open${page.pathname}${page.search}${page.hash}`,
		true,
	)
}

function renderRow(href: string, menu: boolean) {
	return renderSwitcherRow(
		{
			key: 'open-in-kody',
			href,
			label: 'Open in Kody',
			detail: null,
			ariaCurrent: undefined,
			selected: false,
			leading: renderIconWell('monitor'),
			badge: null,
		},
		menu,
	)
}
