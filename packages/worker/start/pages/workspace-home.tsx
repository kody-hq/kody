/** @jsxImportSource @emotion/react */
import { WorkspaceWelcome } from './workspace-navigation-guide.tsx'
import { articleMeasure } from '#universal/styles/style-primitives.ts'
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
import {
	orgResourcePath,
	workspaceLibraryPath,
	workspaceStartPath,
} from '#universal/org-pages.ts'
import { buildCommunityIndexHref } from '#universal/community-search.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing, radius, shadows } from '#universal/styles/tokens.ts'
import {
	resolveWithAgentOrder,
	withAgentIconSrc,
	type WithAgent,
} from '#universal/with-agents.ts'
import { loadOrgOverviewUpcomingJobs } from '#start/server/org-management'
import { createPageQuery } from '../page-query.ts'
import { PageSection } from '../components/page-section.tsx'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { renderIcon } from '../components/icon.tsx'
import { TextLink } from '../components/text-link.tsx'
import { publicAsset } from '../public-assets.ts'
import { useWorkHistory, workspaceHistoryIds } from '../workspace-history.ts'
import { workspaceAppKey } from '#universal/workspace-apps.ts'
import type { WorkspaceLibrary } from '../workspace-library-query.ts'
import {
	AccountManagementHeader,
	AccountManagementShell,
} from './account-management-components.tsx'
import { WorkList, LibraryUnavailable } from './workspace-library.tsx'
import { WorkspaceUpcomingJobs } from './workspace-overview.tsx'

const jobsQuery = createPageQuery(
	'loadOrgOverviewUpcomingJobs',
	loadOrgOverviewUpcomingJobs,
	{ staleTime: 10_000 },
)

const starters = [
	{
		icon: 'mail',
		name: 'Morning brief',
		prompt:
			'Summarize today’s calendar and emails that need a reply. Ask which accounts to use. Show me a sample before scheduling anything.',
	},
	{
		icon: 'wallet',
		name: 'Receipt matching',
		prompt:
			'Help me match receipts to charges and show me what’s missing. Ask where I keep my receipts and transactions. Leave anything uncertain for me to review.',
	},
	{
		icon: 'book',
		name: 'Recipe box',
		prompt:
			'Make me a recipe box where I can save a recipe, scale the servings and build a shopping list. Start by asking for a recipe I like.',
	},
] as const

const agentIcons = resolveWithAgentOrder(['chatgpt', 'claude'])
const agentStep = '8.5rem'
const agentStepMs = 2200
const agentSettleMs = 1650
const agentCycleMs = agentIcons.length * agentStepMs
const agentScroll = keyframes(
	Object.fromEntries([
		...agentIcons.flatMap((_, index) => {
			const elapsed = index * agentStepMs
			const translate = {
				transform: `translateY(calc(${-index} * ${agentStep}))`,
			}
			return [
				[`${(elapsed / agentCycleMs) * 100}%`, translate],
				[
					`${((elapsed + agentSettleMs) / agentCycleMs) * 100}%`,
					{
						...translate,
						animationTimingFunction: 'cubic-bezier(0.55, 0, 0.2, 1.17)',
					},
				],
			]
		}),
		[
			'100%',
			{ transform: `translateY(calc(${-agentIcons.length} * ${agentStep}))` },
		],
	]),
)

const motionOk = '@media (prefers-reduced-motion: no-preference)'
const compactCallout = '@media(max-width:760px)'
const agentPlate: CSSObject = {
	background: colors.surface,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.xl,
	boxShadow: shadows.sm,
}

function CalloutAgentMark({ agent }: { agent: WithAgent }) {
	return (
		<span
			data-agent={agent.slug}
			css={{
				display: 'block',
				width: 'var(--callout-agent-size)',
				height: 'var(--callout-agent-size)',
				backgroundColor: colors.text,
				mask: `url("${publicAsset(withAgentIconSrc(agent))}") center / contain no-repeat`,
			}}
		/>
	)
}

function CalloutAgentIcons() {
	const [paused, setPaused] = useState(false)
	return (
		<div
			css={{
				position: 'relative',
				display: 'grid',
				placeItems: 'center',
				width: '9.5rem',
				height: '8rem',
				justifySelf: 'center',
				[compactCallout]: { width: 'min(100%, 15rem)', height: '5.75rem' },
			}}
		>
			<div
				aria-hidden="true"
				css={{
					...agentPlate,
					'--callout-agent-size': '1rem',
					display: 'grid',
					gridTemplateColumns: 'repeat(6, 1rem)',
					gap: spacing.xs,
					padding: spacing.sm,
					[compactCallout]: { gridTemplateColumns: 'repeat(8, 1rem)' },
					[motionOk]: { display: 'none' },
				}}
			>
				{agentIcons.map((agent) => (
					<CalloutAgentMark key={agent.slug} agent={agent} />
				))}
			</div>
			<div
				aria-hidden="true"
				css={{
					...agentPlate,
					'--callout-agent-size': '2.75rem',
					display: 'none',
					position: 'relative',
					width: '5rem',
					height: '4.5rem',
					overflow: 'clip',
					[motionOk]: { display: 'block' },
					[compactCallout]: { alignSelf: 'start' },
				}}
			>
				<div
					data-agent-scroll=""
					css={{
						position: 'absolute',
						insetInline: 0,
						top: `calc(50% - ${agentStep} / 2)`,
						animation: `${agentScroll} ${agentCycleMs}ms linear infinite`,
						animationPlayState: paused ? 'paused' : 'running',
					}}
				>
					{[...agentIcons, agentIcons[0]!].map((agent, index) => (
						<div
							key={index === agentIcons.length ? 'wrap' : agent.slug}
							css={{ display: 'grid', height: agentStep, placeItems: 'center' }}
						>
							<CalloutAgentMark agent={agent} />
						</div>
					))}
				</div>
			</div>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				iconOnly
				aria-label={paused ? 'Resume agent icons' : 'Pause agent icons'}
				onClick={() => setPaused(!paused)}
				css={{
					display: 'none',
					position: 'absolute',
					insetInlineEnd: 0,
					insetBlockEnd: 0,
					[motionOk]: { display: 'inline-flex' },
				}}
			>
				{renderIcon(paused ? 'play' : 'pause')}
			</Button>
		</div>
	)
}

function FirstProject({
	slug,
	data,
}: {
	slug: string
	data: WorkspaceLibrary
}) {
	const [choice, setChoice] = useState(0)
	const project = starters[choice]!
	const connected = data.hasAgent
	const connect = data.personal
		? routes.onboardingStep1.href()
		: orgResourcePath(slug, 'agents', 'new')
	const prompt = project.prompt + ` Ask before saving this in @${slug} on Kody.`
	return (
		<Stack
			gap="xl"
			css={{
				width: '100%',
				maxWidth: articleMeasure,
				marginInline: 'auto',
				paddingTop: spacing.xl,
				'@media(max-width:600px)': { paddingTop: 0, gap: spacing.lg },
			}}
		>
			<div
				css={{
					display: 'grid',
					gridTemplateColumns: 'minmax(0,1fr) minmax(9.5rem,29%)',
					alignItems: 'center',
					background:
						'linear-gradient(115deg,' +
						colors.surface +
						',' +
						colors.primarySoft +
						')',
					border: '1px solid ' + colors.border,
					borderRadius: radius.card,
					overflow: 'hidden',
					[compactCallout]: {
						gridTemplateColumns: '1fr',
					},
				}}
			>
				<Stack
					gap="md"
					align="start"
					css={{
						padding: spacing.xl,
						'@media(max-width:600px)': { padding: spacing.lg },
					}}
				>
					<h1
						css={{
							margin: 0,
							letterSpacing: '-0.04em',
							fontSize: 'clamp(1.6rem,3vw,2.1rem)',
							lineHeight: 1.12,
							textWrap: 'balance',
						}}
					>
						{connected !== false
							? 'What would you like to make?'
							: 'Start with your AI agent'}
					</h1>
					<p
						css={{
							margin: 0,
							fontSize: '1rem',
							color: colors.textMuted,
							maxWidth: '38ch',
						}}
					>
						{connected === null
							? 'Kody couldn’t check your agent connections. You can still copy a prompt to try in your agent.'
							: connected
								? 'Copy a prompt into your connected agent. You’ll find the work it saves in your library.'
								: 'Connect ChatGPT, Claude or another agent. You can use what you save in Kody with any of them.'}
					</p>
					{connected !== false ? (
						<TextLink href={orgResourcePath(slug, 'agents')}>
							{connected ? 'View connected agents' : 'Check agent connections'}
						</TextLink>
					) : (
						<Button href={connect}>
							Connect an agent {renderIcon('chevron-right')}
						</Button>
					)}
				</Stack>
				<CalloutAgentIcons />
			</div>
			<Stack gap="md">
				<Inline justify="between">
					<h2 css={sectionTitle}>
						{data.inventoryUnavailable
							? 'Try a project'
							: 'Try a first project'}
					</h2>
					<TextLink href={buildCommunityIndexHref({ installOrg: slug })}>
						Browse community
					</TextLink>
				</Inline>
				<Inline gap="sm">
					{starters.map(({ name, icon }, index) => (
						<Button
							key={name}
							size="sm"
							variant={choice === index ? 'primary' : 'ghost'}
							aria-pressed={choice === index}
							onClick={() => setChoice(index)}
						>
							{renderIcon(icon)}
							{name}
						</Button>
					))}
				</Inline>
				<Stack
					gap="md"
					css={{
						padding: spacing.lg,
						'@media(max-width:600px)': { padding: spacing.md },
						background: colors.surface,
						border: '1px solid ' + colors.border,
						borderRadius: radius.lg,
					}}
				>
					<p
						aria-live="polite"
						css={{
							margin: 0,
							lineHeight: 1.65,
							fontSize: '0.975rem',
							overflowWrap: 'anywhere',
						}}
					>
						{prompt}
					</p>
					<Inline justify="between">
						{!connected ? (
							<span css={{ fontSize: '0.85rem', color: colors.textMuted }}>
								Paste this into your connected agent.
							</span>
						) : null}
						<CopyTextButton
							key={choice}
							value={prompt}
							idleLabel="Copy prompt"
							variant={connected ? 'primary' : 'secondary'}
						/>
					</Inline>
				</Stack>
			</Stack>
		</Stack>
	)
}

const sectionTitle = {
	margin: 0,
	fontSize: '1.12rem',
	letterSpacing: '-0.02em',
	fontWeight: 620,
}

export function WorkspaceHome({
	slug,
	data,
	actorKey,
}: {
	slug: string
	data: WorkspaceLibrary
	actorKey: string | null
}) {
	const { history } = useWorkHistory(slug)
	const ids = workspaceHistoryIds(history, slug)
	const index = new Map(data.items.map((item) => [workspaceAppKey(item), item]))
	const pinned = ids.pinned.flatMap((id) => index.get(id) ?? []).slice(0, 5)
	const recent = ids.recent.flatMap((id) => index.get(id) ?? []).slice(0, 4)
	const rest = data.items
		.filter((i) => !pinned.includes(i) && !recent.includes(i))
		.slice(0, 5)
	return (
		<AccountManagementShell
			currentHref={workspaceStartPath(slug)}
			layout="dashboard"
		>
			{data.inventoryUnavailable ? (
				<LibraryUnavailable slug={slug} retryHref={workspaceStartPath(slug)} />
			) : null}
			{!data.items.length ? (
				<FirstProject slug={slug} data={data} />
			) : (
				<Stack gap="xl" css={{ maxWidth: '52rem' }}>
					<AccountManagementHeader
						title="Home"
						actions={
							<Button
								href={orgResourcePath(slug, 'waiting')}
								variant="secondary"
								size="sm"
							>
								{renderIcon('inbox')}Needs attention
							</Button>
						}
					/>
					<WorkspaceWelcome />
					{pinned.length ? (
						<Stack gap="sm">
							<h2 css={sectionTitle}>Pinned</h2>
							<WorkList slug={slug} items={pinned} />
						</Stack>
					) : null}
					{recent.length ? (
						<Stack gap="sm">
							<h2 css={sectionTitle}>Recently used</h2>
							<WorkList slug={slug} items={recent} />
						</Stack>
					) : null}
					<Stack gap="sm">
						<Inline justify="between">
							{rest.length ? (
								<h2 css={sectionTitle}>Recently updated</h2>
							) : null}
							<TextLink href={workspaceLibraryPath(slug)}>
								Open library
							</TextLink>
						</Inline>
						{rest.length ? <WorkList slug={slug} items={rest} /> : null}
					</Stack>
					<PageSection
						query={jobsQuery(actorKey, { slug })}
						label="Coming up"
						minBlockSize="0"
						placeholder={null}
					>
						{(jobs) =>
							jobs.length ? (
								<Stack gap="sm">
									<h2 css={sectionTitle}>Coming up</h2>
									<WorkspaceUpcomingJobs
										upcomingJobs={jobs}
										base={`/@${slug}/-`}
									/>
								</Stack>
							) : null
						}
					</PageSection>
				</Stack>
			)}
		</AccountManagementShell>
	)
}
