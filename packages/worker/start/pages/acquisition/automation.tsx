import { css } from '@tokenami/css'
import * as styles from './automation-styles.ts'
import { Button } from '../../components/button.tsx'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { automation } from '#universal/acquisition/automation.ts'
import { acquisitionPageMeta } from '#universal/acquisition/metadata.ts'

const examples = [
	{
		name: 'Release digest',
		request: 'Tell me which releases matter to my project.',
		input: 'GitHub releases + project context',
		steps: [
			{
				kind: 'Code',
				title: 'Collect new releases',
				detail:
					'Read the selected repositories and skip release IDs already processed.',
			},
			{
				kind: 'Judgment',
				title: 'Explain the impact',
				detail:
					'Ask a model which changes affect the project, with links back to the source.',
			},
			{
				kind: 'Code',
				title: 'Format a preview',
				detail:
					'Build the digest and return it for review before enabling Slack posts.',
			},
		],
		output: 'A digest with source links',
		state: 'Processed release IDs',
		review: 'Check the relevance and source links before posting.',
	},
	{
		name: 'Inbox triage',
		request: 'Find the emails that need a thoughtful reply.',
		input: 'Gmail messages + package settings',
		steps: [
			{
				kind: 'Code',
				title: 'Collect matching messages',
				detail:
					'Apply your mailbox query and load the threads that have not been processed.',
			},
			{
				kind: 'Judgment',
				title: 'Draft the response',
				detail:
					'Use the thread and the package’s reply settings to suggest a reply. Flag missing information.',
			},
			{
				kind: 'Code',
				title: 'Save a draft',
				detail:
					'Create a draft for review, keep its ID, and avoid creating another on a repeated run.',
			},
		],
		output: 'Draft replies, ready for review',
		state: 'Thread and draft IDs',
		review: 'You review the wording and choose whether to send.',
	},
	{
		name: 'Weekly report',
		request: 'Show me what changed since last week.',
		input: 'Connected data sources + previous snapshot',
		steps: [
			{
				kind: 'Code',
				title: 'Calculate the changes',
				detail:
					'Fetch the selected data, compare it with the previous snapshot, and calculate deltas.',
			},
			{
				kind: 'Judgment',
				title: 'Investigate what matters',
				detail:
					'Ask a model to explain notable changes. Keep source data beside its interpretation.',
			},
			{
				kind: 'Code',
				title: 'Save the report',
				detail:
					'Store the output and checkpoint so the next report can use the same comparison window.',
			},
		],
		output: 'A report you can check against the data',
		state: 'Snapshot and reporting window',
		review: 'Verify the explanation before acting on the report.',
	},
]
const groups = [
	{
		title: 'Start with the work',
		keys: ['gmail', 'slack', 'scheduledWorkflows'] as const,
	},
	{
		title: 'Give your agents a foundation',
		keys: [
			'customTools',
			'sharedMemory',
			'mcpGateway',
			'claudeIntegrations',
		] as const,
	},
	{
		title: 'Compare your options',
		keys: ['n8nAlternatives', 'composioAlternatives'] as const,
	},
]

export function AutomationPage() {
	const [selected, setSelected] = useState(0)
	const example = examples[selected]!
	return (
		<article className={styles.page}>
			<header className={styles.hero}>
				<h1 className={styles.title}>{automation.title}</h1>
				<div>
					<p className={styles.introLead}>
						Build it with an agent. Keep the parts that work.
					</p>
					<p
						{...css({
							'--margin': 0,
							'--color': 'var(--color_text-muted)',
							'--margin-bottom': 'var(--space_lg)',
						})}
					>
						Kody gives your agents a home for saved code, connected accounts,
						memory, and background work. Decide where each workflow needs
						judgment and where it just needs to run.
					</p>
					<Button href="#try-it" variant="primary" size="lg">
						Build your first workflow ↗
					</Button>
				</div>
			</header>
			<section
				className={styles.anatomy}
				aria-label="Interactive workflow examples"
			>
				<div className={styles.exampleBar}>
					<strong>Example workflow</strong>
					<span className={styles.workflowLabel}>
						Illustration only, nothing runs here.
					</span>
				</div>
				<div
					className={styles.choices}
					role="group"
					aria-label="Choose a workflow"
				>
					{examples.map((item, index) => (
						<Button
							size="sm"
							variant={selected === index ? 'primary' : 'secondary'}
							key={item.name}
							type="button"
							aria-pressed={selected === index ? 'true' : 'false'}
							onClick={() => {
								setSelected(index)
							}}
						>
							{item.name}
						</Button>
					))}
				</div>
				<div
					{...css({
						'--padding': 'var(--space_xl) var(--space_lg) 0',
						'--max-760_padding': 'var(--space_lg) var(--space_md) 0',
					})}
					aria-live="polite"
				>
					<div className={styles.request}>
						<h2 className={styles.requestHeading}>{example.request}</h2>
						<dl className={styles.inputs}>
							<dt className={styles.workflowLabel}>Input</dt>
							<dd className={styles.inputValue}>{example.input}</dd>
							<dt className={styles.workflowLabel}>Saved progress</dt>
							<dd className={styles.inputValue}>{example.state}</dd>
						</dl>
					</div>
					<ol className={styles.pipeline}>
						{example.steps.map((step, index) => (
							<li
								className={styles.step}
								key={step.title}
								data-kind={step.kind}
							>
								<div className={styles.stepTop}>
									<span className={styles.sequence} aria-hidden="true">
										0{index + 1}
									</span>
									<span className={styles.kind}>{step.kind}</span>
								</div>
								<h3 className={styles.subheading}>{step.title}</h3>
								<p className={styles.stepDetail}>{step.detail}</p>
							</li>
						))}
					</ol>
					<div className={styles.result}>
						<span
							{...css({
								'--font-size': '0.8rem',
								'--color': '#d0ddca',
								'--dark_color': 'var(--color_text)',
							})}
						>
							Output
						</span>
						<strong>{example.output}</strong>
						<p
							{...css({
								'--margin': 0,
								'--font-size': '0.8rem',
								'--color': '#d0ddca',
								'--dark_color': 'var(--color_text)',
							})}
						>
							{example.review}
						</p>
					</div>
				</div>
			</section>
			<section className={styles.boundary}>
				<h2 className={styles.sectionHeading}>
					Spend reasoning
					<br />
					where it matters.
				</h2>
				<div>
					<p className={styles.boundaryCopy}>
						You don’t need a model to fetch releases and format links. Figuring
						out which changes affect your project is a better use for it. Keep
						those steps separate so you can check the code and the AI’s answer.
					</p>
					<p className={styles.boundaryCopy}>
						A saved package can run from a job or webhook without a chat
						session. If your code calls a model, you’ll need to account for that
						usage and cost, too.
					</p>
					<SiteLink href="/docs/triggers">
						How jobs and workflows run ↗
					</SiteLink>
				</div>
			</section>
			<nav
				{...css({
					'--border-top': '1px solid var(--color_border)',
					'--padding-block': 'var(--space_2xl)',
				})}
				aria-label="Workflow guides"
			>
				<h2 className={styles.directoryHeading}>Find your starting point.</h2>
				{groups.map((group) => (
					<div className={styles.directoryGroup} key={group.title}>
						<h3 className={styles.groupHeading}>{group.title}</h3>
						<ul className={styles.guideList}>
							{group.keys.map((key) => {
								const page = acquisitionPageMeta[key]
								return (
									<li className={styles.guideItem} key={key}>
										<SiteLink className={styles.guideLink} href={page.path}>
											<span>{page.title}</span>
											<span aria-hidden="true">↗</span>
										</SiteLink>
									</li>
								)
							})}
						</ul>
					</div>
				))}
			</nav>
			<section className={styles.start} id="try-it">
				<div>
					<h2 className={styles.sectionHeading}>
						One useful output.
						<br />
						Then build from there.
					</h2>
					<p
						{...css({
							'--margin': 0,
							'--margin-block': 'var(--space_lg)',
							'--color': 'var(--color_text-muted)',
						})}
					>
						Connect the required accounts, try a manual preview, and test
						failures and repeated runs before adding a schedule.
					</p>
					<Button href="/onboarding" variant="primary" size="lg">
						Get started with Kody ↗
					</Button>
				</div>
				<div
					{...css({
						'--padding-left': 'var(--space_lg)',
						'--border-left': '3px solid var(--color_primary)',
					})}
				>
					<h3 className={styles.subheading}>Copy this prompt to your agent</h3>
					<blockquote
						{...css({ '--margin': 'var(--space_md) 0 var(--space_lg)' })}
					>
						{automation.prompt}
					</blockquote>
					<CopyTextButton
						value={automation.prompt}
						idleLabel="Copy prompt"
						variant="pill"
					/>
				</div>
			</section>
			<div className={styles.reading}>
				{automation.sources.map((source) => (
					<SiteLink key={source.href} href={source.href}>
						{source.label}
					</SiteLink>
				))}
			</div>
		</article>
	)
}
