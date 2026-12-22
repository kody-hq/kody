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

/** Carbonless invoice pads: white on top, then canary, then pink. */
const palette: ForPalette = {
	accent: ['oklch(0.43 0.17 268)', 'oklch(0.82 0.09 270)'],
	paper: ['oklch(0.97 0.013 358)', 'oklch(0.2 0.035 275)'],
	panel: ['oklch(0.94 0.028 358)', 'oklch(0.25 0.045 275)'],
}
const ink = 'oklch(0.25 0.035 272)'
const softInk = 'oklch(0.45 0.03 272)'
const pencil = 'oklch(0.45 0.18 268)'
const sheet = {
	white: 'light-dark(oklch(.99 .004 270), oklch(.937 .014 267))',
	canary: 'oklch(0.93 0.095 98)',
	pink: 'oklch(0.86 0.075 358)',
}
const setAside = 'oklch(0.84 0.15 90)'

/** What the client reads, and the unpaid chore folded inside each line. */
const invoiceLines = [
	{
		item: 'Tea tin illustrations, set of six',
		amount: '4,800.00',
		chore: 'Writing the proposal on Sunday night',
	},
	{
		item: 'Seventh tin: chamomile',
		amount: '800.00',
		chore: 'Working up the nerve to say it costs extra',
	},
	{
		item: 'Print file prep, 5.5 h at $95',
		amount: '522.50',
		chore: 'Guessing what you did last Tuesday',
	},
	{
		item: 'Deposit received',
		amount: '−2,400.00',
		chore: 'Asking twice where the deposit was',
	},
]

function Invoice() {
	return (
		<div css={padCss}>
			<div css={invoiceCss}>
				<div css={invoiceHeadCss}>
					<p className="from">
						Nell Quill
						<span>Illustration and packaging</span>
					</p>
					<p className="number">
						Invoice 047
						<span>Due April 14</span>
					</p>
				</div>
				<p css={billToCss}>
					Fennimore Tea Co.
					<span>Attn: Petra Whitlock</span>
				</p>
				<ul css={linesCss}>
					{invoiceLines.map((line, index) => (
						<li key={line.item}>
							<p className="billed">
								<span>{line.item}</span>
								<span className="amount">{line.amount}</span>
							</p>
							<Chore order={index}>{line.chore}</Chore>
						</li>
					))}
				</ul>
				<p css={totalCss}>
					<span>Balance due</span>
					<strong>$3,722.50</strong>
				</p>
				<Chore order={4}>Rewording the third polite reminder</Chore>
			</div>
		</div>
	)
}

function Chore(props: { order: number; children: ReactNode }) {
	return (
		<p css={choreCss}>
			<span>
				<s style={{ animationDelay: `${0.7 + props.order * 0.5}s` }}>
					{props.children}
				</s>
			</span>
			<span
				className="handled"
				style={{ animationDelay: `${1 + props.order * 0.5}s` }}
			>
				handled
			</span>
		</p>
	)
}

const terms = [
	{
		mark: 'blue',
		term: 'Scope',
		detail: 'Six tins. Each one after that is $800, agreed up front.',
	},
	{
		mark: 'canary',
		term: 'Deadline',
		detail: 'Print files March 28, if notes come back within three days.',
	},
	{
		mark: 'pink',
		term: 'Sign-off',
		detail: 'Petra collects Martin’s notes. Two rounds, one list each.',
	},
] as const

const plants = [
	{
		name: 'Mint',
		tone: 'oklch(0.55 0.1 165)',
		art: 'M50 104V58M50 92C34 92 28 82 28 74C42 72 50 80 50 92ZM50 92C66 92 72 82 72 74C58 72 50 80 50 92ZM50 72C38 70 34 62 35 54C46 54 51 62 50 72ZM50 72C62 70 66 62 65 54C54 54 49 62 50 72Z',
	},
	{
		name: 'Hibiscus',
		tone: 'oklch(0.52 0.16 10)',
		art: 'M50 80C34 74 34 54 50 56C66 54 66 74 50 80ZM50 80C62 68 78 80 67 91C62 100 50 94 50 80ZM50 80C38 68 22 80 33 91C38 100 50 94 50 80Z',
	},
	{
		name: 'Ginger',
		tone: 'oklch(0.6 0.12 65)',
		art: 'M30 84C26 74 38 68 45 73C43 60 58 56 60 67C72 62 79 74 69 80C75 91 62 100 54 92C46 101 32 96 30 84Z',
	},
	{
		name: 'Earl Grey',
		tone: 'oklch(0.42 0.09 262)',
		art: 'M50 56C64 56 72 66 72 78C72 91 62 100 50 100C38 100 28 91 28 78C28 66 36 56 50 56ZM50 66V90M40 71 60 85M60 71 40 85',
	},
	{
		name: 'Rooibos',
		tone: 'oklch(0.48 0.13 38)',
		art: 'M50 104V56M50 98 30 78M50 98 70 78M50 84 32 64M50 84 68 64M50 70 40 57M50 70 60 57',
	},
	{
		name: 'Assam',
		tone: 'oklch(0.38 0.06 145)',
		art: 'M50 104C24 88 30 64 50 54C70 64 76 88 50 104ZM50 104V66M50 90 39 80M50 90 61 80M50 78 42 70M50 78 58 70',
	},
]

function Tin(props: { tone: string; children: ReactNode }) {
	return (
		<svg viewBox="0 0 100 132" aria-hidden="true" css={tinCss}>
			<path
				d="M12 28V118C12 125 29 130 50 130S88 125 88 118V28Z"
				fill={props.tone}
			/>
			<path d="M12 28V118C12 121 16 124 22 126V32Z" fill="oklch(1 0 0 / .16)" />
			<path
				d="M9 12V27C9 33 27 37 50 37S91 33 91 27V12Z"
				fill="oklch(0.86 0.02 85)"
			/>
			<ellipse cx="50" cy="12" rx="41" ry="9" fill="oklch(0.95 0.012 85)" />
			<ellipse
				cx="50"
				cy="12"
				rx="31"
				ry="5.5"
				fill="none"
				stroke="oklch(0.78 0.02 85)"
			/>
			<path
				d="M20 47C36 51 64 51 80 47V110C64 114 36 114 20 110Z"
				fill="oklch(0.97 0.014 90)"
			/>
			{props.children}
		</svg>
	)
}

function PlantArt(props: { art: string; tone: string }) {
	return (
		<path
			d={props.art}
			fill={props.tone}
			fillOpacity="0.22"
			stroke={props.tone}
			strokeWidth="2.4"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	)
}

const asks = [
	{
		id: 'chamomile',
		label: 'Chamomile',
		quote:
			'“Sales just asked for a chamomile. Same style, so should be quick?”',
		answer: 'A seventh tin. Same rate as the other six.',
		price: 800,
		priceLabel: '$800',
	},
	{
		id: 'social',
		label: 'Social crops',
		quote: '“Can you pop these into Instagram sizes while you’re in there?”',
		answer: 'New files that weren’t in the agreement. Three hours of layout.',
		price: 285,
		priceLabel: '$285',
	},
	{
		id: 'fox',
		label: 'Fox version',
		quote: '“Martin wonders what it looks like with a fox.”',
		answer: 'That opens a third round, on one tin.',
		price: 320,
		priceLabel: '$320',
	},
] as const
type AskId = (typeof asks)[number]['id']

function AskArt(props: { id: AskId }) {
	if (props.id === 'chamomile') {
		return (
			<Tin tone="oklch(0.7 0.13 85)">
				<g transform="translate(50 74)">
					{[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
						<ellipse
							key={angle}
							cy="-13"
							rx="4.6"
							ry="8"
							transform={`rotate(${angle})`}
							fill="oklch(1 0 0)"
							stroke="oklch(0.56 0.1 75)"
							strokeWidth="1.8"
						/>
					))}
					<circle r="6.5" fill="oklch(0.74 0.15 80)" />
					<path
						d="M0 22V33"
						stroke="oklch(0.5 0.1 140)"
						strokeWidth="2.4"
						strokeLinecap="round"
					/>
				</g>
			</Tin>
		)
	}
	if (props.id === 'fox') {
		return (
			<Tin tone="oklch(0.36 0.05 200)">
				<path
					d="M29 58 42 65H58L71 58 72 82 50 104 28 82Z"
					fill="oklch(0.65 0.17 45)"
				/>
				<path
					d="M28 82 43 80 50 104ZM72 82 57 80 50 104Z"
					fill="oklch(0.98 0.01 80)"
				/>
				<path d="M46 98H54L50 104Z" fill="oklch(0.25 0.02 40)" />
				<circle cx="41" cy="76" r="2.4" fill="oklch(0.25 0.02 40)" />
				<circle cx="59" cy="76" r="2.4" fill="oklch(0.25 0.02 40)" />
			</Tin>
		)
	}
	return (
		<svg viewBox="0 0 100 132" aria-hidden="true" css={tinCss}>
			<rect x="38" y="22" width="52" height="92" fill="oklch(0.55 0.1 165)" />
			<rect x="10" y="66" width="62" height="62" fill="oklch(0.88 0.06 358)" />
			<g transform="translate(-5 23) scale(.92)">
				<PlantArt art={plants[1]!.art} tone={plants[1]!.tone} />
			</g>
		</svg>
	)
}

/** Fixed formatting, so server and client always agree. */
function dollars(amount: number) {
	return `$${Math.floor(amount / 1000)},${String(amount % 1000).padStart(3, '0')}`
}

function ScopeShelf() {
	const [approved, setApproved] = useState<ReadonlyArray<AskId>>(['chamomile'])
	const total = asks.reduce(
		(sum, ask) => sum + (approved.includes(ask.id) ? ask.price : 0),
		4800,
	)
	return (
		<div css={shelfWrapCss}>
			<ul css={shelfCss} aria-label="What the project includes">
				{plants.map((plant) => (
					<li key={plant.name}>
						<Tin tone={plant.tone}>
							<PlantArt art={plant.art} tone={plant.tone} />
						</Tin>
						<span>{plant.name}</span>
					</li>
				))}
				{asks.map((ask) => (
					<li
						key={ask.id}
						data-out={approved.includes(ask.id) ? undefined : ''}
					>
						<AskArt id={ask.id} />
						<span>{ask.label}</span>
					</li>
				))}
			</ul>
			<ul css={asksCss}>
				{asks.map((ask) => {
					const yes = approved.includes(ask.id)
					return (
						<li key={ask.id}>
							<h3>{ask.quote}</h3>
							<p>{ask.answer}</p>
							<p className="price">{ask.priceLabel}</p>
							<Button
								size="sm"
								variant={yes ? 'primary' : 'secondary'}
								aria-pressed={yes}
								aria-label={`Petra approves ${ask.label}, ${ask.priceLabel}`}
								onClick={() =>
									setApproved((current) =>
										current.includes(ask.id)
											? current.filter((id) => id !== ask.id)
											: [...current, ask.id],
									)
								}
							>
								{yes ? 'Petra said yes' : 'If Petra says yes'}
							</Button>
						</li>
					)
				})}
			</ul>
			<p css={scopeTotalCss} aria-live="polite">
				<span>Agreed so far</span>
				<strong>{dollars(total)}</strong>
			</p>
		</div>
	)
}

const reminders = [
	{
		tone: sheet.white,
		when: 'Two days late',
		note: 'Hi Petra, 047 was due Tuesday. Here’s the link again in case it got buried under the trade show. Hope the booth was mobbed.',
		why: 'Petra’s last email mentioned the show, so yours does too.',
	},
	{
		tone: sheet.canary,
		when: 'Nine days late',
		note: 'Hi Petra, checking on 047 for $3,722.50. Does it need a PO number, or is there someone in accounts payable I should send it to?',
		why: 'It goes out Wednesday morning. Fennimore has paid you on a Thursday every time.',
	},
	{
		tone: sheet.pink,
		when: 'Three weeks late',
		note: 'Hi Petra, 047 is three weeks past due. Our agreement pauses new work until it’s settled, so the fox is on hold. What day will it be paid?',
		why: 'You read this one first and press send yourself.',
	},
]

/** Income by month in thousands. The last column is next January. */
const year = [
	{ month: 'Jan', income: 3.2 },
	{ month: 'Feb', income: 5.1 },
	{ month: 'Mar', income: 8.6 },
	{ month: 'Apr', income: 7.4, due: 'Apr 15' },
	{ month: 'May', income: 2.1 },
	{ month: 'Jun', income: 6.2, due: 'Jun 15' },
	{ month: 'Jul', income: 7.8 },
	{ month: 'Aug', income: 1.4 },
	{ month: 'Sep', income: 5.6, due: 'Sep 15' },
	{ month: 'Oct', income: 8.9 },
	{ month: 'Nov', income: 6.7 },
	{ month: 'Dec', income: 2.6 },
	{ month: 'Jan', income: 4.4, due: 'Jan 15' },
]

function Year() {
	return (
		<figure css={yearCss}>
			<div
				css={barsCss}
				role="img"
				aria-label="An example freelance year. March, April, July and October are high, May, August and December are low. A slice of every month is set aside, and estimated tax dates fall on April 15, June 15, September 15 and January 15."
			>
				{year.map((entry, index) => (
					<div key={index} css={barColumnCss}>
						<div css={barCss} style={{ height: `${entry.income * 10}%` }} />
						<span className="month">
							{entry.month.slice(0, 1)}
							<span>{entry.month.slice(1)}</span>
						</span>
						<span className="due">{entry.due}</span>
					</div>
				))}
			</div>
			<figcaption css={legendCss}>
				<span>
					<i style={{ background: 'var(--for-accent)' }} />
					Yours to spend
				</span>
				<span>
					<i style={{ background: setAside }} />
					Set aside as each payment lands
				</span>
			</figcaption>
		</figure>
	)
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="freelancers"
				action="Build your quoting tool"
				lead="You quoted six tea tins. They asked for seven. Show your AI agent how you price extras and it can build a tool with Kody to flag them. Then ask it to draft the invoice too."
				layout="cinema"
				backdrop={{
					src: '/images/for/freelancers.webp',
					alt: 'A hand-painted chamomile tin rests on its original illustration in a sunlit studio.',
					position: '76% 50%',
				}}
			/>

			<ForSection
				title="Quote it while they’re still excited"
				lead="The first call has the whole contract in it. Your software listens for the parts that cause trouble in week five and writes them down in your words, at your rates."
			>
				<div css={callCss}>
					<div css={transcriptCss}>
						<p>
							“So it’s <mark data-mark="blue">six tins, maybe eight</mark>,
							we’re still arguing about it. We’d need them{' '}
							<mark data-mark="canary">before the trade show in April</mark>.
							Send everything to me, although{' '}
							<mark data-mark="pink">Martin will want a look too</mark>.”
						</p>
						<p className="who">Petra, eleven minutes into the first call</p>
					</div>
					<div css={termsCss}>
						<dl>
							{terms.map((entry) => (
								<div key={entry.term}>
									<dt>
										<mark data-mark={entry.mark}>{entry.term}</mark>
									</dt>
									<dd>{entry.detail}</dd>
								</div>
							))}
						</dl>
						<p>
							The proposal is in your drafts before you’ve refilled your coffee.
							When Petra signs, the $2,400 deposit link goes with it, and the
							kickoff date stays in pencil until the money arrives.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="“One small change” gets a price"
				lead="Nobody sends you scope creep in a single email. It turns up as a friendly line at the bottom of a thread. Forward it, and the reply comes back checked against what Petra signed, with a number you’d stand behind."
			>
				<ScopeShelf />
			</ForSection>

			<ForSection
				title="Three reminders, and you only wince at one"
				lead="Chasing money feels personal because you’re the artist, the project manager and the collections department. These go out from your own email, sounding like you on a good day."
			>
				<div css={collectionCss}>
					<Invoice />
					<ol css={remindersCss}>
						{reminders.map((reminder) => (
							<li key={reminder.when}>
								<div css={noteCss} style={{ background: reminder.tone }}>
									<h3>{reminder.when}</h3>
									<p>{reminder.note}</p>
									<p className="sign">Nell</p>
								</div>
								<p css={whyCss}>{reminder.why}</p>
							</li>
						))}
					</ol>
				</div>
				<p css={paidCss}>
					The minute Stripe says 047 is paid, the next reminder is torn up and
					Petra gets a thank-you. She never hears about money she already sent.
				</p>
			</ForSection>

			<ForSection
				tone="panel"
				title="Feast, famine and April 15"
				lead="An $8,600 March feels like a raise until May shows up. Your software treats the year as one long job, with a few quiet habits you’d keep yourself if you weren’t on deadline."
			>
				<Year />
				<div css={habitsCss}>
					<div>
						<h3>In March, when you’re too busy to look for work</h3>
						<p>
							It picks three past clients worth a hello, like the bakery that
							wanted holiday boxes, and drafts each note from your last
							conversation. That’s how June gets booked.
						</p>
					</div>
					<div>
						<h3>Each time a client pays</h3>
						<p>
							You get a text with the amount to move to savings, using the
							percentage your accountant gave you. A week before each quarterly
							date, you hear what’s in there.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="The going rate for sending an invoice"
				lead="Client suites are built for a studio with a pipeline, a team and a brand portal. You have four clients and a way of doing things. Describe it, and own the software that comes back."
			>
				<ForLedger
					rows={[
						{
							name: 'HoneyBook',
							price: 'Essentials: $59/month billed annually, before promotions',
							job: 'Proposals, contracts, invoices, automations',
							instead:
								'Proposals drafted from the call you just had, with your deposit terms and your two-round limit already in them.',
						},
						{
							name: 'Bonsai',
							price: 'Essentials: $19/user/month, billed annually',
							job: 'Contracts, client portal, income and expense tracking',
							instead:
								'Clients get a plain email and a link to pay. Nobody has to make an account to see your sketches.',
						},
						{
							name: 'Moxie',
							price: 'Pro: $25/month USD',
							job: 'Projects, client requests, workflow automations',
							instead:
								'A forwarded email becomes a priced change, a new deadline or a polite no, according to what was signed.',
						},
						{
							name: 'Toggl Track',
							price: 'Starter: $9 per user per month at the annual rate',
							job: 'Timers, billable rates, time reports',
							instead:
								'Friday’s text says “Looks like 5.5 hours on Fennimore print files.” You reply yes, or fix it.',
						},
					]}
					keep={[
						'Stripe',
						'QuickBooks',
						'Gmail',
						'Google Calendar',
						'Your bank',
						'Your accountant',
					]}
					keepNote="Clients keep paying the way they pay you now, and your books stay where your accountant expects them. Kody does the typing in between."
					sources={[
						{ label: 'HoneyBook', href: 'https://www.honeybook.com/pricing' },
						{ label: 'Bonsai', href: 'https://www.hellobonsai.com/pricing' },
						{ label: 'Moxie', href: 'https://www.withmoxie.com/pricing' },
						{ label: 'Toggl Track', href: 'https://toggl.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="freelancers"
				title="Try it on the next “small change”"
				growth="Decide what a client’s yes should set in motion. It could book studio time, update the project price and put the extra work on the next Stripe invoice."
				prompt="Compare each client request with my signed proposal. Price anything extra using my rates and draft a short note asking for approval before I start."
				requirements="Ask for the signed scope, approved changes, included revision count, currency, rates and client request. Cite the clause behind each decision. Separate included work from new work, show the price calculation and call out any effect on the delivery date."
				testCase="Try six approved designs and a request for a seventh. Price only the extra design. Show what changes if it was already covered by an amendment. Never treat a request as acceptance of a fee."
			/>
		</ForPage>
	)
}

const strike = keyframes({ from: { backgroundSize: '0% 2px' } })

const stamp = keyframes({
	from: { opacity: 0, transform: 'scale(1.16) rotate(-5deg)' },
	'65%': { opacity: 1, transform: 'scale(.94)' },
})
const padCss: CSSObject = {
	position: 'relative',
	'@media(min-width:921px) and (min-height:780px)': {
		position: 'sticky',
		top: '6.5rem',
	},
	maxWidth: '35rem',
	marginInline: 'auto',
	// The canary and pink copies, still attached at the top of the pad.
	'&::before, &::after': {
		content: '""',
		position: 'absolute',
		inset: 0,
		transformOrigin: '50% 0',
		boxShadow: '0 1px 3px rgb(0 0 0 / .16)',
	},
	'&::before': { background: sheet.pink, transform: 'rotate(2.6deg)' },
	'&::after': { background: sheet.canary, transform: 'rotate(1.2deg)' },
}
const invoiceCss: CSSObject = {
	position: 'relative',
	zIndex: 1,
	display: 'grid',
	gap: spacing.lg,
	padding: `clamp(${spacing.lg}, 4vw, calc(${spacing.xl} * 1.25))`,
	background: `linear-gradient(175deg, transparent 74%, oklch(.95 .015 270 / .63)), ${sheet.white}`,
	'&::before': {
		content: '""',
		position: 'absolute',
		inset: '10px 0 auto',
		height: '1px',
		background:
			'repeating-linear-gradient(90deg, rgb(20 36 56 / .26) 0 3px, transparent 3px 7px)',
	},
	color: ink,
	boxShadow: '0 1px 2px rgb(0 0 0 / .14), 0 24px 40px -28px rgb(0 0 0 / .5)',
}
const invoiceHeadCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	gap: spacing.md,
	lineHeight: 1.3,
	'& p': { fontFamily: 'var(--font-display)', fontWeight: 700 },
	'& .from': { fontSize: '1.45rem', letterSpacing: '-.02em' },
	'& .number': { textAlign: 'right', paddingTop: spacing.xs },
	'& span': {
		display: 'block',
		marginTop: spacing.xs,
		fontSize: '.88rem',
		fontWeight: 450,
		letterSpacing: 0,
		color: softInk,
	},
}
const billToCss: CSSObject = {
	fontWeight: 600,
	lineHeight: 1.45,
	'& span': { display: 'block', fontWeight: 400, color: softInk },
}
const linesCss: CSSObject = {
	borderTop: `2px solid ${ink}`,
	'& li': {
		paddingBlock: spacing.sm,
		borderBottom: '1px solid oklch(0.86 0.02 272)',
	},
	'& .billed': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		fontWeight: 550,
	},
	'& .amount': { fontVariantNumeric: 'tabular-nums' },
}
const choreCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	gap: spacing.md,
	fontSize: '.95rem',
	lineHeight: 1.5,
	color: pencil,
	'& s': {
		fontStyle: 'italic',
		textDecoration: 'none',
		backgroundImage: `linear-gradient(${pencil}, ${pencil})`,
		backgroundRepeat: 'no-repeat',
		backgroundPosition: '0 58%',
		backgroundSize: '100% 1.5px',
		animation: `${strike} .45s ease-out backwards`,
	},
	'& .handled': {
		fontWeight: 650,
		animation: `${stamp} .27s ease-out backwards`,
		whiteSpace: 'nowrap',
		'&::before': {
			content: '""',
			display: 'inline-block',
			width: '.7em',
			height: '.36em',
			borderLeft: '2px solid',
			borderBottom: '2px solid',
			transform: 'translateY(-.2em) rotate(-45deg)',
			marginRight: spacing.xs,
		},
	},
}
const totalCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	alignItems: 'baseline',
	gap: spacing.md,
	fontWeight: 600,
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.8rem, 4vw, 2.3rem)',
		lineHeight: 1,
		letterSpacing: '-.03em',
		fontVariantNumeric: 'tabular-nums',
	},
}

const callCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.75))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	'& mark': {
		paddingInline: spacing.xs,
		color: ink,
		boxDecorationBreak: 'clone',
	},
	'& [data-mark="blue"]': { background: 'oklch(0.85 0.075 262)' },
	'& [data-mark="canary"]': { background: sheet.canary },
	'& [data-mark="pink"]': { background: 'oklch(0.82 0.1 358)' },
}
const transcriptCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	fontSize: 'clamp(1.5rem, 3.1vw, 2.3rem)',
	lineHeight: 1.45,
	letterSpacing: '-.015em',
	'& .who': {
		fontSize: '1rem',
		letterSpacing: 0,
		color: colors.textMuted,
	},
}
const termsCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& dl': { display: 'grid', gap: spacing.lg },
	'& dt': { fontWeight: 650, marginBottom: spacing.xs },
	'& > p': { color: colors.textMuted },
}

const tinCss: CSSObject = { display: 'block', width: '100%', height: 'auto' }
const shelfWrapCss: CSSObject = { display: 'grid', gap: spacing.xl }
const shelfCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(9, minmax(0, 1fr))',
	columnGap: 0,
	rowGap: spacing.lg,
	'& li': { textAlign: 'center', fontSize: '.88rem', lineHeight: 1.3 },
	'& svg': {
		boxSizing: 'border-box',
		paddingInline: '9%',
		borderBottom: `6px solid var(--for-accent)`,
		transition: 'opacity .3s ease',
	},
	'& span': { display: 'block', paddingTop: spacing.sm },
	'& [data-out] svg': { opacity: 0.22 },
	'& [data-out] span': { color: colors.textMuted },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
		'& svg': { paddingInline: '18%' },
	},
}
const asksCss: CSSObject = {
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1.2fr) 4rem 10rem',
		gap: `${spacing.sm} ${spacing.lg}`,
		alignItems: 'center',
		paddingBlock: spacing.md,
	},
	'& li + li': { borderTop: '1px solid var(--for-line)' },
	'& h3': { fontSize: '1.15rem', fontWeight: 600, lineHeight: 1.35 },
	'& p': { color: colors.textMuted },
	'& .price': {
		color: colors.text,
		fontWeight: 650,
		fontVariantNumeric: 'tabular-nums',
		textAlign: 'right',
	},
	'@media (max-width: 860px)': {
		'& li': { gridTemplateColumns: 'auto minmax(0, 1fr)' },
		'& h3, & p:not(.price)': { gridColumn: '1 / -1' },
		'& .price': { textAlign: 'left' },
		'& [data-button]': { justifySelf: 'start' },
	},
}
const scopeTotalCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'baseline',
	justifyContent: 'flex-end',
	gap: `${spacing.xs} ${spacing.lg}`,
	paddingTop: spacing.lg,
	borderTop: '2px solid currentColor',
	fontSize: '1.1rem',
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(2.6rem, 6vw, 4rem)',
		lineHeight: 1,
		letterSpacing: '-.04em',
		fontVariantNumeric: 'tabular-nums',
		color: 'var(--for-accent)',
	},
}

const unfold = keyframes({ from: { translate: '0 42px', rotate: '-3deg' } })
const collectionCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0,1.12fr) minmax(0,1fr)',
	gap: `clamp(${spacing.xl},6vw,calc(${spacing.xl} * 2.5))`,
	alignItems: 'start',
	'@media(max-width:920px)': { gridTemplateColumns: 'minmax(0,1fr)' },
}
const remindersCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& li': { display: 'grid', gap: spacing.md },
	'& li:nth-of-type(2) > div': { rotate: '1.3deg' },
	'& li:nth-of-type(3) > div': { rotate: '-.8deg' },
	'@supports (animation-timeline:view())': {
		'& li': {
			animation: `${unfold} linear both`,
			animationTimeline: 'view()',
			animationRange: 'entry 0% entry 85%',
		},
	},
}
const noteCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minHeight: '12rem',
	boxSizing: 'border-box',
	padding: spacing.xl,
	color: ink,
	boxShadow: '0 1px 3px rgb(0 0 0 / .18), 0 18px 30px -22px rgb(0 0 0 / .5)',
	'& h3': { fontSize: '1.35rem', fontWeight: 680, lineHeight: 1.2 },
	'& .sign': { fontStyle: 'italic', color: pencil },
	'@media (max-width: 860px)': { minHeight: 0, padding: spacing.lg },
}
const whyCss: CSSObject = {
	paddingInline: spacing.xl,
	fontSize: '.98rem',
	color: colors.textMuted,
	'@media (max-width: 860px)': { paddingInline: spacing.lg },
}
const paidCss: CSSObject = {
	maxWidth: '40rem',
	fontSize: '1.2rem',
	fontWeight: 550,
}

const yearCss: CSSObject = { display: 'grid', gap: spacing.lg }
const barsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(13, minmax(0, 1fr))',
	columnGap: `clamp(${spacing.xs}, 1vw, ${spacing.md})`,
}
const barColumnCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gridTemplateRows: 'clamp(11rem, 26vw, 19rem) auto 1.3em',
	alignItems: 'end',
	justifyItems: 'center',
	fontSize: '.9rem',
	lineHeight: 1.3,
	'& .month': { paddingTop: spacing.sm },
	'& .due': {
		alignSelf: 'start',
		whiteSpace: 'nowrap',
		fontWeight: 650,
		color: 'var(--for-accent)',
	},
	'&:last-child .due': { justifySelf: 'end' },
	'@media (max-width: 760px)': {
		fontSize: '.82rem',
		'& .month span': { display: 'none' },
	},
}
const barCss: CSSObject = {
	width: '100%',
	background: `linear-gradient(to top, ${setAside} 27%, var(--for-accent) 27%)`,
}
const legendCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.sm} ${spacing.xl}`,
	fontSize: '.95rem',
	'& span': { display: 'flex', alignItems: 'center', gap: spacing.sm },
	'& i': { width: '1rem', height: '1rem' },
}
const habitsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.75))`,
	'& > div': { display: 'grid', gap: spacing.sm, alignContent: 'start' },
	'& h3': { fontSize: '1.35rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
