/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
import { Checkbox } from '../../components/choice-controls.tsx'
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
	accent: ['oklch(0.45 0.12 250)', 'oklch(0.8 0.1 240)'],
	paper: ['oklch(0.98 0.004 230)', 'oklch(0.2 0.014 245)'],
	panel: ['oklch(0.935 0.012 235)', 'oklch(0.25 0.018 245)'],
}

/**
 * What the tech found, left to right under the car. `hole` is where the string
 * meets the tag, so each one hangs plumb from the part it describes.
 */
const findings = [
	{
		id: 'hose',
		level: 'Getting close',
		color: 'oklch(0.84 0.15 88)',
		name: 'Lower radiator hose',
		note: 'Going soft by the clamp. New one’s on the 1:30 truck.',
		price: 164,
		short: 'the hose',
		left: 100,
		top: 402,
		hole: 150,
	},
	{
		id: 'brakes',
		level: 'Needs it now',
		color: 'oklch(0.56 0.19 27)',
		name: 'Front brakes',
		note: '2 mm of pad left. That’s the grinding. Pads and rotors.',
		price: 486,
		short: 'front brakes',
		left: 322,
		top: 372,
		hole: 28,
	},
	{
		id: 'shield',
		level: 'Getting close',
		color: 'oklch(0.84 0.15 88)',
		name: 'Heat shield',
		note: 'Rusted loose. That’s the rattle at idle.',
		price: 68,
		short: 'the heat shield',
		left: 636,
		top: 388,
		hole: 84,
	},
	{
		id: 'tires',
		level: 'Getting close',
		color: 'oklch(0.84 0.15 88)',
		name: 'Tires, set of four',
		note: 'Rears at 3/32. All-wheel drive, so they go as a set.',
		price: 764,
		short: 'tires',
		left: 858,
		top: 420,
		hole: 12,
	},
] as const
type FindingId = (typeof findings)[number]['id']

const sceneWidth = 1200
const sceneHeight = 690

function dollars(amount: number) {
	return amount < 1000
		? `$${amount}`
		: `$${Math.floor(amount / 1000)},${String(amount % 1000).padStart(3, '0')}`
}

/** Tires land tomorrow and the hose lands at 1:30, so both can set the clock. */
function readyAt(approved: ReadonlySet<FindingId>) {
	if (approved.has('tires')) return 'Tomorrow, 10:30 a.m.'
	let minutes = 11 * 60
	if (approved.has('brakes')) minutes += 90
	if (approved.has('shield')) minutes += 30
	if (approved.has('hose')) minutes = Math.max(minutes, 13 * 60 + 30) + 60
	const hour = Math.floor(minutes / 60)
	const clock = `${hour > 12 ? hour - 12 : hour}:${String(minutes % 60).padStart(2, '0')}`
	return `Today, ${clock} ${hour >= 12 ? 'p.m.' : 'a.m.'}`
}

function followUp(approved: ReadonlySet<FindingId>) {
	const waiting = findings.filter((finding) => !approved.has(finding.id))
	if (waiting.length === 0)
		return 'She said yes to all of it. Parts are ordered and nothing’s left hanging.'
	if (!approved.has('brakes'))
		return 'She said no to the brakes. That’s on the ticket with the 2 mm photo, and she’ll hear from you this week.'
	const names = waiting.map((finding) => finding.short)
	const list =
		names.length > 1
			? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
			: names[0]
	return `Parts for the yeses are ordered. In March she gets a text about ${list}.`
}

function LiftScene() {
	return (
		<svg
			viewBox={`0 0 ${sceneWidth} ${sceneHeight}`}
			role="img"
			aria-label="A blue wagon up on a two-post lift with its front wheel off, and inspection tags hanging from the parts underneath"
			css={sceneSvgCss}
		>
			<rect width="1200" height="690" className="wall" />
			<path d="M0 0H1200V18H0Z" className="trim" />
			<path
				d="M0 356H1200M0 446H1200M0 536H1200M150 356V446M450 356V446M750 356V446M1050 356V446M300 446V536M600 446V536M900 446V536M150 536V612M450 536V612M750 536V612M1050 536V612"
				className="block"
			/>
			<rect y="612" width="1200" height="78" className="floor" />
			<path d="M0 640H1200" className="bayLine" />

			{/* Far post, seen past the car. */}
			<path d="M628 30H660V606H628Z" className="farPost" />
			<path d="M604 604H684V614H604Z" className="farPost" />

			{/* Underbody, front to back. */}
			<path
				d="M232 280H300V300Q300 306 292 306H244Q232 306 232 298Z"
				className="iron"
			/>
			<path d="M250 304C250 318 262 318 276 314" className="hose" />
			<path d="M396 284H486L474 318H414Z" className="iron" />
			<path d="M480 284H566L556 306H486Z" className="ironLight" />
			<path d="M470 306H700" className="pipe" />
			<path d="M690 294H760L752 318H698Z" className="shield" />
			<path d="M750 306H890C900 306 902 296 914 296" className="pipe" />
			<rect
				x="908"
				y="276"
				width="76"
				height="34"
				rx="15"
				className="ironLight"
			/>
			<path d="M984 294H1016" className="pipe" />

			{/* Wheel wells, then the hub with its wheel off. */}
			<path d="M268 292A82 82 0 0 1 432 292Z" className="well" />
			<path d="M736 292A82 82 0 0 1 900 292Z" className="well" />
			<path
				d="M334 216H366L330 228H370L330 240H370L332 252H366"
				className="spring"
			/>
			<path d="M350 214V290" className="strut" />
			<circle cx="350" cy="296" r="42" className="rotor" />
			<circle cx="350" cy="296" r="33" className="score" />
			<circle cx="350" cy="296" r="26" className="score" />
			<circle cx="350" cy="296" r="17" className="hub" />
			{[0, 72, 144, 216, 288].map((angle) => (
				<circle
					key={angle}
					cx="350"
					cy="285"
					r="2.6"
					transform={`rotate(${angle} 350 296)`}
					className="stud"
				/>
			))}
			<path
				d="M374 256Q398 270 398 300Q396 322 382 332L368 316Q376 306 376 294Q376 280 364 270Z"
				className="caliper"
			/>

			{/* Body. */}
			<path
				d="M206 286C192 280 187 252 191 228C195 208 214 198 242 191L384 168C432 130 484 84 546 70C640 55 806 55 900 70C942 78 966 122 984 160C1001 172 1009 190 1009 214L1007 264C1005 280 996 288 980 288L896 290A78 78 0 0 0 740 290L428 290A78 78 0 0 0 272 290Z"
				className="body"
			/>
			<path
				d="M242 191L384 168C520 172 820 174 984 160C990 164 995 170 999 177C820 192 430 190 226 197Z"
				className="shoulder"
			/>
			<path
				d="M444 162C478 132 514 104 558 91L642 84V165Z M656 84H770L782 165H656Z M786 84C840 84 872 88 896 94C916 108 930 136 938 160L798 165Z"
				className="glass"
			/>
			<path
				d="M510 163L566 90L590 88L540 163Z M690 165L726 84H742L710 165Z"
				className="glare"
			/>
			<path
				d="M206 286C196 281 191 268 190 252L262 256A98 98 0 0 1 442 262L726 262A98 98 0 0 1 908 256L1007 254V264C1005 280 996 288 980 288L896 290A78 78 0 0 0 740 290L428 290A78 78 0 0 0 272 290Z"
				className="cladding"
			/>
			<path
				d="M649 84V262M446 164C440 200 442 232 446 262M784 165C786 196 768 206 744 232L728 258"
				className="seam"
			/>
			<path d="M612 190H638M752 190H776" className="handle" />
			<path d="M193 220C206 206 232 200 266 196L252 216Z" className="lamp" />
			<path d="M986 164C1002 174 1009 190 1009 210L976 204Z" className="tail" />
			<path d="M456 150C440 144 432 152 434 164L458 166Z" className="mirror" />
			<path
				d="M590 58C592 48 602 46 612 46H862C876 46 884 52 888 60"
				className="rail"
			/>

			{/* Rear wheel, drooping on its suspension. */}
			<circle cx="818" cy="300" r="60" className="tire" />
			<circle cx="818" cy="300" r="41" className="rim" />
			{[0, 72, 144, 216, 288].map((angle) => (
				<path
					key={angle}
					d="M812 294L808 263H828L824 294Z"
					transform={`rotate(${angle} 818 300)`}
					className="spoke"
				/>
			))}
			<circle cx="818" cy="300" r="9" className="spoke" />

			{/* Near post and arms, in front of the car. */}
			<path
				d="M586 306H466V318H586ZM594 306H716V318H594ZM460 292H488V306H460ZM694 292H722V306H694Z"
				className="arm"
			/>
			<path d="M560 14H612V622H560Z" className="post" />
			<path d="M572 14H582V622H572Z" className="postSlot" />
			<path d="M550 262H622V336H550Z" className="carriage" />
			<path d="M524 620H648V634H524Z" className="arm" />
			<path d="M596 196H606V224H596Z" className="button" />

			{/* Strings, tied to the part each tag is about. */}
			<path
				className="string"
				d="M250 312V420M350 338V392M720 316V406M870 330V438M960 308V340"
			/>
			<circle cx="250" cy="312" r="5" className="close" />
			<circle cx="350" cy="338" r="5" className="now" />
			<circle cx="720" cy="316" r="5" className="close" />
			<circle cx="870" cy="330" r="5" className="close" />
			<circle cx="960" cy="308" r="5" className="good" />
		</svg>
	)
}

function InspectionLift() {
	const [approved, setApproved] = useState<ReadonlySet<FindingId>>(
		() => new Set<FindingId>(['hose', 'brakes']),
	)
	const total = findings.reduce(
		(sum, finding) => sum + (approved.has(finding.id) ? finding.price : 0),
		84,
	)
	return (
		<div css={bayCss}>
			<div css={sceneCss}>
				<div css={pictureCss}>
					<LiftScene />
				</div>
				<p css={goodTagCss}>
					<b>Good.</b> Exhaust is solid.
				</p>
				<ul css={tagsCss} aria-label="What the tech found">
					{findings.map((finding) => {
						const yes = approved.has(finding.id)
						return (
							<li
								key={finding.id}
								css={tagCss}
								style={
									{
										'--tag': finding.color,
										'--tag-ink':
											finding.id === 'brakes' ? 'white' : 'oklch(0.25 0.03 80)',
										'--left': `${(finding.left / sceneWidth) * 100}%`,
										'--top': `${(finding.top / sceneHeight) * 100}%`,
										'--hole': `${(finding.hole / 212) * 100}%`,
									} as CSSProperties
								}
							>
								<label css={tagLabelCss}>
									<span className="level">{finding.level}</span>
									<strong>{finding.name}</strong>
									<span className="note">{finding.note}</span>
									<span className="choice">
										<Checkbox
											checked={yes}
											onChange={() =>
												setApproved((current) => {
													const next = new Set(current)
													if (!next.delete(finding.id)) next.add(finding.id)
													return next
												})
											}
										/>
										<span>{yes ? 'Do it' : 'Not today'}</span>
										<b>{dollars(finding.price)}</b>
									</span>
								</label>
							</li>
						)
					})}
				</ul>
			</div>
			<div css={ticketCss} aria-live="polite">
				<div>
					<p>Mrs. Varga’s Outback</p>
					<p className="big">131,420 miles</p>
				</div>
				<div>
					<p>With $84 oil change</p>
					<p className="big">{dollars(total)}</p>
				</div>
				<div>
					<p>Ready</p>
					<p className="big">{readyAt(approved)}</p>
				</div>
				<p className="next">{followUp(approved)}</p>
			</div>
		</div>
	)
}

/** Bay 2 from 9:00 to 2:00, in minutes. */
const bayDays = [
	{
		title: 'When the yes comes by voicemail',
		note: 'Two and a half hours with a car in the air and nobody under it.',
		blocks: [
			{ minutes: 60, label: 'Inspect', kind: 'work' },
			{ minutes: 150, label: 'CR-V waits for a yes', kind: 'wait' },
			{ minutes: 90, label: 'Water pump', kind: 'work' },
		],
	},
	{
		title: 'When she can answer with one thumb',
		note: 'Same car, same pump. The Tacoma gets in before lunch.',
		blocks: [
			{ minutes: 60, label: 'Inspect', kind: 'work' },
			{ minutes: 10, label: '', kind: 'wait' },
			{ minutes: 90, label: 'Water pump', kind: 'work' },
			{ minutes: 140, label: 'Tacoma, shocks', kind: 'next' },
		],
	},
] as const

const boxes = [
	{
		part: 'Alternator',
		detail: '$85 core, ticket 4417',
		fate: 'Goes back to NAPA on today’s truck.',
		height: '13rem',
		tone: 'oklch(0.76 0.065 72)',
	},
	{
		part: 'Lower hose',
		detail: 'Never opened',
		fate: 'Wrong one. They sent the 3.6, her car’s a 2.5. Swap’s on the 1:30 run.',
		height: '15.5rem',
		tone: 'oklch(0.81 0.05 78)',
	},
	{
		part: 'A/C compressor',
		detail: '$140 core, ticket 4390',
		fate: 'Came from the dealer. Don’t hand it to the NAPA driver.',
		height: '17rem',
		tone: 'oklch(0.72 0.07 66)',
	},
	{
		part: 'Calipers, pair',
		detail: '$110 core, ticket 4402',
		fate: 'Went back Monday. The credit came through $30 short, so there’s an email to the rep ready.',
		height: '16.5rem',
		tone: 'oklch(0.78 0.055 74)',
	},
] as const

/** Digits each reel passes, last one showing. */
const reels = [
	[1],
	[3],
	[1, 2, 3, 4],
	[4, 5, 6, 7, 8],
	[2, 3, 4, 5, 6],
	[0, 1, 2],
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="auto-shops"
				layout="stack"
				action="Start with the next car on the lift"
				lead="Tell your agent how your shop runs, and Kody runs the software it builds. The tech talks through what he sees. The customer gets photos, prices and a pickup time by text, and her yes orders the parts."
				visual={<InspectionLift />}
			/>

			<ForSection
				tone="panel"
				title="Bay 2 is tied up by a voicemail"
				lead="Ms. Abernathy teaches third grade. She can’t take a call until lunch, but she can look at a photo of a weeping water pump and tap yes while the class lines up."
			>
				<div css={bayDaysCss}>
					{bayDays.map((day) => (
						<div key={day.title} css={bayDayCss}>
							<h3>{day.title}</h3>
							<ol css={barCss}>
								{day.blocks.map((block, index) => (
									<li
										key={index}
										className={block.kind}
										style={{ flexGrow: block.minutes }}
									>
										{block.label || <span css={hiddenCss}>She says yes</span>}
									</li>
								))}
							</ol>
							<p>{day.note}</p>
						</div>
					))}
					<div css={hoursCss} aria-hidden="true">
						{['9:00', '10:00', '11:00', '12:00', '1:00', '2:00'].map((hour) => (
							<span key={hour}>{hour}</span>
						))}
					</div>
				</div>
				<div css={approvalCss}>
					<div css={proseCss}>
						<h3>You know how the calls go</h3>
						<p>
							You leave a message. She calls back while you’re writing up a
							tow-in. You call her, and now she’s on recess duty. By the time
							she says go ahead, the parts house has missed your cutoff.
						</p>
						<p>
							So the estimate goes to her phone the minute the tech is done
							talking. If she hasn’t opened it in twenty minutes, you get a
							nudge to call, and only then.
						</p>
					</div>
					<div css={textsCss}>
						<p>
							Your CR-V’s water pump is leaking. Photo attached. $612 with
							coolant, and it’d be done by 11:45. OK to start?
						</p>
						<p className="reply">yes!! can my husband pick it up</p>
						<p>He can. Keys will be at the counter under Abernathy.</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="There’s money sitting in the core bin"
				lead="Starters, calipers, compressors. You paid a deposit on every one, and the window to get it back is closing under a bench. Snap the parts invoice when the box lands and each one gets tracked until the credit shows up."
			>
				<ul css={shelfCss}>
					{boxes.map((box) => (
						<li
							key={box.part}
							css={boxCss}
							style={{ '--h': box.height, '--box': box.tone } as CSSProperties}
						>
							<div>
								<h3>{box.part}</h3>
								<p className="detail">{box.detail}</p>
								<p>{box.fate}</p>
							</div>
						</li>
					))}
				</ul>
				<p css={etaCss}>
					Deliveries slip, too. When the 1:30 truck turns into a 4:00 truck, the
					pickup time moves with it, and Mrs. Varga hears about it before she’s
					asked a neighbor for a ride over.
				</p>
			</ForSection>

			<ForSection tone="panel" title="Mrs. Varga’s Outback, 3,442 miles later">
				<div css={laterCss}>
					<div css={odometerSideCss}>
						<div css={odometerCss} role="img" aria-label="Odometer: 134,862">
							{reels.map((digits, index) => (
								<span key={index} css={reelCss}>
									<span
										css={reelStripCss}
										style={
											{
												'--from': `${(digits.length - 1) * -1.5}em`,
											} as CSSProperties
										}
									>
										{digits.toReversed().map((digit) => (
											<span key={digit}>{digit}</span>
										))}
									</span>
								</span>
							))}
						</div>
						<div css={proseCss}>
							<h3>The tires she passed on in December</h3>
							<p>
								They were at 3/32 then. In March she gets a text from your
								number with that measurement, the photo, and today’s price for
								the set. It reads like you wrote it, because you told it how you
								talk to people.
							</p>
							<p>
								A generic “time for service!” blast can’t do that. It never
								looked at her car.
							</p>
						</div>
					</div>
					<div css={comebackCss}>
						<h3>“It’s making that noise again”</h3>
						<p>
							Every shop gets comebacks. What stings is the ten minutes of
							digging while she stands at the counter. Give your agent the plate
							and you’ve got the whole story:
						</p>
						<dl>
							<div>
								<dt>Last time</dt>
								<dd>Front pads and rotors, plus the lower hose</dd>
							</div>
							<div>
								<dt>Who had it</dt>
								<dd>Rigo, bay 1, wheels torqued and road tested</dd>
							</div>
							<div>
								<dt>Also on that ticket</dt>
								<dd>Heat shield rusted loose. She said not today.</dd>
							</div>
						</dl>
						<p>
							So it’s the shield, and the brakes are fine. If a part had failed,
							the supplier’s warranty claim would be filled in with the invoice
							number and both odometer readings.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="What you pay before anybody turns a wrench"
				lead="Shop software comes with somebody else’s ticket, somebody else’s inspection sheet and a texting feature two plans up. Yours can start from your rules: rotors with every pad job, no same-day promises after two, and call before the second hour of diag."
			>
				<ForLedger
					rows={[
						{
							name: 'Tekmetric',
							price: 'Start: $199/month, or $179/month billed annually',
							job: 'Repair orders, digital inspections, estimates and approvals',
							instead:
								'The tech talks, the ticket fills in, and the inspection covers what your shop checks.',
						},
						{
							name: 'AutoLeap',
							price: 'Pro: $349/month, or $309/month billed annually',
							job: 'Work board, parts lookup, two-way texting for five users',
							instead:
								'One screen on the shop wall with what’s in each bay and which car is waiting on what.',
						},
						{
							name: 'Steer',
							price: 'Essentials: $479/month, per location',
							job: 'Service reminders, text campaigns, reviews, online booking',
							instead:
								'Reminders that come from the last inspection, with that car’s measurements in them.',
						},
						{
							name: 'WickedFile',
							price: 'Grow: $299 a month',
							job: 'Catching missed core credits and parts billing errors',
							instead:
								'A photo of the invoice, matched to the ticket, then to the supplier’s statement.',
						},
					]}
					keep={[
						'QuickBooks',
						'Your card terminal',
						'ALLDATA or Mitchell 1',
						'PartsTech and your suppliers',
						'The shop’s phone number',
					]}
					keepNote="Labor times, torque specs, parts ordering, books and payments stay with the services that do them well. Your software works through them, and customers keep texting the number on the sign."
					sources={[
						{ label: 'Tekmetric', href: 'https://www.tekmetric.com/pricing' },
						{ label: 'AutoLeap', href: 'https://autoleap.com/pricing/' },
						{ label: 'Steer', href: 'https://steer.io/pricing' },
						{ label: 'WickedFile', href: 'https://www.wickedfile.com/' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="auto-shops"
				title="Try it on whatever’s in the air right now"
				prompt="I run an independent auto repair shop. When my tech sends a voice note and photos from under a car, turn them into an estimate with my labor rate and parts markup, sorted into needs it now, getting close and good. Text it to me first, then to the customer so she can approve each line. Keep a list of what she turns down and remind me about it in three months, with the measurement we took."
			/>
		</ForPage>
	)
}

const wide = '@media (min-width: 1080px)'
const narrow = '@media (max-width: 860px)'

const sway = keyframes({
	'0%': { transform: 'rotate(-5deg)' },
	'35%': { transform: 'rotate(3deg)' },
	'65%': { transform: 'rotate(-1.4deg)' },
	'100%': { transform: 'rotate(0)' },
})
const roll = keyframes({ from: { transform: 'translateY(var(--from))' } })

const bayCss: CSSObject = {
	borderRadius: '14px',
	overflow: 'hidden',
	background: colors.surface,
	boxShadow: '0 0 0 1px var(--for-line)',
}
const sceneCss: CSSObject = { position: 'relative' }
// Below the wide layout only the car shows, cropped in, with tags listed under.
const pictureCss: CSSObject = {
	overflow: 'hidden',
	aspectRatio: '900 / 430',
	'& svg': { width: '133.4%', marginLeft: '-16.7%' },
	[wide]: {
		aspectRatio: 'auto',
		'& svg': { width: '100%', marginLeft: 0 },
	},
}
const sceneSvgCss: CSSObject = {
	display: 'block',
	height: 'auto',
	maxWidth: 'none',
	'--ink': 'light-dark(oklch(0.3 0.02 250), oklch(0.13 0.012 250))',
	'& path, & circle': { fill: 'none', stroke: 'var(--string)', strokeWidth: 2 },
	'& > circle': { fill: 'var(--string)', stroke: 'none' },
	'--string': 'light-dark(oklch(0.28 0.02 250), oklch(0.9 0.02 90))',
	'& .wall': {
		fill: 'light-dark(oklch(0.93 0.012 225), oklch(0.31 0.02 240))',
	},
	'& .block': {
		stroke: 'light-dark(oklch(0.87 0.014 225), oklch(0.35 0.02 240))',
	},
	'& .trim': {
		fill: 'light-dark(oklch(0.84 0.016 230), oklch(0.26 0.02 240))',
		stroke: 'none',
	},
	'& .floor': {
		fill: 'light-dark(oklch(0.78 0.012 240), oklch(0.24 0.014 245))',
	},
	'& .bayLine': { stroke: 'oklch(0.82 0.14 90)', strokeWidth: 7 },
	'& .farPost': {
		fill: 'light-dark(oklch(0.76 0.02 240), oklch(0.4 0.02 240))',
		stroke: 'none',
	},
	'& .iron, & .well': { fill: 'var(--ink)', stroke: 'none' },
	'& .iron': {
		fill: 'light-dark(oklch(0.48 0.014 250), oklch(0.52 0.014 250))',
	},
	'& .ironLight': {
		fill: 'light-dark(oklch(0.6 0.014 250), oklch(0.62 0.014 250))',
		stroke: 'none',
	},
	'& .pipe': {
		stroke: 'light-dark(oklch(0.56 0.02 60), oklch(0.6 0.02 60))',
		strokeWidth: 10,
	},
	'& .shield': { fill: 'oklch(0.62 0.09 50)', stroke: 'none' },
	'& .hose': { stroke: 'oklch(0.22 0.01 250)', strokeWidth: 9 },
	'& .spring': { stroke: 'oklch(0.7 0.02 240)', strokeWidth: 5 },
	'& .strut': { stroke: 'oklch(0.6 0.02 240)', strokeWidth: 8 },
	'& .rotor': {
		fill: 'oklch(0.77 0.012 240)',
		stroke: 'oklch(0.58 0.05 55)',
		strokeWidth: 4,
	},
	'& .score': {
		fill: 'none',
		stroke: 'oklch(0.62 0.012 240)',
		strokeWidth: 1.5,
	},
	'& .hub': { fill: 'oklch(0.52 0.03 55)', stroke: 'none' },
	'& .stud': { fill: 'oklch(0.88 0.01 240)', stroke: 'none' },
	'& .caliper': { fill: 'oklch(0.42 0.015 250)', stroke: 'none' },
	'& .body': { fill: 'oklch(0.47 0.11 250)', stroke: 'none' },
	'& .shoulder': { fill: 'oklch(0.58 0.11 248)', stroke: 'none' },
	'& .glass': { fill: 'oklch(0.27 0.03 245)', stroke: 'none' },
	'& .glare': { fill: 'oklch(0.42 0.035 240)', stroke: 'none' },
	'& .cladding': { fill: 'oklch(0.37 0.014 250)', stroke: 'none' },
	'& .seam': { stroke: 'oklch(0.36 0.09 252)', strokeWidth: 2 },
	'& .handle': {
		stroke: 'oklch(0.7 0.08 246)',
		strokeWidth: 5,
		strokeLinecap: 'round',
	},
	'& .lamp': { fill: 'oklch(0.95 0.03 95)', stroke: 'none' },
	'& .tail': { fill: 'oklch(0.52 0.18 25)', stroke: 'none' },
	'& .mirror': { fill: 'oklch(0.4 0.1 252)', stroke: 'none' },
	'& .rail': { stroke: 'oklch(0.32 0.014 250)', strokeWidth: 6 },
	'& .tire': { fill: 'oklch(0.23 0.008 250)', stroke: 'none' },
	'& .rim': {
		fill: 'oklch(0.36 0.01 250)',
		stroke: 'oklch(0.8 0.01 240)',
		strokeWidth: 4,
	},
	'& .spoke': { fill: 'oklch(0.8 0.01 240)', stroke: 'none' },
	'& .post': {
		fill: 'light-dark(oklch(0.5 0.02 250), oklch(0.56 0.02 250))',
		stroke: 'none',
	},
	'& .postSlot': { fill: 'oklch(0.36 0.02 250)', stroke: 'none' },
	'& .carriage, & .arm': {
		fill: 'light-dark(oklch(0.38 0.02 250), oklch(0.44 0.02 250))',
		stroke: 'none',
	},
	'& .button': { fill: 'oklch(0.82 0.14 90)', stroke: 'none' },
	// With the tags listed underneath, dots in their colors mark the parts.
	'@media (max-width: 1079px)': {
		'& .string': { display: 'none' },
		'& > .now, & > .close, & > .good': {
			r: 12,
			stroke: 'white',
			strokeWidth: 4,
		},
		'& > .now': { fill: 'oklch(0.56 0.19 27)' },
		'& > .close': { fill: 'oklch(0.84 0.15 88)' },
		'& > .good': { fill: 'oklch(0.45 0.11 150)' },
	},
}

const tagInk = 'oklch(0.25 0.02 250)'
const tagPaper = 'oklch(0.985 0.006 90)'
const tagsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: spacing.sm,
	padding: spacing.sm,
	background: 'var(--for-panel)',
	'@media (max-width: 340px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	[wide]: { display: 'block', padding: 0, background: 'none' },
}
const tagCss: CSSObject = {
	display: 'grid',
	filter: 'drop-shadow(0 6px 8px rgb(0 0 0 / .2))',
	[wide]: {
		position: 'absolute',
		left: 'var(--left)',
		top: 'var(--top)',
		width: `${(212 / sceneWidth) * 100}%`,
		transformOrigin: 'var(--hole) 0',
		animation: `${sway} 2.4s ease-in-out backwards`,
	},
}
const tagLabelCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	gap: spacing.xs,
	padding: `0 ${spacing.sm} ${spacing.sm}`,
	colorScheme: 'light',
	background: tagPaper,
	color: tagInk,
	fontSize: '.875rem',
	lineHeight: 1.35,
	borderRadius: '6px',
	overflow: 'hidden',
	cursor: 'pointer',
	'&:focus-within': { outline: `3px solid ${colors.primary}` },
	'& .level': {
		marginInline: `calc(${spacing.sm} * -1)`,
		marginBottom: spacing.xs,
		padding: `${spacing.xs} ${spacing.sm}`,
		backgroundColor: 'var(--tag)',
		color: 'var(--tag-ink)',
		fontWeight: 650,
		// The punched hole the string goes through.
		[wide]: {
			paddingTop: spacing.lg,
			backgroundImage:
				'radial-gradient(circle at var(--hole) .6rem, oklch(0.3 0.02 250) 4.5px, transparent 5px)',
		},
	},
	'& strong': { fontSize: '1rem', lineHeight: 1.2 },
	'& .choice': {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.xs,
		marginTop: 'auto',
		paddingTop: spacing.sm,
		fontWeight: 600,
	},
	'& input': {
		width: '1.1rem',
		height: '1.1rem',
		margin: 0,
		accentColor: 'oklch(0.45 0.12 250)',
	},
	'& b': { marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' },
}
const goodTagCss: CSSObject = {
	display: 'none',
	[wide]: {
		display: 'block',
		position: 'absolute',
		left: '77.6%',
		top: `${(334 / sceneHeight) * 100}%`,
		padding: `${spacing.xs} ${spacing.sm}`,
		borderRadius: '6px',
		background: 'oklch(0.45 0.11 150)',
		color: 'white',
		fontSize: '.875rem',
	},
}
const ticketCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'auto auto auto minmax(0, 1fr)',
	gap: `${spacing.md} ${spacing.xl}`,
	alignItems: 'end',
	padding: spacing.lg,
	color: colors.text,
	'& p': { fontSize: '.92rem', color: colors.textMuted },
	'& .big': {
		minWidth: '5.5rem',
		fontFamily: 'var(--font-display)',
		fontSize: '1.45rem',
		fontWeight: 680,
		lineHeight: 1.25,
		color: colors.text,
		fontVariantNumeric: 'tabular-nums',
	},
	'& .next': { justifySelf: 'end', maxWidth: '25rem', color: colors.text },
	'@media (max-width: 1079px)': {
		gridTemplateColumns: 'auto minmax(0, 1fr)',
		alignItems: 'start',
		columnGap: spacing.lg,
		'& > :first-of-type': { gridColumn: '1 / -1' },
		padding: spacing.md,
		'& .big': { fontSize: '1.2rem' },
		'& .next': { justifySelf: 'start', gridColumn: '1 / -1' },
	},
}

const bayDaysCss: CSSObject = { display: 'grid', gap: spacing.xl }
const bayDayCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
	'& p': { color: colors.textMuted },
}
const barCss: CSSObject = {
	display: 'flex',
	gap: spacing.xs,
	'& li': {
		flex: '1 1 0',
		minWidth: 0,
		display: 'flex',
		alignItems: 'center',
		minHeight: '4rem',
		paddingInline: `clamp(${spacing.xs}, 1.2vw, ${spacing.md})`,
		boxSizing: 'border-box',
		fontSize: 'clamp(.82rem, 1.6vw, 1.05rem)',
		fontWeight: 600,
		lineHeight: 1.2,
	},
	'& li:first-of-type': { borderRadius: '6px 0 0 6px' },
	'& li:last-of-type': { borderRadius: '0 6px 6px 0' },
	'& .work': { background: 'oklch(0.45 0.12 250)', color: 'white' },
	'& .next': { background: 'oklch(0.45 0.1 165)', color: 'white' },
	'& .wait': {
		paddingInline: 0,
		justifyContent: 'center',
		textAlign: 'center',
		color: 'oklch(0.25 0.03 80)',
		background:
			'repeating-linear-gradient(-55deg, oklch(0.88 0.12 90) 0 12px, oklch(0.83 0.13 88) 12px 24px)',
	},
}
const hoursCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	paddingTop: spacing.sm,
	borderTop: '1px solid var(--for-line)',
	fontSize: '.85rem',
	color: colors.textMuted,
	fontVariantNumeric: 'tabular-nums',
}
const hiddenCss: CSSObject = {
	position: 'absolute',
	width: 1,
	height: 1,
	overflow: 'hidden',
	clipPath: 'inset(50%)',
}
const approvalCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing.xl} calc(${spacing.xl} * 2)`,
	alignItems: 'center',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const proseCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	maxWidth: '36rem',
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
}
const textsCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& p': {
		justifySelf: 'end',
		maxWidth: '20rem',
		padding: `${spacing.sm} ${spacing.md}`,
		borderRadius: '1.1rem 1.1rem .25rem 1.1rem',
		background: 'oklch(0.45 0.12 250)',
		color: 'white',
	},
	'& .reply': {
		justifySelf: 'start',
		borderRadius: '1.1rem 1.1rem 1.1rem .25rem',
		background: colors.surface,
		color: colors.text,
	},
}

const shelfCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '.9fr 1fr 1.1fr 1.15fr',
	columnGap: spacing.md,
	alignItems: 'end',
	paddingInline: spacing.md,
	// The shelf board the boxes sit on.
	borderBottom:
		'14px solid light-dark(oklch(0.55 0.02 245), oklch(0.48 0.02 245))',
	[narrow]: {
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
		columnGap: spacing.sm,
		rowGap: spacing.lg,
		paddingInline: 0,
		borderBottom: 'none',
	},
}
const boxCss: CSSObject = {
	boxSizing: 'border-box',
	minHeight: 'var(--h)',
	display: 'grid',
	alignItems: 'end',
	padding: spacing.md,
	paddingTop: spacing['2xl'],
	// Cardboard: a shaded top flap and a strip of packing tape down the middle.
	background:
		'linear-gradient(oklch(0.9 0.03 85 / .75), oklch(0.9 0.03 85 / .75)) 50% 0 / 2.6rem 2.1rem no-repeat, linear-gradient(rgb(0 0 0 / .1), rgb(0 0 0 / .1)) 0 0 / 100% .8rem no-repeat, var(--box)',
	'& > div': {
		display: 'grid',
		gap: spacing.xs,
		padding: spacing.sm,
		background: tagPaper,
		color: tagInk,
		fontSize: '.92rem',
		lineHeight: 1.4,
	},
	'& h3': { fontSize: '1.15rem', fontWeight: 680, lineHeight: 1.2 },
	'& .detail': {
		paddingBottom: spacing.xs,
		borderBottom: `1px solid ${tagInk}`,
	},
	[narrow]: {
		height: '100%',
		padding: spacing.sm,
		paddingTop: spacing['2xl'],
		borderBottom:
			'10px solid light-dark(oklch(0.55 0.02 245), oklch(0.48 0.02 245))',
	},
}
const etaCss: CSSObject = { maxWidth: '42rem', fontSize: '1.12rem' }

const laterCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.05fr)',
	gap: `${spacing['2xl']} calc(${spacing.xl} * 2)`,
	alignItems: 'start',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const odometerSideCss: CSSObject = { display: 'grid', gap: spacing.xl }
const odometerCss: CSSObject = {
	justifySelf: 'start',
	display: 'flex',
	gap: spacing.xs,
	padding: spacing.sm,
	borderRadius: '8px',
	background: 'oklch(0.16 0.01 250)',
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(2.3rem, 5vw, 3.6rem)',
	fontWeight: 600,
	lineHeight: 1.5,
	fontVariantNumeric: 'tabular-nums',
	color: 'white',
	'& > :last-child': { background: 'white', color: tagInk },
}
const reelCss: CSSObject = {
	width: '1.05em',
	height: '1.5em',
	// `clip` keeps the page as the scroller that drives the roll.
	overflow: 'clip',
	textAlign: 'center',
	background: 'oklch(0.28 0.012 250)',
	boxShadow: 'inset 0 .3em .3em -.2em rgb(0 0 0 / .5)',
}
const reelStripCss: CSSObject = {
	display: 'grid',
	'@supports (animation-timeline: view())': {
		animation: `${roll} linear backwards`,
		animationTimeline: 'view()',
		animationRange: 'entry 0% cover 30%',
	},
}
const comebackCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
	'& dl': { borderTop: '1px solid var(--for-line)' },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '9rem minmax(0, 1fr)',
		gap: `0 ${spacing.md}`,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
		'@media (max-width: 520px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': { color: 'var(--for-accent)', fontWeight: 600 },
	'& dd': { fontWeight: 550 },
}
