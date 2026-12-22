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

/** Blueback paper and navy ink; the folder and red tape bring the warmth. */
const palette: ForPalette = {
	accent: ['oklch(0.41 0.1 258)', 'oklch(0.82 0.08 250)'],
	paper: ['oklch(0.975 0.007 240)', 'oklch(0.195 0.022 258)'],
	panel: ['oklch(0.925 0.022 240)', 'oklch(0.24 0.03 258)'],
}

const tape = 'oklch(0.47 0.16 20)'
const tapeDark = 'oklch(0.38 0.135 20)'
const ink = 'oklch(0.27 0.045 258)'
const manila = 'oklch(0.86 0.062 86)'

const unroll = keyframes({ from: { clipPath: 'inset(0 0 100% 0)' } })
const check = keyframes({ from: { strokeDashoffset: 1 } })
const folderCss: CSSObject = {
	filter:
		'drop-shadow(1px 5px 4px rgb(0 0 0 / .08)) drop-shadow(5px 17px 15px rgb(0 0 0 / .13))',
	'& .check': {
		strokeDasharray: 1,
		animation: `${check} .36s ease-out backwards`,
	},
	display: 'block',
	width: '100%',
	maxWidth: '33rem',
	marginInline: 'auto',
	height: 'auto',
	overflow: 'visible',
	fontFamily: 'var(--font-body)',
	'& .strong': { fontWeight: 650 },
	'& .display': { fontFamily: 'var(--font-display)', fontWeight: 700 },
	'& .ribbon': {
		animation: `${unroll} 1.5s cubic-bezier(.3, 0, .2, 1) backwards`,
	},
}

/** Ribbon position for a day counted from service: sixteen units a day. */
const ribbonY = (day: number) => 150 + day * 16

const folderNotes = [
	['Conflicts cleared', 'by you, Jun 15'],
	['Engagement signed', 'retainer in trust'],
	['Answer, second draft', 'waiting on your edits'],
] as const

function MatterFolder() {
	return (
		<svg
			viewBox="0 0 480 610"
			role="img"
			aria-label="A manila folder for Pell Masonry adv. Ostrowski, tied with cord. A red ribbon counts from service on Monday, June 14, to a draft on June 25 and an answer due Tuesday, July 6."
			css={folderCss}
		>
			<path
				d="M26 540V52Q26 40 38 40H206Q214 40 218 47L232 72H442Q454 72 454 84V540Z"
				fill="oklch(0.75 0.07 80)"
			/>
			<g transform="rotate(1.2 350 80)">
				<rect
					x="246"
					y="46"
					width="196"
					height="120"
					fill="oklch(0.7 0.07 245)"
				/>
				<path d="M262 60H426" stroke="oklch(0.55 0.08 250)" strokeWidth="2" />
			</g>
			<rect
				x="238"
				y="62"
				width="200"
				height="110"
				fill="oklch(0.985 0.004 90)"
			/>
			<path
				d="M276 78H400M300 88H376M254 104H330"
				stroke="oklch(0.62 0.02 258)"
				strokeWidth="3"
			/>
			<text x="46" y="84" className="display" fontSize="24" fill={ink}>
				Pell Masonry
			</text>
			<rect
				x="14"
				y="116"
				width="452"
				height="430"
				rx="9"
				fill="oklch(0.2 0.03 60 / .22)"
				transform="translate(5 9)"
			/>
			<defs>
				<linearGradient id="case-stock" x2=".4" y2="1">
					<stop style={{ stopColor: 'oklch(.91 .048 90)' }} />
					<stop offset=".7" style={{ stopColor: manila }} />
					<stop offset="1" style={{ stopColor: 'oklch(.81 .07 79)' }} />
				</linearGradient>
			</defs>
			<rect
				x="14"
				y="112"
				width="452"
				height="430"
				rx="9"
				fill="url(#case-stock)"
			/>
			<path
				d="M20 114H458M22 523H458M22 531H458"
				stroke="white"
				strokeOpacity=".4"
				strokeWidth="1.5"
			/>
			<path
				d="M22 522H458M22 530H458"
				stroke="oklch(0.74 0.068 80)"
				strokeWidth="1.5"
			/>

			<g fill={ink}>
				<rect
					x="38"
					y="138"
					width="236"
					height="104"
					rx="2"
					fill="oklch(0.985 0.004 90)"
				/>
				<path d="M38 148H274" stroke="oklch(0.55 0.08 250)" strokeWidth="3" />
				<text x="54" y="180" className="display" fontSize="23">
					adv. Ostrowski
				</text>
				<text x="54" y="204" fontSize="19">
					No. 1:27-cv-00418
				</text>
				<text x="54" y="228" fontSize="19">
					Breach of contract
				</text>
				{folderNotes.map(([title, detail], index) => (
					<g key={title} transform={`translate(38 ${274 + index * 50})`}>
						<path
							d={index < 2 ? 'M2-6 9 2 22-15' : 'M3-6H21'}
							className="check"
							pathLength={1}
							style={{ animationDelay: `${0.55 + index * 0.4}s` }}
							fill="none"
							stroke={tape}
							strokeWidth="3.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
						<text x="34" className="strong" fontSize="19.5">
							{title}
						</text>
						<text x="34" y="21" fontSize="18.5">
							{detail}
						</text>
					</g>
				))}
			</g>

			<g className="ribbon">
				<path
					d="M312 112H448V606L380 582 312 606Z"
					fill="oklch(0.2 0.03 60 / .25)"
					transform="translate(4 5)"
				/>
				<path d="M308 112H444V602L376 578 308 602Z" fill={tape} />
				<path d="M430 112H444V602L430 597Z" fill={tapeDark} opacity=".55" />
				<path d="M308 112H444V120H308Z" fill={tapeDark} />
				<path
					d="M436 121V591L376 570L317 591"
					fill="none"
					stroke="white"
					strokeOpacity=".42"
					strokeDasharray="3 3"
				/>
				{Array.from({ length: 23 }, (_, day) => (
					<path
						key={day}
						d={`M308 ${ribbonY(day)}h${day === 0 || day === 11 || day === 22 ? 20 : 9}`}
						stroke="oklch(0.95 0.02 60)"
						strokeWidth={day === 0 || day === 11 || day === 22 ? 3 : 1.5}
					/>
				))}
				<g fill="oklch(0.99 0.005 60)" fontSize="19">
					<text x="334" y="157">
						Served
					</text>
					<text x="334" y="181" className="display" fontSize="22">
						Mon 6/14
					</text>
					<text x="334" y="333">
						Your draft
					</text>
					<text x="334" y="357" className="display" fontSize="22">
						Fri 6/25
					</text>
					<text x="334" y="509">
						Answer due
					</text>
					<text x="334" y="533" className="display" fontSize="22">
						Tue 7/6
					</text>
				</g>
			</g>

			<g
				fill="none"
				strokeLinecap="round"
				strokeLinejoin="round"
				transform="translate(0 12)"
			>
				<g
					stroke="oklch(0.2 0.03 60 / .28)"
					strokeWidth="5"
					transform="translate(2 5)"
				>
					<path d="M14 432C120 436 300 430 466 434" />
					<path d={bow} />
				</g>
				<g stroke={ink} strokeWidth="5">
					<path d="M14 432C120 436 300 430 466 434" />
					<path d="M14 440C120 442 300 438 466 442" />
					<path d={bow} />
				</g>
				<g stroke="oklch(0.5 0.07 258)" strokeWidth="1.4" strokeDasharray="3 6">
					<path d="M14 432C120 436 300 430 466 434" />
					<path d="M14 440C120 442 300 438 466 442" />
					<path d={bow} />
				</g>
			</g>
			<rect x="147" y="437" width="20" height="23" rx="8" fill={ink} />
			<path
				d="M153 441 161 456"
				stroke="oklch(0.5 0.07 258)"
				strokeWidth="1.6"
			/>
		</svg>
	)
}

const bow =
	'M157 436C130 398 82 396 80 420S128 448 157 436C184 398 234 396 236 420S186 448 157 436C150 462 128 480 104 492M157 436C164 464 184 484 206 498'

const conflictNames = [
	{
		name: 'Renata Voss',
		where: 'The caller',
		hit: 'Nothing under this name.',
	},
	{
		name: 'Renata Castellane',
		where: 'Maiden name, which she spelled out',
		hit: 'Nothing here either.',
	},
	{
		name: 'Harlan Voss',
		where: 'The husband',
		hit: 'Signed for a client in 2021, as managing member.',
		flag: true,
	},
	{
		name: 'Voss Paving, now HV Surfacing',
		where: 'His company, both names',
		hit: 'Your client. Lien matter, closed March 2022.',
		flag: true,
	},
] as const

const otherCalls = [
	{
		who: 'Boundary dispute with a neighbor',
		result:
			'Names checked, nothing found. A consult is held for Thursday at 2:30, and he’s been asked to send the survey.',
	},
	{
		who: 'Speeding ticket, wants a price',
		result:
			'You don’t take traffic. She got the two names you always give, politely, before she had to call back.',
	},
	{
		who: 'Adjuster on Pell Masonry',
		result:
			'Filed to the matter. He wants the change orders, so the request to your client is written and waiting for your okay.',
	},
] as const

type Kind = 'plain' | 'served' | 'counted' | 'passed' | 'due'
/** Days run from Sunday, June 6 (0) to Saturday, July 10, 2027 (34). */
const servedOptions = [
	{
		offset: 5,
		label: 'Friday, June 11',
		due: 'Friday, July 2',
		dueOffset: 26,
		note: 'Day 21 is an ordinary Friday, so that’s the date. It’s also the start of a long weekend, which is why your own reminder lands a week ahead.',
	},
	{
		offset: 6,
		label: 'Saturday, June 12',
		due: 'Tuesday, July 6',
		dueOffset: 30,
		note: 'Day 21 is a Saturday. Sunday is no good, Monday is the observed holiday, and the first day the clerk’s office is open is Tuesday.',
	},
	{
		offset: 8,
		label: 'Monday, June 14',
		due: 'Tuesday, July 6',
		dueOffset: 30,
		note: 'Day 21 is Monday, July 5. The Fourth falls on a Sunday in 2027, so Monday is the observed holiday and the date moves to Tuesday.',
	},
] as const

const calendarDays = Array.from({ length: 35 }, (_, offset) => ({
	offset,
	date: offset < 25 ? offset + 6 : offset - 24,
	month: offset < 25 ? 'June' : 'July',
	closed:
		offset % 7 === 0 || offset % 7 === 6 || offset === 12 || offset === 29,
}))

function kindOf(offset: number, served: number, due: number): Kind {
	if (offset === served) return 'served'
	if (offset === due) return 'due'
	if (offset < served || offset > due) return 'plain'
	return offset - served >= 21 ? 'passed' : 'counted'
}

function DeadlineCount() {
	const [choice, setChoice] = useState(2)
	const current = servedOptions[choice] ?? servedOptions[2]
	return (
		<div css={countCss}>
			<div css={countCopyCss}>
				<div css={{ display: 'grid', gap: spacing.sm }}>
					<p id="law-served">Your client was served on</p>
					<div role="group" aria-labelledby="law-served" css={choicesCss}>
						{servedOptions.map((option, index) => (
							<Button
								key={option.label}
								size="sm"
								variant={index === choice ? 'primary' : 'secondary'}
								aria-pressed={index === choice}
								onClick={() => setChoice(index)}
							>
								{option.label}
							</Button>
						))}
					</div>
				</div>
				<div aria-live="polite" css={dueCss}>
					<h3>
						Answer due <span>{current.due}</span>
					</h3>
					<p>{current.note}</p>
				</div>
			</div>
			<div
				role="img"
				aria-label={`June and July 2027. Served ${current.label}, twenty-one days counted, answer due ${current.due}.`}
				css={calendarCss}
			>
				{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
					<span key={day} css={weekdayCss}>
						{day}
					</span>
				))}
				{calendarDays.map((day) => {
					const kind = kindOf(day.offset, current.offset, current.dueOffset)
					const count = day.offset - current.offset
					return (
						<div
							key={day.offset}
							css={[dayCss, day.closed ? closedCss : undefined]}
						>
							<span className="date">
								{day.date === 1 || day.offset === 0
									? `${day.month.slice(0, 3)} ${day.date}`
									: day.date}
							</span>
							{kind === 'plain' ? null : (
								<span css={[bandCss, bandKinds[kind]]}>
									{kind === 'served'
										? 'Served'
										: kind === 'due'
											? 'Due'
											: kind === 'passed' && count > 21
												? null
												: count}
								</span>
							)}
						</div>
					)
				})}
			</div>
		</div>
	)
}

function Fill(props: { note: string; check?: boolean; children: ReactNode }) {
	return (
		<span css={[fillCss, props.check ? fillCheckCss : undefined]}>
			{props.children}
			<sup>{props.note}</sup>
		</span>
	)
}

const footnotes = [
	{
		title: 'Client and caption',
		body: 'Read off the complaint your client forwarded, LLC and all.',
	},
	{
		title: 'Scope',
		body: 'Your standard carve-out. It’s in all but two of the contract-defense letters you’ve sent.',
	},
	{
		title: 'Deposit',
		body: 'What you told Mr. Pell on the phone Tuesday.',
	},
	{
		title: 'Hourly rate',
		body: 'Check this one. The old form says $310, and you raised it to $340 in January.',
		check: true,
	},
] as const

/** Ten hours from 8 a.m., in tenths. `found` never made the timesheet. */
const blocks = [
	{ start: 4, length: 3, found: true },
	{ start: 10, length: 22, found: false },
	{ start: 34, length: 2, found: true },
	{ start: 48, length: 4, found: true },
	{ start: 55, length: 15, found: false },
	{ start: 75, length: 2, found: true },
	{ start: 93, length: 5, found: true },
] as const

const entries = [
	{
		hours: '0.3',
		text: 'Telephone conference with J. Pell regarding dates of change orders 3 and 4',
		from: 'Your call log, 8:24',
	},
	{
		hours: '0.2',
		text: 'Email to plaintiff’s counsel regarding proposed extension of time to answer',
		from: 'Sent mail, 11:26',
	},
	{
		hours: '0.4',
		text: 'Revise affirmative defenses, paragraphs 14 through 17',
		from: 'Two saved versions in Word',
	},
	{
		hours: '0.2',
		text: 'Telephone conference with insurance adjuster regarding tender of defense',
		from: 'Your call log, 3:30',
	},
	{
		hours: '0.5',
		text: 'Review change order correspondence and outline questions for client',
		from: 'Opened in the matter folder, 5:18',
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="law-firms"
				action="Open your first matter"
				lead="Your draft is due Friday. Day 21 falls on a holiday. Give your agent the firm’s calendar rules and it builds a timeline on Kody from the date of service, ready for you to check."
				visual={<MatterFolder />}
			/>

			<ForSection
				title="She called about a divorce while you were arguing a motion"
				lead="She needs a call back after three, on her cell. Your agent asks for names before details and flags two possible conflicts for you to review between hearings."
			>
				<div css={intakeCss}>
					<figure css={slipCss}>
						<figcaption>While you were out</figcaption>
						<dl>
							<div>
								<dt>Caller</dt>
								<dd>Renata Voss</dd>
							</div>
							<div>
								<dt>Phone</dt>
								<dd>555-0148, after 3, not the house line</dd>
							</div>
							<div>
								<dt>About</dt>
								<dd>Divorce. Her husband, Harlan, owns a paving company.</dd>
							</div>
							<div>
								<dt>Urgent?</dt>
								<dd>
									No papers served, no hearing set. Told her you’d want the
									names first and the story from her.
								</dd>
							</div>
						</dl>
					</figure>
					<div css={namesCss}>
						<h3>Four names run, two to look at</h3>
						<ul>
							{conflictNames.map((entry) => (
								<li
									key={entry.name}
									css={'flag' in entry ? flagCss : undefined}
								>
									<p>
										<strong>{entry.name}</strong>
										<span>{entry.where}</span>
									</p>
									<p className="hit">{entry.hit}</p>
								</li>
							))}
						</ul>
						<p css={mutedCss}>
							It checks spouses, former names, owners and old company names
							against your matters and your email. You make the conflict call,
							with the 2022 file already open. Nothing about her case goes any
							further until you do.
						</p>
					</div>
				</div>
				<div css={otherCallsCss}>
					<h3>The rest of the hearing’s messages</h3>
					<dl>
						{otherCalls.map((call) => (
							<div key={call.who}>
								<dt>{call.who}</dt>
								<dd>{call.result}</dd>
							</div>
						))}
					</dl>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Day 21 lands on a holiday. The ribbon already knows."
				lead="Federal Rule 6 says skip the day of service, count every day after it, and roll forward if the last one falls on a weekend or legal holiday. Add your judge’s standing order and your own cushion, and the whole count shows its work for you to check."
			>
				<DeadlineCount />
				<p css={asideCss}>
					When the court resets a date, forward the order. Everything counted
					from that date moves, the things that don’t move stay put, and you get
					a list of both before your calendar changes.
				</p>
			</ForSection>

			<ForSection
				title="Your forms, down to the comma you fought for"
				lead="You have an engagement letter you’ve been improving for eleven years. Keep it. Your agent learns it from your last thirty, fills the next one from the file, and cites where every blank came from."
			>
				<div css={formsCss}>
					<p css={clauseCss}>
						The Firm will represent <Fill note="1">Pell Masonry, LLC</Fill> in
						the defense of <Fill note="1">Ostrowski v. Pell Masonry, LLC</Fill>.
						This engagement does not include{' '}
						<Fill note="2">any appeal or any claim against an insurer</Fill>.
						Client will deposit <Fill note="3">$7,500</Fill> in the Firm’s trust
						account. Time is billed in tenths of an hour at{' '}
						<Fill note="4" check>
							$340 per hour
						</Fill>
						.
					</p>
					<ol css={footnotesCss}>
						{footnotes.map((note, index) => (
							<li key={note.title}>
								<span aria-hidden="true">{index + 1}</span>
								<div>
									<h3 css={'check' in note ? checkTitleCss : undefined}>
										{note.title}
									</h3>
									<p>{note.body}</p>
								</div>
							</li>
						))}
					</ol>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="The point-two you never wrote down"
				lead="You remember the hearing. You don’t remember the email from the courthouse steps or the call you took in the car. Your sent mail, call log and document history do, so tonight’s entries are drafted from them."
			>
				<div css={timeCss}>
					<div>
						<div css={totalsCss}>
							<p>
								<strong>3.7</strong> on your timesheet
							</p>
							<p className="found">
								<strong>1.6</strong> found and drafted
							</p>
						</div>
						<svg
							viewBox="0 0 1000 90"
							preserveAspectRatio="none"
							role="img"
							aria-label="One workday from 8 to 6 in tenths of an hour. Two long blocks were recorded. Five short ones between them were found."
							css={stripCss}
						>
							{Array.from({ length: 100 }, (_, tenth) => {
								const block = blocks.find(
									(item) =>
										tenth >= item.start && tenth < item.start + item.length,
								)
								return (
									<rect
										key={tenth}
										x={tenth * 10 + 1}
										y={block ? 0 : 62}
										width="8"
										height={block ? 90 : 28}
										className={
											block ? (block.found ? 'found' : 'recorded') : 'idle'
										}
									/>
								)
							})}
						</svg>
						<div aria-hidden="true" css={hoursCss}>
							{['8 a.m.', '10', 'Noon', '2', '4'].map((hour) => (
								<span key={hour}>{hour}</span>
							))}
						</div>
					</div>
					<ul css={entriesCss}>
						{entries.map((entry) => (
							<li key={entry.text}>
								<strong>{entry.hours}</strong>
								<p>{entry.text}</p>
								<p className="from">{entry.from}</p>
							</li>
						))}
					</ul>
					<p css={mutedCss}>
						Some clients won’t pay for “attention to file,” and some bounce
						block billing. Say so once and every narrative for that client
						follows their guidelines. You approve the entries, cut what you’d
						rather write off, and they go into your billing system.
					</p>
				</div>
			</ForSection>

			<ForSection
				title="What’s on the firm card besides Westlaw"
				lead="Each of these does a real job. Each also comes with somebody else’s intake script, somebody else’s template editor, and another place to type the client’s name."
			>
				<ForLedger
					rows={[
						{
							name: 'Smith.ai',
							price: 'Starter: $300/month for 30 calls, then $11.50 per call',
							job: 'Call answering, lead screening, booked consults',
							instead:
								'Intake that asks your questions, knows which cases you turn away, and runs the names against your own files.',
						},
						{
							name: 'LawToolBox',
							price: '2 to 9 users: $39 per user/month, paid yearly',
							job: 'Rules-based deadlines in Outlook and Teams',
							instead:
								'Deadlines counted from the rules and standing orders you practice under, with your cushion, and the count shown.',
						},
						{
							name: 'Gavel',
							price: 'Standard: $210/mo billed annually, one builder seat',
							job: 'Turning Word forms into questionnaires',
							instead:
								'Your existing Word forms, filled from the matter. Edit a clause and the next letter has it.',
						},
						{
							name: 'Billables AI',
							price: 'Standard: $109 per user/month, billed yearly',
							job: 'Catching time across email, calls and documents',
							instead:
								'Draft entries in your voice, to each client’s billing guidelines, ready for a red pen before dinner.',
						},
					]}
					keep={[
						'Clio or MyCase',
						'Microsoft 365',
						'LawPay',
						'QuickBooks',
						'Westlaw or Lexis',
						'Court e-filing',
					]}
					keepNote="Matters, trust accounting, research and filing stay where they are. Kody works with the systems of record you already answer for, so your bookkeeper and your paralegal keep their footing."
					sources={[
						{
							label: 'Smith.ai',
							href: 'https://smith.ai/pricing/receptionists',
						},
						{ label: 'LawToolBox', href: 'https://lawtoolbox.com/pricing/' },
						{ label: 'Gavel', href: 'https://www.gavel.io/pricing' },
						{ label: 'Billables AI', href: 'https://billables.ai/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="law-firms"
				title="Begin with the next name that calls"
				prompt="I run a small law firm. When a potential client calls or emails, write up who they are, who’s on the other side and what they need, then check every name, spouse, former name and company against my matters in Clio and my Outlook mail. Send me the possible conflicts with the old matter attached, and let me decide. If I clear it, fill in my engagement letter from the Word version I already use and leave it for me to review."
			/>
		</ForPage>
	)
}

const mutedCss: CSSObject = { maxWidth: '42rem', color: colors.textMuted }
const asideCss: CSSObject = { maxWidth: '44rem', fontSize: '1.12rem' }

const intakeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .85fr) minmax(0, 1.15fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
/** The pink message pad every front desk has. */
const slipCss: CSSObject = {
	padding: `${spacing.lg} ${spacing.lg} ${spacing.xl}`,
	background: 'oklch(0.89 0.052 5)',
	color: 'oklch(0.3 0.06 10)',
	boxShadow:
		'0 1px 2px rgb(0 0 0 / .12), 5px 6px 0 -1px oklch(0.84 0.058 5), 0 22px 32px -22px rgb(0 0 0 / .5)',
	transform: 'rotate(-1.2deg)',
	'& figcaption': {
		paddingBottom: spacing.md,
		borderBottom: '3px double currentColor',
		fontFamily: 'var(--font-display)',
		fontSize: '1.7rem',
		fontWeight: 700,
		lineHeight: 1.1,
		textAlign: 'center',
	},
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '4.5rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderBottom: '1px solid oklch(0.3 0.06 10 / .35)',
	},
	'& dt': { fontSize: '.92rem' },
	'& dd': { fontWeight: 600, color: ink },
}
const namesCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h3': { fontSize: '1.6rem', fontWeight: 680, lineHeight: 1.15 },
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.lg}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
		'@media (max-width: 520px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& li strong': { display: 'block', fontWeight: 650 },
	'& li span': { fontSize: '.92rem', color: colors.textMuted },
	'& .hit': { color: colors.textMuted },
}
const flagText = `light-dark(${tape}, oklch(0.8 0.1 18))`
const flagCss: CSSObject = {
	'& p.hit': { color: flagText, fontWeight: 600 },
}
const otherCallsCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.25rem', fontWeight: 650 },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, .7fr) minmax(0, 1.3fr)',
		gap: `${spacing.xs} ${spacing.xl}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
		'@media (max-width: 700px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': { fontWeight: 600 },
	'& dd': { color: colors.textMuted },
}

const countCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .8fr) minmax(0, 1.2fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const countCopyCss: CSSObject = { display: 'grid', gap: spacing.xl }
const choicesCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const dueCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minHeight: '14rem',
	'& h3': { fontSize: '1.3rem', fontWeight: 600, lineHeight: 1.1 },
	'& h3 span': {
		display: 'block',
		marginTop: spacing.xs,
		fontSize: 'clamp(2rem, 4vw, 2.7rem)',
		fontWeight: 720,
		letterSpacing: '-0.03em',
		color: flagText,
	},
	'@media (max-width: 900px)': { minHeight: '12rem' },
}
const calendarCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
	borderBottom: '1px solid var(--for-line)',
}
const weekdayCss: CSSObject = {
	paddingBottom: spacing.sm,
	paddingLeft: spacing.sm,
	fontSize: '.85rem',
	color: colors.textMuted,
	'@media (max-width: 520px)': { paddingLeft: spacing.xs },
}
const dayCss: CSSObject = {
	display: 'grid',
	alignContent: 'space-between',
	minHeight: '5.2rem',
	paddingBottom: spacing.sm,
	borderTop: '1px solid var(--for-line)',
	fontVariantNumeric: 'tabular-nums',
	'& .date': {
		padding: `${spacing.xs} ${spacing.sm}`,
		fontSize: '.9rem',
		whiteSpace: 'nowrap',
		'@media (max-width: 520px)': {
			paddingInline: spacing.xs,
			fontSize: '.82rem',
		},
	},
}
/** Weekends and court holidays. */
const closedCss: CSSObject = {
	background: 'color-mix(in oklab, var(--for-accent) 11%, transparent)',
}
const bandCss: CSSObject = {
	display: 'grid',
	placeItems: 'center',
	height: '2rem',
	background: tape,
	color: 'oklch(0.99 0.005 60)',
	fontSize: '.9rem',
	fontWeight: 600,
	'@media (max-width: 520px)': {
		fontSize: '.82rem',
	},
}
const bandKinds: Record<Exclude<Kind, 'plain'>, CSSObject> = {
	served: {
		background: 'var(--for-accent)',
		color: 'light-dark(oklch(0.99 0.005 60), oklch(0.2 0.03 258))',
	},
	counted: {},
	passed: {
		background: `repeating-linear-gradient(135deg, ${tape} 0 5px, ${tapeDark} 5px 10px)`,
	},
	due: {
		background: tapeDark,
		fontSize: '1rem',
		fontWeight: 720,
	},
}

const formsCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
}
const clauseCss: CSSObject = {
	maxWidth: '62rem',
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.35rem, 3vw, 2.15rem)',
	lineHeight: 1.55,
	letterSpacing: '-0.015em',
}
const fillCss: CSSObject = {
	fontWeight: 650,
	color: 'var(--for-accent)',
	textDecoration: 'underline',
	textDecorationThickness: '2px',
	textUnderlineOffset: '.22em',
	'& sup': {
		display: 'inline-block',
		marginLeft: '.12em',
		fontSize: '.55em',
		lineHeight: 0,
		textDecoration: 'none',
	},
}
const fillCheckCss: CSSObject = { color: flagText }
const checkTitleCss: CSSObject = { color: flagText }
const footnotesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	maxWidth: '62rem',
	'@media (max-width: 700px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	// The short rule that separates footnotes from text.
	'&::before': {
		content: '""',
		gridColumn: '1 / -1',
		width: '9rem',
		borderTop: `1px solid ${colors.text}`,
	},
	'& li': { display: 'flex', gap: spacing.sm },
	'& li > span': { fontSize: '.82rem', lineHeight: 1.3 },
	'& h3': { fontSize: '1.05rem', fontWeight: 650, lineHeight: 1.4 },
	'& p': { color: colors.textMuted },
}

const timeCss: CSSObject = { display: 'grid', gap: spacing.xl }
const totalsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.md} ${spacing['2xl']}`,
	marginBottom: spacing.lg,
	'& strong': {
		marginRight: spacing.xs,
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(2.4rem, 5vw, 3.4rem)',
		fontWeight: 720,
		lineHeight: 1,
		letterSpacing: '-0.03em',
	},
	'& .found strong': { color: flagText },
}
const stripCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: '5.5rem',
	'& .idle': { fill: 'var(--for-line)' },
	'& .recorded': { fill: 'var(--for-accent)' },
	'& .found': { fill: `light-dark(${tape}, oklch(0.66 0.17 20))` },
}
const hoursCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
	paddingTop: spacing.sm,
	fontSize: '.85rem',
	color: colors.textMuted,
}
const entriesCss: CSSObject = {
	borderBottom: '1px solid var(--for-line)',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '3rem minmax(0, 1.7fr) minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.md}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
		'@media (max-width: 700px)': {
			gridTemplateColumns: '3rem minmax(0, 1fr)',
			'& .from': { gridColumn: 2 },
		},
	},
	'& strong': { color: flagText, fontVariantNumeric: 'tabular-nums' },
	'& .from': { color: colors.textMuted, fontSize: '.95rem' },
}
