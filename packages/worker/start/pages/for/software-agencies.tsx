/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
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
	accent: ['oklch(0.42 0.08 190)', 'oklch(0.84 0.13 92)'],
	paper: ['oklch(0.98 0.008 175)', 'oklch(0.195 0.018 190)'],
	panel: ['oklch(0.935 0.022 178)', 'oklch(0.245 0.026 190)'],
}

/** Enamel, brass and paper keep their own colors in both themes. */
const enamelDeep = 'oklch(0.29 0.045 192)'
const ink = 'oklch(0.24 0.025 200)'
const card = 'oklch(0.975 0.014 95)'
const brass = ['oklch(0.8 0.115 88)', 'oklch(0.55 0.09 78)'] as const

const loginsDoc = [
	{
		what: 'Pell: Stripe, live',
		note: 'ask Marco',
		comment: 'Marco left in March',
	},
	{
		what: 'Tilda: Shopify owner login',
		note: 'code goes to Jen’s phone',
		comment: 'Jen’s on leave till the 9th',
	},
	{
		what: 'Olmo: staging database',
		note: 'same as prod',
		comment: 'pls fix!! (2023)',
	},
	{
		what: 'Harbor: domain registrar',
		note: 'client has it?',
		comment: 'client says we have it',
	},
	{ what: 'AWS', note: 'do not delete', comment: 'whose is this' },
] as const

const cutLabels = [
	'Orders from',
	'Lands in',
	'Runs',
	'House rule',
	'If it breaks',
] as const

const jobs = {
	pell: {
		client: 'Pell & Sons',
		say: '“Take the order sync and cut one for Pell. Trade accounts never pay shipping, and Dot in the warehouse hates email.”',
		cuts: [
			['WooCommerce', 34],
			['QuickBooks', 18],
			['On the hour', 44],
			['Trade orders ship free', 26],
			['Text Dot', 38],
		],
	},
	tilda: {
		client: 'Tilda Goods',
		say: '“Same sync for Tilda. They’re on Shopify, they book in euros, and gift cards aren’t revenue until somebody spends one.”',
		cuts: [
			['Shopify', 16],
			['Xero', 42],
			['Every order, right away', 24],
			['Gift cards wait', 46],
			['Post in their Slack', 14],
		],
	},
	olmo: {
		client: 'Olmo Foods',
		say: '“Olmo’s wholesaler still drops a spreadsheet on an FTP server at 4. Pull that in, and hold any line with a missing lot number.”',
		cuts: [
			['A spreadsheet at 4 p.m.', 46],
			['Business Central', 28],
			['Weekdays, 4:15', 12],
			['No lot number, no import', 40],
			['Open a ticket for you', 22],
		],
	},
} as const
type Job = keyof typeof jobs

/** One blank, cut for whichever client is chosen. */
function CutKey(props: { job: Job }) {
	const { client, cuts } = jobs[props.job]
	return (
		<svg
			viewBox="0 0 1000 190"
			role="img"
			aria-label={`The order sync key with five cuts made for ${client}`}
			css={cutKeySvgCss}
		>
			<path d="M176 44H957L998 95L957 146H176Z" fill={brass[0]} stroke="none" />
			<path d="M196 118H948" stroke={brass[1]} strokeWidth="7" />
			<path
				d="M196 127H944"
				stroke="oklch(0.9 0.08 92)"
				strokeWidth="3"
				opacity=".8"
			/>
			{cuts.map(([label, depth], i) => (
				<path
					key={cutLabels[i] ?? label}
					d={`M${276 + i * 152 - 70} -90H${276 + i * 152 + 70}V-10L${276 + i * 152 + 20} 44H${276 + i * 152 - 20}L${276 + i * 152 - 70} -10Z`}
					className="notch"
					style={{ transform: `translateY(${depth + 6}px)` }}
				/>
			))}
			<rect x="160" y="32" width="30" height="126" rx="5" fill={brass[1]} />
			<circle cx="92" cy="95" r="88" fill={brass[0]} />
			<circle
				cx="92"
				cy="95"
				r="72"
				fill="none"
				stroke={brass[1]}
				strokeWidth="4"
			/>
			<circle cx="46" cy="95" r="15" className="hole" />
			<path
				d="M84 70H132M84 88H132M84 106H118"
				stroke={brass[1]}
				strokeWidth="7"
				strokeLinecap="round"
			/>
		</svg>
	)
}

const letter = [
	{
		line: 'The order sync moved 1,204 orders. Three stuck on a missing tax code, so we gave it a rule for those, and all three went through on Thursday.',
		from: 'The run log',
	},
	{
		line: 'The trade discount you brought up on the 4th went live on the 11th.',
		from: 'Your call notes and the merged pull request',
	},
	{
		line: 'You have 6.5 hours left of 20. Four can roll over, so the other 2.5 would make a good start on that returns form.',
		from: 'Time drafted from the work, and clause 4 of the agreement',
	},
	{
		line: 'Your domain renews on the 19th and the card on file runs out before that. Could someone update it?',
		from: 'A check that runs for every client you host',
	},
] as const

const signOut = [
	{
		what: 'Stripe, Postmark and domain access',
		where: 'Harbor’s own workspace, under their names',
	},
	{
		what: 'Booking reminders and the member form',
		where: 'Still running. Nobody took the site down to move them',
	},
	{
		what: 'Nineteen months of changes, and who asked for each',
		where: 'Harbor’s next developer, who will quietly thank you',
	},
	{
		what: 'Four logins that belonged to your team',
		where: 'Closed at 5 p.m., the contractor’s included',
	},
	{
		what: 'The reminder tool, with Harbor’s details taken out',
		where: 'Back on your shelf as a blank',
		yours: true,
	},
] as const

export function Page() {
	const [job, setJob] = useState<Job>('pell')
	const current = jobs[job]
	return (
		<ForPage palette={palette}>
			<ForHero
				layout="tableau"
				backdrop={{ src: '/images/for/software-agencies.webp', alt: '' }}
				slug="software-agencies"
				action="Build a reusable sync"
				lead="Give your AI agent one client’s order sync. With Kody you can reuse it for every shop, keep their data separate and change one store’s return rules with a sentence."
				visual={
					<figure css={cabinetCss}>
						<img
							src={publicAsset('/images/for/software-agencies.webp')}
							width={1080}
							height={1296}
							alt="Each client has a separate set of keys. Harbor Rowing’s hook holds a handover note. Three fresh blanks sit on the shelf."
						/>
						<div role="group" aria-label="Select a client key">
							{(Object.keys(jobs) as Array<Job>).map((key, i) => (
								<Button
									variant="ghost"
									iconOnly
									key={key}
									type="button"
									aria-pressed={key === job}
									aria-label={jobs[key].client}
									onClick={() => setJob(key)}
									style={{ left: `${24.6 + i * 25.5}%` }}
								/>
							))}
						</div>
						<figcaption aria-live="polite">
							<strong>{current.client}</strong> {current.cuts[0][0]} →{' '}
							{current.cuts[1][0]}
						</figcaption>
					</figure>
				}
			/>

			<ForSection title="You already know which doc this is">
				<div css={docGridCss}>
					<div css={docCss}>
						<p css={docTitleCss}>CLIENT LOGINS (use this one)</p>
						<ul>
							{loginsDoc.map((row) => (
								<li key={row.what}>
									<span>
										<b>{row.what}</b>
										{row.note}
									</span>
									<em>{row.comment}</em>
								</li>
							))}
						</ul>
					</div>
					<div css={docCopyCss}>
						<h3>Put someone on Pell and they get Pell</h3>
						<p>
							Every client’s access hangs separately. Your new developer opens
							the Pell project and their agent can already work with Pell’s
							Stripe and Pell’s store. Tilda’s database isn’t in the room.
						</p>
						<h3>The contractor never had the key</h3>
						<p>
							He shipped refunds against live Stripe for six weeks and the
							secret never reached his laptop, his .env or a DM. When the
							contract ends you take his name off, and nobody spends Friday
							rotating things.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="You’ve written this order sync eight times"
				lead="The hard part was never the client’s part. Retries, paging, rate limits and the duplicate webhook at midnight got solved back on client two. Keep that as the blank and cut the last bit to fit."
			>
				<div css={cutWrapCss}>
					<div css={jobPickCss}>
						<div role="group" aria-label="Choose a client" css={jobButtonsCss}>
							{(Object.keys(jobs) as Array<Job>).map((key) => (
								<Button
									key={key}
									size="sm"
									variant={key === job ? 'primary' : 'secondary'}
									aria-pressed={key === job}
									onClick={() => setJob(key)}
								>
									{jobs[key].client}
								</Button>
							))}
						</div>
						<p css={jobSayCss}>{current.say}</p>
					</div>
					<div>
						<CutKey job={job} />
						<div css={cutLegendCss} aria-live="polite">
							<p css={blankNoteCss}>
								<b>Order sync</b>
								The same for every client
							</p>
							<dl css={cutListCss}>
								{current.cuts.map(([value], i) => (
									<div key={cutLabels[i]}>
										<dt>{cutLabels[i]}</dt>
										<dd>{value}</dd>
									</div>
								))}
							</dl>
						</div>
					</div>
					<p css={cutNoteCss}>
						Each client’s copy is theirs. When you fix a bug in the blank, your
						agent offers the fix to every copy cut from it and shows you the
						diff first. Pell’s shipping rule survives the update.
					</p>
				</div>
			</ForSection>

			<ForSection
				title="“Remind me what this retainer is for?”"
				lead="It’s month fourteen, the launch was last spring, and somebody in Pell’s finance team has found your invoice. This goes out on the 1st, after you’ve read it."
			>
				<div css={letterCss}>
					<p css={letterHeadCss}>
						<b>To Beatriz at Pell & Sons</b>
						<span>What we did in May</span>
					</p>
					<ul>
						{letter.map((row) => (
							<li key={row.from}>
								<p>{row.line}</p>
								<p css={fromCss}>{row.from}</p>
							</li>
						))}
					</ul>
				</div>
				<p css={letterAfterCss}>
					Beatriz can see what the money runs, so the renewal talk is about the
					returns form. You keep a small piece of software alive for her, and
					that’s a much easier thing to renew than a block of hours.
				</p>
			</ForSection>

			<section css={handoverBandCss}>
				<div css={[wrapCss, handoverCss]}>
					<div css={handoverCopyCss}>
						<h2>Harbor hired their own developer</h2>
						<p>
							Good for them. Handover used to be a zip file, a long call and six
							months of “quick question” emails. Now it’s a sheet you both sign.
						</p>
					</div>
					<ul css={signOutCss}>
						{signOut.map((row) => (
							<li key={row.what} className={'yours' in row ? 'yours' : ''}>
								<h3>{row.what}</h3>
								<p>{row.where}</p>
							</li>
						))}
					</ul>
				</div>
			</section>

			<ForSection
				title="The rented layer between your code and your clients"
				lead="You write software for a living, and your own delivery runs on other people’s seats and task counts. Then a client leaves, and you spend a week untangling their work from your accounts."
			>
				<ForLedger
					rows={[
						{
							name: 'Zapier Team',
							price: 'From $69/month, billed annually, for 2,000 tasks',
							job: 'The quick automation that quietly became client infrastructure',
							instead:
								'Automations kept with the client they serve, in code your team can review, fork and hand over.',
						},
						{
							name: 'Retool Business',
							price:
								'$50/mo per builder and $15/mo per internal user, billed annually',
							job: 'Client admin panels, on the plan that lets outside users in',
							instead:
								'The one returns queue Pell’s warehouse needed, sized for the phone Dot carries.',
						},
						{
							name: 'Assembly Professional',
							price: '$149/month billed yearly, 3 internal users included',
							job: 'A branded portal for files, contracts and invoices',
							instead:
								'Staging links, sign-offs and invoices land in the thread Beatriz already answers.',
						},
						{
							name: 'Harvest Teams',
							price: 'From $9 per seat/month, billed annually',
							job: 'Timers, project budgets and billable hours',
							instead:
								'Hours drafted from commits, calls and tickets for you to correct, with a nudge before a retainer runs dry.',
						},
					]}
					keep={[
						'GitHub',
						'Slack',
						'Linear or Jira',
						'1Password',
						'Stripe',
						'Xero or QuickBooks',
						'Your clients’ cloud accounts',
					]}
					keepNote="Code still ships through your repos and your reviews, and clients keep the hosting and payment accounts they own. Kody works through all of it on each client’s own access."
					sources={[
						{ label: 'Zapier', href: 'https://zapier.com/pricing' },
						{ label: 'Retool', href: 'https://retool.com/pricing' },
						{ label: 'Assembly', href: 'https://assembly.com/pricing' },
						{ label: 'Harvest', href: 'https://www.getharvest.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="software-agencies"
				title="Start with the job you’ve built twice"
				growth="Ask your agent to add onboarding, support and monthly reports to the same software. Each client can get a different experience while your team maintains one shared version."
				prompt="Turn this order sync into a tool I can set up for each client. Keep credentials and run history separate. Show me how to change one client’s return rules without affecting the others."
				requirements="Ask for a sample sync, source and destination schemas, client access rules, order identifiers and return policies. Separate shared logic from per-client settings. Scope credentials, records, logs and retries to one client. Show field mappings and a preview of proposed writes."
				testCase="Use two test clients with the same order ID and different return rules. Replay a failed import and change just one policy. Verify no duplicate orders, cross-client access or changes to the other client."
			/>
		</ForPage>
	)
}

const cabinetLight = keyframes({
	from: { opacity: 0.42 },
	to: { opacity: 0 },
})
const cabinetCss: CSSObject = {
	'header:has(&)::after': {
		content: '""',
		position: 'absolute',
		inset: 0,
		zIndex: -1,
		background:
			'linear-gradient(118deg,#041210e6 12%, #0c241980 67%, #6643114d 85%, #082b22aa)',
		backdropFilter: 'blur(24px)',
	},
	transform: 'perspective(1600px) rotateY(-6deg) rotateX(2deg)',

	'& button': {
		position: 'absolute',
		top: '24%',
		transform: 'translate(-50%,-50%)',
		width: '2.5rem',
		height: '2.5rem',
		borderRadius: '50%',
		cursor: 'pointer',
		background: 'rgb(5 22 18 / .45)',
		boxShadow: '0 0 0 1px #fffc,0 2px 8px #0005',
		zIndex: 1,
		'&::after': {
			content: '""',
			position: 'absolute',
			inset: '34%',
			borderRadius: '50%',
			background: 'white',
			transition: 'transform .25s',
		},
		'&:hover::after': { transform: 'scale(1.25)' },
		'&[aria-pressed=true]::after': {
			background: '#ffce66',
			boxShadow: '0 0 16px 4px #f3ba4488',
			transform: 'scale(1.5)',
		},
	},
	'& figcaption': {
		position: 'absolute',
		bottom: '6%',
		left: '7%',
		right: '7%',
		padding: spacing.sm,
		borderRadius: '.75rem',
		color: '#fff',
		textAlign: 'center',
		background: 'rgb(4 23 18 / .76)',
		backdropFilter: 'blur(15px)',
		boxShadow: 'inset 0 1px 1px #ffffff4d',
		fontSize: 'clamp(.84rem,1.3vw,1rem)',
		'& strong': { display: 'block', color: '#ffd985' },
	},

	position: 'relative',
	overflow: 'hidden',
	borderRadius: '1rem',
	boxShadow: '0 28px 48px -8px #000a, -10px 5px 20px #08140e88',
	'& img': { display: 'block', width: '100%', height: 'auto' },
	'&::after': {
		content: '""',
		position: 'absolute',
		inset: 0,
		pointerEvents: 'none',
		background:
			'linear-gradient(135deg, transparent 10%, oklch(.1 .03 178) 80%)',
		opacity: 0,
		animation: `${cabinetLight} 1.8s .2s ease-out backwards`,
	},
}
const docGridCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const docCss: CSSObject = {
	padding: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	background: 'oklch(0.995 0.002 200)',
	color: ink,
	boxShadow: '0 1px 3px rgb(0 0 0 / .18), 0 24px 40px -30px rgb(0 0 0 / .5)',
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 13rem)',
		gap: `${spacing.xs} ${spacing.lg}`,
		alignItems: 'center',
		paddingBlock: spacing.sm,
		borderTop: '1px solid oklch(0.88 0.008 200)',
		'@media (max-width: 480px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& b': { display: 'block', fontWeight: 600 },
	'& em': {
		justifySelf: 'start',
		padding: `${spacing.xs} ${spacing.sm}`,
		background: 'oklch(0.94 0.1 98)',
		fontStyle: 'normal',
		fontSize: '.9rem',
		lineHeight: 1.35,
	},
}
const docTitleCss: CSSObject = {
	marginBottom: spacing.md,
	fontSize: '1.25rem',
	fontWeight: 700,
}
const docCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& h3': { fontSize: '1.45rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
	'& p + h3': { marginTop: spacing.lg },
}

const cutWrapCss: CSSObject = { display: 'grid', gap: spacing.xl }
const jobPickCss: CSSObject = { display: 'grid', gap: spacing.lg }
const jobButtonsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const jobSayCss: CSSObject = {
	maxWidth: '44rem',
	minHeight: '3.2em',
	fontSize: '1.2rem',
	lineHeight: 1.5,
	color: 'var(--for-accent)',
	'@media (max-width: 760px)': { minHeight: '7.5em' },
}
const cutKeySvgCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& .notch': {
		fill: 'var(--for-panel)',
		transition: 'transform .55s cubic-bezier(.3, 0, .2, 1)',
	},
	'& .hole': { fill: 'var(--for-panel)' },
}
// Columns line up with the cuts: the blade starts at 20% and ends at 96%.
const cutLegendCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '20% 76%',
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.md,
		paddingTop: spacing.md,
	},
}
const blankNoteCss: CSSObject = {
	paddingTop: spacing.lg,
	paddingRight: spacing.md,
	color: colors.textMuted,
	lineHeight: 1.4,
	'& b': { display: 'block', color: colors.text, fontSize: '1.1rem' },
	'@media (max-width: 760px)': { paddingTop: 0 },
}
const cutListCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
	textAlign: 'center',
	lineHeight: 1.35,
	'& > div': {
		paddingInline: spacing.sm,
		'&::before': {
			content: '""',
			display: 'block',
			width: '2px',
			height: spacing.lg,
			margin: `0 auto ${spacing.sm}`,
			background: 'var(--for-accent)',
		},
	},
	'& dt': { color: colors.textMuted, fontSize: '.95rem' },
	'& dd': { fontWeight: 650, textWrap: 'balance' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		textAlign: 'left',
		'& > div': {
			display: 'grid',
			gridTemplateColumns: '7rem minmax(0, 1fr)',
			gap: spacing.md,
			paddingInline: 0,
			paddingBlock: spacing.sm,
			borderTop: '1px solid var(--for-line)',
			'&::before': { display: 'none' },
		},
	},
}
const cutNoteCss: CSSObject = {
	maxWidth: '42rem',
	color: colors.textMuted,
}

const letterCss: CSSObject = {
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 42rem) minmax(0, 1fr)',
		gap: `${spacing.xs} clamp(${spacing.lg}, 6vw, calc(${spacing['2xl']} * 2))`,
		alignItems: 'baseline',
		paddingBlock: spacing.md,
		fontSize: 'clamp(1.1rem, 1.7vw, 1.3rem)',
		lineHeight: 1.5,
		'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}
const letterHeadCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	marginBottom: spacing.sm,
	paddingBottom: spacing.md,
	borderBottom: '2px solid var(--for-accent)',
	'& span': { color: colors.textMuted },
}
const fromCss: CSSObject = {
	fontSize: '.95rem',
	color: 'var(--for-accent)',
}
const letterAfterCss: CSSObject = {
	maxWidth: '42rem',
	color: colors.textMuted,
}

const handoverBandCss: CSSObject = {
	background: enamelDeep,
	color: 'oklch(0.97 0.01 180)',
}
const handoverCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.35fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const handoverCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', color: 'oklch(0.87 0.025 180)' },
}
const signOutCss: CSSObject = {
	background: card,
	color: ink,
	paddingInline: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	paddingBlock: spacing.md,
	'& li': {
		display: 'grid',
		gap: spacing.xs,
		paddingBlock: spacing.md,
		'& + li': { borderTop: '1px solid oklch(0.82 0.03 190)' },
	},
	'& h3': { fontSize: '1.12rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { color: 'oklch(0.43 0.03 200)' },
	'& .yours': {
		marginInline: `calc(-1 * clamp(${spacing.lg}, 3vw, ${spacing.xl}))`,
		marginBottom: `calc(-1 * ${spacing.md})`,
		paddingInline: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
		background: brass[0],
		'& p': { color: ink },
	},
}
