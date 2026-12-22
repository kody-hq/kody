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
	accent: ['oklch(0.42 0.15 268)', 'oklch(0.82 0.1 268)'],
	paper: ['oklch(0.955 0.012 265)', 'oklch(0.195 0.024 268)'],
	panel: ['oklch(0.915 0.022 265)', 'oklch(0.245 0.032 268)'],
}

/** Carbon-copy paper. Each layer of the story keeps its color down the page. */
const copies = {
	contacts: 'light-dark(oklch(0.89 0.055 5),oklch(.35 .085 5))',
	order: 'light-dark(oklch(0.93 0.085 98),oklch(.36 .07 90))',
	bug: 'light-dark(oklch(0.89 0.05 235),oklch(.35 .075 235))',
	rule: 'light-dark(oklch(0.9 0.07 150),oklch(.345 .075 155))',
} as const
type Layer = keyof typeof copies

const ink = 'light-dark(oklch(0.25 0.04 268),oklch(.97 .008 265))'
const inkSoft = 'light-dark(oklch(0.42 0.035 268),oklch(.86 .02 260))'
const paper = 'light-dark(oklch(0.992 0.003 265),oklch(.265 .028 265))'

function copyStyle(layer: Layer) {
	return { '--copy': copies[layer] } as CSSProperties
}

/** One angry message, with everything behind it folded out around the edges. */
function Dossier() {
	return (
		<figure
			css={dossierCss}
			aria-label="One support ticket unfolded to show the order, the last three contacts, the known bug and the refund rule behind it"
		>
			<div
				css={[flapCss, leftFlapCss, orderAreaCss]}
				style={copyStyle('order')}
			>
				<p className="name">The order</p>
				<dl>
					<div>
						<dt>Tue, 9:41 p.m.</dt>
						<dd>Dana taps Pause in the app</dd>
					</div>
					<div>
						<dt>Wed, 6:00 a.m.</dt>
						<dd>Charged $38.00 for two bags</dd>
					</div>
					<div>
						<dt>Wed, 11:20 a.m.</dt>
						<dd>Order 48213 ships</dd>
					</div>
				</dl>
			</div>
			<div
				css={[flapCss, leftFlapCss, contactsAreaCss]}
				style={copyStyle('contacts')}
			>
				<p className="name">The last three contacts</p>
				<dl>
					<div>
						<dt>Chat, Wed</dt>
						<dd>Sent the “How to pause” article</dd>
					</div>
					<div>
						<dt>Email, Fri</dt>
						<dd>Sent the same article again</dd>
					</div>
					<div>
						<dt>Phone, Mon</dt>
						<dd>Promised a call back. Nobody called.</dd>
					</div>
				</dl>
			</div>
			<div css={ticketCss}>
				<div css={ticketHeadCss}>
					<span>Dana Whitlock</span>
					<span>Today, 8:52 a.m.</span>
				</div>
				<p className="subject">Re: Re: Re: still waiting</p>
				<p className="message">
					<mark style={copyStyle('order')}>I PAUSED MY SUBSCRIPTION</mark> and
					you charged me anyway. I’ve explained this{' '}
					<mark style={copyStyle('contacts')}>THREE times</mark> to three
					different people. The app{' '}
					<mark style={copyStyle('bug')}>still says “paused”</mark> so please
					don’t send me the instructions again. I just want{' '}
					<mark style={copyStyle('rule')}>my money back</mark>.
				</p>
			</div>
			<div css={[flapCss, rightFlapCss, bugAreaCss]} style={copyStyle('bug')}>
				<p className="name">The known bug</p>
				<p className="big">Pause is ignored once a box is being packed</p>
				<p>
					Engineering confirmed it Monday. Forty tickets trace back to it, and
					the fix goes out Thursday.
				</p>
			</div>
			<div css={[flapCss, rightFlapCss, ruleAreaCss]} style={copyStyle('rule')}>
				<p className="name">The refund rule</p>
				<p className="big">Our bug, our cost</p>
				<p>
					Refund in full and let them keep the coffee. No manager needed under
					$75.
				</p>
			</div>
		</figure>
	)
}

/** Each line of the reply, with what the macro says when that layer is shut. */
const replyLines = [
	{
		layer: 'contacts',
		label: 'Last three contacts',
		macro: 'Thanks so much for reaching out! We’re always happy to help.',
		written:
			'You told us this on chat Wednesday, by email Friday and on the phone Monday, and we owed you a call that never came. I’m sorry you had to write again.',
	},
	{
		layer: 'order',
		label: 'The order',
		macro: 'I understand you have a question about your subscription.',
		written:
			'I can see your pause from Tuesday at 9:41 p.m., and the $38.00 we took the next morning anyway.',
	},
	{
		layer: 'bug',
		label: 'The known bug',
		macro:
			'To pause at any time, open Settings, choose Subscription, then tap Pause.',
		written:
			'You did it right. Our app drops a pause if the box is already being packed. That’s fixed on Thursday, and I’ve set yours by hand so nothing ships before then.',
	},
	{
		layer: 'rule',
		label: 'The refund rule',
		macro: 'Is there anything else I can help you with today?',
		written:
			'Your $38.00 is on its way back to your card. Please keep the coffee.',
	},
] as const satisfies ReadonlyArray<{
	layer: Layer
	label: string
	macro: string
	written: string
}>

const allLayers: ReadonlyArray<Layer> = replyLines.map((line) => line.layer)

function ReplySheet() {
	const [open, setOpen] = useState(allLayers)
	const anyOpen = open.length > 0
	return (
		<div css={replyCss}>
			<ol css={replyListCss}>
				{replyLines.map((line) => {
					const isOpen = open.includes(line.layer)
					return (
						<li key={line.layer} css={replyRowCss}>
							<div>
								<Button
									size="sm"
									variant="secondary"
									aria-pressed={isOpen}
									onClick={() =>
										setOpen(
											isOpen
												? open.filter((layer) => layer !== line.layer)
												: [...open, line.layer],
										)
									}
								>
									<span
										aria-hidden
										css={swatchCss}
										style={copyStyle(line.layer)}
										data-open={isOpen}
									/>
									{line.label}
								</Button>
							</div>
							<p
								key={String(isOpen)}
								css={[lineCss, isOpen ? writtenCss : macroCss]}
								style={copyStyle(line.layer)}
							>
								{isOpen ? line.written : line.macro}
							</p>
						</li>
					)
				})}
			</ol>
			<div css={replyFootCss}>
				<p aria-live="polite">
					{open.length === allLayers.length
						? 'Every layer open. This draft is waiting for you to read it and press send.'
						: anyOpen
							? 'Some layers are shut, so those lines fall back to the macro.'
							: 'This is the macro. It’s the third time Dana would have seen it.'}
				</p>
				<Button
					variant="primary"
					size="sm"
					onClick={() => setOpen(anyOpen ? [] : allLayers)}
				>
					{anyOpen ? 'Fold it all up' : 'Unfold the whole story'}
				</Button>
			</div>
		</div>
	)
}

/** Forty wordings of the same bug, as they land in the queue. */
const subjects = [
	'charged after pausing',
	'Why did a box show up?',
	'CANCEL EVERYTHING',
	'pause button does nothing',
	'Refund please',
	'I’m in Portugal until March',
	'double coffee',
	'Your app is broken',
	'Unauthorized charge??',
	'quick question about my plan',
	'Paused = not paused',
	'who approved this',
	'Order 48190',
	'disputing with my bank',
	'can you stop the box',
	'Skip didn’t skip',
	'Subscription status wrong',
	'I have 9 bags of decaf',
	're: your survey',
	'Charged on the 2nd',
	'Return label?',
	'moving house, paused, still shipped',
	'this is the second month',
	'Not what I asked for',
	'pls help',
	'Address is my old one',
	'Settings won’t save',
	'It says paused',
	'Fwd: Your order is on its way',
	'missing refund',
	'Love you guys, but',
	'how do I pause',
	'Pausing on Android',
	'My husband paused it',
	'Still being billed',
	'box arrived, wasn’t home',
	'Delete my account',
	'coffee I didn’t order',
	'Is anyone there',
	'(no subject)',
] as const

const landed = [
	{
		where: 'The help center article',
		what: 'Edited as shown and waiting for your okay to publish.',
	},
	{
		where: 'Seventeen open tickets',
		what: 'Drafts that quoted 30 days on a holiday order now quote January 31.',
	},
	{
		where: 'Two saved replies',
		what: 'One rewritten. One retired, because nobody had sent it since spring.',
	},
	{
		where: 'The person who starts Monday',
		what: 'Can ask why holiday orders are different and get the reason, with who decided it.',
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="support"
				layout="stack"
				action="Build a ticket view"
				lead="“Show me the order, charges and past replies right next to the ticket.” Your AI agent can build that with Kody. Then ask it to include the refund policy in effect on the day of purchase."
				visual={<Dossier />}
			/>

			<ForSection
				tone="panel"
				title="Dana has already read the pausing article. Twice."
				lead="Fold away the order, a past conversation, the bug report or the refund rule. Watch what Dana loses from her reply."
			>
				<ReplySheet />
			</ForSection>

			<ForSection
				title="Forty subject lines, one bug"
				lead="Nobody writes in to say the pause flag loses a race with the packing job. They write these, across chat, email and phone, to six different people on your team."
			>
				<div css={fortyCss}>
					<ul css={subjectsCss} aria-label="Subject lines from forty tickets">
						{subjects.map((subject) => (
							<li key={subject}>{subject}</li>
						))}
					</ul>
					<div css={fortyStoryCss}>
						<div>
							<h3>By the sixth one, somebody notices</h3>
							<p>
								Your agent reads past the subject line and sees six people who
								paused the night before a charge. The lead gets a message in
								Slack with all six tickets in it.
							</p>
						</div>
						<div>
							<h3>Engineering gets one issue they can use</h3>
							<p>
								It has the steps, the app version, the three clearest accounts
								and a count that keeps climbing. Nobody pastes “another one”
								into the bug channel.
							</p>
						</div>
						<div>
							<h3>Thursday, all forty hear back</h3>
							<p>
								When the fix ships, each person gets a reply about their own box
								and their own refund. You skim the batch, pull out the two that
								need a phone call, and approve the rest.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Holiday returns changed. Your saved replies heard about it."
			>
				<div css={policyCss}>
					<div css={articleCss}>
						<p className="crumb">Help center, Returns and exchanges</p>
						<p className="heading">How long do I have to return something?</p>
						<p>
							You can send back unopened bags within 30 days of delivery
							<del>, including gifts</del>.{' '}
							<ins>
								Ordered between November 15 and December 31? You have until
								January 31, gifts included.
							</ins>
						</p>
						<p>
							Opened a bag and hated it? Tell us which one. We’ll swap it for
							something closer to what you like.
						</p>
					</div>
					<div css={policyCopyCss}>
						<p css={askedCss}>
							“Holiday orders can come back until January 31. Everything else
							stays at 30 days.”
						</p>
						<p>
							You typed that in the team channel, the way you’d tell the person
							at the next desk. Here’s where it went.
						</p>
						<dl css={landedCss}>
							{landed.map((item) => (
								<div key={item.where}>
									<dt>{item.where}</dt>
									<dd>{item.what}</dd>
								</div>
							))}
						</dl>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Everything bolted onto the helpdesk"
				lead="The helpdesk is one bill. Then come the add-ons that score the replies, store the snippets, send the survey and count the feature requests, each with its own login and its own renewal."
			>
				<ForLedger
					rows={[
						{
							name: 'Zendesk Workforce Engagement Bundle',
							price: '$50 agent/month paid yearly',
							job: 'Quality reviews and shift scheduling, added to your Zendesk plan',
							instead:
								'Closed tickets read against your own idea of a good reply, with three worth talking about ready for each one-on-one.',
						},
						{
							name: 'TextExpander',
							price: 'Business: $120 per user, billed annually',
							job: 'Shared snippets and canned replies',
							instead:
								'Drafts written from the ticket in front of you, in the voice of your best replies.',
						},
						{
							name: 'Guru',
							job: 'Internal answers and policy cards the team can search',
							instead:
								'The rule shows up on the ticket it applies to, and gets corrected the day somebody changes it.',
						},
						{
							name: 'Nicereply',
							price:
								'Essential: $119 per month, billed annually, 250 responses a month',
							job: 'CSAT, CES and NPS surveys after a ticket closes',
							instead:
								'Your own one-question survey. A bad score opens the ticket again with the thread attached.',
						},
						{
							name: 'Canny',
							price: 'Pro: starts at $79/month billed yearly',
							job: 'Collecting feature requests and closing the loop',
							instead:
								'Requests counted from real tickets, and a note to everyone who asked on the day it ships.',
						},
					]}
					keep={[
						'Zendesk',
						'Intercom',
						'Help Scout',
						'Shopify',
						'Stripe',
						'Jira',
						'Slack',
					]}
					keepNote="Tickets stay in your helpdesk, orders in your store and bugs in your tracker. Kody reads from each and writes the answer back where your team is already working."
					sources={[
						{ label: 'Zendesk', href: 'https://www.zendesk.com/pricing/' },
						{ label: 'TextExpander', href: 'https://textexpander.com/pricing' },
						{ label: 'Nicereply', href: 'https://www.nicereply.com/pricing' },
						{ label: 'Canny', href: 'https://canny.io/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="support"
				title="Start with the ticket everyone’s avoiding"
				growth="Ask your agent to spot the next 40 tickets about the same bug. It can gather evidence for engineering and queue a personal reply for each customer when the fix ships."
				prompt="Pull this customer’s Shopify order, Stripe charges and past replies into one view beside the Zendesk ticket. Draft a response with links to the records for me to check."
				requirements="Ask for one Zendesk ticket and confirm how to match the customer across systems. Verify the order and payment IDs before linking. Show the timeline, source links, applicable policy and unanswered questions privately. Separate the customer reply from internal notes."
				testCase="Try two people with the same name and a paused subscription with a later charge. Stop on an uncertain match. Show a draft with no internal links or promised refund. Don’t post a reply, issue credit or change the account."
			/>
		</ForPage>
	)
}

// One keyframe for every hinge, so crossing the breakpoint never replays it.
const underline = keyframes({ from: { backgroundSize: '0% 100%' } })
const unfold = keyframes({
	from: { transform: 'perspective(1500px) var(--folded)', opacity: 0 },
})
const narrow = '@media (max-width: 860px)'

const dossierCss: CSSObject = {
	isolation: 'isolate',
	position: 'relative',
	'&::before': {
		position: 'absolute',
		content: '""',
		inset: '-2rem 0 -4rem',
		zIndex: -1,
		background:
			'radial-gradient(ellipse 60% 64% at center,color-mix(in oklab,var(--for-accent) 17%, transparent),transparent)',
	},

	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr) minmax(0, 1fr)',
	gridTemplateAreas: '"order ticket bug" "contacts ticket rule"',
	color: ink,
	'& .name': { fontWeight: 650, color: inkSoft },
	[narrow]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gridTemplateAreas: '"ticket" "order" "contacts" "bug" "rule"',
	},
}
const flapCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	padding: spacing.lg,
	fontSize: '.95rem',
	lineHeight: 1.45,
	backgroundColor: 'var(--copy)',
	boxShadow: '0 22px 26px -20px oklch(0.2 0.05 268 / .45)',
	'& dl': { display: 'grid', gap: spacing.sm },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '7.2rem minmax(0, 1fr)',
		gap: spacing.sm,
	},
	'& dt': { color: inkSoft, fontVariantNumeric: 'tabular-nums' },
	'& dd': { fontWeight: 550 },
	'& .big': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.4rem',
		fontWeight: 650,
		lineHeight: 1.15,
	},
	[narrow]: {
		transformOrigin: '50% 0',
		transform: 'none',
		'&&': { margin: 0 },
		'--folded': 'rotateX(-82deg)',
		backgroundImage:
			'linear-gradient(to bottom, oklch(0.25 0.05 268 / .16), transparent 1.4rem)',
	},
}
const revealSheet: CSSObject = {
	'@supports (animation-timeline: view())': {
		animationTimeline: 'view()',
		animationDuration: 'auto',
		animationRange: 'entry 0% cover 32%',
		animationDelay: '0s !important',
	},
}
const crease = 'oklch(0.25 0.05 268 / .2), transparent 2.6rem'
const leftFlapCss: CSSObject = {
	'--folded': 'rotateY(82deg)',
	transformOrigin: '100% 50%',

	backgroundImage: `linear-gradient(to left, ${crease})`,
	animation: `${unfold} .8s cubic-bezier(.2, .75, .25, 1) backwards`,
	...revealSheet,
	[narrow]: flapCss[narrow] as CSSObject,
}
const rightFlapCss: CSSObject = {
	'--folded': 'rotateY(-82deg)',
	transformOrigin: '0 50%',

	backgroundImage: `linear-gradient(to right, ${crease})`,
	animation: `${unfold} .8s cubic-bezier(.2, .75, .25, 1) backwards`,
	...revealSheet,
	[narrow]: flapCss[narrow] as CSSObject,
}
const orderAreaCss: CSSObject = {
	gridArea: 'order',
	marginTop: spacing.xl,
	animationDelay: '.5s',
}
const contactsAreaCss: CSSObject = {
	gridArea: 'contacts',
	marginBottom: spacing.md,
	animationDelay: '1s',
}
const bugAreaCss: CSSObject = {
	gridArea: 'bug',
	marginTop: spacing.md,
	animationDelay: '1.5s',
}
const ruleAreaCss: CSSObject = {
	gridArea: 'rule',
	marginBottom: spacing['2xl'],
	animationDelay: '2s',
}
const ticketCss: CSSObject = {
	gridArea: 'ticket',
	position: 'relative',
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	padding: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	background: paper,
	'&::after': {
		content: '""',
		position: 'absolute',
		top: '-.95rem',
		left: '43%',
		width: '19%',
		height: '1.8rem',
		transform: 'rotate(-3deg)',
		background: 'light-dark(#eadcbd96,#f0dbab59)',
		backdropFilter: 'blur(2px)',
		boxShadow: '0 1px 2px #0001',
	},

	boxShadow: '0 22px 30px -18px oklch(0.2 0.05 268 / .5)',
	'& .subject': { fontWeight: 650 },
	'& .message': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.3rem, 2.1vw, 1.65rem)',
		fontWeight: 550,
		lineHeight: 1.4,
		textWrap: 'wrap',
	},
	'& mark': {
		padding: `0 ${spacing.xs}`,
		color: ink,
		background:
			'linear-gradient(var(--copy),var(--copy)) left center / 100% 100% no-repeat',
		animation: `${underline} .42s ease-out .24s backwards`,
		'&:nth-of-type(2)': { animationDelay: '.74s' },
		'&:nth-of-type(3)': { animationDelay: '1.24s' },
		'&:nth-of-type(4)': { animationDelay: '1.74s' },
		boxDecorationBreak: 'clone',
		WebkitBoxDecorationBreak: 'clone',
	},
}
const ticketHeadCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	justifyContent: 'space-between',
	gap: `0 ${spacing.md}`,
	paddingBottom: spacing.md,
	borderBottom: '1px solid var(--for-line)',
	fontSize: '.95rem',
	color: inkSoft,
}

const settle = keyframes({
	from: { transform: 'perspective(900px) rotateX(-70deg)', opacity: 0 },
})
const replyCss: CSSObject = { display: 'grid', gap: spacing.lg }
const replyListCss: CSSObject = { display: 'grid' }
const replyRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '13rem minmax(0, 1fr)',
	alignItems: 'stretch',
	gap: spacing.lg,
	'& > div': { alignSelf: 'center' },
	'@media (max-width: 760px)': {
		paddingTop: spacing.lg,
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.sm,
	},
}
const lineCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	minHeight: '7rem',
	padding: `${spacing.md} clamp(${spacing.md}, 4vw, ${spacing['2xl']})`,
	fontSize: 'clamp(1.08rem, 1.8vw, 1.3rem)',
	lineHeight: 1.5,
	transformOrigin: '50% 0',
	animation: `${settle} .45s cubic-bezier(.2, .75, .25, 1) backwards`,
}
const writtenCss: CSSObject = {
	color: ink,
	backgroundColor: 'var(--copy)',
	backgroundImage:
		'linear-gradient(to bottom, oklch(0.25 0.05 268 / .12), transparent 1.2rem)',
}
const macroCss: CSSObject = {
	color: colors.textMuted,
	background: 'var(--for-paper)',
}
const swatchCss: CSSObject = {
	display: 'inline-block',
	flex: 'none',
	width: '.9rem',
	height: '.9rem',
	background: 'var(--copy)',
	boxShadow: '0 0 0 1px oklch(0.25 0.04 268 / .35)',
	transition: 'transform .3s ease',
	transformOrigin: '50% 0',
	'&[data-open="false"]': { transform: 'scaleY(.25)' },
}
const replyFootCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.md,
	'& p': { color: colors.textMuted },
}

const fortyCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
}
const subjectsCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.05rem, 2.1vw, 1.6rem)',
	fontWeight: 600,
	lineHeight: 1.6,
	'& li': { display: 'inline' },
	'& li:not(:last-child)::after': {
		content: '" / "',
		color: 'var(--for-accent)',
		fontWeight: 400,
	},
	'& li:nth-of-type(3n + 2)': { color: colors.textMuted },
}
const fortyStoryCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.2fr)',
	gap: spacing.xl,
	'& > div': { display: 'grid', alignContent: 'start', gap: spacing.sm },
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const policyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const articleCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	color: ink,
	background: paper,
	fontSize: '1.12rem',
	lineHeight: 1.7,
	boxShadow: '0 18px 30px -22px oklch(0.2 0.05 268 / .5)',
	'& .crumb': { fontSize: '.9rem', color: inkSoft },
	'& .heading': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.7rem',
		fontWeight: 650,
		lineHeight: 1.15,
	},
	'& del': {
		color: 'light-dark(oklch(0.48 0.17 20),oklch(.79 .125 20))',
		textDecorationThickness: '2px',
	},
	'& ins': {
		padding: `0 ${spacing.xs}`,
		textDecoration: 'none',
		background: copies.rule,
		boxDecorationBreak: 'clone',
		WebkitBoxDecorationBreak: 'clone',
	},
}
const policyCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& > p': { color: colors.textMuted },
}
const askedCss: CSSObject = {
	'&&': { color: 'var(--for-accent)' },
	fontSize: 'clamp(1.25rem, 2.2vw, 1.6rem)',
	fontWeight: 600,
	lineHeight: 1.35,
}
const landedCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& dt': { fontWeight: 650 },
	'& dd': { color: colors.textMuted, textWrap: 'pretty' },
}
