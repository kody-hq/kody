/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { CSSProperties, ReactNode } from 'react'
import { Checkbox } from '../../components/choice-controls.tsx'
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
	accent: ['oklch(0.43 0.13 255)', 'oklch(0.88 0.15 95)'],
	paper: ['oklch(0.965 0.005 230)', 'oklch(0.19 0.012 250)'],
	panel: ['oklch(0.93 0.11 98)', 'oklch(0.255 0.03 95)'],
}

/** Odd circuits on the left, even on the right, like the real thing. */
const circuits = [
	{
		name: 'Load calc',
		on: '102 A today, 150 A with the charger',
		off: 'Tonight, on the back of a receipt',
	},
	{
		name: 'Quote',
		on: '$1,640, sent from the driveway',
		off: 'You told her Friday',
	},
	{
		name: 'Permit packet',
		on: 'Form, one-line and calc, ready to sign',
		off: 'The city’s PDF, again',
	},
	{
		name: 'Material list',
		on: 'At will call when the counter opens',
		off: 'Find out what’s missing on the ladder',
	},
	{
		name: 'Inspection',
		on: 'Thursday, 9 to noon. She’ll be home.',
		off: 'Hold for the next available clerk',
	},
	{
		name: 'Extra work',
		on: 'Freezer outlet, $285, she texted yes',
		off: '“Didn’t we add something?”',
	},
	{
		name: 'Panel directory',
		on: 'Typed and taped inside the door',
		off: '“Lights??” in pencil, from 1994',
	},
	{
		name: 'Invoice',
		on: 'In QuickBooks the hour it passed',
		off: 'Sunday, if the game’s boring',
	},
] as const

/** Uncontrolled checkboxes and `:has()`, so it flips without JavaScript. */
function BreakerPanel() {
	return (
		<figure css={figureCss}>
			<div css={panelCss}>
				<label css={mainCss}>
					<span css={jobCss} id="ep-job">
						<b>Dvorak garage</b>
						<span>48 A charger, 28 ft run</span>
					</span>
					<Checkbox
						defaultChecked
						className="main"
						aria-label="Main breaker"
						aria-describedby="ep-main"
					/>
					<span className="breaker big" aria-hidden="true">
						<i />
						<b>200</b>
					</span>
					<span css={jobCss} className="states" id="ep-main">
						<span className="on">Main’s on. The office side is handled.</span>
						<span className="off">Main’s off. It’s all yours tonight.</span>
					</span>
				</label>
				<ul css={circuitsCss}>
					{circuits.map((circuit, index) => (
						<li key={circuit.name}>
							<label
								className={index % 2 ? 'right' : 'left'}
								style={{ '--i': String(index) } as CSSProperties}
							>
								<Checkbox
									defaultChecked
									className="circuit"
									aria-label={circuit.name}
									aria-describedby={`ep-${index}`}
								/>
								<span className="breaker" aria-hidden="true">
									<i />
								</span>
								<span className="strip" id={`ep-${index}`}>
									<b>
										<span className="num">{index + 1}</span> {circuit.name}
									</b>
									<span className="states">
										<span className="on">{circuit.on}</span>
										<span className="off">{circuit.off}</span>
									</span>
								</span>
							</label>
						</li>
					))}
				</ul>
			</div>
			<figcaption css={captionCss}>
				Flip one breaker to take a job back, or the main to take them all.
			</figcaption>
		</figure>
	)
}

/** Amps against a 200 A service. The segments are drawn to scale. */
const loads = [
	{
		amps: 81,
		name: 'The house',
		note: '2,100 sq ft, range, dryer, water heater and dishwasher, after demand factors',
		fill: 'oklch(0.5 0.13 255)',
		ink: 'oklch(0.99 0 0)',
	},
	{
		amps: 21,
		name: 'A/C',
		note: 'Off the condenser nameplate, at 100%',
		fill: 'oklch(0.36 0.09 255)',
		ink: 'oklch(0.99 0 0)',
	},
	{
		amps: 48,
		name: 'Her charger',
		note: '11,520 VA, continuous, at 100%',
		fill: 'oklch(0.86 0.16 95)',
		ink: 'oklch(0.2 0.02 95)',
	},
	{
		amps: 50,
		name: 'Still open',
		note: 'Room for the heat pump she asked about on your way out',
		fill: 'transparent',
		ink: 'var(--color-text)',
	},
] as const

const towns = [
	{
		name: 'Eastmoor',
		rule: 'Wants the load calc stapled to the front and the one-line on its own sheet.',
		result: 'That’s how the packet prints. Nobody has to remember it.',
	},
	{
		name: 'Linden Township',
		rule: 'Opens next week’s inspection slots at seven, and the good ones are gone by twenty past.',
		result:
			'Your request goes in at seven, for the morning you’re already out there.',
	},
	{
		name: 'Carrow',
		rule: 'Gives you “between eight and four” and a cell number.',
		result:
			'You get his place in line by text at half past seven, so the ladder’s up when he pulls in and you aren’t sitting in the driveway since eight.',
	},
	{
		name: 'Any of them, on a red tag',
		rule: 'Missing bushing, unlabeled circuit, box fill on the last one.',
		result:
			'Send a photo of the tag. The part lands on tomorrow’s list, the reinspection gets requested, and the general hears it from you first.',
	},
] as const

const bins: ReadonlyArray<{
	name: string
	need: string
	van: string
	short?: true
	part: ReactNode
}> = [
	{
		name: '60 A two-pole',
		need: '1',
		van: '0',
		short: true,
		part: (
			<>
				<rect x="34" y="14" width="52" height="54" rx="3" className="black" />
				<path d="M60 14V68" className="gap" />
				<rect x="42" y="30" width="36" height="13" rx="2" className="steel" />
				<rect x="40" y="54" width="14" height="7" className="copper" />
				<rect x="66" y="54" width="14" height="7" className="copper" />
			</>
		),
	},
	{
		name: '#6 THHN',
		need: '70 ft',
		van: '20 ft',
		short: true,
		part: (
			<>
				<ellipse cx="60" cy="46" rx="38" ry="20" className="wireBlack" />
				<ellipse cx="60" cy="38" rx="38" ry="20" className="wireRed" />
				<path d="M98 38Q104 52 92 66" className="wireRed" />
				<path d="M92 66 89 71" className="bare" />
			</>
		),
	},
	{
		name: '¾ in. connectors',
		need: '4',
		van: '1',
		short: true,
		part: (
			<>
				<rect x="28" y="26" width="34" height="30" rx="2" className="steel" />
				<rect x="60" y="18" width="12" height="46" rx="2" className="steelD" />
				<rect x="72" y="26" width="20" height="30" className="steel" />
				<path d="M77 26V56M82 26V56M87 26V56" className="line" />
				<circle cx="45" cy="34" r="5" className="steelD" />
				<path d="M42 34H48" className="line" />
			</>
		),
	},
	{
		name: '¾ in. EMT',
		need: '3 sticks',
		van: '4 sticks',
		part: (
			<>
				{[
					[18, 50],
					[26, 36],
					[34, 22],
				].map(([x = 0, y = 0]) => (
					<g key={y}>
						<rect x={x} y={y} width="78" height="14" className="steel" />
						<path d={`M${x} ${y + 4}H${x + 78}`} className="shine" />
						<ellipse cx={x} cy={y + 7} rx="4" ry="7" className="steelD" />
						<ellipse cx={x} cy={y + 7} rx="2" ry="4.6" className="hole" />
					</g>
				))}
			</>
		),
	},
	{
		name: '#10 green',
		need: '35 ft',
		van: '110 ft',
		part: (
			<>
				<ellipse cx="60" cy="48" rx="34" ry="18" className="wireGreen" />
				<ellipse cx="60" cy="42" rx="34" ry="18" className="wireGreen" />
				<ellipse cx="60" cy="36" rx="34" ry="18" className="wireGreen" />
			</>
		),
	},
	{
		name: 'One-hole straps',
		need: '5',
		van: '31',
		part: (
			<>
				<path
					d="M24 60V44A18 18 0 0 1 60 44V60H96"
					className="strap"
					strokeLinejoin="round"
				/>
				<ellipse cx="80" cy="60" rx="5" ry="2.6" className="hole" />
			</>
		),
	},
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				layout="tableau"
				backdrop={{ src: '/images/for/electricians.webp', alt: '' }}
				slug="electricians"
				action="Build your quoting tool"
				lead="Ask your AI agent to build a quoting tool with Kody around your panel photos and price book. When an inspector wants a new form, tell it to add that form to every local job."
				visual={<BreakerPanel />}
			/>

			<ForSection
				tone="panel"
				title="She wants a 48-amp charger. Does it fit?"
				lead="You shot the main, the stickers on the range and the dryer, and the condenser nameplate. By the time the cover’s back on, the math is waiting for you to argue with."
			>
				<figure css={busFigureCss}>
					<div
						role="img"
						aria-label="A 200 amp service: 81 amps for the house, 21 for the A/C, 48 for the charger and 50 still open"
						css={busCss}
					>
						{loads.map((load) => (
							<span
								key={load.name}
								style={{
									flexGrow: load.amps,
									background: load.fill,
									color: load.ink,
								}}
							>
								{load.amps}
							</span>
						))}
					</div>
					<div css={ticksCss} aria-hidden="true">
						<span>0</span>
						<span>50</span>
						<span>100</span>
						<span>150</span>
						<span>200 A</span>
					</div>
				</figure>
				<dl css={loadsCss}>
					{loads.map((load) => (
						<div key={load.name}>
							<dt>
								<i style={{ background: load.fill }} aria-hidden="true" />
								{load.name}, {load.amps} A
							</dt>
							<dd>{load.note}</dd>
						</div>
					))}
				</dl>
				<div css={catchesCss}>
					<div>
						<h3>It knows why you don’t pull 6/2 Romex</h3>
						<p>
							A 48-amp charger runs for hours, so it wants a 60-amp circuit, and
							6 AWG NM stops at 55. The quote prices #6 THHN in pipe before you
							have to say so.
						</p>
					</div>
					<div>
						<h3>And when the house only has 100 amps</h3>
						<p>
							She gets two prices: the service upgrade, and a charger that backs
							off when the oven’s on. Your wording explains the difference, so
							you aren’t doing it by phone at dinner.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Every inspector has a thing"
				lead="You learned them one red tag at a time. Say each one once and it’s in every packet, request and reminder for that town."
			>
				<div css={townsGridCss}>
					<ul css={townsCss}>
						{towns.map((town) => (
							<li key={town.name}>
								<h3>{town.name}</h3>
								<p>{town.rule}</p>
								<p className="result">{town.result}</p>
							</li>
						))}
					</ul>
					<PermitCard />
				</div>
			</ForSection>

			<section css={vanBandCss}>
				<div css={[wrapCss, vanCss]}>
					<div css={cabinetCss}>
						<ul>
							{bins.map((bin) => (
								<li key={bin.name} className={bin.short ? 'short' : undefined}>
									<svg viewBox="0 0 120 80" aria-hidden="true">
										{bin.part}
									</svg>
									<div>
										<h3>{bin.name}</h3>
										<p>
											Need {bin.need}, van has {bin.van}
										</p>
										<p className="tag">
											{bin.short ? 'At will call' : 'On the van'}
										</p>
									</div>
								</li>
							))}
						</ul>
					</div>
					<div css={vanCopyCss}>
						<h2>An hour round trip for three connectors</h2>
						<p>
							The approved quote becomes a pick list, less whatever’s already in
							your bins. What’s short goes to the supply house on your account
							the night before.
						</p>
						<p>
							Your helper texts “used the last ¾ connector” from the attic, and
							that’s the whole inventory system. When the counter’s out of your
							usual breaker, you hear about it before you’re standing there.
						</p>
					</div>
				</div>
			</section>

			<ForSection
				title="Load calcs, takeoffs, photos and dispatch, each with its own login"
				lead="They’re good tools built for the average shop. Yours has its own labor units, its own supply house and six inspectors with opinions."
			>
				<ForLedger
					rows={[
						{
							name: 'Kopperfield',
							price:
								'Residential Pro: $44.99/mo billed annually, 3 users included',
							job: 'Load calcs, line diagrams, panel schedules from photos',
							instead:
								'The calc starts from your panel photo and carries straight on into the quote, the permit packet and the directory on the door.',
						},
						{
							name: 'TurboBid',
							price:
								'Electrical estimating: $165 monthly subscription plus a $350 setup fee',
							job: 'Takeoffs, assemblies and labor units',
							instead:
								'Your assemblies and your labor units, corrected by what the last crawlspace really took.',
						},
						{
							name: 'CompanyCam',
							price: 'Core: $63/mo billed annually, 1 user included',
							job: 'Job photos, sorted by address',
							instead:
								'Rough-in photos filed by room before the drywall goes up, so “where’s that box?” has an answer two years later.',
						},
						{
							name: 'Housecall Pro',
							price: 'Essentials: $149/mo billed annually, 5 users included',
							job: 'Scheduling, dispatch, estimates and invoices',
							instead:
								'A schedule built around inspection windows and power shutoffs, sent to your crew as a text.',
						},
					]}
					keep={[
						'QuickBooks',
						'Stripe',
						'Google Calendar',
						'Your supply house account',
						'The city’s permit portal',
						'Your phone number',
					]}
					keepNote="Your books, card payments, supplier pricing and permit accounts stay put. Kody works through them, and your customers keep calling the number on the truck."
					sources={[
						{
							label: 'Kopperfield',
							href: 'https://www.kopperfield.com/pricing',
						},
						{
							label: 'TurboBid',
							href: 'https://www.turbobid.com/products/turbobid-electrical-estimating-monthly-subscription',
						},
						{ label: 'CompanyCam', href: 'https://companycam.com/pricing' },
						{
							label: 'Housecall Pro',
							href: 'https://www.housecallpro.com/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="electricians"
				title="Start with one charger quote"
				growth="Tell your agent what happens after a quote is accepted. It can prepare a parts list, pull together permit paperwork and turn your final notes into a bill."
				prompt="Make a draft EV charger quote from my site notes, photos and rates. Ask for missing measurements and leave load calculations and the final signoff to me."
				requirements="Ask for the job address, charger model, measured run, site conditions, labor rates, price book and local permit fees. List confirmed quantities, rates and exclusions separately. Leave electrical capacity, equipment sizing and compliance decisions to the licensed electrician."
				testCase="Use a job with a missing measurement and an unreadable panel label. Show what still needs verification and keep the quote incomplete. Never file a permit or treat a photo as approval to proceed."
			/>
		</ForPage>
	)
}

function PermitCard() {
	return (
		<svg
			viewBox="0 0 400 520"
			role="img"
			aria-label="A permit card taped to a garage window, signed off for rough-in and service, with the final set for Tuesday between eight and ten"
			css={permitCss}
		>
			<g transform="rotate(-1.6 200 260)">
				<rect x="24" y="28" width="352" height="470" rx="4" className="card" />
				<path d="M24 28H376V106H24Z" className="head" />
				<text x="46" y="64" className="title">
					Electrical permit
				</text>
				<text x="46" y="90" className="sub">
					Post where the inspector can see it
				</text>
				<text x="46" y="144" className="label">
					Job
				</text>
				<text x="46" y="170" className="value">
					Service change and charger
				</text>
				<path d="M46 188H354M46 284H354M46 380H354" className="rule" />
				<text x="46" y="218" className="label">
					Rough-in
				</text>
				<text x="46" y="246" className="value">
					Approved
				</text>
				<path
					d="M212 250C222 214 236 214 230 240S246 236 252 226 258 250 270 232 280 246 292 230 302 246 336 222"
					className="ink"
				/>
				<text x="46" y="314" className="label">
					Service
				</text>
				<text x="46" y="342" className="value">
					Approved
				</text>
				<path
					d="M214 338C226 306 244 312 226 332S252 344 260 322 268 348 282 326 300 344 330 318M222 350 326 338"
					className="ink"
				/>
				<text x="46" y="410" className="label">
					Final
				</text>
				<text x="46" y="438" className="value">
					Tuesday, 8 to 10
				</text>
				<text x="46" y="468" className="sub">
					Homeowner confirmed. Dog’s out back.
				</text>
			</g>
			<rect
				x="274"
				y="4"
				width="96"
				height="32"
				className="tape"
				transform="rotate(5 322 20)"
			/>
		</svg>
	)
}

const ink = 'oklch(0.24 0.02 250)'

const throwLeft = keyframes({ from: { transform: 'translateX(0)' } })
const figureCss: CSSObject = { display: 'grid', minWidth: 0 }
const panelCss: CSSObject = {
	'--panel-off': 'light-dark(#d0d4d7, #2b343d)',
	'--panel-metal': 'light-dark(#c2c7cd, #48525c)',
	'--panel-shade': 'light-dark(#a1a8ae, #343e49)',
	position: 'relative',
	display: 'grid',
	gap: spacing.md,
	padding: `${spacing.lg} clamp(${spacing.sm}, 2vw, ${spacing.lg})`,
	background:
		'linear-gradient(120deg, var(--panel-metal), var(--panel-shade) 45%, var(--panel-metal))',
	'&::before, &::after': {
		content: '""',
		position: 'absolute',
		left: '.6rem',
		right: '.6rem',
		height: '.55rem',
		background:
			'radial-gradient(circle, #41474a 16%, #e1e5e6 20%, #767e82 56%, #424749 66%, transparent 69%) left center / .55rem .55rem no-repeat, radial-gradient(circle, #41474a 16%, #e1e5e6 20%, #767e82 56%, #424749 66%, transparent 69%) right center / .55rem .55rem no-repeat',
	},
	'&::before': { top: '.53rem' },
	'&::after': { bottom: '.53rem' },
	color: `light-dark(${ink}, #f1f5f7)`,
	border: '1px solid oklch(0.58 0.012 240)',
	borderRadius: '6px',
	boxShadow:
		'inset 0 0 0 6px var(--panel-metal), 0 16px 40px #0009, 0 24px 40px -28px rgb(0 0 0 / .6)',
	'& input': {
		position: 'absolute',
		width: '1px',
		height: '1px',
		opacity: 0,
		margin: 0,
	},
	'& label': { cursor: 'pointer', position: 'relative' },
	'& .states': { display: 'grid' },
	'& .states > *': { gridArea: '1 / 1' },
	'& .off': { visibility: 'hidden' },
	'& input:not(:checked) ~ .states, & input:not(:checked) ~ .strip': {
		'& .on': { visibility: 'hidden' },
		'& .off': { visibility: 'visible' },
	},
	'&:has(.main:not(:checked)) .strip': {
		background: 'var(--panel-off)',
		'& .on': { visibility: 'hidden' },
		'& .off': { visibility: 'visible' },
	},
	'& .breaker': {
		position: 'relative',
		display: 'grid',
		alignItems: 'center',
		background: 'oklch(0.23 0.008 250)',
		borderRadius: '3px',
		boxShadow: 'inset 0 1px 0 oklch(0.42 0.01 250)',
	},
	// The slot shows green behind a closed breaker.
	'& .breaker::before': {
		content: '""',
		position: 'absolute',
		insetInline: '.5rem',
		top: 'calc(50% - .85rem)',
		height: '1.7rem',
		borderRadius: '2px',
		background: 'oklch(0.12 0.005 250)',
	},
	'& input:checked + .breaker::before': {
		background: 'linear-gradient(0deg,#379143,#70ca70)',
		boxShadow: 'inset 0 1px 4px rgb(0 0 0 / .5)',
	},
	'&:has(.main:not(:checked)) .circuit + .breaker::before': {
		background: 'oklch(0.12 0.005 250)',
	},
	'& .breaker > i': {
		position: 'absolute',
		top: 'calc(50% - .75rem)',
		left: '.6rem',
		width: '1.35rem',
		height: '1.5rem',
		borderRadius: '2px',
		background:
			'repeating-linear-gradient(90deg, transparent 0 3px, rgb(0 0 0 / .22) 3px 4px), linear-gradient(90deg, oklch(0.52 0.01 250), oklch(0.38 0.01 250) 45%, oklch(0.46 0.01 250))',
		boxShadow: '0 1px 3px rgb(0 0 0 / .6)',
		transition: 'transform .13s cubic-bezier(.5, 0, .2, 1.5), filter .12s',
	},
	'& label:hover .breaker > i': { filter: 'brightness(1.32)' },
	'& input:focus-visible + .breaker': {
		outline: '3px solid oklch(0.45 0.18 255)',
		outlineOffset: '2px',
	},
}
const mainCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) 7.4rem minmax(0, 1fr)',
	alignItems: 'center',
	gap: spacing.md,
	'& .big': { height: '4.6rem' },
	'& .big::before': { insetInline: '.6rem 3.1rem' },
	'& .big > i': { width: '1.8rem', left: '.7rem' },
	'& .big > b': {
		position: 'absolute',
		right: '.6rem',
		fontSize: '1.05rem',
		color: 'oklch(0.96 0 0)',
	},
	'& input:checked + .big > i': { transform: 'translateX(1.7rem)' },
	'@media (max-width: 520px)': {
		gridTemplateColumns: 'minmax(0, 1fr) 6.8rem minmax(0, 1fr)',
		gap: spacing.sm,
	},
}
const jobCss: CSSObject = {
	fontSize: '.875rem',
	lineHeight: 1.35,
	'&:first-of-type': { display: 'grid', textAlign: 'right' },
}
const circuitsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: spacing.xs,
	'& li, & label': { display: 'grid' },
	'& label': { minHeight: '5.4rem' },
	'& .left': { gridTemplateColumns: 'minmax(0, 1fr) 4rem' },
	'& .right': { gridTemplateColumns: '4rem minmax(0, 1fr)' },
	'& .left .breaker': { order: 2 },
	// Closed is always toward the middle, on both sides of the bus.
	'& .left input:checked + .breaker > i': {
		transform: 'translateX(1.45rem)',
		animation: `${throwLeft} .16s cubic-bezier(.5, 0, .2, 1.5) calc(.5s + var(--i) * .16s) backwards`,
	},
	'& .right .breaker > i': { left: 'auto', right: '.6rem' },
	'& .right input:checked + .breaker > i': {
		transform: 'translateX(-1.45rem)',
		animation: `${throwLeft} .16s cubic-bezier(.5, 0, .2, 1.5) calc(.5s + var(--i) * .16s) backwards`,
	},
	'& .strip': {
		display: 'grid',
		alignContent: 'center',
		gap: '2px',
		padding: `${spacing.sm} ${spacing.md}`,
		background: 'light-dark(oklch(0.975 0.004 95), #20282f)',
		fontSize: '.875rem',
		lineHeight: 1.3,
		transition: 'background .15s',
	},
	'& input:not(:checked) ~ .strip': { background: 'var(--panel-off)' },
	'& .strip b': { fontSize: '.98rem' },
	'& .num': { color: 'var(--for-accent)' },
	'@media (max-width: 520px)': {
		'& .left': { gridTemplateColumns: 'minmax(0, 1fr) 3.3rem' },
		'& .right': { gridTemplateColumns: '3.3rem minmax(0, 1fr)' },
		'& .breaker > i': { width: '1.05rem' },
		'& .left input:checked + .breaker > i': {
			transform: 'translateX(1.05rem)',
		},
		'& .right input:checked + .breaker > i': {
			transform: 'translateX(-1.05rem)',
		},
		'& .strip': { padding: spacing.sm, fontSize: '.82rem' },
		'& .strip b': { fontSize: '.9rem' },
	},
}
const captionCss: CSSObject = {
	marginTop: spacing.md,
	fontSize: '.95rem',
	color: '#fff',
	textShadow: '0 1px 5px #000',
	textAlign: 'center',
	textWrap: 'balance',
}

const busFigureCss: CSSObject = { display: 'grid', gap: spacing.sm }
const busCss: CSSObject = {
	display: 'flex',
	height: 'clamp(4.5rem, 10vw, 7.5rem)',
	border: `2px solid ${colors.text}`,
	'& span': {
		flexBasis: 0,
		minWidth: 0,
		display: 'flex',
		alignItems: 'flex-end',
		padding: `clamp(${spacing.xs}, 1vw, ${spacing.md})`,
		boxSizing: 'border-box',
		fontFamily: 'var(--font-display)',
		fontWeight: 700,
		fontSize: 'clamp(1.35rem, 4.4vw, 3.2rem)',
		lineHeight: 0.9,
		letterSpacing: '-0.04em',
	},
	'& span + span': { borderLeft: `2px solid ${colors.text}` },
}
const ticksCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	fontSize: '.9rem',
	fontWeight: 600,
	fontVariantNumeric: 'tabular-nums',
	// Zero-width slots keep each number centered on its true position.
	'& span': {
		width: 0,
		display: 'flex',
		justifyContent: 'center',
		whiteSpace: 'nowrap',
	},
	'& span:first-of-type': { justifyContent: 'flex-start' },
	'& span:last-of-type': { justifyContent: 'flex-end' },
}
const loadsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	gap: `${spacing.lg} ${spacing.xl}`,
	'& dt': {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.sm,
		fontWeight: 650,
	},
	'& dt i': {
		width: '.85rem',
		height: '.85rem',
		boxSizing: 'border-box',
		border: `2px solid ${colors.text}`,
	},
	'& dd': { fontSize: '.95rem', lineHeight: 1.5 },
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
	'@media (max-width: 480px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const catchesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing.xl} * 3))`,
	'& > div': { display: 'grid', alignContent: 'start', gap: spacing.sm },
	'& h3': { fontSize: '1.45rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { maxWidth: '34rem' },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const townsGridCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing.xl} * 3))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const townsCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& li': { display: 'grid', gap: spacing.xs },
	'& h3': { fontSize: '1.35rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted, maxWidth: '40rem' },
	'& .result': { color: colors.text, fontWeight: 550 },
}
const permitCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '27rem',
	justifySelf: 'center',
	'& .card': { fill: 'oklch(0.84 0.11 62)' },
	'& .head': { fill: 'oklch(0.3 0.04 50)' },
	'& text': { fill: ink, fontFamily: 'inherit' },
	'& .title': {
		fill: 'oklch(0.98 0.01 80)',
		fontFamily: 'var(--font-display)',
		fontSize: 28,
		fontWeight: 700,
	},
	'& .sub': { fontSize: 15 },
	'& .head ~ .title + .sub': { fill: 'oklch(0.92 0.03 70)' },
	'& .label': { fontSize: 15, fontWeight: 600 },
	'& .value': { fontSize: 21, fontWeight: 650 },
	'& .rule': { stroke: 'oklch(0.3 0.04 50 / .45)', strokeWidth: 1.5 },
	'& .ink': {
		fill: 'none',
		stroke: 'oklch(0.4 0.17 262)',
		strokeWidth: 3,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& .tape': { fill: 'oklch(0.55 0.13 255)' },
}

const vanBandCss: CSSObject = {
	borderTop: '1px solid var(--for-line)',
	borderBottom: '1px solid var(--for-line)',
}
const vanCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)',
	alignItems: 'center',
	gap: `${spacing.xl} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 900px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > :last-child': { order: -1 },
	},
}
const vanCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.08rem', color: colors.textMuted },
}
const cabinetCss: CSSObject = {
	padding: spacing.sm,
	background: 'oklch(0.4 0.09 255)',
	color: ink,
	borderRadius: '4px',
	'& ul': {
		display: 'grid',
		gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
		gap: spacing.sm,
	},
	'& li': {
		display: 'grid',
		gridTemplateRows: 'auto 1fr',
		background: 'oklch(0.27 0.06 255)',
	},
	'& svg': {
		display: 'block',
		width: '100%',
		maxWidth: '11rem',
		marginInline: 'auto',
	},
	// The front lip of each bin carries its label.
	'& li > div': {
		position: 'relative',
		padding: `${spacing.sm} ${spacing.md} ${spacing.md}`,
		background: 'oklch(0.9 0.012 250)',
	},
	'& .short > div': { background: 'oklch(0.88 0.15 95)' },
	'& h3': { fontSize: '1.08rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { fontSize: '.875rem', lineHeight: 1.4 },
	'& .tag': { marginTop: spacing.xs, fontWeight: 700 },
	'& .black': { fill: 'oklch(0.16 0.005 250)', stroke: 'oklch(0.5 0.01 250)' },
	'& .gap': { stroke: 'oklch(0.5 0.01 250)', strokeWidth: 2 },
	'& .steel': { fill: 'oklch(0.8 0.008 240)' },
	'& .steelD': { fill: 'oklch(0.63 0.01 240)' },
	'& .copper': { fill: 'oklch(0.68 0.12 55)' },
	'& .hole': { fill: 'oklch(0.24 0.02 250)' },
	'& .line': { stroke: 'oklch(0.45 0.01 240)', strokeWidth: 2 },
	'& .shine': { stroke: 'oklch(0.95 0.004 240)', strokeWidth: 2 },
	'& [class^="wire"], & .bare, & .strap': { fill: 'none', strokeWidth: 8 },
	'& .wireBlack': { stroke: 'oklch(0.13 0.005 250)' },
	'& .wireRed': { stroke: 'oklch(0.58 0.2 27)' },
	'& .wireGreen': { stroke: 'oklch(0.62 0.15 150)', strokeWidth: 4.5 },
	'& .bare': { stroke: 'oklch(0.72 0.12 55)', strokeWidth: 5 },
	'& .strap': { stroke: 'oklch(0.8 0.008 240)', strokeWidth: 9 },
	'@media (max-width: 560px)': {
		'& ul': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
		'& li > div': { paddingInline: spacing.sm },
	},
}
