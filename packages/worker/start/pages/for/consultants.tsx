/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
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
	accent: ['oklch(0.42 0.085 200)', 'oklch(0.83 0.09 192)'],
	paper: ['oklch(0.98 0.005 200)', 'oklch(0.2 0.02 215)'],
	panel: ['oklch(0.93 0.022 195)', 'oklch(0.25 0.03 210)'],
}

const ink = 'oklch(0.27 0.035 220)'
const signal = 'oklch(0.68 0.19 38)'

/** Rounded to one decimal so server and client draw the same teeth. */
function gearPath(radius: number, teeth: number) {
	const points: Array<string> = []
	for (let tooth = 0; tooth < teeth; tooth++) {
		for (const [offset, r] of [
			[0, radius - 5],
			[0.22, radius - 5],
			[0.34, radius + 5],
			[0.66, radius + 5],
			[0.78, radius - 5],
		] as const) {
			const angle = ((tooth + offset) / teeth) * Math.PI * 2
			points.push(
				`${(Math.cos(angle) * r).toFixed(1)} ${(Math.sin(angle) * r).toFixed(1)}`,
			)
		}
	}
	return `M${points.join('L')}Z`
}

/** Page 34 of a deck, given a body, a plotter arm and gears. */
function SlideMachine() {
	return (
		<svg
			viewBox="0 0 760 650"
			role="img"
			aria-label="A two-by-two matrix slide from a consulting deck, rebuilt as a machine. A plotter arm moves one item into the Start here corner, gears turn behind a window, and a printed ticket gives Maren her Monday job."
			css={machineCss}
		>
			<rect y="478" width="760" height="172" rx="16" className="table" />
			<g transform="rotate(-8 330 260)" className="sheet">
				<rect x="34" y="62" width="560" height="380" />
				<path d="M62 100H300M62 124H240" />
			</g>
			<g transform="rotate(-4 330 260)" className="sheet">
				<rect x="50" y="62" width="560" height="380" />
				<path d="M78 90H350" />
			</g>

			<path d="M100 470H156V500H100ZM566 470H622V500H566Z" fill={ink} />
			<path d="M70 80 104 56H674L640 80Z" fill="oklch(0.6 0.085 200)" />
			<path d="M640 80 674 56V456L640 480Z" fill="oklch(0.36 0.07 205)" />
			<path
				d="M658 262H704V356"
				fill="none"
				stroke={ink}
				strokeWidth="26"
				strokeLinejoin="round"
			/>
			<path
				d="M658 262H704V356"
				fill="none"
				stroke="oklch(0.78 0.02 210)"
				strokeWidth="14"
				strokeLinejoin="round"
			/>
			<rect x="686" y="340" width="62" height="34" rx="17" fill={signal} />

			<rect
				x="70"
				y="80"
				width="570"
				height="400"
				fill="oklch(0.44 0.085 202)"
			/>
			<rect
				x="84"
				y="94"
				width="542"
				height="372"
				fill="oklch(0.99 0.004 200)"
			/>
			<text x="110" y="138" className="title">
				Fix reordering before routes
			</text>

			<path d="M112 164H360V290H112Z" fill="oklch(0.92 0.055 60)" />
			<path
				d="M360 164H604V290H360ZM112 290H360V416H112Z"
				fill="oklch(0.95 0.012 200)"
			/>
			<path
				d="M360 164V416M112 290H604"
				stroke="oklch(0.55 0.04 215)"
				strokeWidth="3"
			/>
			<g fill="oklch(0.62 0.05 210)">
				<circle cx="412" cy="204" r="12" />
				<circle cx="566" cy="252" r="12" />
				<circle cx="180" cy="326" r="12" />
				<circle cx="246" cy="350" r="12" />
			</g>
			<text x="126" y="272" className="label">
				Start here
			</text>
			<text x="126" y="398" className="label">
				Fit in
			</text>
			<text x="446" y="214" className="label">
				Plan
			</text>

			<rect x="378" y="306" width="212" height="96" rx="10" fill={ink} />
			<g transform="translate(426 356)">
				<g css={gearCss}>
					<path d={gearPath(31, 12)} fill={signal} />
					<circle r="10" fill={ink} />
				</g>
			</g>
			<g transform="translate(485 344)">
				<g css={gearBackCss}>
					<path d={gearPath(22, 9)} fill="oklch(0.8 0.06 195)" />
					<circle r="7" fill={ink} />
				</g>
			</g>
			<g transform="translate(544 359)">
				<g css={gearCss}>
					<path d={gearPath(29, 11)} fill="oklch(0.86 0.12 85)" />
					<circle r="9" fill={ink} />
				</g>
			</g>

			<path
				d="M104 164H612M104 416H612"
				stroke={ink}
				strokeWidth="8"
				strokeLinecap="round"
			/>
			<g css={gantryCss}>
				<path d="M310 156V424" stroke={ink} strokeWidth="12" />
				<path d="M310 156V424" stroke="oklch(0.78 0.02 210)" strokeWidth="5" />
				<path d="M290 152H330V176H290ZM290 404H330V428H290Z" fill={ink} />
				<g css={carriageCss}>
					<rect x="280" y="184" width="60" height="50" rx="8" fill={ink} />
					<circle cx="310" cy="209" r="18" fill={signal} />
				</g>
			</g>
			<text x="580" y="454" className="folio">
				34
			</text>

			<path
				d="M140 446H452"
				stroke={ink}
				strokeWidth="12"
				strokeLinecap="round"
			/>
			<svg x="150" y="446" width="292" height="190">
				<g css={ticketCss}>
					<path
						d="M0 0H292V164L274 176 256 164 238 176 220 164 201 176 183 164 165 176 146 164 128 176 110 164 91 176 73 164 55 176 37 164 18 176 0 164Z"
						fill="oklch(0.97 0.035 90)"
					/>
					<path d="M0 0H292V12H0Z" fill="oklch(0.27 0.035 220 / .18)" />
					<text x="22" y="56" className="ticket">
						Maren, for Monday
					</text>
					<text x="22" y="98" className="job">
						Aisle 9: reorder at
					</text>
					<text x="22" y="136" className="job">
						40 cases, was 65
					</text>
				</g>
			</svg>
		</svg>
	)
}

/** `x` is effort and `y` is value, both out of 100. */
const initiatives = [
	{ id: 'A', name: 'Reset reorder points', owner: 'Maren', x: 20, y: 72 },
	{ id: 'B', name: 'Rebid the freight', owner: 'Oskar', x: 65, y: 84 },
	{ id: 'C', name: 'Merge two routes', owner: 'Luis', x: 38, y: 61 },
	{ id: 'D', name: 'Tier customer prices', owner: 'Joan', x: 82, y: 72 },
	{ id: 'E', name: 'Cross-train the dock', owner: 'Dev', x: 24, y: 34 },
	{ id: 'F', name: 'Fix the phone tree', owner: 'Joan', x: 67, y: 27 },
] as const
type InitiativeId = (typeof initiatives)[number]['id']

const events: ReadonlyArray<{
	id: string
	label: string
	shift: Partial<Record<InitiativeId, readonly [x: number, y: number]>>
}> = [
	{
		id: 'diesel',
		label: 'Diesel goes up',
		shift: { C: [-23, 25] },
	},
	{
		id: 'buyer',
		label: 'The head buyer quits',
		shift: { A: [43, -11], E: [-10, 27] },
	},
	{
		id: 'contract',
		label: 'The freight contract is up',
		shift: { B: [-26, 8] },
	},
]

function LiveMatrix() {
	const [happened, setHappened] = useState<ReadonlyArray<string>>([])
	const placed = initiatives
		.map((item) => {
			let { x, y }: { x: number; y: number } = item
			for (const event of events) {
				const shift = event.shift[item.id]
				if (!shift || !happened.includes(event.id)) continue
				x += shift[0]
				y += shift[1]
			}
			const moved = x !== item.x || y !== item.y
			return { ...item, x, y, from: item, moved, first: y > 50 && x < 50 }
		})
		.sort((a, b) => b.y - b.x - (a.y - a.x))
	const agenda = placed.filter((item) => item.first)

	return (
		<div css={liveCss}>
			<div css={plotWrapCss}>
				<p css={yAxisCss}>More value</p>
				<div css={plotCss}>
					<span className="corner start">Start here</span>
					<span className="corner plan">Plan properly</span>
					<span className="corner fit">Fit in</span>
					<span className="corner leave">Leave alone</span>
					{placed
						.filter((item) => item.moved)
						.map((item) => (
							<span
								key={`${item.id}-ghost`}
								className="ghost"
								aria-hidden
								style={{ left: `${item.from.x}%`, bottom: `${item.from.y}%` }}
							/>
						))}
					{initiatives.map(({ id }) => {
						const item = placed.find((candidate) => candidate.id === id)
						if (!item) return null
						return (
							<span
								key={id}
								className={item.first ? 'pin first' : 'pin'}
								style={{ left: `${item.x}%`, bottom: `${item.y}%` }}
							>
								<b>{id}</b>
								<i>{item.name}</i>
							</span>
						)
					})}
				</div>
				<p css={xAxisCss}>More effort</p>
			</div>
			<div css={controlsCss}>
				<div css={eventsCss}>
					<h3 id="matrix-events">Something happens at the client</h3>
					<div role="group" aria-labelledby="matrix-events">
						{events.map((event) => {
							const on = happened.includes(event.id)
							return (
								<Button
									key={event.id}
									size="sm"
									variant={on ? 'primary' : 'secondary'}
									aria-pressed={on}
									onClick={() =>
										setHappened(
											on
												? happened.filter((id) => id !== event.id)
												: [...happened, event.id],
										)
									}
								>
									{event.label}
								</Button>
							)
						})}
					</div>
				</div>
				<div css={agendaCss} aria-live="polite">
					<h3>Monday’s ops meeting</h3>
					<ol>
						{agenda.map((item) => (
							<li key={item.id}>
								<b>{item.id}</b>
								<span>{item.name}</span>
								<em>{item.owner}</em>
							</li>
						))}
					</ol>
					<p>
						{happened.length === 0
							? 'This is the order you recommended on the last day.'
							: 'Re-scored with your weights. The hollow rings show where your deck had them.'}
					</p>
				</div>
			</div>
		</div>
	)
}

/** A drafting template: one plate of shapes, traced for every client. */
function MethodStencil() {
	return (
		<svg
			viewBox="0 0 560 420"
			role="img"
			aria-label="A drafting stencil with a two-by-two, a funnel, a dial and a staircase cut out of it, half traced in pencil below the plate"
			css={stencilCss}
		>
			<path
				fillRule="evenodd"
				className="plate"
				d="M22 30H538A14 14 0 0 1 552 44V322A14 14 0 0 1 538 336H22A14 14 0 0 1 8 322V44A14 14 0 0 1 22 30ZM50 84V156H122V84ZM134 84V156H206V84ZM50 168V240H122V168ZM134 168V240H206V168ZM246 84 316 164V240H352V164L422 84ZM508 84H458V240H508V196H476V188H508V144H476V136H508ZM50 272V304H270V272ZM318 288A16 16 0 1 0 350 288 16 16 0 1 0 318 288ZM374 288A16 16 0 1 0 406 288 16 16 0 1 0 374 288Z"
			/>
			<path
				className="ticks"
				d="M30 30V46M50 30V40M70 30V40M90 30V40M110 30V46M130 30V40M150 30V40M170 30V40M190 30V46M210 30V40M230 30V40M250 30V40M270 30V46M290 30V40M310 30V40M330 30V40M350 30V46M370 30V40M390 30V40M410 30V40M430 30V46M450 30V40M470 30V40M490 30V40M510 30V46M530 30V40"
			/>
			<path className="trace" d="M50 84H122V156H50ZM134 84H206V156H134Z" />
			<path
				className="trace"
				d="M50 168H122V240H50ZM134 168H206V240H134ZM246 84H422L352 164V240H316V164Z"
			/>
			<path className="fill" d="M54 88H118V152H54Z" />
			<g transform="translate(330 262) rotate(38)">
				<path d="M0-13H168V13H0Z" fill={signal} />
				<path d="M168-13H186V13H168Z" fill="oklch(0.8 0.02 210)" />
				<path
					d="M186-13H200A13 13 0 0 1 200 13H186Z"
					fill="oklch(0.55 0.1 15)"
				/>
				<path d="M0-13V13L-32 0Z" fill="oklch(0.88 0.05 75)" />
				<path d="M-22-4V4L-32 0Z" fill={ink} />
			</g>
		</svg>
	)
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="consultants"
				action="Turn a framework into a tool"
				lead="Your recommendation was right. Then you rolled off, diesel went up, and page 34 stayed exactly as you left it. Tell your agent how your framework thinks, and Kody runs it as a working tool your client can use on a Monday morning."
				visual={<SlideMachine />}
			/>

			<ForSection
				tone="panel"
				title="It’s month six. The matrix still has opinions."
				lead="A food wholesaler paid you to decide what to fix first. This is the 2x2 you left them. Change what’s going on at the client and watch the order change with it."
			>
				<LiveMatrix />
			</ForSection>

			<section css={[wrapCss, interviewsCss]}>
				<div css={interviewsHeadCss}>
					<h2>Twenty-three interviews in, someone asks “who said that?”</h2>
					<p>
						You know the quote. It’s in a transcript, or the notebook, or the
						margin of the interview guide. Say how you code your notes, and
						every call gets sorted against your issue tree the same afternoon.
						By interview nine you know which hypothesis to push on in interview
						ten.
					</p>
				</div>
				<div css={evidenceCss}>
					<ul>
						<li>
							<p>
								“We’ve got the stock. <mark>I just can’t trust the count</mark>,
								so I order more to be safe.”
							</p>
							<span>Buyer, interview 4</span>
						</li>
						<li>
							<p>
								“Honestly? <mark>I keep my own spreadsheet.</mark> Everyone up
								here does.”
							</p>
							<span>Branch manager, interview 11</span>
						</li>
						<li>
							<p>
								“The system says 60, <mark>I walk back there and it’s 12.</mark>
								”
							</p>
							<span>Night shift lead, interview 17</span>
						</li>
					</ul>
					<div css={findingCss}>
						<h3>The purchasing problem is really a counting problem.</h3>
						<p>
							Raised in 14 of 23 interviews, at every branch. The CFO sees it
							differently, and that’s worth a call before the steering
							committee.
						</p>
						<p>
							Quotes carry a role and never a name, because that’s what you
							promised in the room.
						</p>
					</div>
				</div>
			</section>

			<ForSection
				tone="panel"
				title="You’ve been giving your method away as an appendix"
				lead="The diagnostic you’ve sharpened over forty engagements is the valuable part. Keep one master version with your questions, weights and thresholds. Each client gets a cut that speaks their language, and you can charge for it after the project ends."
			>
				<div css={methodCss}>
					<MethodStencil />
					<div>
						<p css={questionCss}>You always ask: “Where does the work wait?”</p>
						<dl css={clientsCss}>
							<div>
								<dt>A foundry</dt>
								<dd>
									Castings sit at inspection. The shift lead taps a count on the
									tablet by the line, and the plant manager sees the queue
									before it eats a delivery date.
								</dd>
							</div>
							<div>
								<dt>A dental group</dt>
								<dd>
									Hygiene runs on time and the exam doesn’t. Six office managers
									get a short note on the first of the month with the chair
									hours they lost and where.
								</dd>
							</div>
							<div>
								<dt>A credit union</dt>
								<dd>
									Loan files wait on one missing pay stub. The branch gets a
									text on day two, instead of a finding in your next assessment.
								</dd>
							</div>
						</dl>
					</div>
				</div>
			</ForSection>

			<section css={[wrapCss, unbilledCss]}>
				<h2>The part of the engagement you do on the train</h2>
				<div>
					<h3>“Following up on item 14”</h3>
					<p>
						The general ledger extract is on its third ask. The data request
						list knows what arrived, notices the file is missing two entities,
						and writes to the controller’s analyst, who actually has it.
					</p>
					<h3>Friday’s status page</h3>
					<p>
						Your workplan, the week’s calls and the open decisions become one
						honest page in the client’s template. If the timeline slipped, it
						says amber and it says why.
					</p>
					<h3>“Could you also take a quick look at pricing?”</h3>
					<p>
						It’s a friendly ask in a hallway, and it’s eleven days of work. You
						forward the note and get back the clause in your SOW, what the extra
						work costs at your rates, and a gracious reply to edit.
					</p>
				</div>
			</section>

			<ForSection
				tone="panel"
				title="What a two-person firm rents before it bills a day"
				lead="An assessment builder, a scorecard, a research library, a whiteboard. Each one holds a slice of how you think, inside somebody else’s template."
			>
				<ForLedger
					rows={[
						{
							name: 'Pointerpro',
							price: 'Core: $279/month or $2,799/year, 1 user',
							job: 'Client assessments that generate a branded report',
							instead:
								'Your diagnostic, scored your way, that keeps re-scoring as the client’s numbers change.',
						},
						{
							name: 'ScoreApp',
							price: 'Business: $99/month billed monthly, 3 users',
							job: 'Quiz-style scorecards that bring in leads',
							instead:
								'A short version of your real diagnostic on your site. You walk into the first call already knowing where it hurts.',
						},
						{
							name: 'Dovetail',
							job: 'Transcripts, tags and themes from interviews',
							instead:
								'Interviews sorted into your issue tree, with the quote, the role and the dissent attached to every finding.',
						},
						{
							name: 'Miro',
							price: 'Business: $20/month per member, billed yearly',
							job: 'Workshop boards, sticky notes, 2x2 templates',
							instead:
								'A prioritization session that ends as a scored list with owners. No photographing the wall.',
						},
					]}
					keep={[
						'PowerPoint',
						'Excel',
						'Google Workspace',
						'Microsoft 365',
						'Zoom',
						'QuickBooks',
					]}
					keepNote="The steering committee still gets slides, the model still lives in Excel, and your invoices still go out of QuickBooks. Kody works through all of it, including whatever system your client already runs."
					sources={[
						{ label: 'Pointerpro', href: 'https://pointerpro.com/pricing/' },
						{ label: 'ScoreApp', href: 'https://www.scoreapp.com/pricing/' },
						{ label: 'Miro', href: 'https://miro.com/pricing/' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="consultants"
				title="Pick the slide clients always ask about later"
				prompt="I’m an independent operations consultant. I’m attaching the prioritization 2x2 from my last deck and the Excel sheet behind it. Turn it into a small tool my client can open: same criteria, same weights, but they can update the inputs and see what moves. Every Monday, email their ops lead the top three with an owner next to each. Interview me about how I score effort first, because half of that is in my head."
			/>
		</ForPage>
	)
}

const slideIn = keyframes({ from: { transform: 'translateX(225px)' } })
const settle = keyframes({ from: { transform: 'translateY(60px)' } })
const turn = keyframes({ from: { transform: 'rotate(300deg)' } })
const turnBack = keyframes({ from: { transform: 'rotate(-420deg)' } })
const feed = keyframes({ from: { transform: 'translateY(-180px)' } })
const ease = 'cubic-bezier(.5, 0, .2, 1)'
const gantryCss: CSSObject = {
	animation: `${slideIn} 1.7s ${ease} .4s backwards`,
}
const carriageCss: CSSObject = {
	animation: `${settle} 1s ${ease} 1.3s backwards`,
}
const gearCss: CSSObject = { animation: `${turn} 2.9s ${ease} .4s backwards` }
const gearBackCss: CSSObject = {
	animation: `${turnBack} 2.9s ${ease} .4s backwards`,
}
const ticketCss: CSSObject = {
	animation: `${feed} 1.1s ${ease} 2.3s backwards`,
}
const machineCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& .table': {
		fill: 'light-dark(oklch(0.87 0.045 195), oklch(0.33 0.05 205))',
	},
	'& .sheet rect': {
		fill: 'light-dark(oklch(0.995 0.002 200), oklch(0.78 0.015 210))',
		stroke: 'oklch(0.6 0.03 210 / .5)',
		strokeWidth: 2,
	},
	'& .sheet path': { stroke: 'oklch(0.7 0.03 210)', strokeWidth: 8 },
	'& text': { fontFamily: 'var(--font-display)', fill: ink },
	'& .title': { fontSize: 32, fontWeight: 700, letterSpacing: '-0.02em' },
	'& .label': { fontSize: 28, fontWeight: 600 },
	'& .folio': { fontSize: 28, fill: 'oklch(0.48 0.03 215)' },
	'& .ticket': { fontSize: 29, fontWeight: 700 },
	'& .job': { fontSize: 28 },
}

const liveCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const plotWrapCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	fontSize: '.95rem',
	fontWeight: 600,
}
const yAxisCss: CSSObject = { '&::before': { content: '"↑ "' } }
const xAxisCss: CSSObject = {
	textAlign: 'right',
	'&::after': { content: '" →"' },
}
const plotCss: CSSObject = {
	position: 'relative',
	aspectRatio: '1.25',
	border: `2px solid ${colors.text}`,
	background: `linear-gradient(${colors.text}, ${colors.text}) 50% 0 / 2px 100% no-repeat, linear-gradient(${colors.text}, ${colors.text}) 0 50% / 100% 2px no-repeat, linear-gradient(light-dark(oklch(0.93 0.06 65), oklch(0.36 0.07 50)) 0 0) 0 0 / 50% 50% no-repeat, ${colors.surface}`,
	'& .corner': {
		position: 'absolute',
		padding: `${spacing.xs} ${spacing.sm}`,
		fontWeight: 600,
		fontSize: '.95rem',
		color: colors.textMuted,
	},
	'& .start': { top: 0, left: 0, color: colors.text },
	'& .plan': { top: 0, right: 0 },
	'& .fit': { bottom: 0, left: 0 },
	'& .leave': { bottom: 0, right: 0 },
	'& .ghost': {
		position: 'absolute',
		width: '2rem',
		height: '2rem',
		boxSizing: 'border-box',
		border: `2px dashed ${colors.textMuted}`,
		borderRadius: '50%',
		transform: 'translate(-50%, 50%)',
	},
	'& .pin': {
		position: 'absolute',
		width: '2rem',
		height: '2rem',
		transform: 'translate(-50%, 50%)',
		transition: `left .8s ${ease}, bottom .8s ${ease}`,
	},
	'& .pin b': {
		display: 'grid',
		placeItems: 'center',
		height: '100%',
		borderRadius: '50%',
		background: 'oklch(0.42 0.06 210)',
		color: 'oklch(0.99 0 0)',
		transition: 'background .5s, color .5s',
	},
	'& .first b': { background: signal, color: 'oklch(0.2 0.03 40)' },
	'& .pin i': {
		position: 'absolute',
		top: '100%',
		left: '50%',
		transform: 'translateX(-50%)',
		whiteSpace: 'nowrap',
		fontStyle: 'normal',
		fontSize: '.88rem',
		fontWeight: 550,
	},
	'@media (max-width: 700px)': {
		aspectRatio: '1',
		'& .pin i': { display: 'none' },
	},
}
const controlsCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	alignContent: 'center',
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
}
const eventsCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& > div': { display: 'flex', flexWrap: 'wrap', gap: spacing.sm },
}
const agendaCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minHeight: '18.5rem',
	'& ol': { borderTop: `2px solid ${colors.text}` },
	'& li': {
		display: 'grid',
		gridTemplateColumns: '1.5rem minmax(0, 1fr) auto',
		gap: spacing.sm,
		paddingBlock: spacing.sm,
		borderBottom: '1px solid var(--for-line)',
		fontSize: '1.08rem',
	},
	'& li b': { color: 'var(--for-accent)' },
	'& em': { fontStyle: 'normal', color: colors.textMuted },
	'& > p': { color: colors.textMuted },
}

const bandPadding = `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`
const bigHeadingCss: CSSObject = {
	fontSize: 'clamp(2rem, 4vw, 3.1rem)',
	fontWeight: 700,
	lineHeight: 1.06,
	letterSpacing: '-0.03em',
}
const interviewsCss: CSSObject = {
	display: 'grid',
	gap: `calc(${spacing.xl} * 2)`,
	paddingBlock: bandPadding,
}
const interviewsHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing.md} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'end',
	'& h2': bigHeadingCss,
	'& p': { fontSize: '1.08rem', color: colors.textMuted },
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const evidenceCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	'& > ul': { display: 'grid', gap: spacing.xl },
	'& li p': { fontSize: '1.15rem', lineHeight: 1.6 },
	'& li:nth-of-type(2)': { marginLeft: spacing.xl },
	'& li span': { fontSize: '.92rem', color: colors.textMuted },
	'& mark': {
		color: 'oklch(0.22 0.03 60)',
		background:
			'linear-gradient(oklch(0.89 0.14 88), oklch(0.89 0.14 88)) 0 0 / 100% 100% no-repeat',
		paddingInline: spacing.xs,
		boxDecorationBreak: 'clone',
	},
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const findingCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': {
		fontSize: 'clamp(1.8rem, 3.4vw, 2.7rem)',
		fontWeight: 680,
		lineHeight: 1.1,
		letterSpacing: '-0.025em',
		color: 'var(--for-accent)',
	},
	'& p': { maxWidth: '32rem', fontSize: '1.05rem' },
	'& p + p': { color: colors.textMuted },
}

const methodCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const stencilCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	transform: 'rotate(-3deg)',
	'& .plate': {
		fill: 'light-dark(oklch(0.62 0.1 195 / .8), oklch(0.7 0.1 192 / .75))',
	},
	'& .ticks': { stroke: ink, strokeWidth: 2 },
	'& .trace': {
		fill: 'none',
		stroke: colors.text,
		strokeWidth: 4,
		strokeLinejoin: 'round',
	},
	'& .fill': { fill: signal },
}
const questionCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: '1.5rem',
	fontWeight: 650,
	lineHeight: 1.25,
	paddingBottom: spacing.lg,
}
const clientsCss: CSSObject = {
	'& > div': {
		display: 'grid',
		gridTemplateColumns: '8.5rem minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.lg}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
	},
	'& dt': { fontWeight: 650, color: 'var(--for-accent)' },
	'@media (max-width: 560px)': {
		'& > div': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}

const unbilledCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 7vw, calc(${spacing['2xl']} * 2))`,
	paddingBlock: bandPadding,
	'& h2': bigHeadingCss,
	'& h3': { fontSize: '1.45rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': {
		paddingTop: spacing.sm,
		color: colors.textMuted,
		fontSize: '1.05rem',
	},
	'& p + h3': { paddingTop: spacing.xl },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
