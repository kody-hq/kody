import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { PricingPage } from './pages/pricing.tsx'
import { renderStartPage } from './test-support/render-start-page.ts'

test('public pricing explains the allowance, wallet and one combined monthly cap', async () => {
	const html = await renderStartPage(jsx(PricingPage, {}), '/pricing', null)
	const text = html
		.replaceAll(/<style[\s\S]*?<\/style>/g, ' ')
		.replaceAll(/<script[\s\S]*?<\/script>/g, ' ')
		.replaceAll(/<[^>]+>/g, ' ')
		.replaceAll(/\s+/g, ' ')
	expect(text).toContain('Free up to $10 a month')
	expect(text).toContain(
		'Each organization gets $10 in free credits each calendar month.',
	)
	expect(text).toContain('Unused allowance doesn’t roll over')
	expect(text).toContain('Then pay with prepaid credits.')
	expect(text).toContain('$0.02 per 1,000 runs')
	expect(text).toContain('$0.018 per 1,000 fetches')
	expect(text).toContain('continues with unlimited members')
	expect(text).toContain('owner switches to prepaid credits')
	expect(text).toContain(
		'At $2,500 in total usage per organization, new runs pause until next month.',
	)
	expect(text).not.toMatch(
		/early adopter|at launch|new accounts|\$15|UTC|auto-refill|tracked cost|multiplier|markup|\b5x\b/i,
	)
	expect(html).toContain('href="/contact"')
	expect(text).not.toMatch(/GB-s|CPU-ms|Durable Object duration/)
	expect(text).not.toMatch(/Pro|\$12\/month|paid seat/)
	expect(html).toContain('href="/signup"')
})
