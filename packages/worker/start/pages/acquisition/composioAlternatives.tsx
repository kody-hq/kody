import { layoutMaxWidths } from '#universal/styles/tokens.ts'
import { css } from '@tokenami/css'
import * as styles from './composioAlternatives-styles.ts'
import { Button } from '../../components/button.tsx'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { composioAlternatives as page } from '#universal/acquisition/composioAlternatives.ts'
import { acquisitionPageMeta } from '#universal/acquisition/metadata.ts'

const architectures = {
	personal: {
		label: 'My own workflows',
		owner: 'Your Kody account',
		input: ['Your GitHub connection', 'Your Slack connection'],
		center: 'Release digest package',
		state: 'Selection rules, formatting, progress',
		output: ['Claude', 'Another MCP client'],
		title: 'Keep the workflow when you switch agents.',
		detail:
			'Kody holds your connected accounts and saved operations outside a single chat. Build the release digest once, then call the same package from another connected agent.',
		link: '/docs/packages-integrations-mcp',
		linkLabel: 'How Kody packages and connections work',
	},
	customer: {
		label: 'Integrations in my product',
		owner: 'Your application',
		input: ['Customer A’s connection', 'Customer B’s connection'],
		center: 'Your application + integration tools',
		state: 'Customer accounts, connections, and tool calls',
		output: ['Customer A’s experience', 'Customer B’s experience'],
		title: 'How will your customers connect their accounts?',
		detail:
			'Composio provides authentication and tool APIs for integrations in your application. Kody brings your own agent workflows together with packages, memory, and schedules. Embedded customer authentication is a different requirement from connecting your own accounts.',
		link: 'https://docs.composio.dev/docs',
		linkLabel: 'Compare Composio’s integration model',
	},
} as const

export function ComposioAlternativesPage() {
	const [selected, setSelected] =
		useState<keyof typeof architectures>('personal')
	const architecture = architectures[selected]
	return (
		<article
			className={styles.page}
			style={{ maxWidth: layoutMaxWidths.extended }}
		>
			<header className={styles.opening}>
				<h1 className={styles.title}>{page.title}</h1>
				<div>
					<p
						{...css({
							'--line-height': 1.35,
							'--font-size': '1.45rem',
							'--font-weight': 'var(--weight_semibold)',
							'--max-760_margin-top': 0,
						})}
					>
						Give your agents more than a connection.
					</p>
					<p
						{...css({
							'--line-height': 1.7,
							'--color': 'var(--color_text-muted)',
							'--max-width': '40ch',
						})}
					>
						Connect your accounts, build useful tools with your agent, and keep
						the code, task defaults, and schedules together in Kody.
					</p>
					<SiteLink className={styles.link} href="#ownership">
						See how it works ↓
					</SiteLink>
				</div>
			</header>
			<section
				id="ownership"
				{...css({
					'--border': '1px solid var(--color_border)',
					'--border-radius': '1rem',
					'--overflow': 'hidden',
					'--scroll-margin-top': '6rem',
				})}
				aria-label="Compare integration ownership"
			>
				<div
					{...css({
						'--display': 'grid',
						'--grid-template-columns': '1fr 1fr',
						'--border-bottom': '1px solid var(--color_border)',
					})}
					role="group"
					aria-label="What are you building?"
				>
					{(
						Object.keys(architectures) as Array<keyof typeof architectures>
					).map((key) => (
						// oxlint-disable-next-line kody-custom/prefer-shared-button -- selectable option row
						<button
							className={styles.choiceButton}
							key={key}
							type="button"
							aria-pressed={selected === key ? 'true' : 'false'}
							onClick={() => {
								setSelected(key)
							}}
						>
							{architectures[key].label}
							<span aria-hidden="true">↗</span>
						</button>
					))}
				</div>
				<div
					{...css({
						'--display': 'grid',
						'--grid-template-columns': '1.2fr 1fr',
						'--max-760_grid-template-columns': '1fr',
						'--max-760_gap': 'var(--space_xl)',
					})}
					aria-live="polite"
				>
					<div
						{...css({
							'--padding': 'var(--space_xl)',
							'--background': 'var(--color_surface)',
							'--max-760_padding': 'var(--space_lg)',
						})}
						aria-label={`${architecture.owner}, illustrative ownership map`}
					>
						<p className={styles.mapTitle}>{architecture.owner}</p>
						<div className={styles.endpoints}>
							{architecture.input.map((item) => (
								<div className={styles.endpoint} key={item}>
									{item}
								</div>
							))}
						</div>
						<div className={styles.connector} aria-hidden="true">
							↓
						</div>
						<div
							{...css({
								'--border': '2px solid var(--color_primary)',
								'--padding': 'var(--space_lg)',
								'--text-align': 'center',
								'--border-radius': '0.5rem',
							})}
						>
							<strong
								{...css({ '--display': 'block', '--font-size': '1.2rem' })}
							>
								{architecture.center}
							</strong>
							<span
								{...css({
									'--display': 'block',
									'--margin-top': 'var(--space_sm)',
									'--color': 'var(--color_text-muted)',
									'--font-size': '0.85rem',
								})}
							>
								{architecture.state}
							</span>
						</div>
						<div className={styles.connector} aria-hidden="true">
							↓
						</div>
						<div className={styles.endpoints}>
							{architecture.output.map((item) => (
								<div className={styles.endpoint} key={item}>
									{item}
								</div>
							))}
						</div>
						<small
							{...css({
								'--display': 'block',
								'--margin-top': 'var(--space_lg)',
								'--color': 'var(--color_text-muted)',
								'--font-size': '0.75rem',
							})}
						>
							Example only, this doesn’t connect any accounts.
						</small>
					</div>
					<div
						{...css({
							'--padding': 'var(--space_2xl) var(--space_xl)',
							'--align-self': 'center',
							'--max-760_padding': '0 var(--space_lg) var(--space_xl)',
						})}
					>
						<h2 className={styles.sectionHeading}>{architecture.title}</h2>
						<p className={styles.explanation}>{architecture.detail}</p>
						<SiteLink className={styles.link} href={architecture.link}>
							{architecture.linkLabel} ↗
						</SiteLink>
					</div>
				</div>
			</section>
			<section
				{...css({
					'--padding': 'calc(var(--space_2xl) + var(--space_xl)) 0',
					'--border-bottom': '1px solid var(--color_border)',
					'--max-760_padding': 'var(--space_2xl) 0',
				})}
			>
				<h2 className={styles.alternativesHeading}>
					Keep building on your connected accounts.
				</h2>
				<dl className={styles.alternativesList}>
					<div>
						<dt className={styles.alternativeTitle}>
							Start with one useful tool
						</dt>
						<dd className={styles.alternativeCopy}>
							Connect a service and ask your agent to build the operation you
							need. Save it as a package so your other agents can use it too.
						</dd>
					</div>
					<div>
						<dt className={styles.alternativeTitle}>
							Add a schedule when it works
						</dt>
						<dd className={styles.alternativeCopy}>
							Run the same package on a schedule, with its connected accounts
							and saved progress.{' '}
							<SiteLink
								className={styles.link}
								href="/use-cases/scheduled-workflows"
							>
								Build a scheduled workflow ↗
							</SiteLink>
						</dd>
					</div>
				</dl>
			</section>
			<section className={styles.evaluation}>
				<div>
					<h2 className={styles.sectionHeading}>
						Try a workflow you can keep.
					</h2>
					<p className={styles.explanation}>
						Start with a GitHub lookup, save the code, then use it from another
						agent. Add a second service when you’re ready to do more.
					</p>
				</div>
				<ol {...css({ '--margin': 0, '--padding-left': 'var(--space_lg)' })}>
					{page.sections[3]!.steps!.map((step) => (
						<li className={styles.evaluationStep} key={step}>
							{step}
						</li>
					))}
				</ol>
			</section>
			<section id="try-it" className={styles.trial}>
				<div>
					<h2 className={styles.sectionHeading}>Try the personal workflow.</h2>
					<p {...css({ '--line-height': 1.7 })}>
						Connect your agent to Kody and try a GitHub lookup, then run the
						same saved tool from another agent.
					</p>
					<Button href="/onboarding" variant="primary" size="lg">
						Get started with Kody
					</Button>
				</div>
				<div
					{...css({
						'--border-left': '2px solid var(--color_primary)',
						'--padding-left': 'var(--space_xl)',
						'--max-760_padding-left': 'var(--space_md)',
					})}
				>
					<p {...css({ '--line-height': 1.7, '--margin-top': 0 })}>
						{page.prompt}
					</p>
					<CopyTextButton value={page.prompt} idleLabel="Copy prompt" />
				</div>
			</section>
			<footer className={styles.references}>
				<div>
					<h2 className={styles.referencesHeading}>Documentation</h2>
					{page.sources.map((source) => (
						<SiteLink
							className={styles.referenceLink}
							key={source.href}
							href={source.href}
						>
							{source.label} ↗
						</SiteLink>
					))}
				</div>
				<nav aria-label="Related use cases">
					<h2 className={styles.referencesHeading}>Related guides</h2>
					{page.related.map((key) => (
						<SiteLink
							className={styles.referenceLink}
							key={key}
							href={acquisitionPageMeta[key].path}
						>
							{acquisitionPageMeta[key].title} ↗
						</SiteLink>
					))}
				</nav>
			</footer>
		</article>
	)
}
