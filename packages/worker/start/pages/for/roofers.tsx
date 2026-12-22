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
	wrapCss,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.46 0.16 8)', 'oklch(0.82 0.11 15)'],
	paper: ['oklch(0.968 0.006 235)', 'oklch(0.2 0.014 245)'],
	panel: ['oklch(0.925 0.012 235)', 'oklch(0.25 0.018 245)'],
}

/* ---------------------------------------------------------------- map -- */

const stages = {
	inspected: {
		label: 'Inspected',
		note: 'Chalked, photographed and written up. The homeowner had the report before the ladder was back on the rack.',
	},
	claimed: {
		label: 'Claimed',
		note: 'The homeowner has filed. The rep who climbed that roof is on the calendar to meet the adjuster there.',
	},
	signed: {
		label: 'Signed',
		note: 'Contract saved, shingle color picked, permit application filled in and waiting for you to look it over.',
	},
	dropped: {
		label: 'Dropped',
		note: 'Bundles are on the ridge, the cars are out of the driveway and the crew has the address.',
	},
} as const
type Stage = keyof typeof stages
const stageKeys = Object.keys(stages) as Array<Stage>

const round = (value: number) => Math.round(value * 10) / 10
const bend = (x: number) => 22 * Math.sin(x / 210)
const crossStreet = 610

/** Streets curve, so every house turns a little to face its own. */
const houses = [72, 228, 342, 498].flatMap((row, rowIndex) =>
	Array.from({ length: 11 }, (_, column) => {
		const x = 52 + column * 109 + (rowIndex % 2 ? 8 : 0)
		const y = row + bend(x)
		return {
			x,
			y: round(y),
			turn: round(
				Math.cos(x / 210) * 6 + (((column * 5 + rowIndex * 3) % 5) - 2),
			),
			shape: (column * 3 + rowIndex * 2) % 3,
			shade: (column * 7 + rowIndex * 5) % 4,
			faces: rowIndex % 2 ? -1 : 1,
			index: rowIndex * 11 + column,
		}
	}).filter((house) => Math.abs(house.x - crossStreet) > 58),
)

const stageByHouse: Partial<Record<number, Stage>> = {
	2: 'inspected',
	3: 'claimed',
	4: 'signed',
	6: 'dropped',
	7: 'signed',
	8: 'inspected',
	12: 'inspected',
	13: 'signed',
	14: 'dropped',
	15: 'claimed',
	17: 'inspected',
	18: 'signed',
	19: 'claimed',
	20: 'dropped',
	23: 'claimed',
	24: 'signed',
	25: 'dropped',
	26: 'inspected',
	28: 'signed',
	29: 'claimed',
	30: 'inspected',
	34: 'inspected',
	35: 'claimed',
	36: 'inspected',
}
const countOf = (stage: Stage) =>
	Object.values(stageByHouse).filter((value) => value === stage).length

/** One contour of the swath, wobbling the way radar cells do. */
function contour(rx: number, ry: number, phase: number) {
	const points = Array.from({ length: 28 }, (_, i) => {
		const angle = (i / 28) * Math.PI * 2
		const wobble =
			1 + 0.09 * Math.sin(angle * 5 + phase) + 0.06 * Math.cos(angle * 9)
		return [
			round(Math.cos(angle) * rx * wobble),
			round(Math.sin(angle) * ry * wobble),
		] as const
	})
	const middle = (i: number) => {
		const a = points[i % 28]!
		const b = points[(i + 1) % 28]!
		return `${round((a[0] + b[0]) / 2)} ${round((a[1] + b[1]) / 2)}`
	}
	return `M${middle(27)}${points
		.map(([x, y], i) => `Q${x} ${y} ${middle(i)}`)
		.join('')}Z`
}
const swath = [
	{ className: 'hail1', d: contour(610, 205, 0.4) },
	{ className: 'hail2', d: contour(440, 138, 1.7) },
	{ className: 'hail3', d: contour(235, 68, 2.6) },
]

const streetPath = (y: number) =>
	`M-20 ${round(y + bend(-20))}${Array.from({ length: 21 }, (_, i) => {
		const x = 40 + i * 60
		return `L${x} ${round(y + bend(x))}`
	}).join('')}`

function StageMark(props: { stage: Stage }) {
	if (props.stage === 'inspected')
		return (
			<g className="chalk">
				<rect x="-13" y="-13" width="26" height="26" />
				<circle cx="-5" cy="-5" r="3" />
				<circle cx="5" cy="1" r="3" />
				<circle cx="-4" cy="7" r="3" />
			</g>
		)
	if (props.stage === 'claimed')
		return (
			<g>
				<path d="M-10-14H6L12-8V14H-10Z" className="sheet" />
				<path d="M-5-5H6M-5 1H7M-5 7H3" className="ink" />
			</g>
		)
	if (props.stage === 'signed')
		return <path d="M-13 1-4 10 14-10" className="check" />
	return (
		<g className="bundle">
			{[-25, -13, -1, 11].map((x) => (
				<g key={x}>
					<rect x={x} y="-10" width="9" height="8" />
					<rect x={x + 3} y="2" width="9" height="8" />
				</g>
			))}
		</g>
	)
}

function Roof(props: { shape: number }) {
	if (props.shape === 0)
		return (
			<>
				<rect x="-37" y="-25" width="74" height="50" />
				<path d="M-37 0H37V25H-37Z" className="shadeFace" />
				<path d="M-37 0H37" className="ridge" />
			</>
		)
	if (props.shape === 1)
		return (
			<>
				<rect x="-37" y="-26" width="74" height="52" />
				<path d="M-37 26-13 0H13L37 26Z" className="shadeFace" />
				<path d="M37-26 13 0 37 26Z" className="sideFace" />
				<path
					d="M-37-26-13 0-37 26M37-26 13 0 37 26M-13 0H13"
					className="ridge"
				/>
			</>
		)
	return (
		<>
			<path d="M-37-24H37V22H12V34H-14V22H-37Z" />
			<path d="M-37 0H37V22H-37Z" className="shadeFace" />
			<path d="M-1 0 12 14V34H-1Z" className="sideFace" />
			<path d="M-37 0H37M-14 14-1 0 12 14M-1 0V34" className="ridge" />
		</>
	)
}

function HailMap() {
	const [selected, setSelected] = useState<Stage | null>(null)
	return (
		<figure css={mapFigureCss}>
			<svg
				viewBox="0 0 1200 570"
				preserveAspectRatio="xMidYMid slice"
				role="img"
				aria-label="A neighborhood seen from above with a hail swath across it. Roofs under the swath are marked as inspected, claimed, signed or loaded with shingles."
				css={mapCss}
			>
				<rect width="1200" height="570" className="land" />
				<path
					d="M0 285H1200M106 0V570M215 0V570M324 0V570M433 0V570M760 0V570M869 0V570M978 0V570M1087 0V570"
					className="lots"
				/>
				{houses.map((house) => (
					<g
						key={house.index}
						transform={`translate(${house.x} ${house.y}) rotate(${house.turn})`}
					>
						<rect
							x="12"
							y={house.faces > 0 ? 10 : -58}
							width="20"
							height="48"
							className="drive"
						/>
					</g>
				))}
				<path d={streetPath(150)} className="street" />
				<path d={streetPath(420)} className="street" />
				<path d={`M${crossStreet} -10V580`} className="street" />
				<g css={swathCss}>
					<g transform="translate(610 270) rotate(-9)">
						{swath.map((ring) => (
							<path
								key={ring.className}
								d={ring.d}
								className={ring.className}
							/>
						))}
					</g>
				</g>
				<path id="cottonwood" d={streetPath(156)} fill="none" />
				<path id="sandhill" d={streetPath(426)} fill="none" />
				<text className="streetName">
					<textPath href="#cottonwood" startOffset="32%">
						Cottonwood Dr
					</textPath>
				</text>
				<text className="streetName">
					<textPath href="#sandhill" startOffset="54%">
						Sandhill Rd
					</textPath>
				</text>
				{houses.map((house) => {
					const stage = stageByHouse[house.index]
					const dim = selected !== null && selected !== stage
					return (
						<g key={house.index} transform={`translate(${house.x} ${house.y})`}>
							{house.index % 3 !== 1 ? (
								<circle
									cx={house.index % 2 ? -46 : 47}
									cy={house.faces * -28}
									r={12 + (house.index % 4) * 2}
									className="tree"
								/>
							) : null}
							<g
								className={
									dim ? 'house dim' : selected ? 'house match' : 'house'
								}
								transform={`rotate(${house.turn})`}
							>
								<g transform="translate(4 6)" fill="black" opacity=".15">
									<Roof shape={house.shape} />
								</g>
								<g className={`roof old${house.shade}`}>
									<Roof shape={house.shape} />
								</g>
								{stage ? (
									<g
										css={markCss}
										style={
											{
												'--delay': `${round(1 + house.x / 560)}s`,
												'--arrival': `${round(18 + house.x / 70)}%`,
											} as CSSProperties
										}
									>
										<g className={`roof ${stage}`}>
											<Roof shape={house.shape} />
										</g>
										<StageMark stage={stage} />
									</g>
								) : null}
							</g>
						</g>
					)
				})}
			</svg>
			<figcaption css={legendCss}>
				<div role="group" aria-label="Show roofs by stage" css={legendKeysCss}>
					{stageKeys.map((stage) => (
						<Button
							key={stage}
							size="sm"
							variant={selected === stage ? 'primary' : 'secondary'}
							aria-pressed={selected === stage}
							onClick={() => setSelected(selected === stage ? null : stage)}
						>
							{countOf(stage)} {stages[stage].label.toLowerCase()}
						</Button>
					))}
				</div>
				<p aria-live="polite">
					{selected
						? stages[selected].note
						: 'Red marks the biggest hail. Pick a stage to see which roofs need a visit.'}
				</p>
			</figcaption>
		</figure>
	)
}

/* --------------------------------------------------------- inspection -- */

const hits = [
	[204, 196, 17],
	[288, 158, 14],
	[372, 214, 19],
	[448, 170, 15],
	[236, 292, 18],
	[330, 316, 14],
	[430, 296, 20],
	[270, 388, 16],
	[404, 392, 17],
] as const

function ChalkedSlope() {
	return (
		<svg
			viewBox="0 0 640 540"
			role="img"
			aria-label="A shingle slope with a chalk test square, nine hail hits circled, marked rear slope"
			css={slopeCss}
		>
			<rect width="640" height="540" className="base" />
			{Array.from({ length: 12 }, (_, row) => (
				<g key={row} transform={`translate(${row % 2 ? -44 : 0} ${row * 46})`}>
					{Array.from({ length: 9 }, (_unused, tab) => (
						<rect
							key={tab}
							x={tab * 88 + 1}
							y="0"
							width="86"
							height={(tab * 5 + row * 3) % 4 === 0 ? 46 : 41}
							className={`tab${(tab * 7 + row * 5) % 4}`}
						/>
					))}
					<path d="M0 45H740" className="course" />
				</g>
			))}
			<path
				d="M152 112C260 106 392 116 498 108C504 214 492 330 502 440C390 446 262 436 148 444C156 330 144 220 152 112Z"
				className="line"
			/>
			{hits.map(([x, y, r]) => (
				<g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
					<ellipse rx={r * 0.42} ry={r * 0.36} className="bruise" />
					<path
						d={`M${r} -3C${r} ${-r * 1.4} ${-r * 1.2} ${-r * 1.3} ${-r * 1.1} 2C${-r} ${r * 1.4} ${r * 1.2} ${r * 1.2} ${r * 1.05} -7`}
						className="line thin"
					/>
				</g>
			))}
			<text x="150" y="82">
				Rear slope
			</text>
			<text x="150" y="494">
				10 × 10
			</text>
			<text x="404" y="494">
				9 hits
			</text>
		</svg>
	)
}

const shots = [
	['Front slope', '6 photos', 'Creased tabs at the ridge, close and wide'],
	['Rear slope', '11 photos', 'Test square, nine hits circled in chalk'],
	[
		'Gutters and downspouts',
		'5 photos',
		'Dents with a quarter held next to them',
	],
	['Vents and flashing', '4 photos', 'Soft metal, including the turtle vent'],
] as const

/* --------------------------------------------------------- supplement -- */

const plane = 'M92 10H350L268 116H10Z'
const strip = 'M35 84H293L268 116H10Z'

function planeTexture(rows: number, offset: number) {
	return Array.from({ length: rows }, (_, row) => {
		const top = row / rows
		const y0 = round(10 + 106 * top)
		const y1 = round(10 + (106 * (row + 1)) / rows)
		const x0 = 92 - 82 * top
		const x1 = 92 - (82 * (row + 1)) / rows
		const joints = Array.from({ length: 7 }, (_unused, i) => {
			const along = i * 37 + (row % 2 ? offset : 8)
			return `M${round(x0 + along)} ${y0}L${round(x1 + along)} ${y1}`
		}).join('')
		return `M${round(x1)} ${y1}H${round(x1 + 258)}${joints}`
	}).join('')
}

const layers: ReadonlyArray<{
	name: string
	status: 'listed' | 'missing' | 'found'
	tag: string
	note: string
	art: ReactNode
}> = [
	{
		name: 'Ridge cap',
		status: 'missing',
		tag: 'Wrong item',
		note: 'Scope says cut three-tab. You install hip and ridge.',
		art: (
			<>
				<path d={plane} className="ghost" />
				{Array.from({ length: 9 }, (_, i) => (
					<path
						key={i}
						d={`M${92 + i * 28.6} 0h30l-9 24h-30Z`}
						className={i % 2 ? 'cap alt' : 'cap'}
					/>
				))}
			</>
		),
	},
	{
		name: 'Shingles',
		status: 'listed',
		tag: 'On the scope',
		note: '28 squares, same as your measurement.',
		art: (
			<>
				<path d={plane} className="shingle" />
				<path d={planeTexture(6, 26)} className="seam" />
			</>
		),
	},
	{
		name: 'Starter strip',
		status: 'missing',
		tag: 'Left off',
		note: 'Photo 22 shows it at the eave.',
		art: (
			<>
				<path d={plane} className="ghost" />
				<path d="M23 100H281L268 116H10Z" className="shingle" />
				<path d="M20 104H278" className="glue" />
			</>
		),
	},
	{
		name: 'Underlayment',
		status: 'listed',
		tag: 'On the scope',
		note: 'Synthetic, full coverage.',
		art: (
			<>
				<path d={plane} className="felt" />
				<path d="M65 45H323M37 81H295" className="lap" />
			</>
		),
	},
	{
		name: 'Ice and water shield',
		status: 'missing',
		tag: 'Left off',
		note: 'Your city’s code page is attached.',
		art: (
			<>
				<path d={plane} className="ghost" />
				<path d={strip} className="membrane" />
				<path
					d="M60 90 42 112M120 90 102 112M180 90 162 112M240 90 222 112"
					className="sheen"
				/>
			</>
		),
	},
	{
		name: 'Drip edge',
		status: 'missing',
		tag: 'Left off',
		note: '212 feet, from your measurement.',
		art: (
			<>
				<path d={plane} className="ghost" />
				<path d="M20 104H278L268 116H10Z" className="metal" />
				<path d="M10 116H268V127H10Z" className="metal lip" />
			</>
		),
	},
	{
		name: 'Decking',
		status: 'found',
		tag: 'Found at tear-off',
		note: 'Three soft sheets, shot before they were covered.',
		art: (
			<>
				<path d={plane} className="wood" />
				<path
					d="M51 63H309M178 10 137 63M223 63 182 116M95 63 54 116M264 10 223 63"
					className="seam"
				/>
				<path
					d="M136 70C162 62 184 74 172 90S124 106 118 92 120 76 136 70Z"
					className="rot"
				/>
			</>
		),
	},
]

/* -------------------------------------------------------------- drop -- */

function RoofLoad() {
	return (
		<svg
			viewBox="0 0 1200 400"
			preserveAspectRatio="xMidYMax slice"
			role="img"
			aria-label="A supplier’s conveyor truck loading shingle bundles onto the ridge of a house"
			css={loadCss}
		>
			<rect width="1200" height="400" className="sky" />
			<path
				d="M0 312C140 268 250 300 380 280S640 306 800 276 1060 262 1200 296V400H0Z"
				className="hills"
			/>
			<rect y="352" width="1200" height="48" className="ground" />
			{/* House, seen from the street. */}
			<path d="M652 224H1010V352H652Z" className="siding" />
			<path
				d="M652 244H1010M652 264H1010M652 284H1010M652 304H1010M652 324H1010"
				className="lap"
			/>
			<path d="M702 128H960L1034 228H628Z" className="houseRoof" />
			<path
				d="M687 148H975M672 168H990M658 188H1004M643 208H1019"
				className="courseLine"
			/>
			<path d="M628 228H1034V236H628Z" className="gutter" />
			<rect x="690" y="262" width="58" height="50" className="glass" />
			<path d="M719 262V312M690 287H748" className="mullion" />
			<rect x="786" y="256" width="44" height="96" className="door" />
			<rect x="872" y="256" width="112" height="96" className="garage" />
			<path d="M872 280H984M872 304H984M872 328H984" className="lap" />
			<path d="M914 128V94H944V128Z" className="chimney" />
			{/* Stacks already set along the ridge. */}
			{[726, 768, 850].map((x) => (
				<g key={x} transform={`translate(${x} 0)`}>
					<rect y="118" width="32" height="10" className="pack" />
					<rect x="2" y="108" width="32" height="10" className="pack alt" />
				</g>
			))}
			{/* Truck and conveyor. */}
			<path d="M474 236H532L562 284V330H474Z" className="cab" />
			<path d="M488 248H526L546 282H488Z" className="glass" />
			<path d="M186 322H568V336H186Z" className="frame" />
			{[238, 288, 512].map((x) => (
				<g key={x}>
					<circle cx={x} cy="346" r="22" className="tire" />
					<circle cx={x} cy="346" r="9" className="hub" />
				</g>
			))}
			{[0, 1, 2, 3].map((stack) => (
				<g key={stack} transform={`translate(${208 + stack * 40} 0)`}>
					{[0, 1, 2, 3 - (stack % 2)].map((layer) => (
						<rect
							key={layer}
							x={layer % 2 ? 1 : 0}
							y={311 - layer * 12}
							width="35"
							height="11"
							className={layer % 2 ? 'pack alt' : 'pack'}
						/>
					))}
				</g>
			))}
			<path d="M388 322 398 262H414L436 322Z" className="frame" />
			<path d="M396 262 716 108 721 117 402 272Z" className="belt" />
			<path d="M420 257 700 121" className="beltLine" />
			{[0, 1, 2].map((i) => (
				<g
					key={i}
					transform={`translate(${440 + i * 86} ${243 - i * 41.6}) rotate(-25.8)`}
				>
					<g css={rideCss}>
						<rect x="-17" y="-12" width="34" height="10" className="pack" />
					</g>
				</g>
			))}
		</svg>
	)
}

const drops = [
	{
		house: 'Pruitt, 28 squares',
		call: 'Truck is booked',
		go: true,
		why: 'Contract signed, permit back, color confirmed in writing. Dry through Thursday, so the load goes up Tuesday and the crew starts Wednesday.',
	},
	{
		house: 'Vandermeer, 34 squares',
		call: 'Held',
		go: false,
		why: 'The contract says Pewter and the order says Charcoal. The supplier doesn’t hear a thing until she answers the text asking which one.',
	},
	{
		house: 'Ochoa, 19 squares, 10/12',
		call: 'Moved to Friday',
		go: true,
		why: 'Gusts over 30 on Wednesday and a steep back slope. Truck, crew and dumpster all slid together, and the homeowner knows which night to move the cars.',
	},
] as const

/* ------------------------------------------------------------- sweep -- */

const nails = Array.from({ length: 54 }, (_, i) => ({
	x: 516 + ((i * 197) % 670),
	y: 16 + ((i * 83) % 208),
	turn: (i * 67) % 360,
}))

function MagnetSweep() {
	return (
		<svg
			viewBox="0 0 1200 240"
			preserveAspectRatio="xMidYMid slice"
			aria-hidden="true"
			css={sweepCss}
		>
			<rect width="1200" height="240" className="lawn" />
			<path d="M0 0H452V240H0Z" className="swept" />
			<path d="M0 80H452M0 160H452" className="pass" />
			{nails.map((nail) => (
				<path
					key={`${nail.x}-${nail.y}`}
					d="M-9 0H8M-9-4V4"
					transform={`translate(${nail.x} ${nail.y}) rotate(${nail.turn})`}
					className="nail"
				/>
			))}
			<g>
				<path d="M300 120H436" className="handle" />
				<path d="M436 120 452 84M436 120 452 156" className="handle" />
				<rect
					x="446"
					y="26"
					width="26"
					height="188"
					rx="4"
					className="magnet"
				/>
				{Array.from({ length: 15 }, (_, i) => (
					<path
						key={i}
						d="M-7 0H8M-7-4V4"
						transform={`translate(${476 + (i % 3) * 3} ${36 + i * 12}) rotate(${(i * 53) % 180})`}
						className="nail caught"
					/>
				))}
			</g>
		</svg>
	)
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="roofers"

				action="Build a storm map"
				lead="“Map the hail over our customer list and give each rep a route.” Your AI agent can build that with Kody. To change the plan, say “Put past customers first on every street.”"
				layout="landscape"
				backdrop={{
					src: '/images/for/roofers.webp',
					alt: 'Sunlight breaking through the storm over two streets of hail-covered roofs',
					position: '64% 45%',
				}}
			/>

			<ForSection title="Five weeks later on Cottonwood Drive">
				<HailMap />
			</ForSection>
			<ForSection
				tone="panel"
				title="You already wrote the report in chalk"
				lead="A rep comes down the ladder with a phone full of photos and four more doors to knock. The write-up is done before the second doorbell."
			>
				<div css={inspectCss}>
					<ChalkedSlope />
					<div css={inspectCopyCss}>
						<h3>Twenty-six photos, sorted by slope</h3>
						<ul css={shotsCss}>
							{shots.map(([where, count, what]) => (
								<li key={where}>
									<strong>{where}</strong>
									<span className="count">{count}</span>
									<span className="what">{what}</span>
								</li>
							))}
							<li className="gap">
								<strong>West slope</strong>
								<span className="count">None</span>
								<span className="what">
									Shay gets a text while the truck is still in the driveway: “No
									west slope yet. Want to grab it?”
								</span>
							</li>
						</ul>
						<p>
							The homeowner gets a page they can follow without knowing what a
							turtle vent is. You get the same photos filed under the address,
							with the date of the storm.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="The scope covers shingles. You’re building a whole roof."
				lead="Your agent reads the carrier’s scope against your measurements and photos, line by line, and drafts the supplement. You check it and send it. Every disputed line points back to a photo or a measurement."
			>
				<ol css={layersCss}>
					{layers.map((layer, index) => (
						<li
							key={layer.name}
							css={layerCss}
							style={{ zIndex: layers.length - index }}
						>
							<svg viewBox="0 0 360 130" aria-hidden="true" css={layerArtCss}>
								{layer.art}
							</svg>
							<h3>{layer.name}</h3>
							<p className={layer.status}>
								<strong>{layer.tag}</strong>
								<span>{layer.note}</span>
							</p>
						</li>
					))}
				</ol>
				<p css={ruleCss}>
					“If it’s on the roof and off the scope, put it in the draft with a
					photo number. Then check in with the adjuster every third business day
					until we have an answer in writing.”
				</p>
			</ForSection>

			<section css={dropBandCss}>
				<div css={skyBandCss}>
					<div css={[wrapCss, dropHeadCss]}>
						<h2>Shingles go up the day before the crew does</h2>
						<p>
							Load a roof too early and it sits in the rain. Too late and five
							guys are leaning on a truck. Your rules decide when the supplier
							gets the call.
						</p>
					</div>
				</div>
				<RoofLoad />
				<ul css={[wrapCss, dropsCss]}>
					{drops.map((drop) => (
						<li key={drop.house}>
							<h3>{drop.house}</h3>
							<strong className={drop.go ? undefined : 'held'}>
								{drop.call}
							</strong>
							<p>{drop.why}</p>
						</li>
					))}
				</ul>
			</section>

			<section css={sweepBandCss}>
				<MagnetSweep />
				<div css={[wrapCss, sweepCopyCss]}>
					<h2>The job isn’t done until the magnet comes up clean</h2>
					<div>
						<p>
							Nobody remembers your ridge line. They remember the roofing nail
							in the minivan tire. So your crew lead texts two photos, the
							magnet after its last pass and the finished roof from the curb.
						</p>
						<p>
							Those two photos close the job. The final invoice shows up in
							QuickBooks for you to approve, the homeowner gets the picture of
							their new roof, and the neighbors on either side go on tomorrow’s
							knock list. No sweep photo, no final invoice, even at five on a
							Friday.
						</p>
					</div>
				</div>
			</section>

			<ForSection
				title="A software bill that climbs with every door knocker"
				lead="You staff up when the hail comes and thin out when it stops. Seats, map purchases and photo logins don’t follow along. Software you own doesn’t care how many reps you put on a street."
			>
				<ForLedger
					rows={[
						{
							name: 'HailTrace',
							price: '$229 one time for a single storm map',
							job: 'Finding out where the hail fell, and how big',
							instead:
								'Public radar and storm reports laid over your own customer list, so the first knock is a roof you know.',
						},
						{
							name: 'SalesRabbit',
							price: 'Pro: $75 per user per month, billed monthly',
							job: 'Turf, door pins, rep tracking',
							instead:
								'Each rep gets a street and a map on their phone. “Not home, dog, try after five” is a text, and it sticks to the address.',
						},
						{
							name: 'CompanyCam',
							price:
								'Core: $63/month billed annually, 1 user, additional users $29 each',
							job: 'Job photos and photo reports',
							instead:
								'Photos land under the right address and slope, and the missing one gets asked for before the rep drives off.',
						},
						{
							name: 'Roofr',
							price: 'Essentials: $249/mo billed monthly',
							job: 'Measurements, proposals, job board',
							instead:
								'A proposal from your measurement, your waste factor and your steep charge, with the color line filled in.',
						},
						{
							name: 'AccuLynx',
							job: 'Roofing CRM, production calendar, material orders',
							instead:
								'Jobs move when something real happens: a signature, a permit, a dry forecast, a clean magnet.',
						},
					]}
					keep={[
						'QuickBooks',
						'Xactimate',
						'Your supplier account',
						'Google Calendar',
						'Your phone number',
					]}
					keepNote="Estimates still go out in the format adjusters read. Materials still come from the branch that knows your name. Kody carries the details between them."
					sources={[
						{
							label: 'HailTrace',
							href: 'https://hailtrace.com/hail-maps/04-04-2025/tx/blossom',
						},
						{ label: 'SalesRabbit', href: 'https://salesrabbit.com/pricing/' },
						{ label: 'CompanyCam', href: 'https://companycam.com/pricing' },
						{ label: 'Roofr', href: 'https://roofr.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="roofers"
				title="Replay last month’s storm"
				growth="Ask your agent to follow each roof from first knock to final payment. A rep’s photos can become the inspection report, the crew’s material list and the owner’s update."
				prompt="Map last month’s hail against our customer addresses. Group inspections by street and give each rep a route to review. Keep booked inspections off the list."
				requirements="Ask for the storm dates, hail data source, service area, customer list, bookings and rep capacity. Map only confirmed addresses and label the observation time and hail estimate. Separate reported weather from verified roof damage. Exclude opt-outs and existing appointments."
				testCase="Try a duplicate address, a booked customer and a location outside the storm area. Show a route per rep with no repeats, a reason for each exclusion and a review list for uncertain matches. Don’t contact homeowners."
			/>
		</ForPage>
	)
}

/* ------------------------------------------------------------ styles -- */

const drift = keyframes({
	from: { transform: 'translate(-1350px, 210px)' },
})
const pop = keyframes({
	from: { opacity: 0, transform: 'scale(1.35)' },
})
const ride = keyframes({
	from: { transform: 'translateX(0)' },
	to: { transform: 'translateX(95.4px)' },
})

const mapFigureCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	viewTimelineName: '--storm',
}
const swathCss: CSSObject = {
	animation: `${drift} 3.2s cubic-bezier(.2, .6, .3, 1) backwards`,
	'@supports (animation-timeline:view())': {
		animationTimeline: '--storm',
		animationDuration: 'auto',
		animationRange: 'cover 3% cover 36%',
	},
}
const markCss: CSSObject = {
	transformBox: 'fill-box',
	transformOrigin: 'center',
	animation: `${pop} .35s ease-out var(--delay) backwards`,
	'@supports (animation-timeline:view())': {
		animationTimeline: '--storm',
		animationDuration: 'auto',
		animationDelay: '0s',
		animationRange: 'cover var(--arrival) cover calc(var(--arrival) + 5%)',
	},
}
const mapCss: CSSObject = {
	display: 'block',
	width: '100%',
	aspectRatio: '1200 / 570',
	borderRadius: 6,
	'@media (max-width: 760px)': { aspectRatio: '4 / 5' },
	'& .land': {
		fill: 'light-dark(oklch(0.86 0.025 140), oklch(0.3 0.018 190))',
	},
	'& .lots': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.79 0.03 140), oklch(0.35 0.018 190))',
		strokeWidth: 1.5,
	},
	'& .drive': {
		fill: 'light-dark(oklch(0.9 0.006 90), oklch(0.42 0.012 230))',
	},
	'& .street': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.95 0.004 90), oklch(0.46 0.014 235))',
		strokeWidth: 38,
	},
	'& .streetName': {
		fill: 'light-dark(oklch(0.34 0.02 240), oklch(0.96 0.01 240))',
		fontSize: 17,
		fontWeight: 600,
	},
	'& .tree': {
		fill: 'light-dark(oklch(0.62 0.075 145), oklch(0.4 0.045 160))',
	},
	'& .hail1': { fill: 'oklch(0.88 0.16 98 / .5)' },
	'& .hail2': { fill: 'oklch(0.75 0.17 58 / .6)' },
	'& .hail3': { fill: 'oklch(0.6 0.22 18 / .72)' },
	'& .house': { transition: 'opacity .25s ease' },
	'& .dim': { opacity: 0.22 },
	'& .match > g:last-child': { scale: '1.17' },
	'& .house > g:last-child': {
		transformOrigin: 'center',
		transformBox: 'fill-box',
		transition: 'scale .28s cubic-bezier(.25,.9,.35,1.3)',
	},
	'& .roof': { stroke: 'oklch(0.25 0.01 240 / .45)', strokeWidth: 1 },
	'& .old0': { fill: 'oklch(0.62 0.02 60)' },
	'& .old1': { fill: 'oklch(0.57 0.012 240)' },
	'& .old2': { fill: 'oklch(0.55 0.035 45)' },
	'& .old3': { fill: 'oklch(0.66 0.012 90)' },
	'& .inspected': { fill: 'oklch(0.4 0.012 250)' },
	'& .claimed': { fill: 'oklch(0.46 0.14 255)' },
	'& .signed': { fill: 'oklch(0.44 0.1 158)' },
	'& .dropped': { fill: 'oklch(0.26 0.012 250)' },
	'& .shadeFace': { fill: 'oklch(0 0 0 / .2)', stroke: 'none' },
	'& .sideFace': { fill: 'oklch(0 0 0 / .1)', stroke: 'none' },
	'& .ridge': { fill: 'none', stroke: 'oklch(1 0 0 / .34)', strokeWidth: 1.5 },
	'& .chalk': { fill: 'none', stroke: 'oklch(0.99 0 0)', strokeWidth: 2.4 },
	'& .sheet': { fill: 'oklch(0.98 0.004 240)' },
	'& .ink': { stroke: 'oklch(0.46 0.14 255)', strokeWidth: 2.2 },
	'& .check': {
		fill: 'none',
		stroke: 'oklch(0.99 0 0)',
		strokeWidth: 5.5,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& .bundle': { fill: 'oklch(0.89 0.16 95)' },
}
const legendCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'auto minmax(0, 1fr)',
	gap: `${spacing.md} ${spacing.xl}`,
	alignItems: 'center',
	'& > p': { color: colors.textMuted, maxWidth: '38rem', minHeight: '3.2em' },
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const legendKeysCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}

const inspectCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const slopeCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& .base': { fill: 'oklch(0.27 0.012 250)' },
	'& .tab0': { fill: 'oklch(0.4 0.012 250)' },
	'& .tab1': { fill: 'oklch(0.43 0.014 245)' },
	'& .tab2': { fill: 'oklch(0.37 0.012 255)' },
	'& .tab3': { fill: 'oklch(0.46 0.012 240)' },
	'& .course': { stroke: 'oklch(0.22 0.01 250 / .7)', strokeWidth: 3 },
	'& .bruise': { fill: 'oklch(0.2 0.01 250)' },
	'& .line': {
		fill: 'none',
		stroke: 'oklch(0.97 0.008 90 / .92)',
		strokeWidth: 6,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& .thin': { strokeWidth: 4 },
	'& text': {
		fill: 'oklch(0.97 0.008 90)',
		fontFamily: 'var(--font-display)',
		fontSize: 34,
		fontWeight: 650,
	},
}
const inspectCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h3': { fontSize: '1.6rem', fontWeight: 650, lineHeight: 1.2 },
	'& > p': { color: colors.textMuted },
}
const shotsCss: CSSObject = {
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) auto',
		gap: `0 ${spacing.md}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
	},
	'& .count': { fontVariantNumeric: 'tabular-nums' },
	'& .what': { gridColumn: '1 / -1', color: colors.textMuted },
	'& .gap strong, & .gap .count': { color: 'var(--for-accent)' },
	'& .gap .count': { fontWeight: 650 },
	'& .gap .what': { color: colors.text },
}

const layersCss: CSSObject = {
	display: 'grid',
	isolation: 'isolate',
	paddingBottom: spacing.lg,
}
const layerCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 22rem) 12rem minmax(0, 1fr)',
	columnGap: `clamp(${spacing.md}, 4vw, ${spacing['2xl']})`,
	alignItems: 'center',
	height: '5.75rem',
	'& h3': { fontSize: '1.25rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { display: 'grid', gridTemplateColumns: '10rem 1fr' },
	'& p span': { color: colors.textMuted },
	'& .missing strong': { color: 'var(--for-accent)' },
	'& .listed strong': { color: colors.textMuted, fontWeight: 500 },
	'@media (max-width: 960px)': {
		'& p': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'@media (max-width: 700px)': {
		gridTemplateColumns: '7.5rem minmax(0, 1fr)',
		gridTemplateRows: 'auto auto',
		alignContent: 'center',
		height: '7rem',
		'& h3': { fontSize: '1.1rem' },
		'& p': { fontSize: '.92rem', lineHeight: 1.4 },
	},
}
const layerArtCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'@media (max-width: 700px)': { gridRow: '1 / 3' },
	'& .ghost': {
		fill: 'none',
		stroke: 'var(--for-line)',
		strokeWidth: 2,
		strokeDasharray: '5 6',
	},
	'& .cap': { fill: 'oklch(0.42 0.02 40)' },
	'& .cap.alt': { fill: 'oklch(0.5 0.024 45)' },
	'& .shingle': { fill: 'oklch(0.46 0.022 45)' },
	'& .seam': {
		fill: 'none',
		stroke: 'oklch(0.28 0.02 45 / .7)',
		strokeWidth: 2,
	},
	'& .glue': {
		stroke: 'oklch(0.2 0.01 45)',
		strokeWidth: 3,
		strokeDasharray: '14 8',
	},
	'& .felt': { fill: 'oklch(0.72 0.02 240)' },
	'& .lap': { fill: 'none', stroke: 'oklch(0.5 0.03 240)', strokeWidth: 2 },
	'& .membrane': {
		fill: 'oklch(0.3 0.02 250)',
		stroke: 'oklch(0.6 0.02 250)',
		strokeWidth: 1.5,
	},
	'& .sheen': { stroke: 'oklch(0.55 0.02 250)', strokeWidth: 2 },
	'& .metal': {
		fill: 'oklch(0.86 0.008 240)',
		stroke: 'oklch(0.5 0.01 240)',
		strokeWidth: 1.5,
	},
	'& .lip': { fill: 'oklch(0.7 0.012 240)' },
	'& .wood': { fill: 'oklch(0.76 0.08 75)' },
	'& .rot': { fill: 'oklch(0.36 0.045 55)' },
}
const ruleCss: CSSObject = {
	fontSize: 'clamp(1.2rem, 2vw, 1.5rem)',
	lineHeight: 1.45,
	maxWidth: '46rem',
	color: 'var(--for-accent)',
}

const bandTitleCss: CSSObject = {
	fontSize: 'clamp(2rem, 4vw, 3.1rem)',
	fontWeight: 700,
	lineHeight: 1.06,
	letterSpacing: '-0.03em',
}
const skyColor = 'light-dark(oklch(0.89 0.035 235), oklch(0.27 0.035 250))'
const groundColor = 'light-dark(oklch(0.8 0.045 130), oklch(0.33 0.03 160))'
const dropBandCss: CSSObject = { background: groundColor }
const skyBandCss: CSSObject = { background: skyColor }
const dropHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `${spacing.md} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'end',
	paddingTop: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'& h2': bandTitleCss,
	'& p': { fontSize: '1.12rem' },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const rideCss: CSSObject = { animation: `${ride} 2.6s linear infinite` }
const loadCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'clamp(19rem, 34vw, 32rem)',
	'& .sky': { fill: skyColor },
	'& .hills': {
		fill: 'light-dark(oklch(0.82 0.04 200), oklch(0.31 0.03 220))',
	},
	'& .ground': { fill: groundColor },
	'& .siding': {
		fill: 'light-dark(oklch(0.95 0.015 85), oklch(0.68 0.018 85))',
	},
	'& .lap': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.86 0.015 85), oklch(0.6 0.018 85))',
		strokeWidth: 2,
	},
	'& .houseRoof': { fill: 'oklch(0.47 0.025 45)' },
	'& .courseLine': {
		fill: 'none',
		stroke: 'oklch(0.37 0.025 45)',
		strokeWidth: 3,
	},
	'& .gutter': { fill: 'light-dark(oklch(0.99 0 0), oklch(0.8 0.01 240))' },
	'& .glass': { fill: 'light-dark(oklch(0.66 0.04 235), oklch(0.82 0.09 85))' },
	'& .mullion': { fill: 'none', stroke: 'oklch(0.97 0 0)', strokeWidth: 4 },
	'& .door': { fill: 'oklch(0.42 0.1 20)' },
	'& .garage': {
		fill: 'light-dark(oklch(0.99 0.005 85), oklch(0.76 0.012 85))',
	},
	'& .chimney': { fill: 'oklch(0.52 0.07 35)' },
	'& .pack': { fill: 'oklch(0.86 0.15 92)' },
	'& .pack.alt': { fill: 'oklch(0.77 0.14 85)' },
	'& .cab': { fill: 'oklch(0.5 0.15 18)' },
	'& .frame': { fill: 'oklch(0.32 0.012 250)' },
	'& .tire': { fill: 'oklch(0.22 0.008 250)' },
	'& .hub': { fill: 'oklch(0.74 0.01 250)' },
	'& .belt': { fill: 'oklch(0.4 0.012 250)' },
	'& .beltLine': {
		stroke: 'oklch(0.7 0.01 250)',
		strokeWidth: 2,
		strokeDasharray: '6 10',
	},
}
const dropsCss: CSSObject = {
	paddingBlock: `${spacing.xl} clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 2))`,
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, .7fr) minmax(0, 1.9fr)',
		gap: `${spacing.xs} ${spacing.xl}`,
		paddingBlock: spacing.lg,
		alignItems: 'baseline',
	},
	'& li + li': { borderTop: '1px solid var(--for-line)' },
	'& h3': { fontSize: '1.2rem', fontWeight: 650, lineHeight: 1.3 },
	'& .held': { color: 'light-dark(oklch(0.4 0.16 12), oklch(0.86 0.09 18))' },
	'@media (max-width: 760px)': {
		'& li': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}

const sweepCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'clamp(10rem, 20vw, 17rem)',
	'& .lawn': { fill: 'light-dark(oklch(0.8 0.008 85), oklch(0.35 0.006 85))' },
	'& .swept': {
		fill: 'light-dark(oklch(0.88 0.007 85), oklch(0.41 0.006 85))',
	},
	'& .pass': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.82 0.008 85), oklch(0.47 0.006 85))',
		strokeWidth: 3,
	},
	'& .nail': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.3 0.015 240), oklch(0.85 0.01 240))',
		strokeWidth: 2.6,
		strokeLinecap: 'round',
	},
	'& .handle': {
		fill: 'none',
		stroke: 'oklch(0.25 0.012 250)',
		strokeWidth: 9,
		strokeLinecap: 'round',
	},
	'& .magnet': { fill: 'oklch(0.52 0.18 20)' },
}
const sweepBandCss: CSSObject = { background: 'var(--for-panel)' }
const sweepCopyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	gap: `${spacing.lg} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	paddingBlock: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2)) clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'& h2': bandTitleCss,
	'& > div': { display: 'grid', gap: spacing.md, fontSize: '1.08rem' },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
