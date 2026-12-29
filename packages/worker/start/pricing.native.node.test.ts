import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { PricingPage } from './pages/pricing.tsx'
import { renderStartPage } from './test-support/render-start-page.ts'

test('public pricing explains the allowance, wallet and absolute monthly caps', async () => {
	const html = await renderStartPage(jsx(PricingPage, {}), '/pricing', null)
	const text = html
		.replaceAll(/<style[\s\S]*?<\/style>/g, ' ')
		.replaceAll(/<script[\s\S]*?<\/script>/g, ' ')
		.replaceAll(/<[^>]+>/g, ' ')
		.replaceAll(/\s+/g, ' ')
	expect(text).toContain('Free up to $5 a month, then credits')
	expect(text).toContain('Try Kody without an account or card')
	expect(text).toContain('unused paid subscription value becomes credits')
	expect(text).toContain(
		'$5 of tracked cost per organization each UTC calendar month',
	)
	expect(text).toContain('Unused allowance doesn’t roll over')
	expect(text).toContain('When the balance runs out, new runs stop')
	expect(text).toContain(
		'The allowance and prepaid credits cover unique worker days, verified customer code CPU and Durable Object rows read (customer and platform).',
	)
	expect(text.split('Monthly safety caps')[0]).not.toMatch(
		/duration|writes|rows written/i,
	)
	expect(text).toContain('At or below $5 Refill to $25 Monthly maximum $100')
	expect(text).toContain('a $4 balance triggers a $21 refill')
	expect(text).toContain('owner opts into prepaid pricing')
	expect(text).toContain('Tracked cost $150')
	expect(text).toContain('Durable Object duration 2,800,000 GB-s')
	expect(text).toContain('Customer code CPU 75,000,000 CPU-ms')
	expect(text).toContain('Outbound fetches 20,000,000')
	expect(text).toContain('pay in arrears')
	expect(text).not.toMatch(/Pro|\$12\/month|paid seat/)
	expect(html).toContain('href="/signup"')
})
