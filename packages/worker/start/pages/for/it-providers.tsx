/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { CSSProperties } from 'react'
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
	accent: ['oklch(0.47 0.1 62)', 'oklch(0.84 0.13 80)'],
	paper: ['oklch(0.968 0.009 295)', 'oklch(0.19 0.03 288)'],
	panel: ['oklch(0.925 0.018 292)', 'oklch(0.24 0.036 288)'],
}

/** The town is always at night, whatever the page theme. */
const night = {
	ground: 'oklch(0.17 0.035 285)',
	lot: 'oklch(0.215 0.038 285)',
	roof: 'oklch(0.33 0.045 285)',
	left: 'oklch(0.265 0.045 285)',
	right: 'oklch(0.225 0.042 285)',
	dim: 'oklch(0.36 0.045 280)',
	lit: 'oklch(0.86 0.13 82)',
	lamp: 'oklch(0.62 0.085 78)',
	leaf: 'oklch(0.33 0.055 165)',
	alarm: 'oklch(0.7 0.19 28)',
	ink: 'oklch(0.95 0.012 290)',
	muted: 'oklch(0.78 0.025 288)',
}

type Point = readonly [x: number, y: number, z?: number]

const cell = 130
const lot = 98
const townCenter = { x: 760, y: 330 }

function project([x, y, z = 0]: Point) {
	const px = townCenter.x + (x - y) * 0.866
	const py = townCenter.y - lot / 2 + (x + y) * 0.5 - z
	return `${px.toFixed(1)} ${py.toFixed(1)}`
}
function shape(...points: ReadonlyArray<Point>) {
	return `M${points.map(project).join('L')}Z`
}
/** A fixed scatter, so the server and the browser draw the same town. */
function scatter(a: number, b: number, range: number) {
	return Math.abs((a * 7919 + b * 104729 + a * b * 613 + 31) % range)
}

type Client = { name: string; i: number; j: number; height: number }
const pellworth: Client = { name: 'Pellworth Dental', i: 0, j: 0, height: 78 }
const clients: ReadonlyArray<Client> = [
	{ name: 'Moss & Tanaka Architects', i: -3, j: 1, height: 96 },
	{ name: 'St. Brannock’s School', i: -2, j: 0, height: 62 },
	{ name: 'Yarrow Vets', i: -1, j: -2, height: 54 },
	{ name: 'Dunmore Cold Storage', i: 1, j: -3, height: 70 },
	{ name: 'Cobb Freight', i: 2, j: -1, height: 60 },
	{ name: 'Halloran Tile', i: 2, j: 1, height: 54 },
]
const openLots = new Set(['1,0', '0,1', '1,1', '-3,-1', '3,-3', '3,0'])

function Building(props: {
	i: number
	j: number
	height: number
	state: 'home' | 'client' | 'down'
}) {
	const { i, j, height: h, state } = props
	const inset = state === 'home' ? 6 + scatter(i, j, 12) : 5
	const x = i * cell + inset
	const y = j * cell + inset
	const x2 = i * cell + lot - inset
	const y2 = j * cell + lot - inset
	const lit: Array<string> = []
	const unlit: Array<string> = []
	const floors = Math.floor((h - 8) / 20)
	const step = (x2 - x) / 4
	const vent = box(x + 8, y + 8, h, step, step * 0.7, 6)
	for (let floor = 0; floor < floors; floor++) {
		const z = 11 + floor * 20
		for (let n = 0; n < 4; n++) {
			const a = n * step + step * 0.24
			const b = a + step * 0.52
			const onLeft = shape(
				[x + a, y2, z],
				[x + b, y2, z],
				[x + b, y2, z + 11],
				[x + a, y2, z + 11],
			)
			const onRight = shape(
				[x2, y + a, z],
				[x2, y + b, z],
				[x2, y + b, z + 11],
				[x2, y + a, z + 11],
			)
			const glow = state === 'client'
			;(glow && scatter(i + n, j + floor, 9) > 0 ? lit : unlit).push(onLeft)
			;(glow && scatter(i - n, j + floor, 7) > 0 ? lit : unlit).push(onRight)
		}
	}
	return (
		<g>
			<path
				d={shape([x, y2], [x2, y2], [x2, y2, h], [x, y2, h])}
				fill={night.left}
			/>
			<path
				d={shape([x2, y], [x2, y2], [x2, y2, h], [x2, y, h])}
				fill={night.right}
			/>
			<path
				d={shape([x, y, h], [x2, y, h], [x2, y2, h], [x, y2, h])}
				fill={night.roof}
			/>
			{state !== 'down' && floors > 1 ? (
				<g>
					<path d={vent.left} fill={night.left} />
					<path d={vent.right} fill={night.right} />
					<path d={vent.top} fill={night.dim} />
				</g>
			) : null}
			<path d={unlit.join('')} fill={night.dim} />
			<path d={lit.join('')} fill={night.lit} />
			{state === 'down' ? (
				<>
					<path d={unlit.join('')} fill={night.lit} css={flickerCss} />
					<path
						d={shape([x, y, h], [x2, y, h], [x2, y2, h], [x, y2, h])}
						fill="none"
						stroke={night.alarm}
						strokeWidth="3"
						strokeLinejoin="round"
					/>
				</>
			) : null}
		</g>
	)
}

/** Two gabled houses sharing a lot, a few of them with someone up. */
function Houses(props: { i: number; j: number }) {
	const x = props.i * cell + 14
	const x2 = props.i * cell + lot - 14
	return (
		<g>
			{[4, 54].map((offset, n) => {
				const y = props.j * cell + offset
				const y2 = y + 36
				const mid = y + 18
				const awake = scatter(props.i + n, props.j - n, 3) === 0
				return (
					<g key={offset}>
						<path
							d={shape([x, y, 24], [x2, y, 24], [x2, mid, 42], [x, mid, 42])}
							fill={night.right}
						/>
						<path
							d={shape([x, y2], [x2, y2], [x2, y2, 24], [x, y2, 24])}
							fill={night.left}
						/>
						<path
							d={shape(
								[x2, y],
								[x2, y2],
								[x2, y2, 24],
								[x2, mid, 42],
								[x2, y, 24],
							)}
							fill={night.right}
						/>
						<path
							d={shape([x, y2, 24], [x2, y2, 24], [x2, mid, 42], [x, mid, 42])}
							fill={night.roof}
						/>
						<path
							d={[12, 44]
								.map((a) =>
									shape(
										[x + a, y2, 8],
										[x + a + 11, y2, 8],
										[x + a + 11, y2, 18],
										[x + a, y2, 18],
									),
								)
								.join('')}
							fill={awake ? night.lamp : night.dim}
						/>
					</g>
				)
			})}
		</g>
	)
}

function Lamp(props: { i: number; j: number }) {
	const x = props.i * cell - 12
	const y = props.j * cell - 12
	const [cx, cy] = project([x, y, 30]).split(' ')
	return (
		<g>
			<path
				d={`M${project([x, y])}L${project([x, y, 30])}`}
				stroke={night.roof}
				strokeWidth="2"
			/>
			<circle cx={cx} cy={cy} r="3.2" fill={night.lit} />
		</g>
	)
}

function Pool(props: { x: number; y: number; r: number }) {
	const [cx, cy] = project([props.x, props.y]).split(' ')
	return (
		<ellipse
			cx={cx}
			cy={cy}
			rx={props.r}
			ry={props.r * 0.58}
			fill="url(#it-lamplight)"
		/>
	)
}

function OpenLot(props: { i: number; j: number }) {
	const x = props.i * cell
	const y = props.j * cell
	return (
		<g>
			{[12, 34, 56, 78].map((offset) => (
				<path
					key={offset}
					d={`M${project([x + offset, y + 14])}L${project([x + offset, y + 48])}`}
					stroke={night.dim}
					strokeWidth="1.5"
				/>
			))}
			{[18, 48, 78].map((offset) => {
				const [cx, cy] = project([x + offset, y + 80, 16]).split(' ')
				return (
					<g key={offset}>
						<path
							d={`M${project([x + offset, y + 80])}V${cy}`}
							stroke={night.roof}
							strokeWidth="3"
						/>
						<ellipse cx={cx} cy={cy} rx="11" ry="14" fill={night.leaf} />
					</g>
				)
			})}
		</g>
	)
}

function box(x: number, y: number, z: number, w: number, d: number, h: number) {
	return {
		left: shape(
			[x, y + d, z],
			[x + w, y + d, z],
			[x + w, y + d, z + h],
			[x, y + d, z + h],
		),
		right: shape(
			[x + w, y, z],
			[x + w, y + d, z],
			[x + w, y + d, z + h],
			[x + w, y, z + h],
		),
		top: shape(
			[x, y, z + h],
			[x + w, y, z + h],
			[x + w, y + d, z + h],
			[x, y + d, z + h],
		),
	}
}

/** Your technician, already on the right street. */
function Van() {
	const x = lot + 7
	const y = 36
	const body = box(x, y, 4, 18, 38, 21)
	const cab = box(x, y - 11, 4, 18, 11, 13)
	return (
		<g css={vanCss}>
			<path
				d={shape(
					[x + 2, y - 11],
					[x + 16, y - 11],
					[x + 27, y - 72],
					[x - 9, y - 72],
				)}
				fill={night.lit}
				opacity=".3"
			/>
			<path
				d={shape(
					[x - 3, y - 10],
					[x + 23, y - 10],
					[x + 23, y + 41],
					[x - 3, y + 41],
				)}
				fill="black"
				opacity=".38"
			/>
			{[cab, body].map((part, index) => (
				<g key={index}>
					<path d={part.left} fill="oklch(0.78 0.02 285)" />
					<path d={part.right} fill="oklch(0.66 0.03 285)" />
					<path d={part.top} fill="oklch(0.93 0.01 285)" />
					{index === 0 ? (
						<path
							d={shape(
								[x + 2, y - 10, 17],
								[x + 16, y - 10, 17],
								[x + 16, y - 4, 17],
								[x + 2, y - 4, 17],
							)}
							fill={night.right}
						/>
					) : null}
				</g>
			))}
		</g>
	)
}

const blocks = Array.from({ length: 19 * 19 }, (_, n) => ({
	i: Math.floor(n / 19) - 9,
	j: (n % 19) - 9,
}))
	.filter(({ i, j }) => Math.abs(i - j) <= 8 && Math.abs(i + j) <= 7)
	.sort((a, b) => a.i + a.j - (b.i + b.j))

const alertDots = Array.from({ length: 38 }, (_, n) => ({
	x: (scatter(n, 3, 31) - 15) * 15,
	y: (scatter(n, 8, 17) - 9) * 13,
}))

function label(client: Client) {
	const [x, y] = project([
		client.i * cell + lot / 2,
		client.j * cell + lot / 2,
		client.height,
	])
		.split(' ')
		.map(Number) as [number, number]
	return { x, y }
}

function NightTown() {
	const down = label(pellworth)
	return (
		<div css={townCss}>
			<svg
				viewBox="0 0 1440 620"
				preserveAspectRatio="xMidYMid slice"
				role="img"
				aria-label="A town at night seen from above. Six client offices have their lights on. One, Pellworth Dental, is dark, and a van is pulling up beside it."
			>
				<defs>
					<radialGradient id="it-vignette" cx="53%" cy="45%" r="64%">
						<stop
							offset=".36"
							style={{ stopColor: night.ground, stopOpacity: 0 }}
						/>
						<stop
							offset="1"
							style={{ stopColor: night.ground, stopOpacity: 0.67 }}
						/>
					</radialGradient>
					<radialGradient id="it-lamplight">
						<stop
							offset="0"
							style={{ stopColor: night.lit, stopOpacity: 0.34 }}
						/>
						<stop offset="1" style={{ stopColor: night.lit, stopOpacity: 0 }} />
					</radialGradient>
				</defs>
				<rect
					x="-600"
					y="-400"
					width="2640"
					height="1420"
					fill={night.ground}
				/>
				{blocks.map(({ i, j }) => (
					<path
						key={`${i},${j}`}
						d={shape(
							[i * cell, j * cell],
							[i * cell + lot, j * cell],
							[i * cell + lot, j * cell + lot],
							[i * cell, j * cell + lot],
						)}
						fill={night.lot}
					/>
				))}
				{blocks.map(({ i, j }) => {
					const isClient = clients.some((c) => c.i === i && c.j === j)
					return (
						<g key={`${i},${j}`}>
							<Pool x={i * cell - 12} y={j * cell - 12} r={62} />
							{isClient ? (
								<Pool x={i * cell + lot} y={j * cell + lot} r={120} />
							) : null}
						</g>
					)
				})}
				{blocks.map(({ i, j }) => {
					const key = `${i},${j}`
					const client = clients.find((c) => c.i === i && c.j === j)
					const isDown = i === 0 && j === 0
					return (
						<g key={key}>
							<Lamp i={i} j={j} />
							{openLots.has(key) ? (
								<OpenLot i={i} j={j} />
							) : !client && !isDown && scatter(i, j, 5) < 2 ? (
								<Houses i={i} j={j} />
							) : (
								<Building
									i={i}
									j={j}
									height={
										isDown
											? pellworth.height
											: (client?.height ?? 16 + scatter(i, j, 5) * 13)
									}
									state={isDown ? 'down' : client ? 'client' : 'home'}
								/>
							)}
							{isDown ? <Van /> : null}
						</g>
					)
				})}
				<rect width="1440" height="620" fill="url(#it-vignette)" />
				<g className="names">
					{clients.map((client) => {
						const at = label(client)
						return (
							<g key={client.name}>
								<path
									d={`M${at.x} ${at.y}V${at.y - 38}`}
									stroke={night.lit}
									strokeWidth="1.5"
								/>
								<text x={at.x} y={at.y - 46}>
									{client.name}
								</text>
							</g>
						)
					})}
				</g>
				<path
					d={`M${down.x} ${down.y}V${down.y - 50}`}
					stroke={night.alarm}
					strokeWidth="2.5"
				/>
				<circle cx={down.x} cy={down.y} r="6" fill={night.alarm} />
				<text x={down.x} y={down.y - 60} className="down">
					{pellworth.name}
				</text>
				<g aria-hidden="true">
					{alertDots.map((dot, n) => (
						<circle
							key={n}
							cx={down.x}
							cy={down.y}
							r="5"
							fill={night.alarm}
							css={gatherCss}
							style={
								{
									'--dx': `${dot.x}px`,
									'--dy': `${dot.y}px`,
									animationDelay: `${1 + (n % 9) * 0.09}s`,
								} as CSSProperties
							}
						/>
					))}
				</g>
			</svg>
			<div css={noticeWrapCss}>
				<div css={noticeCss}>
					<p className="where">Pellworth Dental, before opening</p>
					<p className="what">One dead switch. 38 alerts folded under it.</p>
					<p>
						The spare is on your shelf with Sunday’s config on it. Ines has the
						closet code, and the front desk knows she’s coming.
					</p>
				</div>
			</div>
		</div>
	)
}

const range = (count: number, name: (n: string) => string) =>
	Array.from({ length: count }, (_, n) => name(String(n + 1).padStart(2, '0')))
const alerts = [
	...range(17, (n) => `WS-${n} offline`),
	...range(9, (n) => `PHONE-${n} unregistered`),
	...range(4, (n) => `PRN-${n} no response`),
	...range(3, (n) => `AP-${n} down`),
	...range(2, (n) => `CAM-${n} stream lost`),
	'XRAY-PC offline',
	'NVR-01 unreachable',
	'LABEL-01 no response',
]

const rack = [
	{ name: 'Internet', note: 'Answers from outside', ports: 0, up: true },
	{ name: 'FW-01, firewall', note: 'Answers, no drops', ports: 8, up: true },
	{ name: 'SW-1, 24 ports', note: 'Answers, uplink fine', ports: 24, up: true },
	{ name: 'SW-2, 48 ports', note: 'Silent since 6:52', ports: 48, up: false },
	{ name: 'UPS', note: 'On mains, battery good', ports: 0, up: true },
] as const

function Ports(props: { count: number; up: boolean }) {
	const perRow = props.count > 24 ? props.count / 2 : props.count
	const rows = props.count / perRow
	return (
		<svg
			viewBox={`0 0 ${perRow * 10} ${rows * 12}`}
			aria-hidden="true"
			style={{ width: `${(perRow / 24) * 100}%` }}
		>
			{Array.from({ length: props.count }, (_, n) => {
				const x = (n % perRow) * 10 + 1
				const y = Math.floor(n / perRow) * 12 + 1
				return (
					<g key={n}>
						<rect
							x={x}
							y={y}
							width="8"
							height="9"
							rx="1"
							fill="oklch(0.13 0.02 285)"
						/>
						<rect
							x={x + 1}
							y={y + 1}
							width="2.4"
							height="2"
							fill={
								props.up && scatter(n, 5, 6) > 0
									? 'oklch(0.82 0.17 145)'
									: 'oklch(0.36 0.03 285)'
							}
						/>
					</g>
				)
			})}
		</svg>
	)
}

const notes = [
	{
		said: '“60F died. Put the spare 61F in, same rules.”',
		changes: [
			['Firewall', '60F, serial ending 2210', '61F, serial ending 8874'],
			['Spares on the shelf', '1', '0, with a reorder waiting for your yes'],
		],
	},
	{
		said: '“Colleen retired. Beatriz approves new users now.”',
		changes: [
			['Who can approve a new user', 'Colleen', 'Beatriz'],
			['After-hours call list', 'Colleen’s cell', 'Beatriz, then the owner'],
		],
	},
	{
		said: '“Label printer’s dead again until you restart the spooler. It’s always the morning after updates.”',
		changes: [
			['Known quirks', 'Nothing written down', 'Label printer, and the fix'],
			['Patch night', '6 steps', '7, ending with a spooler restart'],
		],
	},
] as const

const keys = [
	{ name: 'Microsoft 365 admin', note: 'Three admins. One left in 2022.' },
	{
		name: 'Domain registrar',
		note: 'In the owner’s nephew’s account. He’s been asked.',
		missing: true,
	},
	{ name: 'DNS', note: 'Exported before anyone touches it' },
	{ name: 'Firewall', note: 'Works. Same password as the switch.' },
	{
		name: 'ISP account',
		note: 'Needs the owner’s PIN. Call booked.',
		missing: true,
	},
	{ name: 'Server local admin', note: 'Tested, ready to change' },
	{ name: 'Backup console', note: 'Runs nightly. No restore on record.' },
	{
		name: 'Camera recorder',
		note: 'Installer changed it. Email drafted.',
		missing: true,
	},
	{ name: 'Phone system', note: 'Portal login works' },
] as const

function Key(props: { missing?: boolean; tilt: number }) {
	return (
		<svg viewBox="0 0 48 92" aria-hidden="true">
			<path d="M24 2V12" stroke="var(--for-line)" strokeWidth="5" />
			<g
				transform={`rotate(${props.tilt} 24 12)`}
				fill={props.missing ? 'none' : 'var(--for-accent)'}
				stroke={props.missing ? 'var(--color-text-muted)' : 'none'}
				strokeWidth="1.6"
				strokeDasharray="4 3"
			>
				<path
					fillRule="evenodd"
					d="M24 7a16 16 0 0 1 5 31.2V80l-5 6-5-6v-5l-6-3 6-4v-4l-6-3 6-4V38.2A16 16 0 0 1 24 7ZM24 11a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"
				/>
			</g>
		</svg>
	)
}

const fleet = [
	{ year: '2016', count: 2, old: true },
	{ year: '2017', count: 4, old: true },
	{ year: '2020', count: 5 },
	{ year: '2022', count: 3 },
	{ year: '2024', count: 6 },
	{ year: '2025', count: 4 },
] as const

function Fleet() {
	return (
		<svg
			viewBox="0 0 480 300"
			role="img"
			aria-label="Cobb Freight’s 24 computers by purchase year. The six bought in 2016 and 2017 are marked for replacement."
			css={fleetCss}
		>
			{fleet.map((group, column) => (
				<g key={group.year} transform={`translate(${column * 80 + 8} 0)`}>
					{Array.from({ length: group.count }, (_, n) => (
						<g
							key={n}
							transform={`translate(0 ${222 - n * 43})`}
							className={'old' in group ? 'old' : undefined}
						>
							<rect width="64" height="29" rx="3" />
							<path d="M26 29H38V34H46V37H18V34H26Z" />
						</g>
					))}
					<text x="32" y="288">
						{group.year}
					</text>
				</g>
			))}
		</svg>
	)
}

// Follow the isometric street toward the failed switch after the alerts converge.
const pullUp = keyframes({ from: { transform: 'translate(-78px, 45px)' } })
const vanCss: CSSObject = {
	animation: `${pullUp} 1.55s 2.1s cubic-bezier(.15,.5,.2,1) backwards`,
}
const flicker = keyframes({
	'0%, 6%, 9%, 30%, 32%, 71%, 75%, 100%': { opacity: 0 },
	'7%, 8%, 31%, 73%': { opacity: 0.75 },
})
const flickerCss: CSSObject = {
	opacity: 0,
	animation: `${flicker} 3s steps(1) backwards`,
}
const gather = keyframes({
	from: { transform: 'translate(var(--dx), var(--dy))', opacity: 1 },
	'85%': { opacity: 1 },
	to: { transform: 'none', opacity: 0 },
})
const gatherCss: CSSObject = {
	opacity: 0,
	animation: `${gather} 1.5s cubic-bezier(.6, 0, .2, 1) backwards`,
}

const titleCss: CSSObject = {
	fontSize: 'clamp(2rem, 4vw, 3.1rem)',
	fontWeight: 700,
	lineHeight: 1.06,
	letterSpacing: '-0.03em',
}
const bandPadding = `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`

const flyover = keyframes({
	from: { transform: 'scale(1.08)' },
	to: { transform: 'scale(1)' },
})
const townCss: CSSObject = {
	position: 'relative',
	overflow: 'hidden',
	background: night.ground,
	'& > svg': {
		display: 'block',
		width: '100%',
		height: 'clamp(380px, 46vw, 700px)',
		'@supports (animation-timeline:view())': {
			animation: `${flyover} linear both`,
			animationTimeline: 'view()',
			animationRange: 'entry 0% cover 50%',
		},
	},
	'& text': {
		textAnchor: 'middle',
		fontSize: '15px',
		fontWeight: 600,
		fill: night.ink,
		stroke: night.ground,
		strokeWidth: 5,
		strokeLinejoin: 'round',
		paintOrder: 'stroke',
	},
	'& .down': { fontSize: '21px' },
	'@media (max-width: 1000px)': {
		'& .names': { display: 'none' },
		'& .down': { fontSize: '25px' },
	},
}
const noticeWrapCss: CSSObject = {
	...wrapCss,
	position: 'absolute',
	insetInline: 0,
	bottom: spacing.xl,
	pointerEvents: 'none',
	'@media (max-width: 1000px)': {
		position: 'static',
		paddingBlock: spacing.lg,
	},
}
const noticeCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	maxWidth: '25rem',
	padding: spacing.lg,
	'@media (min-width:1001px)': {
		background: 'oklch(.13 .03 285 / .76)',
		borderRadius: '1rem',
		boxShadow: '0 18px 36px #02021a66, inset 0 1px 1px #ffffff38',
		backdropFilter: 'blur(18px)',
	},
	color: night.muted,
	fontSize: '.98rem',
	pointerEvents: 'auto',
	'& .where': { color: night.lit, fontWeight: 600, fontSize: '.92rem' },
	'& .what': {
		color: night.ink,
		fontFamily: 'var(--font-display)',
		fontWeight: 650,
		fontSize: '1.45rem',
		lineHeight: 1.2,
	},
	'@media (max-width: 1000px)': { padding: 0, background: 'none' },
}

const outageCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'& h3': { fontSize: '1.25rem', fontWeight: 650, marginBottom: spacing.md },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const feedCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	fontFamily: 'var(--font-mono)',
	fontSize: '.84rem',
	lineHeight: 1.75,
	color: colors.textMuted,
}
const rackCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.sm,
	background: 'oklch(0.12 0.025 285)',
	color: night.ink,
	'& li': {
		display: 'grid',
		gap: spacing.sm,
		padding: `${spacing.md} ${spacing.md}`,
		background: 'oklch(0.27 0.035 285)',
	},
	'& li > div': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'space-between',
		gap: `0 ${spacing.md}`,
	},
	'& b': { fontWeight: 650 },
	'& span': { color: night.muted, fontSize: '.92rem' },
	'& .silent': { boxShadow: `inset 0 0 0 2px ${night.alarm}` },
	'& .silent span': { color: 'oklch(0.8 0.13 28)', fontWeight: 600 },
	'& svg': { display: 'block', height: 'auto' },
}
const reasoningCss: CSSObject = {
	gridColumn: '1 / -1',
	maxWidth: '46rem',
	fontSize: '1.15rem',
}

const notesCss: CSSObject = {
	display: 'grid',
	'& > li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
		gap: `${spacing.lg} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
		paddingBlock: spacing.xl,
		borderTop: '1px solid var(--for-line)',
		'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& h3': {
		fontSize: 'clamp(1.25rem, 2vw, 1.55rem)',
		fontWeight: 600,
		lineHeight: 1.3,
	},
	'& dl': { display: 'grid', gap: spacing.md, alignContent: 'start' },
	'& dt': { fontSize: '.92rem', color: colors.textMuted },
	'& dd': {
		display: 'flex',
		flexWrap: 'wrap',
		gap: `0 ${spacing.md}`,
		fontSize: '1.08rem',
	},
	'& s': { color: colors.textMuted },
	'& ins': {
		textDecoration: 'none',
		fontWeight: 650,
		color: 'var(--for-accent)',
	},
}

const keysLayoutCss: CSSObject = {
	...wrapCss,
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .8fr) minmax(0, 1.2fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	paddingBlock: bandPadding,
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const keysCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	fontSize: '1.08rem',
	'& h2': titleCss,
	'& p': { color: colors.textMuted },
}
const cabinetCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	gap: `${spacing.xl} ${spacing.lg}`,
	padding: `clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	background: 'var(--for-paper)',
	border: '10px solid light-dark(oklch(0.8 0.025 290), oklch(0.36 0.045 288))',
	'& li': {
		display: 'grid',
		justifyItems: 'center',
		alignContent: 'start',
		textAlign: 'center',
	},
	'& svg': { width: 48, height: 92, marginBottom: spacing.sm },
	'& h3': { fontSize: '1rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { fontSize: '.88rem', lineHeight: 1.4, color: colors.textMuted },
	'@media (max-width: 560px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		'& li:last-child': { gridColumn: '1 / -1' },
	},
}

const reviewCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	'& figure': { display: 'grid', gap: spacing.md },
	'& figcaption': { color: colors.textMuted, fontSize: '.95rem' },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const fleetCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& rect, & path': {
		fill: 'light-dark(oklch(0.76 0.035 290), oklch(0.42 0.05 288))',
	},
	'& .old rect, & .old path': { fill: 'var(--for-accent)' },
	'& text': {
		textAnchor: 'middle',
		fontSize: '19px',
		fill: 'var(--color-text)',
		fontWeight: 600,
	},
}
const decisionsCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& li': { display: 'grid', gap: spacing.xs },
	'& h3': { fontSize: '1.4rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="it-providers"
				layout="panorama"
				action="Build an outage tracker"
				lead="Thirty-eight alerts, one failed switch. Show your AI agent how you traced it. With Kody it can run that check for every client. Then ask it to include the right spare on the ticket."
				visual={<NightTown />}
			/>

			<ForSection
				title={
					<>
						The printers, the phones and the{' '}
						<span css={{ whiteSpace: 'nowrap' }}>X-ray</span> PC are all fine
					</>
				}
				lead="Your RMM did its job and reported everything it couldn’t reach. Somebody still has to notice that all of it hangs off the same closet, and before coffee that somebody is you."
			>
				<div css={outageCss}>
					<div>
						<h3>What landed in the queue</h3>
						<ul css={feedCss}>
							{alerts.map((alert) => (
								<li key={alert}>{alert}</li>
							))}
						</ul>
					</div>
					<div>
						<h3>What’s in the closet</h3>
						<ul css={rackCss}>
							{rack.map((unit) => (
								<li key={unit.name} className={unit.up ? undefined : 'silent'}>
									<div>
										<b>{unit.name}</b>
										<span>{unit.note}</span>
									</div>
									{unit.ports ? (
										<Ports count={unit.ports} up={unit.up} />
									) : null}
								</li>
							))}
						</ul>
					</div>
					<p css={reasoningCss}>
						Kody walks in from the internet side, the way you would, and stops
						at the first thing that doesn’t answer. You get one ticket in your
						PSA with the 38 attached. If only the X-ray PC drops tomorrow, that
						still rings, because you said imaging always does.
					</p>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="The firewall in your docs was replaced in March"
				lead="Whoever swapped it wrote a perfectly good ticket note, closed the ticket and drove to the next site. That note is all your documentation needs to stay right."
			>
				<ol css={notesCss}>
					{notes.map((note) => (
						<li key={note.said}>
							<h3>{note.said}</h3>
							<dl>
								{note.changes.map(([field, before, after]) => (
									<div key={field}>
										<dt>{field}</dt>
										<dd>
											<s>{before}</s>
											<ins>{after}</ins>
										</dd>
									</div>
								))}
							</dl>
						</li>
					))}
				</ol>
			</ForSection>

			<section>
				<div css={keysLayoutCss}>
					<div css={keysCopyCss}>
						<h2>
							The last provider sent a spreadsheet called passwords_FINAL2
						</h2>
						<p>
							Half of it works. Taking over a client means finding out which
							half, then chasing the nephew who registered the domain and the
							installer who locked the cameras.
						</p>
						<p>
							Your takeover list lives in Kody as you’d run it. Each login gets
							tried, each gap gets an owner and a polite reminder, and you can
							see what’s still missing before cutover day.
						</p>
					</div>
					<ul css={cabinetCss} aria-label="Logins for a new client">
						{keys.map((key, n) => (
							<li key={key.name}>
								<Key missing={'missing' in key} tilt={((n * 5) % 9) - 4} />
								<h3>{key.name}</h3>
								<p>{key.note}</p>
							</li>
						))}
					</ul>
				</div>
			</section>

			<ForSection
				tone="panel"
				title="“96.4% patched” has never sold a laptop"
				lead="The owner of Cobb Freight gives you 30 minutes a quarter. Your review shows up as three things to say yes or no to, built from your tickets, warranties and licenses the day before you meet."
			>
				<div css={reviewCss}>
					<figure>
						<Fleet />
						<figcaption>
							Cobb Freight’s 24 computers, by the year they were bought.
						</figcaption>
					</figure>
					<ul css={decisionsCss}>
						<li>
							<h3>Replace the six oldest PCs before April</h3>
							<p>
								They can’t run Windows 11, and dispatch sits at two of them.
								$6,900 up front, or $575 a month for a year.
							</p>
						</li>
						<li>
							<h3>Drop seven Microsoft 365 licenses</h3>
							<p>Nobody has signed in to them since the summer drivers left.</p>
						</li>
						<li>
							<h3>Book one Saturday for a test restore</h3>
							<p>
								The backup has a green check every night. Nobody has watched the
								freight database come back from it.
							</p>
						</li>
					</ul>
				</div>
			</ForSection>

			<ForSection
				title="What comes out of your per-seat price before you’ve fixed anything"
				lead="You quote clients by the seat, then pay by the tech, by the client and by the term for tools that sit between your PSA and your RMM. That layer is the part you can own."
			>
				<ForLedger
					rows={[
						{
							name: 'IT Glue',
							price:
								'Basic: $29 per user/mo on a 36-month term, 5 user minimum',
							job: 'Client documentation, assets, runbooks',
							instead:
								'Pages that update from the ticket you just closed, in the layout your techs already think in.',
						},
						{
							name: 'MSPbots',
							price:
								'Professional Bundle: $990/mo with 10 users, then $99/mo per user',
							job: 'Dashboards, alerts and automation on PSA data',
							instead:
								'Your own triage rules, written as you’d explain them to a new tech. Imaging rings, toner waits.',
						},
						{
							name: 'ScalePad CS',
							price: 'From $250/mo; $25 per client/mo on a 12-month term',
							job: 'Roadmaps, budgets and quarterly reviews',
							instead:
								'A review for each client that opens with the decisions and keeps the ticket counts in the back.',
						},
						{
							name: 'Backup Radar',
							price: '$8 per client, 30 client minimum, plus $495 onboarding',
							job: 'Watching backup results across vendors',
							instead:
								'One morning note naming the jobs that failed, the ones that quietly stopped, and whose restore test is due.',
						},
					]}
					keep={[
						'Your PSA',
						'Your RMM agent',
						'EDR and email security',
						'Microsoft 365',
						'Your backup vendor',
						'Your password vault',
						'QuickBooks',
					]}
					keepNote="Agents stay on the endpoints, tickets stay in the PSA and security tools keep doing security. Kody reads from them and writes back, so your techs still work the same board."
					sources={[
						{ label: 'IT Glue', href: 'https://www.itglue.com/pricing/' },
						{ label: 'MSPbots', href: 'https://www.mspbots.ai/pricing' },
						{
							label: 'ScalePad CS',
							href: 'https://www.scalepad.com/cs/pricing',
						},
						{
							label: 'Backup Radar',
							href: 'https://www.scalepad.com/backup-radar/pricing',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="it-providers"
				title="Start with your noisiest client"
				growth="Put each fix to work across the other offices you manage. Ask your agent to update the inventory, check for the same risk elsewhere and draft each client’s report."
				prompt="Group yesterday’s alerts by site and likely cause. Show me one ticket per outage with the affected devices, the last known configuration and the spare we should bring."
				requirements="Ask for the client, site, local date, monitoring feed, inventory and ticket system. Correlate alerts by device dependencies and time. Link evidence, separate facts from likely causes and check spare compatibility and stock. Exclude secrets from ticket text."
				testCase="Replay a switch failure with downstream alerts and a separate incident at another site. Draft two tickets, preserve the original alerts and flag stale inventory. Never change devices or dispatch a technician."
			/>
		</ForPage>
	)
}
