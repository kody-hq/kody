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
	accent: ['oklch(0.5 0.19 12)', 'oklch(0.79 0.14 10)'],
	paper: ['oklch(0.968 0.013 220)', 'oklch(0.205 0.028 235)'],
	panel: ['oklch(0.925 0.026 220)', 'oklch(0.25 0.034 235)'],
}

/** Index-card stock, the same in both themes, always carrying dark ink. */
const stock = {
	ink: 'oklch(0.27 0.04 240)',
	soft: 'oklch(0.43 0.04 240)',
	white: 'oklch(0.985 0.006 220)',
	yellow: 'oklch(0.89 0.12 95)',
	pink: 'oklch(0.85 0.09 8)',
	mint: 'oklch(0.88 0.08 165)',
	blue: 'oklch(0.83 0.075 235)',
	orange: 'oklch(0.83 0.115 62)',
	red: 'oklch(0.56 0.2 15)',
} as const

const drawerCards = [
	{
		domain: 'soupclock.com',
		fill: stock.mint,
		top: 202,
		width: 384,
		tab: [0, 196],
		note: null,
	},
	{
		domain: 'plantparole.com',
		fill: stock.orange,
		top: 256,
		width: 410,
		tab: [22, 208],
		note: null,
	},
	{
		domain: 'kitedating.com',
		fill: stock.blue,
		top: 310,
		width: 438,
		tab: [6, 198],
		note: null,
	},
	{
		domain: 'gamenightjury.com',
		fill: stock.pink,
		top: 366,
		width: 468,
		tab: [14, 242],
		note: 'bought 2:14 a.m.',
	},
	{
		domain: 'zineroulette.com',
		fill: stock.white,
		top: 424,
		width: 498,
		tab: [266, 218],
		note: 'bought on a bus',
	},
] as const

function DrawerCard(props: { card: (typeof drawerCards)[number] }) {
	const { card } = props
	const x = 300 - card.width / 2
	const [tabX, tabWidth] = card.tab
	return (
		<g>
			<path
				d={`M${x} ${card.top}H${x + tabX}V${card.top - 26}q0-10 10-10h${tabWidth - 20}q10 0 10 10V${card.top}H${x + card.width}V500H${x}Z`}
				fill={card.fill}
				className="edge"
			/>
			<text x={x + tabX + 15} y={card.top - 9} className="domain">
				{card.domain}
			</text>
			{card.note ? (
				<text x={x + 40} y={card.top + 32} className="note">
					{card.note}
				</text>
			) : null}
		</g>
	)
}

/** A filing drawer of midnight domains, with one card up and live. */
function DomainDrawer() {
	return (
		<svg
			viewBox="0 0 600 640"
			role="img"
			aria-label="An open filing drawer labelled Someday, full of cards named after domains. One card, whohasaladder.com, has risen out of it as a working site for borrowing a neighbor’s ladder. The drawer above is labelled Shipped."
			css={drawerCss}
		>
			<path d="M66 10H534V300H66Z" className="cabinet" />
			<path d="M92 34H508V150H92Z" className="closed" />
			<path d="M118 58H262V102H118Z" className="label" />
			<text
				x="190"
				y="88"
				style={{ textAnchor: 'middle' }}
				className="labelText"
			>
				Shipped
			</text>
			<path d="M136 122H244" className="pull" />
			<path d="M92 176H508V300H92Z" className="hollow" />
			<path d="M104 210H496L566 480H34Z" className="hollow" />
			{drawerCards.slice(0, 3).map((card) => (
				<DrawerCard key={card.domain} card={card} />
			))}
			<g transform="translate(26 0) rotate(4 440 200)">
				<g css={riseCss}>
					<path
						d="M316 66V38q0-10 10-10h222q10 0 10 10V66H564V396H316Z"
						fill={stock.yellow}
						className="edge"
					/>
					<text x="332" y="55" className="domain">
						whohasaladder.com
					</text>
					<path d="M330 78H550V190H330Z" fill="oklch(0.72 0.1 232)" />
					<circle cx="530" cy="104" r="12" fill={stock.yellow} />
					<path d="M330 190V150L366 118 402 150V190Z" fill={stock.white} />
					<path d="M324 154 366 114 408 154" className="eave" />
					<path d="M438 190V138L486 100 534 138V190Z" fill={stock.pink} />
					<path d="M430 143 486 97 542 143" className="eave" />
					<path d="M474 190V160H498V190Z" fill={stock.red} />
					<path d="M356 190V166H376V190Z" fill={stock.ink} />
					<path
						d="M408 190 452 112M424 190 468 112M414 179h16M421 167h16M428 154h16M435 142h16M443 129h16"
						className="ladder"
					/>
					<text x="332" y="224" className="title">
						Ladder, 24 ft
					</text>
					<text x="332" y="252" className="small">
						Zadie’s, no. 12
					</text>
					<path
						d="M340 270H450q10 0 10 10v26q0 10-10 10H340q-10 0-10-10V280q0-10 10-10Z"
						fill={stock.ink}
					/>
					<text
						x="395"
						y="300"
						className="small"
						style={{ textAnchor: 'middle', fill: stock.white, fontWeight: 650 }}
					>
						Borrow it
					</text>
					<text x="332" y="346" className="small">
						Live since Sunday
					</text>
				</g>
			</g>
			{drawerCards.slice(3).map((card) => (
				<DrawerCard key={card.domain} card={card} />
			))}
			<path d="M18 474H582L574 632H26Z" className="front" />
			<path d="M18 474H582L581 486H19Z" className="lip" />
			<path d="M204 506H396V556H204Z" className="label" />
			<text
				x="300"
				y="540"
				style={{ textAnchor: 'middle' }}
				className="labelText"
			>
				Someday
			</text>
			<path d="M226 588H374" className="pull" />
		</svg>
	)
}

function Washers() {
	const machines = [
		['Free', stock.mint, 0],
		['12 min', stock.blue, 1],
		['Free', stock.mint, 0],
		['31 min', stock.blue, 1],
		['Socks left', stock.orange, 0],
		['Bust', stock.pink, 0],
	] as const
	return (
		<svg
			viewBox="0 0 480 360"
			role="img"
			aria-label="Six washing machines in a shared laundry room. Two are free, two are running, one has socks left in it and one is broken."
			css={sceneCss}
		>
			{machines.map(([state, water, running], i) => (
				<g
					key={i}
					transform={`translate(${i % 3 === 0 ? 8 : i % 3 === 1 ? 166 : 324} ${i < 3 ? 4 : 184})`}
				>
					<rect width="148" height="168" rx="8" fill={stock.white} />
					<path d="M0 34H148" className="line" />
					<circle cx="20" cy="18" r="6" fill={stock.ink} />
					<path d="M92 18H132" className="line" />
					<circle cx="74" cy="84" r="40" fill={stock.ink} />
					<g css={running ? spinCss : undefined}>
						<circle cx="74" cy="84" r="31" fill="oklch(0.4 0.04 240)" />
						<path d="M43 84q15-12 31 0t31 0a31 31 0 0 1-62 0Z" fill={water} />
					</g>
					<text x="74" y="154" style={{ textAnchor: 'middle' }}>
						{state}
					</text>
				</g>
			))}
		</svg>
	)
}

function FridgeShelf() {
	return (
		<svg
			viewBox="0 0 480 360"
			role="img"
			aria-label="A fridge shelf with spinach marked tomorrow, half a lemon marked two days and feta marked four days, above a text message suggesting dinner."
			css={sceneCss}
		>
			<rect width="480" height="196" rx="8" fill={stock.white} />
			<path d="M0 158H480V172H0Z" fill="oklch(0.78 0.045 225)" />
			<path
				d="M42 158 34 74q-2-14 14-14h82q16 0 14 14l-8 84Z"
				fill="oklch(0.62 0.13 145)"
			/>
			<path d="M34 60H144V74H34Z" fill="oklch(0.45 0.1 148)" />
			<path
				d="M60 142q-6-34 28-46 20 32-28 46ZM98 146q-4-30 26-38 14 28-26 38Z"
				fill="oklch(0.78 0.14 140)"
			/>
			<path d="M198 158a45 45 0 0 1 90 0Z" fill="oklch(0.83 0.15 98)" />
			<path d="M207 158a36 36 0 0 1 72 0Z" fill="oklch(0.95 0.07 100)" />
			<path d="M243 158V122M243 158 218 132M243 158 268 132" className="pith" />
			<path d="M340 94H446V158H340Z" fill="oklch(0.9 0.02 90)" />
			<path d="M340 94 358 78H464L446 94Z" fill={stock.white} />
			<path d="M340 94 358 78H464V142L446 158V94M340 94H446" className="line" />
			<text x="89" y="42" style={{ textAnchor: 'middle', fill: stock.red }}>
				Tomorrow
			</text>
			<text x="243" y="92" style={{ textAnchor: 'middle' }}>
				2 days
			</text>
			<text x="400" y="62" style={{ textAnchor: 'middle' }}>
				4 days
			</text>
			<path
				d="M22 214H400q22 0 22 22v80q0 22-22 22H6l16-20Z"
				fill={stock.white}
			/>
			<text x="46" y="254">
				Spinach goes tomorrow. You also
			</text>
			<text x="46" y="284">
				have half a lemon and feta.
			</text>
			<text x="46" y="316" style={{ fontWeight: 750 }}>
				Spanakopita-ish, 25 minutes?
			</text>
		</svg>
	)
}

function Envelope() {
	return (
		<svg
			viewBox="0 0 480 360"
			role="img"
			aria-label="An envelope with a hand-folded zine sticking out, addressed to this month’s swap partner, Mo in Leeds."
			css={sceneCss}
		>
			<g transform="rotate(-6 330 100)">
				<path d="M236 10H410V210H236Z" fill={stock.pink} />
				<path d="M236 10H254V210H236Z" fill={stock.red} />
				<text x="272" y="52" style={{ fontSize: 27, fontWeight: 780 }}>
					Pigeons
				</text>
				<text x="272" y="78">
					I have met
				</text>
			</g>
			<path d="M10 120H470V352H10Z" fill={stock.white} />
			<path d="M10 120 240 232 470 120" className="line" />
			<path d="M382 206H446V286H382Z" fill={stock.red} />
			<path
				d="M396 266q2-26 20-26l10-14 4 14q-2 24-18 26Z"
				fill={stock.white}
			/>
			<path
				d="M322 236q14-8 28 0t28 0M322 250q14-8 28 0t28 0M322 264q14-8 28 0t28 0"
				className="line"
			/>
			<text x="40" y="268" className="faint">
				Your December swap
			</text>
			<text x="40" y="300" style={{ fontSize: 27, fontWeight: 750 }}>
				Mo, in Leeds
			</text>
			<text x="40" y="332">
				likes maps, hates glitter
			</text>
		</svg>
	)
}

function GameBoxes() {
	const boxes = [
		['The Long One', '1 vote. Dan.', stock.blue, 86, 308],
		['Tiny Harbors', '3 votes', stock.orange, 46, 388],
		['Sheep & Debt', '5 votes, 90 min', stock.yellow, 10, 460],
	] as const
	return (
		<svg
			viewBox="0 0 480 360"
			role="img"
			aria-label="A stack of three board game boxes. Sheep and Debt won with five votes, Tiny Harbors has three and The Long One has a single vote from Dan."
			css={sceneCss}
		>
			{boxes.map(([name, votes, fill, x, width], i) => (
				<g key={name} transform={`translate(${x} ${66 + i * 94})`}>
					<rect width={width} height="90" rx="4" fill={fill} />
					<path d={`M0 18H${width}`} className="line" />
					<text x="20" y="48" style={{ fontSize: 25, fontWeight: 760 }}>
						{name}
					</text>
					<text x="20" y="75">
						{votes}
					</text>
				</g>
			))}
			{[
				[190, stock.red],
				[238, 'oklch(0.56 0.13 235)'],
				[286, 'oklch(0.6 0.13 155)'],
			].map(([x, fill]) => (
				<path
					key={x}
					transform={`translate(${x} 16)`}
					d="M20 0a10 10 0 0 1 9 15q11 5 11 12l-9 4 7 19H25l-5-10-5 10H2l7-19-9-4q0-7 11-12A10 10 0 0 1 20 0Z"
					fill={String(fill)}
				/>
			))}
		</svg>
	)
}

type Idea = {
	domain: string
	bought: string
	say: string
	standing: ReadonlyArray<string>
	monday: string
	color: string
	scene: () => ReactNode
}

const ideas: ReadonlyArray<Idea> = [
	{
		domain: 'anywasherfree.com',
		bought: 'Bought standing in the laundry room, holding wet towels',
		say: '“Neighbors scan the code on a washer, tap start, and everyone can see which ones are free. Text me when mine’s done.”',
		standing: [
			'A page that opens straight from the QR code, no account needed',
			'A timer per machine that survives a closed tab',
			'A text to whoever pressed start',
			'Six QR codes laid out on one sheet to print',
		],
		monday:
			'Someone you’ve never met reports the broken one on the end. That’s a user.',
		color: stock.blue,
		scene: Washers,
	},
	{
		domain: 'eatthisfirsttonight.com',
		bought: 'Bought while throwing out a bag of spinach',
		say: '“I send a photo of my groceries. At 4:30 every day, text me what’s about to go off and one thing to cook with it.”',
		standing: [
			'A number you can text a photo to',
			'A list of what’s in the fridge and when it turns',
			'A job that runs at 4:30 in each person’s time zone',
			'A one-page site where friends can join',
		],
		monday:
			'Your sister asks how to add her fridge. She’s in before she finishes the sentence.',
		color: stock.mint,
		scene: FridgeShelf,
	},
	{
		domain: 'zineroulette.com',
		bought: 'Bought on the bus back from a print fair',
		say: '“People sign up with an address and what they make. On the first of the month, pair everyone up and email them their partner. Never the same pair twice.”',
		standing: [
			'Sign-in by email link, so nobody invents a password',
			'Addresses shown only to that month’s partner',
			'Pairing that remembers every past swap',
			'A quiet nudge on the 20th if nothing was posted',
		],
		monday:
			'Nine people, one of them in Porto. An odd number, so you’re in too.',
		color: stock.yellow,
		scene: Envelope,
	},
	{
		domain: 'gamenightjury.com',
		bought: 'Bought at 2:14 a.m., after an hour of choosing and no playing',
		say: '“Give the group a link. Everyone gets two votes, we have five players and two hours, and Dan can’t pick the long one again.”',
		standing: [
			'A voting link that works in the group chat',
			'Your shelf, with player counts and honest play times',
			'A cutoff at 6 p.m. and the result posted back',
			'A record of who chose last, for fairness and for Dan',
		],
		monday:
			'Two other groups are using it. One asks if they can pay to add a second shelf.',
		color: stock.pink,
		scene: GameBoxes,
	},
]

const commits = [
	['Fri 9:14 pm', 'init'],
	['Fri 10:50 pm', 'try four fonts, keep the first one'],
	['Sat 10:02 am', 'google sign-in'],
	['Sat 1:37 pm', 'magic links land in spam, more DNS records'],
	['Sat 4:20 pm', 'stripe webhook'],
	['Sat 6:55 pm', 'stripe webhook, raw body this time'],
	['Sat 11:48 pm', 'cron works locally. only locally'],
	['Sun 11:30 am', 'you can list a ladder!!'],
	['Sun 3:15 pm', 'revert “you can list a ladder”, broke sign-in'],
	['Sun 9:40 pm', 'README: coming soon'],
] as const

const renewals = [
	{
		domain: 'whohasaladder.com',
		due: 'Renews January 9',
		evidence:
			'31 households, 14 loans last month. Three people asked about pressure washers.',
		verdict: 'Keep',
		action: 'Renewed for two years. Pressure washers went in on Tuesday.',
		color: stock.yellow,
	},
	{
		domain: 'rentmysourdough.com',
		due: 'Renews January 16',
		evidence:
			'Four sign-ups, all friends. Two of them only ever used the feeding reminder.',
		verdict: 'Shrink it',
		action:
			'The reminder is its own tiny thing now. The rental marketplace can rest.',
		color: stock.blue,
	},
	{
		domain: 'standupexcuse.com',
		due: 'Renews January 22',
		evidence: 'No visits since the week you made it. It was funny that week.',
		verdict: 'Let go',
		action:
			'Page down, scheduled jobs off, and a reminder to cancel auto-renew. The code and the jokes are saved.',
		color: stock.pink,
	},
] as const

const drawerCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '38rem',
	height: 'auto',
	marginInline: 'auto',
	fontFamily: typography.fontFamily,
	'& text': { fill: stock.ink },
	'& .domain': { fontSize: 23, fontWeight: 650 },
	'& .note': { fontSize: 23, fill: stock.soft },
	'& .title': { fontSize: 28, fontWeight: 760 },
	'& .small': { fontSize: 23 },
	'& .labelText': { fontSize: 25, fontWeight: 650 },
	'& .edge': { stroke: 'oklch(0.27 0.04 240 / .28)', strokeWidth: 1.5 },
	'& .cabinet': {
		fill: 'light-dark(oklch(0.5 0.075 225), oklch(0.42 0.065 228))',
	},
	'& .closed': {
		fill: 'light-dark(oklch(0.57 0.08 222), oklch(0.49 0.07 226))',
	},
	'& .hollow': { fill: 'oklch(0.26 0.04 235)' },
	'& .front': {
		fill: 'light-dark(oklch(0.6 0.085 222), oklch(0.53 0.075 226))',
	},
	'& .lip': { fill: 'light-dark(oklch(0.7 0.075 220), oklch(0.63 0.07 224))' },
	'& .label': {
		fill: stock.white,
		stroke: 'oklch(0.36 0.05 232)',
		strokeWidth: 5,
	},
	'& .pull': {
		stroke: 'oklch(0.36 0.05 232)',
		strokeWidth: 13,
		strokeLinecap: 'round',
	},
	'& .eave': {
		fill: 'none',
		stroke: stock.ink,
		strokeWidth: 6,
		strokeLinejoin: 'round',
		strokeLinecap: 'round',
	},
	'& .ladder': { fill: 'none', stroke: stock.yellow, strokeWidth: 4 },
}
const rise = keyframes({ from: { transform: 'translateY(270px)' } })
const riseCss: CSSObject = {
	animation: `${rise} 1.3s cubic-bezier(.2, .9, .25, 1) .35s backwards`,
}

const sceneCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	fontFamily: typography.fontFamily,
	'& text': { fontSize: 22, fontWeight: 550, fill: stock.ink },
	'& .faint': { fill: stock.soft },
	'& .line': { fill: 'none', stroke: stock.ink, strokeWidth: 2.5 },
	'& .pith': { fill: 'none', stroke: 'oklch(0.83 0.15 98)', strokeWidth: 3 },
}
const spin = keyframes({ to: { transform: 'rotate(360deg)' } })
const spinCss: CSSObject = {
	transformBox: 'fill-box',
	transformOrigin: 'center',
	animation: `${spin} 3s linear infinite`,
}

const weekendCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'end',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const logCss: CSSObject = {
	fontFamily: typography.fontFamilyMono,
	fontSize: '.92rem',
	lineHeight: 1.45,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '7.5rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.sm,
		color: colors.textMuted,
		'@media (max-width: 480px)': {
			gridTemplateColumns: '6.4rem minmax(0, 1fr)',
			gap: spacing.sm,
			fontSize: '.84rem',
		},
	},
	'& .idea': {
		marginInline: `calc(${spacing.sm} * -1)`,
		paddingInline: spacing.sm,
		background: stock.yellow,
		color: stock.ink,
		fontWeight: 700,
	},
}
const talkCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.7rem', fontWeight: 680, lineHeight: 1.15 },
	'& p': { color: colors.textMuted },
}

const pickerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '16rem minmax(0, 1fr)',
	gap: `clamp(${spacing.lg}, 3vw, ${spacing['2xl']})`,
	alignItems: 'start',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const pickListCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'@media (max-width: 900px)': { justifyItems: 'start' },
}
const pickButtonCss: CSSObject = { justifyContent: 'flex-start' }
const ideaCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 1fr)',
	gap: `${spacing.md} clamp(${spacing.lg}, 3vw, ${spacing['2xl']})`,
	minHeight: '29rem',
	gridTemplateRows: 'auto 1fr',
	padding: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	background: 'var(--card)',
	color: stock.ink,
	// Friday and Sunday run down the right; Monday tucks under the drawing.
	'& > div:nth-of-type(2)': { gridArea: '1 / 2 / span 2' },
	'& h3': { fontSize: '1.2rem', fontWeight: 680, lineHeight: 1.25 },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gridTemplateRows: 'none',
		gap: spacing.lg,
		minHeight: 0,
		'& > div:nth-of-type(2)': { gridArea: 'auto' },
	},
}
const ideaColumnCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
}
const ideaSayCss: CSSObject = {
	fontSize: '1.15rem',
	fontWeight: 600,
	lineHeight: 1.45,
}
const standingCss: CSSObject = {
	borderTop: `1.5px solid ${stock.ink}`,
	'& li': {
		paddingBlock: spacing.sm,
		borderBottom: '1px solid oklch(0.27 0.04 240 / .25)',
		lineHeight: 1.4,
	},
}

const launchCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const draftCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	fontSize: 'clamp(1.1rem, 1.7vw, 1.3rem)',
	lineHeight: 1.55,
	'& h3': {
		fontSize: 'clamp(1.6rem, 3vw, 2.3rem)',
		fontWeight: 700,
		lineHeight: 1.15,
		letterSpacing: '-0.02em',
	},
	'& del': {
		color: colors.textMuted,
		textDecorationColor: 'var(--for-accent)',
		textDecorationThickness: '2px',
	},
	'& ins': { textDecoration: 'none', color: 'var(--for-accent)' },
}
const threadCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& li': { display: 'grid', gap: spacing.xs },
	'& .ask': { color: colors.textMuted },
	'& .done': { fontWeight: 620 },
}

const renewalsCss: CSSObject = {
	display: 'grid',
	// Each card sits in front of the last, like the drawer they came from.
	'& > li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)',
		gap: `${spacing.md} ${spacing.xl}`,
		width: 'min(100%, 50rem)',
		boxSizing: 'border-box',
		padding: `${spacing.lg} ${spacing.xl} calc(${spacing.xl} * 1.4)`,
		background: 'var(--card)',
		color: stock.ink,
		boxShadow: '0 -10px 24px -18px rgb(0 0 0 / .55)',
	},
	'& > li + li': { marginTop: `calc(${spacing.lg} * -1)` },
	'& > li:nth-of-type(2)': { justifySelf: 'center' },
	'& > li:nth-of-type(3)': {
		justifySelf: 'end',
		paddingBottom: spacing.xl,
	},
	'& h3': {
		fontSize: '1.3rem',
		fontWeight: 700,
		overflowWrap: 'anywhere',
	},
	'& .facts': { display: 'grid', alignContent: 'start', gap: spacing.sm },
	'& .due': { fontSize: '.92rem', color: stock.soft },
	'& .verdict': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(2.1rem, 4vw, 3rem)',
		fontWeight: 760,
		lineHeight: 1,
		letterSpacing: '-0.035em',
	},
	'@media (max-width: 700px)': {
		'& > li': {
			gridTemplateColumns: 'minmax(0, 1fr)',
			paddingInline: spacing.lg,
		},
	},
}

export function Page() {
	const [picked, setPicked] = useState(0)
	const idea = ideas[picked] ?? ideas[0]!
	const Scene = idea.scene
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="indie-hackers"
				action="Pull one out of the drawer"
				lead="You own nine domains and zero launches. Tell your agent what one of them was supposed to be, and Kody gives it accounts, saved data, email, scheduled jobs and that domain, so it’s live while you still like it."
				visual={<DomainDrawer />}
			/>

			<ForSection
				title="Last weekend, according to git"
				lead="You had a free Saturday and a good idea. Here’s what the repo says you did with them."
			>
				<div css={weekendCss}>
					<ol css={logCss}>
						{commits.map(([time, message]) => (
							<li
								key={time}
								className={time === 'Sun 11:30 am' ? 'idea' : undefined}
							>
								<span>{time}</span>
								<span>{message}</span>
							</li>
						))}
					</ol>
					<div css={talkCss}>
						<h3>Ten commits. One was the idea, and you reverted it.</h3>
						<p>
							Every project starts with the same toll: sign-in, sender records,
							a webhook you’ll debug at dinner, a cron job that needs somewhere
							to live. By the time it’s paid, a better idea has shown up and the
							registrar has your card on file.
						</p>
						<p>
							On Kody your agent starts past all of that. The first thing you
							make is the ladder part. The second is whatever a neighbor says
							after trying it.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Pick a domain. See what’s there by Sunday night."
				lead="Some of these want a screen. One is better as a daily text. You say how it should behave and your agent builds that shape."
			>
				<div css={pickerCss}>
					<div role="group" aria-label="Pick a domain" css={pickListCss}>
						{ideas.map((option, index) => (
							<Button
								key={option.domain}
								size="lg"
								variant={index === picked ? 'primary' : 'secondary'}
								aria-pressed={index === picked}
								onClick={() => setPicked(index)}
								css={pickButtonCss}
							>
								{option.domain}
							</Button>
						))}
					</div>
					<div
						aria-live="polite"
						css={ideaCss}
						style={{ '--card': idea.color } as CSSProperties}
					>
						<div css={ideaColumnCss}>
							<Scene />
							<p>{idea.bought}.</p>
						</div>
						<div css={ideaColumnCss}>
							<h3>Friday, you say</h3>
							<p css={ideaSayCss}>{idea.say}</p>
							<h3>Sunday, it has</h3>
							<ul css={standingCss}>
								{idea.standing.map((item) => (
									<li key={item}>{item}</li>
								))}
							</ul>
						</div>
						<div css={ideaColumnCss}>
							<h3>Monday</h3>
							<p>{idea.monday}</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="You can’t Show HN a waitlist"
				lead="Sign-up pages are off topic there, and people want to poke the thing before they hand over an email. So launch with something to poke, and a post that sounds like you made it."
			>
				<div css={launchCss}>
					<div css={draftCss}>
						<h3>Show HN: Borrow a ladder from someone on your street</h3>
						<p>
							<del>
								We’re excited to announce a community-powered platform for
								peer-to-peer tool access.
							</del>{' '}
							<ins>
								I needed a ladder for one gutter and my neighbor, it turned out,
								owned three.
							</ins>
						</p>
						<p>
							Type your street and see what people will lend. There’s a demo
							street loaded, so you can try it without an account.{' '}
							<del>Join the waitlist for early access.</del>
						</p>
						<p>
							<ins>
								The hard part was getting ladders back. It asks the borrower on
								Sunday evening, and it asks nicely.
							</ins>
						</p>
					</div>
					<div css={talkCss}>
						<h3>Then you stay in the thread</h3>
						<ul css={threadCss}>
							<li>
								<p className="ask">“Can I hide my house number?”</p>
								<p className="done">
									Hidden until a loan is agreed. Live before your reply is.
								</p>
							</li>
							<li>
								<p className="ask">“Does it work for an allotment?”</p>
								<p className="done">
									A street can be any group now. They named theirs Plot 40.
								</p>
							</li>
							<li>
								<p className="ask">“I’d pay for this for our co-op.”</p>
								<p className="done">
									A Stripe link and a co-op page, the same afternoon.
								</p>
							</li>
						</ul>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Renewal season, with evidence"
				lead="The registrar email arrives and you renew out of guilt. Next time it comes with what happened since you bought the name, and a suggestion."
			>
				<ol css={renewalsCss}>
					{renewals.map((renewal) => (
						<li
							key={renewal.domain}
							style={{ '--card': renewal.color } as CSSProperties}
						>
							<div className="facts">
								<h3>{renewal.domain}</h3>
								<p className="due">{renewal.due}</p>
								<p>{renewal.evidence}</p>
							</div>
							<div className="facts">
								<p className="verdict">{renewal.verdict}</p>
								<p>{renewal.action}</p>
							</div>
						</li>
					))}
				</ol>
			</ForSection>

			<ForSection
				title="The starter stack you set up again for every idea"
				lead="Each one makes sense for a product with customers. You’re paying before you know if there’ll be any, and wiring them together is the weekend."
			>
				<ForLedger
					rows={[
						{
							name: 'ShipFast',
							price: 'Starter: $299 one-time, before promotions',
							job: 'A Next.js boilerplate with sign-in, payments and email wired up',
							instead:
								'Your agent starts from the parts your last project already uses, sign-in included, and skips the ones this idea doesn’t need.',
						},
						{
							name: 'Waitlister',
							price: 'Launch: $19/mo billed monthly',
							job: 'A pre-launch page, referrals and emails to the list',
							instead:
								'A working first version at the domain, with a sign-up list behind it that belongs to you.',
						},
						{
							name: 'Loops',
							price: 'Growth: $49/month for up to 5,000 subscribed contacts',
							job: 'Welcome emails, product emails, launch announcements',
							instead:
								'Welcome notes that know what each person tried, and a hello from you to the ones who came back twice.',
						},
						{
							name: 'Plausible',
							price: 'Starter: $9/month, one site, up to 10k monthly pageviews',
							job: 'Seeing if anyone showed up',
							instead:
								'A Monday note across every idea you have live: who came, who returned, and which one went quiet.',
						},
						{
							name: 'Canny',
							price: 'Pro: $79/mo billed yearly',
							job: 'Feature requests, votes and a public roadmap',
							instead:
								'Requests gathered from replies, threads and DMs. When one ships, the person who asked hears first.',
						},
					]}
					keep={[
						'Stripe',
						'GitHub',
						'Your registrar',
						'Your editor',
						'Your agent',
					]}
					keepNote="Stripe still takes the money, GitHub still holds your repos, and your domains stay where you bought them at 2 a.m. The first real customer doesn’t mean a rewrite."
					sources={[
						{ label: 'ShipFast', href: 'https://shipfa.st/' },
						{ label: 'Waitlister', href: 'https://waitlister.me/pricing' },
						{ label: 'Loops', href: 'https://loops.so/pricing' },
						{ label: 'Plausible', href: 'https://plausible.io/' },
						{ label: 'Canny', href: 'https://canny.io/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="indie-hackers"
				title="Which one still bugs you?"
				prompt="I have a list of domains I bought for side projects and never launched. I’ll paste them in with a line on what each was meant to be. Ask me a few questions, help me pick the one I could show a stranger by Sunday, and build the smallest version with real sign-in and saved data. Then help me point the domain at it and draft a Show HN post in my own words."
			/>
		</ForPage>
	)
}
