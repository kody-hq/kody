/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { Tabs, TabList, Tab, TabPanel } from '../../components/tabs.tsx'
import { solution } from './content/business.ts'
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
	accent: ['oklch(0.49 0.17 35)', 'oklch(0.8 0.125 42)'],
	paper: ['oklch(0.978 0.012 86)', 'oklch(0.195 0.022 212)'],
	panel: ['oklch(0.939 0.022 185)', 'oklch(0.248 0.029 205)'],
}

const workflows = [
	{
		name: 'Invoicing',
		request:
			'Draft an invoice for each finished job. Flag any missing purchase orders or prices that don’t match.',
		when: 'On the first of the month, Kody checks completed jobs against Acme’s books. The office reviews each draft before it goes out.',
		title: 'October invoices',
		rows: [
			['Riverside renovation', '$4,800'],
			['Oak Street fit-out', '$7,250'],
		],
		item: 'Depot maintenance',
		question: 'Can we bill the depot yet?',
		action: 'Add purchase order',
		before: {
			value: 'Missing PO',
			summary: '2 drafts totaling $12,050',
			answer:
				'We’re waiting for a purchase order for the $2,600 repair. The other two jobs are ready for review.',
		},
		after: {
			value: '$2,600',
			summary: '3 drafts totaling $14,650',
			answer:
				'Yes. The purchase order matches the $2,600 repair. I added the draft to the other two for review.',
		},
	},
	{
		name: 'Audits',
		request:
			'Check every open job for expired insurance and missing permits. Tell the crew what needs attention before they head out.',
		when: 'At 2 a.m., Kody checks the job folders in Drive. The morning list links each issue to the paperwork behind it.',
		title: 'Nightly audit',
		rows: [
			['Mill Road', 'Insurance expired'],
			['City Hall', 'All clear'],
		],
		item: 'Depot maintenance',
		question: 'Which jobs need paperwork today?',
		action: 'File the depot permit',
		before: {
			value: 'No permit',
			summary: '2 jobs need attention',
			answer:
				'The insurance certificate for Mill Road expired yesterday. The depot permit is still missing. City Hall has everything on file.',
		},
		after: {
			value: 'All clear',
			summary: '1 job needs attention',
			answer:
				'Just Mill Road. Its insurance certificate expired yesterday. The depot permit is now on file.',
		},
	},
	{
		name: 'Onboarding',
		request:
			'When a customer signs, open the job and get the crew the name of someone who can let them in.',
		when: 'When sales closes a deal in HubSpot, Kody starts a project from the signed quote and checks what the crew still needs.',
		title: 'Parkside kickoff',
		rows: [
			['Project folder', 'Created'],
			['Site contact', 'Mara Bell'],
		],
		item: 'Site access',
		question: 'Who’s letting us in at Parkside?',
		action: 'Add Mara’s reply',
		before: {
			value: 'Requested',
			summary: 'Waiting for access details',
			answer:
				'Mara Bell is our contact. We’ve asked her which entrance to use and when she can meet us.',
		},
		after: {
			value: 'West gate, 8 a.m.',
			summary: 'Ready for the crew',
			answer:
				'Mara Bell will meet the crew at the west gate at 8 a.m. Her instructions are in the Parkside folder.',
		},
	},
] as const

type Workflow = (typeof workflows)[number]

function JobFolder({ workflow }: { workflow: Workflow }) {
	const [changes, setChanges] = useState<
		Partial<Record<Workflow['name'], boolean>>
	>({})
	const resolved = changes[workflow.name]
	const result = resolved ? workflow.after : workflow.before
	return (
		<div css={folderCss}>
			<div css={folderTabCss}>Acme Construction</div>
			<div css={sheetCss}>
				<Tabs id="business-result" defaultActiveTab="app" size="lg">
					<TabList aria-label="View the result">
						<Tab name="app">App</Tab>
						<Tab name="agent">AI agent</Tab>
					</TabList>
					<TabPanel name="app">
						<div key={workflow.name} css={reportCss}>
							<h3>{workflow.title}</h3>
							<dl>
								{workflow.rows.map(([job, value]) => (
									<div key={job}>
										<dt>{job}</dt>
										<dd>{value}</dd>
									</div>
								))}
								<div>
									<dt>{workflow.item}</dt>
									<dd css={resolved ? matchedCss : missingCss}>
										{result.value}
										{!resolved && (
											<svg
												aria-hidden="true"
												viewBox="0 0 120 38"
												preserveAspectRatio="none"
											>
												<path
													pathLength="1"
													d="M91 4C48 -1 2 5 3 21S57 38 99 32C126 28 122 8 93 5Q77 2 54 5"
												/>
											</svg>
										)}
									</dd>
								</div>
							</dl>
						</div>
					</TabPanel>
					<TabPanel name="agent">
						<div key={workflow.name} css={exchangeCss}>
							<h3>{workflow.question}</h3>
							<p>{result.answer}</p>
						</div>
					</TabPanel>
				</Tabs>
				<div css={resultCss}>
					<p role="status">{result.summary}</p>
					<Button
						type="button"
						variant="secondary"
						size="md"
						onClick={() =>
							setChanges({ ...changes, [workflow.name]: !resolved })
						}
					>
						{resolved ? 'Reset example' : workflow.action}
					</Button>
				</div>
			</div>
		</div>
	)
}

function Office() {
	const [workflow, setWorkflow] = useState<Workflow>(workflows[0])
	return (
		<div css={deskCss}>
			<div css={instructionsCss}>
				<div role="group" aria-label="Choose a workflow" css={pickerCss}>
					{workflows.map((option) => (
						<Button
							key={option.name}
							type="button"
							variant={option === workflow ? 'primary' : 'secondary'}
							aria-pressed={option === workflow}
							onClick={() => setWorkflow(option)}
						>
							{option.name}
						</Button>
					))}
				</div>
				<div key={workflow.name} css={requestCss}>
					<blockquote>“{workflow.request}”</blockquote>
					<p>{workflow.when}</p>
				</div>
			</div>
			<JobFolder workflow={workflow} />
		</div>
	)
}

/** Front elevation from the work order. Each lit bay is one invoiced door. */
function Riverside() {
	return (
		<figure css={planCss}>
			<svg
				viewBox="0 0 520 270"
				fill="none"
				stroke="currentColor"
				aria-hidden="true"
			>
				<defs>
					<pattern
						id="riverside-siding"
						width="5"
						height="5"
						patternUnits="userSpaceOnUse"
					>
						<path d="M0 0v5" opacity=".5" />
					</pattern>
					<pattern
						id="riverside-glass"
						width="14"
						height="12"
						patternUnits="userSpaceOnUse"
					>
						<path d="M14 0H0v12" />
					</pattern>
				</defs>
				<g opacity=".45">
					<path d="M8 220h504M18 224h470M50 229h102m12 0h195m34 0h60M6 81h504M34 109h460M46 25v223M474 24v224M237 16h25M28 99h472" />
					<path strokeDasharray="5 5" d="M130 34v214M260 34v214M390 34v214" />
				</g>
				<path
					d="M46 220V81h428v139M41 81v-6h438v6M46 98h428M41 104h438v6H41zM53 110v110m414-110v110"
					strokeWidth="1.7"
				/>
				{[130, 260, 390].map((center) => (
					<g key={center} transform={`translate(${center} 0)`}>
						<path d="M-65 75 57 28v47M-58 75 52 33v42M-59 69 60 23l2 5L-63 76M-20 75l72-28M-6 69v6m19-13v13m19-20v20" />
						<path d="M-58 87H58M-55 93H55" opacity=".5" />
						<path d="M-61 110h122v110H-61z" fill="url(#riverside-siding)" />
						<path d="M-44 220v-91h88v91M-47 220v-96h94v96" fill="#10383d" />
						<g css={doorCss} stroke="#ffd196">
							<rect
								x="-40"
								y="133"
								width="80"
								height="87"
								fill="#ffab56"
								fillOpacity=".24"
							/>
							<path d="M-40 144h80m-80 11h80m-80 11h80m-80 11h80m-80 11h80m-80 11h80m-80 11h80" />
							<rect x="-35" y="148" width="70" height="14" fill="#10383d" />
							<rect
								x="-35"
								y="148"
								width="70"
								height="14"
								fill="url(#riverside-glass)"
							/>
						</g>
						<path d="M-5 119h10l-2-4h-6zM-52 220v-22h-4v22m112 0v-22h-4v22" />
						<path d="M-40 232v20m80-20v20m-91-8H51m-96 5 10-10m70 10 10-10" />
					</g>
				))}
			</svg>
			<figcaption>
				<span>Riverside renovation</span>
				<span>3 doors × $1,600</span>
			</figcaption>
		</figure>
	)
}

function ApprovalHistory() {
	return (
		<section css={historyBandCss}>
			<div css={[wrapCss, historyCss]}>
				<div>
					<h2>Who approved the $4,800?</h2>
					<p>
						Acme lets the crew close jobs and the billing lead approve invoices.
						Nobody has to share a QuickBooks login. When a customer calls, the
						office can look up the whole job.
					</p>
				</div>
				<Riverside />
				<ol>
					<li>
						<b>Oct 30</b>
						<span>
							Luis Ortega marked all three loading doors installed at Riverside.
						</span>
					</li>
					<li>
						<b>Nov 1</b>
						<span>
							The billing tool matched the price to purchase order 2481 and
							drafted the invoice.
						</span>
					</li>
					<li>
						<b>Nov 2</b>
						<span>Alex Lee approved the $4,800 draft.</span>
					</li>
				</ol>
			</div>
		</section>
	)
}

function AcmeMark() {
	return (
		<svg viewBox="0 0 56 44" aria-hidden="true" fill="currentColor">
			<path d="M0 41 24 3h9L10 41zM16 41 36 9l5 8-15 24zM32 41l12-19 12 19z" />
		</svg>
	)
}

function FieldworkMark() {
	return (
		<svg
			viewBox="0 0 52 48"
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			strokeWidth="3"
		>
			<path d="M2 23h48M12 22a14 14 0 0 1 28 0M19 22a7 7 0 0 1 14 0M4 30q21 -2 32 13M11 36q9 1 15 9M29 23q9 3 17 12M40 23l9 6M18 23Q34 26 41 40" />
		</svg>
	)
}

function Clients() {
	const [handedOff, setHandedOff] = useState(false)
	return (
		<div css={clientsCss}>
			<div css={accountCss}>
				<h3>
					<AcmeMark />
					Acme Construction
				</h3>
				<blockquote>
					“We bill by the job. We need a purchase order on every invoice.”
				</blockquote>
				<dl>
					<div>
						<dt>Books</dt>
						<dd>Acme’s QuickBooks</dd>
					</div>
					<div>
						<dt>Approves invoices</dt>
						<dd>Alex Lee</dd>
					</div>
					<div>
						<dt>Maintains the tool</dt>
						<dd css={handedOff && matchedCss}>
							{handedOff ? 'Acme’s own team' : 'Northline Studio'}
						</dd>
					</div>
				</dl>
			</div>
			<div css={[accountCss, fieldworkCss]}>
				<h3>
					<FieldworkMark />
					Fieldwork Co.
				</h3>
				<blockquote>
					“We charge a monthly retainer. Flag anything over forty hours.”
				</blockquote>
				<dl>
					<div>
						<dt>Books</dt>
						<dd>Fieldwork’s Xero</dd>
					</div>
					<div>
						<dt>Approves invoices</dt>
						<dd>Sam Rivera</dd>
					</div>
					<div>
						<dt>Maintains the tool</dt>
						<dd>Northline Studio</dd>
					</div>
				</dl>
			</div>
			<div css={handoffCss}>
				<div>
					<h3>Acme hires a developer</h3>
					<p aria-live="polite">
						{handedOff
							? 'Jo turns off the schedule. Acme’s developer turns it back on under their own account and checks the next batch of drafts. Then Alex removes Northline’s access to Acme.'
							: 'Alex gives the new developer access to the billing tool and Acme’s QuickBooks connection. Scheduled runs still use Jo’s account.'}
					</p>
				</div>
				<Button
					type="button"
					variant="secondary"
					size="lg"
					onClick={() => setHandedOff(!handedOff)}
				>
					{handedOff ? 'Reset handoff' : 'Show the handoff'}
				</Button>
			</div>
		</div>
	)
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<div css={sceneCss}>
				<ForHero
					slug="business"
					layout="cinema"
					backdrop={{
						src: '/images/for/business.webp',
						alt: 'A crew member passes a red job folder across the counter to a colleague in the office.',
						position: 'var(--scene-position) center',
					}}
					action="Build a tool for your team"
					onboardingHref={solution.close.onboardingHref}
					lead={solution.lead}
				/>
			</div>

			<ForSection
				id="in-action"
				title="“Can you run that for me again?”"
				lead="Say Jo builds a billing tool for Acme Construction. Even on Jo’s day off, the crew can use it in a browser or ask their own AI agent. Acme decides who can change the rules."
			>
				<Office />
			</ForSection>

			<ApprovalHistory />

			<ForSection
				id="client-spaces"
				tone="panel"
				title="The next client wants it, too"
				lead="Jo’s agency, Northline Studio, can reuse the billing tool for Fieldwork. Each client owns a copy in their own Kody organization and connects their own books."
			>
				<Clients />
			</ForSection>

			<ForSection title="The software between a sale and an invoice">
				<ForLedger {...solution.ledger} />
			</ForSection>

			<ForClose slug="business" {...solution.close} />
		</ForPage>
	)
}

// Keep both faces in the frame, even on a tall tablet or a narrow phone.
const sceneCss: CSSObject = {
	'--scene-position': '72%',
	'@media (min-width: 801px)': {
		'& header > :has(h1)': {
			minHeight: 'clamp(26rem, 45vw, 52rem)',
			paddingBlock: `clamp(${spacing.xl}, 4.5vw, calc(${spacing.xl} * 2.5))`,
		},
		'& header h1': { fontSize: 'min(5vw, 3.8rem)' },
	},
	'@media (max-width: 800px)': {
		'--scene-position': '92%',
		'& header': { '--film-height': 'min(72vw, 32rem)' },
		'& header h1': { fontSize: 'clamp(2rem, 10.4vw, 4rem)' },
	},
}

const pencil = keyframes({ from: { strokeDashoffset: 1 } })
const openFolder = keyframes({
	from: { translate: '0 .7rem', rotate: '1.5deg', opacity: 0.65 },
})
const mark = keyframes({
	from: { backgroundSize: '0% 42%' },
})
const deskCss: CSSObject = {
	'--color-border': 'light-dark(#8a8781, #678487)',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .88fr) minmax(0, 1.12fr)',
	alignItems: 'center',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0,1fr)' },
}
const instructionsCss: CSSObject = {
	display: 'grid',
	alignContent: 'center',
	gap: spacing.xl,
}
const pickerCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
	'--color-primary': 'var(--for-accent)',
	'--color-primary-hover': 'light-dark(#912c0e, #ffb794)',
	'--color-on-primary': 'var(--for-paper)',
	'@media (max-width: 340px)': { gap: spacing.xs },
}
const requestCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	maxWidth: '34rem',
	animation: `${openFolder} .3s ease-out backwards`,
	'& blockquote': {
		fontFamily: typography.fontFamilyDisplay,
		fontSize: 'clamp(1.45rem, 2.3vw, 1.95rem)',
		lineHeight: 1.25,
		fontWeight: 550,
		letterSpacing: '-.015em',
	},
	'& p': { fontSize: '1.06rem', color: colors.textMuted },
}

const folderCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	marginTop: spacing.xl,
	padding: `${spacing.md} ${spacing.md} ${spacing.lg}`,
	background: 'linear-gradient(155deg, #c53d1a, #dc4b1f 43%, #ae2f17)',
	boxShadow: '0 4px 4px #180d0821, 1px 25px 36px -20px #190f0973',
	borderRadius: '0 .5rem .5rem .5rem',
	animation: `${openFolder} .4s cubic-bezier(.18,.72,.3,1) backwards`,
	'&::before': {
		content: '""',
		position: 'absolute',
		zIndex: -1,
		inset: '1.5% 3% 7%',
		rotate: '2.5deg',
		background: 'light-dark(#eadbb9, #375056)',
		boxShadow: '0 2px 6px #0004',
	},
	'@media (max-width: 860px)': {
		maxWidth: '35rem',
		width: '100%',
		justifySelf: 'center',
		boxSizing: 'border-box',
	},
}
const folderTabCss: CSSObject = {
	position: 'absolute',
	left: 0,
	bottom: 'calc(100% - 1px)',
	background: '#c53d1a',
	padding: `${spacing.sm} ${spacing['2xl']} ${spacing.xs} ${spacing.lg}`,
	clipPath: 'polygon(0 0, 88% 0, 100% 100%, 0 100%)',
	borderTopLeftRadius: '.45rem',
	fontWeight: 650,
	color: '#fff',
	fontSize: '.94rem',
	lineHeight: 1.35,
}
const sheetCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.md,
	padding: `clamp(${spacing.lg}, 2.6vw, ${spacing.xl})`,
	background: 'light-dark(oklch(.993 .006 90), oklch(.26 .025 209))',
	boxShadow: '0 1px 4px #26130366',
	'@media (max-width: 360px)': { padding: spacing.md },
	'& h3': {
		fontWeight: 680,
		fontSize: 'clamp(1.4rem, 2.3vw, 1.8rem)',
		lineHeight: 1.2,
		letterSpacing: '-.02em',
	},
}
const rowsCss: CSSObject = {
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) fit-content(52%)',
		alignItems: 'baseline',
		gap: spacing.md,
		borderBottom: '1px solid var(--for-line)',
		paddingBlock: spacing.md,
	},
	'& dd': {
		textAlign: 'right',
		fontWeight: 600,
		fontVariantNumeric: 'tabular-nums',
	},
}
const reportCss: CSSObject = {
	...rowsCss,
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minHeight: '13rem',
	fontSize: '1rem',
	lineHeight: 1.4,
	'& dl': { borderTop: '2px solid currentColor' },
}
const exchangeCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	minHeight: '13rem',
	lineHeight: 1.55,
	'& p': { fontSize: '1.1rem' },
}
const missingCss: CSSObject = {
	position: 'relative',
	color: 'var(--for-accent)',
	'& svg': {
		position: 'absolute',
		pointerEvents: 'none',
		width: '122%',
		height: '170%',
		left: '-11%',
		top: '-35%',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 1.7,
		strokeDasharray: 1,
		animation: `${pencil} .55s .22s ease-out backwards`,
	},
}
const matchedCss: CSSObject = {
	background:
		'linear-gradient(light-dark(#abe3c4,#215d51) 0 100%) left 92% / 100% 42% no-repeat',
	animation: `${mark} .48s ease-out backwards`,
}
const resultCss: CSSObject = {
	display: 'flex',
	gap: spacing.md,
	alignItems: 'center',
	flexWrap: 'wrap',
	justifyContent: 'space-between',
	'& p': { fontWeight: 650, fontSize: '1rem' },
	'& [data-button]': { maxWidth: '100%', whiteSpace: 'normal' },
}

const historyBandCss: CSSObject = {
	background: 'light-dark(#10383d, #0a2025)',
	color: '#fcf7ed',
}
const historyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.08fr)',
	paddingBlock: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 2))`,
	gap: `${spacing.xl} 7%`,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-.03em',
	},
	'& p': {
		fontSize: '1.12rem',
		marginTop: spacing.md,
		color: '#cddfdb',
		maxWidth: '38rem',
	},
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4.2rem 1fr',
		gap: spacing.md,
		borderTop: '1px solid #ffffff38',
		paddingBlock: spacing.md,
	},
	'& b': { color: '#ffd196', fontVariantNumeric: 'tabular-nums' },
	'@media (max-width: 800px)': {
		gridTemplateColumns: 'minmax(0,1fr)',
		gap: spacing.lg,
	},
}
const planCss: CSSObject = {
	color: '#b4d4d1',
	alignSelf: 'center',
	'@media (min-width: 801px)': { gridArea: '1 / 2 / span 2' },
	'& svg': { width: '100%', display: 'block' },
	'& figcaption': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'space-between',
		gap: spacing.sm,
		borderTop: '1px solid currentColor',
		paddingTop: spacing.sm,
		fontFamily: typography.fontFamilyMono,
		fontSize: 'clamp(.78rem,1.2vw,.94rem)',
	},
}
const doorCss: CSSObject = {
	'@supports (animation-timeline: view())': {
		animation: `${keyframes({ from: { opacity: 0.1 } })} linear both`,
		animationTimeline: 'view()',
		animationRange: 'entry 0% entry 100%',
	},
}

const clientsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
	gap: `${spacing['2xl']} 7%`,
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0,1fr)',
		gap: spacing.xl,
	},
}
const accountCss: CSSObject = {
	...rowsCss,
	display: 'grid',
	gridTemplateRows: 'auto 1fr auto',
	gap: spacing.lg,
	borderTop: '2px solid currentColor',
	paddingTop: spacing.lg,
	'& h3': {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.sm,
		fontSize: 'clamp(1.3rem,2.1vw,1.7rem)',
		lineHeight: 1.2,
		letterSpacing: '-.025em',
		fontWeight: 730,
	},
	'& svg': {
		width: '2em',
		height: '1.8em',
		flexShrink: 0,
		color: 'var(--for-accent)',
	},
	'& blockquote': { fontSize: '1.12rem', lineHeight: 1.5, maxWidth: '24rem' },
	'& dt': { color: colors.textMuted },
}
const fieldworkCss: CSSObject = {
	'& h3': {
		fontFamily: 'Georgia, serif',
		fontStyle: 'italic',
		fontWeight: 600,
		fontSize: '1.85rem',
	},
	'& svg': {
		color: 'light-dark(#226252,#8adac5)',
		width: '1.8em',
		height: '1.63em',
	},
}
const handoffCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.lg,
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	background: 'light-dark(#0c3639, #081b1e)',
	color: '#f8f5e9',
	'& > div': { display: 'grid', gap: spacing.sm, maxWidth: '38rem' },
	'& h3': { fontSize: '1.55rem', lineHeight: 1.2, fontWeight: 650 },
	'--color-text': '#f8f5e9',
	'--color-border': '#f8f5e9',
	'--color-surface': '#1a5054',
	'@media (max-width: 700px)': { flexDirection: 'column', alignItems: 'start' },
}
