import { css } from '@tokenami/css'
import * as styles from './slack-styles.ts'
import { Button } from '../../components/button.tsx'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { slack } from '#universal/acquisition/slack.ts'
import { acquisitionPageMeta } from '#universal/acquisition/metadata.ts'

const releases = [
	{
		repo: 'acme/web',
		version: 'v2.4.0',
		summary: 'Saved filters for the activity feed',
		id: 'release_104',
	},
	{
		repo: 'acme/api',
		version: 'v1.8.2',
		summary: 'Retry handling for incoming webhooks',
		id: 'release_105',
	},
	{
		repo: 'acme/docs',
		version: 'v3.1.0',
		summary: 'New workspace setup guide',
		id: 'release_106',
	},
]

export function SlackPage() {
	const [selected, setSelected] = useState([true, true, false])
	const [repeated, setRepeated] = useState(false)
	const included = releases.filter((_, index) => selected[index])
	return (
		<article className={styles.page}>
			<header
				{...css({
					'--display': 'grid',
					'--gap': 'var(--space_xl)',
					'--padding-bottom': 'var(--space_2xl)',
				})}
			>
				<h1 className={styles.title}>{slack.title}</h1>
				<div className={styles.heroCopy}>
					<p className={styles.heroText}>
						Put the update together once, then let your saved workflow handle
						the next one. Include the source links and keep track of what’s
						already been posted.
					</p>
					<Button
						{...css({ '--flex-shrink': 0 })}
						href="#try-it"
						variant="primary"
						size="lg"
					>
						Build your Slack workflow
					</Button>
				</div>
			</header>
			<section
				className={styles.digest}
				aria-label="Example GitHub release digest"
			>
				<div className={styles.demoHeading}>
					<strong>Example release digest</strong>
					<span>Sample data. Nothing is sent.</span>
				</div>
				<div
					{...css({
						'--display': 'grid',
						'--grid-template-columns': '300px minmax(0, 1fr)',
						'--max-760_grid-template-columns': '1fr',
						'--max-760_gap': 'var(--space_xl)',
					})}
				>
					<div className={styles.sources}>
						<h2 className={styles.sourceHeading}>Choose the sources</h2>
						<p className={styles.sourceNote}>
							Include a repository in the channel preview.
						</p>
						<div
							{...css({
								'--display': 'grid',
								'--gap': 'var(--space_sm)',
								'--max-760_grid-template-columns': 'repeat(3, minmax(0, 1fr))',
								'--max-760_gap': 'var(--space_xs)',
							})}
							role="group"
							aria-label="Repositories in the digest"
						>
							{releases.map((release, index) => (
								// oxlint-disable-next-line kody-custom/prefer-shared-button -- selectable release row
								<button
									className={styles.sourceButton}
									key={release.id}
									type="button"
									aria-pressed={selected[index] ? 'true' : 'false'}
									onClick={() => {
										setSelected(
											selected.map((value, item) =>
												item === index ? !value : value,
											),
										)
										setRepeated(false)
									}}
								>
									<span className={styles.selection} aria-hidden="true">
										{selected[index] ? '✓' : '+'}
									</span>
									<span>
										<strong>{release.repo}</strong>
										<small className={styles.version}>{release.version}</small>
									</span>
								</button>
							))}
						</div>
						<p className={styles.sourceNote}>
							Published releases only
							<br />
							Already handled items excluded
						</p>
					</div>
					<div
						{...css({
							'--min-width': '0px',
							'--display': 'flex',
							'--flex-direction': 'column',
						})}
						aria-live="polite"
					>
						<div className={styles.channelHeading}>
							<strong># engineering-updates</strong>
							<span
								{...css({
									'--font-size': '0.8rem',
									'--color': '#62716c',
									'--dark_color': 'var(--color_text-muted)',
								})}
							>
								Message preview
							</span>
						</div>
						<div className={styles.message}>
							<span className={styles.avatar} aria-hidden="true">
								k
							</span>
							<div className={styles.messageContent}>
								<strong>
									Kody <span className={styles.appLabel}>APP</span>
								</strong>
								<p
									{...css({
										'--margin': 0,
										'--line-height': 1.75,
										'--font-weight': 'var(--weight_semibold)',
									})}
								>
									Release roundup
								</p>
								{included.length ? (
									<ul className={styles.releaseList}>
										{included.map((release) => (
											<li className={styles.releaseItem} key={release.id}>
												<strong>
													{release.repo} · {release.version}
												</strong>
												<p className={styles.releaseSummary}>
													{release.summary}
												</p>
												<span className={styles.sourceReference}>
													github.com/{release.repo}/releases/tag/
													{release.version}
												</span>
											</li>
										))}
									</ul>
								) : (
									<p {...css({ '--margin': 0, '--line-height': 1.75 })}>
										Select a repository to prepare a digest.
									</p>
								)}
							</div>
						</div>
						<div className={styles.previewFooter}>
							Source links travel with each release.
						</div>
					</div>
				</div>
			</section>
			<section className={styles.checkpoint}>
				<div className={styles.sectionCopy}>
					<h2 className={styles.sectionHeading}>
						The second run matters, too.
					</h2>
					<p className={styles.paragraph}>
						Save which releases you’ve already posted in the package, then try
						running it again with the same releases.
					</p>
					<p className={styles.paragraph}>
						This example assumes the first message was sent and its release IDs
						were saved successfully.
					</p>
					<Button
						size="sm"
						variant="secondary"
						type="button"
						disabled={included.length === 0}
						onClick={() => {
							setRepeated(!repeated)
						}}
					>
						{repeated ? 'Reset example' : 'Simulate the next run'}{' '}
						<span aria-hidden="true">↗</span>
					</Button>
				</div>
				<div
					{...css({
						'--border-top': '2px solid var(--color_text)',
						'--padding-top': 'var(--space_sm)',
					})}
					aria-live="polite"
				>
					<div className={styles.logRow}>
						<span className={styles.logLabel}>Stored release IDs</span>
						<code
							{...css({
								'--white-space': 'pre-wrap',
								'--font-size': '0.85rem',
								'--line-height': 1.7,
							})}
						>
							{included.length
								? included.map((release) => release.id).join('\n')
								: 'none selected'}
						</code>
					</div>
					<div className={styles.logRow}>
						<span className={styles.logLabel}>Next input</span>
						<strong>The same selected releases</strong>
					</div>
					<div
						{...css({
							'--padding': 'var(--space_lg) 0',
							'--border-bottom': '0px',
							'--display': 'grid',
							'--gap': 'var(--space_sm)',
						})}
					>
						<span className={styles.logLabel}>
							{repeated ? 'Next run result' : 'Ready to simulate'}
						</span>
						<strong>
							{repeated
								? 'No new releases. No message.'
								: 'Compare input with saved progress.'}
						</strong>
					</div>
				</div>
				<p className={styles.failureNote}>
					<strong>What if the message sends but saving progress fails?</strong>{' '}
					Decide how the package should check for a previous post before trying
					again. Saving progress alone won’t prevent every duplicate.
				</p>
			</section>
			<section
				{...css({
					'--display': 'grid',
					'--gap': 'var(--space_xl)',
					'--border-top': '1px solid var(--color_border)',
					'--padding-block': 'var(--space_2xl)',
				})}
			>
				<h2 className={styles.sectionHeading}>
					Get your release digest running.
				</h2>
				<ol
					{...css({
						'--list-style': 'none',
						'--counter-reset': 'step',
						'--padding': 0,
						'--margin': 0,
					})}
				>
					<li className={styles.buildStep}>
						<strong>Connect the accounts</strong>
						<p className={styles.buildStepCopy}>
							Choose repositories and a channel your accounts can access. Kody
							doesn’t expand your Slack permissions.
						</p>
					</li>
					<li className={styles.buildStep}>
						<strong>Review one message</strong>
						<p className={styles.buildStepCopy}>
							Return a preview first. Check the time window, source links, and
							exclusions, then approve one test send.
						</p>
					</li>
					<li className={styles.buildStep}>
						<strong>Give the package a schedule</strong>
						<p className={styles.buildStepCopy}>
							After testing retries and empty results, add a package-owned job.
							Use run history to investigate connection and service failures.
						</p>
					</li>
				</ol>
			</section>
			<section className={styles.choice}>
				<h2 className={styles.sectionHeading}>Already using Slack MCP?</h2>
				<div className={styles.sectionCopy}>
					<p className={styles.paragraph}>
						Direct Slack MCP access can give one agent the service’s tools. A
						Kody package adds your saved selection rules, other services’ data,
						and saved progress.
					</p>
					<p className={styles.paragraph}>
						Connecting Slack as an integration and adding a remote MCP server
						are separate setups. Choose the connection your workflow needs.
					</p>
					<SiteLink href="/docs/slack">
						Read the Slack connection guide ↗
					</SiteLink>
				</div>
			</section>
			<section id="try-it" className={styles.start}>
				<div className={styles.sectionCopy}>
					<h2 className={styles.sectionHeading}>
						Try it with your Slack channel.
					</h2>
					<p className={styles.paragraph}>
						Connect your agent to Kody, then use this prompt to start building
						the package.
					</p>
					<Button href="/onboarding" variant="primary" size="lg">
						Connect your agent
					</Button>
				</div>
				<div className={styles.prompt}>
					<blockquote {...css({ '--margin': 0, '--line-height': 1.75 })}>
						{slack.prompt}
					</blockquote>
					<CopyTextButton
						value={slack.prompt}
						idleLabel="Copy prompt"
						variant="pill"
					/>
				</div>
			</section>
			<nav className={styles.reading} aria-label="Slack workflow resources">
				{slack.sources.map((source) => (
					<SiteLink key={source.href} href={source.href}>
						{source.label} ↗
					</SiteLink>
				))}
				{[
					acquisitionPageMeta.scheduledWorkflows,
					acquisitionPageMeta.gmail,
					acquisitionPageMeta.customTools,
				].map((page) => (
					<SiteLink key={page.key} href={page.path}>
						{page.title} ↗
					</SiteLink>
				))}
			</nav>
		</article>
	)
}
