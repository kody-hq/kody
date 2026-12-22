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
	accent: ['oklch(0.52 0.2 26)', 'oklch(0.77 0.14 28)'],
	paper: ['oklch(0.955 0.005 200)', 'oklch(0.185 0.018 190)'],
	panel: ['oklch(0.915 0.026 305)', 'oklch(0.235 0.024 190)'],
}

/** Printed ink. These stay the same in both themes, as ink does. */
const ink = {
	sheet: 'light-dark(oklch(.992 .002 200), oklch(.956 .006 200))',
	spruce: 'oklch(0.31 0.06 185)',
	lilac: 'oklch(0.86 0.062 305)',
	citron: 'oklch(0.91 0.18 108)',
	mist: 'oklch(0.94 0.03 200)',
	red: 'oklch(0.53 0.215 26)',
	blue: 'oklch(0.47 0.19 262)',
	green: 'oklch(0.48 0.12 152)',
} as const

type Mood = {
	sky: string
	sun: string
	water: string
	type: string
	glint: string
}
const moods = {
	base: {
		sky: ink.lilac,
		sun: ink.citron,
		water: ink.spruce,
		type: ink.spruce,
		glint: ink.mist,
	},
	loud: {
		sky: 'oklch(0.7 0.2 38)',
		sun: 'oklch(0.94 0.17 104)',
		water: 'oklch(0.36 0.17 285)',
		type: 'oklch(0.25 0.11 285)',
		glint: 'oklch(0.95 0.05 90)',
	},
	calm: {
		sky: 'oklch(0.88 0.045 232)',
		sun: 'oklch(0.94 0.095 98)',
		water: 'oklch(0.45 0.075 218)',
		type: 'oklch(0.34 0.075 228)',
		glint: 'oklch(0.96 0.015 210)',
	},
	/** One screen, one pull, natural canvas. */
	tote: {
		sky: 'transparent',
		sun: ink.spruce,
		water: ink.spruce,
		type: ink.spruce,
		glint: 'oklch(0.93 0.025 90)',
	},
} satisfies Record<string, Mood>

type ArtProps = {
	mood?: keyof typeof moods
	w: number
	h: number
	/** Horizon height. */
	horizon: number
	sun: readonly [x: number, radius: number]
	/** Baseline of each title line, then its size. */
	title: { size: number; lines: ReadonlyArray<readonly [number, number]> }
	swimmer: readonly [x: number, y: number, scale: number]
	logo?: readonly [x: number, y: number, scale: number]
	gates?: string
	label?: string
	x?: number
	y?: number
	width?: number
	height?: number
}

/** The poster, recomposed for whatever shape it has to fill. */
function Art(props: ArtProps) {
	const mood = moods[props.mood ?? 'base']
	const { w, h, horizon } = props
	const [sunX, sunR] = props.sun
	const depth = h - horizon
	return (
		<svg
			viewBox={`0 0 ${w} ${h}`}
			x={props.x}
			y={props.y}
			width={props.width}
			height={props.height}
			role={props.label ? 'img' : undefined}
			aria-label={props.label}
			aria-hidden={props.label ? undefined : true}
			css={artCss}
		>
			<rect width={w} height={h} fill={mood.sky} />
			<path
				d={`M${sunX - sunR} ${horizon}A${sunR} ${sunR} 0 0 1 ${sunX + sunR} ${horizon}Z`}
				fill={mood.sun}
			/>
			<rect y={horizon} width={w} height={depth} fill={mood.water} />
			{/* Lane ropes run back to the sun. */}
			{[-2.6, -1.25, 1.25, 2.6].map((lane) => (
				<path
					key={lane}
					d={`M${sunX + lane * 14} ${horizon + 5}L${sunX + lane * depth} ${h + 8}`}
					stroke={mood.glint}
					strokeWidth="3.2"
					strokeLinecap="round"
					strokeDasharray="0 9"
					opacity=".6"
				/>
			))}
			{[0.94, 0.72, 0.8, 0.5, 0.56, 0.3, 0.18].map((size, i) => {
				const half = sunR * size
				const y = horizon + depth * (0.07 + i * 0.105)
				const x = sunX + (i % 2 ? 7 : -5)
				return (
					<path
						key={i}
						d={`M${x - half} ${y}q${half / 4} -5 ${half / 2} 0t${half / 2} 0t${half / 2} 0t${half / 2} 0`}
						stroke={props.mood === 'tote' ? mood.glint : mood.sun}
						strokeWidth="5.5"
						strokeLinecap="round"
						fill="none"
					/>
				)
			})}
			<g
				transform={`translate(${props.swimmer[0]} ${props.swimmer[1]}) scale(${props.swimmer[2]})`}
			>
				<path d="M-92 9C-70-3-44-6-20 0L-16 16H-92Z" fill={mood.sky} />
				<circle
					cx="5"
					cy="1"
					r="16"
					fill={props.mood === 'tote' ? mood.glint : 'oklch(0.7 0.19 36)'}
				/>
				<path
					d="M-27 8L-13-18Q-7-29 3-23L39 1"
					stroke={props.mood === 'tote' ? mood.glint : 'oklch(0.52 0.08 48)'}
					strokeWidth="11"
					strokeLinecap="round"
					strokeLinejoin="round"
					fill="none"
				/>
				<path
					d="M-104 8q13-7 26 0t26 0t26 0t26 0t26 0t26 0V30H-104Z"
					fill={mood.water}
				/>
				<path
					d="M-104 8q13-7 26 0t26 0t26 0t26 0t26 0t26 0M-74 20q11-6 22 0t22 0t22 0"
					stroke={mood.glint}
					strokeWidth="3.4"
					strokeLinecap="round"
					fill="none"
				/>
			</g>
			<g
				fill={mood.type}
				style={{
					fontSize: `${props.title.size}px`,
					fontWeight: 800,
					letterSpacing: '-.04em',
				}}
			>
				{props.title.lines.length === 1 ? (
					<text x={props.title.lines[0]?.[0]} y={props.title.lines[0]?.[1]}>
						First light
					</text>
				) : (
					props.title.lines.map(([x, y], i) => (
						<text key={y} x={x} y={y}>
							{i ? 'light' : 'First'}
						</text>
					))
				)}
			</g>
			{props.gates ? (
				<g fill={mood.glint} style={{ fontSize: '19px', fontWeight: 600 }}>
					<text x="26" y={h - 50}>
						Sunrise swims
					</text>
					<text x="26" y={h - 26}>
						Gates open {props.gates}
					</text>
				</g>
			) : null}
			{props.logo ? (
				<g
					css={logoCss}
					style={{
						transform: `translate(${props.logo[0]}px, ${props.logo[1]}px) scale(${props.logo[2]})`,
					}}
				>
					<circle cx="-20" cy="-19" r="12" fill={mood.glint} />
					<path
						d="M-29-17q4.500-5 9 0t9 0M-27-11q3.500-4 7 0t7 0"
						stroke={mood.water}
						strokeWidth="2.6"
						strokeLinecap="round"
						fill="none"
					/>
					<text
						x="-2"
						fill={mood.glint}
						style={{ fontSize: '16px', fontWeight: 700 }}
					>
						<tspan x="-2" dy="-21">
							Penmar
						</tspan>
						<tspan x="-2" dy="15">
							Lido
						</tspan>
					</text>
				</g>
			) : null}
		</svg>
	)
}

const poster = {
	w: 420,
	h: 594,
	horizon: 396,
	sun: [262, 118],
	title: {
		size: 168,
		lines: [
			[17, 144],
			[17, 273],
		],
	},
	swimmer: [150, 478, 0.92],
} as const

/** A loose circle that overshoots its own start, the way a hand draws one. */
function loop(cx: number, cy: number, rx: number, ry: number) {
	const p = (x: number, y: number) =>
		`${Math.round(cx + rx * x)} ${Math.round(cy + ry * y)}`
	return `M${p(-0.7, -0.75)}C${p(-0.1, -1.25)} ${p(1.15, -0.95)} ${p(1, 0.05)}C${p(0.9, 1.1)} ${p(-0.5, 1.25)} ${p(-0.95, 0.35)}C${p(-1.25, -0.4)} ${p(-0.4, -1.1)} ${p(0.35, -1.05)}`
}

type Pen = 'red' | 'blue' | 'green'

function Tape(props: {
	pen: Pen | 'done'
	children: ReactNode
	at?: readonly [left: number, top: number]
	tilt?: number
	order?: number
}) {
	return (
		<span
			css={[tapeCss, props.at ? tapeAtCss : undefined]}
			style={{
				color: props.pen === 'done' ? ink.mist : ink[props.pen],
				backgroundColor: props.pen === 'done' ? ink.spruce : ink.sheet,
				rotate: `${props.tilt ?? 0}deg`,
				left: props.at ? `${props.at[0]}%` : undefined,
				top: props.at ? `${props.at[1]}%` : undefined,
				animationDelay:
					props.pen === 'done'
						? undefined
						: `${0.35 + (props.order ?? 0) * 0.22}s`,
			}}
		>
			{props.children}
		</span>
	)
}

const marks: ReadonlyArray<readonly [Pen, string]> = [
	['red', loop(458, 646, 73, 34)],
	['blue', loop(459, 646, 85, 43)],
	['green', loop(457, 647, 62, 27)],
	['green', 'M136 677C170 672 230 681 292 675M150 685C190 680 240 688 280 683'],
	['red', 'M262 412C300 404 336 418 352 448M352 448L334 442M352 448L354 429'],
	[
		'blue',
		'M530 398C500 382 480 412 456 396S420 412 410 424M410 424L416 407M410 424L428 421',
	],
]

function Proof() {
	const [sorted, setSorted] = useState(false)
	return (
		<figure css={proofCss} data-sorted={sorted}>
			<div className="proof-sheet" css={sheetCss}>
				<svg
					viewBox="0 0 640 790"
					role="img"
					aria-label="A printer’s proof of a poster called First light, for Penmar Lido: a yellow sun rising over a dark green pool with one swimmer, covered in comments from three people"
				>
					<rect width="640" height="790" fill={ink.sheet} />
					<Art
						{...poster}
						x={110}
						y={88}
						width={420}
						height={594}
						gates={sorted ? '5:30' : '6:00'}
						logo={sorted ? [328, 572, 1.058] : [334, 571, 0.92]}
					/>
					<path
						d="M110 40V74M530 40V74M110 696V730M530 696V730M62 88H96M62 682H96M544 88H578M544 682H578"
						className="crop"
					/>
					{[
						[320, 57],
						[320, 713],
						[79, 385],
						[561, 385],
					].map(([x, y]) => (
						<g
							key={`${x}-${y}`}
							transform={`translate(${x} ${y})`}
							className="crop"
						>
							<circle r="8" />
							<path d="M-14 0H14M0-14V14" />
						</g>
					))}
					{[
						ink.lilac,
						ink.citron,
						ink.spruce,
						ink.mist,
						'oklch(0.52 0.08 48)',
					].map((fill, i) => (
						<rect
							key={fill}
							x="67"
							y={424 + i * 24}
							width="24"
							height="24"
							fill={fill}
						/>
					))}
					<g className="pens">
						{marks.map(([pen, d], i) => (
							<path
								key={d}
								d={d}
								pathLength="1"
								stroke={pen === 'green' ? 'oklch(0.72 0.17 152)' : ink[pen]}
								css={drawCss}
								style={{ animationDelay: `${0.3 + i * 0.22}s` }}
							/>
						))}
					</g>
				</svg>
				<div css={notesCss} className="raw">
					<Tape pen="green" at={[3, 3.5]} tilt={-3} order={6}>
						And a tote bag?
					</Tape>
					<Tape pen="blue" at={[62, 5]} tilt={2} order={7}>
						+ bus shelter size
					</Tape>
					<Tape pen="red" at={[13, 49.5]} tilt={-4} order={4}>
						Make it pop!!
					</Tape>
					<Tape pen="blue" at={[66, 44]} tilt={3} order={5}>
						Can it be calmer?
					</Tape>
					<Tape pen="green" at={[2, 88.5]} tilt={-2} order={3}>
						It’s 5:30, not 6
					</Tape>
					<Tape pen="red" at={[27, 94]} tilt={1.5} order={3}>
						Is 6:00 right?
					</Tape>
					<Tape pen="red" at={[62, 70.5]} tilt={2} order={0}>
						Logo bigger pls
					</Tape>
					<Tape pen="blue" at={[70, 88.5]} tilt={-2} order={1}>
						Logo up a touch
					</Tape>
					<Tape pen="green" at={[60, 94]} tilt={2} order={2}>
						LOGO!
					</Tape>
				</div>
				<div css={notesCss} className="sorted">
					<Tape pen="done" at={[59, 88.5]}>
						Logo up 15%
					</Tape>
					<Tape pen="done" at={[12, 88.5]}>
						Gates corrected
					</Tape>
					<Tape pen="done" at={[42, 55]}>
						Louder or calmer? Asked
					</Tape>
					<Tape pen="done" at={[54, 4.5]}>
						Tote and shelter, quoted
					</Tape>
				</div>
			</div>
			<figcaption css={slugCss}>
				<span>Penmar Lido, First light, A2, round three</span>
				<span role="group" aria-label="View the proof" css={toggleCss}>
					<Button
						size="sm"
						variant={sorted ? 'secondary' : 'primary'}
						aria-pressed={!sorted}
						onClick={() => setSorted(false)}
					>
						As it came back
					</Button>
					<Button
						size="sm"
						variant={sorted ? 'primary' : 'secondary'}
						aria-pressed={sorted}
						onClick={() => setSorted(true)}
					>
						Sorted
					</Button>
				</span>
			</figcaption>
		</figure>
	)
}

const findings: ReadonlyArray<{
	comments: ReadonlyArray<readonly [Pen, string, string]>
	title: string
	body: string
}> = [
	{
		comments: [
			['red', 'Logo bigger pls', 'Colette, email'],
			['blue', 'Logo up a touch', 'Alun, on the PDF'],
			['green', 'LOGO!', 'Saskia, Slack'],
		],
		title: 'Logo up 15%, once',
		body: 'Three people, one request. It lands on your list a single time, pinned to the bottom right corner, with all three names on it.',
	},
	{
		comments: [
			['green', 'It’s 5:30, not 6', 'Saskia, on the PDF'],
			['red', 'Is 6:00 right?', 'Colette, email'],
		],
		title: 'Gates open at 5:30',
		body: 'Saskia has it right, and the copy deck she sent in March agrees with her. The old time was a typo, so nobody loses a round over it.',
	},
	{
		comments: [
			['red', 'Make it pop!!', 'Colette, email'],
			['blue', 'Can it be calmer?', 'Alun, on the phone'],
		],
		title: 'A question for Colette and Alun',
		body: 'You can’t draw both, so you aren’t asked to. The two of them get one message that puts the disagreement in front of them.',
	},
	{
		comments: [
			['green', 'And a tote bag?', 'Saskia, Slack'],
			['blue', '+ bus shelter size', 'Alun, on the PDF'],
		],
		title: 'A quote for two new pieces',
		body: 'Neither is in the proposal they signed. Both are priced at your rates, in a draft, before anyone opens Illustrator.',
	},
]

const versions = [
	['first-light_v1.ai', 'Three directions'],
	['first-light_v2_tom.ai', 'Alun’s phone call'],
	['first-light_v3.ai', 'Back to one sun'],
	['first-light_v5_final.ai', 'Nobody knows where v4 went'],
	['first-light_v6_final_USE-THIS.ai', 'Not this'],
	['first-light_v7_final_FINAL.ai', 'Saskia approved this one, Thursday'],
] as const

const formats: ReadonlyArray<{
	file: string
	spec: string
	art: ArtProps | 'tote'
}> = [
	{
		file: 'a2-print.pdf',
		spec: 'CMYK, 3 mm bleed, type outlined',
		art: {
			...poster,
			mood: 'calm',
			sun: [262, 92],
			gates: '5:30',
			logo: [328, 572, 1.18],
		},
	},
	{
		file: 'story.png',
		spec: '1080 × 1920, clear of the buttons',
		art: {
			mood: 'calm',
			w: 334,
			h: 594,
			horizon: 410,
			sun: [180, 90],
			title: {
				size: 132,
				lines: [
					[15, 180],
					[15, 284],
				],
			},
			swimmer: [150, 490, 0.8],
		},
	},
	{
		file: 'square.png',
		spec: '1080 × 1080, sRGB',
		art: {
			mood: 'calm',
			w: 594,
			h: 594,
			horizon: 400,
			sun: [420, 122],
			title: {
				size: 194,
				lines: [
					[20, 166],
					[20, 316],
				],
			},
			swimmer: [205, 500, 1.1],
		},
	},
	{ file: 'tote-1col.eps', spec: 'One colour, PMS 3302', art: 'tote' },
]

const rounds = [
	['1', 'Three directions', 'They picked the sunrise.'],
	['2', 'Type and colour', 'The sun moved twice.'],
	['3', 'Logo, time, calmer', 'Saskia signs off.'],
	['4', '$650, if they want it', 'Quoted before you start.'],
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<div css={heroFitCss}>
				<ForHero
					layout="tableau"
					backdrop={{ src: '/images/for/design-studios.webp', alt: '' }}
					slug="design-studios"
					action="Build a proofing tool"
					lead="Describe a review round to your AI agent. It can build a proofing tool with Kody that groups comments by artwork. Then say “Flag conflicting edits before they reach the designer.”"
					visual={<Proof />}
				/>
			</div>

			<ForSection
				title="Nine comments came back. Two were changes."
				lead="They arrived by email, in Slack, on the PDF and in a call Alun made from his car. You used to spend the morning copying them into one list. Now the list is what shows up."
			>
				<ul css={findingsCss}>
					{findings.map((finding) => (
						<li key={finding.title}>
							<ul css={commentsCss}>
								{finding.comments.map(([pen, note, from], i) => (
									<li key={note}>
										<Tape pen={pen} tilt={i % 2 ? 1 : -1.5}>
											{note}
										</Tape>
										<span>{from}</span>
									</li>
								))}
							</ul>
							<svg viewBox="0 0 40 120" aria-hidden css={braceCss}>
								<path
									d="M5 5C27 7 17 30 18 44C19 55 25 59 35 61C24 62 18 69 19 80C20 97 25 113 6 115"
									vectorEffect="non-scaling-stroke"
								/>
							</svg>
							<div css={findingCss}>
								<h3>{finding.title}</h3>
								<p>{finding.body}</p>
							</div>
						</li>
					))}
				</ul>
			</ForSection>

			<section css={standoffCss}>
				<div css={[wrapCss, standoffWrapCss]}>
					<div css={standoffCopyCss}>
						<h2>“Make it pop” and “calmer” can’t both win</h2>
						<p>
							Usually you split the difference, and the mush in the middle is
							what gets printed. Here the two people who disagree see what
							they’re each asking for, next to the line in the brief that
							settles it.
						</p>
						<blockquote>
							<p>
								Colette, Alun, you’re pulling in opposite directions on colour,
								so here are both. The brief says this is for people who’ve never
								swum outdoors and are a bit nervous about it. We’d go with
								Alun’s. Could you two pick one by Thursday?
							</p>
							<footer>Drafted for you, in your voice. You press send.</footer>
						</blockquote>
					</div>
					<div css={pairCss}>
						<figure>
							<Art
								{...poster}
								mood="loud"
								sun={[250, 188]}
								gates="5:30"
								logo={[328, 572, 1.18]}
								label="The poster in hot orange and violet with a huge sun"
							/>
							<figcaption>Colette’s, louder</figcaption>
						</figure>
						<figure>
							<Art
								{...poster}
								mood="calm"
								sun={[262, 92]}
								gates="5:30"
								logo={[328, 572, 1.18]}
								label="The poster in pale blue with a small soft sun, the one the studio recommends"
							/>
							<figcaption css={pickedCss}>
								Alun’s, calmer
								<svg
									viewBox="0 0 160 60"
									aria-hidden
									preserveAspectRatio="none"
								>
									<path
										d={loop(80, 30, 78, 27)}
										vectorEffect="non-scaling-stroke"
									/>
								</svg>
							</figcaption>
						</figure>
					</div>
				</div>
			</section>

			<ForSection
				title="v7_final_FINAL is the last file you name by hand"
				lead="Saskia writes “love it, go!” in a thread. That gets matched to the exact file she was looking at, and the approved one goes out in every size the job needs, named the way your studio names things."
			>
				<ol css={versionsCss}>
					{versions.map(([file, note], i) => (
						<li
							key={file}
							style={{ '--step': `${i}` } as CSSProperties}
							data-approved={i === versions.length - 1}
						>
							<span>{file}</span>
							<span>{note}</span>
						</li>
					))}
				</ol>
				<ul css={formatsCss}>
					{formats.map(({ file, spec, art }) => (
						<li
							key={file}
							style={
								{
									'--ratio':
										art === 'tote' ? '0.8' : (art.w / art.h).toFixed(3),
								} as CSSProperties
							}
						>
							{art === 'tote' ? <Tote /> : <Art {...art} />}
							<h3>{file}</h3>
							<p>{spec}</p>
						</li>
					))}
					<li css={shelterCss}>
						<Art
							mood="calm"
							w={1600}
							h={400}
							horizon={262}
							sun={[1150, 150]}
							title={{ size: 236, lines: [[36, 214]] }}
							swimmer={[640, 330, 1.15]}
							logo={[1440, 374, 1.7]}
						/>
						<h3>web-header.webp</h3>
						<p>
							3200 × 800, under 200 KB, with the swimmer kept clear of the
							headline
						</p>
					</li>
				</ul>
			</ForSection>

			<ForSection
				tone="panel"
				title="Round four has a price on it"
				lead="The proposal says three rounds. Everyone forgets that by round four, including you, because bringing it up feels petty. So the count is kept for you, and the awkward paragraph is already written."
			>
				<ol css={roundsCss}>
					{rounds.map(([n, title, body]) => (
						<li key={n} data-extra={n === '4'}>
							<div css={roundMarkCss}>
								<svg viewBox="0 0 120 110" aria-hidden>
									<path d={loop(60, 55, 46, 42)} />
								</svg>
								<span>{n}</span>
							</div>
							<h3>{title}</h3>
							<p>{body}</p>
						</li>
					))}
				</ol>
				<div css={extrasCss}>
					<div css={extrasCopyCss}>
						<h3>“While you’re in there, could you just…”</h3>
						<p>
							Tote artwork is a favour until you’re separating a gradient into
							one colour on a Friday. Each “just” is checked against what they
							signed. If it’s covered, it goes on your list. If it isn’t, Saskia
							gets a number to say yes or no to, and a yes goes straight onto
							the next invoice in Xero.
						</p>
					</div>
					<dl css={changeCss}>
						<div>
							<dt>Tote, one-colour artwork</dt>
							<dd>$380</dd>
						</div>
						<div>
							<dt>Bus shelter, 1200 × 1800 mm</dt>
							<dd>$240</dd>
						</div>
						<div>
							<dt>Added to the Penmar job</dt>
							<dd>$620</dd>
						</div>
					</dl>
				</div>
			</ForSection>

			<ForSection
				title="The studio tools sitting between you and Figma"
				lead="A proofing tool your client has to learn, a portal they forget the password to, and a tracker you fill in on Fridays. Each one does a slice of the round. You can have the round itself, built your way."
			>
				<ForLedger
					rows={[
						{
							name: 'Ziflow',
							price: 'Standard: $199/mo billed annually',
							job: 'Online proofs, review stages, version compare',
							instead:
								'Clients scribble on the PDF or reply to the email. You still get one merged list per version.',
						},
						{
							name: 'MarkUp.io',
							price: 'Pro: $79/mo for 50 MarkUps a month',
							job: 'Pinned comments on websites, images and PDFs',
							instead:
								'Notes pinned to the right spot on the layout, with the duplicates merged and the arguments flagged.',
						},
						{
							name: 'ManyRequests',
							price: 'Pro: $99/mo billed monthly, 5 seats included',
							job: 'Client portal, request queue, creative proofing',
							instead:
								'A plain page per client with the current proof, the round you’re on and a button to approve it.',
						},
						{
							name: 'Bonsai',
							price: 'Premium: $29/user/mo billed annually',
							job: 'Proposals, contracts, time tracking, project budgets',
							instead:
								'Your proposal is the thing every request gets checked against, down to the number of rounds.',
						},
						{
							name: 'Air',
							job: 'Asset library, versions and client delivery',
							instead:
								'The approved file exported, named and filed in the client’s Drive folder, with the rejects archived.',
						},
					]}
					keep={[
						'Figma',
						'Adobe Creative Cloud',
						'Slack',
						'Google Drive',
						'Xero or QuickBooks',
					]}
					keepNote="You design where you design now, the files stay in your folders and the invoices stay in your books. Kody works between them, so your clients keep replying the way they always have."
					sources={[
						{ label: 'Ziflow', href: 'https://www.ziflow.com/pricing' },
						{ label: 'MarkUp.io', href: 'https://www.markup.io/pricing/' },
						{
							label: 'ManyRequests',
							href: 'https://manyrequests.com/pricing',
						},
						{ label: 'Bonsai', href: 'https://www.hellobonsai.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="design-studios"
				title="Start with the proof in your inbox"
				growth="Tell your agent what counts as approval. That same reply can unlock the print files, archive the proof and put any extra rounds on the invoice."
				prompt="Put the comments on this proof next to the artwork they refer to. Combine repeats, flag contradictions and give me one question to send the client."
				requirements="Ask for the exact proof version, approved feedback channels and final decision maker. Record the page or artboard, location, author, date and source link for each note. Keep earlier versions separate. Distinguish a request, a question and explicit approval."
				testCase="Try two people requesting the same edit, a conflicting direction and a note on an old proof. Show one combined edit with both sources, one decision for the client and a separate stale note."
			/>
		</ForPage>
	)
}

function Tote() {
	return (
		<svg viewBox="0 0 475 594" aria-hidden css={artCss}>
			<path
				d="M150 176C150 28 325 28 325 176"
				fill="none"
				stroke="oklch(0.79 0.045 85)"
				strokeWidth="21"
			/>
			<path
				d="M42 156H433L448 574Q448 586 436 586H39Q27 586 27 574Z"
				fill="oklch(0.93 0.025 90)"
			/>
			<path
				d="M41 178H434"
				stroke="oklch(0.76 0.04 85)"
				strokeWidth="2.5"
				strokeDasharray="8 6"
			/>
			<path
				d="M138 158h24v40h-24zM313 158h24v40h-24z"
				fill="oklch(0.84 0.04 87)"
			/>
			<Art
				{...poster}
				mood="tote"
				h={520}
				x={118}
				y={226}
				width={240}
				height={297}
			/>
		</svg>
	)
}

// “should be about” stays on one line beside the proof.
const heroFitCss: CSSObject = {
	'& h1': { fontSize: 'clamp(2.6rem, 5vw, 3.85rem)' },
}
const artCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'hidden',
	'& text': { fontFamily: 'var(--font-display)' },
	'& svg': { overflow: 'hidden' },
}
const logoCss: CSSObject = { transition: 'transform .5s ease' }

const draw = keyframes({
	from: { opacity: 0, strokeDasharray: 1, strokeDashoffset: 1 },
	'1%': { opacity: 1 },
	to: { opacity: 1, strokeDasharray: 1, strokeDashoffset: 0 },
})
const stick = keyframes({
	from: { opacity: 0, transform: 'scale(1.14) translateY(-6px)' },
	'70%': { opacity: 1, transform: 'scale(.985)' },
})
const drawCss: CSSObject = {
	animation: `${draw} .6s cubic-bezier(.4, 0, .3, 1) backwards`,
}

const proofCss: CSSObject = {
	'&[data-sorted="true"] .proof-sheet::before, &[data-sorted="true"] .proof-sheet::after':
		{ transform: 'rotate(0deg)' },
	display: 'grid',
	gap: spacing.md,
	'& .raw, & .sorted, & .pens': {
		transition: 'opacity .3s ease, visibility .3s',
	},
	'&[data-sorted="false"] .sorted, &[data-sorted="true"] :is(.raw, .pens)': {
		opacity: 0,
		visibility: 'hidden',
	},
}
const sheetCss: CSSObject = {
	transform: 'rotate(-2deg)',

	isolation: 'isolate',
	'&::before,&::after': {
		content: '""',
		position: 'absolute',
		inset: '0 1%',
		zIndex: -1,
		background: ink.sheet,
		boxShadow: '0 2px 9px #20180833',
		transform: 'rotate(-4deg)',
		transition: 'transform .65s cubic-bezier(.22,.7,.3,1)',
	},
	'&::after': { transform: 'rotate(3deg)' },
	position: 'relative',
	containerType: 'inline-size',
	boxShadow: '0 2px 3px rgb(0 0 0 / .1), 0 34px 60px -34px rgb(0 0 0 / .5)',
	'& > svg': {
		display: 'block',
		width: '100%',
		height: 'auto',
		filter: 'drop-shadow(0 4px 10px #20190233)',
	},
	'& .crop': {
		fill: 'none',
		stroke: 'oklch(0.35 0 0)',
		strokeWidth: 1.2,
	},
	'& .pens path': {
		fill: 'none',
		strokeWidth: 4,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
}
const notesCss: CSSObject = { position: 'absolute', inset: 0 }
const tapeCss: CSSObject = {
	display: 'inline-block',
	paddingInline: spacing.sm,
	fontFamily: 'var(--font-display)',
	fontWeight: 650,
	fontSize: '1.05rem',
	lineHeight: 1.6,
	whiteSpace: 'nowrap',
	boxShadow: '0 1px 2px rgb(0 0 0 / .16), 1px 5px 7px -4px rgb(0 0 0 / .34)',
	backgroundImage:
		'linear-gradient(105deg, rgb(0 0 0 / .04), transparent 18% 90%, rgb(0 0 0 / .045))',
}
const tapeAtCss: CSSObject = {
	position: 'absolute',
	fontSize: 'clamp(13px, 3.1cqi, 18px)',
	animation: `${stick} .32s ease-out backwards`,
	'.sorted &': { animation: 'none' },
	'[data-sorted="true"] .sorted &': {
		animation: `${stick} .35s .16s ease-out backwards`,
	},
	'@container (max-width: 420px)': { paddingInline: spacing.xs },
}
const slugCss: CSSObject = {
	'& button[aria-pressed=false]': {
		background: 'rgb(8 14 22 / .74)',
		backdropFilter: 'blur(12px)',
		color: '#fff',
		borderColor: '#ffffff63',
		'&:hover': { background: '#26333f', color: '#fff' },
	},
	padding: spacing.sm,
	background: 'rgb(10 15 19 / .72)',
	backdropFilter: 'blur(16px)',
	borderRadius: '.8rem',
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.md,
	fontSize: '.9rem',
	color: '#fff',
}
const toggleCss: CSSObject = { display: 'flex', gap: spacing.sm }

const findingsCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'& > li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) 2.5rem minmax(0, 1.35fr)',
		alignItems: 'center',
		gap: `clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	},
	'@media (max-width: 700px)': {
		'& > li': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}
const commentsCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& li': {
		display: 'flex',
		flexWrap: 'wrap',
		alignItems: 'center',
		justifyContent: 'flex-end',
		gap: `${spacing.xs} ${spacing.md}`,
		'& > :last-child': {
			order: -1,
			fontSize: '.95rem',
			color: colors.textMuted,
		},
	},
	'@media (max-width: 700px)': {
		'& li': {
			justifyContent: 'flex-start',
			'& > :last-child': { order: 0 },
		},
	},
}
const braceCss: CSSObject = {
	width: '100%',
	height: '100%',
	minHeight: '6.5rem',
	overflow: 'visible',
	fill: 'none',
	stroke: 'var(--for-accent)',
	strokeWidth: 3.5,
	strokeLinecap: 'round',
	'@media (max-width: 700px)': { display: 'none' },
}
const findingCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& h3': {
		fontSize: 'clamp(1.6rem, 3.2vw, 2.4rem)',
		fontWeight: 700,
		lineHeight: 1.08,
		letterSpacing: '-0.025em',
	},
	'& p': { maxWidth: '34rem', color: colors.textMuted },
}

const standoffCss: CSSObject = {
	background: ink.spruce,
	color: 'oklch(0.96 0.015 200)',
}
const standoffWrapCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
	alignItems: 'center',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const standoffCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& blockquote': {
		display: 'grid',
		gap: spacing.md,
		paddingTop: spacing.lg,
		borderTop: '1px solid oklch(0.96 0.015 200 / .3)',
		'& p': { fontSize: '1.12rem', color: ink.citron },
		'& footer': { fontSize: '.95rem' },
	},
}
const pairCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	'& figure': { display: 'grid', gap: spacing.lg, alignContent: 'start' },
	'& figure:last-of-type': { paddingTop: spacing['2xl'] },
	'& figcaption': { fontWeight: 600 },
}
const pickedCss: CSSObject = {
	position: 'relative',
	justifySelf: 'start',
	'& > svg': {
		position: 'absolute',
		inset: '-.6rem -1rem',
		width: 'calc(100% + 2rem)',
		height: 'calc(100% + 1.2rem)',
		overflow: 'visible',
		fill: 'none',
		stroke: 'oklch(0.68 0.22 28)',
		strokeWidth: 3.5,
		strokeLinecap: 'round',
	},
}

const versionsCss: CSSObject = {
	display: 'grid',
	'& li': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'space-between',
		gap: `0 ${spacing.lg}`,
		marginLeft: `calc(var(--step) * ${spacing.xl})`,
		padding: `${spacing.md} ${spacing.lg}`,
		background: ink.sheet,
		color: 'oklch(0.42 0.01 200)',
		boxShadow:
			'0 -1px 0 oklch(0.8 0.01 200), 0 -8px 18px -12px rgb(0 0 0 / .4)',
	},
	'& li > :first-child': {
		fontFamily: 'var(--font-display)',
		fontWeight: 650,
		fontSize: 'clamp(1rem, 2vw, 1.3rem)',
		overflowWrap: 'anywhere',
	},
	'& li:not([data-approved="true"]) > :first-child': {
		textDecoration: 'line-through',
		textDecorationThickness: '2px',
		textDecorationColor: ink.red,
	},
	'& li[data-approved="true"]': {
		background: ink.citron,
		color: ink.spruce,
		paddingBlock: spacing.lg,
	},
	'@media (max-width: 700px)': {
		'& li': { marginLeft: `calc(var(--step) * ${spacing.xs})` },
	},
}
const formatsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xl} clamp(${spacing.md}, 2.5vw, ${spacing.xl})`,
	// Growing by aspect ratio gives every piece in the row the same height.
	'& li': { flex: 'var(--ratio) 1 0', minWidth: 0 },
	'& h3': { marginTop: spacing.md, fontSize: '1.1rem', fontWeight: 650 },
	'& p': { fontSize: '.95rem', lineHeight: 1.45, color: colors.textMuted },
	'@media (max-width: 700px)': {
		'& li': { flexBasis: 'calc(50% - 1rem)', flexGrow: 0 },
	},
}
const shelterCss: CSSObject = { '&&': { flex: '1 0 100%' } }

const roundsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	gap: `${spacing.xl} ${spacing.lg}`,
	'& h3': { fontSize: '1.25rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
	'& li[data-extra="true"] :is(h3, span)': { color: 'var(--for-accent)' },
	'& li[data-extra="true"] path': {
		stroke: 'var(--for-accent)',
		strokeDasharray: '9 10',
	},
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
}
const roundMarkCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	placeItems: 'center',
	width: 'min(10rem, 100%)',
	marginBottom: spacing.md,
	marginLeft: `calc(${spacing.md} * -1)`,
	'& > *': { gridArea: '1 / 1' },
	'& svg': { width: '100%', overflow: 'visible' },
	'& path': {
		fill: 'none',
		stroke: colors.text,
		strokeWidth: 3,
		strokeLinecap: 'round',
	},
	'& span': {
		fontFamily: 'var(--font-display)',
		fontWeight: 750,
		fontSize: 'clamp(3rem, 6vw, 4.5rem)',
		lineHeight: 1,
	},
}
const extrasCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	alignItems: 'center',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing.xl} * 2))`,
	paddingTop: spacing['2xl'],
	borderTop: '1px solid var(--for-line)',
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const extrasCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.6rem', fontWeight: 650, lineHeight: 1.15 },
	'& p': { color: colors.textMuted },
}
const changeCss: CSSObject = {
	padding: `${spacing.md} ${spacing.lg}`,
	background: ink.sheet,
	color: ink.spruce,
	boxShadow: '0 1px 2px rgb(0 0 0 / .1), 0 22px 40px -28px rgb(0 0 0 / .5)',
	'& > div': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.md,
	},
	'& > div:last-child': {
		borderTop: `2px solid ${ink.spruce}`,
		fontWeight: 700,
		fontSize: '1.15rem',
	},
	'& dd': { fontVariantNumeric: 'tabular-nums' },
}
