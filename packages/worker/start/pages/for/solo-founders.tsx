/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import {
	layoutMaxWidths,
	pageGutter,
} from '#universal/styles/style-primitives.ts'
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
	accent: ['oklch(0.45 0.16 262)', 'oklch(0.8 0.11 255)'],
	paper: ['oklch(0.98 0.005 250)', 'oklch(0.19 0.022 262)'],
	panel: ['oklch(0.945 0.014 255)', 'oklch(0.235 0.03 262)'],
}

/** Lamp-lit wall and the shadows on it, shared by the hero and the week. */
const wall = 'light-dark(oklch(0.86 0.15 88), oklch(0.72 0.13 82))'
const shadeNear = 'light-dark(oklch(0.6 0.125 68), oklch(0.43 0.09 66))'
const shadeFar = 'light-dark(oklch(0.71 0.135 74), oklch(0.55 0.105 72))'
const night = 'oklch(0.27 0.075 264)'

/** `x` and `y` place the head on the wall. Props are drawn around a head at 0,-384. */
const shadows: ReadonlyArray<{
	job: string
	x: number
	y: number
	far?: boolean
	prop: ReactNode
}> = [
	{
		job: 'marketing',
		x: 158,
		y: 352,
		far: true,
		prop: (
			<>
				<path className="limb" d="M-58-268-112-262-88-338" />
				<path d="M-34-366-62-352-128-352-128-446-50-388Z" />
				<ellipse cx="-128" cy="-399" rx="13" ry="50" />
			</>
		),
	},
	{
		job: 'books',
		x: 742,
		y: 352,
		far: true,
		prop: (
			<>
				<path className="limb" d="M58-268 116-290 122-372" />
				<path d="M92-398H158V-196L147-206 136-196 125-206 114-196 103-206 92-196Z" />
				<path
					className="cut"
					d="M106-352H144M106-330H132M106-308H144M106-286H128M106-250H144"
				/>
			</>
		),
	},
	{
		job: 'sales',
		x: 292,
		y: 206,
		prop: (
			<>
				<path className="limb" d="M-58-268-120-290-66-366" />
				<path d="M-66-434C-46-446-34-430-42-416-54-402-56-380-48-360-40-342-58-330-74-340-96-364-94-412-66-434Z" />
			</>
		),
	},
	{
		job: 'support',
		x: 608,
		y: 206,
		prop: (
			<>
				<path className="limb" d="M58-268 118-286 124-372" />
				<path
					className="finger"
					d="M112-384 102-412M122-386 119-422M132-384 137-418M138-376 152-402"
				/>
				<rect x="-58" y="-406" width="24" height="46" rx="11" />
				<rect x="34" y="-406" width="24" height="46" rx="11" />
				<path className="wire" d="M-46-396C-46-456 46-456 46-396" />
				<path className="wire" d="M-50-364C-54-330-34-322-14-324" />
			</>
		),
	},
	{
		job: 'operations',
		x: 450,
		y: 112,
		prop: (
			<>
				<path className="limb" d="M58-268 108-302 86-374" />
				<path d="M76-352 76-436C56-446 52-472 66-488L76-466H94L104-488C118-472 114-446 94-436V-352Z" />
			</>
		),
	},
]

function Founder() {
	return (
		<svg
			viewBox="0 0 900 700"
			role="img"
			aria-label="One founder working at a laptop. The light throws five shadows of her on the wall, and each is doing a different job: a megaphone, a phone, a wrench, a headset and a long receipt."
			css={sceneCss}
		>
			<rect width="900" height="700" className="wall" />
			{shadows.map((shadow, index) => (
				<g
					key={shadow.job}
					className={shadow.far ? 'far' : 'near'}
					css={shadowCss}
					style={{ animationDelay: `${0.15 + index * 0.11}s` }}
				>
					<path
						d={`M${shadow.x - 63} ${shadow.y + 98}H${shadow.x + 63}L486 650H414Z`}
					/>
					<g transform={`translate(${shadow.x} ${shadow.y + 326}) scale(.85)`}>
						<path d="M-74-254C-82-292-54-308-20-314V-345H20V-314C54-308 82-292 74-254Z" />
						<ellipse cy="-384" rx="41" ry="48" />
						<circle cy="-443" r="21" />
						{shadow.prop}
					</g>
				</g>
			))}

			<path d="M0 610H900V700H0Z" fill="oklch(0.38 0.09 262)" />
			<path d="M0 610H900V622H0Z" fill="oklch(0.5 0.11 262)" />

			<g transform="translate(50 0)">
				<circle cx="400" cy="350" r="21" fill="oklch(0.25 0.03 40)" />
				<path
					d="M352 440C340 380 362 358 400 358S460 380 448 440L438 462H362Z"
					fill="oklch(0.25 0.03 40)"
				/>
				<path d="M384 440H416V490H384Z" fill="oklch(0.62 0.085 50)" />
				<path
					d="M302 610C298 530 316 492 378 478 390 494 410 494 422 478 484 492 502 530 498 610Z"
					fill="oklch(0.46 0.17 262)"
				/>
				<path
					d="M378 478C390 494 410 494 422 478L430 482C416 506 384 506 370 482Z"
					fill="oklch(0.38 0.15 262)"
				/>
				<path
					d="M362 404C364 386 382 380 400 380S436 386 438 404C442 446 422 464 400 464S358 446 362 404Z"
					fill="oklch(0.72 0.09 54)"
				/>
				<path
					d="M360 416C362 388 376 372 404 372 428 372 440 392 440 416 426 410 414 402 408 390 398 404 380 412 360 416Z"
					fill="oklch(0.25 0.03 40)"
				/>
				<path
					d="M380 424Q385 428 390 424M410 424Q415 428 420 424M391 445Q401 453 411 445"
					fill="none"
					stroke="oklch(0.3 0.04 40)"
					strokeWidth="3.4"
					strokeLinecap="round"
				/>

				<path
					d="M312 516H488Q498 516 499 526L506 612H294L301 526Q302 516 312 516Z"
					fill="oklch(0.9 0.012 255)"
				/>
				<path
					d="M284 610H516V618Q516 622 510 622H290Q284 622 284 618Z"
					fill="oklch(0.76 0.02 255)"
				/>
				<circle cx="400" cy="564" r="9" fill="oklch(0.76 0.02 255)" />

				<path
					d="M578 564H624V600Q624 611 613 611H589Q578 611 578 600Z"
					fill="oklch(0.97 0.005 250)"
				/>
				<path
					d="M624 574H632Q640 574 640 582T632 593H624"
					fill="none"
					stroke="oklch(0.97 0.005 250)"
					strokeWidth="6"
				/>
				<path d="M136 594H252V611H136Z" fill="oklch(0.94 0.01 250)" />
				<path d="M146 578H244V594H146Z" fill="oklch(0.6 0.17 28)" />
				<path
					d="M150 599H252M150 605H252"
					stroke="oklch(0.75 0.02 250)"
					strokeWidth="2"
				/>
			</g>
		</svg>
	)
}

const lanes = [
	{
		hat: 'Building',
		alone: 'The import bug, in four sittings',
		helped: 'The import bug, in one sitting',
	},
	{
		hat: 'Sales',
		alone: 'A lead from Friday, still waiting on you',
		helped: 'A demo you had time to prepare for',
	},
	{
		hat: 'Support',
		alone: 'An expired login link, three times',
		helped: 'Three login links sent, three thank-yous',
	},
	{
		hat: 'Billing',
		alone: 'A failed card and an awkward email',
		helped: 'New-card link sent in your words. Paid.',
	},
	{
		hat: 'Marketing',
		alone: 'A launch post, half written',
		helped: 'A draft built from what you shipped',
	},
	{
		hat: 'Books',
		alone: 'Hunting for one $18 receipt',
		helped: 'Receipt found in Gmail and filed',
	},
	{
		hat: 'Admin',
		alone: 'A vendor form that wants your W-9',
		helped: 'Form filled in, waiting for your signature',
	},
] as const

type Morning = {
	/** Which lane holds your attention, and for how many units of the morning. */
	path: ReadonlyArray<readonly [lane: number, span: number]>
	/** Work that finished in a lane you never had to enter. */
	handled: ReadonlyArray<readonly [lane: number, at: number]>
}
const mornings: Record<'alone' | 'helped', Morning> = {
	alone: {
		path: [
			[0, 11],
			[2, 7],
			[0, 9],
			[3, 8],
			[0, 6],
			[2, 6],
			[1, 11],
			[0, 7],
			[4, 10],
			[5, 9],
			[2, 5],
			[6, 11],
		],
		handled: [],
	},
	helped: {
		path: [
			[0, 64],
			[1, 36],
		],
		handled: [
			[2, 12],
			[2, 37],
			[2, 84],
			[3, 25],
			[4, 70],
			[5, 52],
			[6, 91],
		],
	},
}

function attentionLine(path: Morning['path']) {
	let x = 0
	return path
		.map(([lane, span], index) => {
			const y = lane * 10 + 5
			const start = index === 0 ? `M0 ${y}` : `V${y}`
			x += span
			return `${start}H${x}`
		})
		.join('')
}

function MorningLanes() {
	const [mode, setMode] = useState<'alone' | 'helped'>('alone')
	const morning = mornings[mode]
	const alone = mode === 'alone'
	return (
		<div css={morningCss}>
			<div role="group" aria-label="Compare the morning" css={toggleCss}>
				<Button
					size="sm"
					variant={alone ? 'primary' : 'secondary'}
					aria-pressed={alone}
					onClick={() => setMode('alone')}
				>
					On your own
				</Button>
				<Button
					size="sm"
					variant={alone ? 'secondary' : 'primary'}
					aria-pressed={!alone}
					onClick={() => setMode('helped')}
				>
					With Kody
				</Button>
			</div>
			<div css={lanesCss}>
				<ul aria-live="polite">
					{lanes.map((lane) => (
						<li key={lane.hat}>
							<h3>{lane.hat}</h3>
							<p>{lane[mode]}</p>
						</li>
					))}
				</ul>
				<div css={trackCss} key={mode} aria-hidden="true">
					<svg viewBox="0 0 100 70" preserveAspectRatio="none">
						<path d={attentionLine(morning.path)} />
					</svg>
					{morning.handled.map(([lane, at]) => (
						<i
							key={`${lane}-${at}`}
							style={{ left: `${at}%`, top: `${((lane + 0.5) / 7) * 100}%` }}
						/>
					))}
				</div>
			</div>
			<div css={axisCss}>
				<span>8 a.m.</span>
				<span>Noon</span>
			</div>
			<p css={legendCss}>
				The line is your attention.{' '}
				{alone
					? 'Every vertical is a moment you lost your place.'
					: 'Each dot is something that got finished without it.'}
			</p>
		</div>
	)
}

const afterCall = [
	{
		text: 'You’re off with Northgate. While you were talking, Halima at Kestrel couldn’t get her CSV in. Semicolons again. I sent back a cleaned file and she’s up and running.',
		title: 'You explained this one in October',
		note: 'Back then you fixed a semicolon file by hand and said how you’d want it answered. That answer is part of your company now.',
	},
	{
		text: 'Osprey’s card failed at 2:14. I sent the new-card link. Paid at 2:31.',
		title: 'Your grace period, your tone',
		note: 'You decided good customers get ten days and a friendly note before anything shuts off. Stripe takes the payment. Your rule decides what happens around it.',
	},
	{
		text: 'One for you. Marlow wants 20% off to pay for the year. You gave Osprey 15 in March.',
		reply: '15, same as Osprey. And thank her for asking.',
		title: 'Promises still come to you',
		note: 'Discounts, refunds over $50 and anything that sounds upset wait for your answer. The history comes attached, so you can reply from a parking lot.',
	},
	{
		text: 'Done. The Northgate follow-up is in your Gmail drafts, with the two start dates you offered them.',
		title: 'The follow-up that usually slips to Thursday',
		note: 'You said “I’ll send that over today” on the call. This time it’s written before you’ve closed the tab.',
	},
] as const

const week = [
	{
		day: 'Monday',
		you: 'Rewrote the pricing page around the objection you keep hearing.',
		done: [
			'Nine weekend tickets answered',
			'Forty signups read, three flagged as worth a call',
			'Last month’s receipts matched for QuickBooks',
		],
	},
	{
		day: 'Tuesday',
		you: 'Two demos, and a straight answer to “what if you get hit by a bus?”',
		done: [
			'Security questionnaire drafted from the one you filled in for Osprey',
			'Both follow-ups written from your call notes',
			'An unpaid invoice nudged, then paid',
		],
	},
	{
		day: 'Wednesday',
		you: 'Headphones on. The import finally handles semicolons.',
		done: [
			'Support held until four, since nothing was on fire',
			'Everyone who’d asked for the import fix put on a list',
			'The contractor’s invoice filed, waiting for your okay',
		],
	},
	{
		day: 'Thursday',
		you: 'Called the customer who’d gone quiet, and kept them.',
		done: [
			'Noticed their logins had dropped since the 3rd',
			'Release notes drafted from what you merged on GitHub',
			'Six months of their tickets boiled down to one page',
		],
	},
	{
		day: 'Friday',
		you: 'Shipped it. Closed the laptop at four.',
		done: [
			'Everyone on Wednesday’s list told by name',
			'The week’s numbers texted to you, with the one cancellation explained',
			'Monday’s list started. It has two things on it.',
		],
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="solo-founders"
				action="Hand over your first hat"
				lead="You close the deal, fix the bug, answer the ticket and chase the card. Tell your agent how you’d do each one. Kody gives it the memory, the logins and the software to keep doing it your way, so your day goes to the work that needs you."
				visual={<Founder />}
			/>

			<ForSection
				tone="panel"
				title="Eleven switches before lunch"
				lead="None of these jobs is hard. The cost is walking back into the code each time and working out where you were."
			>
				<MorningLanes />
			</ForSection>

			<ForSection
				title="The demo ran 42 minutes. Support came in anyway."
				lead="With nobody else on the team, a good sales call used to mean three unhappy inboxes. Now you hang up to one text."
			>
				<ol css={callCss}>
					{afterCall.map((part) => (
						<li key={part.title}>
							<div css={bubblesCss}>
								<p>{part.text}</p>
								{'reply' in part ? <p className="reply">{part.reply}</p> : null}
							</div>
							<div css={noteCss}>
								<h3>{part.title}</h3>
								<p>{part.note}</p>
							</div>
						</li>
					))}
				</ol>
			</ForSection>

			<section css={weekCss}>
				<div css={[wrapCss, weekHeadCss]}>
					<h2>One thing a day needed you</h2>
					<p>The rest of the company worked in your shadow.</p>
				</div>
				<ol>
					{week.map((entry) => (
						<li key={entry.day} css={weekRowCss}>
							<div className="you">
								<h3>{entry.day}</h3>
								<p>{entry.you}</p>
							</div>
							<ul className="done">
								{entry.done.map((item) => (
									<li key={item}>{item}</li>
								))}
							</ul>
						</li>
					))}
				</ol>
			</section>

			<ForSection
				title="Built for a team you don’t have"
				lead="Shared inboxes, assignment rules, pipeline views for the sales floor. Good tools, made for companies with someone to assign things to. Yours can be shaped around one person."
			>
				<ForLedger
					rows={[
						{
							name: 'Crisp',
							price: 'Mini: $45 per month, per workspace',
							job: 'Chat widget, shared inbox, canned replies',
							instead:
								'Tickets answered from your docs and your past replies. You only see the ones that need a founder.',
						},
						{
							name: 'folk',
							price: 'Standard: $24 per user/month, billed yearly',
							job: 'Contacts, pipeline, follow-up campaigns',
							instead:
								'A pipeline that fills itself in from your email and calendar, and tells you who you owe a reply.',
						},
						{
							name: 'Baremetrics',
							price:
								'Launch: $49/mo for $0–360K ARR. Payment Recovery: +$129/mo',
							job: 'MRR, churn, failed-payment emails',
							instead:
								'Friday’s numbers in a text, from Stripe, with the reason behind each cancellation. Failed cards chased by your rules.',
						},
						{
							name: 'Zapier',
							price:
								'Professional: from $19.99/mo billed annually, 750 tasks/mo',
							job: 'The glue between everything above',
							instead:
								'Say what should happen when a trial ends. Your agent writes it, Kody runs it, and you change it with another sentence.',
						},
					]}
					keep={['Stripe', 'QuickBooks', 'Gmail', 'GitHub', 'Your bank']}
					keepNote="Money still moves through Stripe, the books stay in QuickBooks and your code stays on GitHub. Kody works through the accounts you already have, so there’s nothing to migrate on a Sunday night."
					sources={[
						{ label: 'Crisp', href: 'https://crisp.chat/en/pricing/' },
						{ label: 'folk', href: 'https://www.folk.app/pricing' },
						{ label: 'Baremetrics', href: 'https://baremetrics.com/pricing' },
						{ label: 'Zapier', href: 'https://zapier.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="solo-founders"
				title="Give away the hat you like least"
				prompt="I run a software company by myself. Start with support. Read my help docs and the last 50 support threads in Gmail, then draft a reply to each new ticket in my voice. Look customers up in Stripe so you know what they pay for. Bring me anything about refunds, discounts or someone who’s upset. When I’m in a meeting, save it all up and text me one summary when I’m out."
			/>
		</ForPage>
	)
}

const fanOut = keyframes({
	from: { transform: 'scale(.45)' },
})
const shadowCss: CSSObject = {
	transformOrigin: '450px 640px',
	animation: `${fanOut} 1.1s cubic-bezier(.2, .8, .25, 1) backwards`,
}
const sceneCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	borderRadius: 14,
	'& .wall': { fill: wall },
	'& .near': { fill: shadeNear, stroke: shadeNear, strokeWidth: 0 },
	'& .far': { fill: shadeFar, stroke: shadeFar, strokeWidth: 0 },
	'& .limb, & .finger, & .wire, & .cut': {
		fill: 'none',
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& .limb': { strokeWidth: 34 },
	'& .finger': { strokeWidth: 10 },
	'& .wire': { strokeWidth: 9 },
	'& .cut': { stroke: wall, strokeWidth: 6 },
}

const morningCss: CSSObject = { display: 'grid', gap: spacing.md }
const toggleCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
	marginBottom: spacing.sm,
}
const lanesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 20rem) minmax(0, 1fr)',
	'& > ul': {
		display: 'grid',
		gridAutoRows: '1fr',
	},
	'& li': {
		display: 'grid',
		alignContent: 'center',
		minHeight: '4.5rem',
		paddingRight: spacing.md,
	},
	'& h3': { fontSize: '1.15rem', fontWeight: 650, lineHeight: 1.3 },
	'& li p': { fontSize: '.95rem', lineHeight: 1.35, color: colors.textMuted },
	'@media (max-width: 640px)': {
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
		'& li': { minHeight: '5.75rem' },
	},
}
const sweep = keyframes({ from: { clipPath: 'inset(-1rem 100% -1rem -1rem)' } })
const trackCss: CSSObject = {
	position: 'relative',
	// One stripe per lane.
	backgroundImage: `repeating-linear-gradient(to bottom, var(--for-paper) 0 calc(100% / 7 - 4px), transparent calc(100% / 7 - 4px) calc(100% / 7))`,
	clipPath: 'inset(-1rem)',
	animation: `${sweep} 1.4s ease-in-out backwards`,
	'& svg': {
		position: 'absolute',
		inset: 0,
		width: '100%',
		height: '100%',
		overflow: 'visible',
	},
	'& path': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 5,
		strokeLinejoin: 'round',
		strokeLinecap: 'round',
		vectorEffect: 'non-scaling-stroke',
	},
	'& i': {
		position: 'absolute',
		width: 18,
		height: 18,
		translate: '-50% -50%',
		borderRadius: '50%',
		background: shadeNear,
	},
}
const axisCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	justifySelf: 'end',
	width: 'max(100% - 20rem, 50%)',
	fontSize: '.9rem',
	color: colors.textMuted,
}
const legendCss: CSSObject = { fontSize: '1.05rem', fontWeight: 550 }

const callCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& > li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
		gap: `${spacing.md} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
		alignItems: 'center',
		'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}
const bubblesCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	fontSize: 'clamp(1.05rem, 1.5vw, 1.2rem)',
	lineHeight: 1.45,
	'& p': {
		justifySelf: 'start',
		maxWidth: '32rem',
		padding: `${spacing.md} ${spacing.lg}`,
		borderRadius: '1.4rem 1.4rem 1.4rem .3rem',
		background: 'var(--for-panel)',
	},
	'& .reply': {
		justifySelf: 'end',
		borderRadius: '1.4rem 1.4rem .3rem 1.4rem',
		background: 'oklch(0.45 0.16 262)',
		color: 'oklch(0.99 0.005 262)',
	},
}
const noteCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	'& h3': { fontSize: '1.25rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
}

const weekCss: CSSObject = { background: night, color: 'oklch(0.96 0.01 262)' }
const weekHeadCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	paddingBlock: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 2)) ${spacing['2xl']}`,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', color: 'oklch(0.84 0.035 262)' },
}
const weekRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	'& > *': {
		padding: `clamp(${spacing.lg}, 3.5vw, ${spacing['2xl']})`,
	},
	'& .you': {
		display: 'grid',
		alignContent: 'center',
		gap: spacing.xs,
		// Lines the text up with the page gutter while the color runs to the edge.
		paddingLeft: `max(${pageGutter}, calc(50vw - ${layoutMaxWidths.extended} / 2 + ${pageGutter}))`,
		background: wall,
		color: 'oklch(0.22 0.05 264)',
	},
	'& h3': { fontSize: '1.05rem', fontWeight: 600 },
	'& .you p': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.35rem, 2.5vw, 1.95rem)',
		fontWeight: 650,
		lineHeight: 1.15,
		letterSpacing: '-0.02em',
	},
	'& .done': {
		display: 'grid',
		alignContent: 'center',
		gap: spacing.sm,
		color: 'oklch(0.9 0.025 262)',
		'& li': { maxWidth: '32rem', lineHeight: 1.45 },
	},
	'& + & > *': { borderTop: '1px solid oklch(0.22 0.05 264 / .22)' },
	'& + & > .done': { borderTopColor: 'oklch(0.96 0.01 262 / .16)' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > *': { paddingInline: pageGutter },
	},
}
