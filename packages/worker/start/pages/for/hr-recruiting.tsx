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
	accent: ['oklch(0.47 0.15 8)', 'oklch(0.83 0.1 8)'],
	paper: ['oklch(0.985 0.005 350)', 'oklch(0.2 0.018 350)'],
	panel: ['oklch(0.94 0.055 95)', 'oklch(0.27 0.028 85)'],
}

/** The same desk, four times. Each caption pairs a memory with the work behind it. */
const deskStages = [
	{
		when: 'First morning',
		scene: 'The laptop works and there’s a card.',
		behind: 'Nine logins, payroll details, the laptop order',
	},
	{
		when: 'Week two',
		scene: 'She has a mug, and people to ask.',
		behind: 'Benefits choices, handbook sign-off, five intros booked',
	},
	{
		when: 'Day 45',
		scene: 'Lunch with the team made the wall.',
		behind: 'A check-in with Marco, one long weekend approved',
	},
	{
		when: 'Day 90',
		scene: 'Two mugs. Her first review is a chat.',
		behind: 'Notes from three months, gathered for Marco to read',
	},
] as const

// One painted strip. Crop from the same image so the four shots can also wrap into two rows.
function DeskScene(props: { stage: number }) {
	return (
		<div css={sceneCss}>
			<img
				src={publicAsset('/images/for/hr-recruiting.webp')}
				alt=""
				width={1760}
				height={880}
				style={{ objectPosition: `${(props.stage * 100) / 3}% center` }}
			/>
		</div>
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
					style={{ '--wait': `${index * 0.24}s` } as CSSProperties}
				>
					<div css={bayCaptionCss}>
						<strong>{stage.when}</strong>
						<p>{stage.scene}</p>
					</div>
					<DeskScene stage={index} />
					<div css={behindCss}>
						<p>{stage.behind}</p>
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
				layout="panorama"
				action="Build a new hire checklist"
				lead="Walk your AI agent through a new hire’s first week. It can build the checklist with Kody and assign each task. Hiring remotely? Ask it to move laptop orders up a week."
				visual={<Desk />}
			/>

			<ForSection
				title="Six days is a long time to hear nothing"
				lead="Tobias is waiting on a scorecard. The interviewer has six meetings in a row. Your agent catches her between calls for a quick note, and Tobias gets an answer today."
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
						<p css={marcoCss}>What do you want Anjali to hear from you?</p>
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
				title="Start with your next hire"
				growth="Ask your agent to follow the employee from the offer through their first review. A change to the start date can move every task and reminder with it."
				prompt="Make a first-week checklist from our handbook. Assign a person and a due date to each step. For remote hires, work backward from the laptop delivery date."
				requirements="Ask for the role, location, start date, work calendar, handbook version, responsible teams and equipment lead times. Track owner, dependency, due date and completion for each task. Keep payroll and personal details out of shared checklists."
				testCase="Compare an office hire with a remote hire starting after a holiday. Move the start date and show which open tasks shift. Preserve completed work and flag impossible delivery dates. Don’t order hardware or provision access."
			/>
		</ForPage>
	)
}

const exposure = keyframes({
	from: { filter: 'brightness(.65)', scale: '1.08' },
})
const deskCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4,minmax(0,1fr))',
	background: '#241e19',
	color: '#fffaf3',
	'@media (max-width:860px)': {
		gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
	},
}
const bayCss: CSSObject = {
	display: 'grid',
	gridRow: 'span 2',
	gridTemplateRows: 'subgrid',
	isolation: 'isolate',
	position: 'relative',
	'& + li': { borderLeft: '1px solid #fff2' },
}
const bayCaptionCss: CSSObject = {
	gridArea: '1 / 1',
	position: 'relative',
	alignSelf: 'start',
	zIndex: 1,
	padding: `clamp(${spacing.md},2vw,${spacing.xl})`,
	paddingBottom: `calc(${spacing['2xl']} * 2)`,
	background: 'linear-gradient(#1a100aea 0%,#1a100ab5 48%,transparent)',
	'& strong': {
		fontFamily: 'var(--font-display)',
		fontWeight: 650,
		fontSize: 'clamp(1.25rem,2vw,2.25rem)',
		lineHeight: 1.2,
	},
	'& p': {
		fontSize: 'clamp(.9rem,1.15vw,1.1rem)',
		lineHeight: 1.4,
		marginTop: spacing.xs,
		maxWidth: '22ch',
	},
}
const sceneCss: CSSObject = {
	gridArea: '1 / 1',
	overflow: 'hidden',
	'& img': {
		display: 'block',
		width: '100%',
		height: 'auto',
		aspectRatio: '1 / 2',
		objectFit: 'cover',
		animation: `${exposure} 1.3s ease-out var(--wait) backwards`,
		'@supports (animation-timeline:view())': {
			animationTimeline: 'view()',
			animationRange: 'entry 0% cover 46%',
			animationDuration: 'auto',
			animationDelay: '0s',
		},
	},
}
const behindCss: CSSObject = {
	padding: `clamp(${spacing.md},2vw,${spacing.xl})`,
	color: '#eee1d3',
	lineHeight: 1.5,
	fontSize: 'clamp(.92rem,1.12vw,1.1rem)',
	'& p': { maxWidth: '34ch' },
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
