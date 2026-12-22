/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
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
const enamel = 'oklch(0.4 0.065 190)'
const enamelDeep = 'oklch(0.29 0.045 192)'
const ink = 'oklch(0.24 0.025 200)'
const card = 'oklch(0.975 0.014 95)'
const metals = {
	brass: ['oklch(0.8 0.115 88)', 'oklch(0.55 0.09 78)'],
	steel: ['oklch(0.83 0.012 220)', 'oklch(0.5 0.018 225)'],
	bronze: ['oklch(0.66 0.085 62)', 'oklch(0.42 0.06 55)'],
} as const
type Metal = keyof typeof metals

type HungKey = {
	metal: Metal
	bow: 'round' | 'hex' | 'square'
	/** Bit depths along the blade, bow end first. */
	bits: ReadonlyArray<number>
	angle: number
}

const hooks: ReadonlyArray<{
	client: string
	tag: string
	tagAngle: number
	keys: ReadonlyArray<HungKey>
}> = [
	{
		client: 'Pell & Sons',
		tag: 'oklch(0.62 0.19 28)',
		tagAngle: 42,
		keys: [
			{ metal: 'steel', bow: 'hex', bits: [4, 8, 3, 7], angle: -24 },
			{ metal: 'brass', bow: 'round', bits: [7, 3, 8, 5], angle: 6 },
		],
	},
	{
		client: 'Tilda Goods',
		tag: 'oklch(0.8 0.15 88)',
		tagAngle: -46,
		keys: [
			{ metal: 'bronze', bow: 'square', bits: [3, 6, 8], angle: 34 },
			{ metal: 'steel', bow: 'round', bits: [8, 4, 6, 3], angle: 12 },
			{ metal: 'brass', bow: 'hex', bits: [5, 8, 4, 7], angle: -13 },
		],
	},
	{
		client: 'Olmo Foods',
		tag: 'oklch(0.63 0.13 245)',
		tagAngle: 36,
		keys: [
			{ metal: 'brass', bow: 'square', bits: [6, 3, 7, 4], angle: -16 },
			{ metal: 'steel', bow: 'round', bits: [3, 7, 5], angle: 8 },
		],
	},
	{
		client: 'Castle Rentals',
		tag: 'oklch(0.68 0.14 150)',
		tagAngle: -38,
		keys: [
			{ metal: 'steel', bow: 'square', bits: [7, 4, 8, 3], angle: 24 },
			{ metal: 'bronze', bow: 'round', bits: [4, 7, 3, 8], angle: -4 },
		],
	},
	{
		client: 'Fern Clinic',
		tag: 'oklch(0.7 0.13 330)',
		tagAngle: 48,
		keys: [
			{ metal: 'brass', bow: 'round', bits: [8, 5, 3, 6], angle: -30 },
			{ metal: 'bronze', bow: 'hex', bits: [3, 8, 6], angle: 20 },
			{ metal: 'steel', bow: 'hex', bits: [6, 4, 8, 5], angle: -5 },
		],
	},
]

const blanks = ['Order sync', 'Uptime watch', 'Month-end letter'] as const

const ring = { x: 80, y: 40, r: 23 }

function bladePath(bits: ReadonlyArray<number>) {
	const step = 44 / bits.length
	const teeth = bits
		.map((depth, i) => {
			const y = 36 + i * step
			return `L6 ${y}L${6 - depth} ${y + step * 0.35}V${y + step * 0.65}L6 ${y + step}`
		})
		.join('')
	return `M-6 26H6${teeth}L0 88L-6 82Z`
}

function HangingKey(props: { hung: HungKey }) {
	const { metal, bow, bits, angle } = props.hung
	const [fill, edge] = metals[metal]
	const rad = (angle * Math.PI) / 180
	const x = (ring.x - Math.sin(rad) * ring.r).toFixed(2)
	const y = (ring.y + Math.cos(rad) * ring.r).toFixed(2)
	const paint = { fill, stroke: edge, strokeWidth: 1.6 }
	return (
		<g transform={`translate(${x} ${y}) rotate(${angle}) scale(.98)`}>
			<path d={bladePath(bits)} {...paint} strokeLinejoin="round" />
			<path d="M-2 32V78" stroke={edge} strokeWidth="1.4" opacity=".7" />
			{bow === 'round' ? <circle cy="13" r="17" {...paint} /> : null}
			{bow === 'hex' ? (
				<path d="M-9 -4H9L18 13L9 30H-9L-18 13Z" {...paint} />
			) : null}
			{bow === 'square' ? (
				<rect x="-15" y="-4" width="30" height="33" rx="6" {...paint} />
			) : null}
			<circle r="4.4" cy="3" fill={enamelDeep} />
		</g>
	)
}

function KeyRing(props: { hook: (typeof hooks)[number]; index: number }) {
	const { hook } = props
	const rad = (hook.tagAngle * Math.PI) / 180
	const x = ring.x - Math.sin(rad) * ring.r
	const y = ring.y + Math.cos(rad) * ring.r
	return (
		<svg viewBox="0 0 160 166" aria-hidden="true" css={ringSvgCss}>
			<g css={swingCss} style={{ animationDelay: `${props.index * 0.11}s` }}>
				<circle
					cx={ring.x}
					cy={ring.y}
					r={ring.r}
					fill="none"
					stroke="oklch(0.45 0.015 220)"
					strokeWidth="4"
				/>
				<g
					transform={`translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${hook.tagAngle})`}
				>
					<rect x="-14" y="-6" width="28" height="56" rx="7" fill={hook.tag} />
					<rect x="-9" y="13" width="18" height="29" rx="2" fill={card} />
					<path
						d="M-5 20H5M-5 26H5M-5 32H1"
						stroke={ink}
						strokeWidth="1.8"
						opacity=".6"
					/>
					<circle r="4" cy="3" fill={enamelDeep} />
				</g>
				{hook.keys.map((hung) => (
					<HangingKey key={hung.angle} hung={hung} />
				))}
				<path
					d={`M${ring.x - 12} ${ring.y + 19.6}A${ring.r} ${ring.r} 0 0 0 ${ring.x + 12} ${ring.y + 19.6}`}
					fill="none"
					stroke="oklch(0.6 0.015 220)"
					strokeWidth="4"
				/>
			</g>
			<HookPeg />
		</svg>
	)
}

function HookPeg() {
	return (
		<g>
			<circle cx="80" cy="7" r="6" fill="oklch(0.55 0.02 220)" />
			<path
				d="M80 7V19Q80 26 88 22"
				fill="none"
				stroke="oklch(0.55 0.02 220)"
				strokeWidth="5"
				strokeLinecap="round"
			/>
		</g>
	)
}

function KeyCabinet() {
	return (
		<figure css={cabinetCss}>
			<div css={cabinetBackCss}>
				<ul css={hooksCss}>
					{hooks.map((hook, index) => (
						<li key={hook.client}>
							<p css={plateCss}>{hook.client}</p>
							<KeyRing hook={hook} index={index} />
						</li>
					))}
					<li>
						<p css={plateCss}>Harbor Rowing</p>
						<svg viewBox="0 0 160 40" aria-hidden="true" css={ringSvgCss}>
							<HookPeg />
							<path
								d="M80 25L60 40M84 25L104 40"
								stroke="oklch(0.5 0.03 90)"
								strokeWidth="1.6"
							/>
						</svg>
						<p css={slipCss}>Handed over 12 June. Signed, Solveig</p>
					</li>
				</ul>
				<div css={shelfCss}>
					<p css={shelfTitleCss}>Your blanks</p>
					<ul css={blanksCss}>
						{blanks.map((name) => (
							<li key={name}>
								<svg viewBox="0 0 150 46" aria-hidden="true">
									<path
										d="M44 14H138L147 23L138 32H44Z"
										fill={metals.brass[0]}
										stroke={metals.brass[1]}
										strokeWidth="1.6"
									/>
									<path
										d="M50 25H134"
										stroke={metals.brass[1]}
										strokeWidth="2"
										opacity=".7"
									/>
									<circle
										cx="26"
										cy="23"
										r="21"
										fill={metals.brass[0]}
										stroke={metals.brass[1]}
										strokeWidth="1.6"
									/>
									<circle cx="14" cy="23" r="5" fill={enamelDeep} />
								</svg>
								<span>{name}</span>
							</li>
						))}
					</ul>
				</div>
			</div>
		</figure>
	)
}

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
			<path
				d="M176 44H957L998 95L957 146H176Z"
				fill={metals.brass[0]}
				stroke="none"
			/>
			<path d="M196 118H948" stroke={metals.brass[1]} strokeWidth="7" />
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
			<rect
				x="160"
				y="32"
				width="30"
				height="126"
				rx="5"
				fill={metals.brass[1]}
			/>
			<circle cx="92" cy="95" r="88" fill={metals.brass[0]} />
			<circle
				cx="92"
				cy="95"
				r="72"
				fill="none"
				stroke={metals.brass[1]}
				strokeWidth="4"
			/>
			<circle cx="46" cy="95" r="15" className="hole" />
			<path
				d="M84 70H132M84 88H132M84 106H118"
				stroke={metals.brass[1]}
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
				slug="software-agencies"
				action="Set up your first client"
				lead="Sign a client and they get their own hook, with their logins, their automations and a record of everything that ran. Tell your agent what the job needs and Kody keeps it running. What you’d want again goes on the shelf, ready to cut for the next one."
				visual={<KeyCabinet />}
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
				title="Hang up the first set of keys"
				prompt="I run a small software agency. Set up a separate home for one client, starting with their Stripe and Shopify access, so only the people on that project can use it. Then look at the order sync we built for them, pull out everything that isn’t specific to them, and save that as our starting point for the next client. Show me what you’d keep and what you’d strip before you change anything."
			/>
		</ForPage>
	)
}

const swing = keyframes({
	'0%': { transform: 'rotate(13deg)' },
	'30%': { transform: 'rotate(-8deg)' },
	'55%': { transform: 'rotate(4.5deg)' },
	'78%': { transform: 'rotate(-2deg)' },
	'100%': { transform: 'rotate(0deg)' },
})
const swingCss: CSSObject = {
	transformOrigin: '80px 20px',
	animation: `${swing} 2.4s ease-in-out backwards`,
}
const ringSvgCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '11rem',
	marginInline: 'auto',
	overflow: 'visible',
}
const cabinetCss: CSSObject = {
	position: 'relative',
	marginRight: `clamp(${spacing.md}, 4vw, ${spacing['2xl']})`,
	padding: `clamp(${spacing.sm}, 1.6vw, ${spacing.md})`,
	borderRadius: '.6rem 0 0 .6rem',
	background: enamel,
	boxShadow: `inset 0 0 0 2px ${enamelDeep}, 0 28px 50px -30px rgb(0 0 0 / .55)`,
	color: ink,
	// The door, swung open toward you.
	'&::before': {
		content: '""',
		position: 'absolute',
		insetBlock: '-.9rem',
		left: '100%',
		width: `clamp(${spacing.md}, 4vw, ${spacing['2xl']})`,
		background: `linear-gradient(90deg, ${enamelDeep}, oklch(0.47 0.07 190))`,
		clipPath: 'polygon(0 .9rem, 100% 0, 100% 100%, 0 calc(100% - .9rem))',
	},
	'&::after': {
		content: '""',
		position: 'absolute',
		left: 'calc(100% + clamp(.45rem, 2.4vw, 1.7rem))',
		top: '48%',
		width: '.42rem',
		height: '1.5rem',
		borderRadius: '50%',
		background: metals.brass[0],
	},
}
const cabinetBackCss: CSSObject = {
	background: 'oklch(0.87 0.03 180)',
	boxShadow: 'inset 0 10px 18px -8px rgb(0 0 0 / .45)',
	borderRadius: '.2rem',
}
const hooksCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	gap: `${spacing.lg} clamp(${spacing.sm}, 2vw, ${spacing.lg})`,
	padding: `${spacing.lg} clamp(${spacing.sm}, 2vw, ${spacing.lg}) ${spacing.md}`,
}
const plateCss: CSSObject = {
	display: 'grid',
	placeItems: 'center',
	minHeight: '2.4rem',
	marginBottom: spacing.sm,
	paddingInline: spacing.xs,
	background: card,
	border: `2px solid ${metals.brass[1]}`,
	borderRadius: '.2rem',
	fontSize: 'clamp(.82rem, 1.2vw, .95rem)',
	fontWeight: 650,
	lineHeight: 1.1,
	textAlign: 'center',
}
const slipCss: CSSObject = {
	width: 'min(8.5rem, 100%)',
	marginInline: 'auto',
	padding: spacing.sm,
	boxSizing: 'border-box',
	background: card,
	boxShadow: '0 4px 8px -4px rgb(0 0 0 / .4)',
	fontSize: '.84rem',
	lineHeight: 1.3,
	rotate: '-3deg',
}
const shelfCss: CSSObject = {
	padding: `${spacing.md} clamp(${spacing.sm}, 2vw, ${spacing.lg}) ${spacing.lg}`,
	borderTop: `.6rem solid ${enamel}`,
	background: 'oklch(0.81 0.035 182)',
}
const shelfTitleCss: CSSObject = {
	marginBottom: spacing.sm,
	fontSize: '.95rem',
	fontWeight: 650,
}
const blanksCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	gap: `clamp(${spacing.sm}, 2vw, ${spacing.lg})`,
	fontSize: '.88rem',
	lineHeight: 1.25,
	'& li': { display: 'grid', gap: spacing.xs, alignContent: 'start' },
	'& svg': { display: 'block', width: '100%', maxWidth: '9rem' },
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
		background: metals.brass[0],
		'& p': { color: ink },
	},
}
