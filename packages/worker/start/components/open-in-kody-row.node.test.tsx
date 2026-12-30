import { createRequire } from 'node:module'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import { OpenInKodyRow } from './open-in-kody-row.tsx'

const state = vi.hoisted(() => ({ href: '/@kent/-/jobs?tab=runs#r1' }))
vi.mock('@tanstack/react-router', async (original) => ({
	...(await original<object>()),
	useLocation: () => state.href,
}))
vi.mock('./use-hydrated.ts', () => ({ useHydrated: () => true }))
vi.mock('./menu.tsx', () => ({
	MenuLinkItem: ({ render }: { render: React.ReactNode }) => render,
}))
const { desktopPageUrl } = createRequire(import.meta.url)(
	'../../../desktop/app-links.cjs',
)
const origin = 'https://kody.codes'
afterEach(() => {
	vi.unstubAllGlobals()
})

test('the Mac account menu hands the current page to Kody', () => {
	vi.stubGlobal('window', { location: { origin } })
	vi.stubGlobal('navigator', { userAgent: 'Macintosh', maxTouchPoints: 0 })
	const html = renderToStaticMarkup(<OpenInKodyRow />)
	expect(html).toContain('Open in Kody')
	expect(desktopPageUrl(html.match(/href="([^"]+)"/)?.[1], origin)).toBe(
		origin + state.href,
	)
	vi.stubGlobal('window', { location: { origin }, kodyDesktop: {} })
	expect(renderToStaticMarkup(<OpenInKodyRow />)).toBe('')
	vi.stubGlobal('window', { location: { origin } })
	state.href = '/docs'
	expect(renderToStaticMarkup(<OpenInKodyRow />)).toBe('')
})

test('the gallery can show the row without launching the desktop app', () => {
	const html = renderToStaticMarkup(<OpenInKodyRow preview />)
	expect(html).toContain('Open in Kody')
	expect(html).not.toContain('kody://')
})
