/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { CSSProperties } from 'react'
import { Checkbox } from '../../components/choice-controls.tsx'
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
	accent: ['oklch(0.45 0.095 235)', 'oklch(0.83 0.085 215)'],
	paper: ['oklch(0.978 0.006 220)', 'oklch(0.2 0.022 240)'],
	panel: ['oklch(0.932 0.018 215)', 'oklch(0.252 0.03 240)'],
}

const copper = 'oklch(0.66 0.115 50)'
const copperDark = 'oklch(0.43 0.085 45)'
const copperLight = 'oklch(0.82 0.085 62)'
/** The customer’s call, lit up inside the pipe. */
const signal = 'oklch(0.94 0.13 98)'
const handleRed = 'oklch(0.58 0.2 27)'

const callIn = keyframes({ from: { transform: 'translateY(8px)', opacity: 0 } })
/* Triage: each kind of call is a quarter-turn valve the reader can throw. */

const calls = [
	{
		call: 'The water heater let go and the basement’s filling',
		open: true,
		wake: 'She gets a photo of what a main shutoff looks like and closes hers. Boone gets the address, the tank size and where to park.',
		hold: 'She still gets help finding the shutoff. A tech is booked for 7:30, and there’s a wet vac on the list.',
	},
	{
		call: 'No heat, nineteen degrees out, new baby in the house',
		open: true,
		wake: 'The furnace’s age and last visit are pulled from your history, so Boone knows to check the igniter before he’s out of bed.',
		hold: 'First stop of the morning. They get a time tonight, plus a note about thermostat batteries and the furnace switch.',
	},
	{
		call: 'Sewage is coming up in the downstairs tub',
		open: true,
		wake: 'They’re told to stop running water anywhere in the house. The job says to bring the big drain machine, so nobody drives out twice.',
		hold: 'They’re told to stop running water, and the drain crew’s first slot is theirs.',
	},
	{
		call: 'The AC quit, it’s 78 outside, and they’re on your plan',
		open: false,
		wake: 'Plan customers go first, so Boone gets the call with the unit’s refrigerant type and the filter size.',
		hold: 'Booked for 8:00, at the front of the line because they pay for the plan. They hear that tonight.',
	},
	{
		call: 'The kitchen faucet drips and it’s keeping him up',
		open: false,
		wake: 'He hears your after-hours rate first. If he says yes to it, Boone gets the call.',
		hold: 'He’s shown the stop under the sink and booked for Thursday, nine to eleven. Boone never hears about it.',
	},
] as const

function QuarterTurn(props: { call: string; open: boolean }) {
	return (
		<label css={valveCss}>
			<Checkbox
				defaultChecked={props.open}
				aria-label={`Wake the on-call tech: ${props.call}`}
			/>
			<svg viewBox="0 0 200 92" aria-hidden="true">
				<path d="M0 54H200" stroke={copperDark} strokeWidth="20" />
				<path d="M0 54H200" stroke={copper} strokeWidth="15" />
				<path d="M0 50H200" stroke={copperLight} strokeWidth="3" />
				<path d="M128 54H200" stroke={signal} strokeWidth="7" className="run" />
				<path
					d="M66 40H82V34H118V40H134V68H118V74H82V68H66Z"
					fill="oklch(0.78 0.1 88)"
					stroke="oklch(0.48 0.075 75)"
					strokeWidth="2"
				/>
				<g className="handle">
					<path
						d="M100 47H158Q165 47 165 54T158 61H100Z"
						fill={handleRed}
						stroke="oklch(0.38 0.14 27)"
						strokeWidth="2"
					/>
					<circle cx="100" cy="54" r="10" fill={handleRed} />
					<circle cx="100" cy="54" r="5" fill="oklch(0.9 0.01 240)" />
				</g>
			</svg>
		</label>
	)
}

/* Options: three ways out of the same leaking tank. */

const options = [
	{
		name: 'Same again',
		price: '$1,940',
		body: 'A new 50-gallon gas tank where the old one sat. New flex lines, old tank hauled off.',
		art: (
			<>
				<path d="M52 24V46M88 24V46" className="line" />
				<path d="M70 8V46" className="flue" />
				<path
					d="M34 184V58Q34 46 46 46H94Q106 46 106 58V184Z"
					className="body"
				/>
				<path d="M34 72H106M34 158H106" className="band" />
				<rect x="58" y="164" width="24" height="12" rx="2" className="dark" />
			</>
		),
	},
	{
		name: 'Done right',
		price: '$2,380',
		body: 'The same tank with an expansion tank, a drain pan and a ball valve that will actually turn next time.',
		picked: true,
		art: (
			<>
				<path d="M52 24V46M88 24V46M88 30H126V44" className="line" />
				<path d="M70 8V46" className="flue" />
				<rect x="114" y="44" width="24" height="42" rx="10" className="blue" />
				<path
					d="M34 180V58Q34 46 46 46H94Q106 46 106 58V180Z"
					className="body"
				/>
				<path d="M34 72H106M34 154H106" className="band" />
				<rect x="58" y="160" width="24" height="12" rx="2" className="dark" />
				<path d="M22 172H118V184H22Z" className="pan" />
				<path d="M42 32H62" className="red" />
			</>
		),
	},
	{
		name: 'Off the floor',
		price: '$4,850',
		body: 'A tankless unit on the wall, a bigger gas line to feed it, and the corner of the basement back.',
		art: (
			<>
				<path d="M96 34V8" className="flue" />
				<rect x="38" y="34" width="68" height="94" rx="6" className="body" />
				<path d="M50 48H94" className="band" />
				<rect x="56" y="62" width="32" height="16" rx="2" className="dark" />
				<path d="M54 128V150H20M72 128V166H20M90 128V184" className="line" />
				<path d="M48 142H60M66 158H78M84 156H96" className="red" />
			</>
		),
	},
] as const

/* Truck stock: tonight's count against tomorrow's calls. */

const bins = [
	{ part: 'Dual run capacitors, 45/5', have: 1, want: 4 },
	{ part: '30-amp contactors', have: 3, want: 3 },
	{ part: 'Flame sensors', have: 0, want: 3 },
	{ part: 'Hot surface igniters', have: 2, want: 2 },
	{ part: 'Toilet fill valves', have: 4, want: 4 },
	{ part: 'Wax rings', have: 5, want: 6 },
	{ part: '¾" ball valves', have: 1, want: 5 },
	{ part: 'Condensate pumps', have: 1, want: 1 },
] as const

const tomorrow = [
	[
		'8:00',
		'Furnace lights, then drops out',
		'Flame sensor. Rennick’s van has none.',
	],
	[
		'10:30',
		'Condenser hums, fan won’t start',
		'Capacitor. One left, and it’s the right one.',
	],
	['1:00', 'Main shutoff frozen open', '¾" ball valve. Last one.'],
] as const

/* Tune-ups fill the weeks breakdowns leave empty. */

const weeks: ReadonlyArray<readonly [tuneups: number, breakdowns: number]> = [
	[12, 5],
	[16, 4],
	[20, 4],
	[22, 3],
	[22, 4],
	[21, 5],
	[21, 5],
	[19, 7],
	[17, 9],
	[15, 11],
	[12, 14],
	[9, 17],
	[4, 22],
	[2, 24],
	[0, 26],
	[0, 26],
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="plumbers-hvac"
				action="Build a booking tool"
				lead="Ask your AI agent to build an after-hours booking tool with Kody. Tell it what wakes the on-call plumber and what waits until morning. Changing the rotation? Send it the new schedule."
				layout="cinema"
				backdrop={{
					src: '/images/for/plumbers-hvac.webp',
					alt: 'Boone arrives with his toolbox and a service van on a rainy night',
					position: '60% 62%',
				}}
				visual={
					<ol
						css={{
							display: 'flex',
							flexWrap: 'wrap',
							justifyContent: 'flex-end',
							gap: spacing.sm,
							'& li': {
								padding: `${spacing.sm} ${spacing.md}`,
								background: 'rgb(8 20 32 / .76)',
								borderRadius: '.5rem',
								backdropFilter: 'blur(14px)',
								boxShadow: 'inset 0 0 0 1px #ffffff35',
								animation: `${callIn} .55s ease-out backwards`,
							},
							'& li:nth-child(2)': { animationDelay: '.65s' },
							'& li:last-child': { animationDelay: '1.3s' },
							'& b': {
								color: signal,
								fontVariantNumeric: 'tabular-nums',
								marginRight: spacing.sm,
							},
						}}
					>
						<li>
							<b>2:07</b> “It’s flooding.”
						</li>
						<li>
							<b>2:12</b> Water shut off
						</li>
						<li>
							<b>2:21</b> Boone dispatched
						</li>
					</ol>
				}
			/>
			<ForSection
				title="You decide what wakes Boone up"
				lead="Set the rules for your on-call tech. A handle in line with the pipe puts the call through. A handle across it holds the visit until morning."
			>
				<div>
					<ul css={manifoldCss}>
						{calls.map((item) => (
							<li key={item.call} css={branchCss}>
								<h3>{item.call}</h3>
								<QuarterTurn call={item.call} open={item.open} />
								<div css={outcomeCss}>
									<p className="wake">
										<strong>Boone’s phone rings.</strong> {item.wake}
									</p>
									<p className="hold">
										<strong>Holds till morning.</strong> {item.hold}
									</p>
								</div>
							</li>
						))}
					</ul>
					<p css={gasCss}>
						A gas smell doesn’t get a handle. They’re told to get out and call
						the gas company from outside, and then your phone rings.
					</p>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Good, better, best, from what you said at the tank"
			>
				<div css={quoteLayoutCss}>
					<div css={dictationCss}>
						<p className="said">
							“Fifty-gallon gas, fourteen years old, rusted through at the
							bottom seam. Flue’s fine. No expansion tank and there’s a check
							valve at the meter. Shutoff’s a gate valve and it’s junk.”
						</p>
						<p>
							That’s Boone, talking with a flashlight in one hand. By the time
							he’s up the basement stairs there are three prices on her phone,
							built from your price book and what your supply house charged last
							week.
						</p>
						<p>
							She taps the middle one, signs, and pays the deposit. Nobody
							priced a repair, because you told it once that a tank leaking at
							the seam doesn’t get one.
						</p>
					</div>
					<ul css={optionsCss}>
						{options.map((option) => (
							<li key={option.name}>
								<svg
									viewBox="0 0 140 185"
									preserveAspectRatio="xMidYMax meet"
									aria-hidden="true"
								>
									{option.art}
								</svg>
								<div>
									<h3>{option.name}</h3>
									<p className="price">{option.price}</p>
									<p>{option.body}</p>
									{'picked' in option ? (
										<p className="picked">She picked this one</p>
									) : null}
								</div>
							</li>
						))}
					</ul>
				</div>
			</ForSection>

			<ForSection
				title="The van gets checked against tomorrow, tonight"
				lead="Techs say what they used when they close a job. That’s the whole inventory system. The count gets compared with what tomorrow’s calls sound like, and the short list goes to the counter before it opens."
			>
				<div css={vanLayoutCss}>
					<div css={rackCss}>
						<h3>Rennick’s van, 6:15 p.m.</h3>
						<ul>
							{bins.map((bin) => {
								const short = bin.have * 2 < bin.want
								return (
									<li key={bin.part} className={short ? 'short' : undefined}>
										<span>{bin.part}</span>
										<b>
											{bin.have} of {bin.want}
										</b>
									</li>
								)
							})}
						</ul>
					</div>
					<div css={jobsCss}>
						<h3>What he’s walking into</h3>
						<ol>
							{tomorrow.map(([time, job, part]) => (
								<li key={time}>
									<b>{time}</b>
									<p>
										<strong>{job}</strong>
										{part}
									</p>
								</li>
							))}
						</ol>
						<p css={counterCss}>
							<strong>Sent to the supply house</strong>3 flame sensors, 3
							capacitors 45/5, 4 ball valves ¾". Will call at 6:45, on the shop
							account. It’s on his way to the furnace.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Sell April before the first 90-degree day"
				lead="You know what June looks like. Plan customers need to be renewed and on the board while the phones are still quiet."
			>
				<figure css={seasonCss}>
					<div
						role="img"
						aria-label="Sixteen weeks from March through June for a shop that runs 26 calls a week. Tune-ups fill March, April and early May, then taper to zero as breakdown calls climb to 26 a week after the first 90-degree day in June."
						css={chartCss}
					>
						{weeks.map(([tune, broke], i) => (
							<div
								key={i}
								className={i === 12 ? 'week hot' : 'week'}
								style={
									{
										'--tune': `${tune}`,
										'--broke': `${broke}`,
									} as CSSProperties
								}
							>
								<i className="tune" />
								<i className="broke" />
							</div>
						))}
						<span className="note">First 90° day</span>
					</div>
					<div css={monthsCss} aria-hidden="true">
						<span>March</span>
						<span>April</span>
						<span>May</span>
						<span>June</span>
					</div>
					<figcaption css={keyCss}>
						<span>
							<i className="tune" /> Tune-ups for plan customers
						</span>
						<span>
							<i className="broke" /> Breakdown calls
						</span>
						<span>
							An example shop with three techs and room for 26 calls a week
						</span>
					</figcaption>
				</figure>
				<div css={renewalCss}>
					<blockquote>
						“Hi Mrs. Abernathy, your plan renews March 12. Want the same Tuesday
						morning as last spring? Delphine wrote down that your condenser’s
						getting loud, so she’ll bring her gauges and look at the fan motor.”
					</blockquote>
					<div>
						<h3>Every renewal comes with a reason</h3>
						<p>
							The note your tech left last year goes into this year’s message.
							Customers who say yes get a slot near the other tune-ups on their
							side of town.
						</p>
						<p>
							The ones with a card that expired, or a system old enough to
							discuss, land on a short list for you to call yourself.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Billed by the truck, the user and the phone call"
				lead="That’s how the software for your trade gets priced, so hiring a tech or having a cold snap raises the bill. Describe how your shop runs and own what gets built from it."
			>
				<ForLedger
					rows={[
						{
							name: 'ServiceTitan',
							job: 'Dispatch board, price book, memberships, reporting for bigger shops',
							instead:
								'A board that already knows who’s on call, who can braze and who lives closest. Your techs work from a text.',
						},
						{
							name: 'Housecall Pro',
							price: 'Essentials: $149/mo billed annually, 5 users included',
							job: 'Scheduling, estimates, invoices, customer texts',
							instead:
								'Booking, reminders and invoices that follow your trip charge, your windows and your warranty rules.',
						},
						{
							name: 'Smith.ai receptionists',
							price: 'Starter: $300/month for 30 calls, then $11.50 per call',
							job: 'Someone to pick up when you can’t',
							instead:
								'Calls sorted by your rules, with the customer’s equipment and last visit already in hand.',
						},
						{
							name: 'Profit Rhino',
							job: 'A flat-rate price book for HVAC and plumbing',
							instead:
								'Your own book, repriced when the supply house raises copper, and options written from what the tech saw.',
						},
						{
							name: 'Ply',
							price:
								'Priced by number of stock locations, trucks plus warehouses',
							job: 'Truck and warehouse stock, purchase orders',
							instead:
								'A count that keeps itself from closed jobs and a counter order that’s waiting when the doors open.',
						},
					]}
					keep={[
						'QuickBooks',
						'Stripe',
						'Google Calendar',
						'Your phone number',
						'Your supply house account',
						'Your financing lender',
					]}
					keepNote="Money still lands in the same bank account and the books still close in QuickBooks. The number on the side of the van is the one people call."
					sources={[
						{
							label: 'Housecall Pro',
							href: 'https://www.housecallpro.com/pricing/',
						},
						{
							label: 'Smith.ai',
							href: 'https://smith.ai/pricing/receptionists',
						},
						{ label: 'Ply', href: 'https://www.getply.com/pricing/' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="plumbers-hvac"
				title="Start with last night’s calls"
				growth="Tell your agent what the crew needs next. A photo from the customer can help prepare a parts list, a quote and a reminder for next year’s service."
				prompt="Make an after-hours form that collects the address, issue and a photo. Use my on-call rules to suggest who gets each job. Let me test it on last week’s calls."
				requirements="Ask for service areas, on-call rotation, timezone, escalation policy and the fields dispatch requires. Make the photo optional. Separate urgent calls from next-day bookings using only our written rules. Show the proposed technician, reason and fallback when nobody is available."
				testCase="Replay a routine call, an urgent call during a shift change and an incomplete address. Escalate uncertainty to the dispatcher. Don’t give repair instructions, promise an arrival time or contact a technician."
			/>
		</ForPage>
	)
}

const manifoldCss: CSSObject = { display: 'grid' }
const branchCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) 12.5rem minmax(0, 1.25fr)',
	columnGap: spacing.lg,
	alignItems: 'center',
	paddingBlock: spacing.sm,
	'& h3': {
		fontSize: '1.2rem',
		fontWeight: 620,
		lineHeight: 1.3,
		textAlign: 'right',
	},
	'& .wake, &:has(input:checked) .hold': { display: 'none' },
	'&:has(input:checked) .wake': { display: 'block' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: '7rem minmax(0, 1fr)',
		columnGap: spacing.md,
		rowGap: spacing.sm,
		paddingBlock: spacing.md,
		'& h3': { textAlign: 'left', gridColumn: 2, gridRow: 1 },
		'& label': { gridColumn: 1, gridRow: 1 },
	},
}
const valveCss: CSSObject = {
	position: 'relative',
	display: 'block',
	cursor: 'pointer',
	borderRadius: 8,
	'& input': {
		position: 'absolute',
		inset: 0,
		width: '100%',
		height: '100%',
		margin: 0,
		opacity: 0,
		cursor: 'pointer',
	},
	'&:has(input:focus-visible)': {
		outline: '3px solid var(--for-accent)',
		outlineOffset: 3,
	},
	'& svg': { display: 'block', width: '100%', overflow: 'visible' },
	'& .handle': {
		transformOrigin: '100px 54px',
		transform: 'rotate(-90deg)',
		transition: 'transform .3s cubic-bezier(.3, 0, .2, 1)',
	},
	'& .run': { opacity: 0, transition: 'opacity .25s ease' },
	'& input:checked + svg .handle': { transform: 'none' },
	'& input:checked + svg .run': { opacity: 1 },
}
const outcomeCss: CSSObject = {
	minHeight: '6.5rem',
	display: 'grid',
	alignItems: 'center',
	color: colors.textMuted,
	'& strong': { color: colors.text },
	'@media (max-width: 760px)': { gridColumn: '1 / -1', minHeight: 0 },
}
const gasCss: CSSObject = {
	maxWidth: '40rem',
	marginTop: spacing.xl,
	fontSize: '1.12rem',
	fontWeight: 600,
}

const quoteLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .8fr) minmax(0, 1.4fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'@media (max-width: 960px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const dictationCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	color: colors.textMuted,
	'& .said': {
		fontSize: '1.3rem',
		lineHeight: 1.45,
		color: 'var(--for-accent)',
	},
}
const optionsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	'& li': { display: 'grid', alignContent: 'start' },
	'& svg': {
		boxSizing: 'border-box',
		display: 'block',
		width: '100%',
		height: '15rem',
		paddingTop: spacing.sm,
		// One basement floor runs under all three heaters.
		borderBottom: '6px solid oklch(0.62 0.015 240)',
	},
	'& :where(svg path)': { fill: 'none' },
	'& .body': {
		fill: 'oklch(0.93 0.008 90)',
		stroke: 'oklch(0.42 0.02 240)',
		strokeWidth: 2.5,
	},
	'& .band': { stroke: 'oklch(0.72 0.015 240)', strokeWidth: 2.5 },
	'& .dark': { fill: 'oklch(0.32 0.02 250)' },
	'& .blue': {
		fill: 'oklch(0.55 0.13 250)',
		stroke: 'oklch(0.38 0.09 250)',
		strokeWidth: 2,
	},
	'& .pan': { fill: 'oklch(0.7 0.015 240)' },
	'& .flue': { stroke: 'oklch(0.68 0.012 240)', strokeWidth: 13 },
	'& .line': { stroke: copper, strokeWidth: 6, strokeLinejoin: 'round' },
	'& .red': { stroke: handleRed, strokeWidth: 6, strokeLinecap: 'round' },
	'& li > div': {
		display: 'grid',
		alignContent: 'start',
		gap: spacing.xs,
		padding: `${spacing.lg} ${spacing.md} 0`,
	},
	'& h3': { fontSize: '1.2rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { fontSize: '.96rem' },
	'& .price': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.9rem',
		fontWeight: 700,
		lineHeight: 1.15,
		fontVariantNumeric: 'tabular-nums',
	},
	'& .picked': { fontWeight: 650, color: 'var(--for-accent)' },
	'@media (max-width: 640px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.xl,
		'& li': { gridTemplateColumns: '7rem minmax(0, 1fr)' },
		'& svg': { height: '10rem' },
		'& li > div': { paddingTop: 0 },
	},
}

const vanLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.3 },
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const rackCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& ul': {
		display: 'grid',
		gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
		borderInline: '8px solid oklch(0.58 0.015 240)',
		background: 'oklch(0.33 0.025 245)',
		'@media (max-width: 560px)': {
			gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		},
	},
	// Hopper-front bins sitting on steel shelves.
	'& li': {
		position: 'relative',
		boxSizing: 'border-box',
		display: 'grid',
		alignContent: 'space-between',
		gap: spacing.sm,
		minHeight: '8.5rem',
		marginTop: spacing.lg,
		padding: `${spacing.lg} ${spacing.md} ${spacing.md}`,
		borderBottom: '8px solid oklch(0.58 0.015 240)',
		background: 'oklch(0.85 0.145 88)',
		clipPath:
			'polygon(5px 0, calc(100% - 5px) 0, calc(100% - 5px) 1rem, calc(100% - 5px) calc(100% - 8px), 100% calc(100% - 8px), 100% 100%, 0 100%, 0 calc(100% - 8px), 5px calc(100% - 8px))',
		color: 'oklch(0.24 0.03 80)',
		fontSize: '.9rem',
		lineHeight: 1.3,
		boxShadow: 'inset 0 10px 0 oklch(0.74 0.135 82)',
	},
	'& li b': { fontSize: '1.1rem', fontVariantNumeric: 'tabular-nums' },
	'& .short': {
		background: 'oklch(0.52 0.18 27)',
		boxShadow: 'inset 0 10px 0 oklch(0.43 0.155 27)',
		color: 'oklch(0.99 0.005 30)',
	},
}
const jobsCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& ol': { borderTop: '1px solid var(--for-line)' },
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
	},
	'& li b': {
		color: 'var(--for-accent)',
		fontVariantNumeric: 'tabular-nums',
	},
	'& li p': { color: colors.textMuted },
	'& strong': { display: 'block', color: colors.text },
}
const counterCss: CSSObject = {
	marginTop: spacing.sm,
	color: colors.textMuted,
}

const seasonCss: CSSObject = { display: 'grid', gap: spacing.sm }
const chartCss: CSSObject = {
	'--tuneFill': 'light-dark(oklch(0.62 0.1 225), oklch(0.72 0.1 220))',
	'--brokeFill': 'light-dark(oklch(0.62 0.18 35), oklch(0.7 0.16 40))',
	position: 'relative',
	display: 'grid',
	gridTemplateColumns: 'repeat(16, minmax(0, 1fr))',
	gap: `clamp(${spacing.xs}, .8vw, ${spacing.sm})`,
	alignItems: 'end',
	height: '19rem',
	borderBottom: '2px solid var(--color-text)',
	'& .week': {
		position: 'relative',
		display: 'grid',
		alignContent: 'end',
		height: '100%',
	},
	'& .week i': { display: 'block' },
	'& .week .tune': {
		height: 'calc(var(--tune) * .6rem)',
		background: 'var(--tuneFill)',
	},
	'& .week .broke': {
		height: 'calc(var(--broke) * .6rem)',
		background: 'var(--brokeFill)',
		borderTop: '3px solid var(--for-panel)',
	},
	'& .note': {
		position: 'absolute',
		top: 0,
		right: '25%',
		paddingRight: spacing.sm,
		fontWeight: 650,
	},
	'& .hot::before': {
		content: '""',
		position: 'absolute',
		top: 0,
		left: `calc(clamp(${spacing.xs}, .8vw, ${spacing.sm}) / -2 - 1px)`,
		height: '100%',
		borderLeft: '2px dashed var(--color-text)',
	},
}
const monthsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	fontWeight: 600,
}
const keyCss: CSSObject = {
	'--tuneFill': 'light-dark(oklch(0.62 0.1 225), oklch(0.72 0.1 220))',
	'--brokeFill': 'light-dark(oklch(0.62 0.18 35), oklch(0.7 0.16 40))',
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	fontSize: '.95rem',
	color: colors.textMuted,
	'& i': {
		display: 'inline-block',
		width: '.8rem',
		height: '.8rem',
		marginRight: spacing.xs,
	},
	'& .tune': { background: 'var(--tuneFill)' },
	'& .broke': { background: 'var(--brokeFill)' },
}
const renewalCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	'& blockquote': {
		fontSize: 'clamp(1.2rem, 2vw, 1.45rem)',
		lineHeight: 1.45,
	},
	'& > div': { display: 'grid', gap: spacing.sm },
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { color: colors.textMuted },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
