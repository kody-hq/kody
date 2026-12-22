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
	accent: ['oklch(0.47 0.15 8)', 'oklch(0.83 0.1 8)'],
	paper: ['oklch(0.985 0.005 350)', 'oklch(0.2 0.018 350)'],
	panel: ['oklch(0.94 0.055 95)', 'oklch(0.27 0.028 85)'],
}

/** The same desk, four times. Things she uses on top, paperwork in the drawer. */
const deskStages = [
	{
		when: 'First morning',
		scene: 'The laptop works and there’s a card.',
		drawer: 'Nine logins, payroll details, the laptop order',
	},
	{
		when: 'Week two',
		scene: 'She has a mug, and people to ask.',
		drawer: 'Benefits choices, handbook sign-off, five intros booked',
	},
	{
		when: 'Day 45',
		scene: 'Lunch with the team made the wall.',
		drawer: 'A check-in with Marco, one long weekend approved',
	},
	{
		when: 'Day 90',
		scene: 'Two mugs. Her first review is a chat.',
		drawer: 'Notes from three months, gathered for Marco to read',
	},
] as const

function Laptop() {
	return (
		<g>
			<rect x="104" y="172" width="122" height="82" rx="6" fill={ink} />
			<rect x="110" y="178" width="110" height="69" rx="2" fill={screen} />
			<circle cx="138" cy="205" r="9" fill="oklch(0.62 0.09 45)" />
			<path d="M122 236c0-14 7-20 16-20s16 6 16 20Z" fill={berry} />
			<circle cx="190" cy="205" r="9" fill="oklch(0.8 0.07 65)" />
			<path d="M174 236c0-14 7-20 16-20s16 6 16 20Z" fill={teal} />
			<path d="M92 254H238L232 262H98Z" fill="oklch(0.78 0.012 250)" />
		</g>
	)
}

function Badge() {
	return (
		<g>
			<path
				d="M272 34 256 78 272 100 288 78Z"
				fill="none"
				stroke={berry}
				strokeWidth="5"
				strokeLinejoin="round"
			/>
			<circle cx="272" cy="33" r="6" fill={ink} />
			<rect x="248" y="100" width="48" height="62" rx="6" fill={white} />
			<rect x="264" y="105" width="16" height="4" rx="2" fill={ink} />
			<circle cx="272" cy="126" r="8" fill="oklch(0.62 0.09 45)" />
			<path d="M258 148c0-10 6-15 14-15s14 5 14 15Z" fill={berry} />
			<rect x="256" y="152" width="32" height="4" rx="2" fill={line} />
		</g>
	)
}

function WelcomeCard(props: { pinned?: boolean }) {
	return (
		<g
			transform={
				props.pinned ? 'translate(18 22) rotate(-4 38 32)' : 'translate(14 198)'
			}
		>
			{props.pinned ? null : <path d="M72 0 84 64H76Z" fill={line} />}
			<rect width="76" height="64" rx="2" fill={white} />
			<text x="38" y="28" css={cardTextCss}>
				Hello,
			</text>
			<text x="38" y="50" css={cardTextCss}>
				Anjali!
			</text>
			{props.pinned ? <circle cx="38" cy="5" r="4" fill={berry} /> : null}
		</g>
	)
}

function Mug(props: { x: number; fill: string }) {
	return (
		<g transform={`translate(${props.x} 226)`}>
			<path
				d="M26 9h5a8 8 0 0 1 0 17h-5"
				fill="none"
				stroke={props.fill}
				strokeWidth="5"
			/>
			<path d="M0 0H28V30a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6Z" fill={props.fill} />
			<path
				d="M9-7c-5-6 4-8 0-15M19-7c-5-6 4-8 0-15"
				fill="none"
				stroke={white}
				strokeWidth="3"
				strokeLinecap="round"
			/>
		</g>
	)
}

const leafSets = [
	[
		[-38, 26],
		[34, 26],
	],
	[
		[-52, 40],
		[48, 42],
		[-16, 52],
		[16, 56],
	],
	[
		[-68, 52],
		[62, 54],
		[-38, 70],
		[36, 74],
		[-12, 88],
		[14, 82],
	],
] as const

function Plant(props: { size: 0 | 1 | 2 }) {
	return (
		<g transform="translate(50 228)">
			{leafSets[props.size].map(([turn, length], i) => (
				<path
					key={turn}
					transform={`rotate(${turn})`}
					d={`M0 6C${-length * 0.26} ${-length * 0.35} ${-length * 0.18} ${-length * 0.8} 0 ${-length}C${length * 0.18} ${-length * 0.8} ${length * 0.26} ${-length * 0.35} 0 6Z`}
					fill={i % 2 ? 'oklch(0.58 0.11 150)' : 'oklch(0.49 0.1 152)'}
				/>
			))}
			<path d="M-19 0H19L14 34H-14Z" fill={teal} />
			<rect x="-22" y="-3" width="44" height="9" rx="2" fill={tealDark} />
		</g>
	)
}

function Polaroid(props: { x: number; y: number; turn: number; solo?: true }) {
	return (
		<g transform={`translate(${props.x} ${props.y}) rotate(${props.turn})`}>
			<rect width="64" height="70" rx="1" fill={white} />
			<rect x="5" y="5" width="54" height="48" fill="oklch(0.8 0.07 225)" />
			{props.solo ? (
				<g>
					<path d="M5 53V38L22 24 36 38 46 30 59 42V53Z" fill={tealDark} />
					<circle cx="47" cy="17" r="6" fill="oklch(0.9 0.13 95)" />
				</g>
			) : (
				<g>
					{(
						[
							[15, 28, berry, 'oklch(0.8 0.07 65)'],
							[32, 23, tealDark, 'oklch(0.52 0.07 45)'],
							[49, 28, 'oklch(0.72 0.14 65)', 'oklch(0.62 0.09 45)'],
						] as const
					).map(([x, y, shirt, skin]) => (
						<g key={x}>
							<path d={`M${x - 9} 53V${y + 14}q0-7 9-7t9 7V53Z`} fill={shirt} />
							<circle cx={x} cy={y} r="6.5" fill={skin} />
						</g>
					))}
				</g>
			)}
		</g>
	)
}

function Stickies() {
	return (
		<g>
			<g transform="translate(118 62) rotate(-3)">
				<rect width="42" height="42" fill="oklch(0.86 0.11 5)" />
				<path
					d="M8 13H32M8 22H27M8 31H30"
					stroke={ink}
					strokeWidth="2.5"
					strokeLinecap="round"
				/>
			</g>
			<g transform="translate(170 70) rotate(4)">
				<rect width="42" height="42" fill="oklch(0.86 0.08 190)" />
				<path
					d="M8 13H28M8 22H33"
					stroke={ink}
					strokeWidth="2.5"
					strokeLinecap="round"
				/>
			</g>
		</g>
	)
}

function DeskScene(props: { stage: number }) {
	const { stage } = props
	return (
		<svg viewBox="0 0 320 276" aria-hidden="true" css={sceneCss}>
			<path
				d={`M${40 + stage * 26} 0h92l-70 276h-92Z`}
				fill="oklch(1 0 0 / .16)"
			/>
			<g className="thing">
				<Badge />
			</g>
			<g className="thing">
				<Laptop />
			</g>
			<g className="thing">
				<WelcomeCard pinned={stage > 0} />
			</g>
			{stage > 0 ? (
				<g className="thing">
					<Mug x={stage > 2 ? 272 : 256} fill={berry} />
				</g>
			) : null}
			{stage > 0 ? (
				<g className="thing">
					<Plant size={(stage - 1) as 0 | 1 | 2} />
				</g>
			) : null}
			{stage === 1 ? (
				<g className="thing">
					<Stickies />
				</g>
			) : null}
			{stage > 1 ? (
				<g className="thing">
					<Polaroid x={112} y={30} turn={-3} />
				</g>
			) : null}
			{stage > 2 ? (
				<g className="thing">
					<Polaroid x={184} y={44} turn={5} solo />
					<Mug x={229} fill={tealDark} />
				</g>
			) : null}
			<rect y="262" width="320" height="14" fill={wood} />
			<rect y="272" width="320" height="4" fill={woodDark} />
		</svg>
	)
}

function Desk() {
	return (
		<ol
			css={deskCss}
			aria-label="One new hire’s desk over her first ninety days"
		>
			{deskStages.map((stage, index) => (
				<li
					key={stage.when}
					css={bayCss}
					style={{ '--wait': `${index * 0.55}s` } as CSSProperties}
				>
					<div css={bayCaptionCss}>
						<strong>{stage.when}</strong>
						<p>{stage.scene}</p>
					</div>
					<DeskScene stage={index} />
					<div css={drawerCss}>
						<p>{stage.drawer}</p>
						<span aria-hidden="true" />
					</div>
				</li>
			))}
		</ol>
	)
}

const waiting = [
	{
		name: 'Tobias',
		role: 'Support lead, final round',
		days: 1,
		next: 'Two of three interviewers have written up their notes. Bronwyn got a nudge right after her last meeting.',
	},
	{
		name: 'Inés',
		role: 'Designer, portfolio review',
		days: 2,
		next: 'Marco has three times that suit them both. He picks one by replying with a number.',
	},
	{
		name: 'Emil',
		role: 'Account manager, first call',
		days: 4,
		next: 'The role is on hold until Thursday’s budget meeting. A note telling him so is ready for your okay.',
	},
	{
		name: 'Cleo',
		role: 'Data analyst, final round',
		days: 6,
		next: 'Hedda chose someone else on Friday. A kind, specific no is drafted and waiting for you to read it.',
	},
] as const

const hires = {
	remote: {
		label: 'Remote in Denver',
		sentence:
			'“Anjali signed! Product designer, starts the 12th, working from Denver, reports to Marco.”',
		tasks: [
			['Payroll', 'Colorado added, bank details requested from Anjali'],
			['Benefits', 'Enrollment window opens on the 12th'],
			['Google Workspace', 'Account ready, first login the night before'],
			['Slack', 'Design channels, plus the Denver one'],
			['Figma', 'Editor seat, because she’s a designer'],
			['1Password', 'Shared design vault'],
			['Laptop', 'Shipped to Denver, due on the 9th'],
			['Building badge', 'Mailed with a visitor pass for the offsite'],
			['Calendar', 'Marco at 9:30, lunch on us by delivery'],
		],
	},
	office: {
		label: 'In the office',
		sentence:
			'“Anjali signed! Product designer, starts the 12th, coming into the office, reports to Marco.”',
		tasks: [
			['Payroll', 'Home state on file, bank details requested from Anjali'],
			['Benefits', 'Enrollment window opens on the 12th'],
			['Google Workspace', 'Account ready, first login the night before'],
			['Slack', 'Design channels, plus the office one'],
			['Figma', 'Editor seat, because she’s a designer'],
			['1Password', 'Shared design vault'],
			['Laptop', 'On desk 14 by Friday, charged'],
			['Building badge', 'At the front desk with her name on it'],
			['Calendar', 'Marco at 9:30 in the lobby, team lunch at noon'],
		],
	},
	contractor: {
		label: 'Three-month contract',
		sentence:
			'“Anjali signed! Product designer on a three-month contract, starts the 12th, works with Marco.”',
		tasks: [
			['Payroll', 'Skipped. Her invoices go to accounts payable'],
			['Benefits', 'Skipped for contractors'],
			['Google Workspace', 'Guest account that ends with the contract'],
			['Slack', 'The one project channel she needs'],
			['Figma', 'Editor seat until the contract ends'],
			['1Password', 'Two shared logins, no vault'],
			['Laptop', 'Skipped. She brings her own'],
			['Building badge', 'Day pass for the kickoff'],
			['Calendar', 'Kickoff with Marco, end date on your calendar'],
		],
	},
} as const
type Hire = keyof typeof hires

const questions = [
	{
		ask: 'How many days have I got left?',
		answer:
			'Eleven and a half, counting the Friday you already booked. Five can roll over to January.',
	},
	{
		ask: 'Is the day after Thanksgiving a holiday?',
		answer: 'Yes, for everyone except the support rota. You’re not on it.',
	},
	{
		ask: 'Can I take the 14th to the 18th?',
		answer:
			'You have the days. Leo is out that week too, so Marco’s been asked and can see both.',
	},
] as const

const reviewNotes = [
	[
		'Week 3',
		'Rebuilt the signup screens after sitting in on two support calls.',
	],
	['Week 7', 'Asked for feedback earlier than anyone expected. Leo noticed.'],
	['Week 11', 'Took on too much before launch. Said so, and we moved a date.'],
] as const

export function Page() {
	const [hire, setHire] = useState<Hire>('remote')
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="hr-recruiting"
				layout="stack"
				action="Start with your next hire"
				lead="Nobody remembers a well-run checklist. They remember that the laptop worked, someone knew their name and lunch was on the calendar. Tell your agent how you welcome people, and Kody runs the paperwork underneath."
				visual={<Desk />}
			/>

			<ForSection
				title="Six days is a long time to hear nothing"
				lead="Candidates rarely go quiet on you first. They’re waiting on a scorecard that’s waiting on a hiring manager who’s in back-to-backs. Now the notes get asked for while the interview is fresh, and every candidate hears where they stand."
			>
				<div css={waitingCss}>
					<p css={waitingHeadCss}>Who’s waiting on us, Monday morning</p>
					<ul>
						{waiting.map((person) => (
							<li key={person.name} css={waitRowCss}>
								<div>
									<h3>{person.name}</h3>
									<p>{person.role}</p>
								</div>
								<div css={silenceCss}>
									<div aria-hidden="true">
										{Array.from({ length: 6 }, (_, day) => (
											<i key={day} data-on={day < person.days} />
										))}
									</div>
									<p>
										{person.days} {person.days === 1 ? 'day' : 'days'} since we
										last wrote
									</p>
								</div>
								<p>{person.next}</p>
							</li>
						))}
					</ul>
					<p css={waitingFootCss}>
						People decide who gets hired. The software’s job is making sure the
						decision gets made, and that somebody tells Cleo.
					</p>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Nine systems should hear it from you once"
				lead="You know the drill: a ticket to IT, a form for payroll, a message to whoever buys the Figma seats, then checking on all three. Say who’s joining and each system gets its part. Change the hire and the list changes with them."
			>
				<div css={hireCss}>
					<div role="group" aria-label="How Anjali is joining" css={choicesCss}>
						{(Object.keys(hires) as Array<Hire>).map((key) => (
							<Button
								key={key}
								size="sm"
								variant={key === hire ? 'primary' : 'secondary'}
								aria-pressed={key === hire}
								onClick={() => setHire(key)}
							>
								{hires[key].label}
							</Button>
						))}
					</div>
					<div aria-live="polite" css={hireCss}>
						<p css={sentenceCss}>{hires[hire].sentence}</p>
						<dl css={systemsCss}>
							{hires[hire].tasks.map(([system, task]) => (
								<div key={system} data-skip={task.startsWith('Skipped')}>
									<dt>{system}</dt>
									<dd>{task}</dd>
								</div>
							))}
						</dl>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="The handbook answers the easy ones"
				lead="The same time off questions land in your messages every week, usually from people who tried the portal first. They can keep asking in Slack. The answer comes from your policy and their actual balance."
			>
				<div css={questionsCss}>
					<dl css={easyCss}>
						{questions.map((item) => (
							<div key={item.ask}>
								<dt>{item.ask}</dt>
								<dd>{item.answer}</dd>
							</div>
						))}
					</dl>
					<div css={hardCss}>
						<h3>
							“My mom’s in the hospital. I don’t know what I’m allowed to do.”
						</h3>
						<p>
							No policy excerpt for this one. Ollie hears that you’ll be in
							touch today, and you get a private message with his manager’s
							name, his leave balance and a free half hour this afternoon.
						</p>
						<p>
							You told it which questions are yours. It hasn’t tried to answer
							them.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Review season, minus the third reminder"
				lead="Managers put reviews off because the page is blank and March was a long time ago. So the page isn’t blank."
			>
				<div css={reviewCss}>
					<div css={sheetCss}>
						<h3>Anjali, first ninety days</h3>
						<p>What Marco jotted down along the way</p>
						<dl>
							{reviewNotes.map(([week, note]) => (
								<div key={week}>
									<dt>{week}</dt>
									<dd>{note}</dd>
								</div>
							))}
						</dl>
						<p css={marcoCss}>
							What do you want Anjali to hear from you?
							<span aria-hidden="true" />
							<span aria-hidden="true" />
						</p>
					</div>
					<div css={reviewCopyCss}>
						<div>
							<h3>Notes come from the quarter</h3>
							<p>
								After a one-on-one, Marco gets one question in Slack: anything
								worth remembering? He answers in a line, or he doesn’t.
							</p>
						</div>
						<div>
							<h3>The words stay his</h3>
							<p>
								He sees his own notes in order, then writes the part only he can
								write. There’s no suggested rating to nod along to.
							</p>
						</div>
						<div>
							<h3>You see who’s stuck</h3>
							<p>
								With six reviews due the same week, a manager gets them spread
								out. If one still stalls, you hear about it early enough to help
								instead of nag.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Four fewer portals to explain on day one"
				lead="Each of these charges you to run a slice of the employee experience its way, then asks everyone you hire to learn another login. Describe how your company does it, and own what you get."
			>
				<ForLedger
					rows={[
						{
							name: 'Workable',
							price: 'Standard: $299/month',
							job: 'Job posts, candidate stages, interview scorecards',
							instead:
								'A pipeline shaped like your interviews, with scorecards collected in Slack and no candidate left without a reply.',
						},
						{
							name: 'Donut',
							price: 'Premium: starts at $119 per month, billed annually',
							job: 'New hire intros and onboarding journeys',
							instead:
								'Intros you’d have made yourself, picked by who Anjali will work with and who else just moved to Denver.',
						},
						{
							name: 'Lattice',
							price:
								'Performance: $10 seat/month, with a $4,000 minimum annual agreement',
							job: 'Reviews, one-on-ones, feedback',
							instead:
								'Your review questions, on your calendar, starting from notes managers already made.',
						},
						{
							name: 'Vacation Tracker',
							price: 'Core: $2 per user per month, billed monthly',
							job: 'Time off requests, balances, approvals',
							instead:
								'People ask for days in a sentence. The approver sees who else is out before saying yes.',
						},
					]}
					keep={[
						'Your HRIS',
						'Payroll',
						'Benefits provider',
						'Slack or Teams',
						'Google Workspace',
					]}
					keepNote="Employee records, pay and benefits stay in the systems that hold them today. Kody reads and updates them for you, so there’s still one true start date for Anjali."
					sources={[
						{ label: 'Workable', href: 'https://www.workable.com/pricing' },
						{ label: 'Donut', href: 'https://www.donut.com/pricing/' },
						{ label: 'Lattice', href: 'https://lattice.com/pricing' },
						{
							label: 'Vacation Tracker',
							href: 'https://vacationtracker.io/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="hr-recruiting"
				title="Someone starts soon. Begin with them."
				prompt="I run People at a company that uses Slack, Google Workspace and a separate payroll system. When I tell you someone signed, build their onboarding list from their role, location and manager, and show me who owns each step. Remind the owners in Slack, and tell me two days before the start date what isn’t ready. Then draft a welcome note for me to finish."
			/>
		</ForPage>
	)
}

const settle = keyframes({
	from: { opacity: 0, transform: 'translateY(-22px)' },
})
const deskCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	borderRadius: '10px',
	overflow: 'hidden',
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
}
const bayCss: CSSObject = {
	display: 'grid',
	gridRow: 'span 3',
	gridTemplateRows: 'subgrid',
	background: 'light-dark(oklch(0.9 0.09 92), oklch(0.36 0.045 85))',
	'& .thing': {
		animation: `${settle} .5s cubic-bezier(.2, .8, .3, 1) backwards`,
		animationDelay: 'var(--wait)',
	},
}
const bayCaptionCss: CSSObject = {
	padding: `${spacing.lg} ${spacing.lg} ${spacing.sm}`,
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.25rem',
		lineHeight: 1.2,
	},
	'& p': { fontSize: '.95rem', lineHeight: 1.4, marginTop: spacing.xs },
	'@media (max-width: 860px)': { padding: spacing.md },
}
const sceneCss: CSSObject = { display: 'block', width: '100%', height: 'auto' }
const drawerCss: CSSObject = {
	display: 'grid',
	alignContent: 'space-between',
	justifyItems: 'center',
	gap: spacing.md,
	padding: spacing.md,
	background: 'oklch(0.56 0.075 55)',
	boxShadow: 'inset 0 0 0 1px oklch(0.4 0.06 50)',
	'& p': {
		alignSelf: 'stretch',
		width: '100%',
		boxSizing: 'border-box',
		padding: spacing.sm,
		fontSize: '.88rem',
		lineHeight: 1.4,
		textAlign: 'center',
		background: 'oklch(0.97 0.012 90)',
		color: 'oklch(0.28 0.03 40)',
	},
	'& span': {
		width: '4.5rem',
		height: '.6rem',
		borderRadius: '0 0 .6rem .6rem',
		background: 'oklch(0.33 0.05 45)',
	},
}

const waitingCss: CSSObject = { display: 'grid', gap: spacing.lg }
const waitingHeadCss: CSSObject = {
	fontWeight: 650,
	color: 'var(--for-accent)',
}
const waitRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) 13rem minmax(0, 1.5fr)',
	gap: `${spacing.md} ${spacing.xl}`,
	alignItems: 'center',
	paddingBlock: spacing.lg,
	borderTop: '1px solid var(--for-line)',
	'& h3': { fontSize: '1.45rem', fontWeight: 650, lineHeight: 1.2 },
	'& h3 + p': { color: colors.textMuted },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const silenceCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	fontSize: '.9rem',
	'& > div': { display: 'flex', gap: spacing.xs },
	'& i': {
		width: '1.6rem',
		height: '1.6rem',
		boxSizing: 'border-box',
		border: '1px solid var(--for-line)',
		borderTopWidth: '5px',
	},
	'& i[data-on="true"]': {
		background: 'var(--for-accent)',
		borderColor: 'var(--for-accent)',
	},
}
const waitingFootCss: CSSObject = {
	paddingTop: spacing.lg,
	borderTop: '1px solid var(--for-line)',
	fontSize: '1.12rem',
	fontWeight: 550,
}

const hireCss: CSSObject = { display: 'grid', gap: spacing.xl }
const choicesCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const sentenceCss: CSSObject = {
	maxWidth: '50rem',
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.35rem, 2.6vw, 2rem)',
	fontWeight: 600,
	lineHeight: 1.25,
	color: 'var(--for-accent)',
}
const systemsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	columnGap: spacing.xl,
	'& > div': {
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
	},
	'& dt': { fontWeight: 650 },
	'& dd': { color: colors.textMuted },
	'& [data-skip="true"] dt': { textDecoration: 'line-through' },
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > div': { paddingBlock: spacing.sm },
	},
}

const questionsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const easyCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& dt': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.4rem',
		fontWeight: 650,
		lineHeight: 1.25,
	},
	'& dd': { marginTop: spacing.xs, color: colors.textMuted },
}
const hardCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	background: 'oklch(0.4 0.13 8)',
	color: 'oklch(0.97 0.01 8)',
	'& h3': {
		fontSize: 'clamp(1.5rem, 2.8vw, 2.1rem)',
		fontWeight: 650,
		lineHeight: 1.15,
	},
}

const reviewCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const sheetCss: CSSObject = {
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	background: 'oklch(0.995 0.003 90)',
	color: 'oklch(0.27 0.02 350)',
	boxShadow: '0 1px 2px rgb(0 0 0 / .1), 0 18px 36px -24px rgb(0 0 0 / .45)',
	'& h3': { fontSize: '1.7rem', fontWeight: 680, lineHeight: 1.2 },
	'& h3 + p': { color: 'oklch(0.47 0.02 350)' },
	'& dl': { display: 'grid', gap: spacing.md, marginBlock: spacing.xl },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '5rem minmax(0, 1fr)',
		gap: spacing.md,
	},
	'& dt': { fontWeight: 650, color: 'oklch(0.47 0.15 8)' },
}
const marcoCss: CSSObject = {
	fontWeight: 650,
	'& span': {
		display: 'block',
		height: '2.4rem',
		borderBottom: '1px solid oklch(0.7 0.02 350)',
	},
}
const reviewCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { marginTop: spacing.xs, color: colors.textMuted },
}
const cardTextCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: 21,
	textAnchor: 'middle',
	fontWeight: 700,
	fill: 'oklch(0.47 0.15 8)',
}
const ink = 'oklch(0.3 0.03 340)'
const white = 'oklch(0.99 0.004 90)'
const line = 'oklch(0.82 0.015 80)'
const screen = 'oklch(0.93 0.03 225)'
const berry = 'oklch(0.54 0.16 8)'
const teal = 'oklch(0.62 0.08 200)'
const tealDark = 'oklch(0.46 0.07 205)'
const wood = 'oklch(0.66 0.085 58)'
const woodDark = 'oklch(0.45 0.065 50)'
