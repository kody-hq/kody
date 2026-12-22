import type { Solution } from '../content.ts'

export const solution = {
	lead: 'You counted 141. The bar counted 129. Show your AI agent the deal and it can build a calculator with Kody for every gig. New split tomorrow? Tell it what changed.',
	ledger: {
		rows: [
			{
				name: 'Master Tour',
				price: 'Professional: $64.99/month paid annually, single user license',
				job: 'Itineraries, day sheets, guest lists, crew travel',
				instead:
					'Day sheets written from the venue’s own emails and texted to whoever needs each line.',
			},
			{
				name: 'BandHelper',
				price: 'Pro: $8/month for 2 to 5 users',
				job: 'Setlists, gig calendar, stage plots, band finances',
				instead:
					'Setlists that know the curfew, the tunings and what you played here last time.',
			},
			{
				name: 'Feature.fm',
				price: 'Artist: $19/month',
				job: 'Pre-save pages, smart links, fan emails',
				instead:
					'Release pages on your own site, feeding a fan list you can sort by town.',
			},
			{
				name: 'DISCO',
				price: 'Artist: from $10.80/month billed annually, two seats',
				job: 'Sending tracks to supervisors, labels and press',
				instead:
					'Private listening links with the right mix, the lyrics and the splits already attached.',
			},
		],
		keep: [
			'Your distributor',
			'Your PRO',
			'Bandcamp',
			'Square',
			'Google Calendar',
			'The band group text',
		],
		keepNote:
			'Songs still go out through your distributor, royalties still come through your PRO, and cards still run on the same reader. Kody carries the details between them so you type a song title once.',
		sources: [
			{
				label: 'Master Tour',
				href: 'https://www.eventric.com/pricing-plans-tour-management-software/',
			},
			{
				label: 'BandHelper',
				href: 'https://www.bandhelper.com/main/pricing.html',
			},
			{ label: 'Feature.fm', href: 'https://www.feature.fm/pricing' },
			{ label: 'DISCO', href: 'https://www.disco.ac/pricing' },
		],
	},
	close: {
		title: 'Check the last show you played',
		growth:
			'Tell your agent how the band splits costs and royalties. The same show records can help settle tour expenses, credit a co-writer and price the next run of dates.',
		prompt:
			'Compare our door count with the venue’s sheet using the deal we signed. Show me what each missing ticket is worth and calculate each share after expenses.',
		requirements:
			'Ask for the signed terms, ticket tiers, presales, door counts, guest list, refunds, guarantees, approved expenses and band shares. Show each deduction in contract order. Keep venue totals and our count side by side, with links to the original records.',
		testCase:
			'Try 141 entries against 129 reported. Check comps and ticket types before pricing the gap. Show the effect on each share and flag any unresolved difference. Do not send a demand or transfer money.',
	},
} satisfies Solution
