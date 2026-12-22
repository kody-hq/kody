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
	wrapCss,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.42 0.08 205)', 'oklch(0.83 0.09 195)'],
	paper: ['oklch(0.972 0.012 200)', 'oklch(0.2 0.022 215)'],
	panel: ['oklch(0.925 0.026 198)', 'oklch(0.25 0.03 212)'],
}

const hair = {
	copper: 'oklch(0.6 0.15 47)',
	brightCopper: 'oklch(0.64 0.18 42)',
	honey: 'oklch(0.75 0.1 78)',
	platinum: 'oklch(0.88 0.04 92)',
	chestnut: 'oklch(0.42 0.075 45)',
	espresso: 'oklch(0.31 0.035 45)',
	black: 'oklch(0.26 0.015 260)',
	cherry: 'oklch(0.42 0.14 18)',
	mousy: 'oklch(0.43 0.035 65)',
} as const

const strandTones = [
	'color-mix(in oklab, var(--shade) 76%, black)',
	'color-mix(in oklab, var(--shade) 90%, black)',
	'var(--shade)',
	'color-mix(in oklab, var(--shade) 86%, white)',
	'color-mix(in oklab, var(--shade) 70%, white)',
] as const

/** Fine strands that fall together, gather a little, and end unevenly. */
const strands = Array.from({ length: 120 }, (_, i) => {
	const t = i / 119
	const x = 1.5 + t * 97
	const mid = x + Math.sin(t * 5 + 1) * 1.6 + ((i * 7) % 5) * 0.5 - 1
	const tip = 50 + (x - 50) * 0.93 + Math.sin(t * 21) * 1.8
	const end = 97 - Math.abs(t - 0.46) * 9 - ((i * 37) % 17) * 0.55
	return {
		tone: (i * 2 + Math.floor(i / 7)) % 5,
		path: `M${x.toFixed(1)} -2C${(mid + 2).toFixed(1)} 26 ${(mid - 2).toFixed(1)} 62 ${tip.toFixed(1)} ${end.toFixed(1)}`,
	}
})

/** Drawn once per page; every lock reuses it in its own `--shade`. */
function HairDefs() {
	return (
		<svg aria-hidden="true" width="0" height="0" css={defsCss}>
			<g id="salon-hair" fill="none" strokeLinecap="round">
				<path
					d="M-1 -2H101C101 30 98 60 96 86Q74 93 52 92T4 86C2 60 -1 30 -1 -2Z"
					style={{ fill: strandTones[1], transition: 'fill .5s ease' }}
				/>
				{strandTones.map((tone, i) => (
					<path
						key={tone}
						d={strands
							.filter((strand) => strand.tone === i)
							.map((strand) => strand.path)
							.join('')}
						vectorEffect="non-scaling-stroke"
						style={{
							stroke: tone,
							strokeWidth: `calc(var(--strand, 2.5px) * ${1 - i * 0.17})`,
							transition: 'stroke .5s ease',
						}}
					/>
				))}
			</g>
		</svg>
	)
}

function Strands(props: { shade: string }) {
	return (
		<svg
			viewBox="0 0 100 100"
			preserveAspectRatio="none"
			style={{ '--shade': props.shade } as CSSProperties}
		>
			<use href="#salon-hair" />
		</svg>
	)
}

/** A lock of hair in one shade, with natural roots growing in from the top. */
function Lock(props: { shade: string; roots?: number }) {
	return (
		<div aria-hidden="true" css={lockCss}>
			<Strands shade={props.shade} />
			{props.roots ? (
				<div
					css={rootsCss}
					style={{ '--roots': `${props.roots}%` } as CSSProperties}
				>
					<Strands shade={hair.mousy} />
				</div>
			) : null}
		</div>
	)
}

/** Quarter hours after noon, placed in the book under the stylist's name. */
const bookings = [
	{ who: 'Imogen', what: 'foils on', at: 1, to: 5, col: 2, shade: 'platinum' },
	{ who: 'Joss', what: 'fringe', at: 5, to: 8, col: 2, shade: 'black' },
	{ who: 'Imogen', what: 'blowout', at: 8, to: 12, col: 2, shade: 'platinum' },
	{ who: 'Carys', what: 'copper', at: 13, to: 19, col: 2, shade: 'copper' },
	{ who: 'Tove', what: 'long layers', at: 0, to: 5, col: 3, shade: 'honey' },
	{ who: 'Noor', what: 'cut, gloss', at: 9, to: 14, col: 3, shade: 'cherry' },
	{ who: 'Greer', what: 'gloss', at: 15, to: 20, col: 3, shade: 'chestnut' },
	{ who: 'Amir', what: 'skin fade', at: 0, to: 3, col: 4, shade: 'black' },
	{ who: 'Walk-in', what: 'cut', at: 4, to: 7, col: 4, shade: 'espresso' },
	{ who: 'Osei', what: 'taper', at: 8, to: 11, col: 4, shade: 'black' },
	{ who: 'Bram', what: 'cut, beard', at: 13, to: 17, col: 4, shade: 'copper' },
] as const

function span(at: number, to: number, col: number): CSSProperties {
	return { gridRow: `${at + 2} / ${to + 2}`, gridColumn: col }
}

function AppointmentBook() {
	return (
		<figure css={bookFigureCss}>
			<div
				css={bookCss}
				role="img"
				aria-label="An afternoon appointment book for three chairs, drawn as locks of hair in each client’s color. Wanda’s canceled 2:15 with Bettina is now Noor’s cut and gloss. Joss has a fringe trim while Imogen is under foils."
			>
				{['Yuki', 'Bettina', 'Dre'].map((name, i) => (
					<p key={name} css={stylistCss} style={{ gridColumn: i + 2 }}>
						{name}
					</p>
				))}
				{['12', '1', '2', '3', '4'].map((hour, i) => (
					<p
						key={hour}
						css={hourCss}
						style={{ gridRow: `${i * 4 + 2} / span 4` }}
					>
						{hour}
					</p>
				))}
				<div css={foilCss} style={span(5, 8, 2)} />
				<p css={lunchCss} style={span(6, 8, 3)}>
					Lunch, really
				</p>
				<div css={canceledCss} style={span(9, 14, 3)}>
					<s>Wanda, roots</s>
					<span>canceled</span>
				</div>
				{bookings.map((booking) => (
					<div
						key={`${booking.who}-${booking.at}`}
						css={[
							bookingCss,
							booking.who === 'Joss' && tuckedCss,
							booking.who === 'Noor' && filledCss,
						]}
						style={span(booking.at, booking.to, booking.col)}
					>
						<p>
							<b>{booking.who}</b> {booking.what}
						</p>
						<Lock shade={hair[booking.shade]} />
					</div>
				))}
			</div>
			<figcaption css={captionCss}>
				Wanda canceled at 11:08. Noor said yes at 11:19. Joss got a fringe trim
				while Imogen sat under foils.
			</figcaption>
		</figure>
	)
}

const waitlist = [
	{
		who: 'Pilar',
		shade: hair.platinum,
		wants: 'Going from box black to blonde',
		why: 'That’s a five-hour correction. It gets a consult, and it never gets squeezed into 75 minutes.',
	},
	{
		who: 'Eun-ji',
		shade: hair.espresso,
		wants: 'Cut, any day this week',
		why: 'She only sees Yuki. Offering her Bettina would be awkward for everybody.',
	},
	{
		who: 'Noor',
		shade: hair.cherry,
		wants: 'Cut and gloss with Bettina',
		why: 'Works two blocks away, fits in 75 minutes, and has waited since the 3rd. She gets the first text.',
		picked: true,
	},
	{
		who: 'Lachlan',
		shade: hair.copper,
		wants: 'Beard trim, flexible',
		why: 'He’d fit, but he’d leave 45 minutes empty behind him. He hears about it if Noor passes.',
	},
] as const

type Dollop = { tube: string; grams: number; color: string }
const mixes: ReadonlyArray<{
	label: string
	shade: string
	tubes: ReadonlyArray<Dollop>
	developer: number
	minutes: string
	note: string
}> = [
	{
		label: 'Same as last time',
		shade: hair.copper,
		tubes: [
			{ tube: '7C', grams: 30, color: 'oklch(0.66 0.15 50)' },
			{ tube: '6N', grams: 15, color: 'oklch(0.5 0.05 60)' },
		],
		developer: 45,
		minutes: '35 minutes',
		note: 'Carys said it “finally stopped going pink” in October, so this is the one to repeat.',
	},
	{
		label: 'A touch brighter',
		shade: hair.brightCopper,
		tubes: [
			{ tube: '7C', grams: 27, color: 'oklch(0.66 0.15 50)' },
			{ tube: '7CR', grams: 10, color: 'oklch(0.58 0.19 34)' },
			{ tube: '6N', grams: 8, color: 'oklch(0.5 0.05 60)' },
		],
		developer: 45,
		minutes: '35 minutes',
		note: 'Saved as a new version beside October’s. If she misses the old one, you still have it to the gram.',
	},
	{
		label: 'Twelve weeks grown out',
		shade: hair.copper,
		tubes: [
			{ tube: '7C', grams: 40, color: 'oklch(0.66 0.15 50)' },
			{ tube: '6N', grams: 20, color: 'oklch(0.5 0.05 60)' },
		],
		developer: 60,
		minutes: '35 minutes, then gloss the ends',
		note: 'A bigger bowl, and 30 more minutes on the book so your 4:45 doesn’t pay for it. That empties the 7C, so two tubes go on Thursday’s order.',
	},
]

const dollopSpots = [
	[196, 172],
	[278, 218],
	[190, 258],
] as const

function ScaleAndBowl(props: { mix: (typeof mixes)[number] }) {
	const total = props.mix.tubes.reduce(
		(sum, tube) => sum + tube.grams,
		props.mix.developer,
	)
	return (
		<svg
			viewBox="0 0 440 460"
			role="img"
			aria-label={`A tint bowl on a scale reading ${total} grams, seen from above`}
			css={bowlCss}
		>
			<rect x="52" y="36" width="336" height="404" rx="34" className="scale" />
			<rect x="60" y="42" width="320" height="386" rx="28" className="top" />
			<rect x="150" y="378" width="140" height="40" rx="8" className="screen" />
			<text x="220" y="406" className="grams">
				{total} g
			</text>
			<circle cx="106" cy="398" r="11" className="key" />
			<circle cx="334" cy="398" r="11" className="key" />
			<ellipse cx="226" cy="214" rx="154" ry="152" className="shadow" />
			<path
				d="M306 78 340 40Q352 28 366 40L392 66Q404 80 392 92L352 128Z"
				className="bowl"
			/>
			<circle cx="361" cy="72" r="11" className="hole" />
			<path
				d="M220 52C262 52 300 66 328 96S372 162 372 204 356 284 328 312 262 356 220 356 140 340 112 312 76 262 68 230L40 204 68 178C76 146 84 124 112 96S178 52 220 52Z"
				className="bowl"
			/>
			<circle cx="220" cy="204" r="137" className="well" />
			<circle cx="220" cy="209" r="126" className="floor" />
			<g
				className="cream"
				style={{
					transform: `scale(${(0.86 + props.mix.developer / 600).toFixed(3)})`,
				}}
			>
				<path d="M100 206C98 134 156 88 226 92S342 146 340 216 276 330 208 326 102 278 100 206Z" />
				<path
					d="M126 226C130 286 190 312 244 300S322 244 314 190M146 232C156 272 196 290 238 280M150 150C176 116 232 106 276 130"
					className="swirl"
				/>
			</g>
			{props.mix.tubes.map((tube, i) => {
				const [x, y] = dollopSpots[i] ?? dollopSpots[0]
				const size = Math.sqrt(tube.grams / 30)
				return (
					<g
						key={tube.tube}
						className="dollop"
						style={{
							transform: `translate(${x}px, ${y}px) scale(${size.toFixed(2)})`,
							color: tube.color,
						}}
					>
						<path
							d="M-42 -22C-20 -40 6 -34 30 -26M36 -20C10 -10 -20 -14 -40 0M-38 6C-12 14 14 4 38 10M34 18C14 32 -8 28 -24 30"
							className="ribbon"
						/>
						<path
							d="M-40 -26C-20 -42 6 -38 28 -31M30 -22C8 -14 -20 -18 -38 -5M-36 2C-12 9 14 -1 36 5M30 16C14 27 -8 23 -22 26"
							className="coil"
						/>
					</g>
				)
			})}
			<g transform="rotate(38 96 330)">
				<rect
					x="84"
					y="196"
					width="26"
					height="42"
					rx="3"
					className="bristle"
				/>
				<path d="M80 236H114V262L106 280H88L80 262Z" className="handle" />
				<rect
					x="89"
					y="276"
					width="16"
					height="146"
					rx="8"
					className="handle"
				/>
			</g>
		</svg>
	)
}

function FormulaCard() {
	const [picked, setPicked] = useState(0)
	const mix = mixes[picked] ?? mixes[0]!
	return (
		<div css={formulaCss}>
			<div css={formulaCopyCss}>
				<div role="group" aria-label="Choose what to mix" css={choicesCss}>
					{mixes.map((option, i) => (
						<Button
							key={option.label}
							size="sm"
							variant={i === picked ? 'primary' : 'secondary'}
							aria-pressed={i === picked}
							onClick={() => setPicked(i)}
						>
							{option.label}
						</Button>
					))}
				</div>
				<div aria-live="polite" css={mixCss}>
					<h3>Carys, copper</h3>
					<ul>
						{mix.tubes.map((tube) => (
							<li key={tube.tube}>
								<i aria-hidden="true" style={{ background: tube.color }} />
								<span>{tube.tube}</span>
								<b>{tube.grams} g</b>
							</li>
						))}
						<li>
							<i aria-hidden="true" css={creamDotCss} />
							<span>20 volume</span>
							<b>{mix.developer} g</b>
						</li>
					</ul>
					<p>{mix.minutes}.</p>
					<p>{mix.note}</p>
				</div>
			</div>
			<ScaleAndBowl mix={mix} />
			<div css={resultLockCss}>
				<Lock shade={mix.shade} />
			</div>
		</div>
	)
}

const growth = [
	{
		week: 'Day two',
		roots: 0,
		text: 'She gets the aftercare you’d have told her at the sink: cool water, the color-safe one she bought, no pool until Sunday.',
	},
	{
		week: 'Week four',
		roots: 15,
		text: '“Yuki has your usual Thursday at 3:15 on the 14th. Want it?” One reply and it’s in the book, before the good Thursdays go.',
	},
	{
		week: 'Week six',
		roots: 25,
		text: 'She’s in the chair. The formula is up, the color is on the shelf, and you’re talking about her sister’s wedding.',
	},
	{
		week: 'Week eleven',
		roots: 44,
		text: 'Only the ones who never replied. Yuki sees a short list and picks who gets a note from her. Nobody gets a coupon blast.',
	},
] as const

const deals = [
	{
		who: 'Yuki',
		deal: '“45 percent, after color comes off the top.”',
		total: '$3,200 in services',
		parts: [
			{ label: 'Yuki', amount: 1332, kind: 'hers' },
			{ label: 'Salon', amount: 1628, kind: 'house' },
			{ label: 'Color', amount: 240, kind: 'cost' },
		],
	},
	{
		who: 'Bettina',
		deal: '“45 percent, and 50 on anything past three thousand.”',
		total: '$3,600 in services',
		parts: [
			{ label: 'Bettina', amount: 1650, kind: 'hers' },
			{ label: 'Salon', amount: 1950, kind: 'house' },
		],
	},
	{
		who: 'Dre',
		deal: '“Rents the chair. $275 on Fridays, and the rest is his business.”',
		total: '$2,150 in services',
		parts: [
			{ label: 'Dre', amount: 1875, kind: 'hers' },
			{ label: 'Rent', amount: 275, kind: 'house' },
		],
	},
] as const

function dollars(amount: number) {
	return amount < 1000
		? `$${amount}`
		: `$${Math.floor(amount / 1000)},${String(amount % 1000).padStart(3, '0')}`
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<HairDefs />
			<ForHero
				slug="salons"
				action="Build your waitlist"
				lead="Tell your AI agent how you fill a cancellation. It can build a waitlist with Kody that checks service length and stylist. Then say “Check who can get here in time, too.”"
				layout="cinema"
				backdrop={{
					src: '/images/for/salons.webp',
					alt: 'Copper waves catching the last light in a salon mirror',
					position: '71% 49%',
				}}
			/>

			<section>
				<div css={[wrapCss, pickCss]}>
					<div css={pickHeadCss}>
						<h2>Bettina has 75 minutes. Who gets the text?</h2>
						<p>
							Blast the whole waitlist and six people want one chair, so five of
							them are annoyed with you. Your best receptionist would think
							about it for ten seconds and text one person. Explain how she
							picks, and every cancellation gets those ten seconds.
						</p>
						<ul css={waitlistCss}>
							{waitlist.map((client) => (
								<li
									key={client.who}
									className={'picked' in client ? 'picked' : ''}
								>
									<div css={waitLockCss}>
										<Lock shade={client.shade} />
									</div>
									<div>
										<h3>{client.who}</h3>
										<p>{client.wants}</p>
									</div>
									<p>{client.why}</p>
								</li>
							))}
						</ul>
					</div>
					<AppointmentBook />
				</div>
			</section>

			<ForSection
				tone="panel"
				title="“Just do what you did last time”"
				lead="Last time was October, and the formula is in a notebook with bleach on the cover. Say it out loud while you rinse the bowl, and it’s waiting the next time she sits down, whoever is mixing."
			>
				<FormulaCard />
			</ForSection>

			<ForSection
				title="Her roots know when she’s due"
				lead="You mean to rebook everyone at the chair. Then you’re 20 minutes behind and she’s hunting for her keys. The follow-up goes by her hair, since a pixie and a balayage don’t come due on the same day."
			>
				<ol css={growthCss}>
					{growth.map((stage) => (
						<li key={stage.week}>
							<div css={growthLockCss}>
								<Lock shade={hair.copper} roots={stage.roots} />
							</div>
							<div>
								<h3>{stage.week}</h3>
								<p>{stage.text}</p>
							</div>
						</li>
					))}
				</ol>
			</ForSection>

			<ForSection
				tone="panel"
				title="Every chair has its own deal"
				lead="You agreed to each of these over coffee, and now you rebuild them with a calculator every other Friday. Say the deal the way you’d say it to them. The math follows, and each stylist can see how you got there."
			>
				<ul css={dealsCss}>
					{deals.map((deal) => (
						<li key={deal.who}>
							<div css={dealHeadCss}>
								<h3>{deal.who}</h3>
								<p>{deal.deal}</p>
								<p>{deal.total}</p>
							</div>
							<div css={barCss}>
								{deal.parts.map((part) => (
									<p
										key={part.label}
										className={part.kind}
										style={{ flexGrow: part.amount }}
									>
										<span>{part.label}</span>
										<b>{dollars(part.amount)}</b>
									</p>
								))}
							</div>
						</li>
					))}
				</ul>
				<p css={dealNoteCss}>
					Tips and retail get their own lines. You look it over, and the totals
					go to the payroll service you already use.
				</p>
			</ForSection>

			<ForSection
				title="Add a stylist and the appointment book costs more"
				lead="Salon software tends to charge by the calendar, the user or the number of heads mixing color. Yours can be built around the three, six or eleven people who really work there."
			>
				<ForLedger
					rows={[
						{
							name: 'Vagaro',
							price:
								'Standard: regularly $30/mo, extra calendars $10 each up to 7',
							job: 'Booking, reminders, checkout',
							instead:
								'A book that knows Yuki can take a fringe trim during foils and Bettina can’t.',
						},
						{
							name: 'GlossGenius',
							price:
								'Gold: $56/mo on monthly billing, for businesses of up to 9',
							job: 'Waitlist, rebooking reminders, forms',
							instead:
								'One text to the right person on the waitlist, and rebooking timed to the haircut.',
						},
						{
							name: 'Mangomint',
							price: '$120/mo per location plus $10 per user',
							job: 'Scheduling and front desk for growing salons',
							instead:
								'The front desk’s judgment, written down, for the days nobody’s at the front desk.',
						},
						{
							name: 'SalonScale',
							price: 'Signature: $149/mo billed monthly, 4 to 7 stylists',
							job: 'Color cost by the gram',
							instead:
								'Grams saved with the formula, taken off the shelf count and out of the right paycheck.',
						},
					]}
					keep={[
						'Square or Stripe',
						'QuickBooks',
						'Google Calendar',
						'Your payroll service',
						'Your salon’s phone number',
					]}
					keepNote="The card reader stays on the counter and the money lands where it always has. Kody works with those accounts, so nobody at the shampoo bowl has to learn a new checkout."
					sources={[
						{ label: 'Vagaro', href: 'https://www.vagaro.com/pro/pricing' },
						{ label: 'GlossGenius', href: 'https://glossgenius.com/pricing' },
						{ label: 'Mangomint', href: 'https://www.mangomint.com/pricing/' },
						{ label: 'SalonScale', href: 'https://www.salonscale.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="salons"
				title="Try the next opening in your book"
				growth="Ask your agent to remember formulas, time the next booking and calculate each stylist’s share. You can run the chair from the calendar you already check."
				prompt="Compare my waitlist with gaps in Google Calendar. Match the stylist, service length and travel time. Show me who fits and draft the first text."
				requirements="Ask which calendars, service durations, cleanup buffers, stylist skills and waitlist priorities to use. Check availability, client preferences, contact consent and stated travel time. List eligible clients in order with reasons. Recheck the opening before any offer."
				testCase="Try a cancellation where one person needs a longer service, one can’t arrive in time and one fits. Show a single draft offer. If someone fills the gap, withdraw the draft without contacting anyone or moving a booking."
			/>
		</ForPage>
	)
}

const ink = 'oklch(0.24 0.025 215)'

const lockCss: CSSObject = {
	position: 'relative',
	width: '100%',
	height: '100%',
	'& svg': {
		position: 'absolute',
		inset: 0,
		width: '100%',
		height: '100%',
		display: 'block',
		overflow: 'hidden',
	},
	// The band of light that crosses healthy hair.
	'&::after': {
		content: '""',
		position: 'absolute',
		inset: '0 2% 12%',
		background:
			'linear-gradient(176deg, transparent 22%, rgb(255 255 255 / .22) 33%, transparent 46%)',
	},
}
const defsCss: CSSObject = { position: 'absolute' }
const rootsCss: CSSObject = {
	position: 'absolute',
	inset: 0,
	maskImage:
		'linear-gradient(black calc(var(--roots) - 4%), transparent calc(var(--roots) + 5%))',
}

const bookFigureCss: CSSObject = {
	'@media(min-width:901px)': { position: 'sticky', top: '6rem' },
	display: 'grid',
	gap: spacing.md,
}
const bookCss: CSSObject = {
	viewTimelineName: '--book',
	padding: `clamp(${spacing.sm}, 2vw, ${spacing.lg})`,
	borderRadius: '.35rem .8rem .8rem .35rem',
	background:
		'linear-gradient(90deg, rgb(0 0 0 / .07), transparent 6%), light-dark(#fffdf8,#24282a)',

	boxShadow:
		'inset 4px 0 var(--for-accent),0 2px 0 var(--for-line),0 4px 0 var(--for-panel),0 5px 0 var(--for-line),0 14px 28px -15px rgb(0 0 0 / .4)',
	display: 'grid',
	gridTemplateColumns: '1.5rem repeat(3, minmax(0, 1fr))',
	gridTemplateRows: 'auto repeat(20, 1.75rem)',
	columnGap: `clamp(${spacing.sm}, 1.4vw, ${spacing.md})`,
}
const stylistCss: CSSObject = {
	gridRow: 1,
	paddingBottom: spacing.sm,
	fontFamily: 'var(--font-display)',
	fontSize: '1.15rem',
	fontWeight: 650,
}
const hourCss: CSSObject = {
	gridColumn: '1 / -1',
	borderTop: '1px solid var(--for-line)',
	fontSize: '.88rem',
	fontVariantNumeric: 'tabular-nums',
	color: colors.textMuted,
}
const bookingCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gridTemplateRows: 'auto minmax(0, 1fr)',
	paddingBottom: spacing.xs,
	'& > p': {
		position: 'relative',
		zIndex: 1,
		padding: `${spacing.xs} ${spacing.sm}`,
		background: 'oklch(0.995 0.003 200)',
		color: ink,
		fontSize: '.84rem',
		lineHeight: 1.25,
		boxShadow: '0 2px 5px -1px rgb(0 0 0 / .35)',
	},
	'& b': { fontWeight: 700 },
}
const slideIn = keyframes({
	from: { opacity: 0, transform: 'translateX(12px)' },
})
const tuckedCss: CSSObject = {
	animation: `${slideIn} .55s ease-out 2.6s backwards`,
	'@supports (animation-timeline: view())': {
		animationTimeline: '--book',
		animationRange: 'cover 36% cover 43%',
		animationDuration: 'auto',
		animationDelay: '0s',
	},
	marginLeft: '24%',
	marginRight: spacing.xs,
	marginBlock: spacing.xs,
}
const fill = keyframes({
	from: { clipPath: 'inset(0 -10px 100% -10px)' },
	to: { clipPath: 'inset(0 -10px -10px -10px)' },
})
const filledCss: CSSObject = {
	animation: `${fill} 1.1s cubic-bezier(.3, 0, .2, 1) 1.7s backwards`,
	'@supports (animation-timeline: view())': {
		animationTimeline: '--book',
		animationRange: 'cover 28% cover 39%',
		animationDuration: 'auto',
		animationDelay: '0s',
	},
	'& > p': { background: 'oklch(0.38 0.075 205)', color: 'white' },
}
const vanish = keyframes({
	'0%, 78%': { opacity: 1 },
	to: { opacity: 0, transform: 'translateX(-10px)' },
})
const canceledCss: CSSObject = {
	display: 'grid',
	alignContent: 'center',
	justifyItems: 'center',
	marginBottom: spacing.xs,
	border: `2px dashed ${colors.textMuted}`,
	fontSize: '.84rem',
	textAlign: 'center',
	color: colors.textMuted,
	opacity: 0,
	animation: `${vanish} 1.7s linear backwards`,
	'@supports (animation-timeline: view())': {
		animationTimeline: '--book',
		animationRange: 'cover 12% cover 28%',
		animationDuration: 'auto',
		animationDelay: '0s',
	},
}
const foilCss: CSSObject = {
	marginBottom: spacing.xs,
	backgroundColor: 'oklch(0.82 0.008 220)',
	backgroundImage: [
		'linear-gradient(97deg, transparent 8%, rgb(255 255 255 / .75) 14%, transparent 19%, rgb(0 0 0 / .16) 31%, transparent 40%, rgb(255 255 255 / .6) 58%, transparent 70%, rgb(0 0 0 / .14) 88%, transparent)',
		'repeating-linear-gradient(178deg, rgb(255 255 255 / .55) 0 2px, transparent 5px 15px, rgb(0 0 0 / .2) 17px 18px)',
	].join(', '),
}
const lunchCss: CSSObject = {
	alignSelf: 'center',
	fontSize: '.84rem',
	textAlign: 'center',
	color: colors.textMuted,
}
const captionCss: CSSObject = {
	paddingLeft: `calc(${spacing.lg} + clamp(${spacing.sm}, 1.4vw, ${spacing.md}))`,
	fontSize: '.95rem',
	color: colors.textMuted,
}

const pickCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	alignItems: 'start',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const pickHeadCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 3.6vw, 2.8rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.08rem', color: colors.textMuted },
}
const waitlistCss: CSSObject = {
	'& li': {
		display: 'grid',
		gridTemplateColumns: '3rem minmax(0, .8fr) minmax(0, 1.2fr)',
		gap: spacing.lg,
		alignItems: 'center',
		paddingBlock: spacing.lg,
		borderBottom: '1px solid var(--for-line)',
		'@media (max-width: 560px)': {
			gridTemplateColumns: '3rem minmax(0, 1fr)',
			rowGap: spacing.sm,
			'& > div:first-of-type': { gridRow: '1 / span 2' },
			'& > p': { gridColumn: 2 },
		},
	},
	'& li:first-of-type': { borderTop: '1px solid var(--for-line)' },
	'& h3': { fontSize: '1.35rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted, fontSize: '.98rem' },
	'& .picked': {
		'& h3': { fontSize: '2.1rem', color: 'var(--for-accent)' },
		'& p': { color: colors.text },
	},
}
const waitLockCss: CSSObject = {
	'--strand': '1.5px',
	height: '5rem',
	'.picked > &': { height: '7.5rem' },
}

const formulaCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) 8.5rem',
	gap: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	alignItems: 'center',
	'@media (max-width: 900px)': {
		gridTemplateColumns: 'minmax(0, 1fr) 4.5rem',
		'& > div:first-of-type': { gridColumn: '1 / -1' },
	},
}
const formulaCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	alignSelf: 'start',
}
const choicesCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const mixCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minHeight: '24rem',
	'& h3': { fontSize: '1.7rem', fontWeight: 650, lineHeight: 1.15 },
	'& li': {
		display: 'grid',
		gridTemplateColumns: '1.6rem 1fr auto',
		gap: spacing.md,
		alignItems: 'center',
		paddingBlock: spacing.sm,
		borderBottom: '1px solid var(--for-line)',
		fontSize: '1.15rem',
		fontVariantNumeric: 'tabular-nums',
	},
	'& i': { height: '1.6rem', borderRadius: '50% 46% 52% 48%' },
	'& p + p': { color: colors.textMuted },
	'& > p:first-of-type': { fontWeight: 600 },
	'@media (max-width: 900px)': { minHeight: '22rem' },
}
const creamDotCss: CSSObject = {
	background: 'oklch(0.96 0.02 90)',
	boxShadow: 'inset 0 0 0 1px oklch(0.75 0.02 90)',
}
const resultLockCss: CSSObject = {
	'--strand': '3px',
	height: '30rem',
	'@media (max-width: 900px)': { '--strand': '2px', height: '20rem' },
}
const bowlCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'& .scale': { fill: 'oklch(0.68 0.015 210)' },
	'& .top': { fill: 'oklch(0.84 0.012 210)' },
	'& .screen': { fill: 'oklch(0.27 0.03 200)' },
	'& .grams': {
		fill: 'oklch(0.9 0.1 185)',
		fontSize: 25,
		fontWeight: 650,
		textAnchor: 'middle',
		fontVariantNumeric: 'tabular-nums',
	},
	'& .key': { fill: 'oklch(0.68 0.015 210)' },
	'& .shadow': { fill: 'oklch(0.2 0.03 210 / .28)' },
	'& .bowl': { fill: 'oklch(0.66 0.15 5)' },
	'& .hole': { fill: 'oklch(0.84 0.012 210)' },
	'& .well': { fill: 'oklch(0.5 0.14 5)' },
	'& .floor': { fill: 'oklch(0.58 0.15 5)' },
	'& .swirl': {
		fill: 'none',
		stroke: 'oklch(0.86 0.045 75)',
		strokeWidth: 7,
		strokeLinecap: 'round',
	},
	'& .cream': {
		fill: 'oklch(0.96 0.018 90)',
		transformBox: 'fill-box',
		transformOrigin: 'center',
		transition: 'transform .5s ease',
	},
	'& .dollop': { transition: 'transform .5s ease' },
	'& .ribbon': {
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 21,
		strokeLinecap: 'round',
	},
	'& .coil': {
		fill: 'none',
		stroke: 'color-mix(in oklab, currentColor 74%, white)',
		strokeWidth: 4,
		strokeLinecap: 'round',
	},
	'& .bristle': { fill: 'oklch(0.6 0.13 47)' },
	'& .handle': { fill: 'oklch(0.27 0.02 220)' },
}

const growthCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	gap: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	'& li': { display: 'grid', alignContent: 'start', gap: spacing.lg },
	'& h3': {
		fontSize: '1.4rem',
		fontWeight: 650,
		lineHeight: 1.2,
		marginBottom: spacing.sm,
	},
	'& p': { color: colors.textMuted },
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& li': { gridTemplateColumns: '5rem minmax(0, 1fr)' },
	},
}
const growthLockCss: CSSObject = {
	'--strand': '3.5px',
	height: '19rem',
	'@media (max-width: 860px)': { '--strand': '2px', height: '11rem' },
}

const dealsCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'& li': { display: 'grid', gap: spacing.md },
}
const dealHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '7rem minmax(0, 1fr) auto',
	alignItems: 'baseline',
	gap: `${spacing.xs} ${spacing.lg}`,
	'& h3': { fontSize: '1.6rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { fontSize: '1.12rem' },
	'& p + p': { fontSize: '1rem', color: colors.textMuted },
	'@media (max-width: 700px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const barCss: CSSObject = {
	display: 'flex',
	gap: spacing.xs,
	'& p': {
		flexBasis: 0,
		minWidth: 'max-content',
		display: 'grid',
		padding: `${spacing.md} ${spacing.sm}`,
		lineHeight: 1.25,
		fontVariantNumeric: 'tabular-nums',
	},
	'& span': { fontSize: '.88rem' },
	'& b': { fontSize: 'clamp(1.05rem, 2.2vw, 1.5rem)', fontWeight: 650 },
	'& .hers': { background: 'oklch(0.5 0.13 42)', color: 'white' },
	'& .house': { background: 'oklch(0.36 0.06 208)', color: 'white' },
	'& .cost': { background: 'oklch(0.88 0.045 88)', color: ink },
}
const dealNoteCss: CSSObject = { maxWidth: '38rem', color: colors.textMuted }
