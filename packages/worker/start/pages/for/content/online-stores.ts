import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Tell me when this kettle’s back in blue.” Your AI agent can build that button with Kody. You decide how it looks, who gets notified and what happens next. Keep Shopify for checkout.',
	ledger: {
		rows: [
			{
				name: 'Loop Returns',
				price:
					'Returns: starting at $340 per month, up to 1,000 returns annually',
				job: 'Return portal, exchanges, store credit',
				instead:
					'Your return policy, applied by reading the message and the photo. Exchanges check the shelf before they’re promised.',
			},
			{
				name: 'Rebuy',
				price: 'Cart & Merchandising: $89 per month at 1,000 monthly orders',
				job: 'Cart suggestions, bundles, upsells',
				instead:
					'The pairings you’d make at a market stall, drawn from what you have and what you paid for it.',
			},
			{
				name: 'Smile.io',
				price: 'Standard: $79 per month, monthly billing, 1,000 monthly orders',
				job: 'Points, rewards, referrals',
				instead:
					'A thank-you your regulars understand without a page explaining it.',
			},
			{
				name: 'Amp Back in Stock',
				price: 'Starter: $19 per month, 500 notifications a month',
				job: 'Restock alerts and preorders',
				instead:
					'Alerts that know the carton size, so 46 people don’t race for 24 kettles.',
			},
			{
				name: 'Judge.me',
				price: 'Awesome: $15 per month',
				job: 'Review requests, photos, widgets',
				instead:
					'Requests that skip anyone with an open problem, and stars drawn in your own theme.',
			},
		],
		keep: [
			'Shopify',
			'Shopify Payments',
			'Klaviyo',
			'Your carrier accounts',
			'Google Merchant Center',
			'QuickBooks or Xero',
		],
		keepNote:
			'Checkout, orders and stock counts stay in Shopify, and your email list stays on the sender it’s warmed up on. Your software reads from them and writes back to them.',
		sources: [
			{ label: 'Loop Returns', href: 'https://loopreturns.com/pricing/' },
			{ label: 'Rebuy', href: 'https://rebuyengine.com/pricing' },
			{ label: 'Smile.io', href: 'https://smile.io/pricing' },
			{
				label: 'Amp Back in Stock',
				href: 'https://apps.shopify.com/back-in-stock',
			},
			{ label: 'Judge.me', href: 'https://apps.shopify.com/judgeme' },
		],
	},
	close: {
		title: 'Start with one sold-out item',
		growth:
			'Tell your agent what should happen after checkout. The same order history can guide reorders and stop a review request when a customer reports a chipped kettle.',
		prompt:
			'Make a restock form for this product that matches my theme. Save the color each shopper picked. Preview the alert with a test address before we go live.',
		requirements:
			'Confirm the Shopify store, theme copy, variant IDs, stock source, opt-in wording and notification policy. Save consent per email and variant. Watch for sellable stock changing from zero to positive. Include removal from the list and keep checkout untouched.',
		testCase:
			'Use a test address and restock the wrong color, then the right one twice. Show one preview for the requested color and none after unsubscribe. Keep all sends and live theme changes disabled.',
	},
} satisfies Solution
