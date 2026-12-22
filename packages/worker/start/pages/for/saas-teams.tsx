/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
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

const palette: ForPalette = {
	accent: ['oklch(0.44 0.1 240)', 'oklch(0.86 0.11 88)'],
	paper: ['oklch(0.975 0.006 235)', 'oklch(0.205 0.022 245)'],
	panel: ['oklch(0.935 0.014 235)', 'oklch(0.25 0.026 245)'],
}

const lamp = 'oklch(0.88 0.11 85)'
const roomInk = 'oklch(0.26 0.03 60)'

const snippets = [
	[
		'product-tour.js',
		'First-run steps live in your own components. Rename a button and the tour is renamed with it.',
	],
	[
		'whats-new-bell.js',
		'Release notes are written from the pull requests you merged, then wait for a product manager’s edit.',
	],
	[
		'nps-popup.js',
		'Two plain lines by email after somebody’s tenth export. The answer is filed under the account.',
	],
	[
		'feedback-tab.js',
		'Requests from tickets, sales calls and email pile up under one feature, with who asked and what they pay.',
	],
	[
		'status-banner.js',
		'You write the incident update once, in Slack. The status page and the in-app banner both say it.',
	],
	[
		'cancel-flow.js',
		'Your cancel page knows this account is seasonal and offers a winter pause before anything else.',
	],
] as const

function ScriptDiff() {
	return (
		<div css={diffCss}>
			<p css={diffFileCss}>index.html</p>
			<p css={diffPlainCss}>
				<code>{'<title>Your product</title>'}</code>
			</p>
			<ul>
				{snippets.map(([file, now]) => (
					<li key={file} css={diffRowCss}>
						<del>
							<code>{`- <script src="${file}">`}</code>
						</del>
						<p>{now}</p>
					</li>
				))}
			</ul>
			<p css={diffPlainCss}>
				<code>{'<script type="module" src="app.js">'}</code>
			</p>
		</div>
	)
}

/** Requests support would otherwise post in the engineering channel. */
const requests = [
	{
		ask: 'Give Osprey Point two more weeks',
		field: 'trial',
		value: 'Ends March 17',
		was: 'March 3',
		log: 'Stripe has the new date, the “your trial is ending” email is on hold, and Lorna in sales knows. Your 30-day limit on extensions still stands.',
	},
	{
		ask: 'Show me what their dock manager sees',
		field: 'view',
		value: 'Seeing the app as Lou, read-only',
		was: 'Your own view',
		log: 'The session closes by itself in 15 minutes. Who looked, when, and which ticket it was for are on the account.',
	},
	{
		ask: 'Refund the double charge from February',
		field: 'billing',
		value: '$290 refund waiting on Vikram',
		was: 'Charged twice on Feb 9',
		log: 'Both charges are attached. Anything over $200 needs a yes from finance, so Vikram got a message with one button.',
	},
	{
		ask: 'Merge the workspace they made by mistake',
		field: 'workspace',
		value: 'One workspace, 9 seats',
		was: 'Two workspaces',
		log: '38 records moved over. Two people had signed up in both, and support picks which login survives.',
	},
] as const
const accountFields = [
	['trial', 'Fleet trial', 'Ends March 3'],
	['view', 'Viewing', 'Your own view'],
	['billing', 'Billing', 'Charged twice on Feb 9'],
	['workspace', 'Workspaces', 'Two, one opened by mistake'],
] as const

function AdminPanel() {
	const [active, setActive] = useState(0)
	const request = requests[active] ?? requests[0]
	return (
		<div css={adminCss}>
			<div role="group" aria-label="Choose a request" css={asksCss}>
				{requests.map((item, index) => (
					<Button
						key={item.ask}
						variant={index === active ? 'primary' : 'secondary'}
						aria-pressed={index === active}
						onClick={() => setActive(index)}
					>
						{item.ask}
					</Button>
				))}
			</div>
			<div css={accountCss} aria-live="polite">
				<div css={accountHeadCss}>
					<h3>Osprey Point Marina</h3>
					<p>9 people on the Harbor plan, trying the Fleet add-on</p>
				</div>
				<dl>
					{accountFields.map(([key, label, value]) => {
						const changed = key === request.field
						return (
							<div key={key} data-changed={changed || undefined}>
								<dt>{label}</dt>
								<dd>
									{changed ? (
										<>
											<s>{request.was}</s> <b>{request.value}</b>
										</>
									) : (
										value
									)}
								</dd>
							</div>
						)
					})}
				</dl>
				<p key={request.field} css={logCss}>
					{request.log}
				</p>
			</div>
		</div>
	)
}

const seats = [13, 14, 13, 14, 12, 13, 9, 8, 8, 5, 4, 3] as const

const readers = [
	{
		who: 'The changelog',
		text: '“CSV exports now use your workspace’s time zone. Late-evening bookings land on the right day.”',
	},
	{
		who: 'The three customers who reported it',
		text: '“You told us in January that your Friday totals were off. They’re right as of this morning, and past exports can be run again.”',
	},
	{
		who: 'Support',
		text: 'The saved reply that said “add five hours in Excel” is retired, and the two open tickets are ready to close.',
	},
	{
		who: 'The account manager with a renewal on Thursday',
		text: 'Coppergate listed this as a blocker. A note is in the CRM and in her calendar invite for the call.',
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="saas-teams"
				action="Build a trial extension tool"
				lead="Ask your AI agent to give support a button to extend trials by two weeks. Kody keeps track of who used it. Need longer trials? Ask for a manager approval step."
				layout="cinema"
				backdrop={{
					src: '/images/for/saas-teams.webp',
					alt: 'A team’s lit workspace surrounded by a maze of dark service corridors.',
					position: '86% 50%',
				}}
			/>

			<ForSection
				title="“Give Osprey Point two more weeks.”"
				lead="Pick a request from support. Watch what changes on the account and what still needs someone’s approval."
			>
				<AdminPanel />
			</ForSection>

			<ForSection
				title="Six script tags your frontend lead would love to delete"
				lead="Each one came with a good reason and a free trial. Now they load on every page, fight your CSS and send your users’ clicks to six different companies."
			>
				<ScriptDiff />
			</ForSection>

			<ForSection
				tone="panel"
				title="They started leaving in week seven. You heard in week twelve."
				lead="Churn shows up in seats and exports long before it reaches Stripe. Say which habits mean an account is healthy, and hear about it when they stop."
			>
				<div css={churnCss}>
					<div
						role="img"
						aria-label="People active each week at one account. Twelve to fourteen for six weeks, then nine, eight, eight, five, four and three."
						css={barsCss}
					>
						{seats.map((count, index) => (
							<div
								key={index}
								css={barCss}
								data-quiet={index > 5 || undefined}
								style={
									{
										'--h': `${(count / 14) * 100}%`,
										'--delay': `${index * 0.06}s`,
										'--start': `${index * 2}%`,
										'--end': `${index * 2 + 55}%`,
									} as CSSProperties
								}
							>
								<span>{count}</span>
							</div>
						))}
					</div>
					<div css={churnNotesCss}>
						<div>
							<h3>Weeks 1 to 6</h3>
							<p>
								Around 13 people a week, a Friday export, nothing to say. So
								nobody hears anything.
							</p>
						</div>
						<div className="signal">
							<h3>Week 7, a Slack message to Mei</h3>
							<p>
								“Lou set up this account and hasn’t signed in since the 4th. His
								email bounces. Four of his teammates went quiet the same week.
								I’ve drafted a hello to Carla, who runs the Friday export.”
							</p>
						</div>
						<div>
							<h3>Week 12, the old way</h3>
							<p>
								A cancellation email, and an exit survey with “other” ticked.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection title="One merged pull request, four people waiting to hear">
				<div css={mergeCss}>
					<div css={commitCss}>
						<code>fix(export): use workspace time zone in CSV (#2214)</code>
						<p>
							You wrote that line at 4:40 on a Tuesday and moved on. Everyone
							else used to find out by accident, usually from a customer.
						</p>
					</div>
					<dl css={readersCss}>
						{readers.map((reader) => (
							<div key={reader.who}>
								<dt>{reader.who}</dt>
								<dd>{reader.text}</dd>
							</div>
						))}
					</dl>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="What the hallways cost before anyone opens your app"
				lead="Priced by monthly active users, subscribers, builders and churn volume. Your own versions live next to your code, know your accounts, and change in a pull request."
			>
				<ForLedger
					rows={[
						{
							name: 'Userpilot',
							price:
								'Starter: $299/mo billed annually, up to 2,000 monthly active users',
							job: 'Product tours, checklists, in-app messages',
							instead:
								'First-run steps that know the plan, the role and what they already imported, built from your own components.',
						},
						{
							name: 'Beamer',
							price: 'Pro: $99/month on yearly billing. NPS add-on: $99/month',
							job: 'Changelog, announcements, NPS',
							instead:
								'Release notes drafted from merged work, sent first to the accounts that asked for it.',
						},
						{
							name: 'Statuspage',
							price: 'Startup: $99/month, 1,000 subscribers',
							job: 'Incident updates and uptime history',
							instead:
								'A status page on your domain, updated from the incident channel, that writes only to affected accounts.',
						},
						{
							name: 'Churnkey',
							price:
								'Starter: $250 per month billed yearly, for under $5k/mo churn volume',
							job: 'Cancel flows and failed-payment recovery',
							instead:
								'A cancel page that has read the account’s history, and card reminders in your own voice.',
						},
						{
							name: 'Retool',
							price:
								'Business: $50/mo per builder and $15/mo per internal user, billed annually',
							job: 'Internal admin panels',
							instead:
								'The five screens support really opens, with your refund limits and a record of who did what.',
						},
					]}
					keep={['GitHub', 'Stripe', 'Slack', 'Your CRM', 'Your database']}
					keepNote="Code, subscriptions, conversations and customer records stay put. Kody reads from them and writes back, so MRR is still whatever Stripe says it is."
					sources={[
						{ label: 'Userpilot', href: 'https://userpilot.com/pricing/' },
						{ label: 'Beamer', href: 'https://www.getbeamer.com/pricing' },
						{
							label: 'Statuspage',
							href: 'https://www.atlassian.com/software/statuspage/pricing',
						},
						{ label: 'Churnkey', href: 'https://churnkey.co/pricing' },
						{ label: 'Retool', href: 'https://retool.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="saas-teams"
				title="Start with one support request"
				growth="Give your agent the next request support sends engineering. Build the controls into the screens you already use, with the same permissions and history for every change."
				prompt="Give support a tool to extend a trial by up to 14 days. Show the old and new dates, require a reason and log who approved it. Start with a test account."
				requirements="Ask which test environment and roles to use, how the 14-day cap applies across repeat requests and how to handle expired or paid accounts. Check permissions on each action. Record account, actor, reason, old and new expiry, approval and time."
				testCase="Show a permitted extension, a 15-day request, a repeated click and a user without access. Reject or route exceptions for review and prevent double extensions. Do not touch live accounts or billing."
			/>
		</ForPage>
	)
}

const grow = keyframes({ from: { transform: 'scaleY(0)' } })

const diffCss: CSSObject = {
	background: colors.surface,
	color: colors.text,
	paddingBottom: spacing.md,
	'& code': { fontFamily: typography.fontFamilyMono, fontSize: '.9rem' },
}
const diffFileCss: CSSObject = {
	padding: `${spacing.md} ${spacing.lg}`,
	fontWeight: 600,
	borderBottom: '1px solid var(--for-line)',
}
const diffPlainCss: CSSObject = {
	padding: `${spacing.md} ${spacing.lg}`,
	color: colors.textMuted,
	overflowWrap: 'anywhere',
}
const diffRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.35fr)',
	'& + &': { borderTop: '1px solid var(--color-surface)' },
	'& > del': {
		padding: `${spacing.md} ${spacing.lg}`,
		textDecoration: 'none',
		background: 'light-dark(oklch(0.93 0.035 20), oklch(0.32 0.06 20))',
		color: 'light-dark(oklch(0.42 0.14 22), oklch(0.88 0.06 20))',
		overflowWrap: 'anywhere',
	},
	'& > p': {
		padding: `${spacing.md} ${spacing.lg}`,
		borderBottom: '1px solid var(--for-line)',
	},
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > del': { paddingBlock: spacing.sm },
	},
}

const adminCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .85fr) minmax(0, 1.15fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const asksCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	justifyItems: 'start',
	'& > button': { textAlign: 'left', whiteSpace: 'normal' },
}
const logEntry = keyframes({ from: { opacity: 0.2, translate: '0 6px' } })
const accountCss: CSSObject = {
	borderRadius: '1rem',
	overflow: 'hidden',
	border: '1px solid var(--for-line)',
	background: colors.surface,
	boxShadow: '0 1px 2px rgb(0 0 0 / .1), 0 18px 40px -26px rgb(0 0 0 / .5)',
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '7rem minmax(0, 1fr)',
		gap: spacing.md,
		padding: `${spacing.md} ${spacing.lg}`,
		borderTop: '1px solid var(--for-line)',
		transition: 'background .3s ease',
	},
	'& dl > div[data-changed]': {
		background: 'light-dark(oklch(0.95 0.055 90), oklch(0.32 0.05 85))',
	},
	'& dt': { color: colors.textMuted },
	'& s': { marginRight: spacing.sm, color: colors.textMuted },
	'& b': { fontWeight: 650 },
	'@media (max-width: 480px)': {
		'& dl > div': { gridTemplateColumns: 'minmax(0, 1fr)', gap: 0 },
	},
}
const accountHeadCss: CSSObject = {
	padding: spacing.lg,
	'& h3': { fontSize: '1.4rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
}
const logCss: CSSObject = {
	animation: `${logEntry} .4s ease-out backwards`,
	padding: spacing.lg,
	minHeight: '7.5rem',
	boxSizing: 'border-box',
	borderTop: '1px solid var(--for-line)',
}

const churnCss: CSSObject = { display: 'grid', gap: spacing.lg }
const churnGap = 'clamp(3px, .8vw, 10px)'
const barsCss: CSSObject = {
	'@supports (animation-timeline: view())': { viewTimelineName: '--seats' },
	display: 'grid',
	gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
	gap: churnGap,
	alignItems: 'end',
	height: 'clamp(11rem, 24vw, 17rem)',
	borderBottom: '2px solid var(--color-text)',
}
const barCss: CSSObject = {
	height: 'var(--h)',
	display: 'grid',
	justifyItems: 'center',
	alignItems: 'start',
	paddingTop: spacing.sm,
	boxSizing: 'border-box',
	background: 'light-dark(oklch(0.8 0.035 240), oklch(0.42 0.04 243))',
	color: colors.text,
	fontWeight: 650,
	fontVariantNumeric: 'tabular-nums',
	lineHeight: 1,
	transformOrigin: '50% 100%',
	animation: `${grow} .5s cubic-bezier(.2, .8, .3, 1) var(--delay) backwards`,
	'@supports (animation-timeline: view())': {
		animation: `${grow} linear both`,
		animationTimeline: '--seats',
		animationRange: 'entry var(--start) entry var(--end)',
	},
	'&[data-quiet]': { background: lamp, color: roomInk },
}
/** Columns line up with the weeks above them. */
const churnNotesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
	columnGap: churnGap,
	rowGap: spacing.lg,
	'& > div': {
		display: 'grid',
		alignContent: 'start',
		gap: spacing.sm,
		gridColumn: 'span 3',
	},
	'& > div:first-of-type': { gridColumn: '1 / span 4' },
	'& > .signal': { gridColumn: '7 / span 4' },
	'& > div:last-of-type': { gridColumn: '11 / span 2' },
	'& h3': { fontSize: '1.15rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
	'& .signal p': { color: colors.text, fontSize: '1.08rem' },
	'@media (max-width: 860px)': {
		'& > div, & > div:first-of-type, & > .signal, & > div:last-of-type': {
			gridColumn: '1 / -1',
		},
	},
}

const mergeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const commitCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& code': {
		fontFamily: typography.fontFamilyMono,
		fontSize: 'clamp(1.2rem, 2.2vw, 1.6rem)',
		lineHeight: 1.35,
		color: 'var(--for-accent)',
		overflowWrap: 'anywhere',
	},
	'& p': { color: colors.textMuted, maxWidth: '28rem' },
}
const readersCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& > div': { display: 'grid', gap: spacing.xs },
	'& dt': { color: 'var(--for-accent)', fontWeight: 600 },
	'& dd': { fontSize: '1.15rem', lineHeight: 1.5 },
}
