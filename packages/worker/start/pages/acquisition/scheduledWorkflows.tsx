import { css } from '@tokenami/css'
import * as styles from './scheduledWorkflows-styles.ts'
import { Button } from '../../components/button.tsx'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { scheduledWorkflows as page } from '#universal/acquisition/scheduledWorkflows.ts'
import { routes } from '#universal/routes.ts'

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
		<article className={styles.page}>
			<header className={styles.opening}>
				<div>
					<h1 className={styles.title}>{page.title}</h1>
					<p className={styles.lead}>
						Get the report working, then give it a schedule. Kody runs the saved
						code and keeps its progress with the package.
					</p>
					<Button href={routes.onboarding.href()} variant="primary" size="lg">
						Build your first scheduled job
					</Button>
				</div>
				<div
					className={styles.calendar}
					aria-label="Example weekly job schedule"
				>
					<div className={styles.calendarTop}>
						<span>weekly-report</span>
						<span>America/Denver</span>
					</div>
					<div
						{...css({
							'--display': 'grid',
							'--grid-template-columns': 'repeat(7, minmax(0, 1fr))',
							'--padding': 'var(--space_lg) var(--space_sm)',
							'--gap': 'var(--space_xs)',
						})}
					>
						{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => {
							const [dayClass, dayStyle] = styles.calendarDay({
								due: index === 4,
							})
							return (
								<div key={index} className={dayClass} style={dayStyle}>
									<span>{day}</span>
									<strong className={styles.date}>{index + 5}</strong>
									{index === 4 ? (
										<small {...css({ '--font-size': '0.65rem' })}>08:00</small>
									) : null}
								</div>
							)
						})}
					</div>
					<div className={styles.calendarBottom}>
						<span className={styles.dot} />
						Friday arrives. Your package runs.
					</div>
				</div>
			</header>

			<section
				{...css({
					'--padding':
						'var(--space_xl) 0 calc(var(--space_2xl) + var(--space_lg))',
				})}
				aria-labelledby="schedule-demo-title"
			>
				<div className={styles.benchHeading}>
					<h2 className={styles.sectionHeading} id="schedule-demo-title">
						What happened while you were away?
					</h2>
					<p className={styles.benchCaption}>
						Interactive example, no jobs run here.
					</p>
				</div>
				<div
					{...css({
						'--border': '1px solid var(--color_border)',
						'--background': 'var(--color_surface)',
					})}
				>
					<div className={styles.scheduleBar}>
						<div className={styles.scheduleInfo}>
							<strong>weekly-report</strong>
							<span className={styles.scheduleLabel}>Package job</span>
						</div>
						<fieldset
							{...css({ '--margin': 0, '--padding': 0, '--border': '0px' })}
						>
							<legend
								{...css({
									'--font-size': '0.8rem',
									'--color': 'var(--color_text-muted)',
									'--margin-bottom': 'var(--space_sm)',
								})}
							>
								Example schedule
							</legend>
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
						<div className={styles.scheduleInfo}>
							<code
								{...css({
									'--font-family': 'var(--font_mono)',
									'--font-size': '1.15rem',
								})}
							>
								{cadence === 'weekly' ? '0 8 * * 5' : '0 8 * * *'}
							</code>
							<span className={styles.scheduleLabel}>
								08:00 · America/Denver
							</span>
						</div>
					</div>
					<div
						{...css({
							'--display': 'grid',
							'--grid-template-columns': '18rem 1fr',
							'--between-540-850_grid-template-columns': '14rem 1fr',
							'--max-540_grid-template-columns': '1fr',
						})}
					>
						<div
							{...css({
								'--border-right': '1px solid var(--color_border)',
								'--max-540_border-right': '0px',
							})}
							role="group"
							aria-label="Inspect an example run"
						>
							{runs.map((item, index) => (
								// oxlint-disable-next-line kody-custom/prefer-shared-button -- selectable run row
								<button
									className={styles.runButton}
									key={item.label}
									type="button"
									aria-pressed={selected === index ? 'true' : 'false'}
									onClick={() => {
										setSelected(index)
									}}
								>
									<span className={styles.runTime}>{item.time}</span>
									<strong {...css({ '--font-size': '0.95rem' })}>
										{item.label}
									</strong>
									<span aria-hidden="true">↗</span>
								</button>
							))}
						</div>
						<div className={styles.runDetail} aria-live="polite">
							<div>
								<span
									{...css({
										'--font-size': '0.8rem',
										'--color': 'var(--color_text-muted)',
									})}
								>
									Output
								</span>
								<h3 className={styles.outputTitle}>{run.output}</h3>
								<p
									{...css({
										'--margin': 0,
										'--line-height': 1.7,
										'--font-size': '0.95rem',
										'--color': 'var(--color_text-muted)',
									})}
								>
									{run.message}
								</p>
							</div>
							<ol
								{...css({
									'--margin': 0,
									'--padding-left': 'var(--space_lg)',
									'--font-size': '0.85rem',
								})}
							>
								{run.steps.map((step) => (
									<li className={styles.runStep} key={step}>
										{step}
									</li>
								))}
							</ol>
						</div>
					</div>
				</div>
			</section>

			<section className={styles.splitSection}>
				<div>
					<h2 className={styles.sectionHeading}>
						Does this need another agent run?
					</h2>
					<p className={styles.sectionCopy}>
						If the task needs a new decision each time, let an agent work
						through it. If you’ve already built the code, a Kody job can run it
						again.
					</p>
				</div>
				<div>
					<div className={styles.choice}>
						<h3 className={styles.choiceHeading}>
							“Investigate what changed.”
						</h3>
						<p className={styles.choiceCopy}>
							Your package can call a model when the work needs judgment, such
							as summarizing new information or deciding which updates belong in
							a report.
						</p>
					</div>
					<div className={styles.choice}>
						<h3 className={styles.choiceHeading}>“Run the report we built.”</h3>
						<p className={styles.choiceCopy}>
							A Kody package job runs your saved code, with its connected
							accounts and stored progress. It uses a model only when your code
							calls one.
						</p>
					</div>
					<SiteLink className={styles.link} href="/docs/triggers">
						Set up a Kody schedule ↗
					</SiteLink>
				</div>
			</section>

			<section className={styles.splitSection}>
				<div>
					<h2 className={styles.sectionHeading}>
						A schedule belongs with the code.
					</h2>
					<p className={styles.sectionCopy}>
						Add the job to your package, leave the schedule off while you test
						it, then turn it on when you’re happy with the result.
					</p>
					<ol
						{...css({
							'--padding-left': 'var(--space_lg)',
							'--margin-block': 'var(--space_xl)',
						})}
					>
						<li className={styles.setupStep}>
							<strong>Choose the dates to include.</strong> Choose the sources,
							output destination, and what happens when a source is unavailable.
						</li>
						<li className={styles.setupStep}>
							<strong>Run a small preview.</strong> Run the job once and check
							what it creates or changes before putting it on a schedule.
						</li>
						<li className={styles.setupStep}>
							<strong>Save your progress.</strong> Store progress in the package
							so the next run knows where to start.
						</li>
					</ol>
					<SiteLink className={styles.link} href="/docs/triggers">
						Read the jobs and triggers documentation ↗
					</SiteLink>
				</div>
				<div
					{...css({
						'--min-width': '0px',
						'--background': 'var(--color_surface)',
						'--border': '1px solid var(--color_border)',
						'--align-self': 'start',
					})}
				>
					<div className={styles.manifestHeading}>
						package.json{' '}
						<span {...css({ '--color': 'var(--color_text-muted)' })}>
							Disabled example
						</span>
					</div>
					<pre className={styles.manifestCode}>
						<code>{page.sections.find((section) => section.code)?.code}</code>
					</pre>
					<p className={styles.manifestNote}>
						The entry file must exist. Set your timezone before turning the job
						on.
					</p>
				</div>
			</section>

			<section className={styles.trigger}>
				<h2 className={styles.sectionHeading}>Not everything needs a clock.</h2>
				<dl
					{...css({
						'--margin': 0,
						'--display': 'grid',
						'--gap': 'var(--space_lg)',
					})}
				>
					<div>
						<dt className={styles.triggerName}>An event just happened</dt>
						<dd className={styles.triggerDescription}>
							Use a webhook to start work when another service sends an event,
							or a subscription for events inside Kody.
						</dd>
					</div>
					<div>
						<dt className={styles.triggerName}>The work outlasts a request</dt>
						<dd className={styles.triggerDescription}>
							Use a durable workflow for work that takes longer than a single
							request can stay open.
						</dd>
					</div>
				</dl>
			</section>

			<section className={styles.splitSection} id="try-it">
				<div>
					<h2 className={styles.sectionHeading}>
						Your next Friday report starts here.
					</h2>
					<p className={styles.startCopy}>
						Connect your agent to Kody and give it this prompt. Review the
						manual result before enabling the schedule.
					</p>
					<Button href={routes.onboarding.href()} variant="primary" size="lg">
						Connect your agent
					</Button>
				</div>
				<div>
					<blockquote className={styles.prompt}>{page.prompt}</blockquote>
					<CopyTextButton
						value={page.prompt}
						idleLabel="Copy prompt"
						variant="pill"
					/>
				</div>
			</section>
			<nav className={styles.closingLinks} aria-label="Continue building">
				<SiteLink
					className={styles.link}
					href="/use-cases/ai-workflow-automation"
				>
					AI workflow automation
				</SiteLink>
				<SiteLink className={styles.link} href="/integrations/slack">
					Deliver a report to Slack
				</SiteLink>
				<SiteLink className={styles.link} href="/compare/n8n-alternatives">
					Compare n8n alternatives
				</SiteLink>
				<SiteLink className={styles.link} href="/pricing">
					Kody pricing and limits
				</SiteLink>
			</nav>
		</article>
	)
}
