import { createRequire } from 'node:module'
import type * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { packageAppDesktopLink } from './package-app-install.tsx'
import { renderPackageRepoActions } from './package-title-actions.tsx'

vi.mock('react', async (importOriginal) => ({
	...(await importOriginal<typeof React>()),
	useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) =>
		getSnapshot(),
}))

const { parsePackageAppLink } = createRequire(import.meta.url)(
	'../../../desktop/package-app-links.cjs',
)

test('the browser handoff link opens the app root in the desktop shell', () => {
	const link = packageAppDesktopLink('kent', 'weather')
	expect(link).toBe('kody://app/kent/weather')
	expect(parsePackageAppLink(link)).toEqual({
		owner: 'kent',
		packageName: 'weather',
		path: '/',
	})
})

test('the package header launches each app with its own browser link', () => {
	const primary = '/@pkg-owner/packages/demo-app/open'
	const team = '/@pkg-owner/packages/demo-app%40team/open'
	const launch = vi.fn(() => ({
		target: '_blank',
		rel: 'noopener noreferrer',
		'data-app-launch': true as const,
		onClick: () => {},
	}))
	const html = renderToStaticMarkup(
		renderPackageRepoActions(
			{
				fork: null,
				publishHref: null,
				packageAppHref: primary,
				packageNamedApps: [{ appId: 'team', openHref: team, install: null }],
			},
			launch,
		),
	)
	expect(launch).toHaveBeenCalledWith(primary)
	expect(launch).toHaveBeenCalledWith(team, 'team')
	expect(html).toContain(`href="${primary}"`)
	expect(html).toContain(`href="${team}"`)
	expect(html.match(/data-app-launch="true"/g)).toHaveLength(2)
})

test('the package header shows Install only when page data offers it', () => {
	vi.stubGlobal('window', {
		location: { search: '' },
		kodyDesktop: { apps: {} },
	})
	try {
		const install = {
			owner: 'pkg-owner',
			packageName: 'demo-app',
			name: 'Demo app',
			appOrigin: 'https://app.example.com',
			iconUrl: null,
		}
		for (const packageAppInstall of [install, null]) {
			const html = renderToStaticMarkup(
				renderPackageRepoActions({
					fork: null,
					publishHref: null,
					packageAppHref: '/@pkg-owner/packages/demo-app/open',
					packageAppInstall,
				}),
			)
			expect(html).toContain('data-testid="open-package-app"')
			expect(html.includes('data-testid="install-package-app"')).toBe(
				packageAppInstall !== null,
			)
		}
	} finally {
		vi.unstubAllGlobals()
	}
})
