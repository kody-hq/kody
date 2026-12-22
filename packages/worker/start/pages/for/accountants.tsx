/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	type ForPalette,
} from './kit.tsx'

/** Columnar-pad green, an orange shoebox, and a red pencil. */
const palette: ForPalette = {
	accent: ['oklch(0.42 0.085 168)', 'oklch(0.84 0.11 168)'],
	paper: ['oklch(0.978 0.012 170)', 'oklch(0.2 0.018 190)'],
	panel: ['oklch(0.938 0.026 170)', 'oklch(0.25 0.026 188)'],
}
const redPencil = 'light-dark(oklch(0.51 0.19 27), oklch(0.77 0.14 28))'

const bankLines = [
	{
		date: '04/14',
		text: 'SQ *GDH LLC 8442',
		amount: '212.40',
		answer:
			'“Oh, that’s Gary, he fixes the walk-in. Receipt’s in the van, hang on.”',
		posted: 'Repairs, Gristmill Bakery',
		detail:
			'The photo came in sideways with a thumb over the date. It’s attached to the charge anyway.',
	},
	{
		date: '04/15',
		text: 'AMZN MKTP US*2K4PL',
		amount: '87.16',
		answer: '“Half printer ink, half my kid’s birthday. Sorry.”',
		posted: 'Split in two',
		detail:
			'$41.17 to office supplies and $45.99 to owner’s draw, matched to the order he forwarded.',
	},
	{
		date: '04/15',
		text: 'ZELLE TO O FERRER',
		amount: '1,500.00',
		answer: '“That’s me paying me.”',
		posted: 'Owner’s draw, Ferrer Interiors',
		detail:
			'It had been sitting in subcontractors, where it would have started a 1099 question in January.',
	},
	{
		date: '04/17',
		text: 'CHECK 2093',
		amount: '4,800.00',
		answer: '“Deposit on the new truck. Doesn’t the bank tell you that?”',
		posted: 'Waiting for you',
		detail:
			'A vehicle isn’t a guess you want made for you. The purchase order is attached and the entry is blank.',
	},
] as const

const wall = [
	{
		date: 'March 15',
		note: 'Nine days out',
		files: [
			{
				client: 'Harrow & Daughters',
				form: '1120-S',
				missing: 1,
				what: 'Page 3 of the December bank statement',
			},
			{
				client: 'Bexley Tile',
				form: '1065',
				missing: 1,
				what: 'Closing papers for the van they sold in June',
			},
			{
				client: 'Pronto Vending',
				form: '1120-S',
				missing: 2,
				what: 'Year-end inventory count and the December loan statement',
			},
			{
				client: 'Wojcik Towing',
				form: '1120-S',
				missing: 11,
				what: 'Everything since August. Extension note is written, unsent',
			},
		],
	},
	{
		date: 'April 15',
		note: 'Forty days out',
		files: [
			{
				client: 'Tamsin Boyle',
				form: '1040',
				missing: 1,
				what: 'The 1098. She sent the escrow letter, twice',
			},
			{
				client: 'J. & P. Lindqvist',
				form: '1040',
				missing: 1,
				what: 'A K-1 the partnership hasn’t issued yet. Nobody nags them',
			},
			{
				client: 'Odalys Ferrer',
				form: '1040',
				missing: 3,
				what: 'Two 1099s and the mileage log she swears exists',
			},
			{
				client: 'Abernathy Farm',
				form: '1040',
				missing: 2,
				what: 'Feed receipts and the crop insurance form',
			},
		],
	},
] as const

const openAccounts: Record<number, string> = {
	6: '540',
	17: '96',
	23: '1,875',
	34: '18',
}
const differences = [
	{
		amount: '$540.00',
		client: 'Bexley Tile',
		why: 'Divides by nine, so somebody swapped two digits. The February 9 deposit was keyed as $2,170 and the bank has $2,710.',
	},
	{
		amount: '$96.00',
		client: 'Nakagawa Dental',
		why: 'The opening balance moved. A January charge you’d already reconciled was edited on the 3rd, and here’s who edited it.',
	},
	{
		amount: '$1,875.00',
		client: 'Pronto Vending',
		why: 'They reconnected the bank feed and February rent came in twice. The copy is flagged for you to exclude.',
	},
	{
		amount: '$18.00',
		client: 'Sunday Kayaks',
		why: 'Monthly service fee, on the statement and missing from the books. The entry is drafted.',
	},
] as const

const marks: ReadonlyArray<{ mark: ReactNode; title: string; body: string }> = [
	{
		mark: 'TB',
		title: 'Tied to the trial balance',
		body: 'Two balances moved after the return was drafted, because the client found one more invoice. Both lines are marked with the old number and the new one.',
	},
	{
		mark: 'PY',
		title: 'Held up against last year',
		body: 'Repairs tripled at Nakagawa Dental. The note already says why: new roof in May, invoice attached, and a question for you about how to treat it.',
	},
	{
		mark: 'K-1',
		title: 'Agreed to the source document',
		body: 'Box by box, against the final K-1 and the draft that came three weeks before it. Box 11 changed. You’d have been asked to spot that at nine at night.',
	},
	{
		mark: '?',
		title: 'Left for a human',
		body: 'The home office went from 140 square feet to 900. The client’s explanation was “we moved some stuff.” That one’s at the top of your pile.',
	},
]

export function Page() {
	const [selected, setSelected] = useState(0)
	const current = bankLines[selected] ?? bankLines[0]
	const [detailed, setDetailed] = useState(true)
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="accountants"
				action="Build a receipt tracker"
				lead="“Match receipts to QuickBooks and tell me what’s missing.” Your AI agent can build that with Kody for every client. Want one Friday email and a $25 cutoff? Just say so."
				layout="cinema"
				backdrop={{
					src: '/images/for/accountants.webp',
					alt: 'Late sun catches receipts spilling out of an orange shoebox in a bakery.',
					position: '79% 50%',
				}}
			/>

			<ForSection
				title="“SQ *GDH LLC 8442.” The client doesn’t know either."
				lead="Ask in January and you’ll get a shrug. Pick a charge to see what comes back when your agent asks by text that same afternoon."
			>
				<div css={bankCss}>
					<div
						role="group"
						aria-label="Choose a bank transaction"
						css={bankPickCss}
					>
						{bankLines.map((line, index) => (
							// oxlint-disable-next-line kody-custom/prefer-shared-button -- each bank statement row is one hit target
							<button
								key={line.text}
								css={bankLineCss}
								type="button"
								aria-pressed={index === selected}
								onClick={() => setSelected(index)}
							>
								<span>{line.date}</span>
								<span>{line.text}</span>
								<b>${line.amount}</b>
							</button>
						))}
					</div>
					<div aria-live="polite">
						<div key={current.text} css={bankAnswerCss}>
							<blockquote>{current.answer}</blockquote>
							<div>
								<h3>{current.posted}</h3>
								<p>{current.detail}</p>
							</div>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="“Waiting on client” can mean one page or eleven"
				lead="Half your board says it by March, and it tells you nothing about who to call. This one opens every file as it arrives, notices when it’s the wrong form or short a page, and asks for the exact thing that’s left."
			>
				<div css={wallCss}>
					<div role="group" aria-label="Choose a view" css={wallSwitchCss}>
						<Button
							size="sm"
							variant={detailed ? 'secondary' : 'primary'}
							aria-pressed={!detailed}
							onClick={() => setDetailed(false)}
						>
							The board you have
						</Button>
						<Button
							size="sm"
							variant={detailed ? 'primary' : 'secondary'}
							aria-pressed={detailed}
							onClick={() => setDetailed(true)}
						>
							What’s really missing
						</Button>
					</div>
					{wall.map((deadline) => (
						<div key={deadline.date} css={deadlineCss}>
							<div css={deadlineHeadCss}>
								<h3>{deadline.date}</h3>
								<p>{deadline.note}</p>
							</div>
							<ul css={filesCss}>
								{deadline.files.map((file) => (
									<li key={file.client} css={fileCss}>
										<p css={fileNameCss}>
											{file.client} <span>{file.form}</span>
										</p>
										<p css={fileMissingCss}>
											{detailed ? file.what : 'Waiting on client'}
										</p>
										<div aria-hidden="true" css={tabsCss}>
											{Array.from(
												{ length: detailed ? file.missing : 0 },
												(_, i) => (
													<i key={i} />
												),
											)}
										</div>
									</li>
								))}
							</ul>
						</div>
					))}
					<p css={wallNoteCss}>
						Harrow &amp; Daughters is one page from done, so they’re first on
						today’s call list. Wojcik gets the talk about an extension, in your
						words, once you’ve read it.
					</p>
				</div>
			</ForSection>

			<ForSection
				title="Off by $540, which divides by nine"
				lead="Forty bank accounts closed out for February. Thirty-six agree to the statement, and you never have to open them. The other four come with the reason you’d have found an hour from now."
			>
				<div css={closeOutCss}>
					<div
						role="img"
						aria-label="Forty accounts in a grid. Thirty-six are ticked. Four show a difference: 540, 96, 1,875 and 18 dollars."
						css={accountsCss}
					>
						{Array.from({ length: 40 }, (_, i) =>
							openAccounts[i] ? (
								<b key={i}>{openAccounts[i]}</b>
							) : (
								<svg key={i} viewBox="0 0 40 40" aria-hidden="true">
									<path
										d={
											i % 3 === 0
												? 'M11 21 17 28 30 10'
												: i % 3 === 1
													? 'M10 19C13 21 15 24 17 29 20 21 24 14 31 9'
													: 'M12 22 18 29 29 12'
										}
									/>
								</svg>
							),
						)}
					</div>
					<ul css={differencesCss}>
						{differences.map((item) => (
							<li key={item.client}>
								<h3>
									<span>{item.amount}</span> {item.client}
								</h3>
								<p>{item.why}</p>
							</li>
						))}
					</ul>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="The review note you’ve written every March since 2014"
				lead="“Agree to K-1.” “PY?” “Where did this come from?” Your preparers can hear them in your voice. Say what you always check, and it’s checked before the return reaches your desk, with your initials still the last ones on it."
			>
				<dl css={marksCss}>
					{marks.map((item) => (
						<div key={item.title}>
							<dt>
								<span aria-hidden="true" css={markCss}>
									<svg viewBox="0 0 100 70" preserveAspectRatio="none">
										<path d="M70 7C42 0 8 10 5 34 3 58 34 67 60 63 86 59 99 44 94 27 89 12 66 5 44 9" />
									</svg>
									{item.mark}
								</span>
								{item.title}
							</dt>
							<dd>{item.body}</dd>
						</div>
					))}
				</dl>
			</ForSection>

			<ForSection
				title="Every new client shouldn’t raise your software bill"
				lead="Practice tools charge by the seat or by the client, then ask you to rebuild your checklists in their templates. Yours can start from the engagement letter, the request list and the odd habits you already have."
			>
				<ForLedger
					rows={[
						{
							name: 'Karbon',
							price: 'Team: $79/month per user, paid annually',
							job: 'Client work, deadlines, email and recurring checklists',
							instead:
								'A deadline list built from what’s actually in each client’s folder, sorted by who’s closest to done.',
						},
						{
							name: 'Uncat',
							price: '$9/month/client',
							job: 'Asking clients about uncategorized transactions',
							instead:
								'One short text the day a mystery charge posts, and an answer that lands on the right line of the ledger.',
						},
						{
							name: 'Liscio',
							price: 'Liscio Platform: $49 per user/month, billed annually',
							job: 'Client portal, organizers, document requests, messages',
							instead:
								'Clients send files however they like, even as nine separate texts. Each one is named, checked and filed your way.',
						},
						{
							name: 'Dext',
							price: 'Per client per month, with a minimum of 10 clients',
							job: 'Receipt capture and publishing to the ledger',
							instead:
								'Receipts read from photos, forwards and scans, turned right side up and matched to the charge.',
						},
					]}
					keep={[
						'QuickBooks',
						'Xero',
						'Your tax software',
						'Payroll',
						'Excel',
						'Google Drive or SharePoint',
					]}
					keepNote="The books stay in the ledger and returns still go out through the tax software you file with. Kody works around them, so the trial balance you open is the same one you opened yesterday."
					sources={[
						{ label: 'Karbon', href: 'https://karbonhq.com/pricing/' },
						{ label: 'Uncat', href: 'https://www.uncat.com/' },
						{ label: 'Liscio', href: 'https://www.liscio.me/pricing' },
						{
							label: 'Dext',
							href: 'https://help.dext.com/en/articles/273220-dext-plans-for-accountants-and-bookkeepers',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="accountants"
				title="Start with one client’s shoebox"
				growth="Ask your AI agent to build on that same client history. It could spot a missing statement in February and have the year’s review notes waiting in March."
				prompt="Match this client’s receipts to QuickBooks each Friday. Show me unmatched charges over $25 in one draft email. Leave anything you’re unsure about for me to review."
				requirements="Ask which QuickBooks company, bank or card accounts, receipt folder and Friday cutoff to use. Match by amount, currency, merchant and date using a date window I confirm. Keep clients separate. Link each charge to its evidence. Put uncertain matches in my review list, never in the client email."
				testCase="Try a duplicate photo, two equal charges and a receipt that arrives late. Only a confirmed missing receipt above $25 should make the draft. Show that rerunning removes resolved items without repeating requests."
			/>
		</ForPage>
	)
}

const reply = keyframes({
	from: { opacity: 0.3, transform: 'translateY(12px) rotate(1.5deg)' },
})
const bankCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '1.1fr 1fr',
	gap: spacing.xl,
	alignItems: 'center',
	'@media(max-width:900px)': { gridTemplateColumns: 'minmax(0,1fr)' },
}
const bankPickCss: CSSObject = {
	display: 'grid',
	borderBlock: '1px solid var(--for-line)',
	'& button + button': { borderTop: '1px solid var(--for-line)' },
}
const bankLineCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'auto 1fr auto',
	padding: spacing.md,
	gap: spacing.md,
	alignItems: 'center',
	fontFamily: typography.fontFamilyMono,
	fontSize: 'clamp(.87rem,1.3vw,1.06rem)',
	background: 'transparent',
	color: 'inherit',
	textAlign: 'left',
	cursor: 'pointer',
	border: 0,
	transition: 'background .22s ease',
	'&:hover': { background: 'var(--for-panel)' },
	'&[aria-pressed=true]': {
		background: 'var(--for-accent)',
		color: 'var(--for-paper)',
	},
	'@media(max-width:520px)': {
		gridTemplateColumns: '1fr auto',
		gap: spacing.xs,
		'& > span:first-of-type': { gridColumn: '1 / -1', fontSize: '.8rem' },
	},
}
const bankAnswerCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& blockquote': {
		animation: `${reply} .36s ease-out backwards`,
		padding: spacing.lg,
		borderRadius: '1.5rem 1.5rem 1.5rem .25rem',
		background: 'var(--for-panel)',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.25rem,2vw,1.65rem)',
		lineHeight: 1.27,
	},
	'& > div': {
		animation: `${reply} .36s .25s ease-out backwards`,
		paddingInline: spacing.lg,
	},
	'& h3': { fontSize: '1.18rem', fontWeight: 650, color: 'var(--for-accent)' },
	'& p': { color: colors.textMuted },
}
const wallCss: CSSObject = { display: 'grid', gap: spacing.xl }
const wallSwitchCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const deadlineCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '9rem minmax(0, 1fr)',
	gap: spacing.lg,
	paddingTop: spacing.lg,
	borderTop: `3px solid ${colors.text}`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const deadlineHeadCss: CSSObject = {
	'& h3': {
		fontSize: '1.7rem',
		fontWeight: 700,
		lineHeight: 1.1,
		letterSpacing: '-0.02em',
	},
	'& p': { color: colors.textMuted },
}
const filesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	gap: spacing.md,
	'@media (max-width: 1100px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
	'@media (max-width: 480px)': { gap: spacing.sm },
}
const fileCss: CSSObject = {
	display: 'grid',
	gridTemplateRows: 'auto 1fr auto',
	gap: spacing.sm,
	minHeight: '11.5rem',
	boxSizing: 'border-box',
	padding: `${spacing.md} ${spacing.md} 0`,
	background: colors.surface,
	boxShadow: '0 1px 2px rgb(0 0 0 / .12)',
	'@media (max-width: 480px)': { paddingInline: spacing.sm },
}
const fileNameCss: CSSObject = {
	fontWeight: 650,
	lineHeight: 1.3,
	'& span': {
		display: 'block',
		fontWeight: 400,
		fontSize: '.88rem',
		color: colors.textMuted,
	},
}
const fileMissingCss: CSSObject = {
	fontSize: '.95rem',
	lineHeight: 1.4,
}
/** One tab per missing item, like flags stuck to the edge of a folder. */
const tabsCss: CSSObject = {
	display: 'flex',
	gap: spacing.xs,
	height: '1.4rem',
	'& i': {
		flex: '0 1 1.1rem',
		background: 'oklch(0.83 0.15 90)',
		transformOrigin: 'bottom',
	},
	'& i:nth-of-type(even)': { background: 'oklch(0.75 0.15 50)' },
}
const wallNoteCss: CSSObject = { maxWidth: '44rem', fontSize: '1.08rem' }

const closeOutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const accountsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
	borderTop: '1px solid var(--for-line)',
	borderLeft: '1px solid var(--for-line)',
	'& > *': {
		boxSizing: 'border-box',
		display: 'grid',
		placeItems: 'center',
		width: '100%',
		aspectRatio: '1 / 1.12',
		borderRight: '1px solid var(--for-line)',
		borderBottom: '1px solid var(--for-line)',
	},
	'& path': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 2.6,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	'& b': {
		background: 'light-dark(oklch(0.92 0.09 95), oklch(0.36 0.065 95))',
		fontSize: 'clamp(.82rem, 1.6vw, 1.15rem)',
		fontVariantNumeric: 'tabular-nums',
		letterSpacing: '-0.02em',
	},
}
const differencesCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& li': { display: 'grid', gap: spacing.xs },
	'& h3': { fontSize: '1.2rem', fontWeight: 650, lineHeight: 1.3 },
	'& h3 span': {
		marginRight: spacing.sm,
		color: redPencil,
		fontVariantNumeric: 'tabular-nums',
	},
	'& p': { color: colors.textMuted },
}

const marksCss: CSSObject = {
	margin: 0,
	display: 'grid',
	gap: spacing.xl,
	'& > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)',
		gap: `${spacing.md} ${spacing['2xl']}`,
		alignItems: 'center',
		'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.lg,
		fontFamily: 'var(--font-display)',
		fontSize: '1.4rem',
		fontWeight: 650,
		lineHeight: 1.2,
	},
	'& dd': { maxWidth: '36rem', fontSize: '1.05rem', textWrap: 'pretty' },
}
const markCss: CSSObject = {
	position: 'relative',
	flex: 'none',
	display: 'grid',
	placeItems: 'center',
	width: '6rem',
	height: '4.2rem',
	fontSize: '1.7rem',
	fontWeight: 700,
	color: redPencil,
	rotate: '-4deg',
	'& svg': {
		position: 'absolute',
		inset: 0,
		width: '100%',
		height: '100%',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 2.6,
		strokeLinecap: 'round',
	},
}
