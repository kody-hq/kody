/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type ReactNode } from 'react'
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
	accent: ['oklch(0.52 0.19 22)', 'oklch(0.76 0.14 22)'],
	paper: ['oklch(0.98 0.007 215)', 'oklch(0.21 0.022 235)'],
	panel: ['oklch(0.94 0.02 215)', 'oklch(0.26 0.028 235)'],
}
const sun = 'light-dark(oklch(0.89 0.12 92), oklch(0.42 0.07 85))'
const sky = 'light-dark(oklch(0.86 0.06 225), oklch(0.38 0.05 230))'

/**
 * One red thread runs the length of the page. In the hero it draws the gift's
 * journey, then each section hands it to the next at the page's center line.
 * Drawings use absolute `x y` pairs, with the baseline at y = 0.
 */
function place(drawing: string, x: number, y: number, scale = 1) {
	return drawing.replace(
		/(-?[\d.]+) (-?[\d.]+)/g,
		(_, dx: string, dy: string) =>
			`${+(x + Number(dx) * scale).toFixed(1)} ${+(y + Number(dy) * scale).toFixed(1)}`,
	)
}

/** Looped handwriting from `x` to roughly `end`. */
function scribble(x: number, end: number, y: number) {
	let path = ''
	for (let at = x; at < end; at += 13) {
		path += `C${at + 14} ${y - 2} ${at + 11} ${y - 17} ${at + 5} ${y - 13}`
		path += `C${at + 1} ${y - 8} ${at + 6} ${y + 1} ${at + 13} ${y}`
	}
	return path
}

const envelope =
	'L0 0C-2 -40 1 -90 2 -124L95 -48L190 -126C130 -128 60 -122 2 -124C60 -127 140 -124 190 -126C192 -80 188 -40 190 -1C130 2 60 -2 0 0C60 3 130 1 190 0'
const crate = [
	'L0 0L0 -90L210 -90L200 -90L200 -148L186 -172L160 -172L146 -148L200 -148L146 -148L146 -90',
	'C142 -130 142 -186 122 -188C102 -188 102 -146 106 -90',
	'C104 -118 110 -140 98 -152C87 -140 92 -118 89 -92C84 -118 80 -146 68 -150C62 -136 72 -112 76 -90',
	'C80 -122 66 -132 44 -122C42 -134 48 -142 56 -145C48 -142 42 -134 42 -122C16 -131 6 -112 12 -90',
	'L0 -90L0 -46L210 -46L210 -90L210 0L0 0L210 0',
].join('')
const house =
	'L0 0L0 -96L-18 -84L100 -178L150 -138L150 -172L172 -172L172 -121L218 -84L200 -96L200 0L196 0L196 -34L150 -34L150 0L112 0L112 -58C112 -88 52 -88 52 -58L52 0L0 0L200 0'
const letter = [
	'L0 0L0 -186L150 -186L150 0L0 0L0 -146L18 -146',
	scribble(18, 118, -146),
	'C148 -140 20 -132 18 -112',
	scribble(18, 105, -112),
	'C138 -106 20 -98 18 -78',
	scribble(18, 62, -78),
	'C92 -76 100 -52 104 -30C80 -48 84 -66 96 -64C102 -63 104 -58 104 -54C106 -60 110 -65 118 -62C128 -58 124 -42 104 -30C116 -14 130 0 150 0',
].join('')

const stops = [
	{ title: 'Ruth gives $120', note: 'Tuesday night' },
	{ title: 'Four boxes packed', note: 'Saturday, 9 a.m.' },
	{ title: 'Dinner at home', note: 'Saturday, 6 p.m.' },
	{ title: 'Ruth hears about it', note: 'Monday’s mail' },
] as const

/** Turns of thread around the spool, top to bottom. */
const winding = Array.from({ length: 13 }, (_, row) => -378 + row * 14)
const wideThread = [
	'M1028 -378',
	...winding.map(
		(y, row) =>
			`C${row % 2 ? 1120 : 1060} ${y + 4} ${row % 2 ? 1060 : 1120} ${y + 14} ${row % 2 ? 1028 : 1152} ${y + 13}`,
	),
	'C1250 -196 1270 -34 1130 -26C900 -13 640 -50 320 -22C120 -4 44 30 44 116C44 184 96 214 170 214',
	place(envelope, 170, 214),
	'C405 214 456 218 456 184C456 156 418 156 418 184C418 216 460 214 500 214',
	place(crate, 500, 214),
	'C760 214 800 226 850 214',
	place(house, 850, 214),
	'C1080 214 1120 204 1160 214',
	place(letter, 1160, 214),
	'C1410 214 1400 330 1290 330L800 330C745 330 720 350 720 400',
].join('')
const tallThread = [
	'M-600 150L30 150',
	place(envelope, 30, 150, 0.74),
	'C180 154 190 146 200 150',
	place(crate, 200, 150, 0.74),
	'C388 150 388 228 350 228L40 228C2 228 2 400 40 400',
	place(house, 40, 400, 0.74),
	'C205 404 215 396 228 400',
	place(letter, 228, 400, 0.74),
	'C388 400 388 470 340 470L240 470C208 470 195 480 195 510',
].join('')

function Drawing(props: { tall?: boolean }) {
	const scale = props.tall ? 0.74 : 1
	const spots = props.tall
		? ([
				[30, 150],
				[200, 150],
				[40, 400],
				[228, 400],
			] as const)
		: ([
				[170, 214],
				[500, 214],
				[850, 214],
				[1160, 214],
			] as const)
	const widths = [190, 210, 200, 150]
	const blocks = [
		'M10 -114H202V12H10Z',
		'M10 -80H222V12H10Z',
		'M12 -92L112 -166L212 -92V12H12Z',
		'M12 -174H164V12H12Z',
	]
	return (
		<svg
			viewBox={props.tall ? '0 0 390 510' : '0 0 1440 400'}
			role="img"
			aria-label="One red thread unwinds and draws an envelope, a crate of groceries, a house with a box at the door, and a handwritten letter, then carries on down the page"
			css={[drawingCss, props.tall ? tallCss : wideCss]}
		>
			{props.tall ? null : (
				<g>
					<defs>
						<linearGradient id="bobbin">
							<stop
								offset="0"
								style={{ stopColor: 'oklch(.3 .08 25)', stopOpacity: 0.4 }}
							/>
							<stop
								offset=".32"
								style={{ stopColor: 'white', stopOpacity: 0.16 }}
							/>
							<stop
								offset=".58"
								style={{ stopColor: 'white', stopOpacity: 0 }}
							/>
							<stop
								offset="1"
								style={{ stopColor: 'oklch(.25 .09 20)', stopOpacity: 0.48 }}
							/>
						</linearGradient>
					</defs>
					<ellipse
						cx="1090"
						cy="-144"
						rx="96"
						ry="12"
						fill="currentColor"
						opacity=".08"
					/>
					<rect x="1028" y="-392" width="124" height="206" fill={sun} />
					<rect
						x="1028"
						y="-392"
						width="124"
						height="206"
						fill="url(#bobbin)"
					/>
					<path
						d="M1028 -388H1152V-190H1028Z"
						fill="var(--for-accent)"
						opacity=".24"
					/>
					{winding.map((y) => (
						<path
							key={y}
							d={`M1028 ${y}q62 8 124 0m-124 5q62 8 124 0`}
							stroke="var(--for-accent)"
							strokeWidth="2"
							opacity=".32"
							fill="none"
						/>
					))}
					<ellipse cx="1090" cy="-419" rx="92" ry="15" fill={sky} />
					<ellipse cx="1090" cy="-419" rx="22" ry="6" fill="var(--for-paper)" />
					<path
						d="M1028 -392H1152V-378L1028 -385ZM1028 -195L1152 -202V-186H1028Z"
						fill="oklch(.32 .08 65 / .12)"
					/>
					<path
						d="M998 -418Q1090 -390 1182 -418V-392Q1090 -374 998 -392ZM998 -186Q1090 -168 1182 -186V-160Q1090 -137 998 -160Z"
						fill={sky}
					/>
					<path
						d="M998 -418Q1090 -390 1182 -418V-392Q1090 -374 998 -392ZM998 -186Q1090 -168 1182 -186V-160Q1090 -137 998 -160Z"
						fill="url(#bobbin)"
					/>
				</g>
			)}
			{spots.map(([x, y], index) => (
				<g key={x}>
					<path
						css={paperCss}
						style={{
							animationDelay: `${(props.tall ? 0.3 : 1.33) + index * 0.65}s`,
						}}
						d={blocks[index]}
						transform={`translate(${x} ${y}) scale(${scale})`}
						fill={index % 2 ? sky : sun}
					/>
					<text
						x={x + ((widths[index] ?? 0) * scale) / 2}
						y={y + (props.tall ? 32 : 46)}
						className="stop"
					>
						{stops[index]?.title}
					</text>
					<text
						x={x + ((widths[index] ?? 0) * scale) / 2}
						y={y + (props.tall ? 51 : 72)}
						className="when"
					>
						{stops[index]?.note}
					</text>
				</g>
			))}
			<path
				d={props.tall ? tallThread : wideThread}
				pathLength={1}
				className="thread"
			/>
		</svg>
	)
}

/** Carries the thread past a section, down one edge of the page. */
function Threaded(props: { side: 'left' | 'right'; children: ReactNode }) {
	const x = props.side === 'left' ? 2 : 98
	return (
		<div css={threadedCss}>
			<div aria-hidden="true" css={runCss}>
				<svg viewBox="0 0 100 100" preserveAspectRatio="none">
					<path d={`M50 0C50 70 ${x} 20 ${x} 100`} />
				</svg>
				<svg viewBox="0 0 100 100" preserveAspectRatio="none">
					<path d={`M${x} 0V100`} />
				</svg>
				<svg viewBox="0 0 100 100" preserveAspectRatio="none">
					<path d={`M${x} 0C${x} 80 50 30 50 100`} />
				</svg>
			</div>
			{props.children}
		</div>
	)
}

const letterLines = [
	{
		text: 'Dear Ruth,',
		from: 'The donor file says Mrs. R. Trask. Her checks say Ruth, and so do you.',
	},
	{
		text: 'Your $120 packed four boxes this Saturday, with carrots from the Miller farm, bread, and the good peanut butter.',
		from: 'Yolanda’s clipboard from the pantry floor. She takes a photo of it and that’s her data entry.',
	},
	{
		text: 'One went home with a family who has a new baby. Their oldest insisted on carrying it to the car himself.',
		from: 'A text from the loading door at 11:40. Families are never named, because that’s your rule.',
	},
	{
		text: 'This is your sixth December with us. Thank you for every one of them.',
		from: 'Six years of gifts, including the two that came in as cash at the harvest supper.',
	},
	{
		text: 'No goods or services were provided in exchange for this gift.',
		from: 'Your treasurer’s receipt line, kept word for word.',
	},
] as const

/** Twelve Saturdays each. `x` came, `.` didn’t. */
const saturdays = [
	{ name: 'Meera', shift: 'Intake table', came: 'xxxxxxxxxxxx' },
	{ name: 'Walt', shift: 'Van driver', came: 'xxxx.xxxxxxx' },
	{ name: 'Darnell', shift: '8 a.m. unload', came: 'xxxxxx..xxxx' },
	{ name: 'Joanne', shift: 'Every other week', came: 'x.x.x.x.x.x.' },
	{ name: 'Caleb', shift: 'Service hours', came: '...xxxxxxxxx' },
] as const

const files = [
	{ key: 'log', name: 'Pantry log FINAL v3', owner: 'Yolanda’s laptop' },
	{ key: 'intake', name: 'Intake form responses', owner: 'Google Sheets' },
	{ key: 'hours', name: 'Volunteer sign-in 2026', owner: 'A binder' },
	{ key: 'books', name: 'Spending by grant', owner: 'QuickBooks' },
	{ key: 'stories', name: 'Good stories, use these', owner: 'Elena’s email' },
] as const

type Report = {
	label: string
	due: string
	asks: string
	uses: ReadonlyArray<(typeof files)[number]['key']>
	answer: string
	figures: ReadonlyArray<readonly [label: string, value: string]>
}
const reports = {
	foundation: {
		label: 'The foundation',
		due: 'Final report, due Friday',
		asks: '“Describe the difference this grant made. 300 characters, including spaces.”',
		uses: ['log', 'intake', 'stories'],
		answer:
			'In spring, families told us they were skipping the pantry because it closed before the late bus. We moved an hour from morning to evening. By fall, 456 households were coming, many straight from work.',
		figures: [
			['Households served', '456'],
			['Boxes packed', '3,910'],
			['Characters used', '200 of 300'],
		],
	},
	county: {
		label: 'The county',
		due: 'Quarterly, in their template',
		asks: '“Unduplicated households by ZIP code. Report volunteer hours separately.”',
		uses: ['intake', 'hours'],
		answer:
			'The Bell and Bell-Ortiz forms are one household, so they’re counted once. Eleven forms have no ZIP code, and Yolanda has the list.',
		figures: [
			['97203', '212 households'],
			['97217', '137 households'],
			['97211', '96 households'],
			['ZIP code missing', '11 households'],
			['Volunteer hours', '1,284'],
		],
	},
	board: {
		label: 'Your board',
		due: 'One page, the night before',
		asks: '“Are we on track, and is there anything we need to decide?”',
		uses: ['books', 'log'],
		answer:
			'On track. Fuel is running ahead of plan because of the second Saturday route. One decision: keep that route after the grant closes in March.',
		figures: [
			['Food', '$28,900'],
			['Van and fuel', '$7,150'],
			['Pantry coordinator', '$5,250'],
			['Spent of $60,000', '$41,300'],
		],
	},
} satisfies Record<string, Report>
type ReportKey = keyof typeof reports

export function Page() {
	const [reader, setReader] = useState<ReportKey>('foundation')
	const report: Report = reports[reader]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="nonprofits"
				layout="overlap"
				action="Start with your next thank-you"
				lead="Ruth gave $120 on Tuesday. By Saturday it had packed four boxes at the pantry. Tell your agent how you track gifts and shifts, and Kody turns a photo of the packing list into a thank-you only Ruth could get."
				visual={
					<div css={visualCss}>
						<Drawing />
						<Drawing tall />
					</div>
				}
			/>

			<Threaded side="right">
				<ForSection
					title="The letter Ruth gets on Monday"
					lead="The old mail merge called her “Dear Friend.” This draft knows she’s been giving for six Decembers. Elena can check where every line came from before she signs."
				>
					<div css={letterCss}>
						{letterLines.map((line) => (
							<div key={line.text} css={letterRowCss}>
								<p className="line">{line.text}</p>
								<p className="from">{line.from}</p>
							</div>
						))}
						<div css={letterRowCss}>
							<div className="line">
								<svg viewBox="0 0 190 54" aria-hidden="true" css={signatureCss}>
									<path
										d={`M8 40C30 30 44 4 30 6C14 8 14 24 28 24C8 24 6 46 30 42${scribble(30, 108, 40)}C140 42 160 34 184 20C150 34 90 50 40 51`}
									/>
								</svg>
								<p>Elena Ruiz, executive director</p>
							</div>
							<p className="from">
								Elena reads it over coffee, fixes a word, and signs. Nothing
								goes out over her name until she has.
							</p>
						</div>
					</div>
				</ForSection>
			</Threaded>

			<Threaded side="left">
				<ForSection
					tone="panel"
					title="Darnell came six Saturdays straight, then missed two"
					lead="Nobody hands in their notice at a food pantry. They miss one week, then another, and by the time you spot it you’ve been unloading the truck yourself for a month and it feels odd to write."
				>
					<div css={volunteersCss}>
						<ul css={rosterCss}>
							{saturdays.map((person) => (
								<li key={person.name}>
									<p>
										<strong>{person.name}</strong>
										<span>{person.shift}</span>
									</p>
									<svg
										viewBox="0 0 360 32"
										role="img"
										aria-label={`Came ${person.came.split('x').length - 1} of the last 12 Saturdays`}
									>
										{Array.from(person.came, (mark, week) =>
											mark === 'x' ? (
												<path
													key={week}
													d={`M${week * 30 + 5} 20L${week * 30 + 25} 12`}
													className="stitch"
												/>
											) : (
												<circle
													key={week}
													cx={week * 30 + 15}
													cy="16"
													r="2.5"
													className="missed"
												/>
											),
										)}
									</svg>
								</li>
							))}
							<li className="key">
								<span>
									Twelve Saturdays, one stitch for each shift. All of it comes
									from the paper sign-in sheet by the door.
								</span>
							</li>
						</ul>
						<div css={nudgeCss}>
							<h3>Yolanda finds out after the second miss</h3>
							<p>
								A note is waiting on her phone with the message already started.
								She sends it from her own number, because Darnell knows Yolanda.
							</p>
							<blockquote css={textCss}>
								Hi Darnell! The truck’s been heavier without you. If 8 a.m. got
								hard, I could really use you at the 10 o’clock table. Yolanda
							</blockquote>
							<p>
								When somebody cancels on Friday night, the people who offered to
								be on call hear first. Walt’s van route only goes to volunteers
								you’ve cleared to drive.
							</p>
						</div>
					</div>
				</ForSection>
			</Threaded>

			<Threaded side="right">
				<ForSection
					title="Five files, three readers, and a report due Friday"
					lead="It’s the same year of work every time. Everyone asks about it a little differently, in their own template, and somebody loses a week pulling it out of files that don’t agree. Pick who’s asking."
				>
					<div css={reportCss}>
						<div role="group" aria-label="Who is asking" css={readersCss}>
							{(Object.keys(reports) as Array<ReportKey>).map((key) => (
								<Button
									key={key}
									size="sm"
									variant={key === reader ? 'primary' : 'secondary'}
									aria-pressed={key === reader}
									onClick={() => setReader(key)}
								>
									{reports[key].label}
								</Button>
							))}
						</div>
						<ul css={filesCss}>
							{files.map((file) => {
								const used = report.uses.includes(file.key)
								return (
									<li key={file.key} className={used ? 'used' : undefined}>
										<strong>{file.name}</strong>
										<span>
											{file.owner}
											{used ? ', used here' : ''}
										</span>
									</li>
								)
							})}
						</ul>
						<div aria-live="polite" css={sheetCss}>
							<p className="due">{report.due}</p>
							<h3>{report.asks}</h3>
							<p>{report.answer}</p>
							<dl>
								{report.figures.map(([label, value]) => (
									<div key={label}>
										<dt>{label}</dt>
										<dd>{value}</dd>
									</div>
								))}
							</dl>
						</div>
					</div>
					<p css={asideCss}>
						Nobody had to move into a new database for this. Yolanda still has
						her clipboard, the bookkeeper still codes spending to the grant it
						came from, and each number in the draft points back to the file it
						came out of.
					</p>
				</ForSection>
			</Threaded>

			<Threaded side="left">
				<ForSection
					tone="panel"
					title="The overhead line no funder wants to pay for"
					lead="Your board asks about it and your grants cap it. A good piece of it is logins: gifts in one, shifts in another, deadlines in a third, and a price that climbs as your donor list grows."
				>
					<ForLedger
						rows={[
							{
								name: 'Bloomerang CRM',
								price: 'Starting at $125/month, billed annually',
								job: 'Donor records, giving history, retention',
								instead:
									'A donor file that knows Ruth’s nickname, her cash gifts and what her last one paid for.',
							},
							{
								name: 'Little Green Light',
								price: '$45/month for up to 2,500 constituents',
								job: 'Gift entry, mail merges, acknowledgment letters',
								instead:
									'Letters with Saturday in them, drafted from the gift and waiting for a signature.',
							},
							{
								name: 'VolunteerHub',
								price:
									'Plus: starting at $143/mo, billed annually + set up fee',
								job: 'Shift sign-ups, reminders, hour tracking',
								instead:
									'Sign-ups by text, hours read off the sheet by the door, and a heads-up when a regular goes quiet.',
							},
							{
								name: 'Instrumentl',
								price:
									'Full Lifecycle: $999/month, paid upfront annually, up to 15 users',
								job: 'Finding grants, tracking awards and deadlines',
								instead:
									'A grant calendar that starts the report a month early, using the program files you already keep.',
							},
						]}
						keep={[
							'QuickBooks',
							'Stripe',
							'PayPal',
							'Google Workspace',
							'Microsoft 365',
							'Payroll',
						]}
						keepNote="Gifts still land in the same bank account, and your bookkeeper and auditor still work from the same books. Kody reads from them and writes back what you approve."
						sources={[
							{ label: 'Bloomerang', href: 'https://bloomerang.com/pricing/' },
							{
								label: 'Little Green Light',
								href: 'https://www.littlegreenlight.com/pricing/',
							},
							{
								label: 'VolunteerHub',
								href: 'https://volunteerhub.com/pricing',
							},
							{
								label: 'Instrumentl',
								href: 'https://www.instrumentl.com/pricing',
							},
						]}
					/>
				</ForSection>
			</Threaded>

			<div css={threadedCss}>
				<svg viewBox="0 0 100 90" aria-hidden="true" css={knotCss}>
					<path d="M50 -4C50 14 52 24 50 38C44 18 14 20 18 44C21 62 40 70 50 82C60 70 79 62 82 44C86 20 56 18 50 38" />
				</svg>
				<ForClose
					slug="nonprofits"
					title="Write to last week’s donors first"
					prompt="I run a small food pantry. Pull last week’s gifts from Stripe and the check log in our Google Sheet, then match them to what we did on Saturday using Yolanda’s pantry notes. Draft a thank-you to each donor that says what their gift paid for, uses the name they go by, and keeps our receipt wording exactly. Never name a family we serve. Put the drafts in a Google Doc for me to sign."
				/>
			</div>
		</ForPage>
	)
}

const sectionPad = `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`

const layPaper = keyframes({ from: { opacity: 0, translate: '0 9px' } })
const paperCss: CSSObject = { animation: `${layPaper} .46s ease-out backwards` }
const draw = keyframes({
	from: { strokeDasharray: 1, strokeDashoffset: 1 },
	to: { strokeDasharray: 1, strokeDashoffset: 0 },
})
const visualCss: CSSObject = {
	position: 'relative',
	width: '100vw',
	marginLeft: 'calc(50% - 50vw)',
	// Cancels the hero's own bottom padding so the thread reaches the edge.
	marginBottom: `calc(-1 * clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 2)))`,
}
const drawingCss: CSSObject = {
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'& text': { textAnchor: 'middle', fill: colors.text },
	'& .stop': { fontWeight: 650, fontSize: 21 },
	'& .when': { fontSize: 18, fill: colors.textMuted },
	'& .thread': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 3.5,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
		animation: `${draw} 4.5s cubic-bezier(.45, .1, .4, 1) backwards`,
	},
}
// Hidden without `display: none`, which would replay the drawing on resize.
const tuckedCss: CSSObject = {
	visibility: 'hidden',
	position: 'absolute',
	top: 0,
	left: 0,
}
const wideCss: CSSObject = {
	display: 'block',
	'@media (max-width: 900px)': tuckedCss,
	'@media (max-width: 1150px)': {
		'& .stop': { fontSize: 23 },
		'& .when': { fontSize: 20.5 },
		'& .thread': { strokeWidth: 4.8 },
	},
	'@media (min-width: 1700px)': { '& .thread': { strokeWidth: 2.7 } },
}
const tallCss: CSSObject = {
	display: 'block',
	maxWidth: '30rem',
	marginInline: 'auto',
	'@media (min-width: 900.02px)': tuckedCss,
	'& .stop': { fontWeight: 650, fontSize: 15 },
	'& .when': { fontSize: 14 },
	'& .thread': { strokeWidth: 3 },
}

const threadedCss: CSSObject = {
	position: 'relative',
	'& > section > div': { position: 'relative', zIndex: 1 },
}
const lineCss: CSSObject = {
	fill: 'none',
	stroke: 'var(--for-accent)',
	strokeWidth: 3.5,
	strokeLinecap: 'round',
	strokeLinejoin: 'round',
	vectorEffect: 'non-scaling-stroke',
}
const runCss: CSSObject = {
	position: 'absolute',
	inset: 0,
	display: 'grid',
	gridTemplateRows: `${sectionPad} minmax(0, 1fr) ${sectionPad}`,
	pointerEvents: 'none',
	'& svg': {
		display: 'block',
		width: '100%',
		height: '100%',
		minHeight: 0,
		overflow: 'visible',
	},
	'& path': lineCss,
}
const knotCss: CSSObject = {
	position: 'absolute',
	top: 0,
	left: '50%',
	height: `calc(${sectionPad} * .84)`,
	transform: 'translateX(-50%)',
	overflow: 'visible',
	'& path': { ...lineCss, fill: sun },
}

const letterCss: CSSObject = {
	display: 'grid',
	maxWidth: '66rem',
	'& > div:first-of-type .line': { paddingTop: spacing['2xl'] },
	'@media (min-width: 760.02px)': {
		'& > div:first-of-type .from': { alignSelf: 'end' },
	},
	'& > div:last-of-type .line': { paddingBottom: spacing['2xl'] },
}
const letterRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)',
	columnGap: spacing.xl,
	'& .line': {
		padding: `${spacing.md} clamp(${spacing.lg}, 5vw, calc(${spacing.xl} * 2))`,
		background: 'light-dark(oklch(1 0 0), oklch(0.29 0.025 235))',
		fontSize: 'clamp(1.1rem, 1.7vw, 1.3rem)',
		lineHeight: 1.5,
	},
	'& .from': {
		position: 'relative',
		alignSelf: 'center',
		paddingBlock: spacing.md,
		fontSize: '.95rem',
		color: colors.textMuted,
	},
	// A stitch tacks each note to the line it explains.
	'& .from::before': {
		content: '""',
		position: 'absolute',
		top: 'calc(50% - 1.5px)',
		right: `calc(100% + ${spacing.sm})`,
		width: '2.6rem',
		height: 3,
		borderRadius: 2,
		background: 'var(--for-accent)',
	},
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& .from::before': { display: 'none' },
		background: 'light-dark(oklch(1 0 0), oklch(0.29 0.025 235))',
		'& .line': { paddingBottom: spacing.xs },
		'& .from': { padding: `0 ${spacing.lg} ${spacing.md}` },
		'&:last-of-type .line': { paddingBottom: `${spacing.xs} !important` },
		'&:last-of-type .from': { paddingBottom: spacing.xl },
	},
}
const signatureCss: CSSObject = {
	display: 'block',
	width: '11rem',
	overflow: 'visible',
	marginBottom: spacing.sm,
	'& path': { ...lineCss, strokeWidth: 2.5 },
}

const splitCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const volunteersCss: CSSObject = { ...splitCss, alignItems: 'center' }
const rosterCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '8.5rem minmax(0, 1fr)',
		alignItems: 'center',
		gap: spacing.md,
	},
	'& p': { display: 'grid', lineHeight: 1.35 },
	'& span': { fontSize: '.9rem', color: colors.textMuted },
	'& .key': { gridTemplateColumns: 'minmax(0, 1fr)' },
	'& svg': { display: 'block', width: '100%', overflow: 'visible' },
	'& .stitch': {
		stroke: 'var(--for-accent)',
		strokeWidth: 5,
		strokeLinecap: 'round',
	},
	'& .missed': { fill: colors.textMuted },
	'@media (max-width: 520px)': {
		'& li': { gridTemplateColumns: 'minmax(0, 1fr)', gap: spacing.xs },
	},
}
const nudgeCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& > p': { color: colors.textMuted },
}
const textCss: CSSObject = {
	padding: `${spacing.md} ${spacing.lg}`,
	borderRadius: '1.3rem 1.3rem .3rem 1.3rem',
	background: sun,
	color: colors.text,
	fontSize: '1.08rem',
	lineHeight: 1.5,
}

const reportCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)',
	gap: `${spacing.lg} clamp(${spacing.lg}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const readersCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const filesCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gap: spacing.lg,
	paddingBlock: spacing.md,
	// The files hang on a length of the same thread.
	'&::before': {
		content: '""',
		position: 'absolute',
		insetBlock: 0,
		left: 8,
		width: 3,
		borderRadius: 2,
		background: 'var(--for-accent)',
	},
	'& li': {
		position: 'relative',
		display: 'grid',
		paddingLeft: `calc(${spacing.xl} + ${spacing.sm})`,
		lineHeight: 1.4,
		color: colors.textMuted,
	},
	'& li::before': {
		content: '""',
		position: 'absolute',
		left: 0,
		top: '.25rem',
		width: 19,
		height: 19,
		boxSizing: 'border-box',
		borderRadius: '50%',
		border: '3px solid var(--for-accent)',
		background: 'var(--for-paper)',
		transition: 'background .25s ease',
	},
	'& .used::before': { background: 'var(--for-accent)' },
	'& .used strong': { color: colors.text },
	'& strong': { fontWeight: 600 },
	'& span': { fontSize: '.92rem' },
}
const sheetCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minHeight: '33.25rem',
	boxSizing: 'border-box',
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	background: 'light-dark(oklch(1 0 0), oklch(0.29 0.025 235))',
	'& .due': { fontWeight: 600, color: 'var(--for-accent)' },
	'& h3': { fontSize: '1.4rem', fontWeight: 650, lineHeight: 1.25 },
	'& dl > div': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.sm,
		borderTop: '1px solid var(--for-line)',
	},
	'& dd': { fontWeight: 650, fontVariantNumeric: 'tabular-nums' },
}
const asideCss: CSSObject = {
	maxWidth: '44rem',
	fontSize: '1.08rem',
	color: colors.textMuted,
}
