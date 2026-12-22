/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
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
	accent: ['oklch(0.42 0.13 262)', 'oklch(0.82 0.09 255)'],
	paper: ['oklch(0.985 0.004 200)', 'oklch(0.19 0.016 220)'],
	panel: ['oklch(0.945 0.018 165)', 'oklch(0.235 0.024 200)'],
}

/** Columnar-pad stock: eye-ease green paper, blue-black ink, red pencil. */
const pad = {
	paper: 'light-dark(oklch(0.95 0.035 150), oklch(0.27 0.035 165))',
	ink: 'light-dark(oklch(0.27 0.05 262), oklch(0.93 0.02 200))',
	faint: 'light-dark(oklch(0.46 0.04 200), oklch(0.77 0.03 180))',
	rule: 'light-dark(oklch(0.8 0.06 160), oklch(0.4 0.045 165))',
	margin: 'light-dark(oklch(0.68 0.17 25), oklch(0.55 0.1 28))',
	red: 'light-dark(oklch(0.5 0.19 25), oklch(0.79 0.13 30))',
}

const bankLines = [
	['Stripe payout', '41,208.16'],
	['Payroll', '(62,914.40)'],
	['Northgate', '18,500.00'],
	['AWS', '(7,316.02)'],
	['Check 2041', '(3,250.00)'],
	['Delta Air', '(684.20)'],
	['Service charge', '(45.00)'],
] as const

const bookLines = [
	['Gross sales', '42,480.00'],
	['Invoice 1182', '12,000.00'],
	['Hosting', '(7,316.02)'],
	['Stripe fees', '(1,271.84)'],
	['Wages, Dec 31', '(62,914.40)'],
	['Invoice 1190', '6,500.00'],
	['Office rent', '(3,250.00)'],
	['Travel, J. Park', '(684.20)'],
	['Bank fees', '(45.00)'],
] as const

/** `[bank line, book line]`. A payout or a wire can settle several entries. */
const matches = [
	[0, 0],
	[0, 3],
	[1, 4],
	[2, 1],
	[2, 5],
	[3, 2],
	[4, 6],
	[5, 7],
	[6, 8],
] as const

/** Divides evenly by seven and nine, so every row lands on a whole pixel. */
const sheetHeight = 441
const gutter = 72
const bankPitch = sheetHeight / bankLines.length
const bookPitch = sheetHeight / bookLines.length
const missing = bookLines.length - 1

function Reconciliation() {
	const [picked, setPicked] = useState<number | null>(null)
	const connected = matches
		.filter(([bank]) => bank === picked)
		.map(([, book]) => bookLines[book][0])
	return (
		<figure css={recCss}>
			<div css={sheetCss}>
				<h2 css={sheetTitleCss}>Bank</h2>
				<ul>
					{bankLines.map(([name, amount], index) => (
						<li key={name} style={{ height: bankPitch }} css={bankRowCss}>
							<Button
								variant="ghost"
								aria-pressed={picked === index}
								onClick={() => setPicked(picked === index ? null : index)}
							>
								<span>{name}</span>
								<b>{amount}</b>
							</Button>
						</li>
					))}
				</ul>
				<p css={balanceCss}>199,828.73</p>
			</div>
			<div css={threadsCss} aria-hidden="true">
				<svg
					width={gutter}
					height={sheetHeight}
					viewBox={`0 0 ${gutter} ${sheetHeight}`}
				>
					{matches.map(([bank, book], index) => {
						const from = (bank + 0.5) * bankPitch
						const to = (book + 0.5) * bookPitch
						const red = book === missing
						return (
							<g
								key={book}
								opacity={picked === null || picked === bank ? 1 : 0.17}
								style={
									{
										color: red ? pad.red : 'var(--for-accent)',
										'--wait': `${0.3 + index * 0.24}s`,
									} as CSSProperties
								}
							>
								<path
									d={`M5 ${from}C${gutter * 0.5} ${from} ${gutter * 0.5} ${to} ${gutter - 5} ${to}`}
									pathLength="1"
								/>
								<circle cx="5" cy={from} r="4" />
								<circle cx={gutter - 5} cy={to} r="4" />
							</g>
						)
					})}
				</svg>
				<p css={balanceCss}>ties</p>
			</div>
			<div css={sheetCss}>
				<h2 css={sheetTitleCss}>Books</h2>
				<ul>
					{bookLines.map(([name, amount], index) => (
						<li
							key={name}
							data-selected={connected.includes(name)}
							css={index === missing ? pencilCss : undefined}
							style={{ height: bookPitch }}
						>
							<span>{name}</span>
							<b>{amount}</b>
						</li>
					))}
				</ul>
				<p css={balanceCss}>199,828.73</p>
			</div>
			<figcaption>
				<span aria-live="polite">
					{picked === null
						? 'Pick a bank entry to trace it through the books.'
						: `${bankLines[picked]?.[0]} matches ${connected.join(' and ')}.`}
				</span>{' '}
				The $45 in red still needs your approval.
			</figcaption>
		</figure>
	)
}

/** Working days around month end: -15 to -1 in December, 1 to 10 in January. */
const closeSteps = [
	{
		name: 'Bank and card recs',
		before: { from: 1, to: 4, note: 'Export, sort, match by eye' },
		after: { from: -15, to: -1, note: 'Matched the morning each line clears' },
	},
	{
		name: 'Receipts',
		before: { from: 2, to: 6, note: 'Third reminder, 14 still missing' },
		after: {
			from: -14,
			to: -1,
			note: 'Asked by text on the day of the charge',
		},
	},
	{
		name: 'Accruals',
		before: { from: 4, to: 7, note: 'Somebody remembers the agency' },
		after: {
			from: -6,
			to: -1,
			note: 'Open POs checked, owners asked by the 24th',
		},
	},
	{
		name: 'Intercompany',
		before: { from: 5, to: 8, note: 'Due to and due from are 312.40 apart' },
		after: { from: -10, to: -1, note: 'Both sides booked off one entry' },
	},
	{
		name: 'Flux notes',
		before: { from: 7, to: 9, note: '“Why is travel up?” Nobody knows yet' },
		after: {
			from: -3,
			to: 1,
			note: 'Drafted from the invoices behind the change',
		},
	},
	{
		name: 'Board pack',
		before: { from: 8, to: 10, note: 'Pasted into slides, then pasted again' },
		after: { from: 1, to: 1, note: 'Filled straight from the trial balance' },
	},
	{
		name: 'Review and lock',
		before: { from: 10, to: 10, note: 'You, after dinner' },
		after: { from: 1, to: 1, note: 'You, before lunch' },
	},
] as const
type CloseView = 'before' | 'after'

const daysBefore = 15
/** Twenty-five days, as a percentage of the track. */
const columnWidth = 4
/** There is no day zero, so January days sit one column to the left. */
function dayColumn(day: number) {
	return daysBefore + (day > 0 ? day - 1 : day)
}
function barPosition(span: { from: number; to: number }): CSSProperties {
	const start = dayColumn(span.from)
	return {
		left: `${start * columnWidth}%`,
		width: `${(dayColumn(span.to) - start + 1) * columnWidth}%`,
	}
}

function CloseCalendar() {
	const [view, setView] = useState<CloseView>('after')
	return (
		<div css={calendarCss}>
			<div role="group" aria-label="Compare two closes" css={toggleCss}>
				<Button
					size="sm"
					variant={view === 'before' ? 'primary' : 'secondary'}
					aria-pressed={view === 'before'}
					onClick={() => setView('before')}
				>
					How November went
				</Button>
				<Button
					size="sm"
					variant={view === 'after' ? 'primary' : 'secondary'}
					aria-pressed={view === 'after'}
					onClick={() => setView('after')}
				>
					How December goes
				</Button>
			</div>
			<div>
				<div css={axisRowCss} aria-hidden="true">
					<div css={axisCss}>
						<span>During the month</span>
						<span>Day 1</span>
						<span>Day 10</span>
					</div>
				</div>
				<ul aria-live="polite">
					{closeSteps.map((step) => (
						<li key={step.name} css={stepCss}>
							<h3>{step.name}</h3>
							<p>{step[view].note}</p>
							<div css={trackCss} aria-hidden="true">
								<i className="was" style={barPosition(step.before)} />
								<i
									className={view === 'before' ? 'bar late' : 'bar'}
									style={barPosition(step[view])}
								/>
							</div>
						</li>
					))}
				</ul>
			</div>
		</div>
	)
}

const approvalSteps = [
	{
		limit: 'Under $500',
		who: 'The receipt is enough',
		detail: 'Coded from the vendor’s last bill and posted.',
		rise: '0',
	},
	{
		limit: 'To $5,000',
		who: 'Budget owner',
		detail: 'Sees what’s left in the budget line and answers yes in Slack.',
		rise: '1',
	},
	{
		limit: 'To $25,000',
		who: 'Owner, then controller',
		detail: 'If the owner is out, their delegate gets it that same day.',
		rise: '2',
	},
	{
		limit: 'Above that',
		who: 'CFO and one other',
		detail: 'New bank details? Somebody calls the vendor before it moves.',
		rise: '3',
	},
] as const

const packLines = [
	{ name: 'Revenue', actual: '1,284', budget: '1,250' },
	{ name: 'Cost of sales', actual: '(398)', budget: '(381)' },
	{ name: 'Gross profit', actual: '886', budget: '869', total: true },
	{
		name: 'Sales and marketing',
		actual: '(412)',
		budget: '(380)',
		was: '(397)',
	},
	{ name: 'General and admin', actual: '(196)', budget: '(204)' },
	{
		name: 'Operating profit',
		actual: '278',
		budget: '285',
		was: '293',
		total: true,
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="finance"
				layout="stage"
				action="Build a payout check"
				lead="Show your AI agent how you match payouts to invoices. Kody can run that check every morning. To change it, say “Send unbooked fees to me for approval.”"
				visual={<Reconciliation />}
			/>

			<ForSection
				tone="panel"
				title="Most of a ten-day close is waiting"
				lead="For a receipt, for a PO owner, for the other entity to book its side. None of it has to wait for the 1st. Your software does the asking in December, so January opens with a review."
			>
				<CloseCalendar />
			</ForSection>

			<ForSection title="“Oh, the agency did a shoot in December too.”">
				<div css={accrualCss}>
					<div css={proseCss}>
						<p>
							You usually hear that on day six, from someone in marketing, in a
							hallway. The invoice lands on day nine and the P&L you already
							sent is wrong by $14,600.
						</p>
						<p>
							Your agent checks open POs, spots a vendor that has billed every
							month since June and hasn’t billed this one, and asks the person
							who’d know. Shira answers from her phone. The entry is waiting
							with her answer attached, and it reverses itself on the 1st.
						</p>
						<p css={sayCss}>
							“If a regular vendor goes quiet by the 24th, ask the budget owner.
							Accrue anything over $1,000.”
						</p>
						<p>That sentence is the whole setup.</p>
					</div>
					<figure css={voucherCss} aria-label="A drafted accrual journal entry">
						<div css={voucherHeadCss}>
							<h3>Journal entry 1207</h3>
							<p>Dec 31, reverses Jan 1</p>
						</div>
						<ul css={entryCss}>
							<li className="head">
								<span>Account</span>
								<span>Debit</span>
								<span>Credit</span>
							</li>
							<li>
								<span>6420 Agency and creative</span>
								<b>14,600.00</b>
								<b />
							</li>
							<li>
								<span className="credit">2150 Accrued expenses</span>
								<b />
								<b>14,600.00</b>
							</li>
							<li className="sum">
								<span>PO 3318, Fieldhouse Studio</span>
								<b>14,600.00</b>
								<b>14,600.00</b>
							</li>
						</ul>
						<div css={supportCss}>
							<p>Support: Shira N., marketing, Dec 24</p>
							<blockquote>
								Yes, they shot the winter campaign on the 19th. Invoice is
								coming, should match the PO.
							</blockquote>
						</div>
						<dl css={signCss}>
							<div>
								<dt>Prepared</dt>
								<dd>Your software</dd>
							</div>
							<div>
								<dt>Approved</dt>
								<dd className="blank">Waiting for you</dd>
							</div>
						</dl>
					</figure>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Your approval matrix, out of the policy PDF"
				lead="The limits are already written down. They fall apart when the bill sits under 200 emails and the approver is on a plane. Give your agent the policy and each bill finds the right person where they already talk."
			>
				<div css={approvalsCss}>
					<ol css={stairsCss}>
						{approvalSteps.map((step) => (
							<li
								key={step.limit}
								style={{ '--rise': step.rise } as CSSProperties}
							>
								<h3>{step.limit}</h3>
								<p>
									<strong>{step.who}</strong>
								</p>
								<p>{step.detail}</p>
							</li>
						))}
					</ol>
					<p css={proseCss}>
						Whoever raised the bill can’t approve it, at any amount. Who said
						yes, when, and what they were looking at stays with the bill in your
						GL, so an auditor’s sample request in March is a lookup.
					</p>
				</div>
			</ForSection>

			<ForSection
				title="A late entry, and page 4 still agrees with page 11"
				lead="Post Shira’s accrual after the pack is drafted and every page that uses the number moves with it: the P&L, the bridge, the cash slide, the sentence in the CFO letter."
			>
				<div css={packCss}>
					<div css={packPageCss}>
						<h3>December against budget, $000</h3>
						<ul>
							<li className="head">
								<span />
								<span>Actual</span>
								<span>Budget</span>
							</li>
							{packLines.map((line) => (
								<li
									key={line.name}
									className={'total' in line ? 'sum' : undefined}
								>
									<span>{line.name}</span>
									<b>
										{'was' in line ? <s>{line.was}</s> : null} {line.actual}
									</b>
									<span className="num">{line.budget}</span>
								</li>
							))}
						</ul>
					</div>
					<div css={notesCss}>
						<h3>The comments come with it</h3>
						<p>
							Sales and marketing is $32k over budget. $14.6k is the Fieldhouse
							shoot, planned for January and moved up. The rest is two trade
							show deposits.
						</p>
						<h3>So does the follow-up</h3>
						<p>
							When a board member asks “is that timing or a trend?” you can ask
							your agent the same thing and get the invoices behind the answer.
						</p>
						<h3>And it’s still your pack</h3>
						<p>
							Same slides, same order, the chart your chair likes on page 2.
							Rename a department and next month’s pack knows.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="The tools you bolted onto the GL"
				lead="Each one covers a gap between the trial balance and how your team really closes, and each one came with its own logins, its own sync and its own idea of a chart of accounts."
			>
				<ForLedger
					rows={[
						{
							name: 'FloQast',
							job: 'Close checklist, account recs, sign-offs',
							instead:
								'A close list that ticks itself off as accounts tie, and tells you which three don’t.',
						},
						{
							name: 'ApprovalMax',
							price:
								'Advanced: $79.20 per month per organisation if billed yearly',
							job: 'Bill and PO approvals on top of QuickBooks or Xero',
							instead:
								'Your approval matrix, answered in Slack or email, with delegates for vacations.',
						},
						{
							name: 'Expensify',
							price: 'Control: $18 per included member/month, billed annually',
							job: 'Receipts, expense reports, coding to the GL',
							instead:
								'A text on the day of the charge. The photo that comes back is coded and attached to the card line.',
						},
						{
							name: 'Chaser',
							price: 'Compact: from $259 per month',
							job: 'Overdue invoice reminders and collections',
							instead:
								'Follow-ups that know Northgate always pays on the 40th day, and stop when there’s a dispute.',
						},
						{
							name: 'Fathom',
							price: 'Pro: $59/month for one company',
							job: 'Management reports, KPIs, forecasts',
							instead:
								'Your existing board pack and forecast file, refilled from the trial balance every time it changes.',
						},
					]}
					keep={[
						'QuickBooks, Xero or NetSuite',
						'Your bank',
						'Payroll',
						'Corporate cards',
						'Tax filing',
						'Excel and Google Sheets',
					]}
					keepNote="The GL stays the record and the bank still moves the money. Kody reads from them, drafts entries for them and works by the access and approval limits you set."
					sources={[
						{ label: 'FloQast', href: 'https://www.floqast.com/pricing' },
						{
							label: 'ApprovalMax',
							href: 'https://approvalmax.com/pricing/approvalmax-for-quickbooks-online',
						},
						{
							label: 'Expensify',
							href: 'https://help.expensify.com/articles/new-expensify/billing-and-subscriptions/explore-plans-subscriptions-and-pricing/Understand-Expensify-Pricing',
						},
						{ label: 'Chaser', href: 'https://www.chaserhq.com/pricing' },
						{ label: 'Fathom', href: 'https://www.fathomhq.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="finance"
				title="Start with one messy payout"
				growth="Extend the same rules to accruals, approvals and board reports. When one entry changes, ask your agent to update every number it touches and show you the difference."
				prompt="Match deposits in our operating account to QuickBooks invoices each morning. Show the fees separately and leave any difference for me to approve before posting."
				requirements="Confirm the company, bank account, currency, settlement reports, cutoff and allowed matching tolerance. Reconcile gross payments minus fees, refunds and other adjustments to the net deposit. Show invoice IDs, source links and remaining difference. Don’t force uncertain matches."
				testCase="Try one payout covering two invoices with a fee, a duplicate import and an unexplained $45 difference. Balance the first, ignore the duplicate and put the difference in my review queue. Do not post journal entries."
			/>
		</ForPage>
	)
}

const drawThread = keyframes({ from: { strokeDashoffset: 1 } })
const tie = keyframes({ from: { opacity: 0, transform: 'translateY(-4px)' } })
const dotIn = keyframes({ from: { opacity: 0 } })
const pencilIn = keyframes({
	from: { opacity: 0, transform: 'translateX(-8px)' },
})

const recCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: `minmax(0, 1fr) ${gutter}px minmax(0, 1fr)`,
	fontVariantNumeric: 'tabular-nums',
	'& figcaption': {
		gridColumn: '1 / -1',
		paddingTop: spacing.md,
		fontSize: '.95rem',
		color: colors.textMuted,
	},
}
const sheetTitleCss: CSSObject = {
	height: '2.75rem',
	display: 'flex',
	alignItems: 'center',
	paddingInline: spacing.md,
	fontSize: '1.05rem',
	fontWeight: 650,
	borderBottom: `3px double ${pad.faint}`,
	'@media (max-width: 480px)': { paddingInline: spacing.sm },
}
const bankRowCss: CSSObject = {
	'&&': { padding: 0 },
	'& button[data-button]': {
		display: 'flex',
		width: '100%',
		height: '100%',
		alignItems: 'center',
		justifyContent: 'space-between',
		paddingInline: spacing.md,
		gap: 0,
		background: 'transparent',
		color: 'inherit',
		font: 'inherit',
		border: 0,
		borderRadius: 0,
		whiteSpace: 'normal',
		textAlign: 'left',
		'@media (max-width: 1180px)': {
			flexDirection: 'column',
			alignItems: 'stretch',
			justifyContent: 'center',
			paddingInline: spacing.sm,
		},
	},
	'& button[data-button]:is(:hover,[aria-pressed=true])': {
		background: 'color-mix(in oklab, var(--for-accent) 14%, transparent)',
	},
}
const sheetCss: CSSObject = {
	'& li[data-selected=true]': {
		backgroundColor: 'color-mix(in oklab, var(--for-accent) 14%, transparent)',
	},
	minWidth: 0,
	background: pad.paper,
	color: pad.ink,
	boxShadow: '0 1px 2px rgb(0 0 0 / .1), 0 18px 36px -26px rgb(0 0 0 / .5)',
	'& li': {
		display: 'flex',
		flexWrap: 'wrap',
		alignContent: 'center',
		justifyContent: 'space-between',
		columnGap: spacing.sm,
		boxSizing: 'border-box',
		paddingInline: spacing.md,
		borderBottom: `1px solid ${pad.rule}`,
		fontSize: '.9rem',
		lineHeight: 1.35,
		// The red money column of a printed pad.
		background: `linear-gradient(${pad.margin}, ${pad.margin}) right 6.5rem top / 1px 100% no-repeat`,
		'@media (max-width: 1180px)': {
			flexDirection: 'column',
			flexWrap: 'nowrap',
			justifyContent: 'center',
			background: 'none',
			paddingInline: spacing.sm,
			fontSize: '.82rem',
		},
	},
	'& b': { marginLeft: 'auto', fontWeight: 600 },
}
const balanceCss: CSSObject = {
	height: '3rem',
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'flex-end',
	paddingInline: spacing.md,
	fontWeight: 700,
	borderTop: `3px double ${pad.faint}`,
	boxSizing: 'border-box',
	'@media (max-width: 480px)': {
		paddingInline: spacing.sm,
		fontSize: '.9rem',
	},
}
const threadsCss: CSSObject = {
	'& g': { transition: 'opacity .2s ease' },
	display: 'grid',
	gridTemplateRows: '2.75rem auto auto',
	alignContent: 'start',
	'& svg': { gridRow: 2, display: 'block', overflow: 'visible' },
	'& path': {
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 2,
		strokeDasharray: 1,
		animation: `${drawThread} .6s ease-out var(--wait) backwards`,
	},
	'& circle': {
		fill: 'currentColor',
		animation: `${dotIn} .2s linear var(--wait) backwards`,
		'&:last-of-type': { animationDelay: 'calc(var(--wait) + .46s)' },
	},
	'& p': {
		gridRow: 3,
		animation: `${tie} .38s ease-out 2.96s backwards`,
		justifyContent: 'center',
		padding: 0,
		border: 0,
		color: 'var(--for-accent)',
	},
}
const pencilCss: CSSObject = {
	color: pad.red,
	animation: `${pencilIn} .5s ease-out 2.5s backwards`,
}

const calendarCss: CSSObject = { display: 'grid', gap: spacing.xl }
const toggleCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const wideTrack = '11rem 19rem minmax(0, 1fr)'
const axisRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: wideTrack,
	columnGap: spacing.lg,
	'@media (max-width: 960px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const axisCss: CSSObject = {
	position: 'relative',
	height: '1.8rem',
	gridColumn: -2,
	fontSize: '.9rem',
	fontWeight: 600,
	color: colors.textMuted,
	'& span': { position: 'absolute', left: 0 },
	'& span:nth-of-type(2)': { left: '60%', color: 'var(--for-accent)' },
	'& span:nth-of-type(3)': { left: 'auto', right: 0 },
}
const stepCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: wideTrack,
	columnGap: spacing.lg,
	alignItems: 'center',
	borderTop: '1px solid var(--for-line)',
	'& h3': { fontSize: '1.08rem', fontWeight: 650 },
	'& p': { fontSize: '.95rem', lineHeight: 1.35, color: colors.textMuted },
	'@media (max-width: 960px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		paddingTop: spacing.md,
	},
}
const trackCss: CSSObject = {
	position: 'relative',
	height: '3.4rem',
	// One column a day, with month end drawn as a heavier rule.
	backgroundImage: `linear-gradient(var(--for-accent), var(--for-accent)), repeating-linear-gradient(to right, var(--for-line) 0 1px, transparent 1px ${columnWidth}%)`,
	backgroundSize: '2px 100%, 100% 100%',
	backgroundPosition: '60% 0, 0 0',
	backgroundRepeat: 'no-repeat',
	'& i': {
		position: 'absolute',
		top: '50%',
		height: '1.5rem',
		boxSizing: 'border-box',
		transform: 'translateY(-50%)',
	},
	'& .was': { border: `1.5px dashed ${pad.faint}` },
	'& .bar': {
		background: 'var(--for-accent)',
		transition:
			'left .7s cubic-bezier(.3, 0, .2, 1), width .7s cubic-bezier(.3, 0, .2, 1), background .5s',
	},
	'& .late': { background: pad.red },
}

const accrualCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const proseCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	maxWidth: '40rem',
	fontSize: '1.08rem',
}
const sayCss: CSSObject = {
	fontSize: '1.3rem',
	lineHeight: 1.4,
	fontWeight: 550,
	color: 'var(--for-accent)',
}
const voucherCss: CSSObject = {
	background: pad.paper,
	color: pad.ink,
	fontVariantNumeric: 'tabular-nums',
	boxShadow: '0 1px 2px rgb(0 0 0 / .1), 0 24px 44px -30px rgb(0 0 0 / .55)',
}
const voucherHeadCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	justifyContent: 'space-between',
	alignItems: 'baseline',
	gap: `${spacing.xs} ${spacing.md}`,
	padding: `${spacing.lg} ${spacing.lg} ${spacing.md}`,
	borderBottom: `3px double ${pad.faint}`,
	'& h3': { fontSize: '1.35rem', fontWeight: 680 },
	'& p': { color: pad.faint },
}
const entryCss: CSSObject = {
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) 7.8rem 7.8rem',
		borderBottom: `1px solid ${pad.rule}`,
	},
	'& li > *': {
		padding: `${spacing.sm} ${spacing.md}`,
		fontWeight: 550,
		textAlign: 'right',
		borderLeft: `1px solid ${pad.rule}`,
	},
	'& li > span:first-of-type': {
		textAlign: 'left',
		paddingLeft: spacing.lg,
		borderLeft: 0,
	},
	'& li > span.credit:first-of-type': {
		paddingLeft: `calc(${spacing.lg} * 2)`,
	},
	'& .head > *': { fontSize: '.9rem', color: pad.faint },
	'& .sum': { borderBottom: `1px solid ${pad.faint}` },
	'& .sum > span:first-of-type': { color: pad.faint },
	'@media (max-width: 520px)': {
		'& li': { gridTemplateColumns: 'minmax(0, 1fr) 5.2rem 5.2rem' },
		'& li > *': { paddingInline: spacing.xs, fontSize: '.85rem' },
		'& li > span:first-of-type': { paddingLeft: spacing.md },
		'& li > span.credit:first-of-type': { paddingLeft: spacing.xl },
	},
}
const supportCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	padding: `${spacing.lg} ${spacing.lg} ${spacing.md}`,
	'& p': { fontSize: '.92rem', color: pad.faint },
	'& blockquote': { fontSize: '1.08rem', lineHeight: 1.45 },
}
const signCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '1fr 1fr',
	gap: spacing.lg,
	padding: `${spacing.md} ${spacing.lg} ${spacing.lg}`,
	'& div': { display: 'flex', flexDirection: 'column-reverse' },
	'& dt': { fontSize: '.9rem', color: pad.faint },
	'& dd': {
		paddingBlock: spacing.xs,
		fontWeight: 600,
		borderBottom: `1.5px solid ${pad.ink}`,
	},
	'& .blank': { color: pad.red },
}

const approvalsCss: CSSObject = { display: 'grid', gap: spacing.xl }
const stairsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	alignItems: 'end',
	borderBottom: `3px solid var(--for-accent)`,
	'& li': {
		display: 'grid',
		alignContent: 'start',
		gap: spacing.xs,
		boxSizing: 'border-box',
		minHeight: 'calc(12rem + var(--rise) * 3.2rem)',
		padding: `${spacing.md} ${spacing.lg} ${spacing.lg}`,
		background: 'var(--for-paper)',
		borderTop: '3px solid var(--for-accent)',
	},
	// The riser between one tread and the next.
	'& li + li': {
		borderLeft: '3px solid var(--for-accent)',
	},
	'& h3': { fontSize: '1.6rem', fontWeight: 680, lineHeight: 1.15 },
	'& li p:last-of-type': { fontSize: '.98rem', color: colors.textMuted },
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		borderBottom: 0,
		'& li, & li + li': {
			minHeight: 0,
			marginLeft: `calc(var(--rise) * ${spacing.md})`,
			padding: `${spacing.md} ${spacing.md} ${spacing.lg}`,
			borderLeft: '3px solid var(--for-accent)',
		},
	},
}

const packCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const packPageCss: CSSObject = {
	fontVariantNumeric: 'tabular-nums',
	'& h3': { fontSize: '1.3rem', fontWeight: 680, paddingBottom: spacing.sm },
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) 8.5rem 5rem',
		gap: spacing.sm,
		paddingBlock: spacing.md,
		fontSize: '1.1rem',
		borderBottom: '1px solid var(--for-line)',
		'@media (max-width: 480px)': {
			gridTemplateColumns: 'minmax(0, 1fr) 6.4rem 3.8rem',
			fontSize: '.95rem',
		},
	},
	'& li > :not(span:first-of-type), & b': { textAlign: 'right' },
	'& b': { fontWeight: 600 },
	'& s': { fontWeight: 450, color: pad.red },
	'& .num': { color: colors.textMuted },
	'& .head': {
		paddingBlock: spacing.xs,
		fontSize: '.92rem',
		color: colors.textMuted,
	},
	'& .sum': { fontWeight: 700, borderBottom: `3px double ${colors.text}` },
	'& .sum b': { fontWeight: 700 },
}
const notesCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
	'& p': { color: colors.textMuted },
	'& p + h3': { marginTop: spacing.md },
}
