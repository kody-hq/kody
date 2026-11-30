/** @jsxImportSource @emotion/react */
import { Button } from '../../components/button.tsx'
import type { CSSObject } from '@emotion/react'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { scheduledWorkflows as page } from '#universal/acquisition/scheduledWorkflows.ts'
import { routes } from '#universal/routes.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
const runs = [
	{
		label: 'Report ready',
		time: 'Friday · 08:00',
		output: 'weekly-report.md',
		message: 'Sources collected. Report written. Checkpoint saved.',
		steps: [
			'Read the reporting window',
			'Collect connected sources',
			'Write the report',
			'Save the checkpoint',
		],
	},
	{
		label: 'No changes',
		time: 'Previous Friday · 08:00',
		output: 'No new records',
		message:
			'The job completed. Nothing changed in the reporting window, so there is no new report.',
		steps: [
			'Read the reporting window',
			'Collect connected sources',
			'Confirm no new records',
			'Save the checkpoint',
		],
	},
	{
		label: 'Source unavailable',
		time: 'Earlier Friday · 08:00',
		output: 'Report not written',
		message:
			'A source could not be read. Keep the previous checkpoint so a later run can cover the missing window.',
		steps: [
			'Read the reporting window',
			'Source unavailable',
			'Keep previous checkpoint',
			'Inspect before running again',
		],
	},
]
export function ScheduledWorkflowsPage() {
	const [selected, setSelected] = useState(0)
	const [cadence, setCadence] = useState<'weekly' | 'daily'>('weekly')
	const run = runs[selected]!
	return (
		<article css={styles}>
			<header className="opening">
				<div>
					<h1>{page.title}</h1>
					<p className="lead">
						Get the report working, then give it a schedule. Kody runs the saved
						code and keeps its progress with the package.
					</p>
					<Button href={routes.onboarding.href()} variant="primary" size="lg">
						Build your first scheduled job
					</Button>
				</div>
				<div className="calendar" aria-label="Example weekly job schedule">
					<div className="calendar-top">
						<span>weekly-report</span>
						<span>America/Denver</span>
					</div>
					<div className="week">
						{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => (
							<div key={index} className={index === 4 ? 'due' : ''}>
								<span>{day}</span>
								<strong>{index + 5}</strong>
								{index === 4 ? <small>08:00</small> : null}
							</div>
						))}
					</div>
					<div className="calendar-bottom">
						<span className="dot" />
						Friday arrives. Your package runs.
					</div>
				</div>
			</header>

			<section className="workbench" aria-labelledby="schedule-demo-title">
				<div className="bench-heading">
					<h2 id="schedule-demo-title">What happened while you were away?</h2>
					<p>Interactive example, no jobs run here.</p>
				</div>
				<div className="console">
					<div className="schedule-bar">
						<div>
							<strong>weekly-report</strong>
							<span>Package job</span>
						</div>
						<fieldset>
							<legend>Example schedule</legend>
							{(['weekly', 'daily'] as const).map((option) => (
								<Button
									size="sm"
									variant={cadence === option ? 'primary' : 'secondary'}
									key={option}
									type="button"
									aria-pressed={cadence === option ? 'true' : 'false'}
									onClick={() => {
										setCadence(option)
									}}
								>
									{option === 'weekly' ? 'Every Friday' : 'Every day'}
								</Button>
							))}
						</fieldset>
						<div className="cron">
							<code>{cadence === 'weekly' ? '0 8 * * 5' : '0 8 * * *'}</code>
							<span>08:00 · America/Denver</span>
						</div>
					</div>
					<div className="run-layout">
						<div
							className="run-list"
							role="group"
							aria-label="Inspect an example run"
						>
							{runs.map((item, index) => (
								// oxlint-disable-next-line kody-custom/prefer-shared-button -- selectable run row
								<button
									key={item.label}
									type="button"
									aria-pressed={selected === index ? 'true' : 'false'}
									onClick={() => {
										setSelected(index)
									}}
								>
									<span>{item.time}</span>
									<strong>{item.label}</strong>
									<span aria-hidden="true">↗</span>
								</button>
							))}
						</div>
						<div className="run-detail" aria-live="polite">
							<div className="output">
								<span>Output</span>
								<h3>{run.output}</h3>
								<p>{run.message}</p>
							</div>
							<ol>
								{run.steps.map((step) => (
									<li key={step}>{step}</li>
								))}
							</ol>
						</div>
					</div>
				</div>
			</section>

			<section className="decision">
				<div>
					<h2>Does this need another agent run?</h2>
					<p>
						If the task needs a new decision each time, let an agent work
						through it. If you’ve already built the code, a Kody job can run it
						again.
					</p>
				</div>
				<div>
					<div className="choice">
						<h3>“Investigate what changed.”</h3>
						<p>
							Your package can call a model when the work needs judgment, such
							as summarizing new information or deciding which updates belong in
							a report.
						</p>
					</div>
					<div className="choice">
						<h3>“Run the report we built.”</h3>
						<p>
							A Kody package job runs your saved code, with its connected
							accounts and stored progress. It uses a model only when your code
							calls one.
						</p>
					</div>
					<SiteLink href="/docs/triggers">Set up a Kody schedule ↗</SiteLink>
				</div>
			</section>

			<section className="implementation">
				<div>
					<h2>A schedule belongs with the code.</h2>
					<p>
						Add the job to your package, leave the schedule off while you test
						it, then turn it on when you’re happy with the result.
					</p>
					<ol className="setup">
						<li>
							<strong>Choose the dates to include.</strong> Choose the sources,
							output destination, and what happens when a source is unavailable.
						</li>
						<li>
							<strong>Run a small preview.</strong> Run the job once and check
							what it creates or changes before putting it on a schedule.
						</li>
						<li>
							<strong>Save your progress.</strong> Store progress in the package
							so the next run knows where to start.
						</li>
					</ol>
					<SiteLink href="/docs/triggers">
						Read the jobs and triggers documentation ↗
					</SiteLink>
				</div>
				<div className="manifest">
					<div>
						package.json <span>Disabled example</span>
					</div>
					<pre>
						<code>{page.sections.find((section) => section.code)?.code}</code>
					</pre>
					<p>
						The entry file must exist. Set your timezone before turning the job
						on.
					</p>
				</div>
			</section>

			<section className="trigger">
				<h2>Not everything needs a clock.</h2>
				<dl>
					<div>
						<dt>An event just happened</dt>
						<dd>
							Use a webhook to start work when another service sends an event,
							or a subscription for events inside Kody.
						</dd>
					</div>
					<div>
						<dt>The work outlasts a request</dt>
						<dd>
							Use a durable workflow for work that takes longer than a single
							request can stay open.
						</dd>
					</div>
				</dl>
			</section>

			<section className="start" id="try-it">
				<div>
					<h2>Your next Friday report starts here.</h2>
					<p>
						Connect your agent to Kody and give it this prompt. Review the
						manual result before enabling the schedule.
					</p>
					<Button href={routes.onboarding.href()} variant="primary" size="lg">
						Connect your agent
					</Button>
				</div>
				<div>
					<blockquote>{page.prompt}</blockquote>
					<CopyTextButton
						value={page.prompt}
						idleLabel="Copy prompt"
						variant="pill"
					/>
				</div>
			</section>
			<nav className="closing-links" aria-label="Continue building">
				<SiteLink href="/use-cases/ai-workflow-automation">
					AI workflow automation
				</SiteLink>
				<SiteLink href="/integrations/slack">
					Deliver a report to Slack
				</SiteLink>
				<SiteLink href="/compare/n8n-alternatives">
					Compare n8n alternatives
				</SiteLink>
				<SiteLink href="/pricing">Kody pricing and limits</SiteLink>
			</nav>
		</article>
	)
}
const styles: CSSObject = {
	maxWidth: '1180px',
	margin: '0 auto',
	padding: `calc(${spacing['2xl']} + ${spacing.md}) ${spacing.lg} ${spacing['2xl']}`,
	color: colors.text,
	'& *': { boxSizing: 'border-box' },
	'& h1, & h2, & h3, & p': { margin: 0 },
	'& h1, & h2, & h3': { fontFamily: typography.fontFamilyDisplay },
	'& h1': { fontSize: '3.6rem', lineHeight: 1.06, textWrap: 'balance' },
	'& h2': { fontSize: '2.35rem', lineHeight: 1.15, textWrap: 'balance' },
	'& h3': { fontSize: '1.35rem', lineHeight: 1.3 },
	'& p, & li, & dd': { lineHeight: 1.7 },
	'& a:focus-visible, & button:focus-visible': {
		outline: `3px solid ${colors.primaryText}`,
		outlineOffset: '4px',
	},
	'& .opening': {
		display: 'grid',
		gridTemplateColumns: '1.1fr 1fr',
		alignItems: 'center',
		gap: spacing['2xl'],
		paddingBottom: `calc(${spacing['2xl']} + ${spacing.md})`,
	},
	'& .lead': {
		fontSize: '1.2rem',
		maxWidth: '32rem',
		margin: `${spacing.lg} 0 ${spacing.xl}`,
		color: colors.textMuted,
	},
	'& .calendar': {
		border: `1px solid ${colors.border}`,
		background: colors.surface,
		transform: 'rotate(-2deg)',
		boxShadow: '8px 12px 0 rgba(120,120,90,0.1)',
	},
	'& .calendar-top': {
		display: 'flex',
		flexWrap: 'wrap',
		gap: spacing.sm,
		justifyContent: 'space-between',
		padding: spacing.md,
		fontFamily: typography.fontFamilyMono,
		fontSize: '0.75rem',
		borderBottom: `1px solid ${colors.border}`,
	},
	'& .week': {
		display: 'grid',
		gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
		padding: `${spacing.lg} ${spacing.sm}`,
		gap: spacing.xs,
	},
	'& .week > div': {
		display: 'flex',
		flexDirection: 'column',
		alignItems: 'center',
		gap: spacing.md,
		padding: `${spacing.sm} 0.1rem`,
		minHeight: '7rem',
		borderRadius: '2rem',
		fontSize: '0.8rem',
	},
	'& .week strong': {
		fontSize: '1.5rem',
		fontFamily: typography.fontFamilyDisplay,
	},
	'& .week .due': {
		background: colors.primarySoftest,
		color: colors.primaryText,
		outline: `1px solid ${colors.primaryText}`,
	},
	'& .week small': { fontSize: '0.65rem' },
	'& .calendar-bottom': {
		borderTop: `1px solid ${colors.border}`,
		padding: spacing.md,
		display: 'flex',
		alignItems: 'center',
		gap: spacing.sm,
		fontSize: '0.85rem',
	},
	'& .dot': {
		display: 'inline-block',
		width: '0.5rem',
		height: '0.5rem',
		borderRadius: '50%',
		background: colors.primaryText,
	},
	'& .workbench': {
		padding: `${spacing.xl} 0 calc(${spacing['2xl']} + ${spacing.lg})`,
	},
	'& .bench-heading': {
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'end',
		gap: spacing.xl,
		marginBottom: spacing.lg,
	},
	'& .bench-heading p': { fontSize: '0.85rem', color: colors.textMuted },
	'& .console': {
		border: `1px solid ${colors.border}`,
		background: colors.surface,
	},
	'& .schedule-bar': {
		display: 'flex',
		gap: spacing.lg,
		justifyContent: 'space-between',
		alignItems: 'center',
		padding: spacing.lg,
		borderBottom: `1px solid ${colors.border}`,
	},
	'& .schedule-bar > div': { display: 'grid', gap: spacing.sm },
	'& .schedule-bar span': { color: colors.textMuted, fontSize: '0.8rem' },
	'& fieldset': { margin: 0, padding: 0, border: 0 },
	'& legend': {
		fontSize: '0.8rem',
		color: colors.textMuted,
		marginBottom: spacing.sm,
	},
	'& .run-list button[aria-pressed="true"]': {
		background: colors.primarySoftest,
		color: colors.primaryText,
	},
	'& .cron code': {
		fontFamily: typography.fontFamilyMono,
		fontSize: '1.15rem',
	},
	'& .run-layout': { display: 'grid', gridTemplateColumns: '18rem 1fr' },
	'& .run-list': { borderRight: `1px solid ${colors.border}` },
	'& .run-list button': {
		display: 'grid',
		gridTemplateColumns: '1fr auto',
		width: '100%',
		textAlign: 'left',
		padding: spacing.lg,
		gap: spacing.sm,
		border: 0,
		borderBottom: `1px solid ${colors.border}`,
		background: 'transparent',
	},
	'& .run-list button > span:first-child': {
		gridColumn: '1 / -1',
		fontSize: '0.75rem',
		color: colors.textMuted,
	},
	'& .run-list strong': { fontSize: '0.95rem' },
	'& .run-detail': {
		display: 'grid',
		gridTemplateColumns: '1fr 1fr',
		gap: spacing.xl,
		padding: spacing.xl,
		minHeight: '19rem',
	},
	'& .output > span': { fontSize: '0.8rem', color: colors.textMuted },
	'& .output h3': {
		margin: `${spacing.sm} 0 ${spacing.md}`,
		overflowWrap: 'anywhere',
	},
	'& .output p': { fontSize: '0.95rem', color: colors.textMuted },
	'& .run-detail ol': {
		margin: 0,
		paddingLeft: spacing.lg,
		fontSize: '0.85rem',
	},
	'& .run-detail li': { padding: `0 0 ${spacing.md} ${spacing.sm}` },
	'& .run-detail li::marker': { color: colors.primaryText },
	'& .decision, & .implementation, & .start': {
		display: 'grid',
		gridTemplateColumns: '1fr 1fr',
		gap: `calc(${spacing['2xl']} + ${spacing.md})`,
		padding: `calc(${spacing['2xl']} + ${spacing.md}) 0`,
		borderTop: `1px solid ${colors.border}`,
	},
	'& .decision p, & .implementation p, & .start p': {
		marginTop: spacing.md,
		color: colors.textMuted,
	},
	'& .choice': { marginBottom: spacing.xl },
	'& .choice p': { marginTop: spacing.sm },
	'& .setup': { paddingLeft: spacing.lg, marginBlock: spacing.xl },
	'& .setup li': { paddingLeft: spacing.sm, marginBottom: spacing.lg },
	'& .manifest': {
		minWidth: 0,
		background: colors.surface,
		border: `1px solid ${colors.border}`,
		alignSelf: 'start',
	},
	'& .manifest > div': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		padding: spacing.md,
		borderBottom: `1px solid ${colors.border}`,
		fontSize: '0.8rem',
	},
	'& .manifest span': { color: colors.textMuted },
	'& pre': {
		margin: 0,
		padding: spacing.lg,
		overflowX: 'auto',
		fontFamily: typography.fontFamilyMono,
		fontSize: '0.8rem',
		lineHeight: 1.8,
	},
	'& .manifest p': {
		padding: `0 ${spacing.lg} ${spacing.lg}`,
		margin: 0,
		fontSize: '0.8rem',
	},
	'& .trigger': {
		display: 'grid',
		gridTemplateColumns: '1fr 1.5fr',
		gap: spacing['2xl'],
		padding: spacing['2xl'],
		background: colors.primarySoftest,
		marginBottom: `calc(${spacing['2xl']} + ${spacing.md})`,
	},
	'& dl': { margin: 0, display: 'grid', gap: spacing.lg },
	'& dt': { fontWeight: 650, marginBottom: spacing.sm },
	'& dd': { margin: 0, color: colors.textMuted },
	'& .start p': { marginBottom: spacing.lg },
	'& blockquote': {
		margin: `0 0 ${spacing.lg}`,
		lineHeight: 1.8,
		fontSize: '1.1rem',
		borderLeft: `3px solid ${colors.primaryText}`,
		paddingLeft: spacing.lg,
	},
	'& .closing-links': {
		display: 'flex',
		flexWrap: 'wrap',
		gap: `${spacing.md} ${spacing.xl}`,
		paddingTop: spacing.xl,
		borderTop: `1px solid ${colors.border}`,
		fontSize: '0.9rem',
	},
	'@media (max-width: 850px)': {
		'& h1': { fontSize: '2.8rem' },
		'& h2': { fontSize: '2rem' },
		'& .opening': { gap: spacing.xl, gridTemplateColumns: '1fr' },
		'& .calendar': { maxWidth: '34rem', transform: 'none' },
		'& .schedule-bar': { flexWrap: 'wrap' },
		'& .run-layout': { gridTemplateColumns: '14rem 1fr' },
		'& .run-detail': { gridTemplateColumns: '1fr', gap: spacing.md },
		'& .decision, & .implementation, & .start': {
			gap: spacing.xl,
			gridTemplateColumns: '1fr',
		},
		'& .trigger': { gridTemplateColumns: '1fr', padding: spacing.xl },
	},
	'@media (max-width: 540px)': {
		paddingTop: spacing.xl,
		'& h1': { fontSize: '2.35rem' },
		'& h2': { fontSize: '1.8rem' },
		'& .lead': { fontSize: '1.05rem' },
		'& .bench-heading': { display: 'block' },
		'& .bench-heading p': { marginTop: spacing.md },
		'& .run-layout': { gridTemplateColumns: '1fr' },
		'& .run-list': { borderRight: 0 },
		'& .run-list button': { padding: spacing.md },
		'& .run-detail': { padding: spacing.lg, minHeight: '25rem' },
		'& .schedule-bar': { padding: spacing.md },
		'& .calendar-top': { fontSize: '0.65rem' },
		'& .decision, & .implementation, & .start': {
			paddingBlock: spacing['2xl'],
		},
		'& .trigger': { padding: spacing.lg },
		'& pre': { padding: spacing.md, fontSize: '0.7rem' },
	},
}
