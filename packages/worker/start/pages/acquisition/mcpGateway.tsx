import { css } from '@tokenami/css'
import * as styles from './mcpGateway-styles.ts'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { mcpGateway } from '#universal/acquisition/mcpGateway.ts'
import { acquisitionPageMeta } from '#universal/acquisition/metadata.ts'

const stages = [
	{
		label: 'Discover',
		operation: 'search',
		request: 'Find a saved tool that lists GitHub releases.',
		response:
			'Found: release-watch\nInput: repository\nOutput: published releases',
		explanation:
			'The agent finds the tool, checks what it needs, and sees what it returns.',
	},
	{
		label: 'Run',
		operation: 'execute',
		request: 'Run release-watch for example/project.',
		response:
			'Repository: example/project\nLatest release: v2.4.0\nPublished: October 8\nChanges: improved export support',
		explanation:
			'The agent runs your saved tool, using the code in the package and access from your connected account.',
	},
	{
		label: 'Switch agents',
		operation: 'search → execute',
		request: 'From another agent: run my release lookup again.',
		response: 'Same account\nSame release-watch package\nSame inputs',
		explanation:
			'Connect another agent to your account and reuse the package. You don’t have to rebuild the tool in the next conversation.',
	},
] as const

export function McpGatewayPage() {
	const [stage, setStage] = useState(0)
	const active = stages[stage] ?? stages[0]
	return (
		<div className={styles.page}>
			<div {...css({ '--max-width': '1120px', '--margin': '0 auto' })}>
				<header>
					<h1 className={styles.title}>{mcpGateway.title}</h1>
					<p
						{...css({
							'--line-height': 1.65,
							'--max-width': '660px',
							'--font-size': '1.15rem',
							'--margin-bottom': 'var(--space_lg)',
						})}
					>
						Connect Claude, Cursor, and Codex to the same tools. Keep the
						workflows you build and their saved progress in your Kody account.
					</p>
					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--align-items': 'center',
							'--gap': 'var(--space_lg)',
						})}
					>
						<SiteLink className={styles.cta} href="/onboarding">
							Connect your agent ↗
						</SiteLink>
						<SiteLink href="#gateway-trace">Follow a tool call ↓</SiteLink>
					</div>
				</header>
				<div
					className={styles.topology}
					aria-label="Claude, Cursor, and Codex connect through Kody search and execute to connected accounts, saved packages, and remote MCP servers"
				>
					<div className={styles.agentPorts}>
						{['Claude', 'Cursor', 'Codex'].map((name) => (
							<div className={styles.port} key={name}>
								{name}
								<span
									{...css({ '--max-700_display': 'none' })}
									aria-hidden="true"
								>
									→
								</span>
							</div>
						))}
					</div>
					<div className={styles.core}>
						<strong
							{...css({
								'--display': 'block',
								'--font-size': '2.5rem',
								'--font-weight': 'var(--weight_medium)',
								'--max-700_font-size': '1.75rem',
							})}
						>
							Kody
						</strong>
						<code className={styles.coreOperation}>search · execute</code>
						<small {...css({ '--line-height': 1.5, '--display': 'block' })}>
							Your account’s tools, code, and memory
						</small>
					</div>
					<div className={styles.servicePorts}>
						{['Connected accounts', 'Saved packages', 'Remote MCP servers'].map(
							(name) => (
								<div className={styles.port} key={name}>
									{name}
								</div>
							),
						)}
					</div>
				</div>
				<section
					className={styles.trace}
					id="gateway-trace"
					aria-label="Example tool lookup and run"
				>
					<div className={styles.traceHeading}>
						<h2 className={styles.sectionHeading}>
							Use the same tool from another agent.
						</h2>
						<small
							{...css({
								'--color': '#c5d1c6',
								'--dark_color': 'var(--color_text)',
							})}
						>
							Example only, no live tool calls
						</small>
					</div>
					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': 'var(--space_sm)',
							'--margin': 'var(--space_md) 0 var(--space_xl)',
						})}
						role="group"
						aria-label="Explore the tool call"
					>
						{stages.map((item, index) => (
							// oxlint-disable-next-line kody-custom/prefer-shared-button -- stage step inside the dark trace mock
							<button
								className={styles.stageButton}
								key={item.label}
								type="button"
								aria-pressed={stage === index ? 'true' : 'false'}
								onClick={() => {
									setStage(index)
								}}
							>
								{index + 1}. {item.label}
							</button>
						))}
					</div>
					<div aria-live="polite">
						<div className={styles.traceBody}>
							<div>
								<code
									{...css({
										'--color': '#d9ee8b',
										'--dark_color': 'var(--color_text)',
										'--font-size': '.9rem',
									})}
								>
									{active.operation}
								</code>
								<p
									{...css({
										'--line-height': 1.45,
										'--font-size': '1.45rem',
										'--margin': 'var(--space_md) 0',
									})}
								>
									{active.request}
								</p>
							</div>
							<div className={styles.response}>
								<pre className={styles.responseCode}>{active.response}</pre>
							</div>
						</div>
						<p className={styles.traceNote}>{active.explanation}</p>
					</div>
				</section>
				<section className={styles.decision}>
					<h2 className={styles.sectionHeading}>
						Bring your tools and workflows together.
					</h2>
					<div>
						<div className={styles.option}>
							<h3 className={styles.subheading}>Connect your MCP tools</h3>
							<p className={styles.optionCopy}>
								Connect your MCP servers to Kody so your agents can discover
								their tools through one account.
							</p>
						</div>
						<div className={styles.option}>
							<h3 className={styles.subheading}>Keep access in one place</h3>
							<p className={styles.optionCopy}>
								Your service connections stay in Kody. Switch agents without
								rebuilding the connections for each workflow.
							</p>
						</div>
						<div className={styles.option}>
							<h3 className={styles.subheading}>Kody</h3>
							<p className={styles.optionCopy}>
								Use Kody when you want to keep the workflow you built with those
								tools. Your agent can combine them in code and save that code
								and its progress in a package.
							</p>
						</div>
					</div>
				</section>
				<section className={styles.ownership}>
					<div>
						<h2 className={styles.sectionHeading}>
							Keep the workflow you built.
						</h2>
						<p className={styles.paragraph}>
							Once your agent has built a workflow around a connected service,
							save it as a package so you can use the code again in the next
							conversation.
						</p>
						<p className={styles.paragraph}>
							If you’re choosing a gateway for a company, check its team
							controls, audit exports, deployment options, and access rules.
							Sharing tools between your own agents doesn’t cover all of those
							needs.
						</p>
					</div>
					<dl {...css({ '--margin': 0 })}>
						<dt className={styles.term}>Integration</dt>
						<dd className={styles.definition}>
							A saved connection that lets Kody use one of your service
							accounts.
						</dd>
						<dt className={styles.term}>Package</dt>
						<dd className={styles.definition}>
							Your code, exports, storage, and optional scheduled jobs.
						</dd>
						<dt className={styles.term}>Remote MCP server</dt>
						<dd className={styles.definition}>
							An existing server Kody connects to. This doesn’t mean hosting an
							arbitrary server process inside a package.
						</dd>
					</dl>
				</section>
				<section className={styles.prompt} id="try-it">
					<h2 className={styles.sectionHeading}>
						Build a release lookup you can take to another agent.
					</h2>
					<p className={styles.promptText}>{mcpGateway.prompt}</p>
					<CopyTextButton value={mcpGateway.prompt} idleLabel="Copy prompt" />
					<p className={styles.promptText}>
						<SiteLink href="/onboarding">
							Connect an agent to get started ↗
						</SiteLink>
					</p>
				</section>
				<div className={styles.reading}>
					<nav aria-label="MCP gateway documentation">
						<h3 className={styles.subheading}>Wire it up</h3>
						{mcpGateway.sources.map((source) => (
							<SiteLink
								className={styles.readingLink}
								key={source.href}
								href={source.href}
							>
								{source.label} ↗
							</SiteLink>
						))}
					</nav>
					<nav aria-label="Related workflows">
						<h3 className={styles.subheading}>Related guides</h3>
						{mcpGateway.related.map((key) => (
							<SiteLink
								className={styles.readingLink}
								key={key}
								href={acquisitionPageMeta[key].path}
							>
								{acquisitionPageMeta[key].title} →
							</SiteLink>
						))}
					</nav>
				</div>
			</div>
		</div>
	)
}
