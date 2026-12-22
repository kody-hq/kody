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

const palette: ForPalette = {
	accent: ['oklch(0.5 0.19 8)', 'oklch(0.8 0.13 8)'],
	paper: ['oklch(0.98 0.006 215)', 'oklch(0.19 0.022 235)'],
	panel: ['oklch(0.935 0.022 215)', 'oklch(0.235 0.028 235)'],
}

/** Client brand marks for the fan: ground, ink, and a repeating pattern. */
type Deck = {
	name: string
	ground: string
	ink: string
	art: string
	pattern: string
	size?: string
}

const stripes = (angle: number, ink: string, on: number, off: number) =>
	`repeating-linear-gradient(${angle}deg, ${ink} 0 ${on}px, transparent ${on}px ${on + off}px)`
const dots = (ink: string, radius: number) =>
	`radial-gradient(circle, ${ink} ${radius}px, transparent ${radius + 0.8}px)`

const firstDecks: ReadonlyArray<Deck> = [
	{
		name: 'Marlow Dental',
		ground: 'oklch(0.88 0.07 190)',
		ink: 'oklch(0.27 0.06 210)',
		art: 'oklch(0.95 0.03 190)',
		pattern: dots('oklch(0.6 0.1 200)', 5),
		size: '20px 20px',
	},
	{
		name: 'Pike & Rye',
		ground: 'oklch(0.42 0.13 28)',
		ink: 'oklch(0.96 0.03 85)',
		art: 'oklch(0.93 0.05 85)',
		pattern: `linear-gradient(oklch(0.55 0.16 28 / .55) 50%, transparent 0), linear-gradient(90deg, oklch(0.55 0.16 28 / .55) 50%, transparent 0)`,
		size: '24px 24px',
	},
	{
		name: 'Cedar Row Homes',
		ground: 'oklch(0.36 0.06 155)',
		ink: 'oklch(0.95 0.03 130)',
		art: 'oklch(0.8 0.08 140)',
		pattern: stripes(0, 'oklch(0.5 0.08 150)', 3, 13),
	},
	{
		name: 'Ondine Swim',
		ground: 'oklch(0.72 0.15 45)',
		ink: 'oklch(0.23 0.06 270)',
		art: 'oklch(0.4 0.13 268)',
		pattern: stripes(55, 'oklch(0.62 0.13 255)', 10, 14),
	},
	{
		name: 'Truefoot Running',
		ground: 'oklch(0.9 0.17 110)',
		ink: 'oklch(0.22 0.02 110)',
		art: 'oklch(0.27 0.01 110)',
		pattern: stripes(-60, 'oklch(0.9 0.17 110)', 3, 12),
	},
	{
		name: 'Juno Lighting',
		ground: 'oklch(0.29 0.05 300)',
		ink: 'oklch(0.94 0.08 95)',
		art: 'oklch(0.97 0.018 95)',
		pattern: 'none',
	},
]
const secondDecks: ReadonlyArray<Deck> = [
	{
		name: 'Bellwether Vets',
		ground: 'oklch(0.83 0.09 350)',
		ink: 'oklch(0.3 0.1 355)',
		art: 'oklch(0.93 0.04 350)',
		pattern: dots('oklch(0.62 0.16 355)', 3),
		size: '14px 14px',
	},
	{
		name: 'Harbor Kayak',
		ground: 'oklch(0.45 0.12 250)',
		ink: 'oklch(0.97 0.02 220)',
		art: 'oklch(0.86 0.07 220)',
		pattern: stripes(0, 'oklch(0.6 0.12 235)', 8, 12),
	},
	{
		name: 'Nightjar Coffee',
		ground: 'oklch(0.27 0.03 50)',
		ink: 'oklch(0.88 0.08 75)',
		art: 'oklch(0.68 0.12 60)',
		pattern: stripes(45, 'oklch(0.38 0.06 50)', 6, 10),
	},
	{
		name: 'Loam Garden Center',
		ground: 'oklch(0.82 0.13 135)',
		ink: 'oklch(0.27 0.06 145)',
		art: 'oklch(0.94 0.05 125)',
		pattern: dots('oklch(0.55 0.13 140)', 7),
		size: '28px 28px',
	},
	{
		name: 'Foxglove Books',
		ground: 'oklch(0.55 0.17 305)',
		ink: 'oklch(0.985 0.01 305)',
		art: 'oklch(0.88 0.06 305)',
		pattern: stripes(90, 'oklch(0.66 0.13 305)', 4, 8),
	},
	{
		name: 'Copperline HVAC',
		ground: 'oklch(0.66 0.15 52)',
		ink: 'oklch(0.2 0.03 50)',
		art: 'oklch(0.96 0.02 70)',
		pattern: 'none',
	},
]

function DeckCard(props: { deck: Deck; index: number; children?: ReactNode }) {
	const { deck, index } = props
	const fromCenter = index - 5.5
	return (
		<li
			css={deckCss}
			style={
				{
					'--ground': deck.ground,
					'--ink': deck.ink,
					'--art': deck.art,
					'--tilt': `${fromCenter * 1.15}deg`,
					'--drop': `${fromCenter * fromCenter * 1.5}px`,
					animationDelay: index === 5 ? '.35s, 1.4s' : `${index * 0.07}s`,
				} as CSSProperties
			}
		>
			<div css={spineCss}>
				<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
					{props.index === 5 ? (
						<path d="M10 3v9M10 16v1" className="mark" />
					) : (
						<path d="M3 11l5 5L17 4" className="mark" />
					)}
				</svg>
				<span>{deck.name}</span>
			</div>
			<div
				css={deckArtCss}
				style={{ backgroundImage: deck.pattern, backgroundSize: deck.size }}
			>
				{props.children}
			</div>
		</li>
	)
}

function DeckFan() {
	const [ready, setReady] = useState(false)
	return (
		<figure
			css={fanFigureCss}
			style={{
				backgroundImage: `linear-gradient(0deg,#110f0dc9,transparent 54%),url("${publicAsset('/images/for/design-studios.webp')}")`,
			}}
		>
			<div css={fanCss}>
				<ul css={handCss}>
					{firstDecks.map((deck, i) => (
						<DeckCard key={deck.name} deck={deck} index={i}>
							{i === 5 ? (
								<div css={coverCss}>
									<span>November</span>
									<strong>Cost per lead, up 38%</strong>
									<svg viewBox="0 0 120 40" aria-hidden="true">
										<path
											d="M1 30L19 32 36 27 55 29 76 22 94 24 116 5V40H1Z"
											fill="oklch(.9 .04 25)"
										/>
										<path
											d="M1 30L19 32 36 27 55 29 76 22 94 24 116 5"
											stroke="currentColor"
											strokeWidth="2.5"
											fill="none"
										/>
										<circle cx="116" cy="5" r="4" fill="oklch(.55 .22 25)" />
									</svg>
									<em>{ready ? 'Smaller territory' : 'What changed?'}</em>
								</div>
							) : null}
						</DeckCard>
					))}
				</ul>
				<ul css={handCss}>
					{secondDecks.map((deck, i) => (
						<DeckCard key={deck.name} deck={deck} index={i + 6}>
							{i === 5 ? (
								<div css={coverCss}>
									<span>November</span>
									<b>61</b>
									<strong>booked jobs</strong>
								</div>
							) : null}
						</DeckCard>
					))}
				</ul>
			</div>
			<figcaption css={fanNoteCss}>
				<p aria-live="polite">
					{ready
						? '“We cut the service area in half on November 14. Leads cost 38% more in November. Let’s check what we spent per booked job in the smaller area.”'
						: 'Juno cut its service area in half on November 14. You were on that call.'}
				</p>
				<Button size="sm" variant="secondary" onClick={() => setReady(!ready)}>
					{ready ? 'Show draft' : 'Add the call notes'}
				</Button>
			</figcaption>
		</figure>
	)
}

/** One dot per new patient, colored by where they came from. */
function PatientDots() {
	const groups = [
		{ label: 'Google search', count: 19, color: 'oklch(0.42 0.09 210)' },
		{ label: 'Google Maps', count: 11, color: 'oklch(0.66 0.12 195)' },
		{ label: 'Instagram', count: 4, color: 'oklch(0.65 0.17 25)' },
	]
	return (
		<ul css={patientCss}>
			{groups.map((group) => (
				<li key={group.label}>
					<span css={dotRowCss} aria-hidden="true">
						{Array.from({ length: group.count }, (_, i) => (
							<i key={i} style={{ background: group.color }} />
						))}
					</span>
					<span>
						{group.label}, {group.count}
					</span>
				</li>
			))}
		</ul>
	)
}

function SwimWeeks() {
	const weeks = [
		{ label: 'Nov 2', sales: 24, spend: 9 },
		{ label: 'Nov 9', sales: 21, spend: 8 },
		{ label: 'Nov 16', sales: 38, spend: 11 },
		{ label: 'Nov 23', sales: 71, spend: 17 },
	]
	return (
		<div css={swimCss}>
			<ul>
				{weeks.map((week) => (
					<li key={week.label}>
						<b>${week.sales}k</b>
						<span style={{ height: `${week.sales * 1.7}px` }}>
							<i style={{ height: `${week.spend * 1.7}px` }} />
						</span>
						<small>{week.label}</small>
					</li>
				))}
			</ul>
			<p>Shopify sales by week. The dark part is what ads cost.</p>
		</div>
	)
}

function HomeFunnel() {
	const steps = [
		{ label: 'Inquiries', now: 212, before: 240, width: 100, was: 113 },
		{ label: 'Tours', now: 58, before: 41, width: 62, was: 44 },
		{ label: 'Deposits', now: 9, before: 5, width: 27, was: 15 },
	]
	return (
		<ul css={funnelCss}>
			{steps.map((step) => (
				<li key={step.label}>
					<span
						css={funnelBarCss}
						style={
							{
								'--now': `${step.width * 0.88}%`,
								'--was': `${step.was * 0.88}%`,
							} as CSSProperties
						}
					>
						<b>{step.now}</b>
					</span>
					<span>
						{step.label}. Last November, {step.before}
						{step.label === 'Inquiries' ? ' (orange tick)' : ''}.
					</span>
				</li>
			))}
		</ul>
	)
}

const reports = {
	dental: {
		client: 'Marlow Dental',
		headline: 'Thirty-four new patients, and Tuesdays finally filled up.',
		ground: 'oklch(0.94 0.035 190)',
		ink: 'oklch(0.25 0.05 210)',
		chart: <PatientDots />,
		reader: 'Dr. Marlow reads it between cleanings',
		voice:
			'One page, no acronyms. She once asked what CTR stood for, so it has never appeared again.',
		rule: 'A lead counts when the front desk books it. Two calls from vendors were taken out.',
		send: 'An email she can read on her phone, first Friday, before 8 a.m.',
	},
	swim: {
		client: 'Ondine Swim',
		headline:
			'Black Friday carried the month, and the early-access email carried Black Friday.',
		ground: 'oklch(0.76 0.135 48)',
		ink: 'oklch(0.22 0.07 270)',
		chart: <SwimWeeks />,
		reader: 'Imani wants the argument, then the numbers',
		voice:
			'Short, opinionated, and willing to say which campaign was a dud. She’ll ask about returns, so they’re already subtracted.',
		rule: 'Sales come from Shopify. Meta and Google both claimed the same 212 orders, and the report says so.',
		send: 'Google Slides in the shared Slack channel, plus the raw sheet for her analyst.',
	},
	homes: {
		client: 'Cedar Row Homes',
		headline: 'Fewer inquiries than last year, and nearly twice the deposits.',
		ground: 'oklch(0.33 0.05 155)',
		ink: 'oklch(0.96 0.025 130)',
		chart: <HomeFunnel />,
		reader: 'A marketing director presents it to her board',
		voice:
			'Complete sentences, year over year, sources on every figure. She lifts the slides straight into her own deck.',
		rule: 'An inquiry needs a budget and a move date in HubSpot. Bare form fills go in the appendix.',
		send: 'PowerPoint in her template, three days ahead of the board meeting.',
	},
	hvac: {
		client: 'Copperline HVAC',
		headline: '61 jobs booked. 48 of them came from search.',
		ground: 'oklch(0.72 0.14 54)',
		ink: 'oklch(0.2 0.03 50)',
		chart: null,
		reader: 'Ray has never opened a dashboard',
		voice:
			'Two sentences and a question. If the word “impressions” shows up, Ray calls you.',
		rule: 'Only jobs that made it onto the dispatch board count, whatever the call tracker says.',
		send: 'A text. He replies “good” and that’s the monthly review.',
	},
} as const
type ReportKey = keyof typeof reports

const comments = [
	{
		text: '“Love it!! Tiny thing, can the logo go bigger?”',
		from: 'Imani, replying to last Tuesday’s email. She was looking at version 1.',
		done: 'Fixed in version 2',
	},
	{
		text: '“Is that last year’s suit?”',
		from: 'Imani’s co-founder, over WhatsApp, with a photo of his laptop screen.',
		done: 'It was. Swapped in version 3',
	},
	{
		text: '“Has to say ‘up to’ 30%.”',
		from: 'Their lawyer, forwarded twice, under the subject line “Re: Re: lunch”.',
		done: 'Fixed in version 3',
	},
] as const

/** Ondine's ad: a swimmer crossing pool lanes, seen from above. */
function SwimAd() {
	return (
		<div css={adCss}>
			<svg
				viewBox="0 0 400 500"
				role="img"
				aria-label="A swimwear ad with a swimmer seen from above, marked in three places with client comments"
			>
				<rect width="400" height="500" fill="oklch(0.72 0.11 215)" />
				<g
					fill="none"
					stroke="oklch(0.84 0.08 210)"
					strokeWidth="5"
					strokeLinecap="round"
				>
					<path d="M20 60q26 -16 52 0t52 0M250 118q26 -16 52 0t52 0M24 300q26 -16 52 0t52 0M262 352q26 -16 52 0t52 0M40 180q20 -12 40 0M300 230q20 -12 40 0" />
				</g>
				<g transform="translate(46 0)">
					{[140, 262].map((x) => (
						<g key={x}>
							<path
								d={`M${x} 0V500`}
								stroke="oklch(0.97 0.01 90)"
								strokeWidth="9"
							/>
							<path
								d={`M${x} 0V500`}
								stroke="oklch(0.62 0.2 32)"
								strokeWidth="9"
								strokeDasharray="22 22"
							/>
						</g>
					))}
					<g strokeLinecap="round" strokeLinejoin="round" fill="none">
						<g stroke="oklch(0.9 0.05 210)" strokeWidth="3">
							<path d="M170 372q-10 30 2 60M232 372q10 30 -2 60M200 390v52" />
						</g>
						<g stroke="oklch(0.56 0.09 50)">
							<path d="M184 208 170 164 184 112" strokeWidth="15" />
							<path d="M217 210 238 250 232 292" strokeWidth="15" />
							<path d="M192 292 187 336 190 376" strokeWidth="17" />
							<path d="M209 292 215 332 211 366" strokeWidth="17" />
						</g>
					</g>
					<path
						d="M178 206Q200 194 223 206Q221 236 215 254Q216 276 221 296Q200 308 180 296Q185 276 186 254Q179 236 178 206Z"
						fill="oklch(0.56 0.09 50)"
					/>
					<path
						d="M184 203 191 200 196 232 205 232 210 200 217 203 214 240Q213 254 215 262Q216 280 222 296Q201 310 179 296Q185 280 186 262Q188 252 186 240Z"
						fill="oklch(0.3 0.13 275)"
					/>
					<path
						d="M187 262Q201 268 215 262L217 274Q201 281 184 274Z"
						fill="oklch(0.75 0.15 48)"
					/>
					<path d="M193 184h15v18h-15z" fill="oklch(0.56 0.09 50)" />
					<ellipse
						cx="201"
						cy="172"
						rx="17"
						ry="21"
						fill="oklch(0.95 0.02 90)"
					/>
					<path
						d="M201 151v42"
						stroke="oklch(0.8 0.03 90)"
						strokeWidth="2.5"
						fill="none"
					/>
				</g>
			</svg>
			<p css={adLogoCss}>Ondine</p>
			<p css={adOfferCss}>
				Up to 30% off
				<span>Early access, this week</span>
			</p>
			<b css={pinCss} style={{ top: '14%', left: '9%' }}>
				1
			</b>
			<b css={pinCss} style={{ top: '46%', left: '65%' }}>
				2
			</b>
			<b css={pinCss} style={{ top: '80%', left: '78%' }}>
				3
			</b>
		</div>
	)
}

const asks = [
	{ ask: 'make it square for LinkedIn?', hours: 0.5 },
	{ ask: 'add our Boise location?', hours: 3 },
	{ ask: 'pull TikTok into the report?', hours: 1.5 },
	{ ask: 'hop on a call with the web people?', hours: 1 },
	{ ask: 'turn this into a landing page?', hours: 6, over: true },
] as const

export function Page() {
	const [active, setActive] = useState<ReportKey>('dental')
	const report = reports[active]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="marketing-agencies"
				layout="panorama"
				action="Build a report for one client"
				lead="Ask your AI agent to build a reporting tool with Kody from your best client deck. Use it for all twelve accounts. Then say “For Ray, count booked jobs instead of leads.”"
				visual={<DeckFan />}
			/>

			<ForSection
				tone="panel"
				title="Ray doesn’t want Imani’s report"
				lead="Nobody cropped a chart out of Ads Manager for any of these. Pick a client and watch the metric, the length and the manners change."
			>
				<div css={reportWrapCss}>
					<div role="group" aria-label="Choose a client" css={pickerCss}>
						{(Object.keys(reports) as Array<ReportKey>).map((key) => (
							<Button
								key={key}
								size="sm"
								variant={key === active ? 'primary' : 'secondary'}
								aria-pressed={key === active}
								onClick={() => setActive(key)}
							>
								{reports[key].client}
							</Button>
						))}
					</div>
					<div aria-live="polite" css={reportCss}>
						<div
							css={slideCss}
							style={{ background: report.ground, color: report.ink }}
						>
							<p css={slideTopCss}>
								<b>{report.client}</b>
								<span>November</span>
							</p>
							<h3 css={report.chart ? slideTitleCss : slideTextCss}>
								{report.headline}
							</h3>
							{report.chart ?? (
								<p css={slideAskCss}>
									First cold week was the 11th and the phones went. Want to hold
									the budget through January?
								</p>
							)}
							<p css={slideFootCss}>Prepared by Fieldhouse</p>
						</div>
						<div css={readerCss}>
							<h3>{report.reader}</h3>
							<dl>
								<div>
									<dt>How it talks</dt>
									<dd>{report.voice}</dd>
								</div>
								<div>
									<dt>What counts</dt>
									<dd>{report.rule}</dd>
								</div>
								<div>
									<dt>How it arrives</dt>
									<dd>{report.send}</dd>
								</div>
							</dl>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="“Looks great!” was about the old version"
				lead="Clients approve things wherever they happen to be standing. Let them. Every reply gets matched to the ad it was about, and nothing goes live on a maybe."
			>
				<div css={approvalCss}>
					<SwimAd />
					<div css={threadCss}>
						<ol>
							{comments.map((comment, i) => (
								<li key={comment.text}>
									<b css={markCss}>{i + 1}</b>
									<div>
										<h3>{comment.text}</h3>
										<p>{comment.from}</p>
										<p>{comment.done}</p>
									</div>
								</li>
							))}
						</ol>
						<div css={signedCss}>
							<p>
								<strong>Version 3 is approved.</strong> Imani Reyes, Thursday,
								4:12 p.m. She answered “yes, go” to one email with one picture
								in it.
							</p>
							<p>
								When someone asks in January who signed off on the discount
								line, you’ll have her sentence and the exact ad above it.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="“Can you just” adds up to 12 hours"
				lead="Each one is too small to argue about. So the hours get counted as the asks come in, from email, Slack and the last five minutes of the call."
			>
				<div css={scopeCss}>
					<div css={rulerWrapCss}>
						<div
							css={rulerCss}
							role="img"
							aria-label="A 40-hour retainer: 33 hours planned, 6 hours of small asks, 1 hour left, and a 6-hour landing page that runs 5 hours over"
						>
							<span className="plan" style={{ flexGrow: 33 }} />
							{asks.map((item) => (
								<span
									key={item.ask}
									className={'over' in item ? 'last' : 'ask'}
									style={{ flexGrow: item.hours }}
								/>
							))}
						</div>
						<p css={limitCss}>40 hours</p>
						<p css={planLabelCss}>33 hours you planned for Harbor Kayak</p>
					</div>
					<div css={asksCss}>
						<ul>
							{asks.map((item) => (
								<li
									key={item.ask}
									className={'over' in item ? 'over' : undefined}
								>
									<span>Can you just {item.ask}</span>
									<b>{item.hours} h</b>
								</li>
							))}
						</ul>
						<div css={quoteCss}>
							<h3>The landing page gets a price before it gets a designer</h3>
							<p>
								“Happy to. You have one hour left in November, so this is five
								extra at $150, $750 all in. Want it now, or first thing in
								December’s hours?”
							</p>
							<p>
								That’s drafted in your account manager’s voice. She sends it,
								softens it, or decides Harbor Kayak has earned a freebie.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<section css={labelBandCss}>
				<div css={[wrapCss, labelWrapCss]}>
					<div css={labelHeadCss}>
						<h2>Your name goes on all of it</h2>
						<p>
							White label usually means your logo in the corner of someone
							else’s product, one plan up. This is your software, so there’s no
							other name to hide.
						</p>
					</div>
					<dl css={labelCss}>
						<div>
							<dt>The link</dt>
							<dd>reports.fieldhouse.agency</dd>
						</div>
						<div>
							<dt>The sender</dt>
							<dd>Kirsten at Fieldhouse</dd>
						</div>
						<div>
							<dt>The file</dt>
							<dd>Fieldhouse_Ondine_Nov.pdf</dd>
						</div>
						<div>
							<dt>The footer</dt>
							<dd>Fieldhouse, and that’s all</dd>
						</div>
					</dl>
				</div>
			</section>

			<ForSection
				title="Winning a client shouldn’t raise your reporting bill"
				lead="Agency tools count clients, workspaces and seats, so a good quarter costs you more. Software you own takes client thirteen as one more set of preferences."
			>
				<ForLedger
					rows={[
						{
							name: 'AgencyAnalytics',
							price: '$20 per client, per month, billed annually',
							job: 'Client dashboards and scheduled reports',
							instead:
								'Reports written for the person who opens them, using the lead count you and the client agreed on.',
						},
						{
							name: 'Whatagraph',
							price: 'Max: from €699 per month, billed annually',
							job: 'Blended channel data and white-label reports',
							instead:
								'Google, Meta, LinkedIn and Shopify matched up your way, double-claimed sales called out, in your own deck.',
						},
						{
							name: 'Planable',
							price: 'Pro: $49 per workspace per month',
							job: 'Content calendars and client approval',
							instead:
								'Clients approve by answering an email or a text. No login for them to lose, and a dated yes for you.',
						},
						{
							name: 'Teamwork.com',
							price: 'Accelerate: $24.99 per user/month, billed yearly',
							job: 'Client work, time budgets and retainers',
							instead:
								'A running count on every retainer, and a polite price for the ask that crosses the line.',
						},
					]}
					keep={[
						'Google Ads',
						'Meta Ads Manager',
						'Google Analytics',
						'HubSpot',
						'Slack',
						'Google Slides',
						'QuickBooks',
					]}
					keepNote="Campaigns still run in the ad platforms and invoices still go out of your books. Kody reads from them and writes back to them, so your media buyers keep the screens they’re fast in."
					sources={[
						{
							label: 'AgencyAnalytics',
							href: 'https://agencyanalytics.com/pricing',
						},
						{ label: 'Whatagraph', href: 'https://whatagraph.com/pricing' },
						{ label: 'Planable', href: 'https://planable.io/pricing/' },
						{
							label: 'Teamwork.com',
							href: 'https://www.teamwork.com/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="marketing-agencies"
				title="Start with the deck you dread"
				growth="Ask your agent to follow the work behind each chart too. A client’s email can approve a creative, change next month’s plan or flag work outside the retainer."
				prompt="Fill our Google Slides template from this client’s ad spend and HubSpot bookings each month. Flag any change over 20% and ask me for context before drafting the summary."
				requirements="Confirm the client, accounts, reporting month, currency, attribution window, booking definition and comparison period. Use HubSpot for confirmed bookings. Deduplicate bookings, reconcile ad spend by channel and link each chart to its source. Work on a private copy of the template."
				testCase="Compare two complete months. Show how a 38% increase gets flagged, how an exact 20% change is handled and how a zero baseline is labeled. Leave unverified causes out of the narrative and keep other clients’ data out."
			/>
		</ForPage>
	)
}

const deal = keyframes({
	from: { opacity: 0, transform: 'translate(-90px, 40px) rotate(-14deg)' },
})
const flagReport = keyframes({
	from: { translate: '0 30px' },
	'75%': { translate: '0 -3px' },
})
const fanFigureCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	backgroundSize: 'cover',
	backgroundPosition: 'center',
	paddingBlock: `calc(${spacing.xl} * 2)`,
	boxShadow: 'inset 0 8px 30px #0004',
}
const fanCss: CSSObject = {
	'--card': '192px',
	'--card-height': '290px',
	'--step': '62px',
	'--spine': '46px',
	display: 'flex',
	justifyContent: 'center',
	paddingTop: spacing.xl,
	paddingBottom: spacing['2xl'],
	'@media (max-width: 1240px)': {
		'--card': '160px',
		'--card-height': '240px',
		'--step': '46px',
		'--spine': '34px',
	},
	'@media (max-width: 480px)': { '--card': '146px', '--step': '35px' },
	'@media (max-width: 900px)': {
		flexDirection: 'column',
		alignItems: 'center',
		gap: spacing['2xl'],
		paddingBottom: 0,
	},
}
const handCss: CSSObject = { display: 'flex' }
const deckCss: CSSObject = {
	display: 'flex',
	flexShrink: 0,
	width: 'var(--card)',
	height: 'var(--card-height)',
	marginRight: 'calc(var(--step) - var(--card))',
	overflow: 'hidden',
	borderRadius: '5px',
	background:
		'linear-gradient(130deg,#fff3,transparent 28%,#0001 55%,transparent 85%),var(--ground)',
	color: 'var(--ink)',
	boxShadow:
		'-7px 8px 16px -5px #17130d99, inset 1px 1px 1px #fff9, 0 3px #ddd4c4,0 5px #afaa9f',
	transform: 'translateY(var(--drop)) rotate(var(--tilt))',
	transformOrigin: '50% 100%',
	animation: `${deal} .6s cubic-bezier(.2, .8, .3, 1) backwards`,
	'&:last-of-type': { marginRight: 0 },
	// The report that needs a person stands above the rest of the hand.
	'ul:first-of-type > &:last-of-type': {
		transform: 'translateY(-26px) rotate(2deg)',
		animation: `${deal} .6s cubic-bezier(.2, .8, .3, 1) backwards, ${flagReport} .55s ease-out backwards`,
		boxShadow:
			'-7px 8px 16px -6px oklch(0.2 0.04 240 / .45), 0 22px 32px -16px oklch(0.2 0.04 240 / .4)',
		marginRight: spacing.md,
	},
	'@media (max-width: 900px)': {
		transform: 'rotate(var(--tilt))',
		'ul:first-of-type > &:last-of-type': {
			transform: 'translateY(-14px) rotate(2deg)',
			marginRight: 0,
		},
	},
}
const spineCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	alignItems: 'center',
	justifyContent: 'space-between',
	flex: '0 0 var(--spine)',
	paddingBlock: spacing.md,
	'& span': {
		writingMode: 'vertical-rl',
		transform: 'rotate(180deg)',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(.95rem, 1.5vw, 1.2rem)',
		fontWeight: 700,
		lineHeight: 1,
		whiteSpace: 'nowrap',
	},
	'& .mark': {
		fill: 'none',
		stroke: 'var(--ink)',
		strokeWidth: 2.6,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
}
const deckArtCss: CSSObject = {
	flex: 1,
	minWidth: 0,
	backgroundColor: 'var(--art)',
}
const coverCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	height: '100%',
	boxSizing: 'border-box',
	padding: spacing.md,
	color: 'oklch(0.22 0.04 290)',
	'@media (max-width: 480px)': { padding: spacing.sm },
	fontSize: '.85rem',
	lineHeight: 1.3,
	'& strong': {
		marginTop: 'auto',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.15rem, 2vw, 1.5rem)',
		lineHeight: 1.08,
	},
	'& b': {
		marginTop: 'auto',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(3.4rem, 7vw, 5.2rem)',
		lineHeight: 0.9,
		letterSpacing: '-0.05em',
	},
	'& b + strong': { marginTop: spacing.sm },
	'& em': {
		marginTop: spacing.md,
		fontStyle: 'normal',
		fontWeight: 600,
		color: 'oklch(0.48 0.19 8)',
	},
}
const fanNoteCss: CSSObject = {
	'& button': {
		background: 'rgb(8 14 22 / .74)',
		backdropFilter: 'blur(12px)',
		color: '#fff',
		borderColor: '#ffffff63',
		'&:hover': { background: '#26333f', color: '#fff' },
	},
	marginInline: 'auto',
	paddingInline: spacing.lg,
	textAlign: 'center',
	display: 'grid',
	justifyItems: 'center',
	gap: spacing.md,
	maxWidth: '40rem',
	color: '#fff',
	textShadow: '0 2px 5px #000',
	'& strong': { color: colors.text },
}

const reportWrapCss: CSSObject = { display: 'grid', gap: spacing.lg }
const pickerCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const reportCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.65fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const slideCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	gap: spacing.lg,
	minHeight: '37rem',
	'@media (max-width: 860px)': { minHeight: '30rem' },
	boxSizing: 'border-box',
	padding: `clamp(${spacing.lg}, 3.5vw, ${spacing['2xl']})`,
	borderRadius: '4px',
	boxShadow: '0 24px 44px -30px oklch(0.2 0.04 240 / .6)',
}
const slideTopCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	gap: spacing.md,
	'& b': { fontFamily: 'var(--font-display)', fontSize: '1.15rem' },
}
const slideTitleCss: CSSObject = {
	fontSize: 'clamp(1.6rem, 3vw, 2.35rem)',
	fontWeight: 700,
	lineHeight: 1.1,
	letterSpacing: '-0.02em',
	maxWidth: '32rem',
}
const slideTextCss: CSSObject = {
	...slideTitleCss,
	marginTop: 'auto',
	fontSize: 'clamp(2.4rem, 5.6vw, 4.4rem)',
	lineHeight: 0.98,
	letterSpacing: '-0.04em',
}
const slideAskCss: CSSObject = { fontSize: '1.25rem', maxWidth: '30rem' }
const slideFootCss: CSSObject = { marginTop: 'auto', fontSize: '.9rem' }
const patientCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	marginBlock: 'auto',
	'& li': { display: 'grid', gap: spacing.xs },
}
const dotRowCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.xs,
	'& i': {
		width: 'clamp(16px, 2.1vw, 22px)',
		aspectRatio: '1',
		borderRadius: '50%',
	},
}
const swimCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	marginTop: 'auto',
	'& ul': {
		display: 'grid',
		gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
		gap: spacing.md,
		alignItems: 'end',
	},
	'& li': { display: 'grid', gap: spacing.xs },
	'& li > span': {
		display: 'flex',
		alignItems: 'flex-end',
		background: 'oklch(0.96 0.04 70)',
	},
	'& li i': { width: '100%', background: 'oklch(0.32 0.13 270)' },
	'& small': { fontSize: '.875rem' },
}
const funnelCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	marginBlock: 'auto',
	'& li': { display: 'grid', gap: spacing.xs },
}
/** This year's bar on a full-width track, with a tick at last year's length. */
const funnelBarCss: CSSObject = {
	position: 'relative',
	display: 'block',
	height: '2.6rem',
	'& b': {
		display: 'flex',
		alignItems: 'center',
		boxSizing: 'border-box',
		width: 'var(--now)',
		height: '100%',
		paddingLeft: spacing.md,
		background: 'oklch(0.83 0.12 135)',
		color: 'oklch(0.22 0.05 155)',
		fontSize: '1.3rem',
	},
	'&::after': {
		content: '""',
		position: 'absolute',
		insetBlock: '-5px',
		left: 'var(--was)',
		width: '4px',
		background: 'oklch(0.78 0.15 55)',
	},
}
const readerCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& dl': { display: 'grid', gap: spacing.md },
	'& dt': { fontWeight: 650, color: 'var(--for-accent)' },
	'& dd': { color: colors.textMuted },
}

const approvalCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 26rem) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.7))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const adCss: CSSObject = {
	position: 'relative',
	color: 'oklch(0.2 0.07 270)',
	'& svg': { display: 'block', width: '100%', height: 'auto' },
}
const adLogoCss: CSSObject = {
	position: 'absolute',
	top: '4%',
	left: '6%',
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(2.2rem, 4vw, 3rem)',
	fontWeight: 750,
	lineHeight: 1,
	letterSpacing: '-0.05em',
}
const adOfferCss: CSSObject = {
	position: 'absolute',
	insetInline: 0,
	bottom: 0,
	padding: spacing.lg,
	background: 'oklch(0.76 0.135 48)',
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.5rem, 2.6vw, 1.9rem)',
	fontWeight: 720,
	lineHeight: 1.1,
	'& span': { display: 'block', fontSize: '1rem', fontWeight: 550 },
}
const markCss: CSSObject = {
	display: 'grid',
	placeItems: 'center',
	flex: '0 0 2rem',
	height: '2rem',
	borderRadius: '50% 50% 50% 3px',
	background: 'oklch(0.48 0.19 8)',
	color: 'oklch(0.99 0.005 8)',
	fontSize: '1rem',
	lineHeight: 1,
}
const pinCss: CSSObject = {
	...markCss,
	position: 'absolute',
	width: '2rem',
	outline: '3px solid oklch(0.99 0.005 8)',
}
const threadCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& ol': { display: 'grid', gap: spacing.lg },
	'& li': { display: 'flex', gap: spacing.md },
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.3 },
	'& li p': { color: colors.textMuted },
	'& li p:last-of-type': { color: 'var(--for-accent)', fontWeight: 600 },
}
const signedCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	paddingTop: spacing.lg,
	borderTop: '2px solid var(--for-accent)',
	'& p + p': { color: colors.textMuted },
}

const scopeCss: CSSObject = { display: 'grid', gap: spacing['2xl'] }
const rulerWrapCss: CSSObject = {
	position: 'relative',
	paddingTop: spacing.xl,
	display: 'grid',
	gap: spacing.sm,
}
const rulerCss: CSSObject = {
	display: 'flex',
	gap: spacing.xs,
	height: '5.5rem',
	'& span': { flexBasis: 0, minWidth: 0 },
	'& .plan': {
		background: `repeating-linear-gradient(90deg, transparent 0 calc(100% / 33 - 1px), var(--for-panel) calc(100% / 33 - 1px) calc(100% / 33)), oklch(0.6 0.07 225)`,
	},
	'& .ask': { background: 'oklch(0.72 0.14 45)' },
	'& .last': {
		background:
			'linear-gradient(90deg, oklch(0.72 0.14 45) 16.67%, var(--for-accent) 0)',
	},
}
const limitCss: CSSObject = {
	position: 'absolute',
	top: 0,
	bottom: 0,
	right: '11.1%',
	paddingRight: spacing.sm,
	borderRight: `3px solid ${colors.text}`,
	fontWeight: 650,
	lineHeight: 1.2,
}
const planLabelCss: CSSObject = {
	fontSize: '.95rem',
	color: colors.textMuted,
	maxWidth: '70%',
}
const asksCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.7))`,
	'& li': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
		fontSize: '1.1rem',
	},
	'& li b': { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
	'& .over': { color: 'var(--for-accent)', fontWeight: 650 },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const quoteCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& p + p': { color: colors.textMuted },
}

const labelBandCss: CSSObject = {
	background: 'light-dark(oklch(0.42 0.16 8), oklch(0.34 0.12 8))',
	color: 'oklch(0.985 0.01 8)',
}
const labelWrapCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.7))`,
	paddingBlock: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 1.8))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const labelHeadCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { color: 'oklch(0.9 0.035 8)' },
}
const labelCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& > div': {
		display: 'grid',
		gridTemplateColumns: '6.5rem minmax(0, 1fr)',
		alignItems: 'baseline',
		gap: `${spacing.xs} ${spacing.lg}`,
	},
	'& dt': { color: 'oklch(0.9 0.035 8)' },
	'& dd': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.35rem, 2.6vw, 1.95rem)',
		fontWeight: 650,
		lineHeight: 1.1,
		letterSpacing: '-0.025em',
		overflowWrap: 'anywhere',
	},
	'@media (max-width: 600px)': {
		'& > div': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}
