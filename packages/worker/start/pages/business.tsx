import '../../.generated/tokenami-marketing.css'
import type { Variants } from '@tokenami/css'
import { useState } from 'react'
import { businessOnboardingHref } from '#universal/business-onboarding.ts'
import { BuildWithAgentButton } from '../components/build-with-agent-button.tsx'
import { Button } from '../components/button.tsx'
import { KodyMark } from '../components/kody-mark.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { businessExamples, type BusinessExample } from './business-examples.ts'
import { BusinessHero } from './business-hero.tsx'
import * as styles from './business-styles.ts'

export function BusinessRoute() {
	return (
		<div className={styles.page}>
			<div className={styles.wrap}>
				<nav className={styles.nav} aria-label="Main navigation">
					<SiteLink className={styles.brand} href="/">
						<KodyMark size={36} />
						kody<span className={styles.brandLabel}>for business</span>
					</SiteLink>
					<div className={styles.navLinks}>
						<SiteLink className={styles.navLink} href="#in-action">
							See it in action
						</SiteLink>
						<SiteLink className={styles.navLink} href="#client-spaces">
							Client ownership
						</SiteLink>
						<GetStarted placement="nav" />
					</div>
				</nav>
				<section className={styles.hero}>
					<h1 className={styles.heroTitle}>
						The agent cloud
						<br />
						<span className={styles.heroAccent}>for your business.</span>
					</h1>
					<BusinessHero />
					<div className={styles.heroCopy}>
						<p className={styles.heroDescription}>
							Give your teams and their AI agents a shared home for tools, data,
							and automations. Run work across departments or client
							organizations, with clear ownership and control over who can use
							or change it.
						</p>
						<div className={styles.heroActions}>
							<GetStarted placement="hero" />
							<BuildWithAgentButton business />
						</div>
						<SiteLink href="#in-action" className={styles.heroLink}>
							Explore a client workflow ↓
						</SiteLink>
					</div>
				</section>
				<WorkflowShowcase />
				<div className={styles.capabilities}>
					{capabilities.map(([icon, label]) => (
						<span className={styles.iconLabel} key={label}>
							<b className={styles.capabilityIcon} aria-hidden="true">
								{icon}
							</b>
							{label}
						</span>
					))}
				</div>
				<SharedPackages />
			</div>
			<ClientOwnership />
			<div className={styles.wrap}>
				<section className={styles.offer}>
					<div>
						<h2 className={styles.sectionTitle}>
							Put your agents to work
							<br />
							across your business.
						</h2>
						<p className={styles.offerCopy}>
							Start with one business process. Bring the team that owns it,
							connect the systems it depends on, and decide who can run,
							maintain, and share the work.
						</p>
					</div>
					<div className={styles.offerCard}>
						<h3 className={styles.offerTitle}>Start with one workflow.</h3>
						<ul className={styles.offerSteps}>
							<li className={styles.offerStep}>Connect your AI agent</li>
							<li className={styles.offerStep}>Connect the tools you use</li>
							<li className={styles.offerStep}>Build something useful</li>
						</ul>
						<GetStarted />
					</div>
				</section>
			</div>
		</div>
	)
}

function GetStarted(props: Variants<typeof styles.getStarted>) {
	const [className, style] = styles.getStarted(props)
	return (
		<SiteLink className={className} style={style} href={businessOnboardingHref}>
			Get started
			<span className={styles.arrow} aria-hidden="true">
				↗
			</span>
		</SiteLink>
	)
}

const capabilities = [
	['↗', 'Bring your preferred agent'],
	['◷', 'Run on schedules or webhooks'],
	['▧', 'Keep tools and data between runs'],
	['◈', 'Manage client access'],
] as const

const workflows: Array<BusinessExample> = ['invoices', 'audit', 'onboarding']

function WorkflowShowcase() {
	const [current, setCurrent] = useState<BusinessExample>('invoices')
	const example = businessExamples[current]
	return (
		<section
			className={styles.showcase}
			id="in-action"
			aria-label="Interactive client workflow examples"
		>
			<div
				className={styles.workflowTabs}
				role="group"
				aria-label="Choose a workflow"
			>
				{workflows.map((workflow) => (
					<Button
						key={workflow}
						size="sm"
						variant={current === workflow ? 'primary' : 'secondary'}
						data-example={workflow}
						type="button"
						aria-pressed={current === workflow}
						onClick={() => setCurrent(workflow)}
					>
						{businessExamples[workflow].title}
					</Button>
				))}
			</div>
			<div className={styles.app}>
				<StudioSidebar />
				<div className={styles.workspace}>
					<div className={styles.appBar}>
						<span>
							Acme Construction &nbsp; / &nbsp;
							<strong className={styles.workflowName}>{example.title}</strong>
						</span>
						<span className={styles.live}>Active</span>
					</div>
					<div className={styles.workBody}>
						<div>
							<p className={styles.requestLabel}>The client’s request</p>
							<p className={styles.request}>{example.request}</p>
							<div className={styles.pipeline}>
								{example.steps.map((step) => (
									<div className={styles.iconLabel} key={step}>
										<span className={styles.check} aria-hidden="true">
											✓
										</span>
										{step}
									</div>
								))}
							</div>
							<p className={styles.trigger}>{example.trigger}</p>
						</div>
						<ClientView example={example} />
					</div>
				</div>
			</div>
			<p className={styles.demoCaption}>
				Illustrative workflow and client data
			</p>
		</section>
	)
}

function StudioSidebar() {
	return (
		<aside className={styles.studio}>
			<div className={styles.studioBrand}>
				<span className={styles.studioIcon} aria-hidden="true">
					N
				</span>
				Northline Studio
			</div>
			<small className={styles.studioLabel}>Client organizations</small>
			<div className={styles.activeSpace}>◈ &nbsp; Acme Construction</div>
			<div className={styles.studioSpace}>◈ &nbsp; Fieldwork Co.</div>
			<div className={styles.studioSpace}>◈ &nbsp; Studio operations</div>
			<small className={styles.studioLabel}>Your library</small>
			<div className={styles.studioSpace}>▧ &nbsp; Shared packages</div>
			<div className={styles.studioFooter}>
				Maintained by
				<strong className={styles.maintainer}>Northline delivery team</strong>
			</div>
		</aside>
	)
}

const modes = ['app', 'agent'] as const

function ClientView({
	example,
}: {
	example: (typeof businessExamples)[BusinessExample]
}) {
	const [mode, setMode] = useState<(typeof modes)[number]>('app')
	return (
		<div className={styles.output}>
			<div className={styles.outputBar}>
				<span>Client view</span>
				<div
					className={styles.modeTabs}
					role="group"
					aria-label="Client interface"
				>
					{modes.map((option) => (
						// oxlint-disable-next-line kody-custom/prefer-shared-button -- segmented tab inside the illustrated client app
						<button
							className={styles.modeButton}
							key={option}
							data-mode={option}
							type="button"
							aria-pressed={mode === option}
							onClick={() => setMode(option)}
						>
							{option === 'app' ? 'App' : 'AI agent'}
						</button>
					))}
				</div>
			</div>
			<div
				className={styles.outputContent}
				aria-live="polite"
				aria-atomic="true"
			>
				{mode === 'app' ? (
					<>
						<h2 className={styles.outputTitle}>{example.heading}</h2>
						<p className={styles.outputSubtitle}>{example.sub}</p>
						{example.rows.map(([name, status]) => (
							<div className={styles.dataRow} key={name}>
								<span>{name}</span>
								<span className={styles.rowStatus}>{status}</span>
							</div>
						))}
						<p className={styles.outputFoot}>{example.foot}</p>
					</>
				) : (
					<>
						<p className={styles.agentPrompt}>{example.prompt}</p>
						<p className={styles.agentTool}>{example.tool}</p>
						<p className={styles.agentResult}>{example.answer}</p>
						<p className={styles.outputFoot}>
							Using Acme’s shared workflow and permissions
						</p>
					</>
				)}
			</div>
		</div>
	)
}

function SharedPackages() {
	return (
		<section className={styles.reuse}>
			<div>
				<h2 className={styles.sectionTitle}>
					Built by your people.
					<br />
					Shared across your business.
				</h2>
				<p className={styles.reuseCopy}>
					Your agent builds the tools. Kody keeps the code, connections, and
					data together, and runs the work on a schedule or when something
					happens, even after the chat closes.
				</p>
				<p className={styles.reuseCopy}>
					Share tools across your teams, or reuse them for the next client. Keep
					each organization’s connections and data separate while your people
					work with their preferred agents.
				</p>
				<SiteLink href="#client-spaces" className={styles.reuseLink}>
					Keep each client’s work separate ↓
				</SiteLink>
			</div>
			<div
				className={styles.library}
				aria-label="A shared package used in separate client organizations"
			>
				<div className={styles.packageCard}>
					<span className={styles.packageIcon} aria-hidden="true">
						▧
					</span>
					<div>
						<strong className={styles.packageName}>
							Invoice reconciliation
						</strong>
						<small className={styles.packageSource}>
							Northline Studio / shared package
						</small>
					</div>
				</div>
				<div className={styles.branches}>
					<div className={styles.client}>
						<strong className={styles.clientName}>Acme Construction</strong>
						<p className={styles.clientDetail}>Acme accounting connection</p>
						<p className={styles.clientDetail}>Job codes + progress billing</p>
						<span className={styles.clientTag}>Acme owns the data</span>
					</div>
					<div className={styles.client}>
						<strong className={styles.clientName}>Fieldwork Co.</strong>
						<p className={styles.clientDetail}>
							Fieldwork accounting connection
						</p>
						<p className={styles.clientDetail}>Retainers + monthly billing</p>
						<span className={styles.clientTag}>Fieldwork owns the data</span>
					</div>
				</div>
				<p className={styles.libraryNote}>
					Shared logic. Separate connections and records.
				</p>
			</div>
		</section>
	)
}

const people = [
	{
		initials: 'AL',
		name: 'Alex Lee',
		affiliation: 'Acme Construction',
		role: 'Owner',
	},
	{
		initials: 'NS',
		name: 'Northline Studio',
		affiliation: 'Agency delivery team',
		role: 'Can maintain',
	},
	{
		initials: 'JT',
		name: 'Jordan Taylor',
		affiliation: 'Acme operations',
		role: 'Can run',
	},
]

function ClientOwnership() {
	return (
		<section className={styles.ownership} id="client-spaces">
			<div className={styles.ownershipGrid}>
				<div>
					<h2 className={styles.ownershipTitle}>
						Your agency runs it.
						<br />
						Your client owns it.
					</h2>
					<p className={styles.ownershipCopy}>
						Give each client an organization for their workflows, connections,
						and data. Keep your team involved for ongoing work, or hand it over
						when the engagement ends.
					</p>
				</div>
				<div>
					<div className={styles.access}>
						<div className={styles.accessTitle}>
							Acme Construction{' '}
							<span className={styles.accessLabel}>People & access</span>
						</div>
						{people.map(({ initials, name, affiliation, role }) => (
							<div className={styles.person} key={name}>
								<span className={styles.avatar}>{initials}</span>
								<div>
									{name}
									<small className={styles.affiliation}>{affiliation}</small>
								</div>
								<span className={styles.role}>{role}</span>
							</div>
						))}
					</div>
					<div className={styles.ownershipNotes}>
						<div>
							<h3 className={styles.noteTitle}>Share the right access</h3>
							<p className={styles.noteCopy}>
								Let people run a workflow without giving them its credentials or
								permission to change it.
							</p>
						</div>
						<div>
							<h3 className={styles.noteTitle}>Leave a clear history</h3>
							<p className={styles.noteCopy}>
								See who ran or changed the work. Remove a teammate without
								removing the client’s tools.
							</p>
						</div>
					</div>
				</div>
			</div>
		</section>
	)
}
