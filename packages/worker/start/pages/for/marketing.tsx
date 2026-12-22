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
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.48 0.18 8)', 'oklch(0.8 0.12 8)'],
	paper: ['oklch(0.965 0.012 225)', 'oklch(0.2 0.022 245)'],
	panel: ['oklch(0.925 0.024 225)', 'oklch(0.25 0.03 245)'],
}

/** Printed things keep their own ink and stock in both themes. */
const ink = 'light-dark(oklch(0.25 0.03 260),oklch(.97 .008 250))'
const softInk = 'light-dark(oklch(0.46 0.03 260),oklch(.82 .025 250))'
const sheet = 'light-dark(oklch(0.995 0.002 225),oklch(.285 .027 245))'

/** Highlighter color, and the darker thread tied to it. */
const strands = {
	pink: {
		mark: 'light-dark(oklch(0.87 0.1 5),oklch(.4 .125 5))',
		thread: 'oklch(0.62 0.2 8)',
	},
	yellow: {
		mark: 'light-dark(oklch(0.92 0.14 98),oklch(.40 .08 95))',
		thread: 'oklch(0.76 0.16 85)',
	},
	green: {
		mark: 'light-dark(oklch(0.89 0.12 150),oklch(.385 .085 150))',
		thread: 'oklch(0.63 0.15 152)',
	},
	blue: {
		mark: 'light-dark(oklch(0.87 0.08 235),oklch(.4 .105 235))',
		thread: 'oklch(0.61 0.14 245)',
	},
	orange: {
		mark: 'light-dark(oklch(0.87 0.1 60),oklch(.4 .11 60))',
		thread: 'oklch(0.67 0.17 48)',
	},
} as const
type Strand = keyof typeof strands

function strandVars(strand: Strand) {
	return {
		'--mark': strands[strand].mark,
		'--thread': strands[strand].thread,
	} as CSSProperties
}

/** Hero lengths are in drawing units, so the whole wall scales together. */
function u(units: number) {
	return `calc(var(--u) * ${units})`
}

const wide = '@media (min-width: 1100px)'

const flowers = [
	[52, 74],
	[92, 70],
	[132, 75],
	[172, 71],
	[212, 74],
	[252, 70],
] as const

function ColdBench() {
	return (
		<svg viewBox="0 0 304 128" aria-hidden="true" css={benchCss}>
			<rect width="304" height="128" fill="oklch(0.33 0.07 255)" />
			<circle cx="254" cy="28" r="13" fill="oklch(0.93 0.04 95)" />
			<path
				d="M0 98 62 58 152 34 242 58 304 98"
				fill="none"
				stroke="oklch(0.52 0.06 250)"
				strokeWidth="2"
			/>
			<path
				d="M62 58V128M152 34V128M242 58V128M0 80H304"
				stroke="oklch(0.45 0.06 250)"
				strokeWidth="1.5"
			/>
			{flowers.map(([x, y], index) => (
				<g key={x} transform={`translate(${x} ${y})`}>
					<path
						d="M0 6V26M0 18Q-10 16-12 8M0 20Q10 18 12 10"
						fill="none"
						stroke="oklch(0.68 0.12 150)"
						strokeWidth="3"
						strokeLinecap="round"
					/>
					{[0, 72, 144, 216, 288].map((turn) => (
						<circle
							key={turn}
							cy="-7"
							r="6.5"
							transform={`rotate(${turn})`}
							fill={index % 2 ? 'oklch(0.84 0.09 345)' : 'oklch(0.7 0.18 5)'}
						/>
					))}
					<circle r="3.5" fill="oklch(0.93 0.12 95)" />
					<path d="M-12 24H12L8 40H-8Z" fill="oklch(0.62 0.11 45)" />
				</g>
			))}
			<rect x="24" y="112" width="256" height="7" fill="oklch(0.73 0.05 70)" />
			<path
				d="M42 119V128M262 119V128"
				stroke="oklch(0.73 0.05 70)"
				strokeWidth="6"
			/>
			<path
				d="M30 24v12M24.800 27l10.400 6M35.200 27l-10.400 6M112 16v12M106.800 19l10.400 6M117.200 19l-10.400 6M196 34v12M190.800 37l10.400 6M201.200 37l-10.400 6"
				stroke="oklch(0.95 0.02 230)"
				strokeWidth="1.8"
				strokeLinecap="round"
			/>
		</svg>
	)
}

const briefLines: ReadonlyArray<{
	mark?: Strand
	side?: 'left' | 'right'
	text: string
	rest?: string
}> = [
	{ text: 'Garden center owners lose' },
	{
		mark: 'pink',
		side: 'left',
		text: 'whole tables of annuals to one cold night.',
	},
	{ text: 'Frost Alerts' },
	{
		mark: 'yellow',
		side: 'right',
		text: 'texts them by 4 p.m. with what to bring in.',
	},
	{
		mark: 'green',
		side: 'left',
		text: 'Free through May',
		rest: 'for current customers.',
	},
	{ text: 'Sales keeps hearing' },
	{ mark: 'blue', side: 'right', text: '“my phone already has weather.”' },
	{ text: 'It worked if' },
	{ mark: 'orange', side: 'right', text: '40 stores turn it on by Friday.' },
	{ text: 'Sound like a neighbor with a greenhouse.' },
	{ text: 'No storm puns.' },
]

const threads: ReadonlyArray<{ strand: Strand; d: string }> = [
	{ strand: 'pink', d: 'M400 223C346 223 376 132 320 132' },
	{ strand: 'green', d: 'M400 325C344 325 376 498 308 498' },
	{ strand: 'yellow', d: 'M800 291C864 291 822 112 880 112' },
	{ strand: 'blue', d: 'M800 393C846 393 852 356 900 356' },
	{ strand: 'orange', d: 'M800 461C858 461 826 584 880 584' },
]

const emails = [
	['Customers', 'Frost Alerts is yours, free through May'],
	['Trials', 'Tonight’s low is 31. Here’s your list.'],
	['Lapsed', 'Remember the petunias last April?'],
] as const

const benchCss: CSSObject = { display: 'block', width: '100%' }
const stockCss: CSSObject = {
	background: sheet,
	outline: '1px solid color-mix(in oklab, currentColor 9%, transparent)',
	color: ink,
	boxShadow: '0 1px 2px rgb(0 0 0 / .14), 0 14px 26px -18px rgb(0 0 0 / .5)',
}
const pageArtCss: CSSObject = {
	...stockCss,
	padding: u(8),
	'& > div': {
		display: 'grid',
		justifyItems: 'start',
		gap: u(10),
		padding: `${u(14)} ${u(10)} ${u(10)}`,
	},
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: u(23),
		lineHeight: 1.08,
		letterSpacing: '-0.02em',
	},
	'& span': {
		padding: `${u(5)} ${u(12)}`,
		background: 'oklch(0.33 0.07 255)',
		color: 'white',
		fontWeight: 600,
	},
}
const emailsCss: CSSObject = {
	'& li': {
		...stockCss,
		position: 'relative',
		width: u(296),
		padding: `${u(9)} ${u(14)} ${u(11)}`,
		borderTop: `${u(4)} solid var(--mark)`,
		lineHeight: 1.35,
	},
	'& li + li': { marginTop: u(-4) },
	'& li:nth-of-type(2)': { marginLeft: u(12) },
	'& li:nth-of-type(3)': { marginLeft: u(24) },
	'& b': { display: 'block', fontWeight: 600, color: softInk },
}
const adsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: `${u(196)} ${u(114)}`,
	gridTemplateRows: `${u(54)} ${u(122)}`,
	gap: u(10),
	fontFamily: 'var(--font-display)',
	fontWeight: 650,
	lineHeight: 1.12,
	'& > *': { padding: u(11) },
	'& .banner': {
		display: 'flex',
		alignItems: 'center',
		background: 'oklch(0.33 0.07 255)',
		color: 'oklch(0.97 0.02 95)',
		fontSize: u(16),
	},
	'& .story': {
		gridRow: 'span 2',
		display: 'flex',
		flexDirection: 'column',
		justifyContent: 'space-between',
		background: 'oklch(0.7 0.16 8)',
		color: 'oklch(0.2 0.05 8)',
		fontSize: u(19),
	},
	'& .story b': { fontSize: u(42), lineHeight: 0.9, letterSpacing: '-0.05em' },
	'& .square': {
		display: 'flex',
		flexDirection: 'column',
		justifyContent: 'space-between',
		background: 'oklch(0.92 0.14 98)',
		color: 'oklch(.25 .03 260)',
		fontSize: u(20),
	},
	'& .square small': { fontSize: u(14), fontWeight: 600 },
}
const sheetArtCss: CSSObject = {
	...stockCss,
	display: 'grid',
	gap: u(7),
	padding: `${u(14)} ${u(16)}`,
	lineHeight: 1.35,
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: u(16.5),
		lineHeight: 1.15,
	},
	'& p': { color: softInk },
}
const countStore = keyframes({ from: { scale: '.35', opacity: 0.15 } })
const reportCss: CSSObject = {
	...stockCss,
	display: 'grid',
	gap: u(9),
	padding: `${u(14)} ${u(16)}`,
	lineHeight: 1.35,
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: u(21),
		lineHeight: 1.1,
	},
	'& div': {
		display: 'grid',
		gridTemplateColumns: 'repeat(20, minmax(0, 1fr))',
		gap: u(4),
	},
	'& i': {
		aspectRatio: '1',
		borderRadius: '50%',
		background: 'light-dark(#d9dee6,#435166)',
	},
	'& .on': {
		background: 'var(--thread)',
		animation: `${countStore} .3s ease-out backwards`,
	},
}

const wall: ReadonlyArray<{
	strand: Strand
	name: string
	/** Position on the wide wall. */
	place: CSSObject
	art: ReactNode
}> = [
	{
		strand: 'pink',
		name: 'Landing page',
		place: { left: u(0), top: u(0), width: u(320) },
		art: (
			<div css={pageArtCss}>
				<ColdBench />
				<div>
					<strong>One cold night. Forty flats of petunias.</strong>
					<span>Turn on Frost Alerts</span>
				</div>
			</div>
		),
	},
	{
		strand: 'yellow',
		name: 'Ads, in the sizes you need',
		place: { left: u(880), top: u(0), width: u(320) },
		art: (
			<div css={adsCss}>
				<p className="banner">Bring in the basil by 4.</p>
				<p className="story">
					<b>31°</b>
					<span>Tonight. Here’s your list.</span>
				</p>
				<p className="square">
					<span>Your 4 p.m. text: tables 3, 7 and 9.</span>
					<small>Frost Alerts</small>
				</p>
			</div>
		),
	},
	{
		strand: 'green',
		name: 'Three emails',
		place: { left: u(0), top: u(388), width: u(322) },
		art: (
			<ul css={emailsCss}>
				{emails.map(([to, subject]) => (
					<li key={to}>
						<b>{to}</b>
						{subject}
					</li>
				))}
			</ul>
		),
	},
	{
		strand: 'blue',
		name: 'Sales one-pager',
		place: { left: u(900), top: u(254), width: u(280) },
		art: (
			<div css={sheetArtCss}>
				<strong>“My phone already has weather.”</strong>
				<p>
					Your phone knows the town. It doesn’t know the begonias are on table
					7, by the door.
				</p>
			</div>
		),
	},
	{
		strand: 'orange',
		name: 'Wednesday’s report',
		place: { left: u(880), top: u(456), width: u(320) },
		art: (
			<div css={reportCss}>
				<strong>23 of 40 stores, one day in</strong>
				<div aria-hidden="true">
					{Array.from({ length: 40 }, (_, index) => (
						<i
							key={index}
							style={{ animationDelay: `${2.14 + index * 0.034}s` }}
							className={index < 23 ? 'on' : undefined}
						/>
					))}
				</div>
				<p>
					The 31° ad brought in 14 of them. The banner brought one, so its
					budget should move.
				</p>
			</div>
		),
	},
]

// A highlight leads its thread, then the corresponding piece of the launch lands.
function strandDelay(strand: Strand) {
	return wall.findIndex((asset) => asset.strand === strand) * 0.26
}
function BriefWall() {
	return (
		<div css={wallFrameCss}>
			<div css={wallCss}>
				<svg viewBox="0 0 1200 664" aria-hidden="true" css={threadsCss}>
					{threads.map((thread) => (
						<path
							key={thread.strand}
							d={thread.d}
							pathLength="1"
							style={{
								stroke: strands[thread.strand].thread,
								animationDelay: `${strandDelay(thread.strand) + 0.25}s`,
							}}
						/>
					))}
				</svg>
				<div css={briefCss}>
					<p className="title">Launch brief: Frost Alerts</p>
					<p className="date">Live Tuesday, March 3</p>
					{briefLines.map((line) => (
						<p
							key={line.text}
							className={line.side}
							css={briefLineCss}
							style={
								line.mark
									? {
											...strandVars(line.mark),
											animationDelay: `${strandDelay(line.mark)}s`,
										}
									: undefined
							}
						>
							{line.mark ? <mark>{line.text}</mark> : line.text}
							{line.rest ? <span>{line.rest}</span> : null}
						</p>
					))}
				</div>
				<ul css={assetsCss}>
					{wall.map((asset, index) => (
						<li
							key={asset.name}
							css={[assetCss, { [wide]: asset.place }]}
							style={
								{
									...strandVars(asset.strand),
									'--delay': `${strandDelay(asset.strand) + 0.9}s`,
								} as CSSProperties
							}
						>
							<span aria-hidden="true" css={hangingCss}>
								{wall.slice(index).map((other, offset) => (
									<i
										key={other.name}
										className={offset === 0 ? 'ends' : undefined}
										style={
											{
												'--x': String(index + offset),
												'--c': strands[other.strand].thread,
											} as CSSProperties
										}
									/>
								))}
							</span>
							<p className="name">{asset.name}</p>
							{asset.art}
						</li>
					))}
				</ul>
			</div>
		</div>
	)
}

const offers = {
	may: { label: 'Free through May', text: 'free through May' },
	days: { label: 'Free for 60 days', text: 'free for 60 days' },
} as const
type Offer = keyof typeof offers

const offerPlaces = [
	['Landing page button', 'Turn it on, ', ''],
	['Customer email subject', 'Frost Alerts is yours, ', ''],
	['Third LinkedIn ad', 'Texts by 4 p.m., ', '.'],
	['Back of the one-pager', 'Current customers get it ', '.'],
	['Partner’s newsletter', 'For Larkspur stores, it’s ', '.'],
	['Support’s saved reply', 'Yes, it’s ', '. No card needed.'],
	['That one footnote', 'Offer: ', ', then $19 a month.'],
] as const

const tags = [
	['linkedin / paid-social', '412'],
	['LinkedIn / Paid Social', '288'],
	['li / cpc', '141'],
	['linkedin.com / referral', '97'],
	['Linkedin / spring_launch_FINAL', '62'],
] as const

const cuts: ReadonlyArray<{
	at: string
	/** Start and length in seconds of a 47-minute recording. */
	from: number
	length: number
	moment: string
	piece: string
}> = [
	{
		at: '4:10',
		from: 250,
		length: 70,
		moment: 'Roz tells the $900 petunia story',
		piece: 'LinkedIn clip, captioned',
	},
	{
		at: '7:35',
		from: 455,
		length: 150,
		moment: 'Three signs a clear night will freeze',
		piece: 'Carousel',
	},
	{
		at: '12:20',
		from: 740,
		length: 50,
		moment: '“I stopped sleeping next to a thermometer”',
		piece: 'Quote for the landing page',
	},
	{
		at: '16:05',
		from: 965,
		length: 170,
		moment: 'The slide about microclimates',
		piece: 'Blog post with the chart redrawn',
	},
	{
		at: '19:48',
		from: 1188,
		length: 90,
		moment: 'Someone asks about cloth or plastic',
		piece: 'Search article',
	},
	{
		at: '24:30',
		from: 1470,
		length: 130,
		moment: 'The demo, minus the login fumble',
		piece: 'Product page video',
	},
	{
		at: '28:15',
		from: 1695,
		length: 60,
		moment: 'The pricing question',
		piece: 'New line on the sales one-pager',
	},
	{
		at: '31:40',
		from: 1900,
		length: 140,
		moment: 'Roz’s closing-time routine',
		piece: 'Printable checklist',
	},
	{
		at: '36:52',
		from: 2212,
		length: 80,
		moment: 'Two panelists disagree about heaters',
		piece: 'Newsletter opener',
	},
	{
		at: '41:10',
		from: 2470,
		length: 200,
		moment: 'Eleven leftover questions',
		piece: 'Help center answers',
	},
]
const recordingLength = 47 * 60

function Recording() {
	return (
		<svg
			viewBox="0 0 1120 120"
			preserveAspectRatio="none"
			role="img"
			aria-label="A 47-minute recording with ten marked passages spread across it"
			css={recordingCss}
		>
			{cuts.map((cut) => (
				<rect
					key={cut.at}
					className="cut"
					x={(cut.from / recordingLength) * 1120}
					width={(cut.length / recordingLength) * 1120}
					height="120"
				/>
			))}
			{Array.from({ length: 160 }, (_, index) => {
				const second = ((index + 0.5) / 160) * recordingLength
				const kept = cuts.some(
					(cut) => second >= cut.from && second <= cut.from + cut.length,
				)
				const height = 14 + ((index * 37) % 23) + ((index * index * 7) % 41)
				return (
					<rect
						key={index}
						className={kept ? 'kept' : 'wave'}
						x={index * 7 + 2}
						y={60 - height / 2}
						width="3"
						height={height}
					/>
				)
			})}
		</svg>
	)
}

export function Page() {
	const [offer, setOffer] = useState<Offer>('may')
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="marketing"
				layout="stack"
				action="Hand over your next brief"
				lead="It’s going to freeze tonight. Your customers need to move the petunias inside. Give your agent one brief and Kody puts the page, ads and emails to work. Tomorrow you’ll know which ad got growers to act."
				visual={<BriefWall />}
			/>

			<ForSection
				tone="panel"
				title="Monday, 4:50 p.m. Finance changes the offer."
				lead="The launch is tomorrow and the old wording is in seven places, one of which you’ll remember on Thursday. Change the line in the brief and every place that quoted it changes too."
			>
				<div css={offerCss}>
					<div css={offerPickCss}>
						<p className="line">
							Frost Alerts texts them by 4 p.m. with what to bring in.{' '}
							<mark>{offers[offer].label}</mark> for current customers.
						</p>
						<div role="group" aria-label="Choose the offer in the brief">
							{(Object.keys(offers) as Array<Offer>).map((key) => (
								<Button
									key={key}
									variant={key === offer ? 'primary' : 'secondary'}
									aria-pressed={key === offer}
									onClick={() => setOffer(key)}
								>
									{offers[key].label}
								</Button>
							))}
						</div>
						<p className="note">
							Drafts update by themselves. Anything already live waits for your
							yes, and you see the old wording beside the new.
						</p>
					</div>
					<dl css={placesCss} aria-live="polite">
						{offerPlaces.map(([place, before, after]) => (
							<div key={place}>
								<dt>{place}</dt>
								<dd>
									{before}
									<mark>{offers[offer].text}</mark>
									{after}
								</dd>
							</div>
						))}
					</dl>
				</div>
			</ForSection>

			<ForSection
				title="LinkedIn is in your report under five names"
				lead="There’s a UTM spreadsheet. It’s pinned in Slack, it has a tab called USE THIS ONE, and the contractor who built the spring ads never saw it."
			>
				<div css={tagsCss}>
					<ul css={tagListCss} aria-label="Sessions by campaign tag">
						{tags.map(([tag, count]) => (
							<li key={tag}>
								<code>{tag}</code>
								<span>{count}</span>
							</li>
						))}
					</ul>
					<svg
						viewBox="0 0 160 300"
						preserveAspectRatio="none"
						aria-hidden="true"
						css={mergeCss}
					>
						{[30, 90, 150, 210, 270].map((y) => (
							<path key={y} d={`M0 ${y}C90 ${y} 70 150 160 150`} />
						))}
					</svg>
					<p css={tagSumCss}>
						<strong>1,000</strong>
						visits from LinkedIn, and it was your best channel all along
					</p>
				</div>
				<div css={tagNotesCss}>
					<div>
						<h3>Links come out right the first time</h3>
						<p>
							Anyone on the team asks for a link in Slack and gets one that
							follows your naming. A stray capital L in an ad gets flagged
							before the ad spends anything, and the old misspellings are
							counted where they belong.
						</p>
					</div>
					<div>
						<h3>The first-of-the-month deck writes its own draft</h3>
						<p>
							No more screenshots of Google Analytics cropped into slide 9. Your
							template arrives filled in, with spend beside pipeline from
							HubSpot, and a note on the number your VP will ask about.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="That webinar had ten pieces in it"
				lead="Six weeks of planning, 47 good minutes, one “here’s the recording” email. Drop the file in the campaign folder and get the cuts back, each written for where it’s going."
			>
				<div css={webinarCss}>
					<Recording />
					<ol css={cutsCss}>
						{cuts.map((cut) => (
							<li key={cut.at}>
								<span>{cut.at}</span>
								<div>
									<h3>{cut.piece}</h3>
									<p>{cut.moment}</p>
								</div>
							</li>
						))}
					</ol>
				</div>
			</ForSection>

			<ForSection title="You’ve deleted “thrilled to announce” enough times">
				<div css={voiceCss}>
					<div css={proofCss}>
						<p>
							<del>We’re thrilled to announce</del> Frost Alerts
							<del>, a revolutionary solution for modern growers,</del> is live.
							It <del>delivers actionable insights</del>{' '}
							<ins>texts you by 4 p.m.</ins> so you can{' '}
							<del>stay ahead of the storm</del>{' '}
							<ins>get the basil inside before you lock up.</ins>
						</p>
					</div>
					<div css={voiceCopyCss}>
						<p>
							The brand guide is 38 pages and says “bold but approachable.” The
							real voice lives in the edits you make to everyone’s drafts at
							6 p.m.
						</p>
						<p>
							Your agent keeps those edits. It remembers that you say “stores”
							and never “retail partners,” that legal wants “helps prevent,” and
							that nobody here has ever been thrilled. The freelancer’s draft,
							the partner’s blurb and the product manager’s release notes all
							get the same read before they reach you.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Five logins between the brief and the launch"
				lead="One names the links, one builds the page, one holds the calendar, one learns your voice and one moves the numbers. You’re the part that connects them."
			>
				<ForLedger
					rows={[
						{
							name: 'UTM.io',
							price: 'Professional: $69/month',
							job: 'Tracking links and naming rules',
							instead:
								'Every link in a launch is tagged when it’s made, and your naming rules live where people already ask for links.',
						},
						{
							name: 'Unbounce',
							price: 'Experiment: $149/month billed monthly, three users',
							job: 'Landing pages and A/B tests',
							instead:
								'A page per campaign on your own domain, built from the brief, with the second headline ready to test.',
						},
						{
							name: 'CoSchedule',
							price: 'Professional: $49/month billed annually, two seats',
							job: 'The marketing calendar and social scheduling',
							instead:
								'A calendar that moves the emails, posts and ads together when the ship date slips a week.',
						},
						{
							name: 'Jasper',
							price: 'Pro: $59/month per seat billed yearly',
							job: 'Drafting copy in a brand voice',
							instead:
								'A voice learned from your actual edits, used by whichever AI your team likes to write with.',
						},
						{
							name: 'Supermetrics',
							price: 'Growth: $177/month billed yearly, two users',
							job: 'Pulling ad and analytics numbers into Sheets',
							instead:
								'The numbers land in your sheet and your deck with the odd one already explained.',
						},
					]}
					keep={[
						'HubSpot',
						'Google Analytics',
						'Google Ads',
						'LinkedIn Ads',
						'Google Slides',
						'Slack',
					]}
					keepNote="Your contacts, ad accounts and history stay put. Kody works through them, so sales still sees every lead in HubSpot and nobody has to move a list the week of a launch."
					sources={[
						{ label: 'UTM.io', href: 'https://web.utm.io/pricing/' },
						{ label: 'Unbounce', href: 'https://unbounce.com/pricing/' },
						{ label: 'CoSchedule', href: 'https://coschedule.com/pricing' },
						{ label: 'Jasper', href: 'https://www.jasper.ai/pricing' },
						{ label: 'Supermetrics', href: 'https://supermetrics.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="marketing"
				title="Give it the brief you’re sitting on"
				prompt="I run marketing for a software company. We use HubSpot, Google Analytics, LinkedIn Ads and Slack. I’ll paste the brief for our next launch. Draft the landing page, an email each for customers, trials and lapsed accounts, and three LinkedIn ads, then make every tracking link with our naming rules. The morning after launch, post in Slack which ad and which email brought signups."
			/>
		</ForPage>
	)
}

const tint = keyframes({ from: { backgroundSize: '0% 100%' } })
const draw = keyframes({
	from: { strokeDashoffset: 1 },
	to: { strokeDashoffset: 0 },
})
const arrive = keyframes({
	from: { opacity: 0, transform: 'translateY(10px)' },
})

const wallFrameCss: CSSObject = { containerType: 'inline-size' }
const wallCss: CSSObject = {
	'--u': 'min(100cqw / 358, 1.15px)',
	position: 'relative',
	display: 'grid',
	justifyContent: 'center',
	fontSize: u(14.5),
	[wide]: { '--u': 'calc(100cqw / 1200)', display: 'block', height: u(664) },
}
const threadsCss: CSSObject = {
	visibility: 'hidden',
	position: 'absolute',
	inset: 0,
	width: '100%',
	height: '100%',
	'& path': {
		fill: 'none',
		strokeWidth: 3.5,
		strokeLinecap: 'round',
		strokeDasharray: 1,
		animation: `${draw} .8s ease-in-out backwards`,
	},
	[wide]: { visibility: 'visible' },
}
const briefCss: CSSObject = {
	...stockCss,
	position: 'relative',
	zIndex: 1,
	width: u(358),
	padding: `${u(24)} ${u(16)}`,
	boxSizing: 'border-box',
	fontSize: u(15.5),
	'& .title': {
		fontFamily: 'var(--font-display)',
		fontSize: u(25),
		fontWeight: 700,
		lineHeight: u(32),
		letterSpacing: '-0.02em',
	},
	'& .date': {
		marginBottom: u(16),
		lineHeight: u(24),
		color: softInk,
	},
	[wide]: {
		position: 'absolute',
		left: u(400),
		top: u(70),
		width: u(400),
		padding: `${u(30)} ${u(28)}`,
		fontSize: u(17),
	},
}
const briefLineCss: CSSObject = {
	position: 'relative',
	display: 'flex',
	alignItems: 'center',
	gap: u(6),
	height: u(34),
	whiteSpace: 'nowrap',
	'& mark': {
		padding: `${u(2)} ${u(4)}`,
		marginInline: u(-4),
		background:
			'linear-gradient(var(--mark),var(--mark)) left center / 100% 100% no-repeat',
		animation: `${tint} .36s ease-out backwards`,
		animationDelay: 'inherit',
		color: ink,
		lineHeight: 1.35,
	},
	'& span': { marginLeft: u(4) },
	[wide]: {
		// Each highlight is tied to the edge of the sheet, where its thread starts.
		'&.left::before, &.right::after': {
			content: '""',
			height: u(3.5),
			background: 'var(--thread)',
		},
		'&.left::before': {
			position: 'absolute',
			left: u(-28),
			width: u(24),
		},
		'&.right': { marginRight: u(-28) },
		'&.right::after': { flex: 1, marginLeft: u(-2) },
	},
}
const assetsCss: CSSObject = {
	display: 'grid',
	gap: u(30),
	paddingTop: u(30),
	[wide]: { display: 'block', paddingTop: 0 },
}
const assetCss: CSSObject = {
	position: 'relative',
	width: u(320),
	marginLeft: u(38),
	animation: `${arrive} .5s ease-out var(--delay) backwards`,
	'& .name': {
		marginBottom: u(6),
		fontWeight: 650,
		lineHeight: u(22),
		color: colors.text,
	},
	[wide]: {
		position: 'absolute',
		marginLeft: 0,
	},
}
/** On narrow screens the threads hang down the margin instead. */
const hangingCss: CSSObject = {
	'& i': {
		position: 'absolute',
		left: `calc(var(--u) * (var(--x) * 6 - 36))`,
		top: u(-30),
		bottom: 0,
		borderLeft: `${u(2.5)} solid var(--c)`,
	},
	'& .ends': {
		bottom: 'auto',
		width: `calc(var(--u) * (32 - var(--x) * 6))`,
		height: u(78),
		borderBottom: `${u(2.5)} solid var(--c)`,
		borderBottomLeftRadius: u(8),
	},
	[wide]: { display: 'none' },
}

const offerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const offerPickCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& .line': {
		marginBottom: spacing.sm,
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.5rem, 2.6vw, 2.1rem)',
		fontWeight: 600,
		lineHeight: 1.35,
		letterSpacing: '-0.015em',
	},
	'& mark': {
		paddingInline: spacing.xs,
		background: strands.green.mark,
		color: ink,
		boxDecorationBreak: 'clone',
	},
	'& > div': { display: 'flex', flexWrap: 'wrap', gap: spacing.sm },
	'& .note': { color: colors.textMuted },
}
const placesCss: CSSObject = {
	...stockCss,
	padding: `${spacing.sm} clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	'& > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, .65fr) minmax(0, 1fr)',
		gap: `0 ${spacing.md}`,
		alignItems: 'baseline',
		paddingBlock: spacing.md,
	},
	'& > div + div': { borderTop: '1px solid var(--for-line)' },
	'& dt': { fontSize: '.92rem', color: softInk },
	'& dd': { fontWeight: 600 },
	'& mark': {
		padding: `0 ${spacing.xs}`,
		whiteSpace: 'nowrap',
		background: strands.green.mark,
		color: ink,
		boxDecorationBreak: 'clone',
	},
	'@media (max-width: 600px)': {
		'& > div': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}

const tagsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.35fr) minmax(4rem, .5fr) minmax(0, 1fr)',
	alignItems: 'center',
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.md,
	},
}
const tagListCss: CSSObject = {
	'& li': {
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'center',
		gap: spacing.md,
		height: '3.75rem',
		paddingRight: spacing.md,
		fontSize: 'clamp(.9rem, 1.7vw, 1.25rem)',
		fontVariantNumeric: 'tabular-nums',
	},
	'& code': { fontFamily: 'var(--font-mono, monospace)' },
	'& span': { fontWeight: 650 },
	'@media (max-width: 760px)': {
		'& li': { height: '2.75rem', borderBottom: '1px solid var(--for-line)' },
	},
}
const mergeCss: CSSObject = {
	width: '100%',
	height: '18.75rem',
	'& path': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 3,
		vectorEffect: 'non-scaling-stroke',
	},
	'@media (max-width: 760px)': { display: 'none' },
}
const tagSumCss: CSSObject = {
	paddingLeft: spacing.md,
	fontSize: '1.1rem',
	'& strong': {
		display: 'block',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(4rem, 8vw, 6.5rem)',
		lineHeight: 1,
		letterSpacing: '-0.05em',
		color: 'var(--for-accent)',
	},
	'@media (max-width: 760px)': { paddingLeft: 0 },
}
const tagNotesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	'& div': { display: 'grid', alignContent: 'start', gap: spacing.sm },
	'& h3': { fontSize: '1.35rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const webinarCss: CSSObject = { display: 'grid', gap: spacing.xl }
const recordingCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'clamp(5rem, 11vw, 8rem)',
	'& .cut': { fill: 'var(--for-accent)', opacity: 0.2 },
	'& .wave': { fill: colors.textMuted, opacity: 0.45 },
	'& .kept': { fill: 'var(--for-accent)' },
}
const cutsCss: CSSObject = {
	columns: 2,
	columnGap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '3.75rem minmax(0, 1fr)',
		alignItems: 'baseline',
		paddingBlock: spacing.md,
		breakInside: 'avoid',
		borderTop: '1px solid var(--for-line)',
	},
	'& li > span': {
		fontWeight: 650,
		fontVariantNumeric: 'tabular-nums',
		color: 'var(--for-accent)',
	},
	'& h3': { fontSize: '1.15rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { color: colors.textMuted },
	'@media (max-width: 760px)': { columns: 1 },
}

const voiceCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const redPen = 'light-dark(oklch(0.52 0.21 20),oklch(.8 .125 20))'
const proofCss: CSSObject = {
	...stockCss,
	padding: `clamp(${spacing.lg}, 5vw, calc(${spacing.xl} * 2))`,
	fontSize: 'clamp(1.25rem, 2.3vw, 1.75rem)',
	fontWeight: 500,
	lineHeight: 1.65,
	'& del': {
		color: softInk,
		textDecorationColor: redPen,
		textDecorationThickness: '.12em',
	},
	'& ins': {
		color: redPen,
		fontWeight: 650,
		textDecorationThickness: '.06em',
		textUnderlineOffset: '.2em',
	},
}
const voiceCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	fontSize: '1.08rem',
}
