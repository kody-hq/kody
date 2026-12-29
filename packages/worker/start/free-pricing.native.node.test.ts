import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { FreePricingPage } from './pages/free-pricing.tsx'
import { renderStartPage } from './test-support/render-start-page.ts'

test('free pricing shows the approved Free design without paid plans', async () => {
	const html = await renderStartPage(
		jsx(FreePricingPage, { isSignedIn: false }),
		'/pricing',
		null,
	)
	const text = html
		.replaceAll(/<style[\s\S]*?<\/style>/g, ' ')
		.replaceAll(/<script[\s\S]*?<\/script>/g, ' ')
		.replaceAll(/<[^>]+>/g, ' ')
		.replaceAll(/\s+/g, ' ')
	expect(text).toContain('Free')
	expect(text).toContain('For individuals and most businesses.')
	expect(text).toContain('Unlimited organizations and members.')
	expect(text).toContain('Get started')
	expect(text).toContain(
		'Kody’s usage limits are high enough that most people won’t reach them.',
	)
	expect(text).not.toContain('$12')
	expect(text).not.toMatch(/contact us|enterprise/i)
	expect(text).not.toContain('—')
})
