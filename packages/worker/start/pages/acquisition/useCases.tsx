import { css } from '@tokenami/css'
import * as styles from './useCases-styles.ts'
import { publicAsset } from '../../public-assets.ts'
import { SiteLink } from '../../components/site-link.tsx'
import { acquisitionPageMeta } from '#universal/acquisition/metadata.ts'

const everyday = [
	{
		key: 'gmail',
		title: 'Get through your inbox.',
		detail:
			'Sort messages, prepare replies, and keep the workflow for tomorrow.',
		symbol: '↗',
		tone: 'mail',
	},
	{
		key: 'slack',
		title: 'Keep your team in the loop.',
		detail:
			'Turn updates from your services into a Slack digest with source links.',
		symbol: '#',
		tone: 'slack',
	},
	{
		key: 'scheduledWorkflows',
		title: 'Let the next run happen.',
		detail:
			'Put the code you built on a schedule, with its progress saved between runs.',
		symbol: '↻',
		tone: 'schedule',
	},
] as const
const tools = [
	{
		key: 'customTools',
		title: 'Custom tools',
		detail: 'Build it with Claude Code. Use it again from any connected agent.',
	},
	{
		key: 'sharedMemory',
		title: 'Shared memory',
		detail:
			'Carry useful facts between agents when they don’t have a better home.',
	},
	{
		key: 'mcpGateway',
		title: 'MCP gateway',
		detail: 'Bring your tools and connected accounts together.',
	},
	{
		key: 'claudeIntegrations',
		title: 'Claude integrations',
		detail: 'Give Claude access to the services and workflows you use.',
	},
] as const

export function UseCasesPage() {
	return (
		<article className={styles.page}>
			<header className={styles.opening}>
				<h1 className={styles.title}>{acquisitionPageMeta.useCases.title}</h1>
				<div>
					<p className={styles.intro}>
						Start with something you do all the time. Give your agent the tools
						to do it, then keep what works.
					</p>
					<nav
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': 'var(--space_md) var(--space_lg)',
							'--font-size': '.85rem',
						})}
						aria-label="Browse use cases"
					>
						<SiteLink className={styles.navLink} href="#everyday">
							Everyday workflows ↓
						</SiteLink>
						<SiteLink className={styles.navLink} href="#agent-tools">
							Tools for your agents ↓
						</SiteLink>
					</nav>
				</div>
			</header>
			<SiteLink
				className={styles.feature}
				href={acquisitionPageMeta.automation.path}
			>
				<div className={styles.featureCopy}>
					<h2 className={styles.featureHeading}>
						That thing you do every week?
						<br />
						Build it once.
					</h2>
					<p className={styles.featureText}>
						Let your agent turn the steps into code. Kody keeps the connections,
						progress, and schedule together.
					</p>
					<span className={styles.featureLink}>
						Explore AI workflow automation <span aria-hidden="true">↗</span>
					</span>
				</div>
				<div
					className={styles.workflow}
					aria-label="Example workflow: collect GitHub releases, prepare a digest, and deliver it to Slack every Friday"
				>
					<div className={styles.workflowStep}>
						<span className={styles.nodeIcon} aria-hidden="true">
							⌘
						</span>
						<div>
							<strong className={styles.stepName}>GitHub releases</strong>
							<span className={styles.stepDetail}>
								From the repositories you choose
							</span>
						</div>
					</div>
					<div className={styles.connector} aria-hidden="true">
						↓
					</div>
					<div className={styles.savedTool}>
						<img
							src={publicAsset('/logo-64.webp')}
							width="36"
							height="36"
							alt=""
						/>
						<div>
							<strong className={styles.stepName}>Release digest</strong>
							<span className={styles.stepDetail}>A saved Kody package</span>
						</div>
						<span
							{...css({
								'--margin-left': 'auto',
								'--font-family': 'var(--font_mono)',
								'--color': 'var(--color_primary-text)',
							})}
							aria-hidden="true"
						>
							{'{ }'}
						</span>
					</div>
					<div className={styles.connector} aria-hidden="true">
						↓
					</div>
					<div className={styles.workflowStep}>
						<span className={styles.nodeIcon} aria-hidden="true">
							#
						</span>
						<div>
							<strong className={styles.stepName}>Slack update</strong>
							<span className={styles.stepDetail}>
								Every Friday, with source links
							</span>
						</div>
					</div>
					<small
						{...css({
							'--font-size': '.7rem',
							'--color': 'var(--color_text-muted)',
							'--margin-top': 'var(--space_lg)',
						})}
					>
						Example workflow
					</small>
				</div>
			</SiteLink>
			<section
				id="everyday"
				{...css({
					'--padding': 'calc(var(--space_2xl) + var(--space_lg)) 0',
					'--max-600_padding': 'var(--space_2xl) 0',
				})}
			>
				<h2 className={styles.everydayHeading}>
					Take something off your list.
				</h2>
				<div className={styles.tasks}>
					{everyday.map((item) => {
						const [iconClass, iconStyle] = styles.taskIcon({ tone: item.tone })
						return (
							<SiteLink
								key={item.key}
								href={acquisitionPageMeta[item.key].path}
								className={styles.taskLink}
							>
								<span
									className={iconClass}
									style={iconStyle}
									aria-hidden="true"
								>
									{item.symbol}
								</span>
								<h3 className={styles.linkHeading}>{item.title}</h3>
								<p className={styles.taskCopy}>{item.detail}</p>
								<span className={styles.taskLabel}>
									{item.key === 'gmail'
										? 'Gmail automation'
										: item.key === 'slack'
											? 'Slack automation'
											: 'Scheduled workflows'}{' '}
									<span aria-hidden="true">↗</span>
								</span>
							</SiteLink>
						)
					})}
				</div>
			</section>
			<section id="agent-tools" className={styles.agentTools}>
				<div>
					<img
						src={publicAsset('/logo-64.webp')}
						width="56"
						height="56"
						alt=""
					/>
					<h2 className={styles.toolsHeading}>
						Your next agent
						<br />
						gets a head start.
					</h2>
					<p
						{...css({
							'--line-height': 1.65,
							'--color': 'var(--color_text-muted)',
							'--max-width': '30ch',
						})}
					>
						The tools, accounts, and context you save in Kody are ready for your
						other connected agents.
					</p>
				</div>
				<div>
					{tools.map((item) => (
						<SiteLink
							className={styles.toolLink}
							key={item.key}
							href={acquisitionPageMeta[item.key].path}
						>
							<div>
								<h3 className={styles.linkHeading}>{item.title}</h3>
								<p className={styles.toolDescription}>{item.detail}</p>
							</div>
							<span className={styles.toolArrow} aria-hidden="true">
								↗
							</span>
						</SiteLink>
					))}
				</div>
			</section>
			<section className={styles.comparisons}>
				<h2 className={styles.comparisonsHeading}>Considering a switch?</h2>
				<div className={styles.comparisonLinks}>
					<SiteLink
						className={styles.comparisonLink}
						href={acquisitionPageMeta.n8nAlternatives.path}
					>
						Kody and n8n <span aria-hidden="true">↗</span>
					</SiteLink>
					<SiteLink
						className={styles.comparisonLink}
						href={acquisitionPageMeta.composioAlternatives.path}
					>
						Kody and Composio <span aria-hidden="true">↗</span>
					</SiteLink>
				</div>
			</section>
		</article>
	)
}
