import { css } from '@tokenami/css'
import * as styles from './n8nAlternatives-styles.ts'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { n8nAlternatives as page } from '#universal/acquisition/n8nAlternatives.ts'
import { routes } from '#universal/routes.ts'

const approaches = [
	{
		name: 'A visual workflow',
		product: 'Build the workflow by describing it.',
		reason:
			'Tell your agent which sources to read, what to change, and where the result should go. Kody keeps the implementation as code you can review and run again.',
		check:
			'Kody uses package code rather than a drag-and-drop workflow canvas.',
		artifact: 'Workflow canvas',
		steps: ['Trigger', 'Fetch releases', 'Filter + group', 'Post to Slack'],
	},
	{
		name: 'Reusable agent tools',
		product: 'Try the job as a Kody package.',
		reason:
			'Choose this when you want to describe work to your agent, keep the working code, and call it again from another connected agent.',
		check:
			'Check the connections, code, runtime limits, and what you need to save between runs.',
		artifact: 'release-digest package',
		steps: [
			'Connected accounts',
			'Reviewed code',
			'Stored progress',
			'Agent or schedule',
		],
	},
	{
		name: 'Internal scripts and apps',
		product: 'Save your script as a Kody tool.',
		reason:
			'Turn a useful script into a package your agents can call. Keep its service connections and progress in Kody, then add a schedule when you need one.',
		check:
			'Review the package code and try a small run before using it for recurring work.',
		artifact: 'Script-based workflow',
		steps: [
			'Script inputs',
			'Fetch + transform',
			'Run history',
			'Internal tool',
		],
	},
] as const

export function N8nAlternativesPage() {
	const [selected, setSelected] = useState(1)
	const approach = approaches[selected]!
	return (
		<article className={styles.page}>
			<header className={styles.opening}>
				<h1 className={styles.title}>{page.title}</h1>
				<div>
					<p className={styles.lead}>
						Build it with your agent, keep it in Kody.
					</p>
					<p
						{...css({
							'--line-height': 1.7,
							'--color': 'var(--color_text-muted)',
							'--font-size': '1.1rem',
							'--max-width': '32rem',
						})}
					>
						Describe the job, let your agent build the code, and keep the
						workflow ready for next time. Your connected accounts, saved
						progress, and schedule stay with it.
					</p>
					<SiteLink
						{...css({
							'--color': 'var(--color_primary-text)',
							'--display': 'inline-block',
							'--margin-top': 'var(--space_md)',
						})}
						href="#choose"
					>
						Find your approach <span aria-hidden="true">↓</span>
					</SiteLink>
				</div>
			</header>

			<section
				className={styles.decision}
				id="choose"
				aria-labelledby="choose-title"
			>
				<div
					{...css({
						'--padding': 'var(--space_2xl) var(--space_2xl) var(--space_2xl) 0',
						'--max-760_padding': 'var(--space_lg) 0',
					})}
				>
					<h2 className={styles.decisionHeading} id="choose-title">
						What are you building?
					</h2>
					<div role="group" aria-label="Choose what you want to maintain">
						{approaches.map((item, index) => (
							// oxlint-disable-next-line kody-custom/prefer-shared-button -- selectable decision row
							<button
								className={styles.decisionButton}
								key={item.name}
								type="button"
								aria-pressed={selected === index ? 'true' : 'false'}
								onClick={() => {
									setSelected(index)
								}}
							>
								{item.name}
								<span aria-hidden="true">↗</span>
							</button>
						))}
					</div>
				</div>
				<div className={styles.recommendation} aria-live="polite">
					<div
						{...css({
							'--margin-bottom': 'var(--space_xl)',
							'--font-family': 'var(--font_mono)',
							'--font-size': '0.8rem',
						})}
						aria-label={`${approach.artifact} example structure`}
					>
						<span
							{...css({
								'--display': 'block',
								'--padding-bottom': 'var(--space_md)',
								'--color': 'var(--color_primary-text)',
							})}
						>
							{approach.artifact}
						</span>
						<ol className={styles.artifactSteps}>
							{approach.steps.map((step) => (
								<li className={styles.artifactStep} key={step}>
									{step}
								</li>
							))}
						</ol>
					</div>
					<h3 className={styles.subheading}>{approach.product}</h3>
					<p className={styles.stepCopy}>{approach.reason}</p>
					<p className={styles.check}>{approach.check}</p>
				</div>
			</section>

			<section
				{...css({
					'--padding-block': 'calc(var(--space_2xl) + var(--space_md))',
					'--max-760_padding-block': 'var(--space_2xl)',
				})}
				aria-labelledby="shortlist-title"
			>
				<h2 className={styles.shortlistHeading} id="shortlist-title">
					Compare the tradeoffs.
				</h2>
				<div
					{...css({
						'--overflow-x': 'auto',
						'--margin-top': 'var(--space_xl)',
					})}
				>
					{/* oxlint-disable-next-line kody-custom/no-raw-table -- the landing page uses custom widths and spacing for the comparison table. */}
					<table
						{...css({
							'--width': '100%',
							'--border-collapse': 'collapse',
							'--line-height': 1.6,
						})}
					>
						<thead>
							<tr>
								{page.sections[0]!.table!.headers.map((heading) => (
									<th
										className={styles.columnHeading}
										scope="col"
										key={heading}
									>
										{heading}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{page.sections[0]!.table!.rows.map((row) => (
								<tr key={row[0]}>
									{row.map((cell, index) =>
										index === 0 ? (
											<th className={styles.rowHeading} scope="row" key={cell}>
												{cell}
											</th>
										) : (
											<td className={styles.comparisonCell} key={cell}>
												{cell}
											</td>
										),
									)}
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p className={styles.notice}>
					<strong>Evaluating Pipedream?</strong> Workflows is closed to new
					signups and is scheduled to shut down March 31, 2027. Connect is
					unaffected.{' '}
					<SiteLink
						className={styles.link}
						href="https://pipedream.com/docs/workflows"
					>
						Read the shutdown notice
					</SiteLink>
					.
				</p>
			</section>

			<section className={styles.trial} aria-labelledby="trial-title">
				<div>
					<h2 className={styles.trialHeading} id="trial-title">
						Build your release digest in Kody.
					</h2>
					<p className={styles.paragraph}>
						Collect GitHub releases, group them by project, and put together a
						Slack digest with links.
					</p>
					<p className={styles.paragraph}>
						Start with a preview, then ask your agent to add a repository or
						change the channel. Save the working version as a package and give
						it a schedule.
					</p>
					<div
						{...css({
							'--margin-top': 'var(--space_xl)',
							'--border': '1px solid var(--color_border)',
							'--padding': 'var(--space_lg)',
							'--background': 'var(--color_surface)',
						})}
					>
						<strong
							{...css({
								'--font-family': 'var(--font_mono)',
								'--font-weight': 'var(--weight_medium)',
							})}
						>
							Release digest
						</strong>
						<dl {...css({ '--margin-bottom': 0, '--font-size': '0.9rem' })}>
							<div className={styles.outputRow}>
								<dt className={styles.outputLabel}>Read from</dt>
								<dd className={styles.outputValue}>
									Selected GitHub repositories
								</dd>
							</div>
							<div className={styles.outputRow}>
								<dt className={styles.outputLabel}>Return first</dt>
								<dd className={styles.outputValue}>
									A preview, without posting
								</dd>
							</div>
							<div className={styles.outputRow}>
								<dt className={styles.outputLabel}>Track in package storage</dt>
								<dd className={styles.outputValue}>Releases already handled</dd>
							</div>
							<div className={styles.outputRow}>
								<dt className={styles.outputLabel}>Enable last</dt>
								<dd className={styles.outputValue}>The recurring schedule</dd>
							</div>
						</dl>
					</div>
				</div>
				<ol
					{...css({
						'--list-style': 'decimal-leading-zero',
						'--padding-left': 'var(--space_xl)',
						'--margin': 0,
					})}
				>
					<li className={styles.evaluationStep}>
						<h3 className={styles.subheading}>Check the first result.</h3>
						<p className={styles.stepCopy}>
							Run manually without posting. Verify the repositories, time
							window, and source links.
						</p>
					</li>
					<li className={styles.evaluationStep}>
						<h3 className={styles.subheading}>Run it again.</h3>
						<p className={styles.stepCopy}>
							Can it recognize releases already handled? Decide what happens to
							that progress when a Slack post fails.
						</p>
					</li>
					<li className={styles.evaluationStep}>
						<h3 className={styles.subheading}>Change the request.</h3>
						<p className={styles.stepCopy}>
							Exclude prereleases, add a repository, and change the destination.
							Review what needs editing.
						</p>
					</li>
					<li className={styles.evaluationStep}>
						<h3 className={styles.subheading}>Break a connection.</h3>
						<p className={styles.stepCopy}>
							Test an expired connection before enabling the schedule. Check how
							much work it takes to recover, too.
						</p>
					</li>
				</ol>
			</section>

			<section className={styles.verdict}>
				<div>
					<h2 className={styles.verdictHeading}>Keep the useful work.</h2>
					{page.sections[2]!.paragraphs.map((text) => (
						<p className={styles.paragraph} key={text}>
							{text}
						</p>
					))}
				</div>
				<div>
					<h2 className={styles.verdictHeading}>
						Keep improving the same workflow.
					</h2>
					{page.sections[3]!.paragraphs.map((text) => (
						<p className={styles.paragraph} key={text}>
							{text}
						</p>
					))}
				</div>
			</section>
			<section className={styles.start} id="try-it">
				<div>
					<h2 className={styles.startHeading}>
						Try the release digest in Kody.
					</h2>
					<p className={styles.paragraph}>
						Connect your agent, then give it this brief. Review the setup and
						permissions before running it.
					</p>
					<SiteLink className={styles.primary} href={routes.onboarding.href()}>
						Connect your agent <span aria-hidden="true">↗</span>
					</SiteLink>
					<SiteLink className={styles.pricing} href={routes.pricing.href()}>
						Check pricing and limits
					</SiteLink>
				</div>
				<div>
					<blockquote
						{...css({
							'--margin': '0 0 var(--space_lg)',
							'--font-size': '1.05rem',
							'--line-height': 1.7,
						})}
					>
						{page.prompt}
					</blockquote>
					<CopyTextButton
						value={page.prompt}
						idleLabel="Copy prompt"
						variant="pill"
					/>
				</div>
			</section>
			<footer {...css({ '--padding-top': 'var(--space_2xl)' })}>
				<h2 className={styles.readingHeading}>Documentation</h2>
				<div className={styles.sources}>
					{page.sources.map((source) => (
						<SiteLink
							className={styles.link}
							key={source.href}
							href={source.href}
						>
							{source.label} <span aria-hidden="true">↗</span>
						</SiteLink>
					))}
				</div>
				<nav className={styles.relatedLinks} aria-label="Related workflows">
					<SiteLink
						className={styles.link}
						href="/use-cases/scheduled-workflows"
					>
						Scheduling a reusable workflow
					</SiteLink>
					<SiteLink
						className={styles.link}
						href="/use-cases/claude-code-custom-tools"
					>
						Building custom agent tools
					</SiteLink>
					<SiteLink
						className={styles.link}
						href="/use-cases/ai-workflow-automation"
					>
						AI workflow automation
					</SiteLink>
				</nav>
			</footer>
		</article>
	)
}
