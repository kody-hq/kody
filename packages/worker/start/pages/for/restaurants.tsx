/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.5 0.19 26)', 'oklch(0.77 0.14 32)'],
	paper: ['oklch(0.975 0.004 230)', 'oklch(0.2 0.012 235)'],
	panel: ['oklch(0.925 0.009 225)', 'oklch(0.255 0.015 235)'],
}

/** Printer ink and grease pencil, on paper that stays light in both themes. */
const ink = 'oklch(0.25 0.015 250)'
const redInk = 'oklch(0.48 0.2 26)'

/** Kitchen printers run two ribbons: black for the item, red for the change. */
const tickets: ReadonlyArray<{
	name: string
	from: string
	lines: ReadonlyArray<readonly [text: string, red?: boolean]>
	mark: string
	yellow?: boolean
}> = [
	{
		name: 'PRODUCE',
		from: 'Greer’s, cutoff 11 pm',
		lines: [
			['2 cs romaine'],
			['1 cs lemons'],
			['3 flat cherry tom'],
			['+1 for Friday', true],
			['4 bn tarragon'],
			['HOLD, have 6', true],
		],
		mark: 'Sent',
	},
	{
		name: '86 HALIBUT',
		from: 'Called by sauté, 8:14',
		lines: [
			['Off the POS'],
			['Off the website'],
			['Host stand told'],
			['Sub in hake', true],
		],
		mark: 'Done',
		yellow: true,
	},
	{
		name: 'SHIFT SWAP',
		from: 'Sat dinner, floor',
		lines: [
			['Wren off'],
			['Odile on'],
			['Both said yes'],
			['Odile at 36 hrs', true],
			['Rota reposted'],
		],
		mark: 'Done',
	},
	{
		name: 'PRICE CHECK',
		from: 'Thursday’s invoice',
		lines: [
			['Romaine, 24 ct'],
			['Was   $38.00'],
			['Now   $49.40', true],
			['Lemons short 1 cs'],
			['Driver signed it', true],
			['Credit asked for'],
		],
		mark: 'Your call',
		yellow: true,
	},
	{
		name: 'REVIEW, 3 STAR',
		from: 'Table 9, Tuesday',
		lines: [
			['Loved the ragu'],
			['Mains took 40 min', true],
			['Reply drafted'],
			['Owns the wait, asks them back'],
		],
		mark: 'OK it?',
	},
]

function TicketRail() {
	return (
		<div css={passCss}>
			<ul
				css={railCss}
				aria-label="Five office chores clipped to a ticket rail"
			>
				{tickets.map((ticket, index) => (
					<li key={ticket.name}>
						<div
							css={ticketCss}
							className={ticket.yellow ? 'yellow' : undefined}
							style={{ '--i': String(index) } as CSSProperties}
						>
							<p className="name">{ticket.name}</p>
							<p className="from">{ticket.from}</p>
							<ul>
								{ticket.lines.map(([text, red]) => (
									<li key={text} className={red ? 'red' : undefined}>
										{text}
									</li>
								))}
							</ul>
							<p className="mark">
								<span>{ticket.mark}</span>
							</p>
						</div>
					</li>
				))}
			</ul>
			<svg viewBox="0 0 1200 150" aria-hidden css={counterCss}>
				<path d="M0 46H1200V150H0Z" className="steel" />
				<path d="M0 46H1200V52H0Z" className="edge" />
				<path d="M0 128H1200V150H0Z" className="lip" />
				{/* Steak, resting */}
				<g transform="translate(250 82)">
					<ellipse cx="6" cy="14" rx="132" ry="28" className="shadow" />
					<ellipse rx="128" ry="30" className="china" />
					<ellipse cy="-2" rx="92" ry="19" className="well" />
					<path
						d="M-58-8C-52-24-14-28 14-24S64-14 58-4 20 8-14 7-62 4-58-8Z"
						fill="oklch(0.36 0.06 38)"
					/>
					<path
						d="M-34-20-22 5M-10-24 4 6M16-23 30 3"
						stroke="oklch(0.22 0.03 38)"
						strokeWidth="4"
					/>
					<path
						d="M50-10C62-26 82-22 86-10S70 6 58 2Z"
						fill="oklch(0.55 0.12 138)"
					/>
				</g>
				{/* Ragu */}
				<g transform="translate(610 82)">
					<ellipse cx="6" cy="16" rx="104" ry="24" className="shadow" />
					<path
						d="M-98-8C-92 22-50 34 0 34S92 22 98-8Z"
						fill="oklch(0.84 0.008 235)"
					/>
					<ellipse cy="-8" rx="98" ry="22" className="china" />
					<ellipse cy="-8" rx="78" ry="15" fill="oklch(0.5 0.13 36)" />
					<path
						d="M-52-8C-40-26-14-28 2-20S40-26 52-8 20 4 0 2-46 4-52-8Z"
						fill="oklch(0.82 0.1 82)"
					/>
					<path
						d="M-40-8C-24-22 4-22 14-10M-18-2C-4-18 26-18 38-8M-30-14C-8-6 16-6 30-16"
						fill="none"
						stroke="oklch(0.68 0.11 75)"
						strokeWidth="3"
						strokeLinecap="round"
					/>
					<path
						d="M-14-16C-4-28 16-26 20-18S-4-8-14-16Z"
						fill="oklch(0.47 0.13 34)"
					/>
				</g>
				<g fill="none" stroke="#fffdf1" strokeWidth="3" strokeLinecap="round">
					{[224, 256, 600, 632].map((x, i) => (
						<path
							key={x}
							d={`M${x} 51q9-9 0-18t1-17`}
							css={{
								opacity: 0,
								animation: `${steam} 1.7s ease-in-out ${0.4 + i * 0.25}s 2`,
							}}
						/>
					))}
				</g>
				{/* The spike, where finished tickets end up */}
				<g transform="translate(980 92)">
					<ellipse cx="4" cy="6" rx="66" ry="13" className="shadow" />
					<ellipse rx="52" ry="11" fill="oklch(0.3 0.02 240)" />
					<path d="M0-88V-4" stroke="oklch(0.86 0.01 235)" strokeWidth="3.5" />
					<path d="M-58-12 48-22 60-8-46 4Z" fill="oklch(0.95 0.008 90)" />
					<path d="M-44-24 54-20 48-8-52-12Z" fill="oklch(0.92 0.07 95)" />
					<path d="M-54-30 40-42 54-28-42-15Z" fill="oklch(0.98 0.004 90)" />
					<path
						d="M-34-26 20-33M-30-21 8-26"
						stroke={ink}
						strokeWidth="2"
						opacity=".6"
					/>
					<path d="M0-88V-35" stroke="oklch(0.86 0.01 235)" strokeWidth="3.5" />
				</g>
			</svg>
		</div>
	)
}

/** What one Caesar costs after romaine goes from $38.00 to $49.40 a case. */
const answers = {
	hold: {
		label: 'Eat it this week',
		greens: 13.7,
		rest: 14,
		plate: '$4.16',
		price: '$15',
		percent: '27.7%',
		result:
			'The menu stays put. Greer’s gets a note asking whether this is weather or the new normal, and you’ll see Monday’s price before Monday’s order goes in.',
	},
	swap: {
		label: 'Run little gem',
		greens: 11.3,
		rest: 14,
		plate: '$3.80',
		price: '$15',
		percent: '25.3%',
		result:
			'Tonight’s order changes, the recipe card changes, and the menu reads little gem by lineup. Romaine comes back on when it drops under $42.',
	},
	raise: {
		label: 'Go up a dollar',
		greens: 12.875,
		rest: 13.125,
		plate: '$4.16',
		price: '$16',
		percent: '26.0%',
		result:
			'The POS, the website and the printed menu all say $16 before doors. Nobody has to explain to table 4 why the check doesn’t match.',
	},
} as const
type Answer = keyof typeof answers

/** A Caesar from above. The rim is the menu price, filled by what's on it. */
function CaesarPlate(props: { answer: Answer }) {
	const { greens, rest, plate, price, percent } = answers[props.answer]
	return (
		<svg
			viewBox="0 0 400 400"
			role="img"
			aria-label={`A Caesar salad ringed by its price: ${plate} of food on a ${price} plate, ${percent}`}
			css={plateCss}
		>
			<circle cx="200" cy="200" r="184" className="track" />
			<circle
				cx="200"
				cy="200"
				r="184"
				pathLength="100"
				className="arc rest"
				style={{ strokeDasharray: `${rest + greens} 100` }}
			/>
			<circle
				cx="200"
				cy="200"
				r="184"
				pathLength="100"
				className="arc greens"
				style={{ strokeDasharray: `${greens} 100` }}
			/>
			<circle cx="204" cy="208" r="160" fill="oklch(0.2 0.02 240 / .16)" />
			<circle cx="200" cy="200" r="160" fill="oklch(0.985 0.003 230)" />
			<circle cx="200" cy="200" r="118" fill="oklch(0.95 0.005 230)" />
			<circle
				cx="200"
				cy="200"
				r="118"
				fill="none"
				stroke="oklch(0.87 0.008 230)"
				strokeWidth="2"
			/>
			{leaves.map(([x, y, turn, size, shade]) => (
				<g
					key={`${x}-${y}`}
					transform={`translate(${x} ${y}) rotate(${turn}) scale(${size})`}
				>
					<path
						d="M0 58C-16 50-22 30-30 16-40 0-32-18-34-34-28-54-14-64 0-66 16-64 30-52 34-34 34-18 40-2 30 16 22 32 16 50 0 58Z"
						fill={`oklch(${shade} 0.13 132)`}
						stroke="oklch(0.44 0.1 138)"
						strokeWidth="1.5"
					/>
					<path
						d="M-5 58C-5 20-3-20 0-50 3-20 5 20 5 58Z"
						fill="oklch(0.93 0.05 118)"
					/>
					<path
						d="M0 20-20 2M0 20 20 2M0-6-20-24M0-6 20-24M0-28-11-44M0-28 11-44"
						stroke="oklch(0.86 0.08 122)"
						strokeWidth="2.5"
						strokeLinecap="round"
					/>
				</g>
			))}
			{croutons.map(([x, y, turn]) => (
				<g key={`${x}-${y}`} transform={`translate(${x} ${y}) rotate(${turn})`}>
					<rect
						x="-12"
						y="-11"
						width="25"
						height="23"
						rx="4"
						fill="oklch(0.6 0.11 62)"
					/>
					<rect
						x="-12"
						y="-13"
						width="23"
						height="21"
						rx="4"
						fill="oklch(0.79 0.11 76)"
					/>
				</g>
			))}
			{shavings.map(([x, y, turn]) => (
				<path
					key={`${x}-${y}`}
					transform={`translate(${x} ${y}) rotate(${turn})`}
					d="M-24 4C-12-10 10-12 25-4 14 0-6 2-24 4Z"
					fill="oklch(0.96 0.045 98)"
					stroke="oklch(0.82 0.07 92)"
				/>
			))}
		</svg>
	)
}

const leaves = [
	[150, 178, -58, 1.05, 0.64],
	[246, 170, 48, 1.05, 0.6],
	[196, 252, 172, 0.95, 0.66],
	[164, 232, -128, 0.95, 0.7],
	[248, 226, 112, 0.95, 0.68],
	[200, 160, -4, 1, 0.72],
	[202, 208, 24, 0.8, 0.76],
] as const
const croutons = [
	[150, 156, 18],
	[238, 144, -24],
	[262, 206, 40],
	[178, 214, -12],
	[220, 246, 30],
	[136, 218, 52],
] as const
const shavings = [
	[196, 174, -18],
	[228, 200, 34],
	[166, 188, 62],
	[190, 240, 8],
	[252, 170, -40],
] as const

function Station(props: {
	name: string
	was?: string
	now: string
	order: number
	children: ReactNode
}) {
	return (
		<li>
			<h3>{props.name}</h3>
			<svg viewBox="0 0 240 150" aria-hidden>
				<rect width="240" height="150" fill="oklch(0.8 0.01 235)" />
				<path d="M0 138H240V150H0Z" fill="oklch(0.66 0.014 235)" />
				{props.children}
			</svg>
			<p>
				{props.was ? <s>{props.was}</s> : null}
				<span
					className={props.was ? 'moved' : undefined}
					style={{ '--i': String(props.order) } as CSSProperties}
				>
					{props.now}
				</span>
			</p>
		</li>
	)
}

const coldWells = [
	[18, 14, 0.7, 0.13, 132],
	[88, 14, 0.62, 0.18, 28],
	[158, 14, 0.94, 0.04, 98],
	[18, 74, 0.8, 0.12, 78],
	[88, 74, 0.5, 0.12, 345],
	[158, 74, 0.86, 0.13, 100],
] as const

function TheLine() {
	return (
		<ol css={lineCss}>
			<Station name="Cold side" now="Bram" order={0}>
				{coldWells.map(([x, y, l, c, h]) => (
					<g key={`${x}-${y}`}>
						<rect
							x={x}
							y={y}
							width="64"
							height="52"
							rx="5"
							fill="oklch(0.55 0.015 235)"
						/>
						<rect
							x={x + 6}
							y={y + 6}
							width="52"
							height="40"
							rx="4"
							fill={`oklch(${l} ${c} ${h})`}
						/>
						<path
							d={`M${x + 14} ${y + 20}q8-8 16 0t16 0M${x + 12} ${y + 34}q8-8 16 0t18 0`}
							fill="none"
							stroke="oklch(1 0 0 / .45)"
							strokeWidth="3"
							strokeLinecap="round"
						/>
					</g>
				))}
			</Station>
			<Station name="Sauté" now="Zuri" order={0}>
				{[
					[52, 40],
					[122, 40],
					[192, 40],
					[52, 102],
					[122, 102],
					[192, 102],
				].map(([x, y], index) => (
					<g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
						<circle r="25" fill="oklch(0.3 0.012 240)" />
						<path
							d="M-25 0H25M0-25V25"
							stroke="oklch(0.5 0.012 240)"
							strokeWidth="4"
						/>
						{index === 0 || index === 4 ? (
							<g>
								<path
									d="M14 14 40 34"
									stroke="oklch(0.42 0.012 240)"
									strokeWidth="8"
									strokeLinecap="round"
								/>
								<circle r="27" fill="oklch(0.62 0.012 240)" />
								<circle r="22" fill="oklch(0.72 0.12 70)" />
								<path
									d="M-12-4q6-8 12 0t12 0M-10 8q6-8 12 0"
									fill="none"
									stroke="oklch(0.93 0.05 90)"
									strokeWidth="4"
									strokeLinecap="round"
								/>
							</g>
						) : null}
					</g>
				))}
			</Station>
			<Station name="Grill" was="Tobias" now="Ines" order={0}>
				<rect
					x="16"
					y="12"
					width="208"
					height="116"
					rx="6"
					fill="oklch(0.27 0.03 40)"
				/>
				<path
					d="M30 104H210"
					stroke="oklch(0.62 0.2 38 / .7)"
					strokeWidth="26"
					strokeLinecap="round"
				/>
				{Array.from({ length: 12 }, (_, i) => (
					<path
						key={i}
						d={`M${27 + i * 17} 16V124`}
						stroke="oklch(0.5 0.012 240)"
						strokeWidth="6"
					/>
				))}
				<path
					d="M52 34C70 20 110 26 118 42S96 72 72 68 38 48 52 34Z"
					fill="oklch(0.42 0.08 34)"
				/>
				<path
					d="M64 32 84 66M82 28 102 62"
					stroke="oklch(0.24 0.03 36)"
					strokeWidth="5"
				/>
				<path
					d="M144 68C160 54 196 60 200 76S180 104 160 100 132 82 144 68Z"
					fill="oklch(0.48 0.11 30)"
				/>
				<path
					d="M156 66 174 98M174 62 192 94"
					stroke="oklch(0.27 0.04 34)"
					strokeWidth="5"
				/>
			</Station>
			<Station name="Fry" was="Ines" now="Fitz" order={1}>
				{[20, 126].map((x) => (
					<g key={x}>
						<rect
							x={x}
							y="12"
							width="94"
							height="92"
							rx="6"
							fill="oklch(0.36 0.02 60)"
						/>
						<rect
							x={x + 7}
							y="19"
							width="80"
							height="78"
							rx="4"
							fill="oklch(0.7 0.13 74)"
						/>
						<path
							d={`M${x + 17} 26V90M${x + 32} 26V90M${x + 47} 26V90M${x + 62} 26V90M${x + 77} 26V90M${x + 12} 36H${x + 82}M${x + 12} 54H${x + 82}M${x + 12} 72H${x + 82}`}
							stroke="oklch(0.42 0.03 70)"
							strokeWidth="2.5"
						/>
						<path
							d={`M${x + 47} 92V132`}
							stroke="oklch(0.28 0.012 240)"
							strokeWidth="10"
							strokeLinecap="round"
						/>
					</g>
				))}
				<path
					d="M40 40 66 52M52 74 84 62M36 62 58 78M66 34 92 42M70 84 90 74"
					stroke="oklch(0.89 0.12 92)"
					strokeWidth="8"
					strokeLinecap="round"
				/>
			</Station>
		</ol>
	)
}

const asked = [
	{
		who: 'Ines',
		why: 'On fry tonight, and worked grill all of October.',
		outcome: 'Moves over',
	},
	{
		who: 'Fitz',
		why: 'Fry-trained, off today, 27 hours this week, lives ten minutes away.',
		outcome: 'In by 4:30',
	},
	{
		who: 'Oona',
		why: 'Would say yes. She always does, and she’s at 46 hours.',
		outcome: 'Left alone',
	},
	{
		who: 'Kit',
		why: 'Closed last night and opens tomorrow.',
		outcome: 'Left alone',
	},
]

/** $867 pool, 17 shares, $51 a share. */
const tips = [
	{ who: 'Wren', work: 'Server, 6 hrs at 1 pt', shares: 6, pay: '$306' },
	{ who: 'Odile', work: 'Server, 5 hrs at 1 pt', shares: 5, pay: '$255' },
	{ who: 'Casimir', work: 'Bar, 5 hrs at .8', shares: 4, pay: '$204' },
	{ who: 'Nico', work: 'Busser, 4 hrs at\u00a0.5', shares: 2, pay: '$102' },
]

export function Page() {
	const [answer, setAnswer] = useState<Answer>('hold')
	const current = answers[answer]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="restaurants"
				layout="stack"
				action="Hang your first ticket"
				lead="At 8:14 sauté calls the last halibut. The host stand gets the word, the dish comes off the website and the POS stops taking orders for it. Give your agent the rules for your kitchen and Kody keeps the rail moving."
				visual={<TicketRail />}
			/>

			<ForSection
				tone="panel"
				title="Romaine jumped 30% and the Caesar still says $15"
				lead="It was on Thursday’s invoice, under a wet box, initialed by whoever was nearest the back door. You’d normally find out when the month closes. This time it’s a text before lineup, with the plate already costed."
			>
				<div css={costCss}>
					<CaesarPlate answer={answer} />
					<div css={costCopyCss}>
						<p css={percentCss}>
							<strong>{current.percent}</strong>
							<span>
								food cost: {current.plate} of food on a {current.price} salad.
								On Monday it was 24.5%. The bright part of the ring is the
								greens.
							</span>
						</p>
						<div css={choicesCss}>
							<h3 id="caesar-choice">Text back what you want to do</h3>
							<div role="group" aria-labelledby="caesar-choice">
								{(Object.keys(answers) as Array<Answer>).map((key) => (
									<Button
										key={key}
										variant={key === answer ? 'primary' : 'secondary'}
										aria-pressed={key === answer}
										onClick={() => setAnswer(key)}
									>
										{answers[key].label}
									</Button>
								))}
							</div>
						</div>
						<p aria-live="polite" css={resultCss}>
							{current.result}
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Your grill cook’s phone is off and there are 142 on the books"
				lead="Before your agent asks anyone to cover, it checks who knows the station, who’s close to overtime and who covered the last three Saturdays."
			>
				<div css={noShowCss}>
					<TheLine />
					<ul css={askedCss}>
						{asked.map((cook) => (
							<li key={cook.who}>
								<h3>{cook.who}</h3>
								<p>{cook.why}</p>
								<strong>{cook.outcome}</strong>
							</li>
						))}
					</ul>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Tips are cut by your house rules before anyone’s changed shoes"
			>
				<div css={tipsCss}>
					<figure>
						<ul css={tapeCss}>
							{tips.map((cut) => (
								<li
									key={cut.who}
									style={{ '--shares': String(cut.shares) } as CSSProperties}
								>
									<strong>{cut.pay}</strong>
									<span>{cut.who}</span>
									<small>{cut.work}</small>
								</li>
							))}
						</ul>
						<figcaption>
							Thursday’s pool: $867 over 17 shares, $51 a share.
						</figcaption>
					</figure>
					<div css={rulesCss}>
						<p>
							Every house splits it differently, and yours probably lives in a
							spreadsheet one manager understands. Say the rules out loud once.
							Card tips and clock-ins come from the POS, everyone gets a text
							showing how their number was reached, and payroll gets the total.
						</p>
						<ul>
							<li>“Bar gets eight-tenths, except on trivia night.”</li>
							<li>“Trainees shadow for three shifts before they’re in.”</li>
							<li>
								“If a server gets cut before eight, their tables go to whoever
								closed them.”
							</li>
						</ul>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="It’s a second rent, and it’s also charged by the location"
				lead="These are good tools with someone else’s kitchen in mind. You spend Sundays teaching each one your menu, then teach it again when the menu turns over. Describe your own par levels, stations and quirks, and own what gets built around them."
			>
				<ForLedger
					rows={[
						{
							name: 'MarginEdge',
							price: '$350 per location/month, billed monthly',
							job: 'Invoice capture, food cost, ordering',
							instead:
								'Snap the invoice at the back door. Shorts, creep and the plates they touch come back as one text.',
						},
						{
							name: '7shifts',
							price: 'Premium: $134.99 per month/location with annual billing',
							job: 'Schedules, swaps, tip pools, task lists',
							instead:
								'A schedule that knows Ines can cover grill, and swaps that settle in the group text you already have.',
						},
						{
							name: 'meez',
							price: 'Pro: $119/mo, or $89/mo billed annually',
							job: 'Recipes, prep and plate costing for one kitchen',
							instead:
								'Your recipe binder, scaled to tomorrow’s covers and printed as a prep list for each station.',
						},
						{
							name: 'Marqii',
							price: 'Growth: $145/mo per location, annual contract',
							job: 'Menus, hours and reviews across listing sites',
							instead:
								'An 86 or a holiday closing goes everywhere you’re listed. Review replies sound like you, and wait for your OK.',
						},
					]}
					keep={[
						'Toast or Square',
						'Resy or OpenTable',
						'QuickBooks',
						'Payroll',
						'Your produce guy',
					]}
					keepNote="The POS still rings the check and the book still seats the room. Kody reads covers, sales and clock-ins from them, so the floor doesn’t learn a new button on a Friday."
					sources={[
						{ label: 'MarginEdge', href: 'https://www.marginedge.com/pricing' },
						{
							label: '7shifts',
							href: 'https://www.7shifts.com/compare/7shifts-vs-wheniwork/',
						},
						{ label: 'meez', href: 'https://www.getmeez.com/pricing' },
						{ label: 'Marqii', href: 'https://www.marqii.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="restaurants"
				title="Fire the produce order first"
				prompt="I run a restaurant. We use Toast, and I order produce by text before an 11 p.m. cutoff. After service each night, look at what we sold, tomorrow’s reservations and my pars, then draft the produce order for me to fix or approve. When I send a photo of the invoice, tell me what was short, what went up since last time, and which dishes it hits."
			/>
		</ForPage>
	)
}

const stamp = keyframes({
	from: { opacity: 0, transform: 'scale(1.45) rotate(-11deg)' },
	'68%': { opacity: 1, transform: 'scale(.94) rotate(-5deg)' },
})
const clipIn = keyframes({
	from: { transform: 'translateX(5rem) rotate(4deg)', opacity: 0 },
})
const passCss: CSSObject = {
	overflow: 'hidden',
	borderRadius: '.5rem',
	background:
		'radial-gradient(38% 60% at 21% 100%, oklch(0.62 0.13 62 / .75), transparent), radial-gradient(34% 56% at 51% 100%, oklch(0.62 0.13 62 / .65), transparent), oklch(0.26 0.018 240)',
}
const railCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
	paddingTop: spacing.md,
	// Each ticket brings its own length of rail, so the rail wraps with them.
	'& > li': {
		position: 'relative',
		paddingInline: spacing.sm,
		paddingBottom: spacing.sm,
		'& > div': { boxShadow: 'inset 0 45px 48px -42px rgb(45 32 10 / .38)' },
	},
	'& > li::before': {
		content: '""',
		position: 'absolute',
		zIndex: 1,
		insetInline: 0,
		top: 0,
		height: '1.75rem',
		background:
			'linear-gradient(oklch(0.93 0.006 235), oklch(0.76 0.012 235) 42%, oklch(0.6 0.014 235) 46%, oklch(0.84 0.01 235) 88%, oklch(0.5 0.014 235))',
		boxShadow: '0 4px 8px rgb(0 0 0 / .35)',
		clipPath: 'inset(0 0 -12px 0)',
	},
	'@media (max-width: 960px)': {
		gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
		'& > li': { gridColumn: 'span 2' },
		'& > li:nth-of-type(n + 4)': { gridColumn: 'span 3' },
	},
	'@media (max-width: 620px)': {
		'& > li, & > li:nth-of-type(n + 4)': { gridColumn: 'span 3' },
		'& > li:last-of-type': { gridColumn: 'span 6' },
	},
}
const ticketCss: CSSObject = {
	padding: `calc(${spacing.lg} * 2) ${spacing.md} ${spacing.lg}`,
	background: 'oklch(0.985 0.004 90)',
	color: ink,
	fontFamily: typography.fontFamilyMono,
	fontSize: '.875rem',
	lineHeight: 1.45,
	clipPath: 'inset(0 0 1.5px 0)',
	// Torn off against the printer's teeth.
	mask: 'conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% 100% / 10px 100% repeat-x',
	animation: `${clipIn} .55s cubic-bezier(.2, .9, .3, 1) backwards`,
	animationDelay: 'calc(var(--i) * .16s + .15s)',
	'&.yellow': { background: 'oklch(0.94 0.075 98)' },
	'& .name': { fontWeight: 700, fontSize: '1.05rem', lineHeight: 1.25 },
	'& .from': {
		paddingBottom: spacing.sm,
		marginBottom: spacing.sm,
		borderBottom: `2px dashed ${ink}`,
		fontSize: '.8125rem',
	},
	'& .red': { color: redInk, paddingLeft: '1.5ch' },
	'& li': { whiteSpace: 'pre-wrap' },
	'& .mark': { marginTop: spacing.md, textAlign: 'right' },
	'& .mark span': {
		display: 'inline-block',
		padding: `${spacing.xs} ${spacing.md}`,
		border: `3px solid ${redInk}`,
		borderRadius: '52% 48% 55% 45% / 60% 48% 52% 40%',
		transform: 'rotate(-5deg)',
		animation: `${stamp} .23s ease-out calc(1s + var(--i) * .24s) backwards`,
		color: redInk,
		fontFamily: 'var(--font-display)',
		fontWeight: 750,
		fontSize: '1.1rem',
		lineHeight: 1.2,
	},
	'@media (max-width: 620px)': {
		paddingInline: spacing.sm,
		fontSize: '.8125rem',
		'& .name': { fontSize: '.95rem' },
	},
}
const steam = keyframes({
	from: { transform: 'translateY(8px)', opacity: 0 },
	'48%': { opacity: 0.45 },
	to: { transform: 'translateY(-12px)', opacity: 0 },
})
const counterCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& .steel': { fill: 'oklch(0.74 0.035 75)' },
	'& .edge': { fill: 'oklch(0.9 0.03 80)' },
	'& .lip': { fill: 'oklch(0.52 0.02 230)' },
	'& .shadow': { fill: 'oklch(0.3 0.04 50 / .4)' },
	'& .china': { fill: 'oklch(0.97 0.01 85)' },
	'& .well': { fill: 'oklch(0.91 0.015 85)' },
}

const costCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const plateCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '28rem',
	marginInline: 'auto',
	'& .track, & .arc': { fill: 'none', strokeWidth: 16 },
	'& .track': { stroke: 'color-mix(in oklab, var(--color-text) 14%, #0000)' },
	'& .arc': {
		transform: 'rotate(-90deg)',
		transformOrigin: '200px 200px',
		transition: 'stroke-dasharray .5s ease',
	},
	'& .rest': { stroke: 'color-mix(in oklab, var(--color-text) 55%, #0000)' },
	'& .greens': { stroke: 'var(--for-accent)' },
}
const costCopyCss: CSSObject = { display: 'grid', gap: spacing.xl }
const percentCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'end',
	gap: `${spacing.sm} ${spacing.lg}`,
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(4rem, 9vw, 6.5rem)',
		lineHeight: 0.85,
		letterSpacing: '-0.045em',
		fontVariantNumeric: 'tabular-nums',
		color: 'var(--for-accent)',
	},
	'& span': { flex: '1 1 14rem', maxWidth: '18rem', lineHeight: 1.4 },
}
const choicesCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
	'& > div': { display: 'flex', flexWrap: 'wrap', gap: spacing.sm },
}
const resultCss: CSSObject = {
	maxWidth: '34rem',
	minHeight: '6.5rem',
	fontSize: '1.12rem',
}

const tapeDown = keyframes({
	from: { transform: 'translateY(-2.5rem) rotate(9deg)', opacity: 0 },
})
const noShowCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
}
const lineCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	gap: `${spacing.xl} 2px`,
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
	'& h3': {
		paddingBottom: spacing.sm,
		fontSize: '1.05rem',
		fontWeight: 600,
	},
	'& svg': { display: 'block', width: '100%', height: 'auto' },
	// Names go on the station the way every kitchen does it: tape and a Sharpie.
	'& p': {
		position: 'relative',
		display: 'grid',
		justifyItems: 'center',
		marginTop: `calc(${spacing.md} * -1)`,
	},
	'& s, & span': {
		gridArea: '1 / 1',
		minWidth: '58%',
		padding: `${spacing.xs} ${spacing.md}`,
		textAlign: 'center',
		fontFamily: 'var(--font-display)',
		fontWeight: 700,
		fontSize: 'clamp(1.1rem, 2vw, 1.5rem)',
		lineHeight: 1.35,
		background: 'oklch(0.9 0.06 92)',
		color: ink,
		boxShadow: '0 1px 3px rgb(0 0 0 / .3)',
		clipPath:
			'polygon(0 0, 2% 18%, 0 34%, 2% 52%, 0 70%, 2% 86%, 0 100%, 100% 100%, 98% 84%, 100% 66%, 98% 48%, 100% 30%, 98% 14%, 100% 0)',
	},
	'& s': {
		transform: 'rotate(2deg)',
		background: 'oklch(0.84 0.045 92)',
		textDecorationThickness: '3px',
	},
	'& .moved': {
		marginTop: spacing.xl,
		transform: 'rotate(-3deg)',
		background: 'oklch(0.8 0.11 235)',
		animation: `${tapeDown} .5s cubic-bezier(.2, 1.2, .4, 1) backwards`,
		animationDelay: 'calc(var(--i) * .5s + .6s)',
	},
}
const askedCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `0 clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) auto',
		gap: `${spacing.xs} ${spacing.md}`,
		alignItems: 'baseline',
		alignContent: 'start',
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
	},
	'& h3': { fontSize: '1.25rem', fontWeight: 650 },
	'& p': { gridRow: 2, gridColumn: '1 / -1', color: colors.textMuted },
	'& strong': { color: 'var(--for-accent)', fontWeight: 650 },
}

const tipsCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	'& figcaption': { marginTop: spacing.md, color: colors.textMuted },
}
/** One length of receipt roll, cut to each person's share. */
const tapeCss: CSSObject = {
	display: 'flex',
	gap: spacing.sm,
	'& li': {
		flex: 'var(--shares) 1 0',
		minWidth: 0,
		display: 'grid',
		alignContent: 'space-between',
		gap: spacing.xs,
		minHeight: '11rem',
		padding: `${spacing.md} ${spacing.md} ${spacing.lg}`,
		background:
			'linear-gradient(oklch(0.93 0.006 90), oklch(0.99 0.003 90) 12% 88%, oklch(0.93 0.006 90))',
		color: ink,
		boxShadow: '0 1px 3px rgb(0 0 0 / .22)',
		clipPath:
			'polygon(0 0, 100% 0, calc(100% - 6px) 20%, 100% 40%, calc(100% - 6px) 60%, 100% 80%, calc(100% - 6px) 100%, 0 100%, 6px 80%, 0 60%, 6px 40%, 0 20%)',
	},
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.8rem, 4vw, 3.4rem)',
		lineHeight: 1,
		letterSpacing: '-0.04em',
	},
	'& span': { alignSelf: 'end', fontWeight: 650 },
	'& small': { fontSize: '.85rem', lineHeight: 1.35 },
	'@media (max-width: 860px)': {
		flexDirection: 'column',
		'& li': {
			flex: 'none',
			minHeight: 'calc(var(--shares) * 1rem + 3rem)',
			gridTemplateColumns: 'auto minmax(0, 1fr)',
			gridTemplateRows: 'auto auto',
			columnGap: spacing.lg,
			alignContent: 'center',
			padding: `${spacing.sm} ${spacing.lg}`,
		},
		'& strong': {
			gridRow: '1 / 3',
			alignSelf: 'center',
			minWidth: '5.5rem',
			fontSize: '2.2rem',
		},
	},
}
const rulesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	'& > p': { fontSize: '1.12rem' },
	'& ul': { display: 'grid', alignContent: 'start', gap: spacing.md },
	'& li': {
		fontSize: '1.12rem',
		lineHeight: 1.4,
		fontWeight: 600,
		color: 'var(--for-accent)',
	},
}
