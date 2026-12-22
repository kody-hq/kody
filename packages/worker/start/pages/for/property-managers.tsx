/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { ReactNode } from 'react'
import { Radio } from '../../components/choice-controls.tsx'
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
	accent: ['oklch(0.43 0.085 220)', 'oklch(0.82 0.09 210)'],
	paper: ['oklch(0.98 0.006 225)', 'oklch(0.185 0.022 250)'],
	panel: ['oklch(0.945 0.014 220)', 'oklch(0.235 0.028 248)'],
}

/** Night scene and hallway colors stay fixed so the drawings read in any theme. */
const ink = {
	skyLow: 'oklch(0.37 0.07 255)',
	slab: 'oklch(0.68 0.02 70)',
	lit: 'oklch(0.89 0.09 88)',
	litDeep: 'oklch(0.79 0.1 80)',
	wood: 'oklch(0.55 0.08 60)',
	woodDark: 'oklch(0.4 0.06 55)',
	cream: 'oklch(0.95 0.025 90)',
	dark: 'oklch(0.23 0.03 260)',
	coral: 'oklch(0.63 0.15 30)',
}

const handoff = keyframes({
	from: { opacity: 0.3, transform: 'translateY(5px)' },
})
const crewCss: CSSObject = {
	'& > div': { animation: `${handoff} .45s ease-out backwards` },
	'& > div:nth-child(2)': { animationDelay: '.18s' },
	'& > div:nth-child(3)': { animationDelay: '.36s' },
	'& > div:nth-child(4)': { animationDelay: '.54s' },
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	paddingBlock: spacing['2xl'],
	'@media(max-width:960px)': { gridTemplateColumns: 'repeat(2,minmax(0,1fr))' },
	'@supports (animation-timeline: view())': {
		'& > div': {
			animationTimeline: 'view()',
			animationRange: 'entry 0% cover 38%',
		},
	},

	gap: `${spacing.md} ${spacing.xl}`,
	fontSize: '.98rem',
	lineHeight: 1.5,
	'& dt': { fontWeight: 650, color: 'var(--for-accent)' },
	'@media (max-width: 480px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const handoffs = (
	<dl css={crewCss}>
		<div>
			<dt>Juno, 3B</dt>
			<dd>
				Texts a photo. Gets one back, with the shutoff valve circled. 2B
				downstairs sleeps through it, dry.
			</dd>
		</div>
		<div>
			<dt>Radu, the plumber</dt>
			<dd>
				Gets the photo, the gate code and the part he’ll need before he starts
				the van.
			</dd>
		</div>
		<div>
			<dt>Mr. Varga, the owner</dt>
			<dd>
				The fix is $285, under the $400 he lets you spend without a call. He
				reads about it over coffee.
			</dd>
		</div>
		<div>
			<dt>The ledger</dt>
			<dd>
				Radu’s bill is on 3B in AppFolio, coded to plumbing, with the before and
				after photos.
			</dd>
		</div>
	</dl>
)

/* ---------------------------------------------------------------- hallway */

const doors = [
	{
		id: '2a',
		unit: '2A',
		topic: 'Renewal',
		title: 'Ines’s lease is up March 31',
		say: '“Start renewals at 90 days. Show me anyone I’d hate to lose before the number goes out.”',
		result:
			'You see Ines on the short list: four years in, never late, once shoveled the steps herself. You pick $1,595, up $45. The offer goes out with her new lease attached, and if she’s quiet for a week she gets a nudge from your number.',
	},
	{
		id: '1b',
		unit: '1B',
		topic: 'Inspection',
		title: 'You walk it and talk',
		say: '“Tub’s chipped by the drain. Filter’s a 16 by 25 by 1 and it’s filthy. Smoke alarm’s chirping.”',
		result:
			'Each photo is filed by room beside the one from move-in day, so you can see the chip was there in 2023. The alarm battery is on tomorrow’s list, and the filter size is saved, so nobody has to drive over to read it again.',
	},
	{
		id: '3c',
		unit: '3C',
		topic: 'Late rent',
		title: 'Bram is always four days late',
		say: '“Leave Bram alone until the 5th, his check lands on the 4th. Anybody who’s never been late before, I want to call myself.”',
		result:
			'Bram pays on the 4th and never gets the canned warning. The name on your list is 1D, on time for 31 months and silent this one. You call, because that’s the call worth making.',
	},
	{
		id: '4d',
		unit: '4D',
		topic: 'Showings',
		title: '“Hi, is this still available?”',
		say: '“Tours Tuesday after five or Saturday morning, back to back, so I only drive over once.”',
		result:
			'Nine people asked. Nine got an answer, and six took a time. Each one confirms that morning or the slot goes to someone else, so you aren’t standing in an empty kitchen waiting for a no-show.',
	},
	{
		id: '3b',
		unit: '3B',
		topic: 'After the leak',
		title: 'Three days later, somebody checks',
		say: '“After any water, ask for a photo of the cabinet floor on day three. Look at the ceiling below it too.”',
		result:
			'Juno’s cabinet is dry, and so is the ceiling in 2B. The new valve is on the unit’s history with its date and part number, ready for the next plumber who asks what’s behind that door.',
	},
] as const
type DoorId = (typeof doors)[number]['id']

const doorDetails: Record<DoorId, ReactNode> = {
	'2a': (
		<g>
			<circle
				cx="72"
				cy="82"
				r="19"
				fill="none"
				stroke="oklch(0.5 0.1 150)"
				strokeWidth="10"
				strokeDasharray="7 2"
			/>
			<path d="m72 101-11 17 11-6 11 6z" fill={ink.coral} />
		</g>
	),
	'1b': (
		<g>
			<path d="M50 60h44v58H50z" fill={ink.cream} />
			<path d="M62 54h20v10H62z" fill={ink.dark} />
			<path
				d="m56 76 4 4 6-8M56 91l4 4 6-8M56 106l4 4 6-8M72 77h16M72 92h16M72 107h11"
				stroke={ink.dark}
				strokeWidth="2.5"
				fill="none"
			/>
		</g>
	),
	'3c': (
		<g transform="rotate(-7 105 140)">
			<path d="M84 118h42v29H84z" fill={ink.cream} />
			<path
				d="m84 118 21 17 21-17"
				stroke={ink.wood}
				strokeWidth="2"
				fill="none"
			/>
		</g>
	),
	'4d': (
		<g>
			<path d="M46 60h52v42H46z" fill={ink.cream} />
			<path
				d="M56 74h32M56 88h22"
				stroke={ink.coral}
				strokeWidth="6"
				strokeLinecap="round"
			/>
			<path
				d="M109 158v-9q0-7 7-7t7 7v9"
				stroke={ink.slab}
				strokeWidth="4"
				fill="none"
			/>
			<rect x="104" y="157" width="24" height="29" rx="3" fill={ink.dark} />
			<path
				d="M110 165h2M116 165h2M122 165h1M110 173h2M116 173h2M122 173h1"
				stroke={ink.cream}
				strokeWidth="3"
			/>
		</g>
	),
	'3b': (
		<g>
			<path d="M36 232h72v18H36z" fill="oklch(0.78 0.07 215)" />
			<path
				d="M48 232v18M60 232v18M84 232v18M96 232v18"
				stroke={ink.cream}
				strokeWidth="3"
			/>
		</g>
	),
}

function Door(props: { id: DoorId }) {
	return (
		<svg viewBox="0 0 144 268" aria-hidden="true">
			<path d="M4 4h136v264H4z" fill="oklch(0.9 0.02 90)" />
			<path d="M14 14h116v254H14z" fill={ink.lit} />
			<path d="M14 220h116v48H14z" fill={ink.wood} />
			<path d="M74 50h40v50H74z" fill={ink.skyLow} />
			<path d="M94 50v50M74 75h40" stroke={ink.cream} strokeWidth="4" />
			<path
				d="M80 210v-34q0-12 12-12h14q12 0 12 12v34zM70 196q0-7 7-7t7 7v8h30v-8q0-7 7-7t7 7v30H70z"
				fill="oklch(0.55 0.09 190)"
			/>
			<g className="leaf">
				<path d="M14 14h116v254H14z" fill="oklch(0.46 0.1 28)" />
				<path
					d="M30 34h84v96H30zM30 164h84v84H30z"
					fill="none"
					stroke="oklch(0.38 0.085 28)"
					strokeWidth="5"
				/>
				<circle cx="116" cy="150" r="6" fill={ink.litDeep} />
				{doorDetails[props.id]}
			</g>
		</svg>
	)
}

function Hallway() {
	return (
		<section css={hallCss}>
			<div css={[wrapCss, hallHeadCss]}>
				<h2>Knock on any door</h2>
				<p>
					You count your business in doors because every one behaves
					differently. Say how you’d handle each, in the words you’d use with a
					new assistant, and that’s how it gets handled.
				</p>
			</div>
			<fieldset css={doorsFieldCss}>
				<legend css={hiddenCss}>Choose a unit</legend>
				<div css={[wrapCss, doorsCss]}>
					{doors.map((door, index) => (
						<label key={door.id}>
							<Radio
								name="unit"
								id={`unit-${door.id}`}
								defaultChecked={index === 0}
								css={hiddenCss}
							/>
							<span className="unit">
								{door.unit}
								<span>{door.topic}</span>
							</span>
							<Door id={door.id} />
						</label>
					))}
				</div>
			</fieldset>
			<div css={floorCss}>
				<div css={wrapCss}>
					{doors.map((door) => (
						<div key={door.id} className={`story story-${door.id}`}>
							<div>
								<h3>{door.title}</h3>
								<p className="say">{door.say}</p>
							</div>
							<p>{door.result}</p>
						</div>
					))}
				</div>
			</div>
		</section>
	)
}

const hiddenCss: CSSObject = {
	position: 'absolute',
	width: 1,
	height: 1,
	padding: 0,
	overflow: 'hidden',
	clipPath: 'inset(50%)',
	whiteSpace: 'nowrap',
}
const hallText = 'oklch(0.97 0.012 200)'
const hallCss: CSSObject = {
	background: 'oklch(0.36 0.055 205)',
	color: hallText,
	paddingTop: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'& .story': { display: 'none' },
	...Object.fromEntries(
		doors.flatMap(({ id }) => [
			[`&:has(#unit-${id}:checked) .story-${id}`, { display: 'grid' }],
		]),
	),
}
const hallHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)',
	gap: `${spacing.md} ${spacing['2xl']}`,
	alignItems: 'end',
	'& h2': {
		fontSize: 'clamp(2.2rem, 5vw, 3.8rem)',
		fontWeight: 700,
		lineHeight: 1,
		letterSpacing: '-0.035em',
	},
	'& p': { fontSize: '1.12rem' },
	'@media (max-width: 800px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const doorsFieldCss: CSSObject = {
	position: 'relative',
	minWidth: 0,
	margin: 0,
	padding: 0,
	border: 0,
	marginTop: spacing['2xl'],
	// Wainscot along the hallway, behind the doors.
	background:
		'linear-gradient(transparent 58%, oklch(0.62 0.045 205) 58%, oklch(0.62 0.045 205) 59.5%, oklch(0.31 0.05 205) 59.5%)',
}
const doorsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
	gap: `clamp(${spacing.sm}, 5vw, calc(${spacing['2xl']} * 1.4))`,
	'& label': {
		position: 'relative',
		display: 'grid',
		gap: spacing.sm,
		cursor: 'pointer',
	},
	'& svg': { display: 'block', width: '100%', height: 'auto' },
	'& .unit': {
		display: 'grid',
		justifyItems: 'center',
		fontFamily: 'var(--font-display)',
		fontWeight: 700,
		fontSize: '1.3rem',
		lineHeight: 1.3,
		textAlign: 'center',
		'& span': {
			fontFamily: 'inherit',
			fontSize: '1rem',
			fontWeight: 550,
			'@media (max-width: 700px)': { display: 'none' },
		},
	},
	'& .leaf': {
		transformOrigin: '14px 141px',
		transition: 'transform .45s cubic-bezier(.3, 0, .1, 1)',
	},
	'& label:hover .leaf': { transform: 'scaleX(.92) skewY(1deg)' },
	'& input:checked ~ svg .leaf': { transform: 'scaleX(.34) skewY(9deg)' },
	'& input:checked ~ .unit': {
		textDecoration: 'underline',
		textDecorationThickness: 3,
		textUnderlineOffset: '.25em',
	},
	'& input:focus-visible ~ svg': {
		outline: `3px solid ${hallText}`,
		outlineOffset: 4,
	},
}
const floorCss: CSSObject = {
	background: 'oklch(0.27 0.045 215)',
	borderTop: '10px solid oklch(0.62 0.045 205)',
	paddingBlock: `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} * 1.3))`,
	'& .story': {
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
		gap: `${spacing.md} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
		alignItems: 'start',
		alignContent: 'start',
		minHeight: '10.5rem',
		fontSize: '1.1rem',
		'& > div': { display: 'grid', gap: spacing.md },
		'& h3': { fontSize: '1.8rem', fontWeight: 650, lineHeight: 1.15 },
		'& .say': { color: 'oklch(0.89 0.09 88)' },
		'@media (max-width: 800px)': {
			gridTemplateColumns: 'minmax(0, 1fr)',
			minHeight: '25.5rem',
		},
	},
}

/* ------------------------------------------------------------------- turn */

const oldWall = 'oklch(0.82 0.035 85)'
const newWall = 'oklch(0.95 0.018 95)'
const oldCarpet = 'oklch(0.56 0.035 75)'
const newCarpet = 'oklch(0.68 0.03 230)'

const turn: ReadonlyArray<{
	day: string
	title: string
	body: string
	wall: string
	carpet: string
	art: ReactNode
}> = [
	{
		day: 'Mon',
		title: 'Keys back',
		body: 'You film the walk-through. Nine nail holes, a closet door off its track, one couch nobody mentioned.',
		wall: oldWall,
		carpet: oldCarpet,
		art: (
			<g>
				<path
					d="M40 50h2M92 38h2M140 62h2M158 44h2M66 74h2"
					stroke={ink.woodDark}
					strokeWidth="5"
					strokeLinecap="round"
				/>
				<path
					d="M112 92q22-9 40 2M26 108q12 7 26 0"
					stroke="oklch(0.66 0.04 70)"
					strokeWidth="5"
					fill="none"
				/>
				<path
					d="M20 214v-56q0-12 12-12h112q12 0 12 12v56z"
					fill="oklch(0.55 0.09 120)"
				/>
				<path
					d="M10 178q0-8 9-8t9 8v16h120v-16q0-8 9-8t9 8v40H10z"
					fill="oklch(0.47 0.085 120)"
				/>
			</g>
		),
	},
	{
		day: 'Tue',
		title: 'Fix',
		body: 'Hauler at eight, handyman at ten. The closet roller is already on his seat, because it was ordered off the move-out notice.',
		wall: oldWall,
		carpet: oldCarpet,
		art: (
			<g>
				<path
					d="M36 46h16v11H36zM86 34h15v11H86zM134 58h18v11h-18zM60 72h14v10H60z"
					fill={ink.cream}
				/>
				<path d="M56 178h88v36H56z" fill={ink.coral} />
				<path
					d="M80 178v-14h40v14M56 192h88"
					stroke={ink.dark}
					strokeWidth="6"
					fill="none"
				/>
				<path d="M93 186h14v12H93z" fill={ink.litDeep} />
			</g>
		),
	},
	{
		day: 'Wed',
		title: 'Paint',
		body: 'Same white, same eggshell as every unit you run. The painter sends a photo of each wall as he finishes it.',
		wall: oldWall,
		carpet: oldCarpet,
		art: (
			<g>
				<path
					d="M0 0h126v118q-10 9-20 0t-22 7-20-5-20 6-22-6-22 3z"
					fill={newWall}
				/>
				<path
					d="M166 76h12v34h-34v24"
					fill="none"
					stroke={ink.dark}
					strokeWidth="4"
				/>
				<path
					d="M118 66h48v20h-48z"
					fill={ink.cream}
					stroke={ink.dark}
					strokeWidth="4"
				/>
				<path
					d="M144 132v52"
					stroke={ink.wood}
					strokeWidth="9"
					strokeLinecap="round"
				/>
				<path d="M0 206q50-12 100 0t100-2v36H0z" fill={ink.cream} />
			</g>
		),
	},
	{
		day: 'Thu',
		title: 'Carpet',
		body: 'Yesterday’s last photo still had a drop cloth in it. Your agent asked, the cloth came up, and the installer got his go-ahead.',
		wall: newWall,
		carpet: 'oklch(0.73 0.05 75)',
		art: (
			<g>
				<path d="M0 192h112v48H0z" fill={newCarpet} />
				<path d="M112 160h70v66h-70z" fill="oklch(0.62 0.03 230)" />
				<ellipse cx="112" cy="193" rx="16" ry="33" fill={newCarpet} />
				<path
					d="M112 172q9 6 7 22t-12 12-4-19 8 5"
					fill="none"
					stroke="oklch(0.45 0.035 230)"
					strokeWidth="3"
				/>
			</g>
		),
	},
	{
		day: 'Fri',
		title: 'Clean',
		body: 'The cleaner’s text says the locks are changed and the water’s on. She doesn’t find out about either one at the door.',
		wall: newWall,
		carpet: newCarpet,
		art: (
			<g>
				<path
					d="m18 240 18-48M58 240l12-48M98 240l6-48M138 240v-48M180 240l-8-48"
					stroke="oklch(0.75 0.03 230)"
					strokeWidth="15"
				/>
				<path
					d="M160 76h-12v20l-8 100"
					fill="none"
					stroke={ink.dark}
					strokeWidth="6"
					strokeLinejoin="round"
					strokeLinecap="round"
				/>
				<path
					d="M136 122q0-8 8-8h6q8 0 7 8l-6 76h-20z"
					fill="oklch(0.55 0.09 190)"
				/>
				<path d="M112 200q0-8 8-8h34q8 0 8 8v16h-50z" fill={ink.dark} />
				<path d="M118 206h38" stroke={ink.litDeep} strokeWidth="4" />
				<path d="M40 176h42l-6 40H46z" fill={ink.coral} />
				<path
					d="M40 176q21-34 42 0"
					fill="none"
					stroke={ink.dark}
					strokeWidth="3"
				/>
				<path
					d="M46 176q-2-10 8-9 6-9 14 0 11-2 9 9z"
					fill="white"
					stroke="oklch(0.85 0.03 230)"
				/>
			</g>
		),
	},
	{
		day: 'Sat',
		title: 'Tours',
		body: 'New photos replaced the old listing on Friday night. First group’s at nine, and you have one set of keys to bring.',
		wall: newWall,
		carpet: newCarpet,
		art: (
			<g>
				<path d="M52 32h100v104H52z" fill="oklch(0.86 0.07 225)" />
				<path d="M52 112q24-24 50-7t50-9v40H52z" fill="oklch(0.65 0.1 145)" />
				<circle cx="128" cy="56" r="11" fill={ink.lit} />
				<path
					d="M52 32h100v104H52zM102 32v104"
					fill="none"
					stroke="oklch(0.78 0.02 90)"
					strokeWidth="6"
				/>
				<path d="m52 240 26-48h84l34 48z" fill="oklch(0.83 0.05 95)" />
			</g>
		),
	},
]

const turnCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
	rowGap: spacing.xl,
	'& li': { display: 'grid', alignContent: 'start', gap: spacing.md },
	// The extra pixel hides seams between neighboring slices of wall.
	'& svg': { display: 'block', width: 'calc(100% + 1px)', height: 'auto' },
	'& li > div': {
		display: 'grid',
		gap: spacing.xs,
		paddingRight: spacing.lg,
	},
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& h3 span': { color: 'var(--for-accent)' },
	'& p': { fontSize: '.98rem', color: colors.textMuted },
	'@media (max-width: 1000px)': {
		gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	},
	'@media (max-width: 640px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		rowGap: 0,
		'& li': {
			gridTemplateColumns: '7.5rem minmax(0, 1fr)',
			alignItems: 'center',
		},
		'& li > div': { paddingRight: 0, paddingBlock: spacing.md },
		'& svg': { height: '100%', minHeight: '9rem', objectFit: 'cover' },
	},
}

function Turn() {
	return (
		<ol css={turnCss}>
			{turn.map((step) => (
				<li key={step.day}>
					<svg
						viewBox="0 0 200 240"
						preserveAspectRatio="xMidYMid slice"
						aria-hidden="true"
					>
						<rect width="200" height="240" fill={step.wall} />
						<rect y="192" width="200" height="48" fill={step.carpet} />
						<rect y="182" width="200" height="10" fill={ink.cream} />
						<path d="M0 182h200" stroke="oklch(0.78 0.02 90)" />
						{step.art}
					</svg>
					<div>
						<h3>
							<span>{step.day}</span> {step.title}
						</h3>
						<p>{step.body}</p>
					</div>
				</li>
			))}
		</ol>
	)
}

/* -------------------------------------------------------------- statement */

const lines = [
	{
		amount: '$3,200',
		label: 'Rent, 2A and 3B',
		note: 'Both paid in full. 3B came in on the 3rd because the 1st was a Sunday.',
	},
	{
		amount: '− $256',
		label: 'Management, 8%',
		note: 'Same rate as always. It’s $3.60 more than last month because 2A’s new rent started.',
	},
	{
		amount: '− $285',
		label: 'Shutoff valve, 3B',
		note: 'It leaked at eleven at night. The one in 2A is just as old, so Radu can swap it in May for $140 if you’d like.',
	},
]

const sumCss: CSSObject = {
	display: 'grid',
	'& > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 17rem) minmax(0, 13rem) minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.xl}`,
		alignItems: 'baseline',
		paddingBlock: spacing.md,
		'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': {
		fontWeight: 650,
		fontSize: '1.1rem',
		'@media (min-width: 861px)': { gridColumn: 2, gridRow: 1 },
	},
	'& .amount': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(2.4rem, 5vw, 3.6rem)',
		fontWeight: 650,
		lineHeight: 1.05,
		letterSpacing: '-0.03em',
		fontVariantNumeric: 'tabular-nums',
		whiteSpace: 'nowrap',
		'@media (min-width: 861px)': {
			gridColumn: 1,
			gridRow: 1,
			textAlign: 'right',
		},
	},
	'& .note': { maxWidth: '34rem', color: colors.textMuted },
	'& .total': {
		marginTop: spacing.sm,
		paddingTop: spacing.lg,
		borderTop: `3px solid ${colors.text}`,
		'& .amount': { color: 'var(--for-accent)' },
	},
}
const ownersCss: CSSObject = {
	maxWidth: '50rem',
	fontSize: '1.12rem',
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="property-managers"
				action="Build a repair desk"
				lead="Tell your AI agent how you handle a leak at night. It can build that into a repair desk with Kody. Different owner, different rules? “For 3B, ask before spending over $400.”"
				layout="cinema"
				backdrop={{
					src: '/images/for/property-managers.webp',
					alt: 'In a sleeping apartment building, Juno checks the kitchen sink as a plumber pulls up outside.',
					position: '55% 22%',
				}}
			/>

			<section css={{ background: 'var(--for-panel)' }}>
				<div css={wrapCss}>{handoffs}</div>
			</section>
			<Hallway />

			<ForSection
				title="“Painter’s done” doesn’t mean 4D is ready for the cleaner"
				lead="At $1,650 a month, every empty day in 4D is $55 of somebody’s rent. The days go missing between trades, when one has finished and the next hasn’t heard. So the handoffs run themselves, off photos of the actual room."
			>
				<Turn />
			</ForSection>

			<ForSection
				tone="panel"
				title="A statement Mr. Varga won’t call you about"
				lead="Owners don’t mind the numbers. They mind a number that moved with nobody saying why. Your software was there when it moved, so it writes the sentence."
			>
				<dl css={sumCss}>
					{lines.map((line) => (
						<div key={line.label}>
							<dt>{line.label}</dt>
							<dd className="amount">{line.amount}</dd>
							<dd className="note">{line.note}</dd>
						</div>
					))}
					<div className="total">
						<dt>In your bank on the 10th</dt>
						<dd className="amount">$2,659</dd>
						<dd className="note">
							Two plumbing repairs this year, against five last year.
						</dd>
					</div>
				</dl>
				<p css={ownersCss}>
					Mr. Varga gets this by email. The Achterberg sisters each want their
					own copy with every receipt. Cosmin lives in Lisbon and only wants a
					text with the last line. You mentioned it once, and month end still
					starts with you reading them all before any go out.
				</p>
			</ForSection>

			<ForSection
				title="You’re paying by the door before anyone’s fixed a faucet"
				lead="Maintenance has one app, leasing has another, and inspections have a third. Each adds its own charge as you take on units. Describe how your office runs and own the software that does it."
			>
				<ForLedger
					rows={[
						{
							name: 'Property Meld',
							price: 'Ops: $2.00 per unit/mo, $300/month minimum',
							job: 'Maintenance requests, vendor scheduling, tenant updates',
							instead:
								'Tenants text a photo to the number they already have. Your vendors get the job in the order you’d call them, and the next one is asked if the first doesn’t pick up.',
						},
						{
							name: 'LeadSimple',
							price: 'One: $199/month with 50 doors, then $2.49 per door',
							job: 'Checklists for renewals, move-outs and new owners',
							instead:
								'Your move-out process, told the way you’d tell a new hire. It does the steps it can and brings you the ones that need a person.',
						},
						{
							name: 'Tenant Turner',
							price:
								'Pro: annual plans starting at $1.17 per unit, or $42.50 per listing',
							job: 'Answering rental inquiries and booking showings',
							instead:
								'Every “still available?” gets a reply and a time that suits your drive, whether you have one vacancy or eleven.',
						},
						{
							name: 'RentCheck',
							job: 'Photo inspections at move-in, move-out and in between',
							instead:
								'Walk and talk. The report writes itself in your room order, with the move-in photo beside today’s.',
						},
					]}
					keep={[
						'AppFolio or Buildium',
						'QuickBooks',
						'Your trust account',
						'Your office number',
					]}
					keepNote="Leases, tenant ledgers and owner money stay in the system your bookkeeper reconciles. Kody works through it, so tenants pay where they always have and call the number on the fridge."
					sources={[
						{
							label: 'Property Meld',
							href: 'https://propertymeld.com/pricing/',
						},
						{ label: 'LeadSimple', href: 'https://www.leadsimple.com/pricing' },
						{
							label: 'Tenant Turner',
							href: 'https://tenantturner.com/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="property-managers"
				title="Test it on the last leak"
				growth="Ask your agent to follow a repair through to the owner’s statement. A vendor’s “done” text could start the inspection, collect the invoice and update the tenant."
				prompt="Make a repair request form for tenants. Look up the unit’s spending limit and approved vendors in AppFolio. Show me who needs to approve the work before dispatch."
				requirements="Ask which properties to include and confirm the owner rules, spending thresholds, emergency procedures and vendor list for each. Match the tenant to the unit, collect the issue and optional photo, then show the approval path. Keep entry codes and unrelated tenant data private."
				testCase="Try a quote at the limit, one above it and a leak without a price. Use the owner’s actual boundary rule. Escalate missing information and urgent cases for human review without dispatching or committing funds."
			/>
		</ForPage>
	)
}
