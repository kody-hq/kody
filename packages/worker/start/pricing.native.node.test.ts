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
	expect(text).toContain('Free up to $10 a month for new accounts')
	expect(text).toContain('Try Kody without an account or card')
	expect(text).toContain(
		'Under current pricing, new organizations get $10 in free credits each UTC calendar month',
	)
	expect(text).toContain(
		'organizations that existed at launch get $15 each UTC calendar month',
	)
	expect(text).toContain('in-app alerts at 50%, 75% and 100% of the allowance')
	expect(text).toContain('Unused allowance doesn’t roll over')
	expect(text).toContain('When the balance runs out, new runs stop')
	expect(text).toContain(
		'Both free and prepaid credits cover usage at 5x tracked cost. This includes unique worker days, verified customer code CPU, Durable Object rows read (customer and platform), and writes your code makes to storage or app state.',
	)
	expect(text).toContain(
		'Runs cost $0.02 in credits per 1,000 runs at the 5x rate.',
	)
	expect(text).toContain(
		'Each run record created by an execute call, job, trigger or webhook counts once.',
	)
	expect(text).toContain(
		'Package app HTTP requests count toward requests and worker time, not runs.',
	)
	expect(text).toContain('Auto-refill is off by default')
	expect(text).toContain('When below $25 Refill to $500 Monthly maximum $2,500')
	expect(text).toContain(
		'At $25, auto-refill waits. A $24.99 balance triggers a $475.01 refill to reach $500',
	)
	expect(text).toContain('subscription continues without seat limits')
	expect(text).toContain('owner opts into prepaid pricing')
	expect(text).toContain('prorates the amount you paid')
	expect(text).toContain(
		'monthly or annual term and adds it to your existing credit balance',
	)
	expect(text).toContain(
		'one combined limit of $2,500 in usage credits per UTC calendar month across all billable meters',
	)
	expect(text).toContain('free credits, manual purchases or auto-refills')
	expect(text).toContain(
		'At the cap, new runs stop until the monthly reset, even with credits left',
	)
	expect(text).not.toMatch(/GB-s|CPU-ms|Durable Object duration/)
	expect(text).toContain('pay in arrears')
	expect(text).not.toMatch(/Pro|\$12\/month|paid seat/)
	expect(html).toContain('href="/signup"')
})
