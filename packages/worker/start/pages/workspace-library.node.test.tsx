import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { LibraryUnavailable } from './workspace-library.tsx'

test.each(['home', 'library?work=receipts'])(
	'the server-rendered %s alert contains both recovery links',
	async (path) => {
		const retryHref = '/@acme/-/' + path
		const html = await renderStartPage(
			<LibraryUnavailable slug="acme" retryHref={retryHref} />,
			retryHref,
		)
		const alert = html.match(/<p\b[^>]*role="alert"[^>]*>([\s\S]*?)<\/p>/)?.[1]
		expect(alert).toContain('Couldn’t load saved work.')
		expect(alert).toContain('href="' + retryHref + '"')
		expect(alert).toContain('href="/@acme/-/overview"')
		expect(alert).not.toContain('<div')
	},
)
