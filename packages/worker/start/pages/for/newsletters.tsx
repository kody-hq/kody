/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { publicAsset } from '../../public-assets.ts'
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

/** Ballpoint blue and highlighter yellow: the two pens on the desk. */
const palette: ForPalette = {
	accent: ['oklch(0.44 0.17 262)', 'oklch(0.8 0.1 258)'],
	paper: ['oklch(0.972 0.005 230)', 'oklch(0.2 0.018 262)'],
	panel: ['oklch(0.945 0.075 106)', 'oklch(0.255 0.028 262)'],
}

/** Real paper keeps its color in both themes, so its ink is fixed too. */
const sheet = 'light-dark(oklch(0.995 0.002 230), oklch(0.94 0.006 230))'
const ink = 'oklch(0.24 0.02 262)'
const softInk = 'oklch(0.45 0.02 262)'
const pen = 'oklch(0.44 0.19 262)'
const marker = 'oklch(0.92 0.17 106)'

const settle = keyframes({
	from: {
		opacity: 0,
		transform: 'translate(var(--from-x), var(--from-y)) rotate(var(--from-r))',
	},
	'35%': { opacity: 1 },
})
const blink = keyframes({
	'0%, 45%': { opacity: 1 },
	'55%, 100%': { opacity: 0 },
})

const mapCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& .pen': {
		fill: 'none',
		stroke: pen,
		strokeWidth: 4,
		strokeLinecap: 'round',
	},
}

/** A crossroads in the Catskills, with a town that was made up. */
function RoadMap(props: { circled?: boolean }) {
	return (
		<svg viewBox="0 0 320 190" aria-hidden="true" css={mapCss}>
			<image
				href={publicAsset('/images/for/newsletters.webp')}
				width="320"
				height="190"
				preserveAspectRatio="xMidYMid slice"
			/>
			{props.circled ? (
				<path
					d="M210 63C178 52 135 71 137 97S185 124 213 108 227 63 190 61"
					className="pen"
				/>
			) : null}
		</svg>
	)
}

const waveform = [
	8, 14, 26, 18, 34, 42, 24, 12, 20, 38, 46, 30, 16, 10, 22, 36, 28, 40, 18, 8,
	14, 30, 24, 12, 6,
]

const hiCss: CSSObject = {
	background: marker,
	color: ink,
	paddingInline: spacing.xs,
	boxDecorationBreak: 'clone',
	WebkitBoxDecorationBreak: 'clone',
}
const noteCss: CSSObject = {
	padding: `${spacing.lg} ${spacing.lg} ${spacing.xl}`,
	background:
		'repeating-linear-gradient(oklch(0.985 0.008 100) 0 27px, oklch(0.85 0.04 240) 27px 28px)',
	color: pen,
	fontStyle: 'italic',
	fontWeight: 550,
	fontSize: '1.12rem',
	lineHeight: '28px',
	clipPath:
		'polygon(0 0, 100% 0, 100% 95%, 93% 100%, 86% 95%, 78% 99%, 69% 94%, 60% 99%, 51% 95%, 42% 100%, 33% 95%, 24% 99%, 15% 94%, 7% 99%, 0 95%)',
}
const clippingCss: CSSObject = {
	padding: spacing.md,
	background: 'oklch(0.93 0.008 80)',
	fontSize: '.9rem',
	lineHeight: 1.5,
	'& strong': { display: 'block', fontSize: '1.05rem', lineHeight: 1.2 },
}
const photoCss: CSSObject = {
	padding: `${spacing.sm} ${spacing.sm} ${spacing.lg}`,
	background: 'oklch(0.985 0.002 230)',
}
const mailCss: CSSObject = {
	padding: spacing.md,
	background: 'oklch(0.94 0.03 235)',
	fontSize: '.88rem',
	lineHeight: 1.45,
	'& strong': { display: 'block' },
}
const memoCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.md,
	borderRadius: '1rem',
	background: 'oklch(0.3 0.03 262)',
	color: 'oklch(0.96 0.005 262)',
	fontSize: '.85rem',
	'& svg': { display: 'block', width: '100%', height: 'auto' },
	'& rect': { fill: marker },
}
const stickyCss: CSSObject = {
	padding: spacing.md,
	background: marker,
	color: ink,
	fontFamily: 'var(--font-display)',
	fontWeight: 700,
	fontSize: '1.15rem',
	lineHeight: 1.15,
}

/** Desk positions: percent across, pixels down, degrees. Then the phone's. */
const scraps: ReadonlyArray<{
	id: string
	at: readonly [left: number, top: number, turn: number, width: number]
	phone: readonly [left: number, top: number, width: number]
	node: ReactNode
}> = [
	{
		id: 'photo',
		at: [40, 6, 5, 290],
		phone: [40, 0, 204],
		node: (
			<div css={photoCss}>
				<RoadMap circled />
			</div>
		),
	},
	{
		id: 'clipping',
		at: [1, 176, -3, 262],
		phone: [0, 262, 206],
		node: (
			<div css={clippingCss}>
				<strong>Ship finds no island</strong>
				The chart showed land.{' '}
				<span css={hiCss}>The crew sailed straight through it</span> and
				measured deep water the whole way.
			</div>
		),
	},
	{
		id: 'note',
		at: [3, 0, -5, 236],
		phone: [0, 24, 186],
		node: (
			<p css={noteCss}>
				fake town, drawn to catch copycats. then somebody opened a shop there!!
			</p>
		),
	},
	{
		id: 'memo',
		at: [48, 226, -4, 238],
		phone: [48, 168, 172],
		node: (
			<div css={memoCss}>
				<svg viewBox="0 0 200 50" aria-hidden="true">
					{waveform.map((height, index) => (
						<rect
							key={index}
							x={index * 8}
							y={25 - height / 2}
							width="4"
							height={height}
							rx="2"
						/>
					))}
				</svg>
				Voice memo, on the bus, 0:48
			</div>
		),
	},
	{
		id: 'mail',
		at: [36, 372, 3, 292],
		phone: [23, 414, 250],
		node: (
			<div css={mailCss}>
				<strong>Re: No. 117</strong>
				My father drew street maps for thirty years. He put our dog’s name on a
				cul-de-sac. Nobody ever noticed.
			</div>
		),
	},
	{
		id: 'sticky',
		at: [6, 396, -6, 148],
		phone: [68, 282, 104],
		node: <p css={stickyCss}>subject line??</p>,
	},
]

const landings = [
	['-34rem', '4rem', '-9deg'],
	['-26rem', '-7rem', '7deg'],
	['-38rem', '-4rem', '-6deg'],
	['-24rem', '3rem', '5deg'],
	['-30rem', '-2rem', '-4deg'],
] as const

const atlasCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	background: 'linear-gradient(125deg,var(--for-paper),var(--for-panel))',
	'&::before': {
		content: '""',
		position: 'absolute',
		inset: 0,
		zIndex: -1,
		background: `url("${publicAsset('/images/for/newsletters.webp')}") center / cover`,
		opacity: 0.18,
		maskImage: 'linear-gradient(140deg,transparent 20%,black 75%)',
	},
	'& h1': {
		fontFamily: 'Georgia, serif',
		fontWeight: 500,
		letterSpacing: '-.05em',
	},
}
const sheetCss: CSSObject = {
	rotate: '1deg',
	border: '1px solid #0001',
	background: sheet,
	color: ink,
	padding: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	display: 'grid',
	gap: spacing.md,
	boxShadow:
		'0 1px 2px oklch(0.2 0.02 262 / .16), 0 24px 48px -28px oklch(0.2 0.02 262 / .5)',
	'& h3': { fontWeight: 700, lineHeight: 1.1, letterSpacing: '-0.02em' },
}
const mastheadCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'baseline',
	justifyContent: 'space-between',
	gap: `0 ${spacing.md}`,
	paddingBottom: spacing.sm,
	borderBottom: `4px double ${ink}`,
	fontSize: '.88rem',
	'& strong': {
		fontFamily: 'Georgia, serif',
		fontStyle: 'italic',
		fontSize: 'clamp(1.8rem, 3.4vw, 2.5rem)',
		fontWeight: 760,
		letterSpacing: '-0.045em',
		lineHeight: 1.1,
	},
}
const leadStoryCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: 'clamp(1.55rem, 2.5vw, 2rem)' },
}
const cursorCss: CSSObject = {
	marginTop: spacing.md,
	// Room for the part only the writer can fill.
	minHeight: '5.5rem',
	fontWeight: 600,
	color: pen,
	'&::after': {
		content: '""',
		display: 'inline-block',
		width: 2,
		height: '1.15em',
		marginLeft: spacing.xs,
		verticalAlign: 'text-bottom',
		background: pen,
		animation: `${blink} 1.1s linear 4`,
	},
}
const columnsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	gap: spacing.lg,
	paddingTop: spacing.md,
	borderTop: `1px solid ${softInk}`,
	fontSize: '.9rem',
	lineHeight: 1.45,
	'& h3': { fontSize: '1.08rem', marginBottom: spacing.xs },
	'@media (max-width: 480px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const adCss: CSSObject = {
	padding: `${spacing.sm} ${spacing.md}`,
	background: 'oklch(0.92 0.03 235)',
	fontSize: '.88rem',
	lineHeight: 1.45,
}
const landCss: CSSObject = {
	'@supports (animation-timeline:view())': {
		'@media (min-width:1180px)': {
			animationTimeline: 'view()',
			animationRange: 'entry 0% cover 23%',
			animationDelay: '0s',
		},
	},
	animation: `${settle} .95s cubic-bezier(.2, .75, .25, 1) var(--landing-delay) backwards`,
}

function landing(index: number): CSSProperties {
	const [x, y, turn] = landings[index]!
	return {
		'--from-x': x,
		'--from-y': y,
		'--from-r': turn,
		'--landing-delay': `${0.35 + index * 0.24}s`,
	} as CSSProperties
}

const deskCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 1fr)',
	gap: spacing.xl,
	alignItems: 'center',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	// Wide screens let the issue rise beside the headline.
	'@media (min-width: 1180px)': {
		gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)',
		alignItems: 'end',
		'& > div:last-of-type': { marginTop: `calc(${spacing['2xl']} * -7)` },
	},
}
const pileCss: CSSObject = {
	'@media (min-width:1180px) and (min-height:720px)': {
		position: 'sticky',
		top: '15svh',
		alignSelf: 'start',
	},
	position: 'relative',
	height: 530,
	color: ink,
	'@media (max-width: 480px)': { height: 535 },
}
const scrapCss: CSSObject = {
	transition: 'scale .25s,filter .25s, rotate .25s',
	'@media (hover:hover)': {
		'&:hover': {
			zIndex: 2,
			scale: '1.06',
			rotate: 'calc(-1 * var(--turn))',
			filter: 'drop-shadow(0 15px 20px #0004)',
		},
	},
	position: 'absolute',
	left: 'var(--x)',
	top: 'var(--y)',
	width: 'var(--w)',
	transform: 'rotate(var(--turn))',
	filter: 'drop-shadow(0 5px 7px oklch(0.2 0.02 262 / .25))',
	'@media (max-width: 480px)': {
		left: 'var(--px)',
		top: 'var(--py)',
		width: 'var(--pw)',
	},
}

function DeskToIssue() {
	return (
		<div css={deskCss}>
			<div
				css={pileCss}
				role="group"
				aria-label="A week of saved scraps: a note, a map photo, a clipping, a voice memo and a reader’s email"
			>
				{scraps.map(({ id, at, phone, node }) => (
					<div
						key={id}
						css={scrapCss}
						style={
							{
								'--x': `${at[0]}%`,
								'--y': `${at[1]}px`,
								'--turn': `${at[2]}deg`,
								'--w': `${at[3]}px`,
								'--px': `${phone[0]}%`,
								'--py': `${phone[1]}px`,
								'--pw': `${phone[2]}px`,
							} as CSSProperties
						}
					>
						{node}
					</div>
				))}
			</div>
			<div css={sheetCss}>
				<div css={mastheadCss}>
					<strong>Off the Map</strong>
					<span>No. 118, Friday</span>
				</div>
				<div css={leadStoryCss}>
					<div css={landCss} style={landing(0)}>
						<h3>The town that was drawn to catch a thief</h3>
						<p css={cursorCss}>Your opening goes here</p>
					</div>
					<div css={landCss} style={landing(1)}>
						<RoadMap />
					</div>
				</div>
				<div css={columnsCss}>
					<div css={landCss} style={landing(2)}>
						<h3>An island with no land</h3>
						<p>
							Sandy Island was on charts for over a century. In 2012 a ship went
							to look.
						</p>
					</div>
					<div css={landCss} style={landing(3)}>
						<h3>From the inbox</h3>
						<p>A reader’s father hid the family dog on a cul-de-sac.</p>
					</div>
				</div>
				<p css={[adCss, landCss]} style={landing(4)}>
					<strong>Fathom &amp; Fold</strong> prints maps that refold on the
					first try. This week’s sponsor.
				</p>
			</div>
		</div>
	)
}

const proofCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.35rem, 2.7vw, 2.05rem)',
	fontWeight: 500,
	lineHeight: 1.6,
	letterSpacing: '-0.012em',
	maxWidth: '62rem',
	'& del': {
		color: colors.textMuted,
		textDecorationThickness: '.08em',
		textDecorationColor: 'var(--for-accent)',
	},
	'& ins': {
		color: 'var(--for-accent)',
		fontStyle: 'italic',
		fontWeight: 650,
		textDecoration: 'none',
	},
	'& u': {
		textDecorationColor: 'var(--for-accent)',
		textDecorationStyle: 'wavy',
		textDecorationThickness: '.06em',
		textUnderlineOffset: '.22em',
	},
}
const catchesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.lg} calc(${spacing.xl} * 2)`,
	'& dt': {
		fontFamily: 'var(--font-display)',
		fontWeight: 650,
		fontSize: '1.2rem',
	},
	'& dd': { color: colors.textMuted, marginTop: spacing.xs },
	'@media (max-width: 700px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

type Slot = { name: string; state: 'sold' | 'open' | 'moved' | 'waiting' }
type SponsorCase = {
	label: string
	ask: string
	from: string
	answer: string
	note: string
	/** Changes to the January board, keyed `date/slot`. */
	changes: Readonly<Record<string, Slot>>
}

const issues = [
	{ date: 'Jan 8', top: 'Brasswright', second: 'Pocket Atlas' },
	{ date: 'Jan 15', top: 'Fathom & Fold', second: 'Sextant Tea' },
	{ date: 'Jan 22', top: '', second: 'Brasswright' },
	{ date: 'Jan 29', top: 'Pocket Atlas', second: '' },
	{ date: 'Feb 5', top: 'Fathom & Fold', second: '' },
] as const

const sponsorCases = [
	{
		label: 'Wants to move',
		from: 'Odalys at Fathom & Fold',
		ask: '“Our launch slipped a week. Any chance we could move to the 22nd?”',
		answer:
			'“The 22nd is yours, top slot, same rate. Copy is due Tuesday the 19th.”',
		note: 'You tapped yes. The 15th is open again, and Marlowe Globes, who asked for January and got a no, has first refusal.',
		changes: {
			'Jan 15/top': { name: 'Offered', state: 'waiting' },
			'Jan 22/top': { name: 'Fathom & Fold', state: 'moved' },
		},
	},
	{
		label: 'Copy is late',
		from: 'Nobody at Sextant Tea, which is the problem',
		ask: 'Copy for the 15th was due Tuesday. It’s Wednesday.',
		answer:
			'“We lock Thursday at noon. Want to run your November copy again with the new link? It’s attached.”',
		note: 'They get the gentle reminder first and the backup plan second. You hear about it only if noon is coming and there’s still a hole.',
		changes: { 'Jan 15/second': { name: 'Copy due', state: 'waiting' } },
	},
	{
		label: 'Asks how it went',
		from: 'Casimir at Brasswright',
		ask: '“How did Friday do for us? My boss is asking about the 22nd.”',
		answer:
			'“171 people clicked, plus 41 clicks we threw out as mail scanners. Here’s your ad as it ran. The 22nd is still held for you.”',
		note: 'The recap was ready two days after send, with the screenshot sponsors always ask for next.',
		changes: { 'Jan 8/top': { name: '171 clicks', state: 'moved' } },
	},
] as const satisfies ReadonlyArray<SponsorCase>

const sponsorCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
}
const casesCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const boardCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
	gap: `${spacing.lg} ${spacing.md}`,
	'& h3': { fontSize: '1.05rem', fontWeight: 650, marginBottom: spacing.sm },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		'& > li:last-of-type': { display: 'none' },
	},
}
const pageProofCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	padding: spacing.md,
	background: sheet,
	color: ink,
	boxShadow: '0 10px 24px -18px oklch(0.2 0.02 262 / .6)',
}
const linesCss: CSSObject = {
	height: 47,
	background: `repeating-linear-gradient(oklch(0.84 0.01 262) 0 5px, transparent 5px 14px)`,
	clipPath:
		'polygon(0 0, 100% 0, 100% 50%, 94% 50%, 94% 80%, 62% 80%, 62% 100%, 0 100%)',
}
const slotCss: CSSObject = {
	display: 'grid',
	placeItems: 'center',
	minHeight: '3.1rem',
	padding: spacing.xs,
	fontSize: '.84rem',
	fontWeight: 600,
	lineHeight: 1.2,
	textAlign: 'center',
	background: 'oklch(0.9 0.035 240)',
	transition: 'background .3s ease',
	'&[data-state="open"]': {
		background: 'transparent',
		boxShadow: `inset 0 0 0 1px ${softInk}`,
		color: softInk,
		fontWeight: 500,
	},
	'&[data-state="moved"]': { background: pen, color: 'oklch(0.99 0 0)' },
	'&[data-state="waiting"]': { background: marker },
}
const exchangeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
	gap: `${spacing.md} calc(${spacing.xl} * 1.5)`,
	alignContent: 'start',
	minHeight: '11rem',
	'& > div': { display: 'grid', gap: spacing.sm, alignContent: 'start' },
	'& .ask': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.3rem',
		fontWeight: 600,
		lineHeight: 1.3,
	},
	'& .answer': { fontSize: '1.15rem', color: 'var(--for-accent)' },
	'& .quiet': { color: colors.textMuted },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

function SponsorBoard() {
	const [active, setActive] = useState(0)
	const current: SponsorCase = sponsorCases[active]!
	return (
		<div css={sponsorCss}>
			<div role="group" aria-label="Choose a sponsor situation" css={casesCss}>
				{sponsorCases.map((item, index) => (
					<Button
						key={item.label}
						size="sm"
						variant={index === active ? 'primary' : 'secondary'}
						aria-pressed={index === active}
						onClick={() => setActive(index)}
					>
						{item.label}
					</Button>
				))}
			</div>
			<div css={exchangeCss} aria-live="polite">
				<div>
					<p className="quiet">{current.from}</p>
					<p className="ask">{current.ask}</p>
				</div>
				<div>
					<p className="answer">{current.answer}</p>
					<p className="quiet">{current.note}</p>
				</div>
			</div>
			<ul css={boardCss} aria-label="Sponsor slots in the next issues">
				{issues.map((issue) => (
					<li key={issue.date}>
						<h3>{issue.date}</h3>
						<div css={pageProofCss}>
							{(['top', 'second'] as const).map((position) => {
								const sold = issue[position]
								const slot: Slot = current.changes[
									`${issue.date}/${position}`
								] ?? { name: sold || 'Open', state: sold ? 'sold' : 'open' }
								return (
									<div
										key={position}
										css={{ display: 'grid', gap: spacing.md }}
									>
										<p css={slotCss} data-state={slot.state}>
											{slot.name}
										</p>
										<div css={linesCss} aria-hidden="true" />
									</div>
								)
							})}
						</div>
					</li>
				))}
			</ul>
		</div>
	)
}

const soloBandCss: CSSObject = {
	background: 'oklch(0.36 0.15 262)',
	color: 'oklch(0.97 0.01 262)',
}
const soloCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .8fr) minmax(0, 1.4fr)',
	gap: `${spacing.xl} calc(${spacing['2xl']} * 1.5)`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& .aside': { marginTop: spacing.lg, color: 'oklch(0.89 0.03 262)' },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const soloLetterCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	fontSize: 'clamp(1.15rem, 1.9vw, 1.42rem)',
	lineHeight: 1.6,
	'& mark': {
		...hiCss,
		fontWeight: 650,
	},
}

const indexLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)',
	gap: `${spacing.xl} calc(${spacing['2xl']} * 1.25)`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const indexCss: CSSObject = {
	columns: '2 15rem',
	columnGap: spacing['2xl'],
	paddingTop: spacing.lg,
	borderTop: `3px solid ${colors.text}`,
	lineHeight: 1.5,
	'& > li': {
		breakInside: 'avoid',
		paddingLeft: spacing.lg,
		paddingBottom: spacing.sm,
		textIndent: `calc(${spacing.lg} * -1)`,
	},
	'& ul': { textIndent: 0 },
	'& i': { color: colors.textMuted },
	'& b': { color: 'var(--for-accent)', fontWeight: 650 },
	'& mark': hiCss,
}
const replyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& .draft': { fontSize: '1.12rem', color: 'var(--for-accent)' },
	'& .quiet': { color: colors.textMuted },
}

const archiveIndex: ReadonlyArray<{
	term: string
	pages: string
	hit?: boolean
	sub?: ReadonlyArray<string>
	see?: string
}> = [
	{
		term: 'Agloe, New York',
		pages: '118',
		hit: true,
		sub: ['general store at, 118', 'reader who drove there, 121'],
	},
	{ term: 'Argleton', pages: '41', see: 'Trap streets' },
	{
		term: 'Dragons, here be',
		pages: '12',
		sub: ['seldom actually written, 13'],
	},
	{
		term: 'Greenland',
		pages: '3, 29, 77',
		sub: ['size of, letters about, 78'],
	},
	{ term: 'Kong, Mountains of', pages: '60' },
	{ term: 'Mercator', pages: '3, 29', sub: ['apology to, 30'] },
	{ term: 'Null Island', pages: '52, 53' },
	{ term: 'Refolding, impossibility of', pages: '8, 66, 101' },
	{ term: 'Sandy Island', pages: '118', see: 'Islands, nonexistent' },
	{
		term: 'Trap streets',
		pages: '41, 86',
		hit: true,
		sub: ['named after pets, 118'],
	},
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<div css={atlasCss}>
				<ForHero
					slug="newsletters"
					layout="overlap"
					action="Build your writing desk"
					lead="Forward a link, a voice memo and a photo. Tell your AI agent how to turn them into a draft every Thursday. Kody keeps it running. You can change the format with a sentence."
					visual={<DeskToIssue />}
				/>
			</div>

			<ForSection
				tone="panel"
				title="The typo that only shows up after you hit send"
				lead="You’ve read the draft so often you can’t see it anymore. Something else should read it cold, open every link and check your facts against the pages you saved."
			>
				<p css={proofCss}>
					In the <del>1920s</del> <ins>1930s</ins>, two mapmakers named Otto
					Lindberg and Ernest <del>Alpars</del> <ins>Alpers</ins> scrambled
					their initials into a town and set it at{' '}
					<u>a dirt crossroads in the Catskills</u>{' '}
					<ins>(dead link, now the archived copy)</ins>. Years later Agloe
					turned up on a rival’s map. Thanks to this week’s sponsor, Fathom{' '}
					<del>and</del> <ins>&amp;</ins> Fold.
				</p>
				<dl css={catchesCss}>
					<div>
						<dt>It fixes facts and leaves your sentences alone</dt>
						<dd>
							Dates, names and quotes get checked against your own sources. If
							you start sentences with “And” and like a comma splice, it knows
							by issue three and stops mentioning it.
						</dd>
					</div>
					<div>
						<dt>It knows where Gmail cuts you off</dt>
						<dd>
							This issue weighs 91 KB. Gmail clips at around 102, and yours ends
							with the second sponsor and the unsubscribe link. You find out
							while there’s still time to drop a photo.
						</dd>
					</div>
				</dl>
			</ForSection>

			<ForSection
				title="“Any chance we could move to the 22nd?”"
				lead="Selling the slot is one email. Then come the date swap, the missing logo, the proof, the wrong tracking link and the recap. Pick one and watch the calendar deal with it."
			>
				<SponsorBoard />
			</ForSection>

			<section css={soloBandCss}>
				<div css={[wrapCss, soloCss]}>
					<div>
						<h2>A newsletter with one subscriber: you</h2>
						<p className="aside">
							It arrives on Sunday. It reads your sending platform, your signup
							links and your replies, then tells you what happened in sentences.
						</p>
					</div>
					<div css={soloLetterCss}>
						<p>
							You gained 214 readers this week and lost 61.{' '}
							<mark>130 came from one line in a cycling newsletter</mark>, which
							linked to the Greenland issue. I drafted a thank-you, and a swap
							offer if you want one.
						</p>
						<p>
							Friday’s open rate rose four points, mostly Apple Mail opening
							things by itself. Clicks were flat. The better sign is replies:{' '}
							<mark>38 people wrote back about the family dog.</mark>
						</p>
						<p>
							Of the readers who joined in October, the ones who came through
							your giveaway have mostly stopped clicking. The ones a friend
							referred are still here. I’d skip the next giveaway.
						</p>
					</div>
				</div>
			</section>

			<ForSection
				title="“Which issue had the town that wasn’t real?”"
				lead="Three years of Fridays is a reference book nobody can look things up in, including you. Yours gets an index that grows with every send."
			>
				<div css={indexLayoutCss}>
					<ul css={indexCss} aria-label="Index of past issues, by issue number">
						{archiveIndex.map((entry) => (
							<li key={entry.term}>
								{entry.hit ? <mark>{entry.term}</mark> : entry.term},{' '}
								<b>{entry.pages}</b>
								{entry.see ? (
									<>
										. <i>See also</i> {entry.see}
									</>
								) : null}
								{entry.sub ? (
									<ul>
										{entry.sub.map((line) => (
											<li key={line}>{line}</li>
										))}
									</ul>
								) : null}
							</li>
						))}
					</ul>
					<div css={replyCss}>
						<h3>Readers ask. Your back issues answer.</h3>
						<p className="draft">
							“That was Agloe, in No. 118. A reader drove out there three weeks
							later and wrote to us about it, so read No. 121 straight after.”
						</p>
						<p className="quiet">
							The reply waits in your drafts, in your words, with both links.
							The same index warns you when you’re about to tell the Mercator
							story for a third time, and it replaces links in old issues when
							the pages behind them vanish.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="The bill for writing one letter a week"
				lead="Each of these does its piece well, and you’re the one carrying things between them. Describe how your issue comes together and own the whole path from saved link to sponsor recap."
			>
				<ForLedger
					rows={[
						{
							name: 'Sponsy',
							price:
								'Pro: $49/month for up to 10 booked slots a month, $5 each after',
							job: 'Sponsor calendar, ad copy, approvals and reports',
							instead:
								'A slot calendar that answers sponsors by email, chases Tuesday’s copy and writes the recap.',
						},
						{
							name: 'SparkLoop referral programs',
							price: '$2,000/year add-on',
							job: 'Rewards for readers who bring in friends',
							instead:
								'Referral links and rewards on your terms, down to a handwritten card at ten friends.',
						},
						{
							name: 'Mailgun Inspect, once Email on Acid',
							price: 'Premium: $199/mo for 2,000 previews a month',
							job: 'Inbox previews, link and image checks',
							instead:
								'A cold read of every issue that opens each link and checks names, dates and sponsor tags.',
						},
						{
							name: 'Readwise',
							price: 'Full Readwise: $9.99 per month, billed yearly',
							job: 'Saving articles and highlights to read later',
							instead:
								'Text a link from the bus. It’s read, summarized and filed under the issue it belongs in.',
						},
					]}
					keep={['beehiiv', 'Substack', 'Kit', 'Ghost', 'Stripe', 'Gmail']}
					keepNote="Your list, your sending reputation and your paid subscriptions stay on the platform you already use. Finished issues land there as drafts, and you press send."
					sources={[
						{ label: 'Sponsy', href: 'https://getsponsy.com/pricing' },
						{ label: 'SparkLoop', href: 'https://sparkloop.app/pricing' },
						{
							label: 'Mailgun Inspect',
							href: 'https://www.emailonacid.com/pricing/',
						},
						{ label: 'Readwise', href: 'https://readwise.io/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="newsletters"
				title="Try it with this week’s scraps"
				growth="Ask your agent to keep the sponsor calendar, find past stories and watch renewals. You can run the whole publication from the inbox you write in."
				prompt="Collect the notes I forward during the week. Every Thursday, group them into stories with links to the originals and leave space for my intro and the sponsor."
				requirements="Ask for the collection inbox, cutoff, timezone, preferred issue structure and sponsor commitments. Preserve the author and source of each excerpt, link and voice note. Merge duplicates, flag facts to check and keep private reader details out of the draft."
				testCase="Try the same link twice, an unclear recording and a late submission. Show one linked story, one question and an item for next week. Keep my opening blank and leave the issue unpublished."
			/>
		</ForPage>
	)
}
