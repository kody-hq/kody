/** @jsxImportSource @emotion/react */
import { layoutMaxWidths } from '#universal/styles/style-primitives.ts'
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
import { publicAsset } from '../../public-assets.ts'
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

const findings = [
	{
		id: 'hose',
		level: 'Getting close',
		color: 'oklch(0.84 0.15 88)',
		name: 'Lower radiator hose',
		note: 'Going soft by the clamp. New one’s on the 1:30 truck.',
		price: 164,
		short: 'the hose',
	},
	{
		id: 'brakes',
		level: 'Needs it now',
		color: 'oklch(0.56 0.19 27)',
		name: 'Front brakes',
		note: '2 mm of pad left. That’s the grinding. Pads and rotors.',
		price: 486,
		short: 'front brakes',
	},
	{
		id: 'shield',
		level: 'Getting close',
		color: 'oklch(0.84 0.15 88)',
		name: 'Heat shield',
		note: 'Rusted loose. That’s the rattle at idle.',
		price: 68,
		short: 'the heat shield',
	},
	{
		id: 'tires',
		level: 'Getting close',
		color: 'oklch(0.84 0.15 88)',
		name: 'Tires, set of four',
		note: 'Rears at 3/32. All-wheel drive, so they go as a set.',
		price: 764,
		short: 'tires',
	},
] as const
type FindingId = (typeof findings)[number]['id']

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
	return `Approved parts are on order. In March she gets a text about ${list}.`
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
				<img
					src={publicAsset('/images/for/auto-shops.webp')}
					fetchPriority="high"
					width="1536"
					height="1024"
					alt="Mrs. Varga’s blue wagon on the lift with the front wheel off for a brake inspection"
					css={{
						width: '100%',
						height: 'auto',
						display: 'block',
						aspectRatio: '2.28',
						objectFit: 'cover',
						objectPosition: '50% 30%',
						'@media (max-width: 640px)': { aspectRatio: '1.5' },
					}}
				/>
				<ul css={tagsCss} aria-label="What the tech found">
					{findings.map((finding, index) => {
						const yes = approved.has(finding.id)
						return (
							<li
								key={finding.id}
								css={tagCss}
								style={
									{
										animationDelay: `${index * 0.17}s`,
										'--tag': finding.color,
										'--tag-ink':
											finding.id === 'brakes' ? 'white' : 'oklch(0.25 0.03 80)',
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
					<p
						className="big"
						key={total}
						css={{ animation: `${tally} .22s ease-out` }}
					>
						{dollars(total)}
					</p>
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
				layout="panorama"
				action="Build your estimate tool"
				lead="Tell your AI agent how you quote a repair. It can build a tool with Kody that turns a tech’s voice note into an estimate. Then ask it to add photos and a pickup time."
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
				title="Try it on the car in bay two"
				growth="Once the customer says yes, ask Kody to check parts, reserve a bay and text a pickup time. Your tech can do the whole job from the shop phone."
				prompt="Turn my tech’s notes and photos into a repair estimate using our labor rates. Separate what needs fixing now from what can wait. Show me the text before it goes out."
				requirements="Ask for the vehicle, technician’s findings, approved labor guide, parts prices, markup and tax rules. Show hours × rate, parts, fees and total by repair. Use only urgency labels the technician supplied. Include a pickup estimate only when parts availability and bay time are confirmed."
				testCase="Try a brake job with an optional repair and a missing parts price. Show the confirmed subtotal, flag the missing price and leave the pickup time open. Never treat a draft as repair authorization."
			/>
		</ForPage>
	)
}

const wide = '@media (min-width: 1080px)'
const narrow = '@media (max-width: 860px)'

const tally = keyframes({
	from: { opacity: 0.4, transform: 'translateY(.24em)' },
})
const sway = keyframes({
	'0%': { transform: 'rotate(-5deg)' },
	'35%': { transform: 'rotate(3deg)' },
	'65%': { transform: 'rotate(-1.4deg)' },
	'100%': { transform: 'rotate(0)' },
})
const roll = keyframes({ from: { transform: 'translateY(var(--from))' } })

const bayCss: CSSObject = {
	overflow: 'hidden',
	background: colors.surface,
	boxShadow: '0 0 0 1px var(--for-line)',
}
const sceneCss: CSSObject = { position: 'relative' }
const tagInk = 'oklch(0.25 0.02 250)'
const tagPaper = 'oklch(0.985 0.006 90)'
const tagsCss: CSSObject = {
	maxWidth: layoutMaxWidths.extended,
	marginInline: 'auto',
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: spacing.sm,
	padding: spacing.sm,
	background: 'var(--for-panel)',
	'@media (max-width: 340px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	[wide]: {
		gridTemplateColumns: 'repeat(4,minmax(0,1fr))',
		padding: spacing.md,
		gap: spacing.md,
		position: 'relative',
		marginTop: '-6%',
		background: 'transparent',
	},
}
const tagCss: CSSObject = {
	display: 'grid',
	filter: 'drop-shadow(0 5px 6px rgb(0 0 0 / .15))',
	[wide]: {
		transformOrigin: '50% 0',
		animation: `${sway} 1.7s ease-in-out backwards`,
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
		// Punched paper inspection tags.
		[wide]: {
			paddingTop: spacing.lg,
			backgroundImage:
				'radial-gradient(circle at 50% .6rem, oklch(0.3 0.02 250) 4.5px, transparent 5px)',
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
const ticketCss: CSSObject = {
	maxWidth: layoutMaxWidths.extended,
	marginInline: 'auto',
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
