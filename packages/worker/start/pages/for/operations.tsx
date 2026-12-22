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

/** Whiteboard by day, chalkboard by night. Red marker is for exceptions. */
const palette: ForPalette = {
	accent: ['oklch(0.51 0.19 22)', 'oklch(0.78 0.125 22)'],
	paper: ['oklch(0.955 0.008 215)', 'oklch(0.21 0.018 195)'],
	panel: ['oklch(0.91 0.016 212)', 'oklch(0.255 0.022 195)'],
}

const ride = keyframes({
	'0%': { offsetDistance: '0%', opacity: 0 },
	'7%': { opacity: 1 },
	'93%': { opacity: 1 },
	'100%': { offsetDistance: '100%', opacity: 0 },
})
const jot = keyframes({
	from: { clipPath: 'inset(-8px 100% -8px -8px)' },
	to: { clipPath: 'inset(-8px)' },
})
const circleDecision = keyframes({ from: { strokeDashoffset: 1 } })

const sketch = keyframes({ from: { strokeDashoffset: 1 } })
const boardCss: CSSObject = {
	viewTimelineName: '--board',

	'& .marker:not(.faint) > path': {
		strokeDasharray: 1,
		animation: `${sketch} .5s ease-out backwards`,
	},

	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'--ink': 'light-dark(oklch(0.27 0.03 250), oklch(0.93 0.015 200))',
	'& .board': {
		fill: 'light-dark(oklch(0.995 0.002 215), oklch(0.29 0.028 180))',
		stroke: 'light-dark(oklch(0.8 0.012 220), oklch(0.46 0.03 70))',
		strokeWidth: 5,
		filter: 'drop-shadow(0px 7px 6px rgb(0 0 0 / .1))',
	},

	'& .tray': {
		fill: 'light-dark(oklch(0.8 0.012 220), oklch(0.46 0.03 70))',
	},
	'& .marker': {
		fill: 'none',
		stroke: 'var(--ink)',
		strokeWidth: 3,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& .faint': { opacity: 0.6 },
	'& .red': { stroke: 'var(--for-accent)' },
	'& text': {
		fontFamily: 'var(--font-display)',
		fontSize: 20,
		fontWeight: 600,
		fill: 'var(--ink)',
	},
	'& .redText text, & text.redText': { fill: 'var(--for-accent)' },
	'& .jot': { animation: `${jot} .5s ease-out backwards` },
	'& .ring': {
		strokeDasharray: 1,
		animation: `${circleDecision} .62s ease-out 1.5s backwards`,
	},
	'& .track': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 6,
		strokeLinecap: 'round',
	},
	'& .stop': {
		fill: 'var(--for-paper)',
		stroke: 'var(--for-accent)',
		strokeWidth: 4,
	},
	'& .stopLabel': { fontSize: 20, fontWeight: 550, fill: colors.textMuted },
	'& .tag rect': { fill: 'var(--ink)' },
	'& .tag text': {
		fontSize: 20,
		fill: 'light-dark(oklch(0.98 0.004 215), oklch(0.2 0.02 195))',
	},
	'& .tag': {
		offsetRotate: '0deg',
		animation: `${ride} 18s linear infinite`,
	},
	'@supports (animation-timeline:view())': {
		'& .marker:not(.faint) > path, & .ring, & .jot': {
			animationTimeline: '--board',
			animationRange: 'entry 15% cover 44%',
			animationDuration: 'auto',
			animationDelay: '0s !important',
			animationFillMode: 'both',
		},
	},
}

const heroTrack =
	'M292 482V506Q292 530 268 530H106Q74 530 74 562V570Q74 602 106 602H446'
const heroTags = [
	{ text: 'Chairs, $340', width: 140, rest: '19%', delay: '-3.4s' },
	{ text: 'Laptops, $6,200', width: 172, rest: '55%', delay: '-9.4s' },
	{ text: 'Acme renewal', width: 152, rest: '88%', delay: '-15.4s' },
] as const

/** Red-marker additions, in the order people remembered them. */
const exceptions = [
	{ at: [132, 130], lines: ['software? IT first'], rotate: -3 },
	{ at: [318, 130], lines: ['unless it’s Q4,', 'then Raj too'], rotate: 2 },
	{
		at: [304, 288],
		lines: ['Carol out? Neha,', 'but only to $10k'],
		rotate: -2,
	},
	{ at: [48, 440], lines: ['no W-9? start over'], rotate: 2 },
	{ at: [374, 440], lines: ['Acme: net 45,', 'don’t ask'], rotate: -3 },
] as const

/** Marker lettering: each character leans and drifts a little, always the same. */
function Lettering(props: { x: number; y: number; text: string }) {
	const letters = Array.from(props.text)
	const lean = [-5, 3, 6, -3, 2, -6, 5, 0, -4, 4]
	const drift = [0, 1.2, -1.6, 0.8, 0.9, -1.7, 1.1, -0.7]
	return (
		<text
			x={props.x}
			y={props.y}
			rotate={letters.map((_, i) => lean[i % lean.length]).join(' ')}
			dy={letters.map((_, i) => drift[i % drift.length]).join(' ')}
		>
			{props.text}
		</text>
	)
}

/** A box drawn in one go: bowed sides and corners that don't quite meet. */
function sketchBox(x: number, y: number, w: number, h: number) {
	return `M${x - 4} ${y + 2}Q${x + w * 0.4} ${y - 4} ${x + w + 3} ${y + 1} ${x + w - 3} ${y + h * 0.5} ${x + w + 1} ${y + h + 2} ${x + w * 0.55} ${y + h - 3} ${x - 1} ${y + h + 1} ${x + 3} ${y + h * 0.45} ${x} ${y - 5}`
}

function Whiteboard() {
	return (
		<svg
			viewBox="0 0 520 646"
			role="img"
			aria-label="A purchase process sketched on a whiteboard. Requests over $5k go to Carol, unless it’s Q4, then Raj too. Red notes cover software, days Carol is out, missing W-9s and Acme. One line leaves the board and becomes a clean track carrying chairs, laptops and the Acme renewal."
			css={boardCss}
		>
			<rect className="board" x="4" y="4" width="512" height="474" rx="9" />
			<rect className="tray" x="330" y="478" width="150" height="9" rx="2" />

			<g aria-hidden="true" transform="translate(-12 0)">
				<rect x="347" y="466" width="76" height="11" rx="3" fill="var(--ink)" />
				<rect x="354" y="467" width="54" height="9" rx="1" fill="white" />
				<rect
					x="411"
					y="466"
					width="12"
					height="11"
					rx="2"
					fill="var(--for-accent)"
				/>
			</g>
			<g>
				<g className="marker">
					<path
						pathLength="1"
						style={{ animationDelay: '0.00s' }}
						d={sketchBox(30, 30, 180, 50)}
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.07s' }}
						d="M112 82C108 104 118 122 114 146M105 137 114 149 124 135"
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.13s' }}
						d="M112 153Q166 176 208 203 160 222 117 252 78 220 31 199 82 178 121 148"
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.20s' }}
						d="M207 201C236 196 262 209 298 204M287 195 300 204 288 214"
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.26s' }}
						d={sketchBox(304, 178, 126, 53)}
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.33s' }}
						d="M117 251C122 270 112 286 117 306M108 297 117 309 127 296"
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.39s' }}
						d={sketchBox(44, 310, 146, 52)}
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.46s' }}
						d="M191 338C214 342 220 360 243 376M230 377 246 378 242 363"
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.52s' }}
						d="M431 206C492 220 482 356 398 390M412 392 395 392 404 377"
					/>
					<path
						pathLength="1"
						style={{ animationDelay: '0.58s' }}
						d={sketchBox(247, 366, 145, 52)}
					/>
				</g>
				<g className="marker faint">
					<path d={sketchBox(386, 28, 102, 43)} />
					<path d="M212 50C260 38 320 62 378 48" strokeDasharray="7 9" />
				</g>
				<path
					className="marker red jot"
					d="M378 74 496 22M382 30 492 74"
					style={{ animationDelay: '.3s' }}
				/>
				<path
					className="marker red ring"
					pathLength="1"
					d="M290 204C288 164 442 160 446 204S300 256 289 212C286 182 380 164 420 174"
				/>
				<path
					className="marker red jot"
					strokeDasharray="9 8"
					d="M244 402C90 412 18 404 17 300 16 200 10 120 24 84M14 97 25 82 35 96"
					style={{ animationDelay: '2.7s' }}
				/>
			</g>
			<g>
				<Lettering x={50} y={61} text="Somebody asks" />
				<Lettering x={76} y={207} text="Over $5k?" />
				<Lettering x={236} y={190} text="yes" />
				<Lettering x={132} y={288} text="no" />
				<Lettering x={326} y={211} text="Ask Carol" />
				<Lettering x={62} y={343} text="Manager OK" />
				<Lettering x={264} y={398} text="Make the PO" />
				<Lettering x={398} y={57} text="Form v3" />
				<g className="redText">
					<Lettering x={232} y={82} text="nobody uses it" />
				</g>
				{exceptions.map(({ at: [x, y], lines, rotate }, index) => (
					<g
						key={lines[0]}
						className="redText jot"
						transform={`rotate(${rotate} ${x} ${y})`}
						style={{ animationDelay: `${0.7 + index * 0.6}s` }}
					>
						{lines.map((line, row) => (
							<Lettering key={line} x={x} y={y + row * 22} text={line} />
						))}
					</g>
				))}
			</g>
			<path
				className="track"
				d={`M300 420C284 440 300 462 292 482${heroTrack.slice(8)}`}
			/>
			{(
				[
					[150, 'approved'],
					[298, 'PO out'],
					[446, 'paid'],
				] as const
			).map(([x, label]) => (
				<g key={label}>
					<circle className="stop" cx={x} cy="602" r="8" />
					<text
						className="stopLabel"
						x={x}
						y="638"
						style={{ textAnchor: 'middle' }}
					>
						{label}
					</text>
				</g>
			))}
			{heroTags.map((tag) => (
				<g
					key={tag.text}
					className="tag"
					style={
						{
							offsetPath: `path("${heroTrack}")`,
							offsetDistance: tag.rest,
							animationDelay: tag.delay,
						} as CSSProperties
					}
				>
					<rect
						x={-tag.width / 2}
						y="-17"
						width={tag.width}
						height="34"
						rx="6"
					/>
					<text y="7" style={{ textAnchor: 'middle' }}>
						{tag.text}
					</text>
				</g>
			))}
		</svg>
	)
}

const script = [
	{
		line: 'Anyone can ask for anything, in Slack, by email or in the hallway.',
		note: 'Form v3 is retired. Three people had ever filled it in.',
	},
	{
		line: 'Their manager approves it. Over $5,000, Carol approves it instead.',
		note: 'The part that made it into the handbook.',
	},
	{
		line: 'Unless it’s Q4. Then Raj signs too, because the budget’s almost gone.',
		note: 'Learned every November, usually by a new manager.',
		exception: true,
	},
	{
		line: 'Software goes to IT first, whatever it costs.',
		note: 'Added the week two teams bought the same design tool.',
		exception: true,
	},
	{
		line: 'When Carol’s out, Neha signs, up to $10,000.',
		note: 'Carol sent this one in a text from the boarding line.',
		exception: true,
	},
	{
		line: 'Acme’s contract is approved for the year. Their invoice says net 30. We pay net 45.',
		note: 'Stefan worked that out with them in 2019. He’s left. It’s still true.',
		exception: true,
	},
] as const

type StopId = 'in' | 'it' | 'manager' | 'dana' | 'raj' | 'po' | 'vendor'
/** People sit on the siding. Requests only pull in when a rule sends them. */
const stops: ReadonlyArray<{ id: StopId; label: string; siding?: boolean }> = [
	{ id: 'in', label: 'Asked in Slack' },
	{ id: 'it', label: 'IT', siding: true },
	{ id: 'manager', label: 'Manager', siding: true },
	{ id: 'dana', label: 'Carol', siding: true },
	{ id: 'raj', label: 'Raj', siding: true },
	{ id: 'po', label: 'PO in QuickBooks' },
	{ id: 'vendor', label: 'Vendor told' },
]

const requests: ReadonlyArray<{
	name: string
	calls: ReadonlyArray<StopId>
	cover?: string
	title: string
	body: string
}> = [
	{
		name: 'Six chairs, $340',
		calls: ['manager'],
		title: 'One tap from a manager, then it’s ordered',
		body: 'The manager gets the item, the price and what’s left in the team’s budget, right in the Slack thread where it was asked. Carol never hears about chairs again.',
	},
	{
		name: 'Laptops in May, $6,200',
		calls: ['dana'],
		title: 'Carol decides with the quote in front of her',
		body: 'She sees the quote, the start dates of the four people who need laptops, and what the last batch cost. She replies “yes” from her phone, and the PO goes out with her name on it.',
	},
	{
		name: 'Same laptops, November',
		calls: ['dana', 'raj'],
		title: 'It’s Q4, so Raj is already on it',
		body: 'Carol and Raj are asked at the same moment, each with the Q4 spend so far. Nobody has to explain the November rule to the person who asked. They just see “waiting on Raj.”',
	},
	{
		name: 'Design tool, Carol’s away',
		calls: ['it', 'dana'],
		cover: 'Neha for Carol',
		title: 'IT looks for a spare license, Neha signs',
		body: 'It’s software, so IT checks whether another team already pays for it. It’s $7,800 and Carol’s calendar says she’s out until the 14th, so it goes to Neha. Carol comes back to a two-line note about it.',
	},
	{
		name: 'Acme renewal, $4,100',
		calls: [],
		title: 'Straight through, and paid on net 45',
		body: 'The yearly contract already has a yes on it, so nobody’s interrupted. The due date is fixed before the bill lands in QuickBooks, and Stefan’s old deal survives another year.',
	},
]

type Layout = {
	/** Position of stop `index` along the line, on or off the siding. */
	point: (index: number, siding: boolean) => readonly [number, number]
	vertical: boolean
}
const wide: Layout = {
	point: (index, siding) => [70 + index * 170, siding ? 120 : 40],
	vertical: false,
}
const tall: Layout = {
	point: (index, siding) => [siding ? 92 : 22, 24 + index * 66],
	vertical: true,
}

/** A track through each point, easing between the main line and the siding. */
function trackPath(layout: Layout, onSiding: (id: StopId) => boolean) {
	return stops
		.map((stop, index) => {
			const [x, y] = layout.point(index, onSiding(stop.id))
			if (index === 0) return `M${x} ${y}`
			const [px, py] = layout.point(index - 1, onSiding(stops[index - 1]!.id))
			return layout.vertical
				? `C${px} ${(py + y) / 2} ${x} ${(py + y) / 2} ${x} ${y}`
				: `C${(px + x) / 2} ${py} ${(px + x) / 2} ${y} ${x} ${y}`
		})
		.join('')
}

const travel = keyframes({ from: { offsetDistance: '0%' } })
const lineCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'& .rail': {
		fill: 'none',
		stroke: 'color-mix(in oklab, var(--color-text) 20%, transparent)',
		strokeWidth: 4,
	},
	'& .route': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 8,
		strokeLinecap: 'round',
	},
	'& circle': {
		fill: 'var(--for-paper)',
		stroke: 'color-mix(in oklab, var(--color-text) 35%, var(--for-paper))',
		strokeWidth: 4,
	},
	'& .on circle': { stroke: 'var(--for-accent)' },
	'& text': {
		fontFamily: 'var(--font-display)',
		fontSize: 18,
		fontWeight: 500,
		fill: colors.textMuted,
	},
	'& .on text': { fontWeight: 700, fill: colors.text },
	'& .parcel': {
		fill: colors.text,
		stroke: 'var(--for-paper)',
		strokeWidth: 3,
		offsetDistance: '100%',
		offsetRotate: '0deg',
		animation: `${travel} 2.6s cubic-bezier(.45, 0, .3, 1) backwards`,
	},
}
const wideCss: CSSObject = {
	'@media (max-width: 760px)': { display: 'none' },
}
const tallCss: CSSObject = {
	maxWidth: '22rem',
	'@media (min-width: 761px)': { display: 'none' },
}

function Line(props: { layout: Layout; request: (typeof requests)[number] }) {
	const { layout, request } = props
	const route = trackPath(layout, (id) => request.calls.includes(id))
	const called = stops
		.filter((stop) => request.calls.includes(stop.id))
		.map((stop) => (stop.id === 'dana' && request.cover) || stop.label)
	return (
		<svg
			viewBox={layout.vertical ? '0 0 340 446' : '0 0 1160 180'}
			role="img"
			aria-label={`${request.name}: ${called.length > 0 ? `stops at ${called.join(' and ')}` : 'no stops for approval'}, then the PO is made in QuickBooks and the vendor is told.`}
			css={[lineCss, layout.vertical ? tallCss : wideCss]}
		>
			<path className="rail" d={trackPath(layout, () => false)} />
			<path
				className="rail"
				d={trackPath(layout, (id) =>
					Boolean(stops.find((stop) => stop.id === id)?.siding),
				)}
			/>
			<path className="route" d={route} />
			{stops.map((stop, index) => {
				const [x, y] = layout.point(index, Boolean(stop.siding))
				const on = !stop.siding || request.calls.includes(stop.id)
				return (
					<g key={stop.id} className={on ? 'on' : undefined}>
						<circle cx={x} cy={y} r="10" />
						<text
							x={layout.vertical ? x + 24 : x}
							y={layout.vertical ? y + 6 : stop.siding ? y + 40 : y - 24}
							style={{ textAnchor: layout.vertical ? 'start' : 'middle' }}
						>
							{(stop.id === 'dana' && request.cover) || stop.label}
						</text>
					</g>
				)
			})}
			<rect
				key={request.name}
				className="parcel"
				x="-15"
				y="-12"
				width="30"
				height="24"
				rx="5"
				style={{ offsetPath: `path("${route}")` } as CSSProperties}
			/>
		</svg>
	)
}

const knots = [
	{
		name: 'New vendor setup',
		path: 'M0 60H70C130 60 150 14 112 14S80 92 134 96 196 30 156 26 110 74 170 74 214 60 240 60H400',
		snag: 'Except when a vendor emails to change their bank details.',
		body: 'The W-9 gets asked for once, chased twice and filed. A bank change stops everything until somebody has called the number you already had on file and noted who picked up.',
	},
	{
		name: 'The new hire’s first Monday',
		path: 'M0 60H46C110 60 88 104 134 98S178 22 142 20 86 58 128 66 212 98 214 56 180 22 182 44 204 60 246 60H400',
		snag: 'Except contractors, who don’t get a badge, and Denver, where laptops take a week.',
		body: 'Start dates come from payroll. The Denver laptop is ordered nine days out, and when tracking stalls you hear on Wednesday, while there’s still time to lend one.',
	},
	{
		name: 'Somebody’s last Friday',
		path: 'M0 60H88C140 60 120 10 160 14S196 106 150 104 104 38 148 40 230 88 224 48 184 60 250 60H400',
		snag: 'Except they own the all-hands invite and the shared Dropbox.',
		body: 'Before any account closes, what they own gets a new owner. Accounts close at five, their mail goes to their manager, and the box for the laptop is already on its way.',
	},
	{
		name: 'The Monday numbers',
		path: 'M0 60H60C124 60 146 100 178 86S150 12 118 22 96 96 146 88 236 26 214 24 184 60 236 60H400',
		snag: 'Except the warehouse file is late, and someone renamed “Qty” again.',
		body: 'The report still lands at eight. It recognizes the column, marks last week’s warehouse figure as last week’s, and asks Tomás for the new file so you don’t have to.',
	},
] as const

const scriptBandCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0,.95fr) minmax(0,1fr)',
	alignItems: 'start',
	'& > svg': {
		position: 'sticky',
		top: '5rem',
		maxWidth: 'min(100%,68vh)',
		marginInline: 'auto',
	},
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0,1fr)',
		'& > svg': { position: 'static', maxWidth: '30rem' },
	},

	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} * 1.25))`,
	paddingBlock: `${spacing['2xl']} calc(${spacing['2xl']} * 2)`,
}
const scriptHeadCss: CSSObject = {
	gridColumn: '1/-1',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
	alignItems: 'end',
	gap: `${spacing.md} ${spacing['2xl']}`,
	'& h2': {
		fontSize: 'clamp(2.2rem, 5vw, 3.7rem)',
		fontWeight: 700,
		lineHeight: 1.03,
		letterSpacing: '-0.035em',
	},
	'& p': { fontSize: '1.12rem', color: colors.textMuted },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const scriptCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0,1fr)',
		alignItems: 'baseline',
		gap: spacing.xs,
	},
	'& p': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.35rem, 2.6vw, 1.95rem)',
		fontWeight: 600,
		lineHeight: 1.3,
		letterSpacing: '-0.015em',
	},
	'& .exception p': { color: 'var(--for-accent)' },
	'& .exception': {
		paddingLeft: `clamp(${spacing.md}, 5vw, calc(${spacing.xl} * 2))`,
	},
	'& small': { fontSize: '.98rem', lineHeight: 1.45, color: colors.textMuted },
}
const runnerCss: CSSObject = { display: 'grid', gap: spacing['2xl'] }
const pickCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const outcomeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
	gap: `${spacing.md} ${spacing['2xl']}`,
	minHeight: '6rem',
	alignItems: 'start',
	'& h3': { fontSize: '1.7rem', fontWeight: 650, lineHeight: 1.15 },
	'& p': { fontSize: '1.08rem' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		alignContent: 'start',
		minHeight: '17rem',
	},
}
const knotsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `calc(${spacing['2xl']} * 1.25) calc(${spacing['2xl']} * 1.5)`,
	'& li': { display: 'grid', alignContent: 'start', gap: spacing.sm },
	'& svg': {
		display: 'block',
		width: '100%',
		height: 'auto',
		marginBottom: spacing.sm,
		fill: 'none',
		stroke: colors.text,
		strokeWidth: 3.5,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& h3': { fontSize: '1.55rem', fontWeight: 650, lineHeight: 1.2 },
	'& .snag': {
		fontSize: '1.1rem',
		fontWeight: 600,
		color: 'var(--for-accent)',
	},
	'& .body': { color: colors.textMuted },
	'@media (min-width: 761px)': {
		'& li:nth-of-type(even)': { marginTop: spacing['2xl'] },
	},
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

export function Page() {
	const [picked, setPicked] = useState(2)
	const request = requests[picked]!
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="operations"

				action="Build an approval flow"
				lead="Take a photo of the whiteboard. Your AI agent can turn it into software that runs on Kody. When Carol takes a vacation, say “Let Neha cover for Carol up to $10,000.”"
				layout="cinema"
				backdrop={{
					src: '/images/for/operations.webp',
					alt: 'A red chalk circle marks a decision on a sunlit blackboard.',
					position: '95% center',
				}}
			/>

			<section css={[wrapCss, scriptBandCss]}>
				<div css={scriptHeadCss}>
					<h2>The exceptions are the process</h2>
					<p>
						The handbook says “request, approve, order.” The rest is scattered
						across a meeting, a text and the margins of the board. Here’s what
						your agent needs to hear.
					</p>
				</div>
				<Whiteboard />
				<ol css={scriptCss}>
					{script.map((rule) => (
						<li
							key={rule.line}
							className={'exception' in rule ? 'exception' : undefined}
						>
							<p>{rule.line}</p>
							<small>{rule.note}</small>
						</li>
					))}
				</ol>
			</section>

			<ForSection
				title="Send a purchase through it"
				lead="Same six sentences, five different requests. Each one only stops where somebody has a decision to make."
			>
				<div css={runnerCss}>
					<div role="group" aria-label="Choose a request" css={pickCss}>
						{requests.map((option, index) => (
							<Button
								key={option.name}
								size="sm"
								variant={index === picked ? 'primary' : 'secondary'}
								aria-pressed={index === picked}
								onClick={() => setPicked(index)}
							>
								{option.name}
							</Button>
						))}
					</div>
					<Line layout={wide} request={request} />
					<Line layout={tall} request={request} />
					<div aria-live="polite" css={outcomeCss}>
						<h3>{request.title}</h3>
						<p>{request.body}</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Every process you own has a knot in it"
				lead="You know exactly where each one is, because it’s where people ping you. Tell your agent about the knot first. The straight parts are easy."
			>
				<ul css={knotsCss}>
					{knots.map((knot) => (
						<li key={knot.name}>
							<svg viewBox="0 0 404 112" aria-hidden="true">
								<path d={knot.path} />
								<path d="M388 50 400 60 388 70" />
							</svg>
							<h3>{knot.name}</h3>
							<p className="snag">{knot.snag}</p>
							<p className="body">{knot.body}</p>
						</li>
					))}
				</ul>
			</ForSection>

			<ForSection
				title="What it costs to get a request from Slack to Carol"
				lead="A form tool, a checklist tool, a tracker and the glue between them, all priced by the seat or the step. And you still send the “any update on this?” message yourself."
			>
				<ForLedger
					rows={[
						{
							name: 'Zapier',
							price: 'Team: from $69/month, billed annually, 2,000 tasks',
							job: 'Passing requests between the form, Slack and the tracker',
							instead:
								'Handoffs that know the Q4 rule. When a step fails, you hear which request is stuck and what it needs.',
						},
						{
							name: 'Smartsheet',
							price: 'Business: $19 per member/month billed yearly, 3+ members',
							job: 'The request tracker, with approvals and reminders',
							instead:
								'A Google Sheet that’s true, because the process fills in the status column instead of the people.',
						},
						{
							name: 'Tallyfy',
							price:
								'Full seat: $300/year. Light seat: $100/year. Billed annually',
							job: 'Running the same procedure again with assigned tasks',
							instead:
								'Each person gets the one thing they owe, in the channel they already read. There are no tasks to go check off.',
						},
						{
							name: 'Process Street',
							job: 'Checklists for onboarding, offboarding and vendor setup',
							instead:
								'The steps that software can do are done. The two that need a human arrive with the context attached.',
						},
					]}
					keep={[
						'Slack',
						'Google Workspace',
						'QuickBooks',
						'Payroll',
						'DocuSign',
						'Your ERP',
					]}
					keepNote="POs still live in accounting, start dates still live in payroll, and contracts still get signed where Legal likes them. Kody carries the request between them and leaves a record of who said yes."
					sources={[
						{ label: 'Zapier', href: 'https://zapier.com/pricing' },
						{ label: 'Smartsheet', href: 'https://www.smartsheet.com/pricing' },
						{ label: 'Tallyfy', href: 'https://tallyfy.com/pricing/' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="operations"
				title="Start with a photo of the whiteboard"
				growth="Ask your agent to follow a request all the way to payment. A yes in Slack could start a vendor check, reserve budget and give finance the paperwork."
				prompt="Turn this sketch into a purchase request form. Show who approves each amount, ask about missing rules and let me test a few requests without notifying anyone."
				requirements="Ask me to confirm the steps you read from the sketch, currencies, amount boundaries, substitute approvers, effective dates and exceptions. Show the selected route and rule behind every step. Keep a record of decisions. Prevent self-approval and stop on conflicting rules."
				testCase="Test amounts just below, exactly at and just above each limit. Repeat with the approver away and above the substitute’s authority. Missing coverage should go to review, never automatic approval or payment."
			/>
		</ForPage>
	)
}
