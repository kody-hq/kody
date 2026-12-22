/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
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
	accent: ['oklch(0.43 0.13 325)', 'oklch(0.87 0.11 85)'],
	paper: ['oklch(0.978 0.007 315)', 'oklch(0.195 0.03 312)'],
	panel: ['oklch(0.945 0.032 88)', 'oklch(0.245 0.038 312)'],
}

const ink = 'oklch(0.24 0.05 312)'

/** The strip runs from 3:00 to 8:30 p.m. Every time is minutes after 3:00. */
const stripMinutes = 330
const sunset = 248

type Scenario = 'plan' | 'late' | 'rain'
type Span = readonly [start: number, end: number]

const scenarios: Record<
	Scenario,
	{ button: string; text: string; result: string; guests: number }
> = {
	plan: {
		button: 'As planned',
		text: '“We’re on time. Leave everyone alone.”',
		result:
			'Each vendor has only their own cues, with the gate code, the parking and your cell number on top.',
		guests: 90,
	},
	late: {
		button: 'The shuttle’s late',
		text: '“Shuttle’s stuck behind an accident. Push the ceremony 20.”',
		result:
			'Cocktail hour gives back ten minutes, dinner and toasts give back five each. Sunset won’t wait, so the portraits stay put and the first dance still starts at 7:40.',
		guests: 110,
	},
	rain: {
		button: 'Rain at four',
		text: '“Radar looks bad. Ceremony’s in the barn. Same time.”',
		result:
			'The arch goes inside before the first drop, the shuttle unloads at the barn door, and the photographer trades the hill for the hayloft.',
		guests: 90,
	},
}

type Cue = {
	label: string
	rainLabel?: string
	plan: Span
	late?: Span
	rain?: Span
	/** A cue nothing is allowed to move. */
	held?: boolean
}
type Vendor = {
	name: string
	color: string
	cues: ReadonlyArray<Cue>
	/** What this vendor is told, and the time it replaces. */
	told: Record<Scenario, { say: string; was?: string }>
}

const vendors: ReadonlyArray<Vendor> = [
	{
		name: 'Shuttle',
		color: 'oklch(0.86 0.08 235)',
		cues: [{ label: 'Hotel run', plan: [30, 70], late: [30, 90] }],
		told: {
			plan: { say: 'Last guests off by 4:10' },
			late: { say: 'Last guests off by 4:30', was: '4:10' },
			rain: { say: 'Drop at the barn door' },
		},
	},
	{
		name: 'Florist',
		color: 'oklch(0.86 0.09 350)',
		cues: [
			{
				label: 'Arch, aisle',
				rainLabel: 'Arch to barn',
				plan: [0, 50],
				rain: [15, 55],
			},
			{ label: 'Reset', plan: [125, 155], late: [145, 175] },
		],
		told: {
			plan: { say: 'Move the arch at 5:05' },
			late: { say: 'Move the arch at 5:25', was: '5:05' },
			rain: { say: 'Arch in the barn by 3:55' },
		},
	},
	{
		name: 'String trio',
		color: 'oklch(0.86 0.07 300)',
		cues: [
			{ label: 'Prelude', plan: [60, 90], late: [60, 110] },
			{ label: 'Ceremony', plan: [90, 120], late: [110, 140] },
		],
		told: {
			plan: { say: 'Processional at 4:30' },
			late: { say: 'Keep playing until 4:50', was: '4:30' },
			rain: { say: 'Set up by the hayloft stairs' },
		},
	},
	{
		name: 'Kitchen',
		color: 'oklch(0.87 0.09 75)',
		cues: [
			{ label: 'Passed apps', plan: [120, 180], late: [140, 190] },
			{ label: 'Dinner', plan: [185, 260], late: [195, 265] },
		],
		told: {
			plan: { say: 'Salads down at 6:05' },
			late: { say: 'Salads down at 6:15', was: '6:05' },
			rain: { say: 'Pass apps on the porch' },
		},
	},
	{
		name: 'Photographer',
		color: 'oklch(0.87 0.08 170)',
		cues: [
			{ label: 'Family list', plan: [125, 160], late: [145, 175] },
			{
				label: 'Sunset',
				rainLabel: 'Hayloft',
				plan: [222, 246],
				held: true,
			},
		],
		told: {
			plan: { say: 'Family list at 5:05' },
			late: { say: 'Family list at 5:25', was: '5:05' },
			rain: { say: 'Family list on the porch' },
		},
	},
	{
		name: 'Band',
		color: 'oklch(0.88 0.1 110)',
		cues: [
			{ label: 'Soundcheck', plan: [0, 45] },
			{ label: 'First dance', plan: [280, 330], held: true },
		],
		told: {
			plan: { say: 'First dance at 7:40' },
			late: { say: 'First dance holds at 7:40' },
			rain: { say: 'First dance holds at 7:40' },
		},
	},
]

function percent(minutes: number) {
	return `${((minutes / stripMinutes) * 100).toFixed(2)}%`
}

function spanStyle([start, end]: Span, [planStart, planEnd]: Span) {
	return {
		left: percent(start),
		width: percent(end - start),
		'--plan-left': percent(planStart),
		'--plan-width': percent(planEnd - planStart),
	} as CSSProperties
}

/** Scenery that stands on the time axis, so a late ceremony visibly moves. */
function Standing(props: {
	at: number
	planned?: number
	width: string
	viewBox: string
	hidden?: boolean
	children: ReactNode
}) {
	return (
		<svg
			viewBox={props.viewBox}
			css={standingCss}
			style={
				{
					left: percent(props.at),
					width: props.width,
					opacity: props.hidden ? 0 : 1,
					'--plan-left': percent(props.planned ?? props.at),
				} as CSSProperties
			}
		>
			{props.children}
		</svg>
	)
}

const chairs = [2, 15, 28, 82, 95, 108]
const bulbs = [
	[12, 22],
	[29, 31],
	[48, 35],
	[67, 35],
	[86, 31],
	[103, 22],
] as const
const rainDrops = [
	[29, 24],
	[34, 52],
	[38, 10],
	[43, 38],
	[47, 60],
	[51, 16],
	[55, 44],
	[60, 8],
	[64, 30],
	[68, 55],
	[73, 18],
	[78, 42],
] as const

function Scene(props: { scenario: Scenario }) {
	const raining = props.scenario === 'rain'
	const guests = scenarios[props.scenario].guests
	return (
		<div css={sceneCss} aria-hidden>
			<div
				css={cloudCss}
				data-raining={raining}
				style={{ opacity: raining ? 1 : 0 }}
			>
				{rainDrops.map(([left, top]) => (
					<i
						key={left}
						style={{
							left: `${left}%`,
							top: `${top}%`,
							animationDelay: `-${top * 0.032}s`,
						}}
					/>
				))}
			</div>
			<svg
				viewBox="0 0 1000 200"
				preserveAspectRatio="none"
				css={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
			>
				<path
					d="M814 32h3M889 13h3M954 50h3M873 53h3M966 19h3M916 69h3M849 69h3"
					stroke="#fff3db"
					strokeWidth="2.5"
					strokeLinecap="round"
					opacity=".75"
				/>
				<path
					d="M270 82Q308 78 352 76T428 84Q348 87 270 82ZM462 55Q540 38 624 55Q564 59 462 55ZM603 94Q665 85 692 95Q640 98 603 94Z"
					fill="#fff8dc"
					opacity=".48"
				/>
			</svg>
			<div css={sunCss} style={{ left: percent(sunset) }} />
			<svg viewBox="0 0 1000 80" preserveAspectRatio="none" css={hillsCss}>
				<path
					d="M0 25L57 10L98 21L200 4L340 24L490 34L670 21L722 32L850 8L886 14L932 1L1000 12V80H0Z"
					fill="#544967"
					opacity=".37"
				/>
				<path
					d="M0 34C120 8 230 12 350 30S610 50 730 34 900 4 1000 22V80H0Z"
					className="far"
				/>
				<path
					d="M0 58C180 46 320 50 500 56S820 62 1000 50V80H0Z"
					className="near"
				/>
			</svg>

			<Standing at={48} width="clamp(46px, 9%, 92px)" viewBox="0 0 92 46">
				<path
					d="M4 6Q4 2 8 2H76Q82 2 85 10L90 24V38H4Z"
					fill="oklch(0.97 0.01 90)"
				/>
				<path
					d="M10 9H24V21H10ZM28 9H42V21H28ZM46 9H60V21H46ZM65 9H76L81 21H65Z"
					fill="oklch(0.45 0.05 245)"
				/>
				<path d="M4 28H90" stroke="oklch(0.55 0.13 325)" strokeWidth="3" />
				<circle cx="22" cy="38" r="7" fill={ink} />
				<circle cx="70" cy="38" r="7" fill={ink} />
			</Standing>

			<Standing
				at={guests + 15}
				planned={105}
				hidden={raining}
				width="clamp(58px, 11.5%, 118px)"
				viewBox="0 0 118 84"
			>
				<path
					d="M42 82V34a17 17 0 0 1 34 0V82"
					fill="none"
					stroke="oklch(0.44 0.05 60)"
					strokeWidth="4"
				/>
				<g fill="oklch(0.6 0.1 145)">
					<circle cx="43" cy="44" r="6" />
					<circle cx="43" cy="28" r="7" />
					<circle cx="57" cy="16" r="7" />
					<circle cx="73" cy="24" r="6" />
				</g>
				<g fill="oklch(0.95 0.035 350)">
					<circle cx="42" cy="36" r="6" />
					<circle cx="48" cy="21" r="7" />
					<circle cx="66" cy="17" r="7" />
					<circle cx="76" cy="34" r="6" />
					<circle cx="77" cy="46" r="4" />
				</g>
				{chairs.map((x) => (
					<path
						key={x}
						d={`M${x} 60V83M${x} 71H${x + 8}V83M${x} 62H${x + 3}`}
						stroke="oklch(0.98 0.005 90)"
						strokeWidth="2.6"
						fill="none"
					/>
				))}
			</Standing>

			<Standing
				at={105}
				hidden={!raining}
				width="clamp(64px, 13%, 132px)"
				viewBox="0 0 132 92"
			>
				<path d="M12 92V42L34 14H98L120 42V92Z" fill="oklch(0.48 0.13 28)" />
				<path
					d="M4 47 32 9H100L128 47"
					fill="none"
					stroke="oklch(0.32 0.04 30)"
					strokeWidth="7"
				/>
				<path d="M46 92V54H86V92Z" fill="oklch(0.88 0.12 82)" />
				<path
					d="M46 92V54H86V92M57 25H75V39H57Z"
					fill="none"
					stroke="oklch(0.95 0.01 80)"
					strokeWidth="3.5"
				/>
				<path
					d="M58 92V74a8 8 0 0 1 16 0V92"
					fill="none"
					stroke="oklch(0.5 0.1 350)"
					strokeWidth="3"
				/>
			</Standing>

			<Standing at={208} width="clamp(74px, 17%, 172px)" viewBox="0 0 172 92">
				<path
					d="M10 50V90M162 50V90M48 46V90M124 46V90"
					stroke="oklch(0.42 0.05 55)"
					strokeWidth="3"
				/>
				<path d="M12 52H160V84H12Z" fill="oklch(0.85 0.1 78 / .55)" />
				<path
					d="M2 53Q34 40 48 10Q66 34 86 34T124 10Q138 40 170 53Q86 61 2 53Z"
					fill="oklch(0.985 0.012 85)"
				/>
				<path
					d="M48 10Q50 38 44 56M124 10Q122 38 128 56"
					fill="none"
					stroke="oklch(0.84 0.03 75)"
					strokeWidth="1.6"
				/>
				<path
					d="M48 10V1L58 4 48 7M124 10V1L134 4 124 7"
					fill="oklch(0.62 0.16 350)"
					stroke="oklch(0.42 0.05 55)"
					strokeWidth="1.4"
				/>
				<path
					d="M56 72H76V89H56ZM92 72H112V89H92ZM20 72H38V89H20ZM134 72H152V89H134Z"
					fill="oklch(0.97 0.01 85)"
				/>
			</Standing>

			<Standing at={301} width="clamp(52px, 11.5%, 116px)" viewBox="0 0 116 92">
				<path
					d="M4 8V92M112 8V92"
					stroke="oklch(0.7 0.03 300)"
					strokeWidth="3"
				/>
				<path
					d="M4 12Q58 58 112 12"
					fill="none"
					stroke="oklch(0.7 0.03 300)"
					strokeWidth="1.6"
				/>
				{bulbs.map(([cx, cy]) => (
					<g key={cx}>
						<circle cx={cx} cy={cy} r="10" fill="#ffbe5e" opacity=".22" />
						<circle cx={cx} cy={cy} r="4" fill="#fff6c8" />
					</g>
				))}
				<g fill="oklch(0.95 0.015 85)">
					<circle cx="49" cy="54" r="5" />
					<path d="M48 60 34 92H62L53 60Z" />
				</g>
				<g fill="oklch(0.72 0.06 290)">
					<circle cx="65" cy="51" r="5" />
					<path d="M60 58H71V75L73 92H67L65 77 62 92H57Z" />
				</g>
				<path
					d="M52 64 63 62"
					stroke="oklch(0.95 0.015 85)"
					strokeWidth="3.5"
					strokeLinecap="round"
				/>
			</Standing>
		</div>
	)
}

function RunOfShow() {
	const [scenario, setScenario] = useState<Scenario>('late')
	const current = scenarios[scenario]
	return (
		<div css={showCss}>
			<div css={controlCss}>
				<div role="group" aria-label="What happens at 4 p.m." css={choiceCss}>
					{(Object.keys(scenarios) as Array<Scenario>).map((key) => (
						<Button
							key={key}
							size="sm"
							variant={key === scenario ? 'primary' : 'secondary'}
							aria-pressed={key === scenario}
							onClick={() => setScenario(key)}
						>
							{scenarios[key].button}
						</Button>
					))}
				</div>
				<p css={textedCss} aria-live="polite">
					<span>You text</span> {current.text}
				</p>
			</div>

			<div css={boardCss}>
				<div css={dateCss}>
					<strong>Saturday, September 18</strong>
					<span>74 guests, sunset 7:08</span>
				</div>
				<Scene scenario={scenario} />
				<div css={hoursCss} aria-hidden>
					{[0, 60, 120, 180, 240, 300].map((minute) => (
						<span key={minute} style={{ left: percent(minute) }}>
							{3 + minute / 60}
							{minute === 0 ? ' p.m.' : null}
						</span>
					))}
				</div>
				<ul css={vendorsCss}>
					{vendors.map((vendor) => {
						const told = vendor.told[scenario]
						return (
							<li key={vendor.name} css={vendorCss}>
								<div css={toldCss}>
									<strong>{vendor.name}</strong>
									<p>
										{told.say}
										{told.was ? (
											<>
												{' '}
												<s aria-label={`was ${told.was}`}>{told.was}</s>
											</>
										) : null}
									</p>
								</div>
								<div css={trackCss} aria-hidden>
									<b style={{ left: percent(sunset) }} />
									{vendor.cues.map((cue) => (
										<i
											key={cue.label}
											css={ghostCss}
											style={{
												left: percent(cue.plan[0]),
												width: percent(cue.plan[1] - cue.plan[0]),
												opacity: cue[scenario] ? 1 : 0,
											}}
										/>
									))}
									{vendor.cues.map((cue) => (
										<span
											key={cue.label}
											css={[cueCss, cue.held ? heldCss : undefined]}
											style={{
												...spanStyle(cue[scenario] ?? cue.plan, cue.plan),
												background: vendor.color,
											}}
										>
											{scenario === 'rain' && cue.rainLabel
												? cue.rainLabel
												: cue.label}
										</span>
									))}
								</div>
							</li>
						)
					})}
				</ul>
				<p css={resultCss}>{current.result}</p>
			</div>
		</div>
	)
}

const trucks = [
	{
		who: 'Rentals',
		feet: 26,
		color: 'oklch(0.86 0.08 235)',
		slot: '9:00, bay one',
		note: 'Tables, 80 chairs and the dance floor go up first, because nobody else can start until the room has a floor in it. Pickup’s at 11:30 tonight, and the crew has your night porter’s name.',
	},
	{
		who: 'Lighting',
		feet: 16,
		color: 'oklch(0.86 0.07 300)',
		slot: '9:00, bay two',
		note: 'Needs the lift before tables are in the way. They got the ceiling height and the breaker map, since they ask every single time.',
	},
	{
		who: 'Caterer',
		feet: 20,
		color: 'oklch(0.87 0.09 75)',
		slot: '11:30, bay one',
		note: 'Final count went over with the allergy list and 11 vendor meals, so the band eats something better than a granola bar.',
	},
	{
		who: 'Florist',
		feet: 18,
		van: true,
		color: 'oklch(0.86 0.09 350)',
		slot: '12:15, bay two',
		note: 'Centerpieces wait for linens. If rentals run behind, the florist hears about it before the van’s loaded and the ranunculus sit in the heat.',
	},
	{
		who: 'Band',
		feet: 20,
		van: true,
		color: 'oklch(0.88 0.1 110)',
		slot: '1:30, bay one',
		note: 'The hotel wants to be named on their insurance certificate. The bandleader got two polite reminders with the exact wording, and it came in on Wednesday.',
	},
] as const

/** Drawn at ten units to the foot, backed up to the dock on the left. */
function Truck(props: (typeof trucks)[number]) {
	const length = props.feet * 10
	const van = 'van' in props
	const cab = length - 54
	return (
		<svg
			viewBox="0 0 268 112"
			role="img"
			aria-label={`${props.who}, ${props.feet}-foot ${van ? 'van' : 'truck'}`}
			css={truckCss}
		>
			{van ? (
				<path
					d={`M2 18Q2 10 10 10H${length - 62}Q${length - 50} 10 ${length - 43} 20L${length - 25} 48 ${length - 8} 55Q${length} 58 ${length} 67V90H2Z`}
					fill={props.color}
				/>
			) : (
				<>
					<rect
						x="2"
						y="4"
						width={cab - 6}
						height="80"
						rx="3"
						fill={props.color}
					/>
					<path
						d={`M${cab} 90V34Q${cab} 28 ${cab + 6} 28H${cab + 28}Q${cab + 34} 28 ${cab + 37} 34L${cab + 45} 54 ${length - 2} 60V90Z`}
						fill="oklch(0.7 0.035 312)"
					/>
					<rect
						x="2"
						y="84"
						width={cab}
						height="7"
						fill="oklch(0.45 0.03 312)"
					/>
				</>
			)}
			<path
				d={
					van
						? `M${length - 74} 20H${length - 62}Q${length - 55} 20 ${length - 51} 27L${length - 37} 48H${length - 74}Z`
						: `M${cab + 8} 35H${cab + 27}Q${cab + 30} 35 ${cab + 32} 40L${cab + 37} 53H${cab + 8}Z`
				}
				fill="oklch(0.42 0.045 245)"
			/>
			<text x="16" y="50" fill={ink} fontSize="19" style={{ fontWeight: 650 }}>
				{props.feet} ft
			</text>
			{[30, ...(props.feet > 20 ? [58] : []), length - 28].map((cx) => (
				<g key={cx}>
					<circle cx={cx} cy="92" r="14" fill="oklch(0.27 0.03 312)" />
					<circle cx={cx} cy="92" r="6" fill="oklch(0.78 0.01 312)" />
				</g>
			))}
		</svg>
	)
}

const tables = [
	{ n: 1, x: 80, y: 92, seats: 8 },
	{ n: 2, x: 213, y: 92, seats: 10 },
	{ n: 3, x: 347, y: 92, seats: 9 },
	{ n: 4, x: 480, y: 92, seats: 10 },
	{ n: 5, x: 80, y: 235, seats: 10 },
	{ n: 6, x: 480, y: 235, seats: 9 },
	{ n: 7, x: 80, y: 378, seats: 10 },
	{ n: 8, x: 480, y: 378, seats: 10 },
] as const

function chairAt(index: number, seats: number) {
	const angle = (index / seats) * Math.PI * 2 - Math.PI / 2
	return {
		cx: (Math.cos(angle) * 49).toFixed(1),
		cy: (Math.sin(angle) * 49).toFixed(1),
	}
}

function FloorPlan() {
	return (
		<svg
			viewBox="0 0 560 470"
			role="img"
			aria-label="Reception floor plan. Two chairs added at table 4. Tables 5 and 6 are on opposite sides of the dance floor. Table 1 is by the door."
			css={floorCss}
		>
			<path d="M8 40V8H552V462H8V112" className="wall" />
			<path
				d="M8 40H-28A36 36 0 0 0 8 76M8 112H-28A36 36 0 0 1 8 76"
				className="door"
			/>
			<rect x="185" y="165" width="190" height="150" className="dance" />
			<path
				d="M185 215H375M185 265H375M235 165V315M280 165V315M325 165V315"
				className="parquet"
			/>
			<rect x="222" y="224" width="116" height="32" className="dance" />
			<rect x="195" y="372" width="170" height="68" rx="4" className="stage" />
			<text x="280" y="414" className="word">
				Band
			</text>
			<text x="280" y="248" className="word floor">
				Dancing
			</text>
			{tables.map((table) => (
				<g key={table.n} transform={`translate(${table.x} ${table.y})`}>
					{Array.from({ length: table.seats }, (_, index) => (
						<circle
							key={index}
							{...chairAt(index, table.seats)}
							r="9"
							className={
								table.n === 4 && (index === 7 || index === 8) ? 'new' : 'chair'
							}
							css={
								table.n === 4 && (index === 7 || index === 8)
									? arriveCss
									: undefined
							}
						/>
					))}
					<circle r="35" className={table.n === 4 ? 'four table' : 'table'} />
					<text y="10" className={table.n === 4 ? 'number four' : 'number'}>
						{table.n}
					</text>
				</g>
			))}
		</svg>
	)
}

const ripples = [
	['Caterer', '74 dinners', '76, two more short rib'],
	['Rentals', '78 chairs', '80, still four spare'],
	['Table 4', '8 seats', '10, away from the speakers'],
	['Calligrapher', '74 cards', '76, and it’s “Rafe” with an f'],
] as const

const addTen = [
	{ label: 'Ten dinners at $95', amount: 950, from: 0 },
	{ label: 'Service charge, 22%', amount: 209, from: 950 },
	{ label: 'Sales tax, 8%', amount: 93, from: 1159 },
	{ label: 'Table, linen, ten chairs', amount: 117, from: 1252 },
	{ label: 'One more centerpiece', amount: 140, from: 1369 },
	{ label: 'Menus and escort cards', amount: 24, from: 1509 },
] as const
const addTenTotal = 1533

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="event-planners"

				action="Build your timeline"
				lead="Describe your ideal wedding timeline to your AI agent. It can build it with Kody. On the day, text “Shuttle’s late. Move the toasts, but keep sunset photos at 7:08.”"
				layout="landscape"
				backdrop={{
					src: '/images/for/event-planners.webp',
					alt: 'The couple getting their sunset portrait in the meadow beyond the reception',
					position: '83% 57%',
				}}
			/>

			<ForSection title="Sunset is at 7:08. What can move?">
				<RunOfShow />
			</ForSection>
			<ForSection
				tone="panel"
				title="Five trucks, two bays and a freight elevator"
				lead="A hotel load-in is a puzzle you solve again for every event. Tell Kody how yours works once and it builds the order, chases the paperwork and sends each driver the dock address, since maps always takes them to the valet."
			>
				<ol css={dockCss}>
					{trucks.map((truck) => (
						<li key={truck.who} css={baysCss}>
							<Truck {...truck} />
							<div css={bayNoteCss}>
								<h3>
									{truck.who} <span>{truck.slot}</span>
								</h3>
								<p>{truck.note}</p>
							</div>
						</li>
					))}
				</ol>
			</ForSection>

			<ForSection title="The seating chart was final until Thursday night">
				<div css={seatingCss}>
					<FloorPlan />
					<div css={seatingCopyCss}>
						<p css={replyCss}>
							“So sorry this is late!! We’d love to come. Is it okay if I bring
							Rafe?”
						</p>
						<p>
							The RSVP deadline was two weeks ago and the couple already said
							yes. That one reply changes four lists, and by the time you’ve
							read it the new numbers are waiting for your okay.
						</p>
						<ul css={rippleCss}>
							{ripples.map(([who, before, after]) => (
								<li key={who}>
									<h3>{who}</h3>
									<p>
										<s>{before}</s> {after}
									</p>
								</li>
							))}
						</ul>
						<p>
							It also remembers what the mother of the bride told you in March.
							Aunt Philippa and Uncle Desmond stay on opposite sides of the
							dance floor, at 5 and 6. Grandpa Alton’s wheelchair gets table 1,
							by the door.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="“It’s only one more table”"
				lead="A wedding budget creeps one cheerful yes at a time, and you’re the one who explains it on the final invoice. Now the couple sees the real number while they’re still deciding."
			>
				<div css={budgetCss}>
					<ul css={costsCss}>
						{addTen.map((cost) => (
							<li key={cost.label}>
								<span>{cost.label}</span>
								<b>${cost.amount}</b>
								<div aria-hidden>
									<i
										style={{
											marginLeft: `${((cost.from / addTenTotal) * 100).toFixed(2)}%`,
											width: `${((cost.amount / addTenTotal) * 100).toFixed(2)}%`,
										}}
									/>
								</div>
							</li>
						))}
					</ul>
					<div css={totalCss}>
						<p>
							Ten more people
							<strong>$1,533</strong>
						</p>
						<p>
							They were picturing $950. Your agent reads the catering contract,
							so it knows the service charge is taxed at this venue and where
							the next staffing tier starts.
						</p>
						<p>
							If they say yes, it goes on the budget with the date and who
							approved it. If they’d rather not, it can tell you that dropping
							the late-night sliders pays for the whole table.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Your timeline lives in one tool and your headcount in another"
				lead="So you’re the sync. You retype the count into the floor plan, export the PDF again, and rename it FINAL_v6. Describe how you run an event and the pieces share one set of facts."
			>
				<ForLedger
					rows={[
						{
							name: 'Aisle Planner',
							price: 'Up to 15 Projects: $74.99/mo, plus applicable tax',
							job: 'Leads, proposals, checklists, guest lists, timelines',
							instead:
								'A workspace per event in the order you plan, whether it’s your ninth wedding this year or your fortieth.',
						},
						{
							name: 'Timeline Genius',
							price: 'Unlimited Monthly: $54.95 per month',
							job: 'Building timelines, shifting times, vendor versions',
							instead:
								'A run of show that knows your buffers, takes changes by text and updates the vendors it affects.',
						},
						{
							name: 'Social Tables',
							price:
								'Standard: $49 billed monthly, one user, 15 events, 12-month commitment',
							job: 'Floor plans, seating, attendee lists',
							instead:
								'Seating that follows the RSVPs and your family-politics notes, with chair and meal counts attached.',
						},
						{
							name: 'HoneyBook',
							price: 'Essentials: $59/month billed annually, before promotions',
							job: 'Inquiries, contracts, invoices, client portal',
							instead:
								'Inquiry replies that check your open Saturdays, proposals in your packages, and deposits collected through Stripe.',
						},
					]}
					keep={[
						'QuickBooks',
						'Stripe',
						'Gmail',
						'Google Calendar',
						'Google Drive',
						'Your cell number',
					]}
					keepNote="Contracts stay in your Drive, deposits still land through Stripe, and vendors keep texting the number they’ve had for years. Kody works through all of it, so no florist has to make a login."
					sources={[
						{
							label: 'Aisle Planner',
							href: 'https://www.aisleplanner.com/pricing',
						},
						{
							label: 'Timeline Genius',
							href: 'https://www.timelinegenius.com/pricing',
						},
						{
							label: 'Social Tables',
							href: 'https://www.socialtables.com/pricing/',
						},
						{ label: 'HoneyBook', href: 'https://www.honeybook.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="event-planners"
				title="Try a delay on your next timeline"
				growth="Ask your agent to connect the seating plan, loading dock and budget. Adding one table could update the caterer’s count and flag an extra rental before you say yes."
				prompt="Make a timeline from my vendor list and schedule. Show me what moves if the shuttle runs late, keep sunset photos fixed and draft a separate update for each vendor."
				requirements="Ask for the event date, timezone, venue travel times, vendor contacts, hard deadlines and which events can move or shorten. Keep the original plan. Show each affected start, finish, dependency and reason for moving it. Give each vendor only their own changes."
				testCase="Model a 20-minute shuttle delay. Keep the agreed photo window fixed. If the remaining events cannot fit, show the conflict and let me choose what to shorten. Do not edit calendars or send messages."
			/>
		</ForPage>
	)
}

const slip = keyframes({
	from: { left: 'var(--plan-left)', width: 'var(--plan-width)' },
})
const stroll = keyframes({ from: { left: 'var(--plan-left)' } })
const arrive = keyframes({ from: { opacity: 0, scale: '.2' } })
const easing = 'cubic-bezier(.5, 0, .2, 1)'
const narrow = '@media (max-width: 860px)'

const showCss: CSSObject = { display: 'grid', gap: spacing.lg }
const controlCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	gap: `${spacing.md} ${spacing.xl}`,
}
const choiceCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const textedCss: CSSObject = {
	fontSize: '1.1rem',
	fontWeight: 600,
	color: 'var(--for-accent)',
	'& span': { color: colors.textMuted, fontWeight: 400 },
	[narrow]: { minHeight: '3.3rem' },
}
const boardCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '15.5rem minmax(0, 1fr)',
	background: colors.surface,
	borderRadius: '14px',
	overflow: 'hidden',
	border: '1px solid var(--for-line)',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const dateCss: CSSObject = {
	display: 'grid',
	alignContent: 'end',
	padding: spacing.lg,
	fontSize: '.95rem',
	color: colors.textMuted,
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.35rem',
		lineHeight: 1.2,
		color: colors.text,
	},
	[narrow]: { padding: spacing.md },
}
// Left to right is mid-afternoon to dusk, on the same scale as the tracks.
const sceneCss: CSSObject = {
	position: 'relative',
	height: 'clamp(118px, 17vw, 208px)',
	'&::before': {
		content: '""',
		position: 'absolute',
		inset: 0,
		background:
			'radial-gradient(ellipse at 72% 78%, #ffedbf 0%, transparent 30%), linear-gradient(0deg, #ffb78759, transparent 70%)',
	},
	overflow: 'hidden',
	background:
		'linear-gradient(90deg, oklch(0.83 0.07 235) 0%, oklch(0.88 0.05 225) 32%, oklch(0.9 0.07 85) 56%, oklch(0.78 0.13 50) 74%, oklch(0.5 0.12 345) 85%, oklch(0.3 0.08 295) 100%)',
}
const shower = keyframes({
	from: { transform: 'translateY(-42px)', opacity: 0 },
	'25%,75%': { opacity: 1 },
	to: { transform: 'translateY(56px)', opacity: 0 },
})
const cloudCss: CSSObject = {
	'&[data-raining="true"] i': { animation: `${shower} .8s linear 5` },
	position: 'absolute',
	inset: 0,
	width: '66%',
	background:
		'linear-gradient(90deg, oklch(0.7 0.03 245 / .35), oklch(0.6 0.03 245) 28%, oklch(0.6 0.03 245) 62%, oklch(0.7 0.03 245 / 0))',
	transition: 'opacity .6s ease',
	'& i': {
		position: 'absolute',
		width: '2px',
		height: '20px',
		borderRadius: '2px',
		rotate: '14deg',
		background: 'oklch(0.94 0.02 235 / .8)',
	},
}
const sunCss: CSSObject = {
	position: 'absolute',
	bottom: '19%',
	width: 'clamp(30px, 6%, 58px)',
	aspectRatio: '1',
	translate: '-50% 0',
	borderRadius: '50%',
	background: 'oklch(0.95 0.12 92)',
	boxShadow: '0 0 40px 14px oklch(0.92 0.13 80 / .55)',
}
const hillsCss: CSSObject = {
	position: 'absolute',
	insetInline: 0,
	bottom: 0,
	width: '100%',
	height: '38%',
	'& .far': { fill: 'oklch(0.55 0.07 165)' },
	'& .near': { fill: 'oklch(0.41 0.065 160)' },
}
const standingCss: CSSObject = {
	position: 'absolute',
	bottom: '7%',
	height: 'auto',
	translate: '-50% 0',
	overflow: 'visible',
	transition: `left .8s ${easing}, opacity .4s ease`,
	animation: `${stroll} 1.1s ${easing} .9s backwards`,
}
const hoursCss: CSSObject = {
	gridColumn: 2,
	position: 'relative',
	height: '2rem',
	borderBottom: '1px solid var(--for-line)',
	fontSize: '.82rem',
	fontVariantNumeric: 'tabular-nums',
	color: colors.textMuted,
	'& span': {
		position: 'absolute',
		bottom: 0,
		paddingLeft: spacing.xs,
		borderLeft: '1px solid var(--for-line)',
		whiteSpace: 'nowrap',
	},
	[narrow]: { gridColumn: 1 },
}
const vendorsCss: CSSObject = { gridColumn: '1 / -1' }
const vendorCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '15.5rem minmax(0, 1fr)',
	alignItems: 'stretch',
	borderBottom: '1px solid var(--for-line)',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const toldCss: CSSObject = {
	padding: `${spacing.sm} ${spacing.lg}`,
	fontSize: '.9rem',
	lineHeight: 1.4,
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: '1rem',
		fontWeight: 650,
	},
	'& s': { color: colors.textMuted },
	[narrow]: { padding: `${spacing.sm} ${spacing.md} 0` },
}
const trackCss: CSSObject = {
	position: 'relative',
	minHeight: '3.6rem',
	'& > b': {
		position: 'absolute',
		insetBlock: 0,
		borderLeft: '2px dotted oklch(0.7 0.14 60)',
	},
	[narrow]: { minHeight: '2.2rem' },
}
const ghostCss: CSSObject = {
	position: 'absolute',
	insetBlock: '.7rem',
	borderRadius: '5px',
	border: `1.5px dashed ${colors.textMuted}`,
	transition: 'opacity .4s ease',
	[narrow]: { insetBlock: '.5rem' },
}
const cueCss: CSSObject = {
	position: 'absolute',
	insetBlock: '.7rem',
	display: 'grid',
	alignItems: 'center',
	paddingInline: spacing.xs,
	boxSizing: 'border-box',
	outline: `2px solid ${colors.surface}`,
	borderRadius: '5px',
	overflow: 'hidden',
	color: ink,
	fontSize: '.82rem',
	fontWeight: 600,
	whiteSpace: 'nowrap',
	transition: `left .8s ${easing}, width .8s ${easing}`,
	animation: `${slip} 1.1s ${easing} .9s backwards`,
	// Too narrow to label on a phone; the line above each track says it.
	[narrow]: { insetBlock: '.5rem', color: 'transparent' },
}
const heldCss: CSSObject = {
	boxShadow: 'inset 0 0 0 2px oklch(0.55 0.13 55)',
}
const resultCss: CSSObject = {
	gridColumn: '1 / -1',
	padding: spacing.lg,
	maxWidth: '54rem',
	[narrow]: { padding: spacing.md, minHeight: '9rem' },
}

const dockCss: CSSObject = {
	// The dock wall every truck backs up to.
	borderLeft: '14px solid oklch(0.55 0.02 312)',
	display: 'grid',
}
const baysCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
	gap: `${spacing.sm} clamp(${spacing.lg}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	paddingBlock: spacing.md,
	'& + &': { borderTop: '2px dashed var(--for-line)' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		paddingBlock: spacing.lg,
	},
}
const truckCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '25rem',
	height: 'auto',
}
const bayNoteCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.3 },
	'& h3 span': { fontWeight: 500, color: 'var(--for-accent)' },
	'& p': { color: colors.textMuted },
	'@media (max-width: 760px)': { paddingLeft: spacing.md },
}

const seatingCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const seatingCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	[narrow]: { order: -1 },
}
const replyCss: CSSObject = {
	fontSize: '1.4rem',
	lineHeight: 1.35,
	fontWeight: 600,
	color: 'var(--for-accent)',
}
const rippleCss: CSSObject = {
	borderTop: '1px solid var(--for-line)',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '7rem minmax(0, 1fr)',
		gap: spacing.md,
		alignItems: 'baseline',
		paddingBlock: spacing.sm,
		borderBottom: '1px solid var(--for-line)',
	},
	'& h3': { fontSize: '1rem', fontWeight: 650 },
	'& s': { color: colors.textMuted, marginRight: spacing.sm },
}
const floorCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'& .wall': { fill: 'none', stroke: colors.text, strokeWidth: 5 },
	'& .door': { fill: 'none', stroke: colors.textMuted, strokeWidth: 2 },
	'& .dance': { fill: 'oklch(0.84 0.07 72)' },
	'& .parquet': { stroke: 'oklch(0.72 0.07 65)', strokeWidth: 2 },
	'& .stage': { fill: 'var(--for-panel)', stroke: 'var(--for-line)' },
	'& .table': {
		fill: colors.surface,
		stroke: colors.textMuted,
		strokeWidth: 2,
	},
	'& .table.four': { fill: 'var(--for-accent)', stroke: 'none' },
	'& .chair': { fill: colors.textMuted, opacity: 0.55 },
	'& .new': { fill: 'var(--for-accent)' },
	'& text': { textAnchor: 'middle', fontWeight: 650 },
	'& .word': { fontSize: '22px', fill: colors.text },
	'& .word.floor': { fill: ink },
	'& .number': { fontSize: '28px', fill: colors.text },
	'& .number.four': { fill: 'var(--for-paper)' },
}
const arriveCss: CSSObject = {
	transformBox: 'fill-box',
	transformOrigin: 'center',
	animation: `${arrive} .6s ${easing} backwards`,
	animationTimeline: 'view()',
	animationRange: 'entry 60% cover 45%',
}

const budgetCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'end',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const costsCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '1fr auto',
		gap: `${spacing.xs} ${spacing.md}`,
	},
	'& b': { fontVariantNumeric: 'tabular-nums' },
	'& div': { gridColumn: '1 / -1', background: 'var(--for-line)' },
	'& i': {
		display: 'block',
		height: '1.1rem',
		background: 'var(--for-accent)',
	},
}
const totalCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& p:first-of-type': { fontWeight: 600, fontSize: '1.1rem' },
	'& strong': {
		display: 'block',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(3.6rem, 8vw, 5.6rem)',
		lineHeight: 1,
		letterSpacing: '-0.04em',
		color: 'var(--for-accent)',
	},
}
