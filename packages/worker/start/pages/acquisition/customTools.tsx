import { css } from '@tokenami/css'
import * as styles from './customTools-styles.ts'
import { useState } from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { customTools } from '#universal/acquisition/customTools.ts'

const cases = {
	release: {
		input: 'acme/website',
		output:
			'{\n  "repository": "acme/website",\n  "status": "released",\n  "version": "v1.4.0",\n  "url": "https://github.com/acme/website/releases/tag/v1.4.0"\n}',
	},
	empty: {
		input: 'acme/new-project',
		output:
			'{\n  "repository": "acme/new-project",\n  "status": "no_releases",\n  "version": null,\n  "url": null\n}',
	},
	access: {
		input: 'acme/private-project',
		output:
			'{\n  "repository": "acme/private-project",\n  "status": "access_unavailable",\n  "version": null,\n  "url": null\n}',
	},
} as const

export function CustomToolsPage() {
	const [selected, setSelected] = useState<keyof typeof cases>('release')
	const [caller, setCaller] = useState<'Claude Code' | 'Codex'>('Claude Code')
	const example = cases[selected]
	return (
		<div className={styles.page}>
			<div
				{...css({
					'--max-width': '1200px',
					'--margin': 'auto',
					'--padding':
						'calc(var(--space_2xl) + var(--space_md)) var(--space_2xl) var(--space_2xl)',
					'--max-800_padding': 'var(--space_2xl) var(--space_lg)',
				})}
			>
				<header className={styles.hero}>
					<div>
						<h1 className={styles.title}>{customTools.title}</h1>
						<p
							{...css({
								'--margin': 'var(--space_xl) 0 var(--space_md)',
								'--font-size': '23px',
								'--line-height': '1.45',
								'--max-width': '470px',
							})}
						>
							Got a tool working in Claude Code? Keep it.
						</p>
						<p {...css({ '--margin': 0, '--max-width': '490px' })}>
							Build a tool with Claude Code and save it as a Kody package, then
							use it again in your next session or from another connected agent.
						</p>
						<div className={styles.actions}>
							<SiteLink className={styles.button} href="/onboarding">
								Connect Claude Code ↗
							</SiteLink>
							<SiteLink href="#workbench">Explore a saved tool ↓</SiteLink>
						</div>
					</div>
					<div
						{...css({
							'--padding-top': 'var(--space_xl)',
							'--max-800_max-width': '480px',
							'--max-800_padding-top': 0,
						})}
						aria-label="A conversation becomes a reusable package"
					>
						<p className={styles.request}>
							“Check the latest release for these repositories.”
						</p>
						<div className={styles.connector} aria-hidden="true">
							↓
						</div>
						<div className={styles.packageCard}>
							<span
								{...css({
									'--font-size': '24px',
									'--font-weight': 'var(--weight_semibold)',
								})}
							>
								release-lookup
							</span>
							<code className={styles.code}>
								repositories → release results
							</code>
						</div>
						<div className={styles.connector} aria-hidden="true">
							↓
						</div>
						<div
							{...css({
								'--display': 'flex',
								'--gap': 'var(--space_sm)',
								'--flex-wrap': 'wrap',
							})}
						>
							<span className={styles.caller}>Claude Code</span>
							<span className={styles.caller}>Codex</span>
							<span className={styles.caller}>Other connected agents</span>
						</div>
						<p className={styles.caption}>
							Your connected agents can all use the same saved tool.
						</p>
					</div>
				</header>
				<section
					id="workbench"
					{...css({ '--scroll-margin-top': '40px' })}
					aria-labelledby="workbench-heading"
				>
					<div className={styles.workbenchHeading}>
						<h2 className={styles.sectionHeading} id="workbench-heading">
							Give the next agent
							<br />a tool it can call.
						</h2>
						<p className={styles.workbenchIntro}>
							Try the sample lookup below. It uses example data and won’t call
							GitHub or create a package.
						</p>
					</div>
					<div className={styles.editor}>
						<div className={styles.editorBar}>
							<span
								{...css({
									'--color': '#d3e990',
									'--dark_color': 'var(--color_text)',
									'--font-family': 'monospace',
								})}
							>
								release-lookup
							</span>
							<span>Reads data without changing it</span>
						</div>
						<div
							{...css({
								'--display': 'grid',
								'--grid-template-columns': '0.8fr 1.2fr',
								'--max-800_grid-template-columns': '1fr',
							})}
						>
							<div className={styles.input}>
								<h3 className={styles.subheading}>Input</h3>
								<div
									{...css({
										'--display': 'grid',
										'--gap': 'var(--space_sm)',
										'--margin': 'var(--space_md) 0 var(--space_xl)',
									})}
									role="group"
									aria-label="Choose an example repository"
								>
									{(['release', 'empty', 'access'] as const).map((key) => (
										// oxlint-disable-next-line kody-custom/prefer-shared-button -- option inside the dark editor mock
										<button
											className={styles.editorButton}
											key={key}
											type="button"
											aria-pressed={selected === key ? 'true' : 'false'}
											onClick={() => {
												setSelected(key)
											}}
										>
											{cases[key].input}
										</button>
									))}
								</div>
								<h3 className={styles.subheading}>Caller</h3>
								<div
									{...css({
										'--display': 'flex',
										'--gap': 'var(--space_sm)',
										'--margin-top': 'var(--space_md)',
										'--flex-wrap': 'wrap',
									})}
									role="group"
									aria-label="Choose a calling agent"
								>
									{(['Claude Code', 'Codex'] as const).map((agent) => (
										// oxlint-disable-next-line kody-custom/prefer-shared-button -- option inside the dark editor mock
										<button
											className={styles.editorButton}
											key={agent}
											type="button"
											aria-pressed={caller === agent ? 'true' : 'false'}
											onClick={() => {
												setCaller(agent)
											}}
										>
											{agent}
										</button>
									))}
								</div>
								<p className={styles.callerMessage}>
									{caller === 'Claude Code'
										? 'Find my saved release lookup and check this repository.'
										: 'Use my release lookup package for this repository. Keep the same output format.'}
								</p>
							</div>
							<div
								{...css({
									'--padding': 'var(--space_xl)',
									'--min-width': '0px',
									'--max-800_padding': 'var(--space_lg)',
								})}
								aria-live="polite"
							>
								<h3 className={styles.subheading}>{caller} receives</h3>
								<pre className={styles.outputCode}>
									<code className={styles.code}>{example.output}</code>
								</pre>
								<p
									{...css({
										'--margin': 0,
										'--font-size': '14px',
										'--color': '#c3cfc3',
										'--dark_color': 'var(--color_text)',
									})}
								>
									{selected === 'access'
										? 'You couldn’t access the repository, so you don’t know whether it has releases.'
										: selected === 'empty'
											? 'The lookup worked, this repository just doesn’t have any releases.'
											: 'The next agent gets the same result format, so it can use the tool without rebuilding it.'}
								</p>
							</div>
						</div>
					</div>
				</section>
				<section className={styles.contract}>
					<div>
						<h2 className={styles.sectionHeading}>
							Give your agent code it can run again.
						</h2>
						<p
							{...css({
								'--margin': 'var(--space_lg) 0',
								'--max-width': '460px',
							})}
						>
							Keep your agent instructions for choosing the tool. Save the
							repeatable work in a package and explain what the tool accepts and
							what it returns.
						</p>
						<SiteLink href="/docs/package-authoring">
							Read the package-authoring guide ↗
						</SiteLink>
					</div>
					<dl {...css({ '--margin': 0 })}>
						<div className={styles.contractRow}>
							<dt className={styles.contractTerm}>Inputs</dt>
							<dd className={styles.contractDefinition}>
								Decide which repositories to accept and how to handle an empty
								list.
							</dd>
						</div>
						<div className={styles.contractRow}>
							<dt className={styles.contractTerm}>Results</dt>
							<dd className={styles.contractDefinition}>
								Return the repository, version, release URL, and publication
								time. Separate missing access from no releases.
							</dd>
						</div>
						<div className={styles.contractRow}>
							<dt className={styles.contractTerm}>State and access</dt>
							<dd className={styles.contractDefinition}>
								Keep credentials in account integrations or secrets. Keep track
								of the last completed step in package storage.
							</dd>
						</div>
					</dl>
				</section>
				<section
					{...css({
						'--padding': 'calc(var(--space_2xl) + var(--space_md)) 0',
					})}
				>
					<h2 className={styles.sectionHeading}>
						Test it in a fresh conversation.
					</h2>
					<ol className={styles.lifecycleSteps}>
						<li className={styles.lifecycleStep}>
							<h3 className={styles.subheading}>Get one task working</h3>
							<p className={styles.stepCopy}>
								Connect Claude Code, load the authoring guide, and explore a
								small read-only task through search and execute.
							</p>
						</li>
						<li className={styles.lifecycleStep}>
							<h3 className={styles.subheading}>Save and publish</h3>
							<p className={styles.stepCopy}>
								Describe what goes in and what comes back. Check pagination,
								prereleases, and unavailable services before depending on it.
							</p>
						</li>
						<li className={styles.lifecycleStep}>
							<h3 className={styles.subheading}>Try a fresh conversation</h3>
							<p className={styles.stepCopy}>
								Find and call the package from a second connected agent. Review
								and publish later changes, using owner approval if the package
								is locked.
							</p>
						</li>
					</ol>
					<p className={styles.runtimeNote}>
						Kody has runtime and usage limits. A saved package doesn’t make
						every local binary or long-running server portable.{' '}
						<SiteLink href="/docs/package-lifecycle">
							See the package lifecycle ↗
						</SiteLink>
					</p>
				</section>
				<section id="try-it" className={styles.start}>
					<div>
						<h2 className={styles.sectionHeading}>
							Build your first
							<br />
							reusable tool.
						</h2>
						<p {...css({ '--margin': 'var(--space_lg) 0' })}>
							Connect your agent, then give it this starting prompt.
						</p>
						<SiteLink className={styles.button} href="/onboarding">
							Get started with Kody ↗
						</SiteLink>
					</div>
					<div className={styles.prompt}>
						<p {...css({ '--margin': 'var(--space_lg) 0', '--margin-top': 0 })}>
							{customTools.prompt}
						</p>
						<CopyTextButton
							value={customTools.prompt}
							idleLabel="Copy prompt"
						/>
					</div>
				</section>
				<nav className={styles.next} aria-label="Custom tool resources">
					<SiteLink href="/docs/connect-your-agent">
						Connect your agent ↗
					</SiteLink>
					<SiteLink href="/docs/search-and-execute">
						Search and execute ↗
					</SiteLink>
					<SiteLink href="/use-cases/scheduled-workflows">
						Schedule the working tool ↗
					</SiteLink>
					<SiteLink href="/use-cases/mcp-gateway">
						Connect more tools through MCP ↗
					</SiteLink>
					<SiteLink href="/compare/n8n-alternatives">
						Compare n8n alternatives ↗
					</SiteLink>
				</nav>
			</div>
		</div>
	)
}
