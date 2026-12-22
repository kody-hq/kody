/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import { useState } from 'react'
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

const palette: ForPalette = {
	accent: ['oklch(0.45 0.11 245)', 'oklch(0.85 0.13 88)'],
	paper: ['oklch(0.972 0.014 225)', 'oklch(0.2 0.028 255)'],
	panel: ['oklch(0.935 0.026 225)', 'oklch(0.245 0.034 255)'],
}

const rock = 'light-dark(oklch(0.33 0.055 250), oklch(0.155 0.036 256))'
const step = 'light-dark(oklch(0.42 0.07 245), oklch(0.29 0.045 250))'
const chalk = 'oklch(0.96 0.012 225)'
const chalkMuted = 'oklch(0.84 0.03 230)'
const blaze = 'oklch(0.85 0.16 88)'

type Line = ReadonlyArray<readonly [x: number, y: number]>

/** The course as a hillside. Lesson 4 is the wall at x = 596. */
const beforeWall: Line = [
	[-700, 520],
	[0, 478],
	[120, 464],
	[270, 448],
	[420, 430],
	[520, 418],
	[596, 414],
]
const afterWall: Line = [
	[612, 214],
	[720, 204],
	[860, 180],
	[1000, 150],
	[1130, 116],
	[1280, 110],
	[2000, 60],
]
const wall: Line = [...beforeWall, ...afterWall]
const steps: Line = [
	[330, 441],
	[356, 384],
	[430, 380],
	[456, 324],
	[530, 320],
	[556, 264],
	[614, 260],
]
const stepped: Line = [
	...beforeWall.filter(([x]) => x < 330),
	...steps,
	[640, 211],
	...afterWall.slice(1),
]

function heightAt(line: Line, x: number) {
	const end = line.findIndex(([px]) => px >= x)
	const from = line[end - 1]
	const to = line[end]
	if (!from || !to) return 0
	return from[1] + ((x - from[0]) / (to[0] - from[0])) * (to[1] - from[1])
}

function points(line: Line) {
	return line.map((point) => point.join(',')).join(' ')
}

/** Fourteen students: where each one stands before and after the split. */
const students = [
	{ from: 62, to: 178, coat: 'oklch(0.62 0.15 25)', back: true },
	{ from: 398, to: 290, coat: 'oklch(0.72 0.12 175)' },
	{ from: 424, to: 384, coat: 'oklch(0.7 0.14 330)' },
	{ from: 449, to: 412, coat: 'oklch(0.78 0.13 60)' },
	{ from: 472, to: 492, coat: 'oklch(0.66 0.13 280)' },
	{ from: 495, to: 516, coat: 'oklch(0.8 0.1 200)' },
	{ from: 517, to: 584, coat: 'oklch(0.64 0.16 20)' },
	{ from: 538, to: 668, coat: 'oklch(0.76 0.12 140)' },
	{ from: 559, to: 752, coat: 'oklch(0.72 0.13 310)' },
	{ from: 580, to: 802, coat: 'oklch(0.8 0.13 75)' },
	{ from: 676, to: 910, coat: 'oklch(0.74 0.12 170)' },
	{ from: 792, to: 952, coat: 'oklch(0.66 0.15 35)' },
	{ from: 934, to: 1048, coat: 'oklch(0.7 0.12 260)' },
	{ from: 1072, to: 1098, coat: 'oklch(0.76 0.13 345)' },
]

const posts = [
	[1, 118],
	[2, 236],
	[3, 334],
	[5, 716],
	[6, 856],
	[7, 1000],
] as const

const pines = [
	[-250, 1.2],
	[-160, 0.9],
	[-60, 1.3],
	[16, 1],
	[166, 1.15],
	[190, 0.8],
	[1330, 1.1],
	[1420, 0.8],
	[1520, 1.2],
] as const

const stepLabels = [
	['4a', '14 min', 396, 402],
	['4b', '17 min', 496, 345],
	['4c', '21 min', 579, 286],
] as const

function Trail(props: { split: boolean }) {
	return (
		<svg
			viewBox="0 0 1280 540"
			role="img"
			aria-label={
				props.split
					? 'A hillside trail with eight lessons. Lesson 4 is now three steps and the students are spread along the whole climb.'
					: 'A hillside trail with eight lessons. Lesson 4 is a sheer wall, nine students are stuck below it and one is walking back.'
			}
			css={trailCss}
			data-split={props.split}
		>
			{pines.map(([x, scale]) => (
				<path
					key={x}
					className="pine"
					d="M0-91 6-67 3-69 13-53 7-55 18-40 10-43 21-29 13-30 24-16 16-18 29-7 2-12 2 4H-2V-12L-20-6 -14-13 -28-11 -12-26 -22-22 -8-37 -17-35 -7-50 -13-48 -4-66 -7-63Z"
					transform={`translate(${x} ${heightAt(wall, x)}) scale(${scale})`}
				/>
			))}
			<g className="steps">
				<polygon points={`${points(steps)} 640,211 660,540 330,540`} />
				<polyline points={`${points(steps)} 640,211`} className="path" />
				{stepLabels.map(([name, length, x, y]) => (
					<text key={name} x={x} y={y}>
						<tspan className="strong">{name}</tspan>
						<tspan x={x} dy="21">
							{length}
						</tspan>
					</text>
				))}
			</g>
			<polygon
				className="rock"
				points={`${points(afterWall)} 2000,560 596,560 596,414`}
			/>
			<polygon
				className="rock front"
				points={`${points(beforeWall)} 612,560 -700,560`}
			/>
			<g aria-hidden="true">
				<path
					fill="rgb(0 8 20 / .24)"
					d="M612 214L691 207 661 228 747 216 627 257 611 339 596 414Z M860 180 1000 150 1130 116 1080 153 960 174 824 240Z M1000 222 1330 135 1330 262 1206 229 1122 283 1182 208 1052 240 949 298Z"
				/>
				<path
					fill="rgb(255 240 194 / .1)"
					d="M0 478L270 448 420 430 520 418 596 414 489 432 454 462 474 437 242 461 126 490 160 474 0 504Z M720 204L860 180 810 200 780 229 787 210 718 225 689 244Z M1130 116L1280 110 1208 121 1173 149 1177 126 1040 165Z"
				/>
				{Array.from({ length: 9 }, (_, i) => (
					<path
						key={i}
						transform={`translate(${i * 7} ${i * 11})`}
						d="M733 365Q821 352 861 310T1004 254Q1058 252 1106 237T1305 188"
						fill="none"
						stroke="rgb(204 224 237 / .11)"
					/>
				))}
			</g>
			<polyline points={points(beforeWall)} className="path front" />
			<polyline points={points(afterWall)} className="path" />
			<text x="636" y="276" className="wallName">
				Lesson 4
				<tspan x="636" dy="27" className="wallNote">
					Darts
				</tspan>
				<tspan x="636" dy="25" className="wallNote">
					{props.split ? 'in 3 parts' : '52 min'}
				</tspan>
			</text>
			{posts.map(([lesson, x]) => (
				<g key={lesson} transform={`translate(${x} ${heightAt(wall, x)})`}>
					<path d="M0 4V-62" className="post" />
					<path d="M-15-84H11L22-71 11-58H-15Z" className="sign" />
					<text x="0" y="-65" className="signText">
						{lesson}
					</text>
				</g>
			))}
			{/* The finish: a finished skirt, flown like a flag. */}
			<g transform="translate(1146 115)">
				<path d="M0 4V-112H74" className="post" />
				<path
					d="M22-102H58L78-34Q70-24 60-31 50-22 40-30 30-22 20-31 10-24 2-34Z"
					className="skirt"
				/>
				<path
					d="M20-94H60M32-94 35-72M48-94 45-72M22-56 20-34M58-56 60-34"
					className="seams"
				/>
				<path d="M28-114V-98M52-114V-98" className="pegs" />
			</g>
			{students.map((student, index) => {
				const x = props.split ? student.to : student.from
				const y = heightAt(props.split ? stepped : wall, x)
				return (
					<g
						key={student.from}
						className="student"
						style={{
							transform: `translate(${x}px, ${y}px)`,
							transitionDelay: `${(students.length - index) * 45}ms`,
						}}
					>
						<g
							transform={
								student.back && !props.split ? 'scale(-1 1)' : undefined
							}
						>
							<path d="M-1-15-6 0M1-15 6 0" className="legs" />
							<ellipse cy="1" rx="10" ry="2" fill="rgba(8,19,30,.36)" />
							<rect
								x="-13"
								y="-34"
								width="9"
								height="16"
								rx="3.5"
								className="pack"
							/>
							<rect
								x="-6"
								y="-37"
								width="13"
								height="24"
								rx="6"
								style={{ fill: student.coat }}
							/>
							<circle cx="1" cy="-44" r="6.5" className="head" />
							<path d="M-6-45a7 7 0 0 1 14 0h3v2H-6Z" fill={student.coat} />
							<path d="M-3-32L3-23L8-26" className="legs" />
						</g>
					</g>
				)
			})}
		</svg>
	)
}

function HeroTrail() {
	const [split, setSplit] = useState(false)
	return (
		<div css={sceneCss}>
			<Trail split={split} />
			<div css={groundCss}>
				<div css={[wrapCss, captionCss]}>
					<p aria-live="polite">
						{split
							? 'Same 52 minutes, cut where you’d stop to sharpen a pencil. Each part ends with a line to draw, and everyone who stalled gets a note saying which part is theirs.'
							: 'The assignment comes at the end of a 52-minute video. What happens if you move the first pencil mark up to minute fourteen?'}
					</p>
					<Button size="lg" onClick={() => setSplit(!split)}>
						{split ? 'Put the wall back' : 'Split lesson 4'}
					</Button>
				</div>
			</div>
		</div>
	)
}

const quiet = [
	{
		name: 'Ingrid',
		done: 3,
		seen: 'Opened lesson 4 three times and left at minute eleven each time.',
		next: 'She gets the first part by itself. “Only the waistline today. Send me a photo when it’s on paper.”',
	},
	{
		name: 'Bashir',
		done: 5,
		seen: 'Watches every lesson. Hasn’t handed anything in since the second one.',
		next: 'He gets asked for one photo of whatever is on the table right now, wonky lines included.',
	},
	{
		name: 'Wren',
		done: 0,
		seen: 'Paid on launch day and never logged in.',
		next: 'She gets a plain question about whether the dates still work, and a seat in the autumn group if they don’t.',
	},
	{
		name: 'Odalys',
		done: 3,
		seen: 'Asked for a refund on day 12 of your 14.',
		next: 'The refund is ready in Stripe for your yes, with her history beside it. She’s asked one thing, which is where she stopped.',
	},
]

function Prints(props: { done: number }) {
	return (
		<svg
			viewBox="0 0 248 42"
			role="img"
			aria-label={`Finished ${props.done} of 8 lessons`}
			css={printsCss}
		>
			{Array.from({ length: 8 }, (_, i) => (
				<g
					key={i}
					transform={`translate(${i * 30 + 2} ${i % 2 ? 24 : 4})`}
					className={i < props.done ? 'done' : undefined}
				>
					<rect y="2" width="8" height="10" rx="4" />
					<path d="M11.5 4.5C14 4.5 17 1 22 1 28 1 30 4 30 7.5S27 14 22 14C17 14 14 10.5 11.5 10.5Z" />
				</g>
			))}
		</svg>
	)
}

const pile = [
	{
		count: 23,
		what: 'Front dart drawn as long as the back one',
		next: 'You record one three-minute answer. All 23 get it with their own draft marked up.',
	},
	{
		count: 9,
		what: 'Waistline still has a point at the side seam',
		next: 'Each gets the photo back with the curve drawn in, and your line about using the hip curve.',
	},
	{
		count: 6,
		what: 'Ready to cut',
		next: 'A quick yes, and lesson 5 opens.',
	},
	{
		count: 2,
		what: 'Something you haven’t seen before',
		next: 'These land on your desk first, because they need you.',
	},
]

function SkirtDraft() {
	return (
		<svg
			viewBox="0 0 520 600"
			role="img"
			aria-label="A student’s skirt front pattern. The dart runs 14 centimeters and a red pencil line shortens it to 10."
			css={draftCss}
		>
			<defs>
				<pattern
					id="cc-grid"
					width="26"
					height="26"
					patternUnits="userSpaceOnUse"
				>
					<path d="M26 0H0V26" className="grid" />
				</pattern>
			</defs>
			<rect width="520" height="600" className="sheet" />
			<rect width="520" height="600" fill="url(#cc-grid)" />
			{/* Skirt front: fold on the left, side seam on the right. */}
			<path
				d="M92 84Q190 82 206 78L228 250 250 74Q300 68 330 56C352 120 382 180 384 262L402 540H92Z"
				className="piece"
			/>
			<path d="M92 262H384" className="hip" />
			<path d="M206 78 228 66 250 74" className="ink" />
			<path d="M206 78 228 200 250 74" className="pencil" />
			<circle cx="228" cy="200" r="4" className="pencilDot" />
			<path
				d="M118 330V480M118 330 110 344M118 330 126 344M118 480 110 466M118 480 126 466"
				className="ink"
			/>
			<text x="138" y="412" className="label">
				Cut 1 on fold
			</text>
			<text x="138" y="286" className="label">
				hip line
			</text>
			<path d="M330 164C296 152 266 170 240 194" className="pencil thin" />
			<g className="note" transform="translate(330 132) rotate(-2)">
				<rect x="-2" y="-28" width="184" height="104" className="noteBack" />
				<text x="10" y="-4">
					Stop here, 10 cm.
					<tspan x="10" dy="24">
						The long one is
					</tspan>
					<tspan x="10" dy="24">
						for the back.
					</tspan>
				</text>
			</g>
		</svg>
	)
}

/** Day index from Monday 11 May; `to` is where it lands after the change. */
const shifts = [
	{
		what: 'Live call three',
		from: 3,
		to: 8,
		note: 'Thu 14 to Tue 19, 6 p.m. in London',
	},
	{
		what: 'Lesson 4 opens',
		from: 4,
		to: 9,
		note: 'Fri 15 to Wed 20, still the morning after the call',
	},
	{
		what: 'Skirt drafts due',
		from: 6,
		to: 13,
		note: 'Sun 17 to Sun 24, so nobody loses the weekend',
	},
]

function CohortCalendar() {
	return (
		<section css={cohortBandCss}>
			<div css={[wrapCss, cohortCss]}>
				<div css={cohortCopyCss}>
					<h2>Move one live call and the cohort moves with it</h2>
					<blockquote>
						“My sister’s getting married on Thursday. Push week three to the
						Tuesday after, same hour.”
					</blockquote>
					<p>
						You’d normally spend the evening hunting for every place that says
						Thursday. Here the invites, the unlock, the deadline and the
						half-written reminder email all pick up the new date, and your guest
						pattern cutter is asked before anyone else hears about it.
					</p>
					<p>
						Every student reads the time in their own city. It’s 2 p.m. in
						Halifax. It’s 10:30 at night in Pune, so that student gets the
						recording and a way to send questions ahead.
					</p>
				</div>
				<div css={shiftCss}>
					<div css={[trackCss, daysCss]} aria-hidden="true">
						{Array.from('MTWTFSSMTWTFSS', (day, index) => (
							<span key={index}>
								{day}
								<b>{index + 11}</b>
							</span>
						))}
					</div>
					<ul>
						{shifts.map((shift) => (
							<li key={shift.what}>
								<h3>{shift.what}</h3>
								<div css={trackCss} aria-hidden="true">
									<i
										className="thread"
										style={{
											gridColumn: `${shift.from + 1} / ${shift.to + 2}`,
										}}
									/>
									<i className="old" style={{ gridColumn: shift.from + 1 }} />
									<i className="new" style={{ gridColumn: shift.to + 1 }} />
								</div>
								<p>{shift.note}</p>
							</li>
						))}
					</ul>
				</div>
			</div>
		</section>
	)
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="course-creators"
				layout="stack"
				action="Build your course"
				lead="Describe the course you want to teach. Your AI agent can build it with Kody. When nine students stall on the same pattern, say “Split lesson four and let them submit a sketch first.”"
				visual={<HeroTrail />}
			/>

			<ForSection
				title="Four students, four different ways back in"
				lead="A “we miss you!” email to everyone under 50% treats these four people as one person. Your version looks at where the footprints stop and writes what you’d write, if you had the afternoon."
			>
				<ul css={quietCss}>
					{quiet.map((student) => (
						<li key={student.name}>
							<div>
								<h3>{student.name}</h3>
								<Prints done={student.done} />
							</div>
							<p className="seen">{student.seen}</p>
							<p>{student.next}</p>
						</li>
					))}
				</ul>
			</ForSection>

			<ForSection
				tone="panel"
				title="Forty skirt drafts came in. Twenty-three have the same dart."
			>
				<div css={homeworkCss}>
					<SkirtDraft />
					<div css={homeworkCopyCss}>
						<p>
							By the sixth photo you’re retyping the same comment, and by the
							thirtieth you’re writing “great job!” to people who need more than
							that. So the drafts get sorted by mistake before you sit down,
							with margin notes written the way you give them on calls. You
							read, fix a word, and send.
						</p>
						<ul>
							{pile.map((group) => (
								<li key={group.count}>
									<strong>{group.count}</strong>
									<div>
										<h3>{group.what}</h3>
										<p>{group.next}</p>
									</div>
								</li>
							))}
						</ul>
						<p>
							Twenty-three of the same mistake is also a note about the lesson.
							It goes on your list for the next recording day.
						</p>
					</div>
				</div>
			</ForSection>

			<CohortCalendar />

			<ForSection
				title="What gets snipped off a $400 seat"
				lead="On a plan with a 7.5% transaction fee, $30 of every $400 enrollment goes to the platform before card processing. Then come the add-ons for deadlines, certificates and the student lounge. Sell through your own checkout and the lessons, the student list and the tools around them are yours."
			>
				<div
					css={tapeCss}
					role="img"
					aria-label="A $400 tape measure with the last $30 cut off for the platform"
				>
					<div className="kept">
						<span>$370 before card fees</span>
					</div>
					<div className="cut">
						<span>$30</span>
					</div>
				</div>
				<ForLedger
					rows={[
						{
							name: 'Teachable',
							price:
								'Starter: $39/mo billed monthly, plus a 7.5% transaction fee',
							job: 'Course hosting, checkout, student progress',
							instead:
								'Lesson pages on your own site, paid through your own Stripe, that remember where each student paused.',
						},
						{
							name: 'Kajabi',
							price: 'Growth: $249/mo, or $199/mo billed annually',
							job: 'Live cohort courses, emails, funnels',
							instead:
								'A cohort schedule you change by saying so, with launch emails that know who already bought.',
						},
						{
							name: 'Circle',
							price: 'Business: $199/mo, based on annual billing',
							job: 'Student community, live sessions, workflows',
							instead:
								'Homework threads and call questions gathered from wherever your students already talk.',
						},
						{
							name: 'Deadline Funnel',
							price: 'Create: $99/mo billed monthly',
							job: 'Enrollment deadlines and evergreen offers',
							instead:
								'Doors that close when you said they would, for each person, on the page and in the email.',
						},
						{
							name: 'Accredible',
							price:
								'Launch: starts at $45/mo on a 12-month term, billed monthly',
							job: 'Certificates and badges',
							instead:
								'A certificate showing the skirt they made, issued when the last homework is approved.',
						},
					]}
					keep={[
						'Stripe',
						'Zoom',
						'Vimeo',
						'Google Calendar',
						'Your email list',
					]}
					keepNote="Payments, calls, video files and your list stay put. Kody works through them, so a student halfway through the course sees the same call link and the same receipt."
					sources={[
						{ label: 'Teachable', href: 'https://www.teachable.com/pricing' },
						{ label: 'Kajabi', href: 'https://www.kajabi.com/pricing' },
						{ label: 'Circle', href: 'https://circle.so/pricing' },
						{
							label: 'Deadline Funnel',
							href: 'https://www.deadlinefunnel.com/pricing',
						},
						{ label: 'Accredible', href: 'https://www.accredible.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="course-creators"
				title="Start with one tricky lesson"
				growth="Build out the rest as you teach. A student’s first sketch could decide which exercise comes next, who gets invited to office hours and what you cover on Friday."
				prompt="Show me where students stopped in my last class. Build a shorter path through that lesson with a place to upload a first attempt. Let me try it as a student."
				requirements="Ask which cohort and lesson to use, what counts as completion and which skill the assignment tests. Compare starts, submissions and completions by step. Keep individual records private. Preserve the learning goal and existing progress when you split the lesson."
				testCase="Preview a student who stopped before the first submission and one who already finished. Show where each resumes, how a draft upload works and who can see it. Don’t change enrollment or grades."
			/>
		</ForPage>
	)
}

const sceneCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	'&::before': {
		content: '""',
		position: 'absolute',
		inset: '0 0 18%',
		zIndex: -1,
		background: `linear-gradient(var(--for-paper), transparent 28%), linear-gradient(light-dark(transparent, rgb(12 24 50 / .52)), light-dark(transparent, rgb(10 26 52 / .72))), url(${publicAsset('/images/for/course-creators.webp')}) center bottom / cover`,
	},
	width: '100vw',
	marginInline: 'calc(50% - 50vw)',
	// Lets the ground run into the next band instead of ending on the hero's padding.
	marginTop: `calc(-1 * ${spacing.xl})`,
	marginBottom: `calc(-1 * clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 2)))`,
	overflow: 'hidden',
}
const trailCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '1500px',
	height: 'auto',
	marginInline: 'auto',
	overflow: 'visible',
	// Phones look closely at the wall; the rest of the hill runs off the edges.
	'@media (max-width: 700px)': {
		width: `${(1280 / 420) * 100}%`,
		maxWidth: 'none',
		marginLeft: `${(-326 / 420) * 100}%`,
		marginTop: `calc(-1 * ${spacing.md})`,
	},
	'& text': { fontFamily: 'inherit', fontSize: 17, fill: chalk },
	'& .steps text, & .signText': { textAnchor: 'middle' },
	'& .strong': { fontWeight: 700, fontSize: 20 },
	'& .pine': { fill: 'light-dark(oklch(0.45 0.07 215), oklch(0.23 0.04 235))' },
	'& .rock': { fill: rock },
	'& .path': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.72 0.07 235), oklch(0.6 0.07 245))',
		strokeWidth: 5,
		strokeLinejoin: 'round',
	},
	'& .steps': {
		transform: 'translateY(330px)',
		transition: 'transform .9s cubic-bezier(.2, .8, .2, 1)',
	},
	'& .steps polygon': { fill: step },
	'&[data-split="true"] .steps': { transform: 'none' },
	'& .wallName': { fontSize: 24, fontWeight: 700 },
	'& .wallNote': { fontSize: 19, fontWeight: 500, fill: chalkMuted },
	'& .post': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.36 0.05 250), oklch(0.74 0.05 235))',
		strokeWidth: 5,
		strokeLinecap: 'round',
	},
	'& .sign': { fill: blaze },
	'& .signText': { fill: 'oklch(0.25 0.04 250)', fontWeight: 700 },
	'& .skirt': {
		fill: blaze,
		stroke: 'oklch(0.5 0.12 65)',
		strokeWidth: 2,
		strokeLinejoin: 'round',
	},
	'& .seams': {
		fill: 'none',
		stroke: 'oklch(0.5 0.12 65)',
		strokeWidth: 2,
		strokeLinecap: 'round',
	},
	'& .pegs': {
		stroke: 'oklch(0.62 0.15 25)',
		strokeWidth: 5,
		strokeLinecap: 'round',
	},
	'& .student': { transition: 'transform 1.1s cubic-bezier(.4, 0, .2, 1)' },
	'& .legs': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.24 0.04 255), oklch(0.8 0.03 235))',
		strokeWidth: 4,
		strokeLinecap: 'round',
	},
	'& .pack': { fill: 'light-dark(oklch(0.27 0.05 255), oklch(0.68 0.05 240))' },
	'& .head': {
		fill: 'oklch(0.72 0.07 55)',
		stroke: 'light-dark(oklch(0.3 0.05 255), oklch(0.2 0.03 255))',
		strokeWidth: 1.5,
	},
}
const groundCss: CSSObject = {
	position: 'relative',
	marginTop: -2,
	background: rock,
	color: chalk,
}
const captionCss: CSSObject = {
	'& [data-button]': {
		background: blaze,
		color: '#152639',
		borderColor: 'transparent',
	},
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	paddingBlock: `${spacing.lg} ${spacing['2xl']}`,
	'& p': {
		flex: '1 1 20rem',
		maxWidth: '42rem',
		minHeight: '4.8em',
		fontSize: '1.15rem',
	},
}

const quietCss: CSSObject = {
	display: 'grid',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '15rem minmax(0, 1fr) minmax(0, 1.4fr)',
		gap: `${spacing.sm} ${spacing.xl}`,
		alignItems: 'start',
		paddingBlock: spacing.lg,
		borderTop: '1px solid var(--for-line)',
		'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& li > div': { display: 'grid', gap: spacing.sm },
	'& h3': { fontSize: '1.4rem', fontWeight: 650, lineHeight: 1.2 },
	'& .seen': { color: colors.textMuted },
}
const printsCss: CSSObject = {
	width: '14.5rem',
	height: 'auto',
	'& g': {
		fill: 'none',
		stroke: 'color-mix(in oklab, var(--color-text) 38%, transparent)',
		strokeWidth: 1.3,
	},
	'& .done': { fill: 'var(--for-accent)', stroke: 'var(--for-accent)' },
}

const homeworkCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .9fr) minmax(0, 1.1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const homeworkCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '3.6rem minmax(0, 1fr)',
		gap: spacing.md,
		alignItems: 'start',
		paddingBlock: spacing.md,
	},
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: '2.6rem',
		fontWeight: 700,
		lineHeight: 1,
		letterSpacing: '-0.04em',
		textAlign: 'right',
		color: 'var(--for-accent)',
	},
	'& h3': { fontSize: '1.15rem', fontWeight: 650, lineHeight: 1.35 },
	'& li p': { color: colors.textMuted },
}
const red = 'oklch(0.55 0.2 25)'
const ink = 'oklch(0.32 0.05 255)'
const draftCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& text': { fontFamily: 'inherit', fontSize: 20 },
	'& .sheet': { fill: 'oklch(0.97 0.015 95)' },
	'& .grid': { fill: 'none', stroke: 'oklch(0.86 0.035 230)', strokeWidth: 1 },
	'& .piece': {
		fill: 'oklch(0.88 0.06 235 / .55)',
		stroke: ink,
		strokeWidth: 3,
		strokeLinejoin: 'round',
	},
	'& .ink': { fill: 'none', stroke: ink, strokeWidth: 2.5 },
	'& .hip': {
		stroke: ink,
		strokeWidth: 1.5,
		strokeDasharray: '7 6',
	},
	'& .label': { fill: ink },
	'& .pencil': {
		fill: 'none',
		stroke: red,
		strokeWidth: 4,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& .thin': { strokeWidth: 2.5 },
	'& .pencilDot': { fill: red },
	'& .noteBack': { fill: 'oklch(0.97 0.015 95)' },
	'& .note text': { fill: 'oklch(0.48 0.19 25)', fontWeight: 600 },
}

const cohortBandCss: CSSObject = { background: rock, color: chalk }
const cohortCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	gap: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const cohortCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& blockquote': { fontSize: '1.25rem', lineHeight: 1.45, color: blaze },
	'& p': { color: chalkMuted },
}
const shiftCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& ul': { display: 'grid', gap: spacing.xl },
	'& li': { display: 'grid', gap: spacing.sm },
	'& h3': { fontSize: '1.15rem', fontWeight: 650 },
	'& li p': { color: chalkMuted, fontSize: '.95rem' },
	'& i': { gridRow: 1, alignSelf: 'center' },
	'& .thread': {
		height: 0,
		marginInline: `calc(50% / 14)`,
		borderTop: `3px dashed ${blaze}`,
	},
	'& .old, & .new': {
		justifySelf: 'center',
		width: '1.1rem',
		height: '1.1rem',
		boxSizing: 'border-box',
		borderRadius: '50%',
		border: `3px solid ${chalkMuted}`,
		background: rock,
	},
	'& .new': { width: '1.5rem', height: '1.5rem', border: 0, background: blaze },
}
const trackCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(14, minmax(0, 1fr))',
}
const daysCss: CSSObject = {
	paddingBottom: spacing.sm,
	borderBottom: '1px solid oklch(0.96 0.012 225 / .3)',
	fontSize: '.85rem',
	textAlign: 'center',
	color: chalkMuted,
	'& b': { display: 'block', color: chalk, fontVariantNumeric: 'tabular-nums' },
}

const tapeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 92.5fr) minmax(2.8rem, 7.5fr)',
	gap: spacing.md,
	color: 'oklch(0.27 0.05 70)',
	fontWeight: 700,
	'& > div': {
		display: 'flex',
		alignItems: 'flex-end',
		minWidth: 0,
		height: '4.6rem',
		padding: spacing.sm,
		boxSizing: 'border-box',
		background: `repeating-linear-gradient(90deg, oklch(0.27 0.05 70) 0 2px, transparent 2px 60px) 0 0 / 100% 1.6rem no-repeat, repeating-linear-gradient(90deg, oklch(0.27 0.05 70) 0 1px, transparent 1px 12px) 0 0 / 100% .8rem no-repeat, ${blaze}`,
	},
	'& .kept': {
		borderRadius: '.2rem 0 0 .2rem',
		clipPath: 'polygon(0 0, 100% 0, calc(100% - .7rem) 100%, 0 100%)',
	},
	'& .cut': {
		justifyContent: 'center',
		transform: 'translateY(.7rem) rotate(4deg)',
	},
}
