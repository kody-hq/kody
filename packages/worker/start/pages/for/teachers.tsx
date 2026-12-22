/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { CSSProperties, ReactNode } from 'react'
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

/** Legal pad by day, chalkboard by night, and a marking pen for both. */
const palette: ForPalette = {
	accent: ['oklch(0.45 0.17 12)', 'oklch(0.82 0.11 8)'],
	paper: ['oklch(0.972 0.045 102)', 'oklch(0.22 0.028 168)'],
	panel: ['oklch(0.93 0.085 100)', 'oklch(0.265 0.034 168)'],
}

/* ---------- Hero: Monday's plan, with the kids in the margin ---------- */

const write = keyframes({ from: { strokeDashoffset: 1 } })
const settle = keyframes({
	from: { opacity: 0, transform: 'translateY(6px)' },
})

const penCss: CSSObject = {
	position: 'relative',
	display: 'inline-block',
	whiteSpace: 'nowrap',
	fontWeight: 600,
	'& svg': {
		position: 'absolute',
		overflow: 'visible',
		pointerEvents: 'none',
	},
	'& path': {
		strokeDasharray: 1,
		animation: `${write} .42s ease-out backwards`,
		animationDelay: 'var(--at)',
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 2,
		strokeLinecap: 'round',
		vectorEffect: 'non-scaling-stroke',
	},
	'& .ring': { inset: '-.2rem -.4rem', width: 'calc(100% + .8rem)' },
	'& .ring, & .line': { height: 'calc(100% + .4rem)' },
	'& .line': { left: 0, top: 0, width: '100%' },
}

/** A phrase in the plan with a pen mark drawn on it. */
function Pen(props: { mark: 'ring' | 'line'; children: ReactNode }) {
	return (
		<span
			css={penCss}
			style={props.mark === 'ring' ? { marginInline: spacing.sm } : undefined}
		>
			{props.children}
			<svg
				viewBox="0 0 100 40"
				preserveAspectRatio="none"
				className={props.mark}
				aria-hidden="true"
			>
				<path
					pathLength="1"
					d={
						props.mark === 'ring'
							? 'M70 3C38 -1 3 5 2 20S34 39 60 37 99 30 98 18 72 2 44 5'
							: 'M1 33C22 30 38 34 55 31S86 32 99 30M8 37C34 35 58 38 88 35'
					}
				/>
			</svg>
		</span>
	)
}

const lesson = [
	{
		part: 'Warm-up, 8 min',
		plan: (
			<>
				On the board: which is bigger, 2/3 or 3/4? They use the{' '}
				<Pen mark="line">fraction strips</Pen> from last week.
			</>
		),
		kid: 'Philippa',
		note: 'Out since Tuesday, never made strips. Put a set in her folder with a one-page catch-up.',
	},
	{
		part: 'Word problem, 15 min',
		plan: (
			<>
				Two pans of brownies at the book fair. Everybody gets{' '}
				<Pen mark="ring">the same problem</Pen> and shows how they know.
			</>
		),
		kid: 'Noor’s table',
		note: 'Reads around second grade. Shorter sentences. Leave her numbers alone, she’s quick.',
	},
	{
		part: 'Partner talk, 12 min',
		plan: (
			<>
				Pairs explain it to <Pen mark="line">the next table</Pen> over. I walk
				and listen for “they’re equal.”
			</>
		),
		kid: 'Casimir',
		note: 'Reading way ahead. Give him the version where somebody gets it wrong.',
	},
	{
		part: 'Exit ticket, 5 min',
		plan: (
			<>
				One comparison, <Pen mark="ring">on their own.</Pen> Collect at the
				door.
			</>
		),
		kid: 'Idris',
		note: 'Done in four minutes, then under the table. Needs something harder, not more of it.',
	},
] as const

const sheetCss: CSSObject = {
	'&::before': {
		content: '""',
		position: 'absolute',
		top: '-1rem',
		right: '14%',
		width: '5.4rem',
		height: '1.9rem',
		rotate: '5deg',
		background:
			'repeating-linear-gradient(115deg, #dcb85e88 0 3px, #e9ca7799 3px 6px)',
		clipPath:
			'polygon(0 0,100% 0,98% 18%,100% 39%,98% 67%,100% 100%,0 100%,2% 77%,0 58%,2% 30%)',
	},
	'@media (min-width: 960px)': { rotate: '2deg' },
	position: 'relative',
	padding: `${spacing.lg} ${spacing.lg} ${spacing.lg} calc(${spacing.xl} + ${spacing.md})`,
	borderRadius: '4px',
	background:
		'linear-gradient(135deg,#ba92451c,transparent 36%,#ac82461a), light-dark(#fffdf6, #19312c)',
	color: colors.text,
	boxShadow:
		'0 1px 2px rgb(0 0 0 / .12), 0 26px 48px -30px rgb(0 0 0 / .5), 7px 8px 0 -1px light-dark(oklch(0.985 0.012 100), oklch(0.255 0.028 168)), 7px 8px 0 0 light-dark(oklch(0.86 0.05 100), oklch(0.36 0.03 168))',
	'@media (max-width: 480px)': {
		padding: `${spacing.lg} ${spacing.md} ${spacing.lg} calc(${spacing.xl} + ${spacing.sm})`,
	},
}
const holeCss: CSSObject = {
	position: 'absolute',
	left: '.8rem',
	width: '1rem',
	height: '1rem',
	borderRadius: '50%',
	background: '#352012',
	boxShadow: 'inset 0 1px 2px rgb(0 0 0 / .35)',
}
const sheetHeadCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'baseline',
	justifyContent: 'space-between',
	gap: `${spacing.xs} ${spacing.md}`,
	paddingBottom: spacing.md,
	borderBottom:
		'2px solid light-dark(oklch(0.72 0.07 235), oklch(0.5 0.05 220))',
	'& p:first-of-type': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.35rem',
		fontWeight: 680,
		lineHeight: 1.2,
	},
	'& p:last-of-type': { fontSize: '.9rem', color: colors.textMuted },
}
const lessonRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	borderBottom:
		'1px solid light-dark(oklch(0.86 0.045 235), oklch(0.39 0.035 220))',
	'&:last-of-type': { borderBottom: 0 },
	'@media (max-width: 480px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		paddingBlock: spacing.md,
		gap: spacing.md,
	},
}
const planCellCss: CSSObject = {
	padding: `${spacing.md} ${spacing.md} ${spacing.md} 0`,
	fontSize: '.95rem',
	lineHeight: 1.6,
	'& h3': { fontSize: '.95rem', fontWeight: 680 },
	'@media (max-width: 480px)': { padding: 0 },
}
const noteCss: CSSObject = {
	position: 'relative',
	padding: `${spacing.md} 0 ${spacing.md} ${spacing.lg}`,
	borderLeft: '1.5px solid oklch(0.72 0.13 12)',
	color: 'var(--for-accent)',
	fontSize: '.92rem',
	fontStyle: 'italic',
	fontWeight: 500,
	lineHeight: 1.45,
	'& > p': {
		animation: `${settle} .45s ease-out backwards`,
		animationDelay: 'calc(var(--at) + .22s)',
	},
	'& b': { fontWeight: 720 },
	'& > svg': {
		position: 'absolute',
		left: '-1.5rem',
		top: '1.45rem',
		width: '2.5rem',
		height: '1.3rem',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 2,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'@media (max-width: 480px)': {
		padding: `0 0 0 ${spacing.xl}`,
		borderLeft: 0,
		'& > svg': { left: '-.7rem', top: '.1rem' },
	},
}

function LessonPlan() {
	return (
		<div css={sheetCss}>
			{['12%', '48%', '84%'].map((top) => (
				<span key={top} css={holeCss} style={{ top }} aria-hidden="true" />
			))}
			<div css={sheetHeadCss}>
				<p>Comparing fractions</p>
				<p>Monday, 9:15 to 9:55, Room 14</p>
			</div>
			{lesson.map((row, index) => (
				<div
					key={row.part}
					css={lessonRowCss}
					style={{ '--at': `${0.35 + index * 0.5}s` } as CSSProperties}
				>
					<div css={planCellCss}>
						<h3>{row.part}</h3>
						<p>{row.plan}</p>
					</div>
					<div css={noteCss}>
						<svg viewBox="0 0 40 21" aria-hidden="true">
							<path d="M38 5C27 1 15 4 4 13M4 13 7.500 4.500M4 13 13.500 13.500" />
						</svg>
						<p>
							<b>{row.kid}.</b> {row.note}
						</p>
					</div>
				</div>
			))}
		</div>
	)
}

/* ---------- One problem, five readers ---------- */

/** A brownie pan cut into equal strips, with the eaten ones showing the tin. */
function Pan(props: { x: number; cuts: number }) {
	const width = 216 / props.cuts
	return (
		<g transform={`translate(${props.x} 0)`}>
			<path className="tin" d="M20 58H4V102H20M236 58H252V102H236" />
			<rect className="tin" x="14" y="10" width="228" height="140" rx="10" />
			<rect className="base" x="20" y="16" width="216" height="128" rx="5" />
			{Array.from({ length: props.cuts - 1 }, (_, i) => (
				<g key={i} transform={`translate(${20 + i * width} 16)`}>
					<rect
						className="brownie"
						x="1.5"
						y="1.5"
						width={width - 3}
						height="125"
						rx="4"
					/>
					<path
						className="crack"
						d={`M${width * 0.25} 26l9 7-4 9M${width * 0.62} 70l-8 8 7 7M${width * 0.3} 104l10-4`}
					/>
				</g>
			))}
			<g className="crumbs">
				<circle cx={236 - width * 0.6} cy="52" r="2.5" />
				<circle cx={236 - width * 0.35} cy="84" r="2" />
				<circle cx={236 - width * 0.5} cy="122" r="3" />
			</g>
		</g>
	)
}

function Pans() {
	return (
		<svg
			viewBox="0 0 560 160"
			role="img"
			aria-label="Two equal pans of brownies. The first is cut in thirds with one piece gone. The second is cut in quarters with one piece gone."
			css={drawingCss}
		>
			<Pan x={0} cuts={3} />
			<Pan x={304} cuts={4} />
		</svg>
	)
}

function Strips() {
	return (
		<svg
			viewBox="0 0 560 160"
			role="img"
			aria-label="Two paper strips of equal length lined up. One is folded in thirds with two shaded, the other in quarters with three shaded, reaching a little further."
			css={drawingCss}
		>
			{[3, 4].map((folds, row) =>
				Array.from({ length: folds }, (_, i) => (
					<rect
						key={`${folds}-${i}`}
						className={i < folds - 1 ? 'shaded' : 'blank'}
						x={10 + (i * 540) / folds}
						y={14 + row * 72}
						width={540 / folds}
						height="58"
					/>
				)),
			)}
			<path className="guide" d="M370 4V156M415 4V156" />
		</svg>
	)
}

function NumberLine() {
	return (
		<svg
			viewBox="0 0 560 160"
			role="img"
			aria-label="A number line zoomed in between two thirds and three quarters, with a question mark in the gap"
			css={drawingCss}
		>
			<path className="axis" d="M12 92H548M90 72V112M470 72V112" />
			<path className="tick" d="M185 82V102M280 82V102M375 82V102" />
			<path className="gap" d="M94 62C180 22 380 22 466 62" />
			<text x="90" y="144">
				2/3
			</text>
			<text x="470" y="144">
				3/4
			</text>
			<text x="280" y="26" className="ask">
				?
			</text>
		</svg>
	)
}

const versions = [
	{
		id: 'grade',
		who: 'Most of the room',
		told: '“Fourth grade, right on level.”',
		text: 'Mr. Abara baked two pans of brownies for the book fair, both the same size. By lunch, 2/3 of the first pan was left and 3/4 of the second. Which pan had more left? Show how you know.',
		drawing: <Pans />,
	},
	{
		id: 'early',
		who: 'Noor’s table',
		told: '“Short sentences. Don’t make the numbers easier.”',
		text: 'There are two pans of brownies. The pans are the same size. Pan 1 has 2/3 left. Pan 2 has 3/4 left. Which pan has more? Draw it.',
		drawing: <Pans />,
	},
	{
		id: 'ahead',
		who: 'Casimir and the two next to him',
		told: '“Strong readers who stop at the first right answer.”',
		text: 'Each pan at the book fair is missing exactly one piece, so the volunteer at the cash box insists they have the same amount left. She’s wrong, and she’s very sure of herself. Write what you’d say to change her mind.',
		drawing: <Pans />,
	},
	{
		id: 'done',
		who: 'Idris, four minutes later',
		told: '“Something harder. No extra worksheet.”',
		text: 'Find a fraction bigger than 2/3 and smaller than 3/4. Got one? Find another that sits between that and 3/4. Will you ever run out?',
		drawing: <NumberLine />,
	},
	{
		id: 'away',
		who: 'Philippa, out since Tuesday',
		told: '“She missed the strips. Get her to where we are by recess.”',
		text: 'Fold one paper strip into 3 equal parts and shade 2. Fold another into 4 and shade 3. Line up the left ends. Which shading reaches further? That’s what we worked out on Wednesday, so now you’re caught up.',
		drawing: <Strips />,
	},
] as const

const drawingCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '35rem',
	height: 'auto',
	'& .tin': {
		fill: 'light-dark(oklch(0.8 0.012 240), oklch(0.62 0.012 240))',
		stroke: 'light-dark(oklch(0.6 0.015 240), oklch(0.75 0.012 240))',
		strokeWidth: 2,
	},
	'& .base': {
		fill: 'light-dark(oklch(0.89 0.008 240), oklch(0.72 0.01 240))',
	},
	'& .brownie': { fill: 'oklch(0.42 0.065 48)' },
	'& .crack': {
		fill: 'none',
		stroke: 'oklch(0.56 0.07 52)',
		strokeWidth: 2.5,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& .crumbs': { fill: 'oklch(0.42 0.065 48)' },
	'& .shaded, & .blank': {
		stroke: 'light-dark(oklch(0.4 0.09 235), oklch(0.85 0.05 225))',
		strokeWidth: 2,
	},
	'& .shaded': { fill: 'light-dark(oklch(0.76 0.1 225), oklch(0.5 0.09 230))' },
	'& .blank': {
		fill: 'light-dark(oklch(0.99 0.004 230), oklch(0.32 0.03 200))',
	},
	'& .guide': {
		stroke: 'var(--for-accent)',
		strokeWidth: 2.5,
		strokeDasharray: '6 6',
	},
	'& .axis, & .tick, & .gap': {
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 3,
		strokeLinecap: 'round',
	},
	'& .tick': { strokeWidth: 2, opacity: 0.5 },
	'& .gap': { stroke: 'var(--for-accent)', strokeDasharray: '7 8' },
	'& text': {
		fill: 'currentColor',
		textAnchor: 'middle',
		fontFamily: 'var(--font-display)',
		fontSize: '30px',
		fontWeight: 650,
	},
	'& .ask': { fill: 'var(--for-accent)', fontSize: '36px' },
}
const versionsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .8fr) minmax(0, 1.2fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	// Native radios pick the version, so this works before any script loads.
	'& [data-version]': { display: 'none' },
	...Object.fromEntries(
		versions.map(({ id }) => [
			`&:has(input[value="${id}"]:checked) [data-version="${id}"]`,
			{ display: 'grid' },
		]),
	),
}
const pickerCss: CSSObject = {
	margin: 0,
	padding: 0,
	border: 0,
	minWidth: 0,
	'& legend': { padding: 0, marginBottom: spacing.sm, fontWeight: 650 },
	'& label': {
		display: 'grid',
		gridTemplateColumns: 'auto minmax(0, 1fr)',
		gap: `0 ${spacing.md}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
		cursor: 'pointer',
		lineHeight: 1.4,
	},
	'& strong': { fontWeight: 620 },
	'& label > span:last-of-type': {
		gridColumn: 2,
		fontSize: '.95rem',
		color: 'light-dark(oklch(0.4 0.03 100), oklch(0.82 0.02 150))',
	},
	'& label:has(input:checked) strong': { color: 'var(--for-accent)' },
	'& label:has(input:focus-visible)': {
		outline: '2px solid var(--for-accent)',
		outlineOffset: '2px',
	},
}
const problemCss: CSSObject = {
	gap: spacing.xl,
	'& p': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.3rem, 2.3vw, 1.8rem)',
		fontWeight: 560,
		lineHeight: 1.38,
		letterSpacing: '-0.012em',
	},
	'@media (min-width: 861px)': { minHeight: '27rem', alignContent: 'start' },
}

/* ---------- Sub day ---------- */

const tables: ReadonlyArray<{
	name: string
	note: string
	seats: number
	helper?: boolean
}> = [
	{
		name: 'Table 1',
		note: 'Odalys, red chair, knows where everything is.',
		seats: 4,
		helper: true,
	},
	{ name: 'Table 2', note: 'Noor’s table. Blue folder.', seats: 4 },
	{
		name: 'Table 3',
		note: 'Rafferty sits facing the board, back to the hamster.',
		seats: 4,
	},
	{
		name: 'Table 4',
		note: 'Idris will finish early. Green folder.',
		seats: 4,
	},
	{
		name: 'Table 5',
		note: 'Hal and Hollis are twins. Hollis has the watch.',
		seats: 4,
	},
	{
		name: 'Table 6',
		note: 'Biggest group. They’ll say I allow gum. I don’t.',
		seats: 6,
	},
]

const subGridCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 960px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const roomCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gap: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	padding: `0 clamp(${spacing.md}, 3vw, ${spacing.xl}) ${spacing.lg}`,
	border: '7px solid light-dark(oklch(0.47 0.03 230), oklch(0.66 0.03 200))',
	background: 'light-dark(oklch(0.93 0.022 220), oklch(0.3 0.03 200))',
	color: 'light-dark(oklch(0.25 0.03 230), oklch(0.95 0.01 200))',
	fontSize: '.9rem',
	lineHeight: 1.4,
}
const boardCss: CSSObject = {
	justifySelf: 'center',
	width: 'min(26rem, 100%)',
	boxSizing: 'border-box',
	padding: `${spacing.sm} ${spacing.md}`,
	background: 'oklch(0.36 0.05 165)',
	color: 'oklch(0.97 0.01 160)',
	borderBottom: '5px solid oklch(0.68 0.07 70)',
	textAlign: 'center',
	fontWeight: 600,
}
const tablesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	gap: `calc(${spacing.xl} * 2) ${spacing.lg}`,
	paddingBlock: spacing.lg,
	'@media (max-width: 640px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		columnGap: spacing.md,
	},
}
const tableCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	alignContent: 'center',
	minHeight: '7rem',
	boxSizing: 'border-box',
	padding: spacing.md,
	borderRadius: '10px',
	background: 'oklch(0.86 0.065 78)',
	color: 'oklch(0.27 0.045 55)',
	boxShadow: '0 3px 0 oklch(0.66 0.08 65)',
	'& strong': { fontWeight: 720 },
	'@media (max-width: 640px)': { padding: spacing.sm },
}
const chairsCss: CSSObject = {
	position: 'absolute',
	insetInline: spacing.md,
	display: 'flex',
	justifyContent: 'space-around',
	'& i': {
		width: '1.9rem',
		height: '.85rem',
		background: 'light-dark(oklch(0.55 0.09 235), oklch(0.68 0.09 225))',
	},
	'&.top': { bottom: 'calc(100% + 4px)' },
	'&.top i': { borderRadius: '.6rem .6rem .15rem .15rem' },
	'&.bottom': { top: 'calc(100% + 7px)' },
	'&.bottom i': { borderRadius: '.15rem .15rem .6rem .6rem' },
	'& i.helper': { background: 'oklch(0.6 0.19 12)' },
}
const roomFootCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	gap: spacing.lg,
	alignItems: 'end',
	marginTop: spacing.sm,
	'& strong': { display: 'block', fontWeight: 720 },
	'& > p:last-of-type': { textAlign: 'right' },
}
const doorCss: CSSObject = {
	position: 'absolute',
	right: spacing.lg,
	bottom: '-7px',
	width: '5rem',
	height: '7px',
	background: 'var(--for-paper)',
}
const sickCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	justifyItems: 'start',
	'& > p': { color: colors.textMuted },
}
const textedCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	'& p': {
		maxWidth: '20rem',
		padding: `${spacing.md} ${spacing.lg}`,
		borderRadius: '1.3rem 1.3rem 1.3rem .3rem',
		background: 'var(--for-accent)',
		color: 'light-dark(oklch(0.99 0.005 12), oklch(0.2 0.04 12))',
		fontSize: '1.1rem',
		lineHeight: 1.4,
	},
	'& span': { fontSize: '.9rem', color: colors.textMuted },
}

/* ---------- Report comments ---------- */

const highlighters = {
	yellow: 'oklch(0.91 0.16 102)',
	pink: 'oklch(0.86 0.09 355)',
	mint: 'oklch(0.89 0.1 165)',
} as const
type Highlighter = keyof typeof highlighters

function Hi(props: { ink: Highlighter; children: ReactNode }) {
	return (
		<mark css={hiCss} style={{ background: highlighters[props.ink] }}>
			{props.children}
		</mark>
	)
}
const hiCss: CSSObject = {
	paddingInline: spacing.xs,
	borderRadius: '.35em .15em .4em .1em',
	color: 'oklch(0.23 0.03 60)',
	boxDecorationBreak: 'clone',
}

const jotted = [
	{
		when: 'September, walking to lunch',
		text: (
			<>
				ximena reads <Hi ink="yellow">with her finger over the picture</Hi> so
				she won’t “cheat”
			</>
		),
	},
	{
		when: 'October, photo of a sticky note',
		text: (
			<>
				told Hollis his ending was “too convenient.”{' '}
				<Hi ink="pink">He rewrote it!!</Hi>
			</>
		),
	},
	{
		when: 'Last Thursday, voice note in the car',
		text: (
			<>
				X. still <Hi ink="mint">skips the word instead of asking</Hi>. Every
				time. Work on this.
			</>
		),
	},
] as const

const commentsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.45fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const jot = keyframes({
	from: { translate: '0 24px', rotate: '-2deg', opacity: 0.4 },
})
const jottedCss: CSSObject = {
	'@media (min-width:861px) and (min-height:680px)': {
		'& li': {
			minHeight: '26svh',
			display: 'grid',
			alignContent: 'center',
			gap: spacing.sm,
		},
	},
	'@supports (animation-timeline: view())': {
		'& li': {
			animation: `${jot} linear both`,
			animationTimeline: 'view()',
			animationRange: 'entry 0% cover 38%',
		},
	},
	display: 'grid',
	alignContent: 'start',
	gap: spacing.xl,
	'& li:nth-of-type(2)': { paddingLeft: spacing.xl },
	'& li:nth-of-type(3)': { paddingLeft: spacing.md },
	'& p:first-of-type': { fontSize: '.9rem', color: colors.textMuted },
	'& p:last-of-type': { fontSize: '1.1rem', lineHeight: 1.6 },
}
const commentCss: CSSObject = {
	'@media (min-width:861px) and (min-height:680px)': {
		position: 'sticky',
		top: '18svh',
		alignSelf: 'start',
	},
	padding: spacing.xl,
	background: 'var(--for-panel)',
	boxShadow: '0 15px 38px -24px #0006',
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	'& blockquote': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.35rem, 2.4vw, 1.85rem)',
		fontWeight: 540,
		lineHeight: 1.5,
		letterSpacing: '-0.01em',
	},
	'& h3': { fontSize: '1.1rem', fontWeight: 650 },
}
const gradesCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.md} ${spacing.xl}`,
	'& div': { display: 'flex', alignItems: 'end', gap: spacing.sm },
	'& dt': { fontWeight: 600 },
	'& dd': {
		minWidth: '6.5rem',
		paddingInline: spacing.sm,
		borderBottom: '2px solid currentColor',
		color: 'var(--for-accent)',
		fontStyle: 'italic',
		fontSize: '.95rem',
	},
}
const asideCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	paddingTop: spacing.xl,
	borderTop: '1px solid var(--for-line)',
	'& > div': { display: 'grid', gap: spacing.sm, alignContent: 'start' },
	'& h3': { fontSize: '1.4rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

/* ---------- Families ---------- */

const slips = [
	{
		who: 'Ximena’s mother',
		way: 'Texts, in Spanish',
		message: (
			<span lang="es">
				“Hola, señora Barrientos. Nos falta el permiso firmado de Ximena para la
				excursión del jueves. ¿Le mando otra copia?”
			</span>
		),
	},
	{
		who: 'Rafferty’s grandfather',
		way: 'Paper. He doesn’t do apps',
		message:
			'A fresh copy is at the top of tomorrow’s print pile, with the line he has to sign circled.',
	},
	{
		who: 'Philippa’s dad',
		way: 'One email, after 6',
		message:
			'“Glad she’s feeling better. The slip and her catch-up page are both attached, so this is the only thing you’ll get from me tonight.”',
	},
] as const

const slipBandCss: CSSObject = { background: 'var(--for-panel)' }
const slipWrapCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const slipCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.08rem' },
}
const slipListCss: CSSObject = {
	'& li': {
		display: 'grid',
		gap: spacing.xs,
		paddingBlock: spacing.lg,
		borderTop: '2px dashed color-mix(in oklab, currentColor 45%, transparent)',
	},
	'& li:last-of-type': {
		borderBottom:
			'2px dashed color-mix(in oklab, currentColor 45%, transparent)',
	},
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
	'& li > p:first-of-type': {
		color: 'var(--for-accent)',
		fontSize: '.95rem',
		fontWeight: 600,
	},
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="teachers"
				layout="tableau"
				backdrop={{ src: '/images/for/teachers-desk.webp', alt: '' }}
				action="Build a lesson planner"
				lead="Tell your AI agent how you teach fractions. It can build a lesson planner with Kody. Then say “Keep the brownie problem, shorten the sentences and add a challenge.”"
				visual={<LessonPlan />}
			/>

			<ForSection
				tone="panel"
				title="The brownies stay the same. The reading changes."
				lead="Pick a kid from the margin and see what comes out of the printer. Everyone compares 2/3 and 3/4, so you can still teach one lesson from the front of the room."
			>
				<div css={versionsCss}>
					<fieldset css={pickerCss}>
						<legend>Who’s it for, and what you said about them</legend>
						{versions.map((version, index) => (
							<label key={version.id}>
								<Radio
									name="reader"
									value={version.id}
									defaultChecked={index === 0}
								/>
								<strong>{version.who}</strong>
								<span>{version.told}</span>
							</label>
						))}
					</fieldset>
					<div>
						{versions.map((version) => (
							<div key={version.id} data-version={version.id} css={problemCss}>
								{version.drawing}
								<p>{version.text}</p>
							</div>
						))}
					</div>
				</div>
			</ForSection>

			<ForSection title="Stay in bed. Room 14 has a map.">
				<div css={subGridCss}>
					<div css={roomCss}>
						<p css={boardCss}>Warm-up: 2/3 or 3/4? Get your strips out.</p>
						<ul css={tablesCss}>
							{tables.map((table) => (
								<li key={table.name} css={tableCss}>
									<span css={chairsCss} className="top" aria-hidden="true">
										{Array.from({ length: table.seats / 2 }, (_, i) => (
											<i
												key={i}
												className={
													table.helper && i === 0 ? 'helper' : undefined
												}
											/>
										))}
									</span>
									<strong>{table.name}</strong>
									<span>{table.note}</span>
									<span css={chairsCss} className="bottom" aria-hidden="true">
										{Array.from({ length: table.seats / 2 }, (_, i) => (
											<i key={i} />
										))}
									</span>
								</li>
							))}
						</ul>
						<div css={roomFootCss}>
							<p>
								<strong>My desk</strong>
								Copies in teaching order. Hamster gets one scoop.
							</p>
							<p>
								<strong>Door</strong>
								Bathroom is one at a time, pass on the hook.
							</p>
						</div>
						<span css={doorCss} aria-hidden="true" />
					</div>
					<div css={sickCss}>
						<div css={textedCss}>
							<span>You, 4:52 a.m.</span>
							<p>throwing up. not coming in. need a sub</p>
						</div>
						<p>
							Usually this is when you sit on the bathroom floor typing seven
							pages for a stranger, because going in sick is less work.
						</p>
						<p>
							Your software already has the week’s plans, the seating chart and
							the things only you know, so it writes the day for someone who has
							never met these kids. You read it on your phone, tell it the
							assembly moved to 1:15, and send it to the front office.
						</p>
						<p>
							When you’re back, there’s a short list of who finished what, taken
							from the sub’s note.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="“A pleasure to have in class” isn’t about anybody"
				lead="By the time report cards are due, September is gone and you’re on comment nineteen. So say things when you notice them, however you’d say them, and let them pile up under the right name."
			>
				<div css={commentsCss}>
					<ul css={jottedCss}>
						{jotted.map((scrap) => (
							<li key={scrap.when}>
								<p>{scrap.when}</p>
								<p>{scrap.text}</p>
							</li>
						))}
					</ul>
					<div css={commentCss}>
						<h3>Ximena, reading. Drafted from your notes</h3>
						<blockquote>
							In September Ximena read{' '}
							<Hi ink="yellow">with a finger over the picture</Hi> so she
							couldn’t peek, which tells you how seriously she takes this. Her
							next step is a small one: when she hits a word she doesn’t know,
							she <Hi ink="mint">skips it instead of asking.</Hi> We’re
							practicing the asking.
						</blockquote>
						<dl css={gradesCss}>
							<div>
								<dt>Reading</dt>
								<dd>yours to fill</dd>
							</div>
							<div>
								<dt>Effort</dt>
								<dd>yours to fill</dd>
							</div>
						</dl>
						<p>
							The pink note was about Hollis, so it’s waiting in Hollis’s
							comment.
						</p>
					</div>
				</div>
				<div css={asideCss}>
					<div>
						<h3>Twenty-six opinion essays about longer recess</h3>
						<p>
							Mark five the way you always do. The other twenty-one come back
							with draft notes that sound like yours: one thing that worked,
							quoted from the page, and one thing to fix before Friday. You
							change what’s off and you give the grade.
						</p>
					</div>
					<div>
						<h3>What you’d never put in an email</h3>
						<p>
							You choose what gets written down about a child. Use initials if
							you like, leave the hard stuff out, and read every word before a
							family does.
						</p>
					</div>
				</div>
			</ForSection>

			<section css={slipBandCss}>
				<div css={[wrapCss, slipWrapCss]}>
					<div css={slipCopyCss}>
						<h2>Three slips short of a trip to the aquarium</h2>
						<p>
							Twenty-three came back. Another message to the whole class will
							annoy those families and miss the three you need.
						</p>
						<p>
							So only three go out, each one in the language and on the kind of
							paper or screen that family answers. You say send. When a slip
							turns up in a backpack, take a photo and that name drops off the
							list.
						</p>
					</div>
					<ul css={slipListCss}>
						{slips.map((slip) => (
							<li key={slip.who}>
								<h3>{slip.who}</h3>
								<p>{slip.way}</p>
								<p>{slip.message}</p>
							</li>
						))}
					</ul>
				</div>
			</section>

			<ForSection
				title="What teachers put on their own card, after the glue sticks"
				lead="Each of these does one slice of your prep, for a classroom it has never seen. Yours knows who sits at table 2."
			>
				<ForLedger
					rows={[
						{
							name: 'MagicSchool Plus',
							price: '$12.99/month, or $99.96/year, plus tax if applicable',
							job: 'A menu of generators for plans, rubrics and emails',
							instead:
								'No menu and no form asking for your grade level again. It starts from your unit and your kids.',
						},
						{
							name: 'Diffit',
							price:
								'Premium Access: $14.99 per month, or $149.99 per year billed annually',
							job: 'Leveled readings and the activities that go with them',
							instead:
								'Versions made for Noor’s table and for Philippa’s folder, printed in the order you hand them out.',
						},
						{
							name: 'CoGrader',
							price:
								'Individual: $19/month, or $15/month billed annually, 350 submissions a month',
							job: 'First-pass feedback on student writing',
							instead:
								'Notes drafted from five essays you marked yourself, with the grade left for you.',
						},
						{
							name: 'ReportRemarks',
							price: 'Starter: $7.99 once for 120 comments, valid 180 days',
							job: 'Report card comments',
							instead:
								'Comments made from what you saw in October, in words the family will recognize as yours.',
						},
						{
							name: 'Planbook',
							price: 'Individual teacher: $20.00 for one year',
							job: 'The weekly plan grid, standards and bumping lessons',
							instead:
								'A fire drill eats math, you say so, and the rest of the week shifts with the copies.',
						},
					]}
					keep={[
						'Google Classroom',
						'Canvas',
						'Google Docs',
						'The school gradebook',
						'ParentSquare',
					]}
					keepNote="Assignments still get posted where students look for them, and official grades live where the school keeps them. Kody works through them, so families and students have no new site to sign in to."
					sources={[
						{
							label: 'MagicSchool',
							href: 'https://help.magicschool.ai/en/articles/9940218-what-are-the-costs-for-magicschool-enterprise-and-magicschool-plus',
						},
						{
							label: 'Diffit',
							href: 'https://web.diffit.me/individual-teacher-subscription',
						},
						{ label: 'CoGrader', href: 'https://cograder.com/pricing' },
						{
							label: 'ReportRemarks',
							href: 'https://www.reportremarks.com/en',
						},
						{ label: 'Planbook', href: 'https://www.planbook.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="teachers"
				title="Try Monday’s math lesson"
				growth="Tell your agent how you run the week. Monday’s work can shape Tuesday’s groups, a substitute’s plan and a draft note home, all in the folders you already use."
				prompt="Turn my fractions lesson into three versions with the same learning goal. Use shorter sentences in one and add a challenge to another. Show them side by side before I print."
				requirements="Ask for the grade, learning goal, original worksheet, reading needs and lesson length. Use anonymous examples. Keep the same core math and context across all versions. Include a separate answer key, show the calculations and explain which wording or difficulty changed."
				testCase="Check each answer against the original goal. Preview the standard, shorter and challenge versions as a student, with no answer key or student identifiers visible. Leave classroom folders and grades untouched."
			/>
		</ForPage>
	)
}
