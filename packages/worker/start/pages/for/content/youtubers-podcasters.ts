import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Show your AI agent one finished episode. It can build software with Kody to draft chapters and pick clips for every interview. New sponsor? Ask it to check the read against the brief.',
	ledger: {
		rows: [
			{
				name: 'Castmagic',
				price: 'Starter: $48 per month, billed annually',
				job: 'Transcripts turned into show notes, titles and posts',
				instead:
					'Notes that read like the last eighty-seven you wrote, with every book and boat linked.',
			},
			{
				name: 'OpusClip',
				price: 'Pro: $29/mo billed monthly',
				job: 'Cutting long episodes into vertical clips with captions',
				instead:
					'In and out points chosen by your taste, sent to your editor or cut and captioned for you.',
			},
			{
				name: 'TubeBuddy',
				price: 'Legend: $26.39/mo, billed $316.68 yearly',
				job: 'Keyword research, bulk description edits, title tests',
				instead:
					'Say what to change across the catalog, check the list, and it’s changed.',
			},
			{
				name: 'ThumbnailTest',
				price: 'Basic: $29/month for one channel and one team member',
				job: 'Rotating thumbnails and titles to see which one wins',
				instead:
					'Three real ideas per upload and a memory of what your viewers click.',
			},
		],
		keep: [
			'YouTube Studio',
			'Your podcast host',
			'Premiere, Resolve or Descript',
			'Riverside',
			'Google Calendar',
			'QuickBooks',
		],
		keepNote:
			'You still record where you record and cut where you cut. Your feed, your channel and your editor’s project files stay put, and Kody works through the accounts you already have.',
		sources: [
			{ label: 'Castmagic', href: 'https://www.castmagic.io/pricing' },
			{ label: 'OpusClip', href: 'https://www.opus.pro/pricing' },
			{ label: 'TubeBuddy', href: 'https://www.tubebuddy.com/pricing' },
			{ label: 'ThumbnailTest', href: 'https://thumbnailtest.com/' },
		],
	},
	close: {
		title: 'Start with your last episode',
		growth:
			'Teach your agent the rest of your show. From the guest’s first email to a listener’s question a year later, it can keep the releases, clips and sources together.',
		prompt:
			'Turn this transcript into chapters and five clip ideas with exact timecodes. Check the sponsor read against the brief. Put everything in one document for my editor.',
		requirements:
			'Ask for the final cut, timecoded transcript, sponsor brief and preferred clip lengths. Use the final cut’s timebase. Include chapter start times, clip in and out points, exact quotes and why each clip works. Match each sponsor requirement to a timestamp or mark it missing.',
		testCase:
			'Check that every time falls inside the cut and the clips do not repeat. If fewer than five qualify or the transcript lacks timing, explain the gap instead of inventing clips. Leave publishing and sponsor contact to me.',
	},
} satisfies Solution
