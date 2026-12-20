import { css, type TokenamiProperties } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { landingArtAttrs, publicAsset } from '../public-assets.ts'

import type { CSSProperties, RefCallback } from 'react'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import { routes } from '#universal/routes.ts'
import type { SecondAgentStandardGiftState } from '#universal/second-agent-standard-gift.ts'
import {
	onboardingAccessLede,
	onboardingAccessSelectedLede,
	onboardingAccessWinMadeLine,
	onboardingAgentHref,
	onboardingCopyPortabilityProofLabel,
	onboardingExplorePackagesHref,
	onboardingPortabilityProofPrompt,
	onboardingConnectedAgentLabelsLine,
	onboardingConnectedListSeparator,
	onboardingSecondAgentConnectedStatusLabel,
	portabilityGuideHref,
	onboardingSearchStartedLabel,
	onboardingSearchWaitingLabel,
	onboardingSecondAgentHref,
	onboardingSecondAgentLede,
	onboardingUnconnectedNotice,
	uniqueOnboardingConnectedAgents,
	type OnboardingConnectedAgentListItem,
	type OnboardingWizardStepNumber,
} from '#universal/onboarding-process.ts'
import {
	onboardingSecondAgentGreyedPresentation,
	onboardingStep3EcosystemGroups,
	onboardingSameEcosystemNote,
} from '#universal/onboarding-agent-ecosystems.ts'
import { buildAuthLink } from '#client/auth-links.ts'
import {
	AgentPickerMark,
	OnboardingMcpClientTabs,
} from './onboarding-mcp-client-tabs.tsx'
import {
	type McpClientKind,
	type OnboardingAgentChooserPick,
	canonicalOnboardingAgentChooser,
} from '#client/routes/onboarding-mcp-clients.ts'
import { CopyCard } from './onboarding-mcp-client-cards.tsx'
import { OnboardingStep2Prompt } from './onboarding-step-2-prompt.tsx'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { renderPlatformIntegrationCatalog } from './platform-integration-catalog.tsx'
import type { PlatformIntegrationCatalogItem } from '#universal/oauth-connect.ts'
import {
	WizardNavigation,
	connectStatusContent,
	connectStatusCss,
} from './onboarding-wizard-chrome.tsx'
import {
	colors,
	radius,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'

type StepNavigationProps = {
	activeStep: OnboardingWizardStepNumber
	onSelectStep: (step: OnboardingWizardStepNumber) => void
	search?: string
}

export function renderConnectAgentPanel(
	props: StepNavigationProps & {
		entrance: RefCallback<HTMLElement>
		loggedIn: boolean
		hasMcpClient: boolean
		connectedAgents?: ReadonlyArray<OnboardingConnectedAgentListItem>
		selectedAgent: McpClientKind | null
		selectedAgentLabel: string | null
		agentChooser: OnboardingAgentChooserPick | null
		mcpServerUrl: string
		mcpHighlights: Record<string, HighlightedCode>
		awaitingConnect?: boolean
	},
) {
	return (
		<section
			id="onboarding-step-1"
			aria-labelledby="connect-title"
			data-testid="onboarding-connect-agent"
			className={wizardPanelClass}
			ref={props.entrance}
		>
			{renderAgentPanelHead({
				kicker: 'Step 1',
				titleId: 'connect-title',
				title: props.selectedAgentLabel
					? `Connect ${props.selectedAgentLabel}`
					: 'Connect your agent',
				selectedAgent: props.selectedAgent,
				changeHref: onboardingAgentHref(null, props.search ?? ''),
				artSrc: '/images/kody-mcp-plug.webp',
				artAlt: 'Kody plugging a cable into a warmly glowing port on a laptop',
				tilt: '2deg',
			})}
			{renderConnectAgentStatus(props)}
			{renderConnectedAgentsLine(
				connectedAgentsOnCard(props.selectedAgent, props.connectedAgents),
			)}
			<OnboardingMcpClientTabs
				mcpServerUrl={props.mcpServerUrl}
				highlights={props.mcpHighlights}
				selectedAgent={props.selectedAgent}
				chooser={props.agentChooser ?? canonicalOnboardingAgentChooser()}
				search={props.search ?? ''}
			/>
			<WizardNavigation
				activeStep={props.activeStep}
				onSelectStep={props.onSelectStep}
				confirmUnconnectedNext={!props.hasMcpClient}
				connectWaitLabel={connectWaitLabel(props)}
			/>
		</section>
	)
}

export function renderAccessPanel(
	props: StepNavigationProps & {
		entrance: RefCallback<HTMLElement>
		hasMcpClient: boolean
		hasAccessWin: boolean
		discoveryPrompt: string
		orgSlug: string | null
		featuredPlatformIntegrations?: ReadonlyArray<PlatformIntegrationCatalogItem>
		selectedAgentLabel: string | null
		connectedAgents?: ReadonlyArray<OnboardingConnectedAgentListItem>
	},
) {
	const accessLede = props.hasMcpClient
		? onboardingAccessSelectedLede(props.selectedAgentLabel)
		: onboardingAccessLede
	return (
		<section
			id="onboarding-step-2"
			aria-labelledby="connect-mcp-title"
			data-testid="onboarding-connect-mcp"
			className={wizardPanelClass}
			ref={props.entrance}
		>
			<div className={panelHeadClass}>
				<div>
					<p className={panelKickerClass}>Step 2</p>
					<h2 id="connect-mcp-title" tabIndex={-1} className={panelTitleClass}>
						Make something useful
					</h2>
				</div>
				<img
					data-panel-art
					{...landingArtAttrs('kody-community-packages')}
					width={627}
					height={627}
					alt="Kody kneeling beside a stack of parcels, one open and glowing with a eucalyptus sprig"
					{...css(panelArtCss, { '--tilt': '1.5deg' } as CSSProperties)}
				/>
			</div>
			{props.hasMcpClient ? (
				<div
					{...css(connectStatusCss)}
					role="status"
					aria-live="polite"
					data-testid="onboarding-search-status"
					data-connected={props.hasAccessWin ? 'true' : undefined}
				>
					{connectStatusContent({
						connected: props.hasAccessWin,
						connectedLabel: onboardingSearchStartedLabel,
						waitingLabel: onboardingSearchWaitingLabel,
					})}
				</div>
			) : null}
			{renderConnectedAgentsLine(props.connectedAgents)}
			<p {...css(panelLedeCss)} data-testid="onboarding-access-lede">
				{accessLede}
			</p>
			{props.hasMcpClient ? (
				<OnboardingStep2Prompt orgSlug={props.orgSlug} />
			) : (
				<div
					data-testid="onboarding-unconnected-prompt"
					className={promptBlockClass}
				>
					<p {...css(unconnectedNoticeCss)}>{onboardingUnconnectedNotice}</p>
					{props.discoveryPrompt ? (
						<CopyCard
							label="Discovery prompt"
							value={props.discoveryPrompt}
							copyLabel="Copy the discovery prompt"
						/>
					) : null}
				</div>
			)}
			{props.featuredPlatformIntegrations &&
			props.featuredPlatformIntegrations.length > 0 ? (
				<div
					data-testid="onboarding-platform-integrations"
					className={promptBlockClass}
				>
					<p {...css(panelLedeCss)}>
						Or connect a service with Kody's built-in app:
					</p>
					{renderPlatformIntegrationCatalog({
						items: props.featuredPlatformIntegrations,
						testId: 'onboarding-platform-integration-list',
					})}
				</div>
			) : null}
			<WizardNavigation
				activeStep={props.activeStep}
				onSelectStep={props.onSelectStep}
			/>
		</section>
	)
}

export function renderSecondAgentPanel(
	props: StepNavigationProps & {
		orgSlug: string | null
		entrance: RefCallback<HTMLElement>
		loggedIn: boolean
		hasSecondMcpClient: boolean
		secondAgentGift?: Pick<SecondAgentStandardGiftState, 'active' | 'status'>
		connectedAgents?: ReadonlyArray<OnboardingConnectedAgentListItem>
		firstAgent: McpClientKind | null
		selectedAgent: McpClientKind | null
		selectedAgentLabel: string | null
		agentChooser: OnboardingAgentChooserPick | null
		mcpServerUrl: string
		mcpHighlights: Record<string, HighlightedCode>
		accessWinMemorySubject?: string | null
		persistedPackageName?: string | null
		awaitingConnect?: boolean
	},
) {
	const selectedAgent =
		props.selectedAgent === 'other' ? null : props.selectedAgent
	const selectedAgentLabel = selectedAgent ? props.selectedAgentLabel : null
	const connectedAgents = props.connectedAgents ?? []
	const greyed = onboardingSecondAgentGreyedPresentation(connectedAgents)
	const sameEcosystemNote = props.hasSecondMcpClient
		? null
		: onboardingSameEcosystemNote(selectedAgent, connectedAgents)
	const accessWinMade = onboardingAccessWinMadeLine({
		memorySubject: props.accessWinMemorySubject,
		packageName: props.persistedPackageName,
	})
	return (
		<section
			id="onboarding-step-3"
			aria-labelledby="connect-second-title"
			data-testid="onboarding-connect-second-agent"
			className={wizardPanelClass}
			ref={props.entrance}
		>
			{renderAgentPanelHead({
				kicker: 'Step 3',
				titleId: 'connect-second-title',
				title: selectedAgentLabel
					? `Connect ${selectedAgentLabel}`
					: 'Connect a second agent',
				selectedAgent,
				changeHref: onboardingSecondAgentHref(null, props.search ?? ''),
				artSrc: '/images/kody-mcp-plug.webp',
				artAlt: 'Kody plugging a cable into a warmly glowing port on a laptop',
				tilt: '-1.5deg',
			})}
			{accessWinMade ? (
				<p data-testid="onboarding-access-win-made" {...css(accessWinMadeCss)}>
					{accessWinMade}
				</p>
			) : null}
			{selectedAgent ? (
				<p {...css(panelLedeCss)} data-testid="onboarding-second-agent-lede">
					{onboardingSecondAgentLede}
				</p>
			) : null}
			{sameEcosystemNote ? (
				<p {...css(panelLedeCss)} data-testid="onboarding-same-ecosystem-note">
					{sameEcosystemNote}
				</p>
			) : null}
			{renderConnectAgentStatus({
				loggedIn: props.loggedIn,
				hasMcpClient: props.hasSecondMcpClient,
				anyGrantCompletesStep: true,
				connectedAgents,
				selectedAgent,
				selectedAgentLabel,
				search: props.search,
				loginHref: onboardingSecondAgentHref(selectedAgent, props.search ?? ''),
				connectedLabel: onboardingSecondAgentConnectedStatusLabel(
					props.secondAgentGift,
				),
			})}
			{renderConnectedAgentsLine(
				connectedAgentsOnCard(selectedAgent, connectedAgents),
			)}
			<OnboardingMcpClientTabs
				mcpServerUrl={props.mcpServerUrl}
				highlights={props.mcpHighlights}
				selectedAgent={selectedAgent}
				chooser={props.agentChooser ?? canonicalOnboardingAgentChooser()}
				search={props.search ?? ''}
				agentHref={onboardingSecondAgentHref}
				pickerLede={onboardingSecondAgentLede}
				ecosystemGroups={onboardingStep3EcosystemGroups}
				greyedAgents={greyed.greyedAgents}
				greyedReasons={greyed.greyedReasons}
				greyedTitles={greyed.greyedTitles}
			/>
			{selectedAgent ? (
				<div
					data-testid="onboarding-portability-proof"
					className={promptBlockClass}
				>
					<p {...proofLedeProps}>
						After it connects, paste this in the new agent. It looks up the
						portability guide and reuses what you already made: one short proof
						that Kody travels.
					</p>
					<CopyCard
						label="Portability proof"
						value={orgScopedAgentPrompt(
							onboardingPortabilityProofPrompt,
							props.orgSlug,
						)}
						copyLabel={onboardingCopyPortabilityProofLabel}
					/>
					<p
						{...css(guidePointerCss)}
						data-testid="onboarding-portability-guide-pointer"
					>
						Depth lives in the{' '}
						<TextLink href={portabilityGuideHref} {...css(guideLinkCss)}>
							portability guide
						</TextLink>
						. The prompt tells your agent to retrieve it.
					</p>
				</div>
			) : null}
			<WizardNavigation
				activeStep={props.activeStep}
				onSelectStep={props.onSelectStep}
				connectWaitLabel={connectWaitLabel({
					awaitingConnect: props.awaitingConnect,
					selectedAgent,
					selectedAgentLabel,
					connectedAgents,
					connected: cardShowsConnectedStatus({
						hasMcpClient: props.hasSecondMcpClient,
						selectedAgent,
						connectedAgents,
						anyGrantCompletesStep: true,
					}),
				})}
				lastStep={{
					exploreHref: onboardingExplorePackagesHref(),
				}}
			/>
		</section>
	)
}

function renderAgentPanelHead(props: {
	kicker: string
	titleId: string
	title: string
	selectedAgent: McpClientKind | null
	changeHref: string
	artSrc: string
	artAlt: string
	tilt: string
}) {
	return (
		<div className={panelHeadClass}>
			<div>
				<p className={panelKickerClass}>{props.kicker}</p>
				<div {...css(panelTitleRowCss)}>
					<h2 id={props.titleId} tabIndex={-1} className={panelTitleClass}>
						{props.title}
					</h2>
					{props.selectedAgent ? (
						<AgentPickerMark
							agent={props.selectedAgent}
							testId="onboarding-agent-title-mark"
						/>
					) : null}
				</div>
				<div
					data-testid="onboarding-agent-selection-meta"
					{...css(agentSelectionMetaCss)}
					aria-hidden={props.selectedAgent ? undefined : 'true'}
				>
					<div {...css(changeSelectionSlotCss)}>
						{props.selectedAgent ? (
							<TextLink
								href={props.changeHref}
								data-testid="onboarding-agent-change"
								resetScroll={false}
								{...css(changeSelectionCss)}
							>
								Change selection
							</TextLink>
						) : null}
					</div>
				</div>
			</div>
			<img
				data-panel-art
				src={publicAsset(props.artSrc)}
				width={627}
				height={627}
				loading="lazy"
				alt={props.artAlt}
				{...css(panelArtCss, { '--tilt': props.tilt } as CSSProperties)}
			/>
		</div>
	)
}

function renderConnectedAgentsLine(
	agents: ReadonlyArray<OnboardingConnectedAgentListItem> | undefined,
) {
	const connectedItems = uniqueOnboardingConnectedAgents(agents ?? [])
	const connectedLabels = onboardingConnectedAgentLabelsLine(connectedItems)
	if (connectedItems.length === 0) return null
	return (
		<p
			{...connectedAgentsLineProps}
			data-testid="onboarding-connected-agents"
			aria-label={connectedLabels ?? undefined}
		>
			<span aria-hidden="true">
				Connected:{' '}
				{connectedItems.map((agent, index) => (
					<span key={agent.label}>
						{onboardingConnectedListSeparator(index, connectedItems.length)}
						<span
							{...css(connectedAgentItemCss)}
							data-testid="onboarding-connected-agent"
							data-agent-kind={agent.kind ?? 'unknown'}
						>
							{agent.kind && agent.kind !== 'other' ? (
								<AgentPickerMark agent={agent.kind} size="inline" />
							) : null}
							{agent.label}
						</span>
					</span>
				))}
			</span>
		</p>
	)
}

function connectedAgentsOnCard(
	selectedAgent: McpClientKind | null,
	agents: ReadonlyArray<OnboardingConnectedAgentListItem> | undefined,
) {
	const unique = uniqueOnboardingConnectedAgents(agents ?? [])
	if (selectedAgent === 'other') {
		return unique.filter(
			(agent) => agent.kind == null || agent.kind === 'other',
		)
	}
	if (!selectedAgent) return unique
	return unique.filter((agent) =>
		connectedKindMatchesCard(selectedAgent, agent.kind),
	)
}

/**
 * The Step 1 Cursor card is the generic host. A grant we can tell is Local or
 * Cloud still belongs on that card. Grok Bot stays its own host.
 */
function connectedKindMatchesCard(
	card: McpClientKind,
	kind: McpClientKind | null | undefined,
) {
	if (!kind) return false
	if (kind === card) return true
	return (
		card === 'cursor' && (kind === 'cursor-local' || kind === 'cursor-cloud')
	)
}

function selectedAgentIsConnected(
	selectedAgent: McpClientKind | null,
	agents: ReadonlyArray<OnboardingConnectedAgentListItem> | undefined,
) {
	if (!selectedAgent || selectedAgent === 'other') return false
	return connectedAgentsOnCard(selectedAgent, agents).length > 0
}

function cardShowsConnectedStatus(props: {
	hasMcpClient: boolean
	selectedAgent: McpClientKind | null
	connectedAgents?: ReadonlyArray<OnboardingConnectedAgentListItem>
	/** Step 3 is done when any second grant exists, not when the selected kind matches. */
	anyGrantCompletesStep?: boolean
}) {
	if (!props.hasMcpClient) return false
	if (props.anyGrantCompletesStep) return true
	if (!props.selectedAgent) return true
	if (props.selectedAgent === 'other') {
		return (props.connectedAgents ?? []).some(
			(agent) => agent.kind == null || agent.kind === 'other',
		)
	}
	return selectedAgentIsConnected(props.selectedAgent, props.connectedAgents)
}

function waitingForAgentLabel(selectedAgentLabel: string | null) {
	return selectedAgentLabel
		? `Waiting for ${selectedAgentLabel} to connect…`
		: 'Waiting for your agent to connect…'
}

function connectWaitLabel(props: {
	awaitingConnect?: boolean
	hasMcpClient?: boolean
	selectedAgent: McpClientKind | null
	selectedAgentLabel: string | null
	connectedAgents?: ReadonlyArray<OnboardingConnectedAgentListItem>
	connected?: boolean
}) {
	if (!props.awaitingConnect) return null
	const genericHostDone =
		props.selectedAgent === 'other' &&
		(props.connectedAgents ?? []).some(
			(agent) => agent.kind == null || agent.kind === 'other',
		)
	if (
		props.connected ||
		genericHostDone ||
		selectedAgentIsConnected(props.selectedAgent, props.connectedAgents)
	) {
		return null
	}
	return waitingForAgentLabel(props.selectedAgentLabel)
}

function renderConnectAgentStatus(props: {
	loggedIn: boolean
	hasMcpClient: boolean
	connectedAgents?: ReadonlyArray<OnboardingConnectedAgentListItem>
	selectedAgent: McpClientKind | null
	selectedAgentLabel: string | null
	search?: string
	loginHref?: string
	connectedLabel?: string
	anyGrantCompletesStep?: boolean
}) {
	if (cardShowsConnectedStatus(props)) {
		return (
			<div
				{...css(connectStatusCss)}
				role="status"
				aria-live="polite"
				data-connected="true"
			>
				{connectStatusContent({
					connected: true,
					connectedLabel:
						props.connectedLabel ??
						(props.selectedAgent === 'other' || !props.selectedAgentLabel
							? 'You are connected'
							: `${props.selectedAgentLabel} is connected`),
					waitingLabel: 'Waiting for your agent to connect…',
				})}
			</div>
		)
	}
	if (!props.selectedAgent) return null
	if (!props.loggedIn) {
		const resumeHref =
			props.loginHref ??
			onboardingAgentHref(props.selectedAgent, props.search ?? '')
		return (
			<Button
				href={buildAuthLink(routes.login.href(), resumeHref)}
				data-testid="onboarding-agent-login"
				variant="primary"
				{...css(agentLoginCss)}
			>
				{props.selectedAgentLabel
					? `Log in to connect ${props.selectedAgentLabel}`
					: 'Log in to connect'}
			</Button>
		)
	}
	return null
}

const [wizardPanelClass] = css.compose({
	'--margin-top': 'var(--space_md)',
	'--background-color': 'var(--color_surface)',
	'--border': '1.5px solid var(--color_border)',
	'--border-radius': 'var(--radius_card)',
	'--padding': 'clamp(var(--space_lg), 3.5vw, var(--space_xl))',
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
	'--{&>*}_min-width': '0',
})()

const [panelHeadClass] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--overflow': 'visible',
	'--max-720_flex-direction': 'column-reverse',
	'--max-720_align-items': 'flex-start',
})()

const [panelKickerClass] = css.compose({
	'--margin': '0 0 var(--space_xs)',
	'--font': '700 0.78rem/1 var(--font_display)',
	'--text-transform': 'uppercase',
	'--letter-spacing': '0.09em',
	'--color': 'var(--color_primary-text)',
})()

const panelTitleRowCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--flex-wrap': 'wrap',
}

const [panelTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': 'clamp(1.4rem, 2.4vw, 1.75rem)',
	'--font-weight': 720,
	'--letter-spacing': '-0.018em',
	'--line-height': 1.15,
})()

const agentSelectionMetaCss: TokenamiProperties = {
	'--display': 'grid',
	'--justify-items': 'start',
	'--width': 'fit-content',
	'--margin-top': spacing.xs,
	'--min-height': '1.25rem',
}

const changeSelectionSlotCss: TokenamiProperties = {
	'--display': 'grid',
	'--align-items': 'center',
	'--min-height': '1.25rem',
}

const changeSelectionCss: TokenamiProperties = {
	'--display': 'inline-block',
	'--font-size': typography.fontSize.sm,
}

const agentLoginCss: TokenamiProperties = { '--width': 'fit-content' }

const panelArtCss: TokenamiProperties = {
	'--flex': 'none',
	'--width': 'clamp(90px, 11vw, 130px)',
	'--height': 'auto',
	'--rotate': 'var(--tilt, 0deg)',
	'--margin': `calc(-1 * ${spacing.sm}) 0 calc(-1 * ${spacing.lg})`,
	'--max-720_width': 'min(34%, 130px)',
	'--max-720_margin': `calc(-1 * ${spacing.sm}) 0 0`,
	'--max-720_align-self': 'flex-end',
}

const panelLedeCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--max-width': '68ch',
}

const connectedAgentsLineProps = css(panelLedeCss, {
	'--line-height': 1.65,
})

const connectedAgentItemCss: TokenamiProperties = { '--white-space': 'nowrap' }

const accessWinMadeCss: TokenamiProperties = {
	'--margin': 0,
	'--width': 'fit-content',
	'--max-width': '100%',
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--border-radius': radius.full,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.primarySoft,
	'--color': colors.text,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--line-height': 1.35,
}

const guidePointerCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
}

const guideLinkCss: TokenamiProperties = { '--font-weight': 600 }

const proofLedeProps = css(panelLedeCss, {
	'--font-weight': 550,
	'--color': colors.text,
})

const [promptBlockClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--width': '100%',
	'--max-width': '68ch',
	'--justify-items': 'stretch',
})()

const unconnectedNoticeCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.text,
	'--font-weight': 650,
}
