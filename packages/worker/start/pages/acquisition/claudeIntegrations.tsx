import { css } from '@tokenami/css'
import * as styles from './claudeIntegrations-styles.ts'
import { Button } from '../../components/button.tsx'
import { publicAsset } from '../../public-assets.ts'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { claudeIntegrations as page } from '#universal/acquisition/claudeIntegrations.ts'

const clients = ['Claude', 'Claude Code', 'Another MCP agent'] as const
const methods = [
	{
		name: 'Connected accounts',
		task: 'I need one service in Claude.',
		description:
			'Connect the services you use to Kody, then ask Claude to work with them from your conversation.',
		check:
			'Your service connections stay in Kody, ready for your other connected agents too.',
		href: '/docs/packages-integrations-mcp',
		link: 'Connect your accounts',
	},
	{
		name: 'MCP tools',
		task: 'I want to connect my MCP tools.',
		description:
			'Connect an MCP server to Kody and let your agents discover and use its tools through the same account.',
		check:
			'Combine those tools with saved package code when a task takes more than one call.',
		href: '/docs/connect-your-agent',
		link: 'Read the connection guide',
	},
	{
		name: 'Kody',
		task: 'I want to keep using what I build.',
		description:
			'Connect your agents to the same Kody account. Keep useful behavior in packages, facts without a better home in memory, and service connections in one place.',
		check:
			'Connect the service separately, then test the specific operation you need.',
		href: '/onboarding',
		link: 'Connect to Kody',
	},
]

export function ClaudeIntegrationsPage() {
	const [client, setClient] = useState(0)
	const [method, setMethod] = useState(2)
	return (
		<article className={styles.page}>
			<header className={styles.opening}>
				<h1 className={styles.title}>{page.title}</h1>
				<div>
					<p className={styles.openingText}>
						Start in Claude, then use what you built from your other agents,
						too. Kody keeps your saved tools, accounts, and facts in one place.
					</p>
					<Button href="/onboarding" variant="primary" size="lg">
						Connect Claude to Kody ↗
					</Button>
					<SiteLink
						{...css({
							'--color': 'var(--color_primary-text)',
							'--display': 'block',
							'--margin-top': 'var(--space_lg)',
							'--font-size': '0.9rem',
						})}
						href="#choose"
					>
						Find the right connection ↓
					</SiteLink>
				</div>
			</header>

			<section
				{...css({
					'--border': '1px solid var(--color_border)',
					'--border-radius': '12px',
					'--overflow': 'hidden',
					'--background': 'var(--color_surface)',
				})}
				aria-label="Example of saved resources across agents"
			>
				<div className={styles.boardTop}>
					<strong>Your agents change. Your saved work stays.</strong>
					<span
						{...css({
							'--color': 'var(--color_text-muted)',
							'--font-size': '0.8rem',
							'--white-space': 'nowrap',
						})}
					>
						Interactive example
					</span>
				</div>
				<div
					{...css({
						'--display': 'grid',
						'--grid-template-columns': '1.2fr 1fr',
						'--max-760_grid-template-columns': '1fr',
						'--max-760_gap': 0,
					})}
				>
					<div className={styles.agentSide}>
						<div
							{...css({
								'--display': 'flex',
								'--flex-wrap': 'wrap',
								'--gap': 'var(--space_sm)',
								'--margin-bottom': 'var(--space_lg)',
							})}
							role="group"
							aria-label="Choose an example agent"
						>
							{clients.map((name, index) => (
								<Button
									size="xs"
									variant={client === index ? 'primary' : 'secondary'}
									key={name}
									type="button"
									aria-pressed={client === index ? 'true' : 'false'}
									onClick={() => {
										setClient(index)
									}}
								>
									{name}
								</Button>
							))}
						</div>
						<div className={styles.agentWindow} aria-live="polite">
							<span
								{...css({
									'--font-family': 'var(--font_mono)',
									'--font-size': '0.8rem',
									'--color': 'var(--color_text-muted)',
								})}
							>
								{clients[client]}
							</span>
							<p
								{...css({
									'--line-height': 1.5,
									'--font-size': '1.3rem',
									'--margin': 'var(--space_md) 0 var(--space_lg)',
								})}
							>
								{client === 0
									? 'Save this weekly report workflow in Kody so I can use it again.'
									: client === 1
										? 'Find my weekly report package in Kody. Let’s improve the output.'
										: 'Find my weekly report package and run it with its documented defaults.'}
							</p>
							<p
								{...css({
									'--line-height': 1.7,
									'--color': 'var(--color_primary-text)',
									'--font-size': '0.85rem',
									'--margin': 0,
								})}
							>
								{client === 0
									? 'Create a reusable package'
									: client === 1
										? 'Find and revise the saved package'
										: 'Find and run the saved package'}
							</p>
						</div>
						<p
							{...css({
								'--line-height': 1.7,
								'--font-size': '0.8rem',
								'--margin-bottom': 0,
								'--color': 'var(--color_text-muted)',
							})}
						>
							Each agent connects to the same Kody account.
						</p>
					</div>
					<div
						{...css({
							'--padding': 'var(--space_xl)',
							'--background': 'var(--color_primary-softest)',
							'--max-760_padding': 'var(--space_lg)',
						})}
					>
						<div
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': 'var(--space_md)',
								'--margin-bottom': 'var(--space_lg)',
							})}
						>
							<img
								src={publicAsset('/logo-64.webp')}
								width={32}
								height={32}
								alt=""
							/>
							<strong>Your Kody account</strong>
						</div>
						<dl {...css({ '--margin': 0 })}>
							<div className={styles.resourceRow}>
								<dt className={styles.resourceLabel}>Package</dt>
								<dd className={styles.resourceValue}>
									weekly-report
									<span className={styles.resourceHint}>
										Saved instructions and code
									</span>
								</dd>
							</div>
							<div className={styles.resourceRow}>
								<dt className={styles.resourceLabel}>Package defaults</dt>
								<dd className={styles.resourceValue}>
									Report format
									<span className={styles.resourceHint}>
										Defined with the report’s code
									</span>
								</dd>
							</div>
							<div className={styles.resourceRow}>
								<dt className={styles.resourceLabel}>Connection</dt>
								<dd className={styles.resourceValue}>
									Your service account
									<span className={styles.resourceHint}>
										Access to the service
									</span>
								</dd>
							</div>
						</dl>
						<p
							{...css({
								'--line-height': 1.7,
								'--margin': 'var(--space_md) 0 0',
								'--font-size': '0.85rem',
								'--color': 'var(--color_text-muted)',
							})}
						>
							Your chats stay in the app where you had them. Your other agents
							can use the tools and context you save in Kody.
						</p>
					</div>
				</div>
			</section>

			<section
				id="choose"
				{...css({
					'--padding-block': 'calc(var(--space_2xl) + var(--space_xl))',
					'--max-760_padding-block': 'var(--space_2xl)',
				})}
			>
				<div className={styles.chooserHeading}>
					<h2 className={styles.sectionHeading}>What are you connecting?</h2>
					<p
						{...css({
							'--line-height': 1.7,
							'--margin': 0,
							'--color': 'var(--color_text-muted)',
						})}
					>
						Connect your accounts, bring your MCP tools, and keep the workflows
						you build in Kody.
					</p>
				</div>
				<div className={styles.decisionLayout}>
					<div role="group" aria-label="Choose your integration need">
						{methods.map((item, index) => (
							// oxlint-disable-next-line kody-custom/prefer-shared-button -- selectable decision row
							<button
								className={styles.decisionButton}
								key={item.name}
								type="button"
								aria-pressed={method === index ? 'true' : 'false'}
								onClick={() => {
									setMethod(index)
								}}
							>
								<span>{item.task}</span>
								<span aria-hidden="true">↗</span>
							</button>
						))}
					</div>
					<div
						{...css({
							'--padding': 'var(--space_lg) 0',
							'--min-height': '275px',
							'--max-760_min-height': '260px',
						})}
						aria-live="polite"
					>
						<h3 className={styles.subheading}>{methods[method]!.name}</h3>
						<p {...css({ '--line-height': 1.7 })}>
							{methods[method]!.description}
						</p>
						<p
							{...css({
								'--line-height': 1.7,
								'--color': 'var(--color_text-muted)',
								'--font-size': '0.9rem',
							})}
						>
							{methods[method]!.check}
						</p>
						<SiteLink className={styles.link} href={methods[method]!.href}>
							{methods[method]!.link} ↗
						</SiteLink>
					</div>
				</div>
			</section>

			<section className={styles.setup}>
				<h2 className={styles.sectionHeading}>
					Two connections.
					<br />
					One useful test.
				</h2>
				<ol {...css({ '--margin': 0, '--padding-left': 'var(--space_lg)' })}>
					<li className={styles.setupStep}>
						<h3 className={styles.subheading}>Connect Claude to Kody</h3>
						<p className={styles.setupCopy}>
							This gives your agent access to your Kody account. Follow the
							guide for the client you use.
						</p>
						<SiteLink
							className={styles.setupLink}
							href="/docs/connect-your-agent"
						>
							Agent connection guide ↗
						</SiteLink>
					</li>
					<li className={styles.setupStep}>
						<h3 className={styles.subheading}>Connect the service to Kody</h3>
						<p className={styles.setupCopy}>
							A Google or Slack connection supplies that service’s
							authentication. Connecting Claude alone doesn’t grant it access to
							your inbox.
						</p>
						<SiteLink
							className={styles.setupLink}
							href="/docs/packages-integrations-mcp"
						>
							How integrations fit together ↗
						</SiteLink>
					</li>
					<li className={styles.setupStep}>
						<h3 className={styles.subheading}>
							Read something small, then save what helps
						</h3>
						<p className={styles.setupCopy}>
							Try a task that reads data, check that it’s using the right
							account, then save useful code and its defaults in a package. Ask
							a second agent to find what you saved.
						</p>
						<SiteLink className={styles.setupLink} href="/docs/portability">
							What carries between agents ↗
						</SiteLink>
					</li>
				</ol>
			</section>

			<section id="try-it" className={styles.tryIt}>
				<div>
					<h2 className={styles.sectionHeading}>
						Give Claude a starting point.
					</h2>
					<p
						{...css({
							'--line-height': 1.7,
							'--color': 'var(--color_text-muted)',
							'--margin-bottom': 'var(--space_lg)',
						})}
					>
						Use this prompt after connecting your account.
					</p>
					<Button href="/onboarding" variant="primary" size="lg">
						Set up Kody ↗
					</Button>
				</div>
				<div>
					<blockquote
						{...css({
							'--margin': '0 0 var(--space_lg)',
							'--line-height': 1.8,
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
			<nav className={styles.next} aria-label="Related use cases">
				<SiteLink className={styles.link} href="/integrations/gmail">
					Build a Gmail workflow ↗
				</SiteLink>
				<SiteLink className={styles.link} href="/use-cases/shared-agent-memory">
					Keep shared agent memory ↗
				</SiteLink>
				<SiteLink
					className={styles.link}
					href="/use-cases/claude-code-custom-tools"
				>
					Build custom tools for Claude Code ↗
				</SiteLink>
			</nav>
		</article>
	)
}
