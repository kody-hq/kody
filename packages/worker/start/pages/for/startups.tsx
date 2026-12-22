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
const personOutline: CSSObject = {
	// Ink disappears on the dark page, so the box keeps its own color there.
	'& > svg:first-of-type': {
		color: `light-dark(${ink}, oklch(0.86 0.135 97))`,
	},
}

/** Marker outlines: four strokes that overshoot their corners a little. */
const outlines = [
	'M-1 2C28 -1 68 3 101 .5M99 -3C100 34 98.2 66 99.4 104M101 98C70 101.5 32 97 -1 99.6M.8 103C-.4 68 1.8 30 .4 -4',
	'M-.6 0C34 3 70 -1.6 100.8 2M99.6 -3C98.2 30 100.4 72 98.8 103M100.6 99.6C66 97 30 101.4 -1 98M.4 104C1.6 70 -.6 36 1 -3',
	'M-1 1.4C24 -1 74 2 101 -.4M98.8 -4C100.2 28 98.6 70 99.8 103M101 98.6C64 100.6 36 98 -.6 100.6M1 103C-.2 62 1.4 32 0 -3',
] as const

const outlineCss: CSSObject = {
	position: 'absolute',
	inset: 0,
	width: '100%',
	height: '100%',
	overflow: 'visible',
	pointerEvents: 'none',
	fill: 'none',
	stroke: 'currentColor',
	strokeWidth: 2,
	strokeLinecap: 'round',
	'& path': { vectorEffect: 'non-scaling-stroke' },
}

function Outline(props: { variant: number }) {
	return (
		<svg
			viewBox="0 0 100 100"
			preserveAspectRatio="none"
			aria-hidden="true"
			css={outlineCss}
		>
			<path pathLength="1" d={outlines[props.variant % outlines.length]} />
		</svg>
	)
}

/** Hair, drawn over the same head. */
const hair = [
	'M15 21C13 10 20 5 27 6C36 6 40 13 37 22C33 19 31 15 30 12C26 17 20 18 15 21ZM27 6C23 1 32 -1 32 6Z',
	'M14 20C12 10 18 6 26 6C35 6 39 11 38 20C36 17 35 14 33 13C27 15 20 14 17 13C16 15 15 17 14 20Z',
	'M14 34C9 18 14 5 26 5C39 5 43 19 38 34C36 29 37 20 34 14C28 14 20 15 17 14C15 21 17 29 14 34Z',
	'M15 17C13 14 15 10 18 10C18 6 23 5 25 7C28 4 33 6 33 9C37 9 39 13 37 17C32 14 21 13 15 17Z',
] as const

const faceCss: CSSObject = {
	display: 'block',
	flex: 'none',
	overflow: 'visible',
	fill: 'none',
	stroke: ink,
	strokeWidth: 2,
	strokeLinecap: 'round',
	strokeLinejoin: 'round',
	'& .hair': { fill: ink },
}

function Face(props: {
	variant: number
	size: number
	glasses?: boolean
	beard?: boolean
}) {
	return (
		<svg
			viewBox="0 0 52 52"
			width={props.size}
			height={props.size}
			aria-hidden="true"
			css={faceCss}
		>
			<path d="M4 51C5 41 13 38 21 37.5V33M48 51C47 41 39 38 31 37.5V33" />
			<path d="M16 19C15 29 19 36 26 36S37 29 36 19" />
			<path d={hair[props.variant % hair.length]} className="hair" />
			{props.beard ? (
				<path
					d="M17 26C19 30 22 28 26 28S33 30 35 26C34 33 31 37 26 37S18 33 17 26Z"
					className="hair"
				/>
			) : (
				<path d="M22.5 30C25 32 28 32 30 29.5" />
			)}
			{props.glasses ? (
				<path d="M17.5 22.5a3.5 3.3 0 1 0 7 0a3.5 3.3 0 1 0-7 0M27.5 22.5a3.5 3.3 0 1 0 7 0a3.5 3.3 0 1 0-7 0M24.5 22H27.5" />
			) : (
				<path d="M21.5 23V24M30.5 23V24" strokeWidth="3" />
			)}
		</svg>
	)
}

const founders = [
	{
		name: 'Maya',
		role: 'CEO, sales, HR, snacks',
		face: <Face variant={0} size={52} />,
		seats: [
			{ job: 'Pipeline', now: 'Followed up with 3 deals that went quiet' },
			{ job: 'Investor updates', now: 'November is drafted, needs your intro' },
			{ job: 'Collections', now: 'Invoice 214 paid after the second nudge' },
		],
	},
	{
		name: 'Theo',
		role: 'CTO, support, the Wi-Fi',
		face: <Face variant={1} size={52} glasses beard />,
		seats: [
			{ job: 'Onboarding', now: 'Fernbank’s import failed, fix is in GitHub' },
			{ job: 'Bug intake', now: '5 emails turned out to be one bug' },
			{ job: 'Release notes', now: 'Told the 2 customers who asked for it' },
		],
	},
] as const

function FounderChart() {
	return (
		<figure css={chartCss}>
			<div css={chartColumnsCss}>
				{founders.map((founder, column) => (
					<div key={founder.name}>
						<div css={founderCss}>
							<Outline variant={column} />
							{founder.face}
							<p>
								<strong>{founder.name}</strong>
								{founder.role}
							</p>
						</div>
						<ul>
							{founder.seats.map((seat, index) => (
								<li
									key={seat.job}
									css={seatCss}
									style={
										{
											'--delay': `${0.35 + index * 0.4 + column * 0.2}s`,
										} as CSSProperties
									}
								>
									<svg
										viewBox="0 0 20 100"
										preserveAspectRatio="none"
										aria-hidden="true"
										css={elbowCss}
									>
										<path
											d={
												index === founder.seats.length - 1
													? 'M3 0C4 20 2.5 38 3 56C9 58 15 55 20 57'
													: 'M3 0C4 30 2 70 3 100M3 56C9 58 15 55 20 57'
											}
										/>
									</svg>
									<div css={seatBoxCss}>
										<Outline variant={index + column + 1} />
										<strong>{seat.job}</strong>
										<span>{seat.now}</span>
									</div>
								</li>
							))}
						</ul>
					</div>
				))}
			</div>
			<figcaption css={legendCss}>
				<span>
					<i css={personSwatchCss} /> A person
				</span>
				<span>
					<i css={softwareSwatchCss} /> Software you described once
				</span>
			</figcaption>
		</figure>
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
					<Outline variant={2} />
					<Face variant={0} size={36} />
					<Face variant={1} size={36} glasses beard />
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
													>
														<Face
															variant={face + index}
															size={24}
															glasses={(face + index) % 5 === 3}
														/>
													</span>
												))}
											</div>
										</>
									)}
								</div>
								<div css={branchSeatCss}>
									<Outline variant={index} />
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

function OpenChair() {
	return (
		<svg viewBox="0 0 260 250" aria-hidden="true" css={chairCss}>
			<path
				d="M78 16C104 11 150 10 178 16C186 18 189 25 188 34C187 62 184 86 180 108C179 116 174 119 166 120C142 123 114 123 90 120C82 119 78 115 76 107C71 82 69 58 68 33C67 24 70 18 78 16Z"
				className="fill"
			/>
			<path d="M112 121C113 131 113 138 111 147M145 121C144 131 144 138 146 147" />
			<path
				d="M62 149C100 143 156 143 196 149C206 151 208 159 204 166C201 172 195 174 187 175C150 179 106 179 70 175C61 174 56 171 54 165C51 158 53 151 62 149Z"
				className="fill"
			/>
			<path d="M129 178C130 190 129 200 129 211M129 211C108 214 88 220 72 229M129 211C150 214 172 219 188 228M129 211C130 219 129 226 129 235" />
			<circle cx="70" cy="235" r="6" />
			<circle cx="190" cy="234" r="6" />
			<circle cx="129" cy="241" r="6" />
			<path d="M54 160C42 158 36 150 36 138V113M24 112C32 108 44 108 52 111M204 160C216 158 222 150 222 138V113M208 111C216 108 228 108 236 112" />
		</svg>
	)
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="startups"
				action="Fill your first seat"
				lead="Maya owes fourteen investors an update. Theo has five bug reports and one customer who can’t get started. They tell their agents how to handle each job once. Kody runs the next shift."
				visual={<FounderChart />}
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
						<OpenChair />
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
				title="Start with the job you keep putting off"
				prompt="I’m a founder at a two-person startup and I do all the selling. Go through my Gmail and Google Calendar and list every deal that’s still open: who it is, what they last said, and what I promised to send. Every weekday at 8, message me in Slack with the three that need me most and a draft reply for each. On the first of the month, pull MRR from Stripe and cash from QuickBooks and draft my investor update. Leave a gap at the top for me to write."
			/>
		</ForPage>
	)
}

const appear = keyframes({
	from: { opacity: 0, transform: 'translateX(-8px)' },
})
const drop = keyframes({ from: { clipPath: 'inset(0 0 100% 0)' } })
const pop = keyframes({ from: { opacity: 0, transform: 'scale(.3)' } })

const chartCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	paddingTop: spacing.sm,
	'& > div > div:nth-of-type(even) > div::after': { transform: 'rotate(4deg)' },
}
const chartColumnsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `clamp(${spacing.md}, 3vw, ${spacing.xl})`,
}
const markSeat = keyframes({
	from: { strokeDashoffset: 1 },
})
const founderCss: CSSObject = {
	...personOutline,
	position: 'relative',
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	padding: spacing.md,
	background: `linear-gradient(170deg, oklch(1 0 0 / .25),transparent 70%,oklch(.64 .1 85 / .1)),${person}`,
	boxShadow: '1px 3px 1px rgb(0 0 0 / .12), 0 12px 14px -10px rgb(0 0 0 / .26)',
	'&::after': {
		content: '""',
		position: 'absolute',
		top: '-.5rem',
		left: '38%',
		width: '26%',
		height: '1rem',
		transform: 'rotate(-4deg)',
		background: 'oklch(.94 .035 95 / .72)',
		borderInline: '1px dashed oklch(.7 .05 95 / .4)',
	},

	color: ink,
	lineHeight: 1.3,
	fontSize: '.92rem',
	'& strong': {
		display: 'block',
		fontFamily: 'var(--font-display)',
		fontSize: '1.35rem',
	},
	'@media (max-width: 520px)': {
		flexDirection: 'column',
		alignItems: 'start',
		gap: spacing.sm,
		minHeight: '8.5rem',
	},
}
const seatCss: CSSObject = {
	position: 'relative',
	paddingTop: spacing.lg,
	paddingLeft: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
}
const elbowCss: CSSObject = {
	position: 'absolute',
	left: 0,
	top: 0,
	width: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	height: '100%',
	fill: 'none',
	stroke: 'var(--for-accent)',
	overflow: 'visible',
	'& path': { vectorEffect: 'non-scaling-stroke', strokeWidth: 2 },
	animation: `${drop} .4s linear backwards`,
	animationDelay: 'var(--delay)',
}
const seatBoxCss: CSSObject = {
	background: 'color-mix(in oklab, var(--for-accent) 3%, var(--for-paper))',
	'& > svg path': {
		strokeDasharray: 1,
		animation: `${markSeat} .55s ease-in-out calc(var(--delay) + .2s) backwards`,
	},
	position: 'relative',
	display: 'grid',
	alignContent: 'center',
	gap: spacing.xs,
	minHeight: '5.6rem',
	boxSizing: 'border-box',
	padding: `${spacing.sm} ${spacing.md}`,
	lineHeight: 1.35,
	fontSize: '.92rem',
	color: 'var(--for-accent)',
	animation: `${appear} .45s ease-out backwards`,
	animationDelay: 'calc(var(--delay) + .3s)',
	'& strong': { fontFamily: 'var(--font-display)', fontSize: '1.1rem' },
	'& span': { color: colors.text },
	'@media (max-width: 520px)': { minHeight: '8rem', padding: spacing.sm },
}
const legendCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	fontSize: '.9rem',
	color: colors.textMuted,
	'& span': { display: 'flex', alignItems: 'center', gap: spacing.sm },
}
const personSwatchCss: CSSObject = {
	width: '1.1rem',
	height: '.8rem',
	background: person,
	border: `1.5px solid ${ink}`,
}
const softwareSwatchCss: CSSObject = {
	width: '1.1rem',
	height: '.8rem',
	border: '1.5px solid var(--for-accent)',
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
const noteCss: CSSObject = {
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
	...personOutline,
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
	width: '1.8rem',
	height: '1.8rem',
	overflow: 'hidden',
	background: person,
	animation: `${pop} .3s ease-out backwards`,
}
const branchSeatCss: CSSObject = {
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
const chairCss: CSSObject = {
	width: 'clamp(9rem, 18vw, 14rem)',
	marginTop: spacing.md,
	fill: 'none',
	stroke: 'currentColor',
	strokeWidth: 3.5,
	strokeLinecap: 'round',
	strokeLinejoin: 'round',
	'& .fill': { fill: 'light-dark(oklch(0.97 0.05 100), oklch(0.44 0.07 97))' },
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
