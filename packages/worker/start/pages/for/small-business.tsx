/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
import { publicAsset } from '../../public-assets.ts'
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
	accent: ['oklch(0.42 0.09 242)', 'oklch(0.85 0.12 80)'],
	paper: ['oklch(0.98 0.007 235)', 'oklch(0.195 0.026 255)'],
	panel: ['oklch(0.935 0.02 232)', 'oklch(0.245 0.034 255)'],
}

const ink = 'oklch(0.27 0.035 50)'

type Shop = {
	key: string
	sign: string
	trade: string
	rule: string
	reply: string
	quietly: ReadonlyArray<string>
}

const shops: ReadonlyArray<Shop> = [
	{
		key: 'framer',
		sign: 'Pell Framing',
		trade: 'The framer',
		rule: 'No prices over the phone. Bring it in.',
		reply:
			'We’d love to see it. We only price with the piece on the table, because the glass and the mat change everything. Thursday after two is quiet. Shall I keep you fifteen minutes?',
		quietly: [
			'No number was given, because you never give one',
			'Checked the molding on the shelf before saying anything about Saturday',
			'Thursday at 2:15 is penciled into your calendar',
		],
	},
	{
		key: 'baker',
		sign: 'Tully’s Bread',
		trade: 'The baker',
		rule: 'One rye stays behind the counter for Mr. Okafor until noon.',
		reply:
			'$7 a loaf, and Saturday’s fine as long as you tell me by Thursday at eight. I mix on Friday, and once it’s mixed it’s mixed.',
		quietly: [
			'Two loaves went onto Friday’s mix sheet',
			'Mr. Okafor’s rye still isn’t for sale',
			'No deposit asked for, because you’ve never wanted one for bread',
		],
	},
	{
		key: 'cobbler',
		sign: 'Heel & Welt',
		trade: 'The cobbler',
		rule: 'If we can’t save them, you don’t pay for the bad news.',
		reply:
			'New heels are $28. Saturday’s full and Tuesday isn’t. If they’re for a wedding or an interview, say so and I’ll stay late.',
		quietly: [
			'Counted the pairs already promised for Saturday',
			'“Wedding” or “interview” in the answer rings your phone',
			'A photo of the soles is attached to the ticket',
		],
	},
	{
		key: 'bikes',
		sign: 'Spoke Lane',
		trade: 'The bike shop',
		rule: 'Kids’ bikes go to the front of the line.',
		reply:
			'A tune-up is $65. If it’s a kid’s bike, yes, it’ll be ready Friday after school. If it’s yours, the first free stand is Tuesday.',
		quietly: [
			'Asked whose bike it is before offering a day',
			'Moved one grown-up’s tune-up to make room, and that grown-up already said fine',
			'Brake pads for a 20-inch wheel are on your next order',
		],
	},
	{
		key: 'upholsterer',
		sign: 'Marsh & Webb',
		trade: 'The upholsterer',
		rule: 'Bring your own fabric. Bring one yard more than you think.',
		reply:
			'I won’t make Saturday, and I’d rather say so now. Dining seats are about $90 each and I’m three weeks out. Send me a photo of the underside and I’ll firm that up.',
		quietly: [
			'Counted the jobs on your bench to get to three weeks',
			'Worked out the yardage and added your spare yard',
			'The photo lands next to the quote when it comes',
		],
	},
	{
		key: 'florist',
		sign: 'Fern & Daughter',
		trade: 'The florist',
		rule: 'You pick the colors. We pick the flowers.',
		reply:
			'From $55, and yes. Tell me the colors and who it’s for. I choose the stems on Saturday morning from whatever came in looking best.',
		quietly: [
			'Nobody was promised peonies',
			'The colors and the name are on Saturday’s sheet by the sink',
			'If the card says sorry for your loss, it skips the birthday reminders',
		],
	},
]

// Each shop occupies one sixth of the same continuous street scene.
function Shopfront(props: { index: number; label?: string }) {
	return (
		<img
			src={publicAsset('/images/for/small-business.webp')}
			width={2172}
			height={724}
			alt={props.label ?? ''}
			css={shopfrontCss}
			style={{ objectPosition: `${props.index * 20}% center` }}
		/>
	)
}

function Street(props: { choose: (index: number) => void }) {
	return (
		<ul css={streetCss}>
			{shops.map((shop, i) => (
				<li key={shop.key} style={{ '--i': String(i) } as CSSProperties}>
					<a
						href="#shop-replies"
						onClick={() => props.choose(i)}
						aria-label={`Read the reply from ${shop.sign}`}
					>
						<Shopfront index={i} />
					</a>
					<div css={pavementCss}>
						<h2>{shop.trade}</h2>
						<p>{shop.rule}</p>
					</div>
				</li>
			))}
		</ul>
	)
}

/** “The bike shop” reads as “Bike shop” on a button. */
function shortTrade(trade: string) {
	return trade.charAt(4).toUpperCase() + trade.slice(5)
}

/** Rules, drawn on whatever they are written on today. */
const rules = [
	{
		kind: 'tape',
		where: 'Masking tape, on the register',
		text: 'OKAFOR PAYS END OF MONTH',
		title: 'A tab for exactly one person',
		body: 'His purchases gather on a single QuickBooks invoice that goes out on the last working day. Everyone else pays today, and the new kid doesn’t have to know why.',
	},
	{
		kind: 'chalk',
		where: 'Chalkboard, by the door',
		text: 'No rush jobs in December. Funerals, always.',
		title: 'A no that knows its exception',
		body: 'December requests get a January date and a kind reply. If a message mentions a funeral, it skips the reply and your phone rings.',
	},
	{
		kind: 'sticky',
		where: 'Sticky note, on the order book',
		text: 'School says 30.\nMeans 40.\nAsk Maureen.',
		title: 'Maureen’s memory, on Maureen’s day off',
		body: 'School orders get made for forty. The invoice says how many they took.',
	},
	{
		kind: 'tag',
		where: 'Repair tag, in ballpoint',
		text: 'DON’T TEXT\nMrs. Lund. CALL HER.',
		title: 'A reminder with manners',
		body: 'She turns up on your morning call list with what’s ready and what she owes. Everybody else gets a text.',
	},
	{
		kind: 'door',
		where: 'Hanging sign, front door',
		text: 'Closed Tuesdays',
		small: 'except market week',
		title: 'Opening hours that read the town calendar',
		body: 'Your Google listing, your voicemail and the staff schedule all change for market week, and nobody drives over to a locked door.',
	},
	{
		kind: 'card',
		where: 'Index card, taped to the monitor',
		text: 'Over $400? Marguerite looks at it first.',
		title: 'A second pair of eyes, by text',
		body: 'Staff send Marguerite the photo and the price. She answers yes or no from wherever she is, and the quote goes out with her changes in it.',
	},
] as const

const changes = [
	{
		say: '“Close at two on Christmas Eve.”',
		did: 'Google and the voicemail say two. Three late pickups were offered the 23rd.',
	},
	{
		say: '“Okafor’s daughter is on his tab now.”',
		did: 'Same invoice, both names, starting with today’s rye.',
	},
	{
		say: '“Stop letting people book the last half hour.”',
		did: 'The last appointment is now 4:30. The two already booked at five keep theirs.',
	},
] as const

export function Page() {
	const [open, setOpen] = useState(0)
	const shop = shops[open] ?? shops[0]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="small-business"
				layout="panorama"
				action="Build your order form"
				lead="Tell your AI agent “Build an order form that holds Mr. Okafor’s rye until noon.” Kody keeps it running. To change it, say “Save his loaf until two on Fridays.”"
				visual={<Street choose={setOpen} />}
			/>

			<ForSection
				title="Every odd rule has a story behind it"
				lead="Somebody got burned once, or somebody was kind once, and it stuck. The apps you rent have no box for it, so it ended up on a scrap of paper. Say it out loud and it becomes software."
			>
				<ul css={rulesCss}>
					{rules.map((rule) => (
						<li key={rule.kind} className={rule.kind}>
							<figure css={scrapWrapCss}>
								<blockquote css={[scrapCss, scrapKinds[rule.kind]]}>
									{rule.text}
									{'small' in rule ? <small>{rule.small}</small> : null}
								</blockquote>
								<figcaption>{rule.where}</figcaption>
							</figure>
							<div css={ruleCopyCss}>
								<h3>{rule.title}</h3>
								<p>{rule.body}</p>
							</div>
						</li>
					))}
				</ul>
			</ForSection>

			<ForSection
				tone="panel"
				title="Six shops, one question, six right answers"
				lead="Every one of them gets this message on a Wednesday. A form would send the same auto-reply from all six doors. Knock on one and see what its own rules say."
			>
				<div css={questionCss} id="shop-replies">
					<div css={cornerCss}>
						<Shopfront
							key={shop?.key}
							index={open}
							label={`${shop?.sign}, lit up at dusk`}
						/>
					</div>
					<div css={answerCss}>
						<p css={askedCss}>
							“Hi! How much would it be, and could you do it by Saturday?”
						</p>
						<div role="group" aria-label="Choose a shop" css={doorsCss}>
							{shops.map((option, i) => (
								<Button
									key={option.key}
									size="sm"
									variant={i === open ? 'primary' : 'secondary'}
									aria-pressed={i === open}
									onClick={() => setOpen(i)}
								>
									{shortTrade(option.trade)}
								</Button>
							))}
						</div>
						<div aria-live="polite" css={replyCss}>
							<h3>{shop?.sign} writes back</h3>
							<p className="reply">{shop?.reply}</p>
							<h4>And behind the counter</h4>
							<ul>
								{shop?.quietly.map((line) => (
									<li key={line}>{line}</li>
								))}
							</ul>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="When you flip the sign, there’s one slip to read"
				lead="No login and no dashboard to keep up with. The day arrives as a text, or prints at the register if you like paper, and it only asks about the things that need you."
			>
				<div css={closingCss}>
					<div css={slipShadowCss}>
						<div css={slipCss}>
							<p className="head">Thursday, closed 5:32</p>
							<dl>
								<div>
									<dt>Quotes sent, from your photos</dt>
									<dd>4</dd>
								</div>
								<div>
									<dt>Marguerite said no to</dt>
									<dd>1</dd>
								</div>
								<div>
									<dt>Promised for Saturday</dt>
									<dd>9</dd>
								</div>
								<div>
									<dt>School order, made 40</dt>
									<dd>took 38</dd>
								</div>
								<div>
									<dt>Mrs. Lund, called at 10</dt>
									<dd>coming Fri</dd>
								</div>
								<div>
									<dt>Paper bags, reordered</dt>
									<dd>2 boxes</dd>
								</div>
							</dl>
							<p className="needs">
								<strong>Needs you</strong>
								Ada wants the 14th. That’s your sister’s wedding. Offer her the
								16th?
							</p>
						</div>
					</div>
					<div css={changesCss}>
						<h3>Rules change. Reply to the slip.</h3>
						<p>
							You don’t file a feature request or go hunting through settings.
							You say it the way you’d say it to whoever’s opening tomorrow.
						</p>
						<ul>
							{changes.map((change) => (
								<li key={change.say}>
									<p className="say">{change.say}</p>
									<p>{change.did}</p>
								</li>
							))}
						</ul>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Four subscriptions, and not one has met Mr. Okafor"
				lead="Each of these was built to suit every shop on every street. You pay monthly, then keep the scraps of paper anyway for the parts that are yours."
			>
				<ForLedger
					rows={[
						{
							name: 'Acuity Scheduling',
							price: 'Standard: $34/month, paid monthly',
							job: 'Booking page, reminders, deposits',
							instead:
								'Booking that keeps the slow hour for walk-ins, asks a first-timer two questions and waves your regulars through.',
						},
						{
							name: 'Homebase',
							price: 'Essentials: $30 per location per month, paid monthly',
							job: 'Staff schedules, shift swaps, time tracking',
							instead:
								'A schedule that knows who can open alone, who can’t work beside whom, and that market week needs a third pair of hands.',
						},
						{
							name: 'Jotform',
							price: 'Bronze: $39/month, 25 active forms',
							job: 'Order forms, inquiry forms, signatures',
							instead:
								'Customers send a photo or a sentence. What’s missing gets asked for, and the order lands in the sheet you already use.',
						},
						{
							name: 'Zapier',
							price: 'Team: from $69/month, billed annually, 2,000 tasks',
							job: 'Passing details from one app to the next',
							instead:
								'Your rules talk straight to your register, books and calendar, exceptions included.',
						},
					]}
					keep={[
						'QuickBooks',
						'Square or Stripe',
						'Google Business Profile',
						'Gmail and Calendar',
						'Your payroll',
						'The shop phone number',
					]}
					keepNote="The register still takes the money and your bookkeeper still opens the same books. Kody works through the accounts you have, and what gets built on top belongs to you."
					sources={[
						{
							label: 'Acuity Scheduling',
							href: 'https://acuityscheduling.com/pricing',
						},
						{
							label: 'Homebase',
							href: 'https://www.joinhomebase.com/pricing',
						},
						{ label: 'Jotform', href: 'https://www.jotform.com/pricing/' },
						{ label: 'Zapier', href: 'https://zapier.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="small-business"
				title="Start with the rule you explain to every new hire"
				growth="Tell your agent how the rest of the shop works. Tomorrow’s orders can decide how much flour to buy, when to start the ovens and who gets a pickup text."
				prompt="Make an order form for my bakery. Hold one loaf of rye for Mr. Okafor until noon, then put it back on sale if he hasn’t picked it up. Let me change the cutoff by day."
				requirements="Ask for the shop timezone, opening days, inventory source, pickup policy and daily cutoff. Make the product, customer and quantity editable. Keep reserved stock out of public availability. Show the baker what is held, sold and available without exposing customer names to shoppers."
				testCase="Start with three loaves and one hold. Test pickup before noon, a missed pickup and a later Friday cutoff. Release the hold only once and never sell the same loaf twice. Leave live inventory and payments alone."
			/>
		</ForPage>
	)
}

const lightUp = keyframes({ from: { filter: 'brightness(.42) saturate(.6)' } })
const shopfrontCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	aspectRatio: '1 / 2',
	objectFit: 'cover',
	animation: `${lightUp} .82s ease-out calc(var(--i,0) * .16s) backwards`,
}
const streetCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
	overflow: 'hidden',
	'& a': { overflow: 'hidden', display: 'block', position: 'relative' },
	'& a:focus-visible': { outlineOffset: '-5px' },
	'& img': {
		transition: 'scale .65s ease,filter .36s ease',
		transformOrigin: '50% 76%',
	},
	'& a:is(:hover,:focus-visible) img': {
		scale: '1.075',
		filter: 'brightness(1.16)',
	},
	background: 'oklch(0.21 0.035 258)',
	'& > li': { display: 'grid', gridTemplateRows: 'auto 1fr' },
	// Narrow screens turn the corner instead of shrinking the shops.
	'@media (max-width: 1000px)': {
		gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	},
	'@media (max-width: 600px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
}
const pavementCss: CSSObject = {
	'& > *': { maxWidth: '20rem' },
	// Covers the hairline a fractional-height drawing can leave.
	marginTop: '-1px',
	display: 'grid',
	alignContent: 'start',
	gap: spacing.xs,
	padding: `${spacing.md} ${spacing.md} ${spacing.lg}`,
	// Window light falling across the pavement.
	background:
		'radial-gradient(75% 60% at 42% 0, oklch(0.46 0.07 75), transparent)',
	color: 'oklch(0.96 0.02 85)',
	lineHeight: 1.4,
	'& h2': {
		fontSize: '.95rem',
		fontWeight: 600,
		color: 'oklch(0.9 0.09 85)',
	},
	'& p': { fontSize: '1rem' },
}

const rulesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
	gap: `calc(${spacing['2xl']} * 1.4) ${spacing.xl}`,
	'& > li': {
		display: 'grid',
		gridTemplateRows: '1fr auto',
		alignContent: 'end',
		gap: spacing.lg,
		gridColumn: 'span 4',
	},
	'@media (min-width: 961px)': {
		'& > .tape': { gridColumn: 'span 5' },
		'& > .sticky': { gridColumn: 'span 3' },
	},
	'@media (max-width: 960px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		'& > li': { gridColumn: 'span 1' },
	},
	'@media (max-width: 620px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
	},
}
const scrapWrapCss: CSSObject = {
	display: 'grid',
	alignContent: 'end',
	justifyItems: 'start',
	gap: spacing.md,
	'& figcaption': { fontSize: '.95rem', color: colors.textMuted },
}
const scrapCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontWeight: 600,
	lineHeight: 1.2,
	color: ink,
	textWrap: 'balance',
	whiteSpace: 'pre-line',
	boxShadow: '0 1px 2px rgb(0 0 0 / .14), 0 10px 20px -12px rgb(0 0 0 / .4)',
	'& small': { display: 'block', fontSize: '1rem', fontWeight: 500 },
}
const scrapKinds: Record<(typeof rules)[number]['kind'], CSSObject> = {
	tape: {
		padding: `${spacing.md} ${spacing.xl}`,
		background: 'oklch(0.88 0.06 88)',
		fontSize: 'clamp(1.3rem, 2.2vw, 1.6rem)',
		rotate: '-1.6deg',
		boxShadow: 'none',
		// Torn, not cut.
		clipPath:
			'polygon(0 8%, 1.4% 22%, .3% 38%, 1.6% 55%, .2% 72%, 1.3% 100%, 98.8% 100%, 100% 84%, 98.6% 66%, 99.8% 48%, 98.5% 30%, 99.6% 0, 1% 0)',
	},
	chalk: {
		padding: `${spacing.xl} ${spacing.lg}`,
		background: 'oklch(0.29 0.02 170)',
		border: '9px solid oklch(0.58 0.08 62)',
		color: 'oklch(0.96 0.01 100)',
		fontSize: '1.5rem',
		fontWeight: 500,
		textAlign: 'center',
	},
	sticky: {
		display: 'grid',
		alignContent: 'center',
		width: '13rem',
		maxWidth: '100%',
		aspectRatio: '1',
		boxSizing: 'border-box',
		padding: spacing.lg,
		background: 'oklch(0.91 0.13 100)',
		fontSize: '1.3rem',
		rotate: '2deg',
		borderBottomRightRadius: '2.5rem 1rem',
	},
	tag: {
		position: 'relative',
		padding: `${spacing.xl} ${spacing.lg} ${spacing.xl} calc(${spacing['2xl']} * 1.3)`,
		background: 'oklch(0.85 0.075 65)',
		fontSize: '1.4rem',
		clipPath: 'polygon(1.8rem 0, 100% 0, 100% 100%, 1.8rem 100%, 0 72%, 0 28%)',
		'&::before': {
			content: '""',
			position: 'absolute',
			left: '1rem',
			top: 'calc(50% - .55rem)',
			width: '.7rem',
			height: '.7rem',
			borderRadius: '50%',
			border: '.22rem solid oklch(0.6 0.12 35)',
			background: 'var(--for-paper)',
		},
	},
	door: {
		position: 'relative',
		marginTop: spacing['2xl'],
		padding: `${spacing.lg} ${spacing.xl}`,
		borderRadius: '.5rem',
		background: 'oklch(0.42 0.12 25)',
		color: 'oklch(0.97 0.02 85)',
		fontSize: '1.9rem',
		textAlign: 'center',
		outline: '2px solid oklch(0.97 0.02 85 / .75)',
		outlineOffset: '-8px',
		// The cord it hangs from.
		'&::before': {
			content: '""',
			position: 'absolute',
			left: '22%',
			right: '22%',
			bottom: '100%',
			height: spacing['2xl'],
			background: 'var(--color-text-muted)',
			clipPath:
				'polygon(0 100%, 50% 0, 100% 100%, calc(100% - 3px) 100%, 50% 4px, 3px 100%)',
		},
	},
	card: {
		padding: `${spacing.xl} ${spacing.lg} ${spacing.lg}`,
		background:
			'linear-gradient(transparent 1.6rem, oklch(0.62 0.15 25) 1.6rem calc(1.6rem + 1.5px), transparent calc(1.6rem + 1.5px)), oklch(0.975 0.008 95)',
		fontSize: '1.4rem',
		rotate: '-1deg',
	},
}
const ruleCopyCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.sm,
	maxWidth: '28rem',
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
}

const questionCss: CSSObject = {
	scrollMarginTop: '6rem',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 20rem) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.6))`,
	alignItems: 'start',
	'@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const cornerCss: CSSObject = {
	overflow: 'hidden',
	borderRadius: '.75rem',
	'@media (max-width: 820px)': { maxWidth: '10rem' },
}
const answerCss: CSSObject = { display: 'grid', gap: spacing.lg }
const askedCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.35rem, 2.6vw, 1.9rem)',
	fontWeight: 600,
	lineHeight: 1.25,
	color: 'var(--for-accent)',
}
const doorsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const replyCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	maxWidth: '40rem',
	// Room for the longest answer, so the page holds still.
	minHeight: '20rem',
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
	'& .reply': { fontSize: '1.2rem', lineHeight: 1.5 },
	'& h4': {
		paddingTop: spacing.md,
		borderTop: '1px solid var(--for-line)',
		fontSize: '1rem',
		fontWeight: 650,
	},
	'& ul': { display: 'grid', gap: spacing.sm, color: colors.textMuted },
}

const closingCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 24rem) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 8vw, calc(${spacing['2xl']} * 2.2))`,
	alignItems: 'center',
	'@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const slipShadowCss: CSSObject = {
	filter: 'drop-shadow(0 14px 16px rgb(0 0 0 / .22))',
}
const slipCss: CSSObject = {
	padding: `${spacing.xl} ${spacing.lg} calc(${spacing.xl} + ${spacing.sm})`,
	background: 'oklch(0.985 0.006 95)',
	color: 'oklch(0.28 0.02 260)',
	fontSize: '.98rem',
	// Torn off against the printer's teeth.
	mask: 'conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% / 14px 100%',
	'& .head': {
		paddingBottom: spacing.md,
		borderBottom: '2px dashed oklch(0.28 0.02 260 / .35)',
		fontFamily: 'var(--font-display)',
		fontSize: '1.3rem',
		fontWeight: 650,
	},
	'& dl': { paddingBlock: spacing.md },
	'& dl > div': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.xs,
	},
	'& dd': {
		fontWeight: 650,
		whiteSpace: 'nowrap',
		fontVariantNumeric: 'tabular-nums',
	},
	'& .needs': {
		paddingTop: spacing.md,
		borderTop: '2px dashed oklch(0.28 0.02 260 / .35)',
	},
	'& strong': { display: 'block', color: 'oklch(0.45 0.14 28)' },
}
const changesCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.6rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted, maxWidth: '36rem' },
	'& ul': { display: 'grid', gap: spacing.lg, paddingTop: spacing.md },
	'& .say': {
		fontSize: '1.2rem',
		fontWeight: 600,
		color: 'var(--for-accent)',
	},
}
