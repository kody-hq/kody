import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import {
	desktopWindowsSignerCertUrl,
	desktopWindowsSignerTrustCommand,
	type DesktopPlatform,
} from '#app/desktop-download.ts'
import { DesktopDownloadPage } from './desktop-download.tsx'

async function renderDownload(platform: DesktopPlatform | null) {
	const router = createRouter({
		routeTree: createRootRoute({
			component: () =>
				createElement(DesktopDownloadPage, {
					data: { platform, arch: null, agentArch: null, clientHints: true },
				}),
		}),
		history: createMemoryHistory(),
	})
	await router.load()
	return renderToStaticMarkup(createElement(RouterProvider, { router }))
}

test('Windows shows the trust steps even while the recommended installer is pending', async () => {
	const html = await renderDownload('win')
	expect(html).toContain('data-testid="desktop-download-windows-trust"')
	expect(html).toContain('Before you install on Windows')
	expect(html).toContain(`href="${desktopWindowsSignerCertUrl}"`)
	expect(html).toContain(`<code>${desktopWindowsSignerTrustCommand}</code>`)
})

test.each(['mac', 'linux', null] as const)(
	'does not show Windows trust steps for platform %s',
	async (platform) => {
		expect(await renderDownload(platform)).not.toContain(
			'data-testid="desktop-download-windows-trust"',
		)
	},
)
