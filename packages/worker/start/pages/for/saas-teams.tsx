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

const palette: ForPalette = {
	accent: ['oklch(0.44 0.1 240)', 'oklch(0.86 0.11 88)'],
	paper: ['oklch(0.975 0.006 235)', 'oklch(0.205 0.022 245)'],
	panel: ['oklch(0.935 0.014 235)', 'oklch(0.25 0.026 245)'],
}

/** The plan keeps its own colors in both themes: dim halls, one lit room. */
const wall = 'oklch(0.17 0.025 245)'
const hall = 'oklch(0.37 0.038 243)'
const hallInk = 'oklch(0.95 0.012 235)'
const lamp = 'oklch(0.88 0.11 85)'
const roomInk = 'oklch(0.26 0.03 60)'

type Corridor = {
	area: string
	label: string
	/** Which wall the door toward the room is in, and how far along it. */
	door: 'top' | 'right' | 'bottom' | 'left'
	at: string
	/** What is lying around in there, drawn from above. */
	prop: ReactNode
}

/** Eleven corridors, wound around the product in two rings. */
const corridors: ReadonlyArray<Corridor> = [
	{
		area: 'a',
		label: 'Admin panel',
		door: 'bottom',
		at: '58%',
		prop: (
			<svg viewBox="0 0 66 18">
				<path d="M2 9H64" />
				{[8, 24, 40, 56].map((x) => (
					<g key={x}>
						<circle cx={x} cy="6" r="3" />
						<path d={`M${x} 9V17M${x} 14H${x + 3}`} />
					</g>
				))}
			</svg>
		),
	},
	{
		area: 'b',
		label: 'Changelog',
		door: 'bottom',
		at: '30%',
		prop: (
			<svg viewBox="0 0 44 18">
				<path d="M4 3H22V17H4ZM8 7H18M8 11H15" />
				<path d="M28 5 42 2V14L28 17Z" />
			</svg>
		),
	},
	{
		area: 'd',
		label: 'Onboarding emails',
		door: 'left',
		at: '72%',
		prop: (
			<svg viewBox="0 0 96 18">
				{[2, 36, 70].map((x) => (
					<path
						key={x}
						d={`M${x} 3H${x + 23}V16H${x}ZL${x + 11.5} 11 ${x + 23} 3`}
					/>
				))}
			</svg>
		),
	},
	{
		area: 'e',
		label: 'Status page',
		door: 'top',
		at: '34%',
		prop: (
			<svg viewBox="0 0 60 18">
				{[4, 11, 18, 25, 32, 39, 46, 53].map((x) => (
					<path key={x} d={x === 39 ? `M${x} 11V16` : `M${x} 3V16`} />
				))}
			</svg>
		),
	},
	{
		area: 'c',
		label: 'Failed payments',
		door: 'top',
		at: '66%',
		prop: (
			<svg viewBox="0 0 34 18">
				<path d="M3 3H31V16H3ZM3 7H31M7 12H14" />
			</svg>
		),
	},
	{
		area: 'f',
		label: 'Feature requests',
		door: 'right',
		at: '34%',
		prop: (
			<svg viewBox="0 0 74 18">
				<path d="M2 3H16V16H2ZM22 5H36V18H22ZM42 2H56V15H42ZM60 4H73V17H60Z" />
			</svg>
		),
	},
	{
		area: 'g',
		label: 'Usage reports',
		door: 'bottom',
		at: '68%',
		prop: (
			<svg viewBox="0 0 48 18">
				<path d="M2 17H46M7 17V11M16 17V7M25 17V9M34 17V3M43 17V6" />
			</svg>
		),
	},
	{
		area: 'h',
		label: 'Trial extensions',
		door: 'left',
		at: '34%',
		prop: (
			<svg viewBox="0 0 34 18">
				<path d="M5 3H29V17H5ZM5 7H29M11 1V5M23 1V5M12 12H22" />
			</svg>
		),
	},
	{
		area: 'j',
		label: 'Churn alerts',
		door: 'top',
		at: '56%',
		prop: (
			<svg viewBox="0 0 46 18">
				<path d="M2 4 12 6 20 5 28 11 36 12 44 16" />
			</svg>
		),
	},
	{
		area: 'i',
		label: 'NPS',
		door: 'top',
		at: '56%',
		prop: null,
	},
	{
		area: 'k',
		label: 'Cancel flow',
		door: 'right',
		at: '60%',
		prop: (
			<svg viewBox="0 0 40 18">
				<path d="M4 2V17M4 2H20V17M10 9H36M30 4 36 9 30 14" />
			</svg>
		),
	},
]

function HousePlan() {
	return (
		<figure css={figureCss}>
			<div
				css={planCss}
				role="img"
				aria-label={`A floor plan. One bright room, the product, has a team working at a table. Eleven dim service corridors wind around it: ${corridors.map((corridor) => corridor.label).join(', ')}.`}
			>
				{corridors.map((corridor, index) => {
					const upright = ['d', 'f', 'h', 'k'].includes(corridor.area)
					return (
						<div
							key={corridor.area}
							css={[corridorCss, upright ? uprightCss : undefined]}
							style={
								{
									gridArea: corridor.area,
									'--at': corridor.at,
									'--delay': `${0.35 + index * 0.16}s`,
								} as CSSProperties
							}
						>
							<span css={lightCss} data-door={corridor.door} />
							<span css={doorCss} data-door={corridor.door} />
							<span>{corridor.label}</span>
							{corridor.prop}
						</div>
					)
				})}
				<div css={roomCss}>
					<p>
						<strong>Your product</strong>
						The room customers pay for
					</p>
					<TeamTable />
				</div>
			</div>
			<figcaption css={captionCss}>
				Eleven vendors around one product. Six of them load a script on every
				page.
			</figcaption>
		</figure>
	)
}

/** The product team at work, seen from above. */
function TeamTable() {
	return (
		<svg viewBox="0 0 260 210" css={tableCss}>
			<rect x="8" y="14" width="244" height="188" rx="6" className="rug" />
			<rect x="16" y="22" width="228" height="172" rx="3" className="weave" />
			{(
				[
					[88, 40, 0, 'oklch(0.55 0.12 240)', 'oklch(0.32 0.05 50)'],
					[176, 40, 0, 'oklch(0.62 0.13 35)', 'oklch(0.24 0.02 60)'],
					[132, 172, 180, 'oklch(0.52 0.1 160)', 'oklch(0.55 0.1 60)'],
				] as const
			).map(([x, y, turn, shirt, hair]) => (
				<g key={x} transform={`translate(${x} ${y}) rotate(${turn})`}>
					<rect
						x="-19"
						y="-15"
						width="38"
						height="30"
						rx="9"
						className="chair"
					/>
					<path
						d="M-20 4C-20-9 20-9 20 4L17 24C16 28 10 28 10 24L9 12H-9L-10 24C-10 28-16 28-17 24Z"
						fill={shirt}
					/>
					<circle r="10" cy="-1" fill={hair} />
				</g>
			))}
			<rect x="44" y="68" width="172" height="76" rx="8" className="shade" />
			<rect x="44" y="64" width="172" height="76" rx="8" className="wood" />
			<path d="M54 82H206M54 102H206M54 122H206" className="grain" />
			{(
				[
					[88, 80, 0],
					[176, 80, 0],
					[132, 124, 180],
				] as const
			).map(([x, y, turn]) => (
				<g key={x} transform={`translate(${x} ${y}) rotate(${turn})`}>
					<rect
						x="-17"
						y="-11"
						width="34"
						height="15"
						rx="2"
						className="keys"
					/>
					<path
						d="M-13-7H13M-13-4H13M-6-1H6"
						stroke={wall}
						strokeOpacity=".45"
						strokeWidth="1.6"
						strokeDasharray="2.5 1"
					/>
					<path d="M-17 5H17L19 13H-19Z" className="screen" />
				</g>
			))}
			<g transform="translate(70 122)">
				<circle cx="-7" r="3" fill="none" stroke="white" strokeWidth="2" />
				<circle r="7" className="mug" />
				<circle r="4.5" className="coffee" />
			</g>
			<path d="M176 112 194 108 198 126 180 130Z" className="sheet" />
			<path
				d="M180 116l11-2m-10 5 11-2m-10 5 5-1"
				stroke={hall}
				strokeWidth="1"
			/>
			<path
				d="M163 109l6 13"
				stroke={wall}
				strokeWidth="2"
				strokeLinecap="round"
			/>
			<g transform="translate(226 176)">
				<circle r="12" className="pot" />
				<path
					d="M0 0C-16-6-20-16-14-22-4-18 0-10 0 0ZM0 0C8-16 18-18 23-12 18-2 8 2 0 0ZM0 0C14 4 16 14 10 20 0 16-2 8 0 0ZM0 0C-10 12-20 10-22 4-16-4-6-4 0 0Z"
					className="leaf"
				/>
			</g>
		</svg>
	)
}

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
				<p css={logCss}>{request.log}</p>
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
				lead="A customer needs another week on their trial. Does that really take an engineer? Have your agent build the controls support needs on Kody, with your limits and an audit trail."
				visual={<HousePlan />}
			/>

			<ForSection
				tone="panel"
				title="Six script tags your frontend lead would love to delete"
				lead="Each one came with a good reason and a free trial. Now they load on every page, fight your CSS and send your users’ clicks to six different companies."
			>
				<ScriptDiff />
			</ForSection>

			<ForSection
				title="“Can someone in engineering extend their trial?”"
				lead="Support shouldn’t need a developer with production access to change a date. Give them a small admin screen that takes the request in the words they’d have posted in Slack, and follows your rules about who can do what."
			>
				<AdminPanel />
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
				title="Start with the request support sends most"
				prompt="I work on a B2B SaaS product. Code is in GitHub, billing is in Stripe, and support asks engineering for the same account changes all week in Slack. Build a small admin page where support can look up a customer, extend a trial and request a refund. Log who did it, cap extensions at 30 days, and send me any refund over $200 to approve."
			/>
		</ForPage>
	)
}

const lightUp = keyframes({ from: { opacity: 0 } })
const swing = keyframes({ from: { scale: 'var(--closed)' } })
const grow = keyframes({ from: { transform: 'scaleY(0)' } })

const figureCss: CSSObject = { display: 'grid', gap: spacing.md }
const captionCss: CSSObject = {
	fontSize: '.95rem',
	color: colors.textMuted,
	textWrap: 'pretty',
}
const planCss: CSSObject = {
	'--wall': '6px',
	'--hall': '46px',
	display: 'grid',
	gridTemplateColumns:
		'var(--hall) var(--hall) minmax(0, 1fr) minmax(0, 1.25fr) var(--hall) var(--hall)',
	gridTemplateRows:
		'var(--hall) var(--hall) minmax(0, 1fr) minmax(0, 1fr) var(--hall) var(--hall)',
	gridTemplateAreas: `
		"a a a b b d"
		"f g g g h d"
		"f k p p h d"
		"f k p p h d"
		"f k i j j d"
		"c c c e e e"`,
	gap: 'var(--wall)',
	padding: spacing.sm,
	height: 'clamp(30rem, 48vw, 37rem)',
	background: wall,
	boxShadow:
		'0 2px 0 oklch(.48 .025 230), 0 7px 0 oklch(.22 .032 230), 0 26px 35px -18px rgb(0 0 0 / .45)',
	'@media (max-width: 560px)': {
		'--wall': '5px',
		'--hall': '34px',
		padding: spacing.xs,
		height: '29rem',
	},
}
const corridorCss: CSSObject = {
	position: 'relative',
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.sm,
	padding: `0 ${spacing.md}`,
	minWidth: 0,
	background: hall,
	boxShadow: 'inset 3px 4px 7px rgb(0 0 0 / .27)',
	color: hallInk,
	fontSize: '.92rem',
	fontWeight: 550,
	lineHeight: 1,
	whiteSpace: 'nowrap',
	'& > span:not([data-door])': { position: 'relative' },
	'& > svg': {
		position: 'relative',
		height: 18,
		flex: 'none',
		fill: 'none',
		stroke: lamp,
		strokeWidth: 1.5,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
		opacity: 0.85,
	},
	'@media (max-width: 560px)': {
		fontSize: '.82rem',
		padding: `0 ${spacing.sm}`,
		'& > svg': { display: 'none' },
	},
}
const uprightCss: CSSObject = {
	writingMode: 'vertical-rl',
	padding: `${spacing.md} 0`,
	'& > svg': {
		position: 'absolute',
		right: 'calc(50% + 9px)',
		bottom: 16,
		transformOrigin: '100% 100%',
		transform: 'rotate(90deg)',
	},
	'@media (max-width: 560px)': { padding: `${spacing.md} 0` },
}
/** Lamplight pooling on the floor by each door. */
const lightCss: CSSObject = {
	position: 'absolute',
	inset: 0,
	animation: `${lightUp} .7s ease-out var(--delay) backwards`,
	'--glow': 'oklch(0.82 0.1 80 / .42), transparent',
	'&[data-door="bottom"]': {
		background:
			'radial-gradient(ellipse 5rem 3.2rem at var(--at) 100%, var(--glow))',
	},
	'&[data-door="top"]': {
		background:
			'radial-gradient(ellipse 5rem 3.2rem at var(--at) 0, var(--glow))',
	},
	'&[data-door="left"]': {
		background:
			'radial-gradient(ellipse 3.2rem 5rem at 0 var(--at), var(--glow))',
	},
	'&[data-door="right"]': {
		background:
			'radial-gradient(ellipse 3.2rem 5rem at 100% var(--at), var(--glow))',
	},
}
/** An opening in the wall, light showing through it. */
const doorCss: CSSObject = {
	position: 'absolute',
	background: lamp,
	animation: `${swing} .42s cubic-bezier(.2,.8,.3,1) var(--delay) backwards`,
	boxShadow: '0 0 9px oklch(0.86 0.12 80 / .52)',
	'--closed': '1 0',
	'&[data-door="top"], &[data-door="bottom"]': {
		'--closed': '0 1',
		left: 'var(--at)',
		width: 28,
		height: 'var(--wall)',
		transform: 'translateX(-50%)',
	},
	'&[data-door="top"]': { bottom: '100%' },
	'&[data-door="bottom"]': { top: '100%' },
	'&[data-door="left"], &[data-door="right"]': {
		top: 'var(--at)',
		height: 28,
		width: 'var(--wall)',
		transform: 'translateY(-50%)',
	},
	'&[data-door="left"]': { right: '100%' },
	'&[data-door="right"]': { left: '100%' },
}
const roomCss: CSSObject = {
	gridArea: 'p',
	display: 'grid',
	gridTemplateRows: 'auto minmax(0, 1fr)',
	gap: spacing.md,
	padding: `clamp(${spacing.md}, 2vw, ${spacing.lg})`,
	minWidth: 0,
	color: roomInk,
	boxShadow: 'inset 4px 8px 14px oklch(.4 .08 60 / .24)',
	background:
		'repeating-linear-gradient(90deg, transparent 0 15px, rgb(95 51 10 / .055) 15px 16px), radial-gradient(circle at 50% 58%, oklch(0.985 0.035 92), oklch(0.91 0.075 86))',
	'& strong': {
		display: 'block',
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.35rem, 2.4vw, 1.9rem)',
		lineHeight: 1.1,
		letterSpacing: '-0.02em',
	},
	'& p': { fontSize: '.95rem', lineHeight: 1.35 },
}
const tableCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: '100%',
	minHeight: 0,
	'& .rug': { fill: 'oklch(0.72 0.075 235)' },
	'& .weave': {
		fill: 'none',
		stroke: 'oklch(0.9 0.03 235)',
		strokeWidth: 2,
		strokeDasharray: '6 4',
	},
	'& .chair': { fill: 'oklch(0.36 0.03 245)' },
	'& .shade': { fill: 'oklch(0.25 0.04 245 / .35)' },
	'& .wood': { fill: 'oklch(0.76 0.08 68)' },
	'& .grain': { stroke: 'oklch(0.7 0.08 65)', strokeWidth: 1.5 },
	'& .keys': { fill: 'oklch(0.88 0.008 240)' },
	'& .screen': { fill: 'oklch(0.3 0.03 245)' },
	'& .mug': { fill: 'oklch(0.97 0.01 90)' },
	'& .coffee': { fill: 'oklch(0.35 0.05 50)' },
	'& .sheet': { fill: 'oklch(0.98 0.01 90)' },
	'& .pot': { fill: 'oklch(0.55 0.08 40)' },
	'& .leaf': { fill: 'oklch(0.55 0.11 150)' },
}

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
const accountCss: CSSObject = {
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
	padding: spacing.lg,
	minHeight: '7.5rem',
	boxSizing: 'border-box',
	borderTop: '1px solid var(--for-line)',
}

const churnCss: CSSObject = { display: 'grid', gap: spacing.lg }
const churnGap = 'clamp(3px, .8vw, 10px)'
const barsCss: CSSObject = {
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
