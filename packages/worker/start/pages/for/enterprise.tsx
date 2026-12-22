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
	accent: ['oklch(0.43 0.12 252)', 'oklch(0.83 0.12 82)'],
	paper: ['oklch(0.975 0.006 240)', 'oklch(0.185 0.03 258)'],
	panel: ['oklch(0.935 0.014 245)', 'oklch(0.235 0.036 258)'],
}

/* ---------- The building, cut in half ---------- */

/* ---------- Pick a floor ---------- */

const clauseCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	padding: spacing.lg,
	background: colors.surface,
	fontSize: '.95rem',
	'& .clause': { fontSize: '1.2rem', lineHeight: 1.5 },
	'& del': { color: 'light-dark(oklch(0.5 0.18 27), oklch(0.77 0.13 27))' },
	'& ins': {
		color: 'light-dark(oklch(0.45 0.1 155), oklch(0.82 0.12 155))',
		textUnderlineOffset: '.2em',
	},
}
const boxesCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	'& li': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'space-between',
		gap: `0 ${spacing.lg}`,
		padding: `${spacing.md} ${spacing.lg}`,
		// Corrugated steel, seen from the side.
		background:
			'repeating-linear-gradient(90deg, transparent 0 14px, rgb(0 0 0 / .09) 14px 17px) oklch(0.4 0.07 215)',
		color: 'white',
	},
	'& .late': { backgroundColor: 'oklch(0.47 0.15 30)' },
}
const dayOneCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 17rem), 1fr))',
	gap: `${spacing.md} ${spacing.xl}`,
	'& li': { position: 'relative', paddingLeft: spacing.xl },
	'& li::before': {
		content: '""',
		position: 'absolute',
		left: 0,
		top: '.3rem',
		width: '1.05rem',
		height: '1.05rem',
		boxSizing: 'border-box',
		border: '2px solid var(--for-accent)',
		borderRadius: '50%',
	},
	'& .done::before': { background: 'var(--for-accent)' },
}
const briefCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	maxWidth: '30rem',
	padding: `${spacing.md} ${spacing.lg}`,
	borderRadius: '1.2rem 1.2rem 1.2rem .3rem',
	background: colors.surface,
}

const floors = {
	legal: {
		label: 'Legal',
		tool: 'Contract desk',
		title: 'Sales stops asking where the contract is',
		body: 'Requests still arrive by email, because sales will always email. Standard NDAs go straight back on your paper. Anything with a changed clause lands with the right lawyer, next to the fallback your playbook already allows.',
		artifact: (
			<div css={clauseCss}>
				<p>Hallam Freight, master services agreement, clause 11.2</p>
				<p className="clause">
					Supplier’s total liability shall <del>be unlimited</del>{' '}
					<ins>not exceed the fees paid in the prior twelve months</ins>.
				</p>
				<p>Second fallback in the playbook. Waiting on Adaeze since 9:40.</p>
			</div>
		),
		core: [
			['Access', 'Deal teams see the status. Only Legal reads the draft.'],
			[
				'Credentials',
				'The tool files signed copies. Nobody holds its password.',
			],
			['Approvals', 'Uncapped liability goes to the general counsel.'],
			['Activity', 'Every version, with who accepted which redline.'],
		],
	},
	supply: {
		label: 'Supply chain',
		tool: 'Free-day watch',
		title: 'The box moves before the port starts charging',
		body: 'Arrival notices come in from six forwarders in six formats. Now the last free day is read off each one, matched to the purchase order in SAP, and the planner hears about the container that has no truck yet.',
		artifact: (
			<ul css={boxesCss}>
				<li>
					<span>Savannah, brake housings</span>
					<b>Truck booked Tue, free until Thu</b>
				</li>
				<li className="late">
					<span>Long Beach, harness clips</span>
					<b>No truck, free until tomorrow</b>
				</li>
				<li>
					<span>Rotterdam, castings</span>
					<b>Customs hold, evidence saved daily</b>
				</li>
			</ul>
		),
		core: [
			['Access', 'Planners see their own lanes and plants.'],
			['Credentials', 'Reads purchase orders in SAP. Can’t change one.'],
			['Approvals', 'Expedited freight over $5,000 needs the plant manager.'],
			['Activity', 'The day-by-day record you’ll want when a fee is wrong.'],
		],
	},
	hr: {
		label: 'HR',
		tool: 'Day-one list',
		title: 'Omar starts Monday, and he has a badge',
		body: 'A signed offer in Workday sets off the work that used to be nine emails to four departments. Each group gets its piece where it already works, and the hiring manager gets one note on Friday.',
		artifact: (
			<ul css={dayOneCss}>
				<li className="done">Laptop, at the Austin front desk</li>
				<li className="done">Badge printed, photo from his recruiter</li>
				<li className="done">Payroll forms back in Workday</li>
				<li>Forklift certificate, asked again this morning</li>
			</ul>
		),
		core: [
			['Access', 'Managers see their hires. Pay stays with HR.'],
			[
				'Credentials',
				'Workday access belongs to the tool, scoped to new starts.',
			],
			['Approvals', 'A person in HR signs off before any system access opens.'],
			['Activity', 'Who opened a personnel record, and when.'],
		],
	},
	field: {
		label: 'Field service',
		tool: 'Van briefing',
		title: 'The tech knows the gate code before the gate',
		body: 'Tomorrow’s jobs arrive as one text per stop: the last three visits, the site contact who picks up, and whether the part is on the van. Notes spoken in the parking lot go back on the service record.',
		artifact: (
			<div css={briefCss}>
				<p>
					<strong>7:30, Dunmore cold storage, dock 4</strong>
				</p>
				<p>
					Compressor 2 again. Same alarm in May and August, and both times we
					replaced the sensor. Bring the wiring harness, it’s on van 12.
				</p>
				<p>Gate 4471. Ask for Lou, she’s in from 7.</p>
			</div>
		),
		core: [
			['Access', 'Techs get their own stops, on the day they’re due.'],
			['Credentials', 'The customer record is reached through the tool only.'],
			[
				'Approvals',
				'Free warranty labor past four hours asks the region lead.',
			],
			[
				'Activity',
				'Which tech closed the job and what they told the customer.',
			],
		],
	},
} as const
type Floor = keyof typeof floors
const floorKeys = Object.keys(floors) as Array<Floor>

function FloorPicker() {
	const [floor, setFloor] = useState<Floor>('legal')
	const current = floors[floor]
	return (
		<div css={pickerCss}>
			<div role="group" aria-label="Choose a floor" css={liftCss}>
				<img
					src={publicAsset('/images/for/enterprise.webp')}
					alt=""
					width={1040}
					height={1300}
					loading="lazy"
				/>
				<span
					aria-hidden
					css={liftCarCss}
					style={{
						transform: `translateY(${floorKeys.indexOf(floor) * 100}%)`,
					}}
				/>
				{floorKeys.map((key) => (
					<div key={key} css={stopCss} data-active={key === floor}>
						<Button
							size="sm"
							variant={key === floor ? 'primary' : 'secondary'}
							aria-pressed={key === floor}
							onClick={() => setFloor(key)}
						>
							{floors[key].label}
						</Button>
					</div>
				))}
			</div>
			<div aria-live="polite" css={floorDetailCss}>
				<div key={floor} css={floorCopyCss}>
					<strong>{current.tool}</strong>
					<h3>{current.title}</h3>
					<p>{current.body}</p>
				</div>
				{current.artifact}
				<dl css={coreListCss}>
					{current.core.map(([term, rule]) => (
						<div key={term}>
							<dt>{term}</dt>
							<dd>{rule}</dd>
						</div>
					))}
				</dl>
			</div>
		</div>
	)
}

/* ---------- One request, two histories ---------- */

const ticket = [
	['Mar 4', 'Submitted. Returns team needs a way to log damaged pallets.'],
	['Mar 21', 'Sent back. Please attach a business case and a cost center.'],
	['May 9', 'Scored 14 of 25 at the intake meeting. Below the line.'],
	['Aug 30', 'Moved to next year’s planning cycle.'],
] as const

const phases = [
	['Requirements workshops', 1, 4],
	['Vendor selection and legal', 3, 8],
	['Configuration', 7, 13],
	['Integrations', 9, 16],
	['Training and go-live', 15, 19],
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="enterprise"
				action="Start with one team"
				lead="Each team can describe the software it needs to an AI agent. Kody runs it with the access you grant. Legal can ask for a new review step without waiting for the next IT rollout."
				layout="landscape"
				backdrop={{
					src: '/images/for/enterprise-night.webp',
					alt: 'A single glass elevator connects four floors of an office tower at blue hour.',
					position: '80% center',
				}}
			/>

			<ForSection
				title="What the business did while the ticket was open"
				lead="It’s forty lines of logic for eleven people. Nobody can justify a project for it, so it waits, and the work finds its own way around you."
			>
				<div css={historiesCss}>
					<div css={ticketCss}>
						<h3>In the IT queue</h3>
						<ol>
							{ticket.map(([date, note]) => (
								<li key={date}>
									<span>{date}</span>
									<p>{note}</p>
								</li>
							))}
						</ol>
						<p aria-hidden css={stampCss}>
							Deferred
						</p>
					</div>
					<div css={sheetCss}>
						<h3>On the shared drive</h3>
						<p className="file">
							Returns_tracker_FINAL_v7 (Margit’s copy).xlsx
						</p>
						<dl>
							<div>
								<dt>Opened by</dt>
								<dd>Three warehouses, two carriers and a temp</dd>
							</div>
							<div>
								<dt>Password</dt>
								<dd>On a sticky note in the Reno office</dd>
							</div>
							<div>
								<dt>The macro</dt>
								<dd>Only Margit understands it</dd>
							</div>
							<div>
								<dt>Margit</dt>
								<dd>Left in August</dd>
							</div>
						</dl>
					</div>
				</div>
				<p css={asideCss}>
					With Kody, the returns team describes the same sheet on March 4 and
					has a real tool on March 4. It belongs to the company, it’s listed
					with everything else they’ve built, and it’s still there after
					Margit’s goodbye lunch.
				</p>
			</ForSection>

			<ForSection
				tone="panel"
				title="Take the elevator. The rules ride along."
				lead="Each department’s tool looks nothing like the next one’s. The four controls beside it are the same four on every floor, and IT holds them."
			>
				<FloorPicker />
			</ForSection>

			<ForSection
				title="The rollout takes eighteen months. The reorg comes in month six."
				lead="You’ve seen this plan. It has a steering committee, a color-coded status and a go-live that lands in somebody’s quarter close."
			>
				<div css={rolloutCss}>
					<ol css={planCss}>
						{phases.map(([name, start, end]) => (
							<li key={name}>
								<p>{name}</p>
								<div>
									<span style={{ gridColumn: `${start} / ${end}` }} />
								</div>
							</li>
						))}
						<li className="reorg">
							<p>The reorg</p>
							<div>
								<span style={{ gridColumn: '6 / 7' }} />
							</div>
						</li>
						<li className="ours">
							<p>Described to your agent on a Tuesday</p>
							<div>
								<span style={{ gridColumn: '1 / 2' }} />
							</div>
						</li>
					</ol>
					<div css={changesCss}>
						<h3>Then the business changes, as it does</h3>
						<p>
							A reorganization used to mean a change request, a statement of
							work and a slot in the next release. Now the person who owns the
							process says what’s different.
						</p>
						<ul>
							<li>
								“EMEA is two regions from January. Split the approvals between
								Ines and Tobias, and leave last year’s records alone.”
							</li>
							<li>
								“We bought a company that numbers its parts differently. Accept
								both until the migration is done.”
							</li>
						</ul>
					</div>
				</div>
			</ForSection>

			<section css={policyBandCss}>
				<div css={[wrapCss, policyCss]}>
					<div css={policyCopyCss}>
						<h2>Security writes the policy one time</h2>
						<p>
							Today every new vendor brings its own admin console, its own idea
							of a role and another questionnaire. On Kody, your rules sit under
							every tool a department builds, including the one that Procurement
							starts this afternoon.
						</p>
					</div>
					<ul css={rulesCss}>
						<li>
							When someone leaves the company, their access leaves with them.
						</li>
						<li>Tools use credentials. People and agents never see them.</li>
						<li>
							Payments, contracts and customer email wait for a named person.
						</li>
						<li>A tool for one plant can’t read another plant’s data.</li>
					</ul>
					<div css={auditCss}>
						<h3>“Who touched the vendor bank details in October?”</h3>
						<p>
							The question comes from internal audit at 4:50 on a Friday. You
							ask your agent, and it answers from the activity record.
						</p>
						<ol>
							<li>
								<b>Oct 9</b>
								<span>
									Supplier desk proposed a new account for Hallam Freight
								</span>
							</li>
							<li>
								<b>Oct 9</b>
								<span>Held. Bank changes need Treasury</span>
							</li>
							<li>
								<b>Oct 10</b>
								<span>
									Mei Tan in Treasury called the supplier and approved
								</span>
							</li>
						</ol>
					</div>
				</div>
			</section>

			<ForSection
				title="Seats you license so departments can build around the ERP"
				lead="These tools earn their place by filling the gaps between your big systems. A department that can describe its gap can own the thing that fills it."
			>
				<ForLedger
					rows={[
						{
							name: 'Ironclad',
							job: 'Contract intake, review and signature workflows',
							instead:
								'A contract desk that starts from sales’ emails and knows your playbook, fallbacks and signing limits.',
						},
						{
							name: 'Microsoft Power Apps Premium',
							price: '$20.00 user/month, paid yearly',
							job: 'Departmental apps on top of company data',
							instead:
								'The app, described by the plant supervisor who needs it and changed by her on the next shift.',
						},
						{
							name: 'Retool Business',
							price:
								'$50/mo per builder and $15/mo per internal user, billed annually',
							job: 'Internal admin panels and approval screens',
							instead:
								'A small screen when one helps. An email with approve and decline when it doesn’t.',
						},
						{
							name: 'Airtable Business',
							price: '$45/user/month when billed annually',
							job: 'The trackers that outgrew a spreadsheet',
							instead:
								'Trackers that chase their own updates, for everyone on the program, with IT’s rules already on.',
						},
					]}
					keep={[
						'SAP',
						'Workday',
						'Salesforce',
						'ServiceNow',
						'Microsoft 365',
						'Okta',
					]}
					keepNote="The foundations stay poured. Orders, people, customers and identity live where they live now, and each department’s tools read and write through the access you grant."
					sources={[
						{ label: 'Ironclad', href: 'https://ironcladapp.com/pricing/' },
						{
							label: 'Microsoft Power Apps',
							href: 'https://www.microsoft.com/en-us/power-platform/products/power-apps/pricing',
						},
						{ label: 'Retool', href: 'https://retool.com/pricing' },
						{ label: 'Airtable', href: 'https://airtable.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="enterprise"
				title="Pick one request in the IT queue"
				growth="A new department can describe its own process and reuse the access rules IT already set. Staff can approve work right where they receive the request."
				prompt="Build a returns desk for our service team. Show order history from SAP, let staff draft a return and require a manager’s approval before anything changes in SAP."
				requirements="Confirm the SAP environment, order fields, return policy, permitted sites and role assignments. Check access on each request. Require an independent manager to review order, quantity, reason and amount. Keep an audit trail of decisions. In the prototype, simulate all SAP writes."
				testCase="Use test orders to show a valid return, a user trying to approve their own request and a cross-site lookup. Block the latter two. A repeated approval must never issue a second return or refund."
			/>
		</ForPage>
	)
}

/* ---------- Styles ---------- */

const twoColumns = '@media (max-width: 860px)'
const historiesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	'& h3': { fontSize: '1.4rem', fontWeight: 650 },
	[twoColumns]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const ticketCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gap: spacing.md,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4.5rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
	},
	'& li > span': { fontWeight: 650, color: 'var(--for-accent)' },
}
const stampCss: CSSObject = {
	justifySelf: 'end',
	padding: `${spacing.xs} ${spacing.lg}`,
	border: '4px solid currentColor',
	borderRadius: '.4rem',
	transform: 'rotate(-6deg)',
	fontFamily: 'var(--font-display)',
	fontSize: '1.9rem',
	fontWeight: 750,
	lineHeight: 1.2,
	color: 'light-dark(oklch(0.52 0.18 27), oklch(0.75 0.14 27))',
}
const sheetCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& .file': {
		padding: `${spacing.sm} ${spacing.md}`,
		background: 'oklch(0.43 0.09 155)',
		color: 'white',
		fontWeight: 600,
		overflowWrap: 'anywhere',
	},
	'& dl': { border: '1px solid var(--for-line)' },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '8rem minmax(0, 1fr)',
		'& + div': { borderTop: '1px solid var(--for-line)' },
	},
	'& dt, & dd': { padding: `${spacing.sm} ${spacing.md}` },
	'& dt': {
		borderRight: '1px solid var(--for-line)',
		color: colors.textMuted,
	},
}
const asideCss: CSSObject = {
	maxWidth: '46rem',
	fontSize: 'clamp(1.15rem, 1.8vw, 1.35rem)',
	lineHeight: 1.5,
}

const pickerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0,.92fr) minmax(0,1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	[twoColumns]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const liftCss: CSSObject = {
	position: 'sticky',
	top: '6rem',
	display: 'grid',
	gridTemplateRows: '13% repeat(4, 18.5%) 13%',
	'&::before': { content: '""' },
	width: '100%',
	maxWidth: '32rem',
	aspectRatio: '4 / 5',
	isolation: 'isolate',
	paddingBlock: 0,
	boxSizing: 'border-box',
	borderRadius: '1rem',
	overflow: 'hidden',
	'& img': {
		position: 'absolute',
		inset: 0,
		width: '100%',
		height: '100%',
		zIndex: -1,
	},
	[twoColumns]: {
		position: 'relative',
		top: 0,
		maxWidth: '24rem',
		justifySelf: 'center',
	},
}
const liftCarCss: CSSObject = {
	position: 'absolute',
	left: '66%',
	top: '13%',
	width: '10%',
	height: '18.5%',
	borderRadius: '.5rem',
	boxShadow: '0 0 22px 5px #ffa72299, inset 0 0 18px #ffe894',
	background: 'linear-gradient(90deg, #ffb40711,#fff6b774,#ffb40711)',
	mixBlendMode: 'screen',
	transition: 'transform .7s cubic-bezier(.35,0,.25,1)',
}
const stopCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	paddingInline: '5%',
	background: 'linear-gradient(90deg,#02081773,transparent 68%)',
	transition: 'background-color .5s',
	'&[data-active=false]': { backgroundColor: '#02091e77' },
	'& button[data-button]': {
		color: 'white',
		backdropFilter: 'blur(12px)',
		background: '#0b162cbb',
		border: '1px solid #ffffff70',
		boxShadow: '0 4px 16px #0005',
	},
	'&[data-active=true] button[data-button]': {
		color: '#1c1409',
		background: '#ffd789',
		borderColor: '#ffeac3',
	},
}
const arrive = keyframes({
	from: { transform: 'translateY(12px)', opacity: 0.5 },
})
const floorDetailCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	alignContent: 'start',
	'@media (min-width: 861px)': { minHeight: '38rem' },
}
const floorCopyCss: CSSObject = {
	animation: `${arrive} .4s ease-out backwards`,
	'& strong': { color: 'var(--for-accent)' },
	display: 'grid',
	gap: spacing.md,
	maxWidth: '40rem',
	'& h3': { fontSize: 'clamp(1.5rem, 2.6vw, 2rem)', lineHeight: 1.12 },
	'& p': { color: colors.textMuted },
}
const coreListCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.lg} ${spacing.xl}`,
	paddingTop: spacing.lg,
	borderTop: '6px solid oklch(0.82 0.155 80)',
	'& dt': { fontWeight: 680 },
	'& dd': { color: colors.textMuted },
	'@media (max-width: 560px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const rolloutCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} * 1.5))`,
}
const planCss: CSSObject = {
	display: 'grid',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '13rem minmax(0, 1fr)',
		alignItems: 'center',
		columnGap: spacing.lg,
		'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& p': { fontSize: '.98rem', lineHeight: 1.3, color: colors.textMuted },
	// Eighteen months, one faint rule each.
	'& div': {
		display: 'grid',
		gridTemplateColumns: 'repeat(18, minmax(0, 1fr))',
		paddingBlock: spacing.sm,
		background:
			'repeating-linear-gradient(90deg, var(--for-line) 0 1px, transparent 1px calc(100% / 18))',
		borderRight: '1px solid var(--for-line)',
	},
	'& span': {
		height: '1.75rem',
		background: 'light-dark(oklch(0.7 0.04 250), oklch(0.5 0.05 255))',
	},
	'& .reorg span': {
		background: 'light-dark(oklch(0.56 0.19 27), oklch(0.68 0.16 27))',
	},
	// One day, drawn to roughly the same scale.
	'& .ours span': { width: '6px', background: 'oklch(0.75 0.16 75)' },
	'& .ours p, & .reorg p': { fontWeight: 650, color: colors.text },
}
const changesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)',
	gap: `${spacing.md} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'& h3': { fontSize: '1.7rem', lineHeight: 1.15 },
	'& > p': { gridColumn: 1, color: colors.textMuted },
	'& ul': {
		gridColumn: 2,
		gridRow: '1 / span 2',
		display: 'grid',
		gap: spacing.lg,
		fontSize: '1.2rem',
		lineHeight: 1.45,
		color: 'var(--for-accent)',
	},
	[twoColumns]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > p, & ul': { gridColumn: 1, gridRow: 'auto' },
	},
}

const policyBandCss: CSSObject = {
	background: 'oklch(0.29 0.055 256)',
	color: 'oklch(0.97 0.006 240)',
}
const policyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'& h2, & h3': { color: 'inherit' },
	[twoColumns]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const policyCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', color: 'oklch(0.87 0.02 245)' },
}
const rulesCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: '1.2rem',
	fontWeight: 600,
	lineHeight: 1.35,
	color: 'oklch(0.87 0.13 85)',
	'& li': { paddingBlock: spacing.md },
	'& li + li': { borderTop: '1px solid oklch(0.97 0.006 240 / .22)' },
}
const auditCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)',
	gap: `${spacing.md} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	background: 'oklch(0.975 0.006 240)',
	color: 'oklch(0.25 0.04 256)',
	'& h3': { fontSize: '1.6rem', lineHeight: 1.18 },
	'& > p': { gridColumn: 1 },
	'& ol': { gridColumn: 2, gridRow: '1 / span 2' },
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4rem minmax(0, 1fr)',
		paddingBlock: spacing.md,
	},
	'& li + li': { borderTop: '1px solid oklch(0.25 0.04 256 / .2)' },
	[twoColumns]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > p, & ol': { gridColumn: 1, gridRow: 'auto' },
	},
}
