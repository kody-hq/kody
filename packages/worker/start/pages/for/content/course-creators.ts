import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Describe the course you want to teach. Your AI agent can build it with Kody. When nine students stall on the same pattern, say “Split lesson four and let them submit a sketch first.”',
	ledger: {
		rows: [
			{
				name: 'Teachable',
				price: 'Starter: $39/mo billed monthly, plus a 7.5% transaction fee',
				job: 'Course hosting, checkout, student progress',
				instead:
					'Lesson pages on your own site, paid through your own Stripe, that remember where each student paused.',
			},
			{
				name: 'Kajabi',
				price: 'Growth: $249/mo, or $199/mo billed annually',
				job: 'Live cohort courses, emails, funnels',
				instead:
					'A cohort schedule you change by saying so, with launch emails that know who already bought.',
			},
			{
				name: 'Circle',
				price: 'Business: $199/mo, based on annual billing',
				job: 'Student community, live sessions, workflows',
				instead:
					'Homework threads and call questions gathered from wherever your students already talk.',
			},
			{
				name: 'Deadline Funnel',
				price: 'Create: $99/mo billed monthly',
				job: 'Enrollment deadlines and evergreen offers',
				instead:
					'Doors that close when you said they would, for each person, on the page and in the email.',
			},
			{
				name: 'Accredible',
				price: 'Launch: starts at $45/mo on a 12-month term, billed monthly',
				job: 'Certificates and badges',
				instead:
					'A certificate showing the skirt they made, issued when the last homework is approved.',
			},
		],
		keep: ['Stripe', 'Zoom', 'Vimeo', 'Google Calendar', 'Your email list'],
		keepNote:
			'Payments, calls, video files and your list stay put. Kody works through them, so a student halfway through the course sees the same call link and the same receipt.',
		sources: [
			{ label: 'Teachable', href: 'https://www.teachable.com/pricing' },
			{ label: 'Kajabi', href: 'https://www.kajabi.com/pricing' },
			{ label: 'Circle', href: 'https://circle.so/pricing' },
			{
				label: 'Deadline Funnel',
				href: 'https://www.deadlinefunnel.com/pricing',
			},
			{ label: 'Accredible', href: 'https://www.accredible.com/pricing' },
		],
	},
	close: {
		title: 'Start with one tricky lesson',
		growth:
			'Build out the rest as you teach. A student’s first sketch could decide which exercise comes next, who gets invited to office hours and what you cover on Friday.',
		prompt:
			'Show me where students stopped in my last class. Build a shorter path through that lesson with a place to upload a first attempt. Let me try it as a student.',
		requirements:
			'Ask which cohort and lesson to use, what counts as completion and which skill the assignment tests. Compare starts, submissions and completions by step. Keep individual records private. Preserve the learning goal and existing progress when you split the lesson.',
		testCase:
			'Preview a student who stopped before the first submission and one who already finished. Show where each resumes, how a draft upload works and who can see it. Don’t change enrollment or grades.',
	},
} satisfies Solution
