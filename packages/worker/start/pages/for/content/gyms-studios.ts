import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build an attendance tool with Kody that spots a break in each member’s routine. Then tell it “Skip vacation holds and give each coach just their own list.”',
	ledger: {
		rows: [
			{
				name: 'Mindbody',
				price: 'Starter: starting at $79 USD/month per location',
				job: 'Class schedule, booking, memberships',
				instead:
					'A timetable and waitlist that know who’s a morning person and which cancellations you forgive.',
			},
			{
				name: 'PushPress Grow',
				price: '$329/month',
				job: 'Trial leads, automated email and SMS, website',
				instead:
					'A nudge to the coach who taught her, with a draft in your studio’s voice.',
			},
			{
				name: 'WellnessLiving BusinessPro',
				price: '$349/mo paid monthly, before promotions',
				job: 'Booking, staff, rewards and a branded client app',
				instead:
					'Sub requests by text, and pay worked out from the heads that were really in the room.',
			},
			{
				name: 'ChallengeRunner',
				price: 'Core: $15/week for 1 to 50 participants',
				job: 'Challenge sign-ups, points and leaderboards',
				instead:
					'Your January rules, scored from the check-ins you already take.',
			},
		],
		keep: [
			'Stripe',
			'QuickBooks',
			'Payroll',
			'Google Calendar',
			'Your door system',
			'Your studio’s phone number',
		],
		keepNote:
			'Dues still run through your card processor and teachers still get paid by payroll. Kody works through both, so no member has to re-enter a card in the middle of January.',
		sources: [
			{
				label: 'Mindbody',
				href: 'https://www.mindbodyonline.com/business/pricing',
			},
			{ label: 'PushPress', href: 'https://www.pushpress.com/pricing' },
			{
				label: 'WellnessLiving',
				href: 'https://www.wellnessliving.com/pricing/',
			},
			{
				label: 'ChallengeRunner',
				href: 'https://challengerunner.com/pricing',
			},
		],
	},
	close: {
		title: 'Find the regulars you haven’t seen',
		growth:
			'Use the same class history to plan the next schedule, find a sub or fill a canceled spot. Coaches can get just the names they need before class.',
		prompt:
			'Use our class history to find regulars who missed two usual sessions. Skip vacation holds and draft a personal check-in for each coach to review.',
		requirements:
			'Confirm the attendance window, usual class pattern, membership status, holds, canceled sessions and contact preferences. Compare each member with their own history. Give each coach only their assigned members, missed dates and last check-in. Avoid guessing why someone was absent.',
		testCase:
			'Try a twice-weekly regular, a monthly visitor, a member on hold and a canceled class. Only flag a real break in routine. Suppress duplicate outreach and drafts for anyone who opted out.',
	},
} satisfies Solution
