/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
import { layoutMaxWidths } from '#universal/styles/style-primitives.ts'
import { Button } from '../../components/button.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.47 0.17 12)', 'oklch(0.79 0.13 12)'],
	paper: ['oklch(0.982 0.006 340)', 'oklch(0.195 0.022 330)'],
	panel: ['oklch(0.945 0.016 345)', 'oklch(0.24 0.028 330)'],
}

/** Who holds the floor, and for how many bars. `key` is the remark that matters. */
type Turn = readonly [speaker: 'you' | 'buyer' | 'key', bars: number]

/** One recorded call, cut where the buyer said something worth acting on. */
const call: ReadonlyArray<{
	time: string
	heard: string
	became: string
	detail: string
	turns: ReadonlyArray<Turn>
}> = [
	{
		time: '00:00',
		heard: 'Weather. Kids. More weather.',
		became: 'Nothing',
		detail: 'It knows small talk.',
		turns: [
			['you', 8],
			['buyer', 7],
			['you', 5],
			['buyer', 6],
		],
	},
	{
		time: '04:10',
		heard: '“April 10 is the first day we can sign.”',
		became: 'Close date moves to April 10',
		detail: 'It was March 27, because March 27 was a Friday.',
		turns: [
			['key', 13],
			['you', 11],
			['buyer', 8],
			['you', 12],
		],
	},
	{
		time: '11:32',
		heard: '“I can sign up to forty. Past that, it’s Martin.”',
		became: 'Two proposals drafted',
		detail:
			'$38,000 for the night shift alone. $48,000 with a page for Martin.',
		turns: [
			['key', 15],
			['you', 17],
			['buyer', 12],
		],
	},
	{
		time: '19:05',
		heard: '“Rukmini checks security before Martin signs.”',
		became: 'Rukmini joins the deal',
		detail: 'Your last set of security answers is ready for her.',
		turns: [
			['key', 12],
			['you', 9],
			['buyer', 12],
			['you', 7],
		],
	},
	{
		time: '31:48',
		heard: '“Get it to me Thursday and I’ll walk it in Friday.”',
		became: 'Thursday, noon',
		detail:
			'The draft is in front of you Wednesday, while you can still fix it.',
		turns: [
			['key', 16],
			['you', 13],
			['buyer', 7],
			['you', 10],
		],
	},
]

type Bar = { up: number; down: number; hot: boolean; order: number }

/** Speech-shaped bars from a fixed seed, so server and client always agree. */
function drawCall() {
	let seed = 41
	let order = 0
	const next = () => (seed = (seed * 1103 + 12345) % 65536) / 65536
	return call.map((stretch) =>
		stretch.turns.flatMap(([speaker, length]) =>
			Array.from({ length }, (_, i): Bar => {
				const edge = Math.min(1, (i + 1) / 3, (length - i) / 3)
				const pause = i % 5 === 4 ? 0.35 : 1
				const loud = Math.round((22 + next() * 46) * edge * pause) + 3
				const quiet = 2 + Math.round(next() * 2)
				const mine = speaker === 'you'
				return {
					up: mine ? loud : quiet,
					down: mine ? quiet : loud,
					hot: speaker === 'key',
					order: order++,
				}
			}),
		),
	)
}
const callBars = drawCall()

function CallRecording() {
	return (
		<figure css={recordingCss}>
			<figcaption css={captionCss}>
				<span>Tidewell Freight, second call, 34 minutes</span>
				<span className="you">You</span>
				<span className="buyer">Thea, director of operations</span>
			</figcaption>
			<ol css={callCss}>
				{call.map((stretch, index) => {
					const bars = callBars[index] ?? []
					const delay = `${(bars[0]?.order ?? 0) * 11 + 120}ms`
					return (
						<li
							key={stretch.time}
							css={[stretchCss, index === 0 ? smallTalkCss : undefined]}
							style={{ '--delay': delay } as CSSProperties}
						>
							<div css={heardCss}>
								<span>{stretch.time}</span>
								<p>{stretch.heard}</p>
							</div>
							<div css={waveCss} aria-hidden="true">
								{bars.map((bar) => (
									<i
										key={bar.order}
										data-hot={bar.hot || undefined}
										data-buyer={bar.down > bar.up || undefined}
										style={
											{
												'--size': String(bar.up + bar.down),
												'--shift': String((bar.down - bar.up) / 2),
												'--order': String(bar.order),
											} as CSSProperties
										}
									/>
								))}
							</div>
							<div css={becameCss}>
								<h2>{stretch.became}</h2>
								<p>{stretch.detail}</p>
							</div>
						</li>
					)
				})}
			</ol>
		</figure>
	)
}

const record = [
	{
		field: 'Close date',
		value: 'April 10',
		from: 'Moved from March 27, 04:10',
	},
	{
		field: 'Competition',
		value: 'A spreadsheet the night shift hates',
		from: 'Thea, 08:40',
	},
	{
		field: 'Economic buyer',
		value: 'Martin, for anything over $40,000',
		from: 'Thea, 11:32',
	},
	{
		field: 'Decision process',
		value: 'Rukmini reviews security, then Martin signs',
		from: 'Thea, 19:05',
	},
	{
		field: 'Next step',
		value: 'Proposal to Thea, Thursday at noon',
		from: 'You promised, 31:48',
	},
] as const

const quietDays = [
	{
		day: 'Day 3',
		at: 27,
		title: 'Rukmini asks for one more security answer',
		body: 'So somebody over there is still working on it. The deal stays open.',
	},
	{
		day: 'Day 6',
		at: 53,
		title: 'Thea’s out-of-office comes back',
		body: 'She’s away until Monday. Your “just bumping this” gets held, so it doesn’t sit under 200 other emails.',
	},
	{
		day: 'Day 9',
		at: 79,
		title: 'Tidewell posts a job for a night dispatcher',
		body: 'That’s the shift she complained about at 08:40. Now you have a reason to write.',
	},
] as const

/** Eleven silent days: the end of the call, three small signs, a reply due. */
const quietLine =
	'M0 60L10 60 16 22 24 96 32 12 40 104 48 30 56 84 64 48 72 66 80 60H262L267 48 273 71 278 60H522L527 45 533 74 538 60H781L786 38 794 82 800 60H1000'

const lanes = ['Commit', 'Best case', 'Next quarter'] as const
type Lane = (typeof lanes)[number]
type View = 'friday' | 'calls'

const deals: ReadonlyArray<{
	name: string
	amount: number
	friday: Lane
	calls: Lane
	shade: number
	why: string
}> = [
	{
		name: 'Brightwater',
		amount: 62,
		friday: 'Commit',
		calls: 'Commit',
		shade: 0,
		why: 'Legal sent redlines back Thursday. Two are left, and both are ones you’ve accepted before.',
	},
	{
		name: 'Kestrel',
		amount: 54,
		friday: 'Commit',
		calls: 'Best case',
		shade: 1,
		why: 'Five calls, one contact. Nobody on your side has met the person who signs.',
	},
	{
		name: 'Tidewell',
		amount: 48,
		friday: 'Commit',
		calls: 'Next quarter',
		shade: 2,
		why: 'Thea said it out loud at 04:10. They can’t sign until April.',
	},
	{
		name: 'Osei Marsh',
		amount: 36,
		friday: 'Best case',
		calls: 'Commit',
		shade: 3,
		why: 'You were being modest. Their CFO asked for the order form.',
	},
	{
		name: 'Larkfield',
		amount: 28,
		friday: 'Best case',
		calls: 'Best case',
		shade: 4,
		why: 'The board votes on the 24th. It’s real, and it’s a coin toss.',
	},
]

function Forecast() {
	const [view, setView] = useState<View>('calls')
	return (
		<div css={forecastCss}>
			<div css={forecastChartCss}>
				<div role="group" aria-label="Choose a forecast" css={toggleCss}>
					<Button
						size="sm"
						variant={view === 'friday' ? 'primary' : 'secondary'}
						aria-pressed={view === 'friday'}
						onClick={() => setView('friday')}
					>
						Friday’s gut feel
					</Button>
					<Button
						size="sm"
						variant={view === 'calls' ? 'primary' : 'secondary'}
						aria-pressed={view === 'calls'}
						onClick={() => setView('calls')}
					>
						What buyers said
					</Button>
				</div>
				<div css={lanesCss} aria-live="polite">
					{lanes.map((lane) => {
						const stack = deals.filter((deal) => deal[view] === lane)
						const total = stack.reduce((sum, deal) => sum + deal.amount, 0)
						return (
							<section key={lane} css={laneCss}>
								<ul css={stackCss}>
									{stack.map((deal) => (
										<li
											key={deal.name}
											css={blockCss}
											data-shade={deal.shade}
											style={
												{ '--amount': String(deal.amount) } as CSSProperties
											}
										>
											<span>{deal.name}</span>
											<span>${deal.amount}k</span>
										</li>
									))}
								</ul>
								<h3>{lane}</h3>
								<p>{total ? `$${total}k` : '$0'}</p>
							</section>
						)
					})}
				</div>
			</div>
			<dl css={whyCss}>
				{deals.map((deal) => (
					<div key={deal.name}>
						<dt>{deal.name}</dt>
						<dd>
							<span>
								{deal.friday === deal.calls
									? `Stays in ${deal.calls.toLowerCase()}`
									: `${deal.friday} to ${deal.calls.toLowerCase()}`}
							</span>
							{deal.why}
						</dd>
					</div>
				))}
			</dl>
		</div>
	)
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="sales"
				layout="panorama"
				action="Build a sales assistant"
				lead="“Fill in Salesforce from my calls.” Your AI agent can build that with Kody. Then go further. “If the quote exceeds their signing limit, draft a smaller option too.”"
				visual={<CallRecording />}
			/>

			<ForSection
				tone="panel"
				title="At 6 p.m. everybody writes “good call”"
				lead="You had five conversations today and the CRM wants eleven fields for each. So the details that win the deal stay in your head until Friday, when half of them are gone."
			>
				<div css={recordLayoutCss}>
					<div css={memoryCss}>
						<div css={stickyCss}>
							<p>Good call w/ Thea. Interested. F/u next wk.</p>
						</div>
						<p>
							That note helps nobody, including you. When the record writes
							itself from what was said, each answer carries the minute it came
							from, and a blank means nobody asked.
						</p>
						<p>
							The blanks are useful. They turn into the first question on your
							next call, and they reach your phone ten minutes before it starts.
						</p>
					</div>
					<dl css={recordCss}>
						{record.map((row) => (
							<div key={row.field}>
								<dt>{row.field}</dt>
								<dd>
									<b>{row.value}</b>
									<span>{row.from}</span>
								</dd>
							</div>
						))}
						<div className="blank">
							<dt>Paper process</dt>
							<dd>
								<b>Nobody’s said yet</b>
								<span>Ask Thea who redlines their contracts</span>
							</dd>
						</div>
					</dl>
				</div>
			</ForSection>

			<ForSection
				title="Then Thea goes quiet for eleven days"
				lead="Two follow-ups, nothing back. Before you send a third, your agent spots a reason Thea might actually want to hear from you."
			>
				<div css={quietCss}>
					<div css={quietChartCss}>
						<svg
							viewBox="0 0 1000 116"
							preserveAspectRatio="none"
							aria-hidden="true"
						>
							<path d={quietLine} />
						</svg>
						{quietDays.map((sign) => (
							<span
								key={sign.day}
								aria-hidden="true"
								style={{ left: `${sign.at}%` }}
							>
								{sign.day}
							</span>
						))}
					</div>
					<div css={quietBodyCss}>
						<ol css={signsCss}>
							{quietDays.map((sign) => (
								<li key={sign.day}>
									<span>{sign.day}</span>
									<h3>{sign.title}</h3>
									<p>{sign.body}</p>
								</li>
							))}
						</ol>
						<div css={draftCss}>
							<p className="to">
								To Thea, Monday 9:20
								<br />
								<b>Night dispatch</b>
							</p>
							<p>Welcome back.</p>
							<p>
								I saw you’re hiring a night dispatcher. That’s the shift you
								told me runs on a spreadsheet, and it’s the one the $38,000
								version starts with. Rukmini has her last answer.
							</p>
							<p>Want ten minutes together before you take it to Martin?</p>
							<p className="status">Written on day 9. Waiting for your OK.</p>
						</div>
					</div>
					<p css={deadCss}>
						Some deals are just dead. Those get closed out with the reason in
						the buyer’s own words, and a date to try again, so they stop padding
						your pipeline.
					</p>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Monday’s number, with receipts"
				lead="Your manager asks how you feel about Kestrel. Feelings are how it got into commit. Put the calls and the emails next to the number and the meeting can be about how to win it."
			>
				<Forecast />
			</ForSection>

			<ForSection
				title="Every tool on top of the CRM exists because of the CRM"
				lead="One records the call, one makes the fields bearable, one sends the follow-up, and each bills by the seat. Tell your agent how your team sells, whether that’s MEDDICC or a whiteboard, and have the layer in between built to match."
			>
				<ForLedger
					rows={[
						{
							name: 'Gong',
							price: 'Priced per user, plus a platform fee based on users',
							job: 'Call recording, coaching, deal and forecast reviews',
							instead:
								'A deal review built on the questions your manager really asks, with the minute the buyer answered each one.',
						},
						{
							name: 'Avoma',
							price:
								'Startup: $19 per recorder seat per month, billed annually. Revenue Intelligence adds $29 per seat',
							job: 'Meeting notes, CRM updates, deal risk alerts',
							instead:
								'Notes in your team’s own shorthand, filed under your own fields, including the odd ones finance insisted on.',
						},
						{
							name: 'Scratchpad',
							price:
								'$20 a user per month billed monthly, or $16 billed annually',
							job: 'Editing Salesforce faster than Salesforce lets you',
							instead:
								'Text “Kestrel slipped two weeks, their legal is swamped.” The date, the reason and the next step change.',
						},
						{
							name: 'Mixmax',
							price:
								'$29 per user per month for 100 recipients, billed yearly before tax',
							job: 'Email sequences, tracking and scheduling from Gmail',
							instead:
								'Follow-ups that quote the last conversation and stop the second somebody replies or goes on leave.',
						},
					]}
					keep={[
						'Salesforce or HubSpot',
						'Gmail or Outlook',
						'Your calendar',
						'Zoom',
						'Slack',
						'DocuSign',
					]}
					keepNote="The CRM is still the record, and RevOps keeps its reports and its rules. You talk, email and sign contracts the way you do now, and the record keeps up."
					sources={[
						{ label: 'Gong', href: 'https://www.gong.io/pricing' },
						{ label: 'Avoma', href: 'https://www.avoma.com/pricing' },
						{ label: 'Scratchpad', href: 'https://www.scratchpad.com/pricing' },
						{ label: 'Mixmax', href: 'https://www.mixmax.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="sales"
				title="Start with the call you just finished"
				growth="Tell your agent how you follow a deal from first call to signature. Your notes can drive proposals, reminders and the weekly forecast without another round of data entry."
				prompt="Turn this transcript into a Salesforce update and a follow-up email. Include the buyer’s signing limit and who approves a bigger deal. Let me review both drafts."
				requirements="Confirm the Salesforce account, opportunity, required fields, currency and quote rules. Cite transcript timestamps for budget, signing authority, next steps and dates. Show proposed field changes beside current values. Leave unsupported fields unchanged and keep internal notes out of the email."
				testCase="Try a quote above the buyer’s stated limit. Show what needs a second approver and draft an option within the limit only if our price rules allow it. Don’t guess the approver, update Salesforce or send the email."
			/>
		</ForPage>
	)
}

const narrowCall = '@media (max-width: 1000px)'
const narrow = '@media (max-width: 860px)'

const speak = keyframes({
	from: { opacity: 0, scale: '0.05' },
	'65%': { scale: '1.08' },
})
const listen = keyframes({
	from: { opacity: 0 },
	'15%, 60%': { opacity: 1 },
	to: { opacity: 0 },
})
const land = keyframes({ from: { opacity: 0, translate: '0 8px' } })
const drop = keyframes({ from: { opacity: 0, translate: '0 -18px' } })

const recordingCss: CSSObject = {
	padding: `clamp(${spacing.lg},4vw,calc(${spacing.xl} * 2)) max(${spacing.lg},calc((100vw - ${layoutMaxWidths.extended}) / 2))`,
	background:
		'radial-gradient(ellipse 65% 55% at 52% 50%,color-mix(in oklab,var(--for-accent) 9%,transparent),transparent), var(--for-paper)',

	'--you': 'light-dark(oklch(0.62 0.03 320), oklch(0.6 0.035 325))',
	'--buyer': 'light-dark(oklch(0.74 0.09 12), oklch(0.53 0.1 12))',
	display: 'grid',
	gap: spacing.xl,
}
const captionCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	paddingBottom: spacing.md,
	borderBottom: '1px solid var(--for-line)',
	fontSize: '.95rem',
	color: colors.textMuted,
	'& span:first-of-type': {
		marginRight: 'auto',
		fontWeight: 650,
		color: colors.text,
	},
	'& .you::before, & .buyer::before': {
		content: '""',
		display: 'inline-block',
		width: '.3rem',
		height: '.9rem',
		marginRight: spacing.sm,
		verticalAlign: '-.1rem',
		background: 'var(--you)',
	},
	'& .buyer::before': { background: 'var(--for-accent)' },
}
const callCss: CSSObject = {
	display: 'grid',
	// Column widths follow each stretch's bar count, so the wave reads as one.
	gridTemplateColumns: '26fr 44fr 44fr 40fr 46fr',
	gridTemplateRows: 'auto auto auto',
	rowGap: spacing.md,
	[narrowCall]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gridTemplateRows: 'none',
		rowGap: 0,
	},
}
const stretchCss: CSSObject = {
	'@media(hover:hover)': {
		'&:hover i': { scale: '1 1.16' },
		'&:hover div:first-of-type span': { color: 'var(--for-accent)' },
	},

	display: 'grid',
	gridRow: 'span 3',
	gridTemplateRows: 'subgrid',
	minWidth: 0,
	[narrowCall]: {
		gridRow: 'auto',
		gridTemplateColumns: '9rem minmax(0, 1fr)',
		gridTemplateRows: 'auto 1fr',
		columnGap: spacing.md,
		rowGap: spacing.sm,
	},
}
const smallTalkCss: CSSObject = {
	'& div > p, & div > h2': { color: colors.textMuted, fontWeight: 450 },
}
const heardCss: CSSObject = {
	alignSelf: 'end',
	display: 'grid',
	gap: spacing.xs,
	paddingRight: spacing.lg,
	animation: `${land} .5s ease-out var(--delay) backwards`,
	'& span': {
		fontSize: '.88rem',
		fontVariantNumeric: 'tabular-nums',
		color: colors.textMuted,
	},
	'& p': { fontSize: '1.08rem', lineHeight: 1.35, fontWeight: 550 },
	[narrowCall]: { gridColumn: 2, paddingTop: spacing.md, paddingRight: 0 },
}
const waveCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	height: 232,
	position: 'relative',
	background:
		'linear-gradient(var(--for-line),var(--for-line)) center / 100% 1px no-repeat',
	'&::after': {
		content: '""',
		position: 'absolute',
		inset: 0,
		borderLeft: '2px solid var(--for-accent)',
		opacity: 0,
		background:
			'linear-gradient(to right, color-mix(in oklab, var(--for-accent) 8%, transparent), transparent 80%)',
		animation: `${listen} .85s ease-in-out var(--delay) backwards`,
	},
	'& i': {
		flex: '1 1 0',
		transition: 'scale .22s ease-out',
		marginInline: '1px',
		height: 'calc(var(--size) * 1.45px)',
		translate: '0 calc(var(--shift) * 1.45px)',
		borderRadius: 2,
		background: 'var(--you)',
		animation: `${speak} .4s ease-out calc(var(--order) * 11ms) backwards`,
	},
	'& i[data-buyer]': { background: 'var(--buyer)' },
	'& i[data-hot]': { background: 'var(--for-accent)' },
	// On narrow screens the recording runs down the page beside the remarks.
	[narrowCall]: {
		gridColumn: 1,
		gridRow: '1 / span 2',
		flexDirection: 'column',
		backgroundSize: '1px 100%',
		'&::after': {
			borderLeft: 0,
			borderTop: '2px solid var(--for-accent)',
			background: 'none',
		},
		height: 'auto',
		'& i': {
			marginInline: 0,
			marginBlock: '1px',
			minHeight: 2,
			height: 'auto',
			width: 'calc(var(--size) * 1px)',
			translate: 'calc(var(--shift) * 1px) 0',
		},
	},
}
const becameCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.xs,
	paddingRight: spacing.lg,
	animation: `${land} .5s ease-out calc(var(--delay) + .35s) backwards`,
	'& h2': {
		fontSize: '1.15rem',
		fontWeight: 680,
		lineHeight: 1.25,
		color: 'var(--for-accent)',
	},
	'& p': { fontSize: '.95rem', lineHeight: 1.45, color: colors.textMuted },
	[narrowCall]: { gridColumn: 2, paddingRight: 0, paddingBottom: spacing.xl },
}

const recordLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .8fr) minmax(0, 1.2fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const memoryCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	justifyItems: 'start',
}
const stickyCss: CSSObject = {
	maxWidth: '17rem',
	marginBottom: spacing.sm,
	padding: `${spacing.xl} ${spacing.lg}`,
	rotate: '-2.5deg',
	background: 'oklch(0.91 0.11 95)',
	color: 'oklch(0.3 0.04 60)',
	boxShadow: '0 16px 24px -18px rgb(0 0 0 / .5)',
	'& p': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.45rem',
		fontWeight: 500,
		lineHeight: 1.3,
	},
}
const recordCss: CSSObject = {
	borderTop: '2px solid var(--color-text)',
	'& > div': {
		display: 'grid',
		gridTemplateColumns: '9.5rem minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.lg}`,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
		'@media (max-width: 520px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': { color: colors.textMuted },
	'& dd': { display: 'grid' },
	'& b': { fontSize: '1.12rem', fontWeight: 620, lineHeight: 1.35 },
	'& span': {
		fontSize: '.92rem',
		fontVariantNumeric: 'tabular-nums',
		color: colors.textMuted,
	},
	'& .blank': { borderBottom: '2px dashed var(--for-accent)' },
	'& .blank b, & .blank span': { color: 'var(--for-accent)' },
}

const quietCss: CSSObject = { display: 'grid', gap: spacing.xl }
const quietChartCss: CSSObject = {
	position: 'relative',
	paddingBottom: spacing.xl,
	'& svg': {
		display: 'block',
		width: '100%',
		height: 'clamp(84px, 12vw, 132px)',
		overflow: 'visible',
	},
	'& path': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 3,
		strokeLinejoin: 'round',
		vectorEffect: 'non-scaling-stroke',
	},
	'& > span': {
		position: 'absolute',
		bottom: 0,
		translate: '-50% 0',
		fontSize: '.92rem',
		fontWeight: 600,
		whiteSpace: 'nowrap',
	},
}
const quietBodyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const signsCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4rem minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.md}`,
		'& > p': { gridColumn: 2, color: colors.textMuted },
	},
	'& span': {
		fontWeight: 600,
		lineHeight: '1.6rem',
		color: 'var(--for-accent)',
	},
	'& h3': { fontSize: '1.25rem', fontWeight: 650, lineHeight: '1.6rem' },
}
const draftCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	padding: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	background: colors.surface,
	boxShadow: '0 1px 3px rgb(0 0 0 / .1), 0 24px 40px -30px rgb(0 0 0 / .5)',
	'& .to': {
		paddingBottom: spacing.md,
		borderBottom: '1px solid var(--for-line)',
		color: colors.textMuted,
		'& b': { fontSize: '1.2rem', color: colors.text },
	},
	'& .status': { fontWeight: 600, color: 'var(--for-accent)' },
}
const deadCss: CSSObject = {
	maxWidth: '44rem',
	fontSize: '1.12rem',
	color: colors.textMuted,
}

const forecastCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const forecastChartCss: CSSObject = { display: 'grid', gap: spacing.xl }
const toggleCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const lanesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	gap: `clamp(${spacing.sm}, 2vw, ${spacing.lg})`,
}
const laneCss: CSSObject = {
	'& h3': {
		paddingTop: spacing.sm,
		borderTop: '2px solid var(--color-text)',
		fontSize: '1rem',
		fontWeight: 600,
	},
	'& > p': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.6rem, 4vw, 2.4rem)',
		fontWeight: 700,
		lineHeight: 1.1,
		letterSpacing: '-0.03em',
		fontVariantNumeric: 'tabular-nums',
	},
}
/** Block height is the deal's size, so a stack is that column's total. */
const stackCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	justifyContent: 'end',
	height: 'calc(164 * 1.9px)',
}
const blockCss: CSSObject = {
	boxSizing: 'border-box',
	flex: 'none',
	height: 'calc(var(--amount) * 1.9px)',
	overflow: 'hidden',
	padding: spacing.sm,
	borderBottom: '2px solid var(--for-panel)',
	fontSize: '.88rem',
	lineHeight: 1.3,
	fontWeight: 600,
	color: 'oklch(0.99 0.005 0)',
	background: 'oklch(0.42 0.14 12)',
	animation: `${drop} .4s ease-out backwards`,
	'& span': { display: 'block' },
	'&[data-shade="1"]': { background: 'oklch(0.5 0.16 20)' },
	'&[data-shade="2"]': { background: 'oklch(0.38 0.08 330)' },
	'&[data-shade="3"]': {
		background: 'oklch(0.8 0.1 25)',
		color: 'oklch(0.25 0.06 12)',
	},
	'&[data-shade="4"]': {
		background: 'oklch(0.86 0.09 85)',
		color: 'oklch(0.28 0.05 60)',
	},
}
const whyCss: CSSObject = {
	display: 'grid',
	'& > div': {
		display: 'grid',
		gridTemplateColumns: '6.5rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
	},
	'& > div:first-of-type': { paddingTop: 0 },
	'& dt': { fontWeight: 650 },
	'& dd': { color: colors.textMuted },
	'& dd span': {
		display: 'block',
		fontWeight: 600,
		color: 'var(--for-accent)',
	},
}
