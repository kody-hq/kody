import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { PricingPage } from './pages/pricing.tsx'
import { renderStartPage } from './test-support/render-start-page.ts'

test('public pricing shows the hosted CPU guideline, Pro include and debit rate', async () => {
	const html = await renderStartPage(
		jsx(PricingPage, { isSignedIn: false }),
		'/pricing',
		null,
	)
	const text = html
		.replaceAll(/<style[\s\S]*?<\/style>/g, ' ')
		.replaceAll(/<script[\s\S]*?<\/script>/g, ' ')
		.replaceAll(/<[^>]+>/g, ' ')
		.replaceAll(/\s+/g, ' ')
	expect(text).toContain(
		'CPU time per month (ms) 20M guideline 50M 50M + credits',
	)
	expect(text).toContain('$0.04 per million CPU-ms')
	expect(text).toContain('Waiting for I/O, local execution')
	expect(text).not.toMatch(
		/limits (?:go up|increase)|raises? (?:your )?limits/i,
	)
	expect(text).not.toMatch(/\bMax\b|\b(?:unlock|lift)(?:s|ed|ing)?\b/i)
})
