/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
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
	accent: ['oklch(0.43 0.1 135)', 'oklch(0.83 0.15 128)'],
	paper: ['oklch(0.975 0.014 105)', 'oklch(0.2 0.022 150)'],
	panel: ['oklch(0.94 0.028 115)', 'oklch(0.245 0.03 150)'],
}

/** A property seen from above, recolored by season. */
const seasons = {
	spring: {
		label: 'Spring',
		title: 'Forty cleanups, all wanted this week',
		say: '“Offer cleanups to everyone from last year. Regulars pick first, and keep neighbors on the same day.”',
		result:
			'Each customer gets a time that fits the route. The calendar fills street by street, and mulch is ordered from what got booked.',
		plan: {
			lawn: 'oklch(0.8 0.13 130)',
			stripe: 'oklch(0.85 0.12 128)',
			tree: 'oklch(0.78 0.11 5)',
			bed: 'oklch(0.52 0.06 60)',
		},
	},
	summer: {
		label: 'Summer',
		title: 'The same sixty lawns, every week, in the heat',
		say: '“If it hasn’t rained in ten days, skip the mow and offer a watering check. Same price.”',
		result:
			'Dry lawns get left alone, customers hear why, and the open slots turn into work that needs doing.',
		plan: {
			lawn: 'oklch(0.68 0.14 135)',
			stripe: 'oklch(0.74 0.14 132)',
			tree: 'oklch(0.52 0.11 145)',
			bed: 'oklch(0.46 0.06 55)',
		},
	},
	fall: {
		label: 'Fall',
		title: 'Leaves drop when they feel like it',
		say: '“Two visits per yard, but come back a third time if the oaks are late. Quote it before we go.”',
		result:
			'Big-tree properties are flagged in October. The third visit is priced and approved before a rake leaves the truck.',
		plan: {
			lawn: 'oklch(0.74 0.09 112)',
			stripe: 'oklch(0.78 0.09 110)',
			tree: 'oklch(0.66 0.16 48)',
			bed: 'oklch(0.44 0.06 45)',
		},
	},
	winter: {
		label: 'Winter',
		title: 'Two inches at 3 a.m. means go',
		say: '“When it hits two inches, wake the plow crew. Medical offices first, then shops, then driveways.”',
		result:
			'The crew gets a route in priority order. Every pass is logged with a time, so the invoice answers its own questions.',
		plan: {
			lawn: 'oklch(0.94 0.012 240)',
			stripe: 'oklch(0.97 0.008 240)',
			tree: 'oklch(0.72 0.03 220)',
			bed: 'oklch(0.86 0.016 240)',
		},
	},
} as const
type Season = keyof typeof seasons

const trees = [
	[92, 96, 46],
	[168, 62, 30],
	[548, 92, 52],
	[566, 358, 44],
	[84, 388, 38],
	[486, 402, 26],
] as const

function YardPlan(props: { season: Season; title: string; mowing?: boolean }) {
	const { plan } = seasons[props.season]
	return (
		<svg
			viewBox="0 0 640 460"
			role="img"
			aria-label={props.title}
			css={planCss}
			style={
				{
					'--lawn': plan.lawn,
					'--stripe': plan.stripe,
					'--tree': plan.tree,
					'--bed': plan.bed,
				} as CSSProperties
			}
		>
			<rect width="640" height="460" rx="14" className="lawn" />
			{Array.from({ length: 8 }, (_, i) => (
				<rect
					key={i}
					x={i * 80}
					y="0"
					width="40"
					height="460"
					className="stripe"
					css={props.mowing ? mowCss : undefined}
					style={
						props.mowing
							? ({
									animationDelay: `${i * 0.28}s`,
									transformOrigin: i % 2 ? '50% 100%' : '50% 0',
								} as CSSProperties)
							: undefined
					}
				/>
			))}
			<path
				d="M0 150C70 190 128 172 176 236S146 372 210 460H0Z"
				className="bed"
			/>
			<path
				d="M640 230C582 246 556 300 520 322S470 408 452 460H640Z"
				className="bed"
			/>
			<path d="M352 0H430V146H352Z" className="stone" />
			<path d="M228 146H486V304H228Z" className="roof" />
			<path d="M228 146H486L408 225H306Z" fill="white" opacity=".1" />
			<path d="M486 146V304L408 225Z" fill="black" opacity=".16" />
			<path
				d="M486 146L498 160V318H430V304H486ZM228 304H270V318H240Z"
				className="shade"
			/>
			<path
				d="M228 146 306 225 228 304M486 146 408 225 486 304M306 225H408"
				className="ridge"
			/>
			<path d="M270 304H430V386H270Z" className="stone" />
			<path
				d="M310 304V386M350 304V386M390 304V386M270 345H430"
				className="joint"
			/>
			<g fill="var(--tree)">
				{[
					[28, 214],
					[78, 228],
					[126, 254],
					[140, 304],
					[143, 359],
					[158, 410],
					[614, 280],
					[590, 440],
					[626, 410],
				].map(([x, y]) => (
					<g key={x} transform={`translate(${x} ${y})`}>
						<circle r="20" cx="4" cy="5" className="shade" />
						<circle r="20" />
						<circle r="13" cx="-4" cy="-4" fill="white" opacity=".14" />
						{props.season === 'spring' || props.season === 'summer' ? (
							<path
								d="M-8-7h6v6h-6ZM5 4h6v6H5ZM-9 7h4v4h-4Z"
								fill="oklch(.94 .12 90)"
							/>
						) : null}
					</g>
				))}
			</g>
			{trees.map(([x, y, r]) => (
				<g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
					<circle cx="7" cy="9" r={r} className="shade" />
					<circle r={r} className="tree" />
					<path
						d={`M0 0V${-r * 0.82}M0 0 ${r * 0.72} ${-r * 0.38}M0 0 ${r * 0.6} ${r * 0.56}M0 0V${r * 0.82}M0 0 ${-r * 0.72} ${r * 0.34}M0 0 ${-r * 0.6} ${-r * 0.52}`}
						className="branch"
					/>
				</g>
			))}
		</svg>
	)
}

const routeCss: CSSObject = {
	display: 'grid',
	fontSize: '1rem',
	'& li': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.sm,
		borderBottom: '1px solid var(--for-line)',
	},
	'& s': { color: colors.textMuted },
	'& b': { color: 'var(--for-accent)', whiteSpace: 'nowrap' },
	'& .same b': { color: colors.text },
}
const quoteCss: CSSObject = {
	padding: spacing.lg,
	background: colors.surface,
	fontSize: '.95rem',
	boxShadow: '0 1px 2px rgb(0 0 0 / .08), 0 12px 28px -18px rgb(0 0 0 / .35)',
	'& > div': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.xs,
	},
	'& dd': { fontVariantNumeric: 'tabular-nums' },
	'& .total': {
		marginTop: spacing.sm,
		paddingTop: spacing.md,
		borderTop: '1px solid var(--for-line)',
		fontWeight: 650,
	},
}
const textsCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& p': {
		justifySelf: 'end',
		maxWidth: '19rem',
		padding: `${spacing.sm} ${spacing.md}`,
		borderRadius: '1.1rem 1.1rem .25rem 1.1rem',
		background: colors.primary,
		color: colors.onPrimary,
	},
	'& .reply': {
		justifySelf: 'start',
		borderRadius: '1.1rem 1.1rem 1.1rem .25rem',
		background: 'var(--for-panel)',
		color: colors.text,
	},
}
const doneCss: CSSObject = {
	color: colors.textMuted,
	'& strong': {
		display: 'block',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(3rem, 7vw, 5rem)',
		lineHeight: 1,
		letterSpacing: '-0.04em',
		color: 'var(--for-accent)',
	},
}

const day = [
	{
		time: '5:10 a.m.',
		sky: 'oklch(0.52 0.05 265)',
		title: 'Rain until noon. The route already moved.',
		body: 'Mowing slides to Thursday. The pallet delivery for the Baker patio stays on the route. Six customers have a note about their new day before they’ve found their slippers.',
		artifact: (
			<ul css={routeCss}>
				<li>
					<s>Hill St mowing</s>
					<b>Thu 8:00</b>
				</li>
				<li>
					<s>Orchard Ln mowing</s>
					<b>Thu 9:15</b>
				</li>
				<li className="same">
					<span>Baker patio delivery</span>
					<b>Today 7:30</b>
				</li>
			</ul>
		),
	},
	{
		time: '10:40 a.m.',
		sky: 'oklch(0.72 0.05 240)',
		title: 'You walk a yard and talk. That’s the estimate.',
		body: 'Pull the junipers, eight yards of topsoil, sod the back, and the gate is only 36 inches so it’s all wheelbarrow. Your prices, your markup and the slow gate are in the number.',
		artifact: (
			<dl css={quoteCss}>
				<div>
					<dt>Remove 11 junipers, haul</dt>
					<dd>$640</dd>
				</div>
				<div>
					<dt>Topsoil, 8 yd, by wheelbarrow</dt>
					<dd>$1,120</dd>
				</div>
				<div>
					<dt>Sod, 1,900 sq ft</dt>
					<dd>$2,470</dd>
				</div>
				<div className="total">
					<dt>In QuickBooks, ready to send</dt>
					<dd>$4,230</dd>
				</div>
			</dl>
		),
	},
	{
		time: '2:20 p.m.',
		sky: 'oklch(0.82 0.09 85)',
		title: '“She wants two more yards of mulch.”',
		body: 'That sentence is where the money usually goes missing. Luis texts it from the bed he’s standing in. The customer approves the price, and it’s on the invoice before the mulch is down.',
		artifact: (
			<div css={textsCss}>
				<p>Hendersons want 2 more yds mulch, front bed</p>
				<p className="reply">
					$190 with labor. Mrs. Henderson said yes. Go ahead.
				</p>
			</div>
		),
	},
	{
		time: '6:00 p.m.',
		sky: 'oklch(0.6 0.13 40)',
		title: 'Nothing left to do at the kitchen table.',
		body: 'Finished jobs are invoiced. Last week’s quiet quotes got a friendly nudge. Tomorrow’s crews know where they’re going and what goes on the trailer.',
		artifact: (
			<p css={doneCss}>
				Tonight’s paperwork
				<strong>None</strong>
			</p>
		),
	},
] as const

export function Page() {
	const [season, setSeason] = useState<Season>('spring')
	const current = seasons[season]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="landscapers"
				action="Build your estimator"
				lead="“Turn my voice notes into QuickBooks estimates.” Tell your AI agent once and Kody keeps doing it. Change the rules anytime, from wheelbarrow time at narrow gates to rain delays for the whole crew."
				layout="landscape"
				backdrop={{
					src: '/images/for/landscapers.webp',
					alt: 'A mower finishing a striped lawn between old trees and a curved flower bed',
					position: '58% 24%',
				}}
			/>

			<ForSection
				title="One wet Tuesday"
				lead="It’s still dark when the rain starts. By the time the crew shows up, everyone knows which trailer to hitch."
			>
				<ol css={dayCss}>
					{day.map((moment) => (
						<li
							key={moment.time}
							css={momentCss}
							style={{ '--sky': moment.sky } as CSSProperties}
						>
							<p css={timeCss}>{moment.time}</p>
							<div css={momentCopyCss}>
								<h3>{moment.title}</h3>
								<p>{moment.body}</p>
							</div>
							{moment.artifact}
						</li>
					))}
				</ol>
			</ForSection>

			<ForSection
				tone="panel"
				title="Your business changes four times a year"
				lead="Off-the-shelf software gives you one set of screens for all of it. Yours can change with the weather, because changing it takes a sentence."
			>
				<div css={seasonsCss}>
					<div css={seasonCopyCss}>
						<div role="group" aria-label="Choose a season" css={seasonTabsCss}>
							{(Object.keys(seasons) as Array<Season>).map((key) => (
								<Button
									key={key}
									size="sm"
									variant={key === season ? 'primary' : 'secondary'}
									aria-pressed={key === season}
									onClick={() => setSeason(key)}
								>
									{seasons[key].label}
								</Button>
							))}
						</div>
						<div aria-live="polite" css={seasonTextCss}>
							<h3>{current.title}</h3>
							<p css={sayCss}>{current.say}</p>
							<p>{current.result}</p>
						</div>
					</div>
					<YardPlan
						season={season}
						mowing={season === 'summer'}
						title={`The same yard in ${current.label.toLowerCase()}`}
					/>
				</div>
			</ForSection>

			<ForSection
				title="Stop renting somebody else’s idea of a landscaping company"
				lead="Field-service software charges you to work its way: its job types, its templates, its per-user math. Describe your way once and own what comes back."
			>
				<ForLedger
					rows={[
						{
							name: 'Jobber',
							price:
								'Grow: $149/mo billed annually, one user, then $29 per user',
							job: 'Quotes, scheduling, texting, job costing',
							instead:
								'Quotes from a walkthrough, in your prices. The crew texts like they already do.',
						},
						{
							name: 'LMN',
							price: 'From $297/mo plus an onboarding fee',
							job: 'Estimating from budgets, crew time, job costing',
							instead:
								'Every estimate learns from what the last job really took, gate width included.',
						},
						{
							name: 'Service Autopilot',
							price: 'Pro: $199/mo billed annually plus a sign-up fee',
							job: 'Routes, recurring visits, automations',
							instead:
								'Routes that check the forecast and your own rules before anyone starts a truck.',
						},
						{
							name: 'SingleOps',
							price: 'From $220/mo billed monthly',
							job: 'Proposals and scheduling for tree and landscape work',
							instead:
								'Proposals that follow up on themselves and become a schedule once they’re signed.',
						},
					]}
					keep={[
						'QuickBooks',
						'Stripe',
						'Google Calendar',
						'Your phone number',
					]}
					keepNote="Your books, payments and calendar stay where they are. Kody works through them, so your accountant and your customers never notice a switch."
					sources={[
						{ label: 'Jobber', href: 'https://www.getjobber.com/pricing/' },
						{ label: 'LMN', href: 'https://granum.com/lmn/pricing/' },
						{
							label: 'Service Autopilot',
							href: 'https://serviceautopilot.com/pricing/',
						},
						{
							label: 'SingleOps',
							href: 'https://granum.com/singleops/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="landscapers"
				title="Try it on the next yard you walk"
				growth="Once a quote gets a yes, ask your agent to plan the route, text crews when rain changes it and draft the QuickBooks invoice when they text “done.”"
				prompt="Use my prices to turn a voice note into a QuickBooks estimate. Ask about gate width and haul-away, then show me labor and materials before I send it."
				requirements="Ask for my price list, crew rates, minimum charge, tax rules and QuickBooks company. Extract quantities and units from the walkthrough. Confirm access, equipment, disposal and any uncertain measurements. Show labor hours × rate, materials, haul-away and total in a draft estimate."
				testCase="Price the same yard twice, once with loader access and once with a narrow gate. Use my hand-work rate and show the difference. Leave missing prices open. A corrected voice note should revise the same draft."
			/>
		</ForPage>
	)
}

const daylight = keyframes({
	from: { transform: 'translateY(28px)', opacity: 0.5 },
	to: { transform: 'none', opacity: 1 },
})
const mow = keyframes({ from: { transform: 'scaleY(0)' } })
const mowCss: CSSObject = {
	transformBox: 'fill-box',
	animation: `${mow} .7s cubic-bezier(.4, 0, .3, 1) backwards`,
}
const planCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	borderRadius: '2.2% / 3%',
	'& *': { transition: 'fill .5s ease' },
	'& .lawn': { fill: 'var(--lawn)' },
	'& .stripe': { fill: 'var(--stripe)' },
	'& .bed': { fill: 'var(--bed)' },
	'& .tree': { fill: 'var(--tree)' },
	'& .shade': { fill: 'oklch(0.25 0.03 150 / .22)' },
	'& .branch': {
		fill: 'none',
		stroke: 'oklch(0.25 0.03 150 / .38)',
		strokeWidth: 2,
		strokeLinecap: 'round',
	},
	'& .stone': { fill: 'oklch(0.87 0.014 80)' },
	'& .joint': { stroke: 'oklch(0.72 0.015 80)', strokeWidth: 2 },
	'& .roof': { fill: 'oklch(0.42 0.025 250)' },
	'& .ridge': {
		fill: 'none',
		stroke: 'oklch(0.58 0.025 250)',
		strokeWidth: 3,
	},
}

const dayCss: CSSObject = {
	display: 'grid',
	background:
		'linear-gradient(180deg, #3b4f83, #81c9d8 35%, #ecc467 64%, #cf6237) left top / 5px 100% no-repeat',
}
const momentCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '7rem minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing.md} clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	alignItems: 'center',
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) 0 clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) ${spacing.lg}`,
	// The sky runs down the day's edge, each hour fading into the next.
	position: 'relative',
	'&::before': {
		content: '""',
		position: 'absolute',
		width: 15,
		height: 15,
		left: -5,
		top: '50%',
		transform: 'translateY(-50%)',
		borderRadius: '50%',
		background: 'var(--sky)',
		boxShadow: '0 0 0 5px var(--for-paper),0 0 0 6px var(--sky)',
	},
	'@supports (animation-timeline: view())': {
		'& > :last-child': {
			animation: `${daylight} linear both`,
			animationTimeline: 'view()',
			animationRange: 'entry 0% cover 35%',
		},
	},

	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const timeCss: CSSObject = {
	fontWeight: 650,
	fontVariantNumeric: 'tabular-nums',
	color: 'var(--for-accent)',
}
const momentCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
}
const seasonsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.15fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const seasonCopyCss: CSSObject = { display: 'grid', gap: spacing.xl }
const seasonTabsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const seasonTextCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minHeight: '17rem',
	'& h3': { fontSize: '1.7rem', fontWeight: 650, lineHeight: 1.15 },
}
const sayCss: CSSObject = { fontSize: '1.15rem', color: 'var(--for-accent)' }
