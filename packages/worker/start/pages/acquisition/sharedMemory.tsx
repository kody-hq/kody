import { css } from '@tokenami/css'
import * as styles from './sharedMemory-styles.ts'
import { Button } from '../../components/button.tsx'
import { publicAsset } from '../../public-assets.ts'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { sharedMemory } from '#universal/acquisition/sharedMemory.ts'

const agents = {
	'Claude Code': {
		task: 'Which project do I call Maple?',
		result: 'Maple is your nickname for the customer portal project.',
	},
	Cursor: {
		task: 'What does Maple refer to?',
		result:
			'Your customer portal project, according to the fact you saved in Kody.',
	},
	Codex: {
		task: 'Remind me which project Maple is.',
		result: 'Maple refers to your customer portal project.',
	},
} as const
type Agent = keyof typeof agents

export function SharedMemoryPage() {
	const [selected, setSelected] = useState<Agent>('Claude Code')
	const example = agents[selected]
	return (
		<div className={styles.page}>
			<div className={styles.wrap}>
				<header className={styles.hero}>
					<h1 className={styles.title}>{sharedMemory.title}</h1>
					<div>
						<p className={styles.lead}>
							Give repeatable work a package. Save the leftover facts in memory.
						</p>
						<p className={styles.intro}>
							Keep task behavior in code, with typed inputs and documented
							defaults. Use memory for facts that don’t have a better home, like
							a project nickname your other agents should recognize.
						</p>
						<SiteLink className={styles.button} href="/onboarding">
							Connect your agents <span aria-hidden="true">↗</span>
						</SiteLink>
					</div>
				</header>

				<section className={styles.demo} aria-label="Shared memory example">
					<div className={styles.record}>
						<div
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': 'var(--space_sm)',
								'--font-size': '14px',
							})}
						>
							<img
								src={publicAsset('/logo-64.webp')}
								width={28}
								height={28}
								alt=""
							/>
							<strong>Your Kody memory</strong>
						</div>
						<div className={styles.paper}>
							<span className={styles.paperLabel}>Project nickname</span>
							<p className={styles.paperText}>
								“Maple” is my nickname for
								<br />
								the customer portal project.
							</p>
						</div>
						<p className={styles.account}>
							Available to agents connected to the same Kody account.
						</p>
					</div>
					<div {...css({ '--min-width': '0px' })}>
						<div
							className={styles.agentPicker}
							role="group"
							aria-label="Choose an agent for the memory example"
						>
							{(Object.keys(agents) as Array<Agent>).map((agent) => (
								<Button
									{...css({ '--flex': 1 })}
									size="sm"
									variant={selected === agent ? 'primary' : 'secondary'}
									key={agent}
									type="button"
									aria-pressed={selected === agent ? 'true' : 'false'}
									onClick={() => {
										setSelected(agent)
									}}
								>
									{agent}
								</Button>
							))}
						</div>
						<div
							{...css({
								'--padding': 'var(--space_xl)',
								'--min-height': '310px',
								'--mobile_padding': 'var(--space_lg)',
								'--mobile_min-height': '320px',
							})}
							aria-live="polite"
							aria-atomic="true"
						>
							<p className={styles.request}>{example.task}</p>
							<div className={styles.retrieval}>
								<span {...css({ '--font-size': '25px' })} aria-hidden="true">
									↳
								</span>
								<div>
									<strong
										{...css({
											'--font-size': '12px',
											'--font-weight': 'var(--weight_semibold)',
										})}
									>
										Relevant memory from Kody
									</strong>
									<p
										{...css({
											'--margin': 0,
											'--font-size': '13px',
											'--line-height': 1.6,
											'--margin-top': 'var(--space_xs)',
										})}
									>
										Maple is the customer portal project.
									</p>
								</div>
							</div>
							<p
								{...css({
									'--margin': 0,
									'--font-size': '15px',
									'--line-height': 1.65,
								})}
							>
								{example.result}
							</p>
						</div>
					</div>
				</section>
				<p
					{...css({
						'--margin': 0,
						'--font-size': '12px',
						'--color': 'var(--color_text-muted)',
						'--margin-top': 'var(--space_md)',
					})}
				>
					Example only, these buttons don’t read or change your saved memories.
				</p>

				<section className={styles.boundaries}>
					<div>
						<h2 className={styles.sectionHeading}>
							Choose the right home for context.
						</h2>
						<p className={styles.bodyCopy}>
							Want every release summary to include source links and put
							breaking changes first? Build that into the release-summary
							package so it happens whenever you run it.
						</p>
						<SiteLink className={styles.guideLink} href="/docs/memory">
							Read how Kody memory works ↗
						</SiteLink>
						<p className={styles.bodyCopy}>
							A reply utility can quote the thread automatically. A weather
							utility can have a documented default location. Neither needs an
							agent to remember a separate instruction each time.
						</p>
					</div>
					<dl {...css({ '--margin': 0 })}>
						<dt className={styles.contextLabel}>
							In package code and documentation
						</dt>
						<dd className={styles.contextDescription}>
							Repeatable steps, output rules, typed inputs, and task defaults.
						</dd>
						<dt className={styles.contextLabel}>In your Kody memory</dt>
						<dd className={styles.contextDescription}>
							Facts that don’t already belong in a package or another system,
							like a project nickname or how you know someone.
						</dd>
						<dt className={styles.contextLabel}>
							In your repository or client
						</dt>
						<dd className={styles.contextDescription}>
							Local instructions and conversation history. Connecting Kody
							doesn’t synchronize every chat.
						</dd>
						<dt className={styles.contextLabel}>
							In package storage or secrets
						</dt>
						<dd className={styles.contextDescription}>
							A workflow’s last processed item belongs in storage. API
							credentials belong in secrets or integrations.
						</dd>
					</dl>
				</section>
			</div>

			<section className={styles.control}>
				<div className={styles.controlGrid}>
					<h2 className={styles.sectionHeading}>
						You decide
						<br />
						what sticks.
					</h2>
					<div>
						<p className={styles.controlCopy}>
							The agent checks related memories before it saves, updates, or
							deletes a fact. You can review and export what’s been saved.
						</p>
						<p className={styles.controlCopy}>
							Kody finds a few relevant memories when your agent searches or
							runs code with task context. It doesn’t load everything, so a
							saved fact won’t necessarily show up in every response.
						</p>
						<p className={styles.controlCopy}>
							Shared memory here means your own connected agents. It doesn’t
							automatically share your private context with other people.
						</p>
						<SiteLink className={styles.guideLink} href="/docs/agent-guidance">
							Separate shared context from agent instructions ↗
						</SiteLink>
					</div>
				</div>
			</section>

			<div className={styles.wrap}>
				<section className={styles.trySection} id="try-it">
					<div>
						<h2 className={styles.sectionHeading}>
							Save a fact, then try another agent.
						</h2>
						<ol
							{...css({
								'--padding-left': 'var(--space_lg)',
								'--line-height': 1.7,
								'--margin-top': 'var(--space_lg)',
							})}
						>
							<li className={styles.tryStep}>
								Connect two agents to your Kody account.
							</li>
							<li className={styles.tryStep}>
								Give the first agent this prompt.
							</li>
							<li className={styles.tryStep}>
								Ask the second to retrieve the project nickname you saved.
							</li>
						</ol>
						<p className={styles.bodyCopy}>
							Change the fact and verify it again, or delete the test memory
							when you’re done.
						</p>
						<SiteLink className={styles.guideLink} href="/onboarding">
							Set up your Kody account ↗
						</SiteLink>
					</div>
					<div className={styles.prompt}>
						<p className={styles.bodyCopy}>{sharedMemory.prompt}</p>
						<CopyTextButton
							value={sharedMemory.prompt}
							idleLabel="Copy prompt"
							variant="secondary"
						/>
					</div>
				</section>
				<nav className={styles.related} aria-label="Related memory workflows">
					<SiteLink
						className={styles.relatedLink}
						href="/use-cases/mcp-gateway"
					>
						Connect agents through one MCP gateway{' '}
						<span aria-hidden="true">↗</span>
					</SiteLink>
					<SiteLink
						className={styles.relatedLink}
						href="/use-cases/claude-code-custom-tools"
					>
						Carry reusable tools between agents{' '}
						<span aria-hidden="true">↗</span>
					</SiteLink>
					<SiteLink className={styles.relatedLink} href="/integrations/claude">
						Choose your Claude integration <span aria-hidden="true">↗</span>
					</SiteLink>
				</nav>
			</div>
		</div>
	)
}
