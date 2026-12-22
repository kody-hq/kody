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
	type ForPalette,
} from './kit.tsx'

/** Concrete, housewrap, and the hot pink of a mason's line. */
const palette: ForPalette = {
	accent: ['oklch(0.5 0.2 3)', 'oklch(0.79 0.14 0)'],
	paper: ['oklch(0.972 0.004 230)', 'oklch(0.205 0.012 245)'],
	panel: ['oklch(0.925 0.009 230)', 'oklch(0.255 0.015 245)'],
}

/** Carbon-copy form colors: each kind of paper keeps its own. */
const forms = {
	white: 'oklch(0.985 0.004 95)',
	canary: 'oklch(0.93 0.11 100)',
	green: 'oklch(0.89 0.075 155)',
	pink: 'oklch(0.89 0.06 5)',
	blue: 'oklch(0.89 0.045 235)',
} as const
type Form = keyof typeof forms
type Sheet = readonly [
	name: string,
	status: string,
	form: Form,
	/** Status once the build moves past this stage. */
	later?: string,
]

const stages: ReadonlyArray<{
	name: string
	said: string
	filed: string
	sheets: ReadonlyArray<Sheet>
}> = [
	{
		name: 'Footings',
		said: '“Slab’s poured. Three loads, and the tickets are on my dash.”',
		filed:
			'Your photo of the tickets gets checked against the supplier’s bill. The footing inspection is already on file, so Draw 1 goes out before the forms come off.',
		sheets: [
			['Building permit', 'posted', 'white'],
			['Footing inspection', 'passed', 'green'],
			['Concrete tickets, 3 loads', 'matched', 'blue'],
			['Draw 1', 'funded', 'white'],
		],
	},
	{
		name: 'Framing',
		said: '“She wants the pantry door slid down two feet. Reggie says $640.”',
		filed:
			'Change order 1 has a price with your markup and an extra half day on it. The owner signs from her phone while Reggie is still holding the tape.',
		sheets: [
			['Lumber invoice', 'matched', 'blue'],
			['Change order 1, pantry door', 'signed', 'canary'],
			['Lien waiver, concrete', 'signed', 'pink'],
			['Draw 2', 'funded', 'white'],
		],
	},
	{
		name: 'Rough-in',
		said: '“Plumbing passed. Electrical’s short a box in the hall bath, he’ll fix it Friday.”',
		filed:
			'One green tag filed, one correction sent to the electrician with the photo. Insulation stays off the calendar until the reinspection clears.',
		sheets: [
			['Plumbing rough inspection', 'passed', 'green'],
			['Electrical rough inspection', 'recheck Fri', 'green', 'passed'],
			['Change order 2, four can lights', 'signed', 'canary'],
			['Lien waiver, framing', 'signed', 'pink'],
		],
	},
	{
		name: 'Close-in',
		said: '“Windows are here except the stair one. It’s cracked, they’re sending another.”',
		filed:
			'The delivery slip is marked short by one and the supplier has the picture of the crack. The bill gets held to what showed up.',
		sheets: [
			['Window delivery, short 1', 'claimed', 'blue', 'replaced'],
			['Insulation inspection', 'passed', 'green'],
			['Draw 3', 'funded', 'white'],
		],
	},
	{
		name: 'Keys',
		said: '“Walked it with the owners. Paint by the stairs, sticky slider, missing towel bar.”',
		filed:
			'Each punch item goes to the sub who did the work, with your photo. The list closes itself as they send back pictures, and the last draw goes out behind it.',
		sheets: [
			['Punch list, 31 items', 'closed', 'canary'],
			['Final lien waivers, 14 subs', 'signed', 'pink'],
			['Certificate of occupancy', 'issued', 'green'],
			['Final draw', 'sent', 'white'],
		],
	},
]

type Opening = { x: number; w: number; top: number; sill: number }
const lowerOpenings: ReadonlyArray<Opening> = [
	{ x: 200, w: 90, top: 336, sill: 390 },
	{ x: 350, w: 60, top: 336, sill: 420 },
	{ x: 470, w: 90, top: 336, sill: 390 },
]
const upperOpenings: ReadonlyArray<Opening> = [
	{ x: 200, w: 90, top: 206, sill: 256 },
	{ x: 335, w: 90, top: 206, sill: 256 },
	{ x: 470, w: 90, top: 206, sill: 256 },
]
const windows = [...upperOpenings, lowerOpenings[0], lowerOpenings[2]].filter(
	(opening) => opening !== undefined,
)

/** One framed wall: plates, studs, and doubled lumber around each opening. */
function StudWall(props: {
	top: number
	bottom: number
	openings: ReadonlyArray<Opening>
}) {
	const { top, bottom, openings } = props
	const studTop = top + 8
	const studBottom = bottom - 8
	return (
		<g className="lumber">
			<rect x="140" y={top} width="480" height="8" />
			<rect x="140" y={studBottom} width="480" height="8" />
			{Array.from({ length: 17 }, (_, i) => {
				const x = i === 16 ? 613 : 140 + i * 30
				const hole = openings.find((o) => x + 7 > o.x && x < o.x + o.w)
				if (!hole) {
					return (
						<rect
							key={x}
							x={x}
							y={studTop}
							width="7"
							height={studBottom - studTop}
						/>
					)
				}
				return (
					<g key={x}>
						<rect
							x={x}
							y={studTop}
							width="7"
							height={hole.top - 12 - studTop}
						/>
						{hole.sill < studBottom ? (
							<rect
								x={x}
								y={hole.sill + 6}
								width="7"
								height={studBottom - hole.sill - 6}
							/>
						) : null}
					</g>
				)
			})}
			{openings.map((o) => (
				<g key={o.x}>
					<rect
						x={o.x - 7}
						y={studTop}
						width="7"
						height={studBottom - studTop}
					/>
					<rect
						x={o.x + o.w}
						y={studTop}
						width="7"
						height={studBottom - studTop}
					/>
					<rect
						x={o.x}
						y={o.top - 12}
						width={o.w}
						height="12"
						className="header"
					/>
					{o.sill < studBottom ? (
						<rect x={o.x} y={o.sill} width={o.w} height="6" />
					) : null}
				</g>
			))}
		</g>
	)
}

/** Half-lap siding, clipped to a wall or gable. */
const laps = Array.from({ length: 34 }, (_, i) => 60 + i * 11)

function HouseSection(props: { stage: number }) {
	const { stage } = props
	const finished = stage === 4
	return (
		<svg
			viewBox="0 0 760 540"
			role="img"
			aria-label={`A two-story house drawn in section at the ${stages[stage]?.name.toLowerCase()} stage`}
			css={houseCss}
		>
			<defs>
				<clipPath id="gc-gable">
					<path d="M140 178 380 50 620 178Z" />
				</clipPath>
				<clipPath id="gc-front">
					<path d="M140 428V178L380 50 620 178V428Z" />
				</clipPath>
				<clipPath id="gc-wrap">
					<path d="M140 428V178L380 50 430 77 418 130 436 178 420 236 438 290 416 344 434 392 422 428Z" />
				</clipPath>
			</defs>

			{/* The site */}
			<path d="M0 440H760" className="grade" />
			{finished ? (
				<g css={riseCss}>
					<path d="M62 440V330" className="trunk" />
					<path
						d="M62 262C92 262 104 290 98 312 112 336 92 366 62 364 32 366 12 336 26 312 20 290 32 262 62 262Z"
						className="leaf"
					/>
				</g>
			) : (
				<g className="john">
					<path d="M34 352 40 338H90L96 352Z" className="john-roof" />
					<rect x="37" y="352" width="56" height="84" className="john-body" />
					<rect x="46" y="364" width="38" height="72" className="john-door" />
					<path d="M52 372H78M52 377H78" className="john-vent" />
					<circle cx="77" cy="402" r="3" className="john-roof" />
					<rect x="33" y="435" width="64" height="5" className="john-roof" />
				</g>
			)}
			{finished ? null : (
				<g>
					<rect x="690" y="362" width="6" height="78" className="post" />
					<rect x="668" y="352" width="50" height="38" className="card" />
					<path
						d="M675 361H710M675 368H703M675 375H707"
						className="card-line"
					/>
				</g>
			)}

			{!finished && stage > 0 ? (
				<g stroke="var(--for-accent)" fill="none" strokeWidth="2">
					<path d="M140 33V14M620 33V14M140 23H620M133 30L147 16M613 30L627 16" />
					<path
						d="M140 37V156M620 37V156"
						opacity=".45"
						strokeDasharray="5 6"
					/>
				</g>
			) : null}
			{/* Footings and slab */}
			<g css={riseCss} className="concrete">
				{[118, 340, 562].map((x) => (
					<g key={x}>
						<path
							d={`M${x + 24} 440H${x + 56}V490H${x + 80}V514H${x}V490H${x + 24}Z`}
						/>
						<circle cx={x + 16} cy="503" r="3" className="bar" />
						<circle cx={x + 40} cy="503" r="3" className="bar" />
						<circle cx={x + 64} cy="503" r="3" className="bar" />
					</g>
				))}
				<rect x="140" y="428" width="480" height="13" />
			</g>

			{stage === 0 ? (
				<path
					d="M140 428V178M620 428V178M112 193 380 50 648 193M140 306H620"
					className="ghost"
				/>
			) : null}
			{stage === 0 ? (
				<g css={riseCss}>
					<path d="M126 440V404M634 440V404M380 440V404" className="stake" />
					<path d="M126 411H634" className="line" />
				</g>
			) : null}

			{stage >= 1 && !finished ? (
				<g css={riseCss}>
					<StudWall top={306} bottom={428} openings={lowerOpenings} />
					<g className="lumber">
						<rect x="140" y="288" width="480" height="18" className="joist" />
						{Array.from({ length: 17 }, (_, i) => (
							<rect
								key={i}
								x={i === 16 ? 612 : 140 + i * 30}
								y="288"
								width="8"
								height="18"
								className="header"
							/>
						))}
					</g>
					<StudWall top={178} bottom={288} openings={upperOpenings} />
					<g className="lumber">
						<rect x="374" y="62" width="12" height="116" />
						<path d="M250 118H510V126H250Z" />
						{[200, 260, 320, 434, 494, 554].map((x) => (
							<rect
								key={x}
								x={x}
								y={62 + Math.abs(380 - x - 3) * 0.533}
								width="7"
								height={116 - Math.abs(380 - x - 3) * 0.533}
							/>
						))}
						<path
							d="M112 193 380 50 648 193V207L380 64 112 207Z"
							className="header"
						/>
					</g>
				</g>
			) : null}

			{stage === 2 || stage === 3 ? (
				<g css={riseCss} className="rough">
					<path d="M455 428V66" className="drain" />
					<path d="M455 270H590V256M455 412H590V396" className="drain thin" />
					<path d="M437 428V240H584M437 372H584" className="cold" />
					<path d="M445 428V248H576M445 380H576" className="hot" />
					<rect x="153" y="336" width="28" height="48" className="panel" />
					<path
						d="M167 336V297H320V232M320 297V360M167 297V190H440"
						className="wire"
					/>
					<rect x="314" y="226" width="13" height="16" className="box" />
					<rect x="314" y="354" width="13" height="16" className="box" />
					<rect x="434" y="183" width="13" height="14" className="box" />
				</g>
			) : null}

			{stage === 3 ? (
				<g css={riseCss}>
					{[
						[440, 316, 24, 102],
						[567, 316, 40, 102],
						[440, 188, 24, 90],
						[567, 188, 40, 90],
						[477, 398, 76, 20],
						[477, 264, 76, 14],
					].map(([x, y, w, h]) => (
						<rect
							key={`${x}-${y}`}
							x={x}
							y={y}
							width={w}
							height={h}
							className="batt"
						/>
					))}
					<g clipPath="url(#gc-wrap)">
						<rect x="130" y="40" width="330" height="400" className="wrap" />
						<path
							d="M130 120H460M130 178H460M130 292H460M130 360H460"
							className="wrap-seam"
						/>
					</g>
					<path
						d="M430 77 418 130 436 178 420 236 438 290 416 344 434 392 422 428"
						className="tear"
					/>
				</g>
			) : null}

			{finished ? (
				<g css={riseCss}>
					<g clipPath="url(#gc-front)">
						<rect x="130" y="40" width="500" height="400" className="siding" />
						<path
							d={laps.map((y) => `M130 ${y}H630`).join('')}
							className="lap"
						/>
					</g>
					<g clipPath="url(#gc-gable)">
						<path d="M140 50H620V178H140Z" className="gable" />
						<path
							d={Array.from(
								{ length: 24 },
								(_, i) => `M${150 + i * 20} 50V178`,
							).join('')}
							className="lap"
						/>
					</g>
					<path
						d="M140 172H620V182H140ZM138 182H148V428H138ZM612 182H622V428H612Z"
						className="trim"
					/>
					<circle cx="380" cy="118" r="20" className="trim" />
					<circle cx="380" cy="118" r="14" className="glass" />
				</g>
			) : null}

			{stage >= 3 ? (
				<g css={riseCss}>
					{windows.map((o) => {
						const late = stage === 3 && o.x === 335
						return (
							<g key={`${o.x}-${o.top}`}>
								<rect
									x={o.x - 5}
									y={o.top - 5}
									width={o.w + 10}
									height={o.sill - o.top + 10}
									className="trim"
								/>
								<rect
									x={o.x}
									y={o.top}
									width={o.w}
									height={o.sill - o.top}
									className={late ? 'board' : finished ? 'glass lit' : 'glass'}
								/>
								{late ? (
									<path
										d={`M${o.x} ${o.top + 25}H${o.x + o.w}`}
										className="lap"
									/>
								) : (
									<path
										d={`M${o.x + o.w / 2} ${o.top}V${o.sill}M${o.x} ${o.top + 24}H${o.x + o.w}`}
										className="muntin"
									/>
								)}
							</g>
						)
					})}
				</g>
			) : null}

			{stage >= 2 ? (
				<path
					d="M106 187 380 40 654 187V200L380 54 106 200Z"
					className="roof"
					css={riseCss}
				/>
			) : null}
			{finished ? (
				<g css={riseCss}>
					<path d="M455 82V54" className="vent" />
					<rect x="345" y="331" width="70" height="97" className="trim" />
					<rect x="350" y="336" width="60" height="92" className="door" />
					<path
						d="M360 346H400V376H360ZM360 386H400V418H360Z"
						className="door-panel"
					/>
					<circle cx="403" cy="384" r="3" className="trim" />
					<path d="M326 322 380 298 434 322V331H326Z" className="roof" />
					<path
						d="M332 331H339V428H332ZM421 331H428V428H421Z"
						className="trim"
					/>
					<path
						d="M318 428H442V434H318ZM310 434H450V441H310Z"
						className="step"
					/>
					<path
						d="M462 441C462 414 480 410 490 420 500 402 524 404 530 420 544 408 564 416 566 441Z"
						className="leaf"
					/>
					<path
						d="M192 441C194 414 212 408 224 420 236 402 258 406 264 420 278 412 294 420 294 441Z"
						className="leaf"
					/>
				</g>
			) : null}
		</svg>
	)
}

/** The house and its paperwork, stacked to the same scale on one grade line. */
function JobSite() {
	const [stage, setStage] = useState(1)
	const current = stages[stage]
	if (!current) return null
	const shown = stages.slice(0, stage + 1)
	const count = shown.reduce((sum, item) => sum + item.sheets.length, 0)
	return (
		<div css={jobCss}>
			<div role="group" aria-label="Choose a stage of the build" css={tabsCss}>
				{stages.map((item, index) => (
					<Button
						key={item.name}
						size="sm"
						variant={index === stage ? 'primary' : 'secondary'}
						aria-pressed={index === stage}
						onClick={() => setStage(index)}
					>
						{item.name}
					</Button>
				))}
			</div>
			<div css={sceneFrameCss}>
				<div css={sceneCss}>
					<HouseSection stage={stage} />
					<div css={binderCss}>
						<ul aria-label="Paperwork so far" css={towerCss}>
							{shown.flatMap((item, stageIndex) =>
								item.sheets.map(([name, status, form, later], index) => (
									<li
										key={name}
										css={sheetCss}
										style={
											{
												background: forms[form],
												animationDelay: `${stageIndex * 0.18 + index * 0.05}s`,
												'--shift': `${((stageIndex * 5 + index * 7) % 4) * 4 - 6}px`,
											} as CSSProperties
										}
									>
										<span>{name}</span>
										<b>{stageIndex < stage && later ? later : status}</b>
									</li>
								)),
							)}
						</ul>
						<p css={countCss}>
							{count} documents so far. You typed none of them.
						</p>
					</div>
				</div>
			</div>
			<div aria-live="polite" css={saidCss}>
				<p>{current.said}</p>
				<p>{current.filed}</p>
			</div>
		</div>
	)
}

/** Plan view of the pantry wall, with the door where it was and where it went. */
function PantryPlan() {
	return (
		<svg
			viewBox="0 0 560 420"
			role="img"
			aria-label="Floor plan of a pantry wall. The door has moved two feet to the right, and the light switch is now behind it."
			css={planCss}
		>
			{/* Shelves and counter */}
			<path d="M52 52H508V92H52Z" className="fixture" />
			<path d="M52 92H92V206H52Z" className="fixture" />
			<path d="M96 72H504" className="shelf" />
			<path d="M72 96V202" className="shelf" />
			<path d="M52 340H250V384H52Z" className="fixture" />
			<circle cx="120" cy="362" r="13" className="fixture" />
			<circle cx="164" cy="362" r="13" className="fixture" />

			{/* Walls */}
			<path d="M36 36H524V52H36Z" className="wall" />
			<path d="M36 36H52V384H36ZM508 36H524V384H508Z" className="wall" />
			<path d="M52 206H270V222H52ZM400 206H508V222H400Z" className="wall" />

			{/* Where the door was */}
			<path d="M140 206H270V222H140Z" className="patched" />
			<path d="M140 222V338M140 338A116 116 0 0 0 256 222" className="was" />

			{/* Where it went */}
			<path d="M396 222V348" className="leaf" />
			<path d="M396 348A126 126 0 0 1 270 222" className="swing" />

			{/* Two feet */}
			<path d="M140 150V196M270 150V196" className="extension" />
			<path d="M140 164H270" className="dim" />
			<path d="M134 170 146 158M264 170 276 158" className="dim" />
			<text x="205" y="150" className="dim-text">
				2′-0″
			</text>

			{/* The switch that ended up behind the door */}
			<circle cx="432" cy="250" r="17" className="flag" />
			<text x="432" y="257" className="switch">
				S
			</text>
			<path d="M432 233V222" className="flag" />
		</svg>
	)
}

const ripple = [
	['Framer', 'New rough opening, $640, on Tuesday’s list'],
	[
		'Electrician',
		'The switch would land behind the door. Moved to the latch side, $85',
	],
	[
		'Cabinet shop',
		'Pantry run is 24 inches longer on the left. Hold the order one day',
	],
	[
		'Owner',
		'One page, one number: $870 with your markup, half a day added. Signed',
	],
	['Your budget', 'Contract total and the next draw already include it'],
] as const

const days = ['Th', 'F', 'M', 'Tu', 'W', 'Th', 'F', 'M', 'Tu', 'W'] as const

/** Grid columns, `[start, span]`, over a ten-day lookahead. */
const lookahead: ReadonlyArray<{
	trade: string
	was: readonly [number, number]
	now: readonly [number, number]
	told: string
}> = [
	{
		trade: 'Plumbing rough',
		was: [1, 2],
		now: [2, 2],
		told: 'Said he’s stuck on another job. Confirmed for Friday at 7, with his helper.',
	},
	{
		trade: 'Rough inspection',
		was: [3, 1],
		now: [4, 1],
		told: 'Request moved to Tuesday before the county’s cutoff.',
	},
	{
		trade: 'Insulation',
		was: [4, 2],
		now: [5, 2],
		told: 'Texted the foreman. Wednesday works, same crew.',
	},
	{
		trade: 'Drywall',
		was: [6, 4],
		now: [7, 4],
		told: 'Board delivery pushed a day so it isn’t sitting in the rain.',
	},
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="general-contractors"

				action="Build a change order tool"
				lead="“Turn my voice notes into change orders the owner can sign.” Your AI agent can build that with Kody. Want each change to show days added to the job? Just ask."
				layout="landscape"
				backdrop={{
					src: '/images/for/general-contractors.webp',
					alt: 'A yellow tape measure stretched across a rough opening in a newly framed home',
					position: '79% 86%',
				}}
			/>

			<ForSection
				tone="panel"
				title="She moved the pantry door while you were on the phone"
				lead="Moving the opening means moving a switch, too. Here’s what happens between Reggie’s quote and the day the electrician shows up."
			>
				<div css={pantryCss}>
					<PantryPlan />
					<dl css={rippleCss}>
						{ripple.map(([who, what]) => (
							<div key={who}>
								<dt>{who}</dt>
								<dd>{what}</dd>
							</div>
						))}
					</dl>
				</div>
				<p css={ruleCss}>
					Tell it once: “Nothing over $500 gets built until both owners sign.”
					From then on, that’s how your company works.
				</p>
			</ForSection>

			<ForSection title="The paper trail grows with the house">
				<JobSite />
			</ForSection>
			<ForSection
				tone="panel"
				title="The plumber isn’t coming Thursday. Drywall already knows."
				lead="One no-show used to cost you a morning of calls down the line. Now the answer to “can you do Friday?” moves every trade behind it, and they get it as a normal text from you."
			>
				<div css={boardCss}>
					<div css={[boardRowCss, boardHeadCss]} aria-hidden="true">
						<span>214 Pruitt Rd</span>
						<div css={trackCss}>
							{days.map((day, index) => (
								<span key={index} style={{ gridColumn: index + 1 }}>
									{day}
								</span>
							))}
						</div>
						<span />
					</div>
					<ul>
						{lookahead.map((row) => (
							<li key={row.trade} css={boardRowCss}>
								<h3>{row.trade}</h3>
								<div css={trackCss} aria-hidden="true">
									<i
										className="was"
										style={{ gridColumn: `${row.was[0]} / span ${row.was[1]}` }}
									/>
									<i
										className="now"
										style={{ gridColumn: `${row.now[0]} / span ${row.now[1]}` }}
									/>
								</div>
								<p>{row.told}</p>
							</li>
						))}
						<li css={boardRowCss}>
							<h3>Painter</h3>
							<div css={trackCss} aria-hidden="true">
								<i className="off" style={{ gridColumn: '1 / -1' }} />
							</div>
							<p>
								Booked for the week after. Nothing changed, so nobody bugged
								her.
							</p>
						</li>
					</ul>
				</div>
			</ForSection>

			<ForSection
				title="Friday’s draw gets built from Monday’s daily log"
				lead="Nobody wants to write a log at the end of a ten-hour day, and the bank won’t release money without the proof that’s in it. So talk for a minute on the drive home."
			>
				<div css={drawCss}>
					<div css={memoCss}>
						<h3>What you said, somewhere on Route 9</h3>
						<p>
							“Six guys today,{' '}
							<mark className="blue">
								Cobb’s crew finished the second floor and the roof’s sheathed
							</mark>
							. Lost an hour to rain after lunch.{' '}
							<mark className="green">
								Took a bunch of pictures of the straps before they get covered.
							</mark>{' '}
							<mark className="canary">
								Pantry door’s moved, that was the add.
							</mark>{' '}
							<mark className="pink">
								Still don’t have the waiver from the concrete guy
							</mark>
							, and he’s already asking about his next check.”
						</p>
					</div>
					<div css={packetCss}>
						<h3>What’s in Draw 2 on Friday</h3>
						<ul>
							<li className="blue">
								<strong>Framing goes from 60% to 100%</strong>
								<span>
									Weather, headcount and hours are on the log for that day
								</span>
							</li>
							<li className="green">
								<strong>42 photos, sorted by floor and wall</strong>
								<span>
									Straps and nailing first, since that’s what the bank’s
									inspector asks for
								</span>
							</li>
							<li className="canary">
								<strong>Change order 1, pantry door, $870</strong>
								<span>Signed copy attached and added to the contract sum</span>
							</li>
							<li className="pink">
								<strong>Concrete waiver, back by Wednesday</strong>
								<span>
									He got the form by text with a note that his check follows it
								</span>
							</li>
						</ul>
						<p>
							You look it over, hit send, and the draw goes in the lender’s own
							format.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Your framer was never going to download the app"
				lead="Builder software works when every sub logs in, and yours answer texts. Here’s what people pay for that login, and what you’d have built around the way your jobs already run."
			>
				<ForLedger
					rows={[
						{
							name: 'JobTread',
							price: '$199 per month + $20/month per internal user',
							job: 'Estimates, budgets, change orders, job costing',
							instead:
								'Budgets in your own cost codes, updated by the text that changed them.',
						},
						{
							name: 'Buildertrend',
							job: 'Schedules, client portal, selections, sub portal',
							instead:
								'Owners get a Friday note with photos and the two decisions you need from them. Subs get a text.',
						},
						{
							name: 'CompanyCam',
							price: 'Crew: $149 per month billed monthly, 3 users included',
							job: 'Time-stamped photos filed by job',
							instead:
								'Photos texted from the site, filed by room, and found when someone asks what’s behind that wall.',
						},
						{
							name: 'Raken',
							price:
								'Basic: $23 per user per month billed annually, 3 user minimum',
							job: 'Daily reports from the field',
							instead:
								'A log written from your voice memo, with the weather and the crew count filled in.',
						},
					]}
					keep={[
						'QuickBooks',
						'Google Drive',
						'Your lender’s draw portal',
						'The county permit office',
						'Your cell number',
					]}
					keepNote="Your bookkeeper still closes the month in QuickBooks and the lender still gets the draw its way. Your agent works with what they already use and carries the paper between them."
					sources={[
						{ label: 'JobTread', href: 'https://www.jobtread.com/pricing' },
						{
							label: 'Buildertrend (quote only)',
							href: 'https://buildertrend.com/pricing/',
						},
						{
							label: 'CompanyCam',
							href: 'https://www.companycam.com/pricing',
						},
						{ label: 'Raken', href: 'https://www.rakenapp.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="general-contractors"
				title="Try the last change an owner asked for"
				growth="Tell your agent who needs to know when the owner signs. That one signature could update the budget, move the drywall crew and change Friday’s draw."
				prompt="Turn my job site notes into a change order with labor, materials and days added. Show me the draft before it goes to the owner for a signature."
				requirements="Ask for the current signed scope, plan revision, rates, markup, taxes and schedule constraints. Identify the change from the original plan. Show additions and credits, revised total, dependencies and proposed finish date. Keep the old contract intact."
				testCase="Try moving a pantry door after framing. Include rework, credit unused materials and flag any unconfirmed subcontractor cost. A repeated note must update the draft without creating another charge or authorizing work."
			/>
		</ForPage>
	)
}

const rise = keyframes({
	from: { opacity: 0, transform: 'translateY(-16px)' },
})
const riseCss: CSSObject = {
	animation: `${rise} .55s cubic-bezier(.2, .8, .3, 1) backwards`,
}
const land = keyframes({
	from: {
		opacity: 0,
		transform: 'translate(var(--shift), -46px) rotate(-3deg)',
	},
	'76%': { opacity: 1, transform: 'translate(var(--shift), 2px)' },
})

const stacked = '@media (max-width: 900px)'
const soil = 'light-dark(oklch(0.84 0.025 75), oklch(0.29 0.022 70))'
const jobCss: CSSObject = { display: 'grid', gap: spacing.lg }
const tabsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const sceneFrameCss: CSSObject = {
	containerType: 'inline-size',
	borderRadius: '.4rem',
	overflow: 'hidden',
	'--grid-line': 'light-dark(rgb(27 70 104 / .095),rgb(125 188 245 / .11))',
	background:
		'linear-gradient(90deg,var(--grid-line) 1px,transparent 1px) center / 24px 24px,linear-gradient(0deg,var(--grid-line) 1px,transparent 1px) center / 24px 24px,light-dark(#e4edf3,#10273a)',
}
// The drawing is 760 wide with grade 100 above its bottom edge, so soil and
// paper line up with it at any width.
const sceneCss: CSSObject = {
	'--house': '66cqw',
	'--below': 'calc(var(--house) * 100 / 760)',
	display: 'grid',
	gridTemplateColumns: 'var(--house) minmax(0, 1fr)',
	alignItems: 'end',
	background: `linear-gradient(${soil}, ${soil}) bottom / 100% var(--below) no-repeat`,
	[stacked]: {
		'--house': '100cqw',
		gridTemplateColumns: 'minmax(0, 1fr)',
		background: `linear-gradient(transparent calc(100cqw * 440 / 760), ${soil} 0)`,
	},
}
const houseCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& .grade': {
		stroke: 'light-dark(oklch(0.5 0.04 70), oklch(0.6 0.03 70))',
		strokeWidth: 3,
	},
	'& .concrete': {
		fill: 'light-dark(oklch(0.68 0.008 240), oklch(0.62 0.01 240))',
	},
	'& .bar': { fill: 'oklch(0.42 0.06 45)' },
	'& .ghost': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.68 0.015 240), oklch(0.5 0.015 240))',
		strokeWidth: 1.5,
		strokeDasharray: '7 6',
	},
	'& .stake': { stroke: 'oklch(0.7 0.08 75)', strokeWidth: 6 },
	'& .line': { stroke: 'oklch(0.65 0.25 0)', strokeWidth: 2 },
	'& .lumber': {
		fill: 'oklch(0.83 0.075 80)',
		stroke: 'rgb(80 43 17 / .35)',
		strokeWidth: 1,
	},
	'& .header': { fill: 'oklch(0.73 0.09 72)' },
	'& .joist': { fill: 'oklch(0.88 0.05 82)' },
	'& .post': { fill: 'oklch(0.7 0.08 75)' },
	'& .card': { fill: forms.canary, stroke: 'oklch(0.45 0.04 80)' },
	'& .card-line': { stroke: 'oklch(0.45 0.04 80)', strokeWidth: 2 },
	'& .john-body': { fill: 'oklch(0.55 0.1 245)' },
	'& .john-door': { fill: 'oklch(0.63 0.09 243)' },
	'& .john-roof': {
		fill: 'oklch(0.92 0.01 240)',
		stroke: 'oklch(0.6 0.03 240)',
	},
	'& .john-vent': { stroke: 'oklch(0.42 0.08 245)', strokeWidth: 2 },
	'& .rough': { fill: 'none', strokeLinejoin: 'round' },
	'& .drain': { stroke: 'oklch(0.38 0.012 250)', strokeWidth: 10 },
	'& .thin': { strokeWidth: 6 },
	'& .cold': { stroke: 'oklch(0.55 0.17 250)', strokeWidth: 3.5 },
	'& .hot': { stroke: 'oklch(0.58 0.21 27)', strokeWidth: 3.5 },
	'& .wire': { stroke: 'oklch(0.86 0.17 95)', strokeWidth: 3.5 },
	'& .panel': { fill: 'oklch(0.52 0.012 250)' },
	'& .box': { fill: 'oklch(0.5 0.15 255)' },
	'& .batt': { fill: 'oklch(0.82 0.11 0)' },
	'& .wrap': { fill: 'oklch(0.97 0.006 230)' },
	'& .wrap-seam': { stroke: 'oklch(0.76 0.03 235)', strokeWidth: 2 },
	'& .tear': { fill: 'none', stroke: 'oklch(0.7 0.02 235)', strokeWidth: 2 },
	'& .siding': { fill: 'oklch(0.52 0.055 215)' },
	'& .gable': { fill: 'oklch(0.58 0.05 215)' },
	'& .lap': { stroke: 'oklch(0.3 0.04 220 / .4)', strokeWidth: 1.5 },
	'& .trim': { fill: 'oklch(0.96 0.006 95)', stroke: 'oklch(0.72 0.01 95)' },
	'& .glass': { fill: 'oklch(0.7 0.045 230)' },
	'& .lit': { fill: 'oklch(0.89 0.09 88)' },
	'& .muntin': { stroke: 'oklch(0.96 0.006 95)', strokeWidth: 3 },
	'& .board': { fill: 'oklch(0.76 0.075 75)' },
	'& .roof': {
		fill: 'light-dark(oklch(0.33 0.015 250), oklch(0.46 0.018 250))',
	},
	'& .vent': { stroke: 'oklch(0.6 0.01 250)', strokeWidth: 9 },
	'& .door': { fill: 'oklch(0.55 0.19 5)' },
	'& .door-panel': {
		fill: 'none',
		stroke: 'oklch(0.4 0.15 5)',
		strokeWidth: 2,
	},
	'& .step': { fill: 'oklch(0.76 0.008 240)' },
	'& .trunk': { stroke: 'oklch(0.45 0.05 55)', strokeWidth: 9 },
	'& .leaf': { fill: 'oklch(0.55 0.09 145)' },
}
const binderCss: CSSObject = {
	display: 'grid',
	paddingInline: `${spacing.sm} ${spacing.lg}`,
	[stacked]: {
		paddingInline: spacing.md,
		paddingBottom: spacing.md,
	},
}
const towerCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column-reverse',
	[stacked]: { flexDirection: 'column' },
}
const sheetCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	gap: spacing.md,
	height: '1.34rem',
	paddingInline: spacing.sm,
	fontSize: '.84rem',
	lineHeight: '1.34rem',
	whiteSpace: 'nowrap',
	color: 'oklch(0.26 0.02 250)',
	boxShadow:
		'inset 0 -1px oklch(0.3 0.02 250 / .28), 0 1px 2px oklch(0.2 0.02 250 / .12)',
	transform: 'translateX(var(--shift))',
	animation: `${land} .5s cubic-bezier(.3, .9, .4, 1) backwards`,
	'& span': { overflow: 'hidden', textOverflow: 'ellipsis' },
	'& b': { fontWeight: 650 },
}
const countCss: CSSObject = {
	display: 'grid',
	alignContent: 'center',
	height: 'var(--below)',
	fontSize: '.95rem',
	lineHeight: 1.35,
	fontWeight: 600,
	[stacked]: { height: 'auto', paddingTop: spacing.md },
}
const saidCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)',
	gap: `${spacing.md} ${spacing['2xl']}`,
	minHeight: '6rem',
	'& p:first-of-type': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.35rem',
		fontWeight: 600,
		lineHeight: 1.3,
	},
	'& p + p': { color: colors.textMuted },
	[stacked]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const pantryCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.05fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	[stacked]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const planCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	fill: 'none',
	'& .wall': { fill: colors.text },
	'& .fixture': { stroke: colors.textMuted, strokeWidth: 1.5 },
	'& .shelf': {
		stroke: colors.textMuted,
		strokeWidth: 1.5,
		strokeDasharray: '4 5',
	},
	'& .patched': { fill: 'var(--for-accent)' },
	'& .was': {
		stroke: colors.textMuted,
		strokeWidth: 2,
		strokeDasharray: '7 6',
	},
	'& .leaf': { stroke: 'var(--for-accent)', strokeWidth: 7 },
	'& .swing': { stroke: 'var(--for-accent)', strokeWidth: 2 },
	'& .extension': { stroke: 'var(--for-accent)', strokeWidth: 1.5 },
	'& .dim': { stroke: 'var(--for-accent)', strokeWidth: 2.5 },
	'& .dim-text': {
		fill: 'var(--for-accent)',
		fontSize: '26px',
		fontWeight: 700,
		textAnchor: 'middle',
	},
	'& .flag': { stroke: colors.text, strokeWidth: 2 },
	'& .switch': {
		fill: colors.text,
		fontSize: '20px',
		fontWeight: 700,
		textAnchor: 'middle',
	},
}
const rippleCss: CSSObject = {
	display: 'grid',
	'& > div': {
		display: 'grid',
		gridTemplateColumns: '8rem minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.md}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
		'@media (max-width: 480px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': { fontWeight: 700 },
}
const ruleCss: CSSObject = {
	maxWidth: '46rem',
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.25rem, 2.2vw, 1.6rem)',
	fontWeight: 600,
	lineHeight: 1.3,
}

const boardCss: CSSObject = { display: 'grid' }
const boardRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '10rem minmax(0, 1.5fr) minmax(0, 1fr)',
	gap: `${spacing.sm} ${spacing.xl}`,
	alignItems: 'center',
	paddingBlock: spacing.md,
	borderTop: '1px solid var(--for-line)',
	'& h3': { fontSize: '1.15rem', fontWeight: 650 },
	'& p': { color: colors.textMuted, fontSize: '.98rem' },
	[stacked]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const boardHeadCss: CSSObject = {
	borderTop: 0,
	fontSize: '.9rem',
	fontWeight: 600,
	color: colors.textMuted,
}
const trackCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(10, minmax(0, 1fr))',
	'& span': { textAlign: 'center' },
	'& i': { height: '2.6rem', gridRow: 1, boxSizing: 'border-box' },
	'& .was': {
		border: `2px dashed ${colors.textMuted}`,
		transform: 'translateY(-.35rem)',
	},
	'& .now': {
		background: 'var(--for-accent)',
		transform: 'translateY(.35rem)',
	},
	'& .off': {
		height: 0,
		borderTop: '2px dotted var(--for-line)',
	},
}

const ink = 'oklch(0.24 0.02 250)'
const formFills: CSSObject = {
	'& .blue': { background: forms.blue, color: ink },
	'& .green': { background: forms.green, color: ink },
	'& .canary': { background: forms.canary, color: ink },
	'& .pink': { background: forms.pink, color: ink },
}
const drawCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'& h3': { fontSize: '1.1rem', fontWeight: 650 },
	[stacked]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const memoCss: CSSObject = {
	...formFills,
	display: 'grid',
	gap: spacing.md,
	'& p': {
		fontSize: 'clamp(1.3rem, 2.3vw, 1.75rem)',
		lineHeight: 1.6,
	},
	'& mark': {
		paddingInline: spacing.xs,
		boxDecorationBreak: 'clone',
		WebkitBoxDecorationBreak: 'clone',
	},
}
const packetCss: CSSObject = {
	...formFills,
	display: 'grid',
	gap: spacing.md,
	'& li': {
		display: 'grid',
		padding: `${spacing.md} ${spacing.lg}`,
		lineHeight: 1.45,
	},
	'& li + li': { boxShadow: `inset 0 1px oklch(0.3 0.02 250 / .25)` },
	'& strong': { fontSize: '1.08rem', fontWeight: 700 },
	'& > p': { color: colors.textMuted },
}
