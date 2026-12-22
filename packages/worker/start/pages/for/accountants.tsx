/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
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

const slipWidth = 184
const slipHeight = 166
const tornSlip = `M0 0H${slipWidth}V${slipHeight - 8}${Array.from(
	{ length: 16 },
	(_, i) =>
		`L${slipWidth - (i + 1) * (slipWidth / 16)} ${i % 2 ? slipHeight - 8 : slipHeight}`,
).join('')}Z`

/** `from` is where the slip starts, jammed in the shoebox. */
const slips = [
	{
		title: 'Valley Flour',
		total: '$386.10',
		filed: 'Ingredients',
		at: [20, 10],
		from: [92, 312, -34],
	},
	{
		title: 'Pit Stop Gas',
		total: '$61.72',
		filed: 'Van fuel',
		at: [228, 10],
		from: [-78, 300, 9],
	},
	{
		title: 'Lot 9 Parking',
		total: '$9.00',
		filed: 'Parking',
		at: [436, 10],
		from: [-104, 318, 38],
	},
	{
		title: 'Box & Twine',
		total: '$148.25',
		filed: 'Packaging',
		at: [20, 194],
		from: [168, 158, -90],
		photo: true,
	},
	{
		title: 'Noodle Bar',
		total: '$34.80',
		filed: 'With whom?',
		at: [436, 194],
		from: [-172, 172, 17],
	},
] as const

function Shoebox() {
	return (
		<svg
			viewBox="0 0 640 610"
			role="img"
			aria-label="Receipts from an orange shoebox laid out in two straight rows, each with its category. One space is empty: $212.40 on April 14, already asked about."
			css={shoeboxCss}
		>
			<ellipse cx="318" cy="594" rx="262" ry="13" className="ground" />
			<path d="M146 402H494L524 450H116Z" className="inside" />
			<path d="M146 402H494L499 411H141Z" className="rim" />
			<g transform="translate(228 194)" css={gapCss}>
				<rect
					x="2"
					y="2"
					width={slipWidth - 4}
					height={slipHeight - 6}
					className="gap"
				/>
				<text x="16" y="36" className="gapTitle">
					Apr 14
				</text>
				<text x="16" y="82" className="gapTotal">
					$212.40
				</text>
				<text x="16" y="114" className="gapNote">
					No receipt.
				</text>
				<text x="16" y="142" className="gapNote">
					Asked today.
				</text>
			</g>
			{slips.map((slip, index) => {
				const photo = 'photo' in slip
				return (
					<g key={slip.title} transform={`translate(${slip.at.join(' ')})`}>
						<g
							css={slipCss}
							style={
								{
									'--dx': `${slip.from[0]}px`,
									'--dy': `${slip.from[1]}px`,
									'--turn': `${slip.from[2]}deg`,
									animationDelay: `${0.7 + index * 0.24}s`,
								} as CSSProperties
							}
						>
							{photo ? (
								<>
									<rect
										width={slipWidth}
										height={slipHeight}
										rx="5"
										className="desk"
									/>
									<path
										d={`M0 44H${slipWidth}M0 98H${slipWidth}M0 141H${slipWidth}`}
										className="plank"
									/>
								</>
							) : null}
							<g
								className={photo ? 'photo' : undefined}
								transform={
									photo ? 'translate(16 7) rotate(-2 80 80) scale(.86 .9)' : ''
								}
							>
								<path d={tornSlip} className="paper" />
								<text x="14" y="34" className="title">
									{slip.title}
								</text>
								<path
									d="M14 51H112M146 51H170M14 64H92M146 64H170"
									className="print"
								/>
								<text x="14" y="103" className="total">
									{slip.total}
								</text>
								<text
									x="14"
									y="139"
									className={slip.filed.endsWith('?') ? 'ask' : 'filed'}
								>
									{slip.filed}
								</text>
							</g>
						</g>
					</g>
				)
			})}
			{/* What was left at the bottom of the box. */}
			<g className="wrapper" transform="translate(178 412) rotate(-13)">
				<path d="M0 0 9 4 18 0 27 4 36 0 45 4 54 0V46H0Z" />
				<path d="M0 14H54M0 24H54" />
			</g>
			<path d="M116 450H524L510 594H130Z" className="front" />
			<path d="M116 450H524L522 470H118Z" className="lip" />
			<g transform="rotate(-2 320 530)">
				<path
					d="M184 500 456 498 452 513 457 528 453 554 186 556 190 541 184 524Z"
					className="tape"
				/>
				<text x="320" y="538" className="marker">
					RECEIPTS (mostly)
				</text>
			</g>
		</svg>
	)
}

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
	const [detailed, setDetailed] = useState(true)
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="accountants"
				action="Start with one client"
				lead="Your clients answer texts, lose receipts and photograph everything sideways. Tell your agent how your firm runs and Kody keeps the software behind it working: it asks, matches, files and reminds, and your ledger stays right where it is."
				visual={<Shoebox />}
			/>

			<ForSection
				title="“SQ *GDH LLC 8442.” The client doesn’t know either."
				lead="Ask in January and you’ll get a shrug. So the question goes out by text the day the charge lands, while they can still picture the guy, and the answer goes onto the transaction in QuickBooks or Xero."
			>
				<ol css={bankCss}>
					{bankLines.map((line) => (
						<li key={line.text}>
							<p css={bankLineCss}>
								<span>{line.date}</span>
								<span>{line.text}</span>
								<span>{line.amount}</span>
							</p>
							<div css={bankAnswerCss}>
								<p className="said">{line.answer}</p>
								<div>
									<h3>{line.posted}</h3>
									<p>{line.detail}</p>
								</div>
							</div>
						</li>
					))}
				</ol>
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
				title="You already know which client has the worst shoebox"
				prompt="I’m a bookkeeper and I keep about forty clients in QuickBooks Online. Take one client and pull every uncategorized transaction from last month. For each one, draft a short, friendly text asking what it was and whether they have the receipt. When they answer, match the photo to the charge and suggest a category, but let me approve it before it posts. Show me the first ten questions now."
			/>
		</ForPage>
	)
}

const emerge = keyframes({
	from: {
		transform: 'translate(var(--dx), var(--dy)) rotate(var(--turn)) scale(.86)',
	},
	'65%': { transform: 'translate(0, -8px) rotate(calc(var(--turn) * .06))' },
})
const slipCss: CSSObject = {
	transformBox: 'fill-box',
	transformOrigin: 'center',
	animation: `${emerge} 1.1s cubic-bezier(.3, .1, .2, 1) backwards`,
}
const reveal = keyframes({ from: { opacity: 0 } })
const gapCss: CSSObject = { animation: `${reveal} .5s 2.5s backwards` }
/** Paper, tape and cardboard keep their own colors in both themes. */
const shoeboxCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'& text': { fontFamily: typography.fontFamily, fill: 'oklch(0.27 0.02 200)' },
	'& .ground': { fill: 'oklch(0.2 0.03 190 / .16)' },
	'& .inside': { fill: 'oklch(0.4 0.075 45)' },
	'& .rim': { fill: 'oklch(0.55 0.11 45)' },
	'& .front': { fill: 'oklch(0.7 0.165 48)' },
	'& .lip': { fill: 'oklch(0.63 0.16 45)' },
	'& .tape': { fill: 'oklch(0.94 0.03 95)' },
	'& .marker': {
		textAnchor: 'middle',
		fontFamily: 'var(--font-display)',
		fontSize: 26,
		fontWeight: 700,
	},
	'& .paper': {
		fill: 'oklch(0.995 0.003 170)',
		stroke: 'oklch(0.3 0.03 180 / .22)',
		strokeWidth: 1.2,
	},
	'& .desk': { fill: 'oklch(0.48 0.055 60)' },
	'& .plank': { stroke: 'oklch(0.39 0.05 58)', strokeWidth: 2 },
	'& .title': { fontSize: 24, fontWeight: 650 },
	'& .print': { stroke: 'oklch(0.76 0.015 190)', strokeWidth: 4 },
	'& .total': {
		fontSize: 31,
		fontWeight: 700,
		letterSpacing: '-0.02em',
		fontVariantNumeric: 'tabular-nums',
	},
	'& .filed': {
		fontSize: 24,
		fontWeight: 550,
		fill: 'oklch(0.44 0.09 168)',
	},
	'& .ask': { fontSize: 24, fontWeight: 600, fill: 'oklch(0.51 0.19 27)' },
	// Drawn smaller inside its photo, so its type is set larger to match.
	'& .photo .title, & .photo .filed': { fontSize: 27.5 },
	'& .gap': {
		fill: 'light-dark(oklch(0.92 0.09 95), oklch(0.32 0.055 95))',
		stroke: 'light-dark(oklch(0.6 0.12 85), oklch(0.78 0.12 92))',
		strokeWidth: 2.5,
		strokeDasharray: '9 7',
	},
	'& .gapTitle, & .gapTotal, & .gapNote': { fill: colors.text },
	'& .gapTitle': { fontSize: 24, fontWeight: 650 },
	'& .gapTotal': { fontSize: 34, fontWeight: 700, letterSpacing: '-0.02em' },
	'& .gapNote': { fontSize: 24 },
	'& .wrapper path': {
		fill: 'oklch(0.85 0.05 200)',
		stroke: 'oklch(0.6 0.07 200)',
		strokeWidth: 2,
	},
}

const bankCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
}
const bankLineCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '5rem minmax(0, 1fr) auto',
	gap: spacing.md,
	padding: `${spacing.sm} ${spacing.md}`,
	background: 'var(--for-panel)',
	fontFamily: typography.fontFamilyMono,
	fontSize: 'clamp(.95rem, 2.2vw, 1.4rem)',
	fontVariantNumeric: 'tabular-nums',
	'& span:first-of-type': { color: colors.textMuted },
	'@media (max-width: 600px)': {
		gridTemplateColumns: 'minmax(0, 1fr) auto',
		rowGap: 0,
		'& span:first-of-type': { gridColumn: '1 / -1' },
	},
}
const bankAnswerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '5rem minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: spacing.md,
	padding: `${spacing.md} ${spacing.md} 0`,
	'& .said': {
		gridColumn: 2,
		paddingRight: spacing.lg,
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.25rem, 2vw, 1.5rem)',
		lineHeight: 1.3,
	},
	'& h3': { fontSize: '1.1rem', fontWeight: 650, color: 'var(--for-accent)' },
	'& h3 + p': { color: colors.textMuted },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& .said': { gridColumn: 1 },
	},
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
