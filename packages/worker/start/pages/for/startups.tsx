/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { layoutMaxWidths } from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	wrapCss,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.46 0.18 262)', 'oklch(0.8 0.1 255)'],
	paper: ['oklch(0.985 0.004 250)', 'oklch(0.2 0.022 262)'],
	panel: ['oklch(0.945 0.018 255)', 'oklch(0.25 0.03 262)'],
}

/** Highlighter yellow marks people, everywhere on the page. */
const person = 'light-dark(oklch(0.91 0.155 100), oklch(0.86 0.135 97))'
const ink = 'oklch(0.24 0.045 265)'
const founders = [
	{
		name: 'Maya',
		seats: [
			{ job: 'Pipeline', now: 'Followed up with 3 deals that went quiet' },
			{ job: 'Investor updates', now: 'November is drafted, needs your intro' },
			{ job: 'Collections', now: 'Invoice 214 paid after the second nudge' },
		],
	},
	{
		name: 'Theo',
		seats: [
			{ job: 'Onboarding', now: 'Fernbank’s import failed, fix is in GitHub' },
			{ job: 'Bug intake', now: '5 emails turned out to be one bug' },
			{ job: 'Release notes', now: 'Told the 2 customers who asked for it' },
		],
	},
] as const

function NightShift() {
	const [person, setPerson] = useState<(typeof founders)[number]['name']>(
		founders[0].name,
	)
	const owner =
		founders.find((founder) => founder.name === person) ?? founders[0]
	return (
		<div css={shiftCss}>
			<div role="group" aria-label="Whose morning update?" css={founderPickCss}>
				{founders.map((founder) => (
					<Button
						variant="ghost"
						type="button"
						key={founder.name}
						aria-pressed={person === founder.name}
						onClick={() => setPerson(founder.name)}
					>
						{founder.name}
					</Button>
				))}
			</div>
			<ul aria-live="polite">
				{owner.seats.map((seat, index) => (
					<li key={seat.job} style={{ animationDelay: `${index * 0.09}s` }}>
						<strong>{seat.job}</strong>
						<p>{seat.now}</p>
					</li>
				))}
			</ul>
		</div>
	)
}

const update = [
	{
		text: (
			<p>
				<strong>Cash $1.31M, net burn $94k, 14 months of runway.</strong> Burn
				rose $11k: the annual AWS commit landed this month.
			</p>
		),
		source:
			'QuickBooks and the bank feed. It explains the jump before your lead asks.',
	},
	{
		text: (
			<p>
				<strong>MRR $41,200, up $3,650.</strong> Four new customers. Lost Quill
				&amp; Co., who never got past the data import.
			</p>
		),
		source:
			'Stripe has the number. The reason came from Quill’s last support thread.',
	},
	{
		human: true,
		text: (
			<p>
				We said no to the one-off enterprise build this month, and I’d do it
				again. Here’s what we learned about who we’re really building for…
			</p>
		),
		source: 'Yours. This is the part they invested in.',
	},
	{
		text: (
			<p>
				<strong>One ask:</strong> does anyone know Celeste Whitfield, VP Ops at
				Corvid Freight? She’s the last signature on our biggest open deal.
			</p>
		),
		source:
			'The deal that’s been sitting at “legal review” for 19 days. A name gets replies. “Any intros welcome” doesn’t.',
	},
] as const

const stages = {
	two: {
		label: 'Two of you',
		crowd: '2.4rem',
		say: '“Listen to my sales calls and keep the pipeline current. I’m never going to fill in a deal stage.”',
		after: 'Every seat below is running by the end of the week.',
		teams: [
			[
				0,
				'Hears the call, writes the next step on every deal, and drafts the follow-up in your voice.',
			],
			[
				0,
				'Turns “it’s broken again” into a GitHub issue with the account, the browser and the steps.',
			],
			[
				0,
				'Sends the kickoff note, checks the import, and texts Theo when somebody’s stuck.',
			],
			[
				0,
				'Chases late invoices, files receipts, and drafts the investor update.',
			],
		],
	},
	ten: {
		label: 'Ten',
		crowd: '4.8rem',
		say: '“Ana starts Monday. Give her every deal west of Chicago, and show her how I explain pricing.”',
		after:
			'Ana opens her laptop to a full pipeline with your notes still on it.',
		teams: [
			[
				2,
				'Splits new leads by time zone. Ana and Rafi each get a morning list, and you still see the big ones.',
			],
			[
				4,
				'Knows who owns which part of the code, so bugs land on the right person. Friday’s changelog writes itself.',
			],
			[
				1,
				'Odile runs the kickoffs now. It hands her the promises you made on the sales call.',
			],
			[
				1,
				'Sets up a new hire’s accounts and first week. Every offer letter shows what it does to runway.',
			],
		],
	},
	forty: {
		label: 'Forty',
		crowd: '8.4rem',
		say: '“Discounts over 15% come to me. Everything else, the team leads can approve in Slack.”',
		after:
			'The rule holds from the next quote on. Nobody sat through a rollout.',
		teams: [
			[
				10,
				'Forecasts by region on Monday morning, and flags the deals that have slipped two quarters running.',
			],
			[
				17,
				'Follows the on-call rotation, and tells the account owner before the customer has to ask.',
			],
			[
				6,
				'Smaller accounts set themselves up. Contracts over $30k get a plan, dates and Odile’s team.',
			],
			[
				5,
				'Each lead sees their own budget. The board pack starts from the same numbers.',
			],
		],
	},
} as const
type Stage = keyof typeof stages

const teams = [
	['Sales', 'Pipeline'],
	['Product', 'Bug intake'],
	['Customers', 'Onboarding'],
	['Back office', 'Money and paperwork'],
] as const

function StageChart() {
	const [stage, setStage] = useState<Stage>('two')
	const current = stages[stage]
	return (
		<div css={stageCss}>
			<div css={stageTopCss}>
				<div role="group" aria-label="Choose a company size" css={stagePickCss}>
					{(Object.keys(stages) as Array<Stage>).map((key) => (
						<Button
							key={key}
							size="sm"
							variant={key === stage ? 'primary' : 'secondary'}
							aria-pressed={key === stage}
							onClick={() => setStage(key)}
						>
							{stages[key].label}
						</Button>
					))}
				</div>
				<div aria-live="polite" css={stageSayCss}>
					<p>{current.say}</p>
					<p>{current.after}</p>
				</div>
			</div>
			<div css={treeCss}>
				<p css={treeRootCss}>
					<strong>Maya and Theo</strong>
				</p>
				<ul
					css={branchesCss}
					style={{ '--crowd': current.crowd } as CSSProperties}
				>
					{teams.map(([team, seat], index) => {
						const [count, does] = current.teams[index]!
						return (
							<li key={team} css={branchCss}>
								<h3>{team}</h3>
								<div css={crowdCss} key={stage}>
									{count === 0 ? (
										<p>Nobody yet. It’s covered.</p>
									) : (
										<>
											<p>
												{count} {count === 1 ? 'person' : 'people'}
											</p>
											<div aria-hidden="true">
												{Array.from({ length: count }, (_, face) => (
													<span
														key={face}
														css={tokenCss}
														style={{ animationDelay: `${face * 0.035}s` }}
													></span>
												))}
											</div>
										</>
									)}
								</div>
								<div css={branchSeatCss}>
									<strong>{seat}</strong>
									<p>{does}</p>
								</div>
							</li>
						)
					})}
				</ul>
			</div>
		</div>
	)
}

const firstDay: ReadonlyArray<{ ask: string; answer: ReactNode }> = [
	{
		ask: 'Why did Northbeam go cold in March?',
		answer:
			'Their CFO left. You told Theo you’d try again once they’d hired a new one, and they did on the 4th. The email to her is drafted.',
	},
	{
		ask: 'What does Maya say when someone asks for SSO?',
		answer:
			'“It’s on the larger plan, and here’s why.” She’s explained it on eleven calls. The two where it landed best are linked.',
	},
	{
		ask: 'Which deals are real?',
		answer:
			'Seven of the 23. Those are the ones where somebody on their side has booked the next meeting.',
	},
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="startups"
				visual={<NightShift />}
				action="Build a sales tracker"
				lead="Tell your AI agent what keeps you up at night. It can build software with Kody to track deals, triage bugs or get new customers started. Change any of it just by asking."
				layout="cinema"
				backdrop={{
					src: '/images/for/startups.webp',
					alt: 'Two founders are still working by lamplight above a city at dusk.',
					position: '86% center',
				}}
			/>

			<ForSection
				title="The investor update, minus the Sunday night"
				lead="On the first of the month, Maya opens a draft with the numbers checked and the bad news still in it. The yellow part is hers."
			>
				<div css={letterCss}>
					<p css={letterHeadCss}>
						<strong>November at Larkspur</strong>
						<span>Draft, to 14 investors</span>
					</p>
					{update.map((part) => (
						<div key={part.source} css={letterRowCss}>
							<div css={'human' in part ? letterHumanCss : undefined}>
								{part.text}
							</div>
							<p css={noteCss}>
								<svg viewBox="0 0 44 18" aria-hidden="true">
									<path d="M42 5C30 15 16 14 4 9M11 3C8 5 6 7 4 9C7 11 9 13 11 16" />
								</svg>
								{part.source}
							</p>
						</div>
					))}
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Two, ten, forty. Same software, new instructions."
				lead="You know how this usually goes: a new CRM for the first sales hire, then another when a VP arrives with a favorite. Yours gets told what’s different and carries on, history included."
			>
				<StageChart />
			</ForSection>

			<ForSection
				title="The stack you’d be migrating off by Series A"
				lead="Each of these gets bought in a hurry, for the company you were that month. Then you hire three people and someone has to run an export."
			>
				<ForLedger
					rows={[
						{
							name: 'Attio',
							price:
								'Pro: $100/mo per workspace billed annually with 1 seat, then $79/mo per seat',
							job: 'CRM that fills in from email, reporting, sequences',
							instead:
								'A pipeline with your own definition of “qualified” that updates from calls, and has no seats to count.',
						},
						{
							name: 'Visible',
							price: 'Core: $129 per month, billed annually',
							job: 'Investor updates, metrics dashboards, data rooms',
							instead:
								'An update in your format, with the awkward number explained and an ask that names a name.',
						},
						{
							name: 'Dock',
							price: 'Standard: $350 per month',
							job: 'Deal rooms and customer onboarding plans',
							instead:
								'A page per customer built from what you promised them, which notices when they stop making progress.',
						},
						{
							name: 'Zapier',
							price: 'Team: from $69/month, billed annually',
							job: 'The glue between everything else',
							instead:
								'Software that can read an odd case and decide what to do, instead of dropping it because a field got renamed.',
						},
					]}
					keep={[
						'QuickBooks',
						'Stripe',
						'Gusto',
						'Google Workspace',
						'Slack',
						'GitHub',
						'Your cap table',
					]}
					keepNote="Diligence will ask for these, so they stay the source of truth. Kody works through them, and when your fractional CFO logs in, the books look like books."
					sources={[
						{ label: 'Attio', href: 'https://attio.com/pricing' },
						{ label: 'Visible', href: 'https://visible.vc/pricing' },
						{ label: 'Dock', href: 'https://www.dock.us/pricing' },
						{ label: 'Zapier', href: 'https://zapier.com/pricing' },
					]}
				/>
			</ForSection>

			<section css={hireBandCss}>
				<div css={[wrapCss, hireCss]}>
					<div css={hireCopyCss}>
						<h2>When you do hire, they skip the archaeology</h2>
						<p>
							Your first rep usually spends a month digging through the
							founder’s head. All of it was written down while you were selling,
							so Ana can just ask.
						</p>
					</div>
					<dl css={askListCss}>
						{firstDay.map((item) => (
							<div key={item.ask}>
								<dt>{item.ask}</dt>
								<dd>{item.answer}</dd>
							</div>
						))}
					</dl>
				</div>
			</section>

			<ForClose
				slug="startups"
				title="Start with the deals in your inbox"
				growth="As the team grows, ask your agent to turn those same deals into a forecast, a customer onboarding plan and the first draft of your investor update."
				prompt="Build a sales tracker from my recent emails and calendar. Show the next step for each deal and remind me on Friday if I owe anyone a reply."
				requirements="Confirm the inbox, calendar, date range, sales stages and Friday reminder time. Link each deal to the conversations behind it. Track company, contact, owner, stage, last touch, next action and due date. Separate commitments I made from replies I’m waiting for."
				testCase="Try two threads for one deal, two separate deals at one company and a meeting that was rescheduled. Show a deduplicated Friday list of only the follow-ups I owe, with missing dates clearly marked."
			/>
		</ForPage>
	)
}

const pop = keyframes({ from: { opacity: 0, transform: 'scale(.3)' } })
const deliver = keyframes({
	from: { opacity: 0, transform: 'translateY(6px)' },
})
const shiftCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'auto 1fr',
	gap: spacing.lg,
	alignItems: 'center',
	background: 'linear-gradient(115deg,#162635a8,#0a141cc9)',
	backdropFilter: 'blur(20px)',
	border: '1px solid #d3e4ff38',
	borderRadius: '.85rem',
	padding: spacing.lg,
	boxShadow: '0 14px 36px #0003, inset 0 1px 0 #ffffff0d',
	'& ul': {
		display: 'grid',
		gridTemplateColumns: 'repeat(3,minmax(0,1fr))',
		gap: spacing.lg,
	},
	'& li': {
		paddingLeft: spacing.lg,
		borderLeft: '1px solid #fff3',
		lineHeight: 1.4,
		animation: `${deliver} .38s ease-out backwards`,
	},
	'& strong': {
		display: 'block',
		fontWeight: 600,
		fontSize: '.87rem',
		color: '#ffcd80',
		marginBottom: spacing.xs,
	},
	'@media (max-width: 900px)': {
		gridTemplateColumns: 'minmax(0,1fr)',
		'& ul': { gridTemplateColumns: 'minmax(0,1fr)', gap: spacing.md },
		'& li': { borderLeft: 0, paddingLeft: 0 },
	},
}
const founderPickCss: CSSObject = {
	display: 'flex',
	gap: spacing.xs,
	alignSelf: 'center',
	flexDirection: 'column',
	'& button[data-button]': {
		background: 'none',
		color: 'inherit',
		border: 0,
		cursor: 'pointer',
		padding: `${spacing.sm} ${spacing.lg}`,
		font: 'inherit',
		fontWeight: 600,
		borderRadius: '.5rem',
		transition: 'background .15s',
	},
	'& button[data-button]:hover': { background: '#ffffff1f' },
	'& button[data-button][aria-pressed=true]': {
		color: '#111b28',
		background: '#ffe0a6',
	},
	'@media (max-width:900px)': { flexDirection: 'row' },
}
const letterCss: CSSObject = {
	display: 'grid',
	maxWidth: layoutMaxWidths.content,
}
const letterRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)',
	columnGap: spacing.xl,
	alignItems: 'center',
	'& > div': {
		alignSelf: 'stretch',
		padding: `${spacing.md} clamp(${spacing.md}, 4vw, ${spacing['2xl']})`,
		background: colors.surface,
		fontSize: '1.12rem',
	},
	'&:last-of-type > div': { paddingBottom: spacing['2xl'] },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'&:last-of-type > div': { paddingBottom: spacing.md },
	},
}
const letterHeadCss: CSSObject = {
	width: `calc((100% - ${spacing.xl}) * .6)`,
	boxSizing: 'border-box',
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'baseline',
	justifyContent: 'space-between',
	gap: `${spacing.xs} ${spacing.md}`,
	padding: `${spacing.xl} clamp(${spacing.md}, 4vw, ${spacing['2xl']}) ${spacing.md}`,
	background: colors.surface,
	'& strong': { fontFamily: 'var(--font-display)', fontSize: '1.5rem' },
	'& span': { color: colors.textMuted, fontSize: '.92rem' },
	'@media (max-width: 760px)': { width: '100%' },
}
const letterHumanCss: CSSObject = {
	'& p': {
		margin: `0 calc(${spacing.md} * -1)`,
		padding: spacing.md,
		background: person,
		color: ink,
	},
}
const pencil = keyframes({ from: { opacity: 0.25, translate: '2rem 0' } })
const noteCss: CSSObject = {
	'@supports (animation-timeline: view())': {
		animation: `${pencil} linear both`,
		animationTimeline: 'view()',
		animationRange: 'entry 0% cover 30%',
	},

	display: 'grid',
	gridTemplateColumns: '2.6rem minmax(0, 1fr)',
	gap: spacing.md,
	alignItems: 'start',
	paddingBlock: spacing.md,
	color: 'var(--for-accent)',
	lineHeight: 1.45,
	'& svg': {
		width: '100%',
		marginTop: spacing.xs,
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 2,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'@media (max-width: 760px)': {
		paddingInline: spacing.md,
		'& svg': { transform: 'rotate(70deg)', width: '1.9rem' },
	},
}

const stageCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
}
const stageTopCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	justifyItems: 'start',
}
const stagePickCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const stageSayCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	maxWidth: '50rem',
	'& p:first-of-type': {
		fontSize: 'clamp(1.2rem, 2.2vw, 1.6rem)',
		lineHeight: 1.35,
		color: 'var(--for-accent)',
	},
	'@media (max-width: 760px)': { minHeight: '12rem', alignContent: 'start' },
}
const treeCss: CSSObject = { display: 'grid', justifyItems: 'center' }
const treeRootCss: CSSObject = {
	borderRadius: '.35rem',
	position: 'relative',
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	padding: `${spacing.sm} ${spacing.lg}`,
	background: person,
	color: ink,
	'& strong': { fontFamily: 'var(--font-display)', fontSize: '1.15rem' },
	'@media (max-width: 860px)': { justifySelf: 'start' },
}
const lineOf = '2px solid var(--for-accent)'
const branchesCss: CSSObject = {
	position: 'relative',
	width: '100%',
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	paddingTop: spacing.xl,
	// Trunk from the founders down to the crossbar.
	'&::before': {
		content: '""',
		position: 'absolute',
		top: 0,
		left: '50%',
		height: spacing.xl,
		borderLeft: lineOf,
	},
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		paddingTop: 0,
		'&::before': { display: 'none' },
	},
}
const branchCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gridTemplateRows: 'auto var(--crowd) 1fr',
	gap: spacing.sm,
	paddingTop: spacing.xl,
	paddingInline: spacing.md,
	'& h3': { fontSize: '1.3rem', fontWeight: 650, textAlign: 'center' },
	'&::before': {
		content: '""',
		position: 'absolute',
		top: 0,
		left: 0,
		right: 0,
		borderTop: lineOf,
	},
	'&:first-of-type::before': { left: '50%' },
	'&:last-of-type::before': { right: '50%' },
	'&::after': {
		content: '""',
		position: 'absolute',
		top: 0,
		left: '50%',
		height: spacing.lg,
		borderLeft: lineOf,
	},
	'@media (max-width: 860px)': {
		gridTemplateRows: 'auto',
		paddingInline: `${spacing.xl} 0`,
		'& h3': { textAlign: 'left' },
		'&::before, &:first-of-type::before, &:last-of-type::before': {
			left: spacing.sm,
			right: 'auto',
			height: '100%',
			borderTop: 0,
			borderLeft: lineOf,
		},
		'&:last-of-type::before': { height: '3.1rem' },
		'&::after': {
			top: '3.1rem',
			left: spacing.sm,
			width: spacing.md,
			height: 0,
			borderLeft: 0,
			borderTop: lineOf,
		},
	},
}
const crowdCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.sm,
	fontSize: '.95rem',
	color: colors.textMuted,
	textAlign: 'center',
	'& > div': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'center',
		gap: spacing.xs,
	},
	'@media (max-width: 860px)': {
		textAlign: 'left',
		paddingBottom: spacing.sm,
		'& > div': { justifyContent: 'start' },
	},
}
const tokenCss: CSSObject = {
	display: 'grid',
	placeItems: 'end center',
	width: '1rem',
	height: '1rem',
	borderRadius: '50%',
	boxShadow: 'inset 0 -2px 3px #0003',
	overflow: 'hidden',
	background: person,
	animation: `${pop} .3s ease-out backwards`,
}
const branchSeatCss: CSSObject = {
	borderTop: lineOf,
	position: 'relative',
	padding: spacing.md,
	color: 'var(--for-accent)',
	background: 'var(--for-paper)',
	lineHeight: 1.45,
	'& strong': { fontFamily: 'var(--font-display)', fontSize: '1.1rem' },
	'& p': { marginTop: spacing.xs, color: colors.text, fontSize: '.98rem' },
}

const hireBandCss: CSSObject = {
	background: 'light-dark(oklch(0.91 0.155 100), oklch(0.33 0.055 97))',
	color: `light-dark(${ink}, oklch(0.96 0.03 98))`,
}
const hireCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.15fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const hireCopyCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', maxWidth: '30rem' },
}
const askListCss: CSSObject = {
	display: 'grid',
	alignContent: 'center',
	gap: spacing['2xl'],
	'& > div': { display: 'grid', gap: spacing.sm },
	'& dt': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.4rem, 2.6vw, 2rem)',
		fontWeight: 650,
		lineHeight: 1.15,
		letterSpacing: '-0.02em',
	},
	'& dd': { fontSize: '1.08rem', maxWidth: '34rem' },
}
