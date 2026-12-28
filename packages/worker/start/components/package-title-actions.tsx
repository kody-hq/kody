/** @jsxImportSource @emotion/react */
import type { useWorkspaceAppLinks } from '../workspace-layout-context.ts'
import { Tooltip } from './tooltip.tsx'
import { Button } from './button.tsx'
/** @jsxRuntime automatic */
import {
	type ReactNode,
	type ContextType,
	Fragment,
	createContext,
	useContext,
	useState,
	useRef,
	useCallback,
} from 'react'
import { writeClipboardText } from '#client/clipboard.ts'
import type { ViewerListingInstall } from '#universal/community-public-types.ts'
import { getCommunityPackageHrefFromName } from '#universal/community-links.ts'
import {
	FORK_AHEAD_TOOLTIP,
	FORK_OUTDATED_COPY_TOOLTIP,
} from './fork-outdated-copy-button.tsx'
import { renderIcon, type IconName } from './icon.tsx'
import { ForkTargetDialog } from './fork-target-dialog.tsx'
import { PackageAppInstallControl } from './package-app-install.tsx'
import type { ForkTargetChoice } from '../fork-target.ts'
import {
	inlineSpinnerCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'
import { colors, mq, typography, spacing } from '#universal/styles/tokens.ts'

const OTHER_ACCOUNT_FORK_TOOLTIP =
	'This was built by another user. Verify it before using.'
const READABLE_PACKAGE_FORK_TOOLTIP =
	'Fork the source into your own Kody. It runs and bills there, and gives you no new access to this package.'
const OWN_PACKAGE_FORK_TOOLTIP =
	'Make a separate copy of this package in one of your workspaces.'
const FORK_LABEL = 'Fork'
const OPEN_FORK_LABEL = 'Open fork'
const COPY_SETUP_PROMPT_LABEL = 'Copy setup prompt'
const FORK_IN_PROGRESS_LABEL = 'Fork in progress'
const FORK_IN_PROGRESS_TOOLTIP =
	'Your fork of this package is still being created. This button turns into a link to it when it is ready, so there is no need to fork again.'

const actionIconSize = '1.1em'
const statusTooltipId = 'package-title-status-tooltip'
const copyTooltipId = 'package-title-copy-tooltip'

import {
	type PackageRepoActions,
	type PackageRepoForkAction,
	type PackageRepoFollowAction,
	PACKAGE_FOLLOW_HASH,
	PACKAGE_FOLLOW_PANEL_ID,
} from '#universal/package-repo-actions.ts'
import { PackageFollowContext } from './package-follow-context.ts'
export { type PackageRepoActions } from '#universal/package-repo-actions.ts'

function hasPackageRepoActions(actions: PackageRepoActions | null) {
	if (!actions) return false
	return Boolean(
		actions.fork ||
		actions.publishHref ||
		actions.packageAppHref ||
		actions.packageNamedApps?.length ||
		actions.follow,
	)
}

/**
 * The action group's contents, in visual order: outlined maintenance and
 * secondary actions first, then the one filled action the viewer came for
 * (Fork / Open fork for visitors, Open app for owners). Statuses that are not
 * actions (Featured, private, package marks) stay out of this group.
 */
export function renderPackageRepoActions(
	actions: PackageRepoActions | null,
	launch?: ReturnType<typeof useWorkspaceAppLinks>,
): ReactNode {
	if (!actions || !hasPackageRepoActions(actions)) return null
	const install = actions.fork?.viewerInstall ?? null
	const publishIsPrimary = Boolean(
		actions.publishHref &&
		!actions.packageAppHref &&
		(!actions.fork || actions.fork.viewerIsOwner),
	)
	return (
		<>
			{actions.publishHref ? (
				<Button
					href={actions.publishHref}
					data-testid="community-detail-source-ahead-badge"
					aria-describedby="package-repo-publish-tooltip"
					variant={publishIsPrimary ? 'primary' : 'secondary'}
					css={packageActionCss}
				>
					{renderIcon('arrow-up-right', { size: actionIconSize })}
					<span>Publish changes</span>
					<Tooltip id="package-repo-publish-tooltip" {...edgeTooltipProps}>
						Default-branch HEAD is newer than the live version. Review the
						changes, then publish them.
					</Tooltip>
				</Button>
			) : null}
			{actions.follow ? renderFollowControl(actions.follow) : null}
			{actions.fork ? renderSetupPromptControl(install) : null}
			{install?.forkAhead && install.listingDiffHref ? (
				<Button
					href={install.listingDiffHref}
					data-testid="community-detail-listing-fork-ahead-badge"
					aria-describedby="package-repo-fork-ahead-tooltip"
					variant="secondary"
					css={packageActionCss}
				>
					{renderIcon('git-fork', { size: actionIconSize })}
					<span>Fork ahead</span>
					<Tooltip id="package-repo-fork-ahead-tooltip" {...edgeTooltipProps}>
						{FORK_AHEAD_TOOLTIP}
					</Tooltip>
				</Button>
			) : null}
			{actions.fork ? renderStatusControl(actions.fork) : null}
			{actions.packageAppHref && actions.packageAppInstall ? (
				<PackageAppInstallControl
					install={actions.packageAppInstall}
					openHref={actions.packageAppHref}
					css={packageActionCss}
				/>
			) : null}
			{actions.packageNamedApps?.map((app) => (
				<Fragment key={app.appId}>
					{app.install ? (
						<PackageAppInstallControl
							install={app.install}
							openHref={app.openHref}
							label={`Install ${app.appId}`}
							appId={app.appId}
							css={packageActionCss}
						/>
					) : null}
					<Button
						href={app.openHref}
						{...launch?.(app.openHref, app.appId)}
						data-testid={`open-package-app-${app.appId}`}
						reloadDocument
						variant="secondary"
						css={packageActionCss}
					>
						{renderIcon('share', { size: actionIconSize })}
						<span>Open {app.appId}</span>
					</Button>
				</Fragment>
			))}
			{actions.packageAppHref ? (
				<Button
					href={actions.packageAppHref}
					{...launch?.(actions.packageAppHref)}
					data-testid="open-package-app"
					reloadDocument
					variant="primary"
					css={packageActionCss}
				>
					{renderIcon('share', { size: actionIconSize })}
					<span>Open app</span>
				</Button>
			) : null}
		</>
	)
}

function renderFollowControl(follow: PackageRepoFollowAction) {
	return <FollowControl follow={follow} />
}
function FollowControl({ follow }: { follow: PackageRepoFollowAction }) {
	const panel = useContext(PackageFollowContext)
	const following = panel?.following ?? follow.following
	const label = following ? 'Following' : 'Follow'
	const tooltip = following
		? 'Your workspace gets events from this. Change events or unfollow.'
		: follow.kind === 'repo'
			? 'Get pushes from this repository in your workspace.'
			: 'Get new versions and pushes from this in your workspace.'
	return (
		<Button
			href={
				follow.loggedIn
					? `${follow.repoHref}${PACKAGE_FOLLOW_HASH}`
					: follow.loginHref
			}
			data-testid="package-follow-toggle"
			data-package-follow={follow.loggedIn ? follow.kind : undefined}
			data-following={following ? 'true' : 'false'}
			aria-controls={follow.loggedIn ? PACKAGE_FOLLOW_PANEL_ID : undefined}
			aria-expanded={follow.loggedIn ? (panel?.open ?? false) : undefined}
			onClick={
				panel && follow.loggedIn
					? (event) => {
							if (
								event.button !== 0 ||
								event.metaKey ||
								event.ctrlKey ||
								event.shiftKey ||
								event.altKey
							)
								return
							event.preventDefault()
							panel.toggle()
						}
					: undefined
			}
			aria-describedby="package-follow-tooltip"
			variant="secondary"
			css={packageActionCss}
		>
			{renderIcon(following ? 'check' : 'eye', {
				size: actionIconSize,
			})}
			<span>{label}</span>
			<Tooltip id="package-follow-tooltip" {...edgeTooltipProps}>
				{tooltip}
			</Tooltip>
		</Button>
	)
}

function renderStatusControl(fork: PackageRepoForkAction) {
	const install = fork.viewerInstall
	if (install?.listingAhead && install.listingAheadPrompt) {
		return renderLabeledControl({
			href: install.listingDiffHref,
			status: 'outdated',
			icon: 'link-break',
			label: 'Fork outdated',
			tooltip: FORK_OUTDATED_COPY_TOOLTIP,
			testId: 'package-title-status',
			copyText: install.listingAheadPrompt,
			outdated: true,
			primary: false,
		})
	}
	if (install) {
		return renderLabeledControl({
			href:
				getCommunityPackageHrefFromName(install.targetName) ??
				'/account/packages',
			status: 'open',
			icon: 'arrow-up-right',
			label: OPEN_FORK_LABEL,
			tooltip: `Open your fork, ${install.targetName}.`,
			testId: 'package-title-status',
			primary: true,
		})
	}
	return renderInstallControl({
		...fork,
		icon: 'git-fork',
		label: FORK_LABEL,
		tooltip: fork.viewerIsOwner
			? OWN_PACKAGE_FORK_TOOLTIP
			: fork.source
				? READABLE_PACKAGE_FORK_TOOLTIP
				: OTHER_ACCOUNT_FORK_TOOLTIP,
		primary: !fork.viewerIsOwner,
	})
}

function renderSetupPromptControl(
	install: ViewerListingInstall | null,
): ReactNode {
	if (!install || install.listingAhead) return null
	if (install.status !== 'adaptation_required') return null
	const prompt = install.agentPrompt.trim()
	if (!prompt) return null
	return renderLabeledControl({
		status: null,
		icon: 'clipboard',
		label: COPY_SETUP_PROMPT_LABEL,
		tooltip: 'Copy the prompt that adapts your fork to your account.',
		testId: 'package-title-copy-setup',
		copyText: prompt,
		primary: false,
	})
}

export const PackageInstallContext = createContext<{
	busy: boolean
	/** A fork the live read found that the page data does not show yet. */
	existingFork: { targetName: string; href: string } | null
	/** A fork of this listing for this account is still being created. */
	inProgress: { startedAt: string } | null
	/** The viewer can fork into more than one org, so Fork asks which. */
	choosesForkTarget?: boolean
	/** The open Fork into chooser, or null. */
	forkTarget?: ForkTargetChoice | null
	onInstall: () => void
	onChooseForkTarget?: (slug: string) => void
	onDismissForkTarget?: () => void
} | null>(null)
const emptyInstallContext: NonNullable<
	ContextType<typeof PackageInstallContext>
> = {
	busy: false,
	existingFork: null,
	inProgress: null,
	onInstall: () => {},
}
function renderInstallControl(input: {
	icon: IconName
	label: string
	tooltip: string
	loggedIn: boolean
	loginHref: string
	trusted: boolean
	listingId: string | null
	primary: boolean
}) {
	return <InstallControl input={input} />
}
function InstallControl({
	input,
}: {
	input: {
		icon: IconName
		label: string
		tooltip: string
		loggedIn: boolean
		loginHref: string
		trusted: boolean
		listingId: string | null
		primary: boolean
	}
}) {
	const install = useContext(PackageInstallContext) ?? emptyInstallContext
	if (install.existingFork && !install.busy) {
		return renderLabeledControl({
			href: install.existingFork.href,
			status: 'open',
			icon: 'arrow-up-right',
			label: OPEN_FORK_LABEL,
			tooltip: `Open your fork, ${install.existingFork.targetName}.`,
			testId: 'package-title-status',
			primary: true,
		})
	}
	const inProgress = Boolean(install.inProgress) && !install.busy
	const spinning = install.busy || inProgress
	const label = install.busy
		? 'Installing'
		: inProgress
			? FORK_IN_PROGRESS_LABEL
			: input.label
	const tooltip = inProgress ? FORK_IN_PROGRESS_TOOLTIP : input.tooltip

	const shared = {
		'data-testid': 'community-detail-install',
		'data-package-title-status': 'verify',
		'data-package-title-idle': 'verify',
		...(input.listingId
			? { 'data-package-title-listing': input.listingId }
			: {}),
		'data-title-idle-label': input.label,
		'data-title-idle-tooltip': input.tooltip,
		'data-community-install': '',
		'data-trusted': input.trusted ? 'true' : 'false',
		...(inProgress ? { 'data-fork-in-progress': '' } : {}),
		'aria-label': label,
		'aria-describedby': statusTooltipId,
		'aria-busy': spinning ? true : undefined,
	}
	const children = (
		<>
			<span data-title-status-icon hidden={spinning}>
				{renderIcon(input.icon, { size: actionIconSize })}
			</span>
			<span data-title-status-spinner hidden={!spinning} css={spinnerCss} />
			<span data-title-status-label>{label}</span>
			<Tooltip id={statusTooltipId} {...edgeTooltipProps}>
				{tooltip}
			</Tooltip>
			<span data-title-status-live aria-live="polite" css={visuallyHiddenCss}>
				{inProgress ? FORK_IN_PROGRESS_TOOLTIP : ''}
			</span>
		</>
	)
	if (!input.loggedIn) {
		return (
			<Button
				href={input.loginHref}
				{...shared}
				variant="primary"
				css={packageActionCss}
			>
				{children}
			</Button>
		)
	}
	return (
		<>
			<Button
				type="button"
				{...shared}
				aria-haspopup={install.choosesForkTarget ? 'dialog' : undefined}
				variant={input.primary ? 'primary' : 'secondary'}
				css={packageActionCss}
				disabled={spinning}
				onClick={install.onInstall}
			>
				{children}
			</Button>
			{install.forkTarget ? (
				<ForkTargetDialog
					choice={install.forkTarget}
					onConfirm={(slug) => install.onChooseForkTarget?.(slug)}
					onDismiss={() => install.onDismissForkTarget?.()}
				/>
			) : null}
		</>
	)
}

function renderLabeledControl(input: {
	href?: string | null
	status: 'open' | 'outdated' | null
	icon: IconName
	label: string
	tooltip: string
	testId: string
	copyText?: string
	outdated?: boolean
	primary: boolean
}) {
	return <IconControl input={input} />
}
function IconControl({
	input,
}: {
	input: {
		href?: string | null
		status: 'open' | 'outdated' | null
		icon: IconName
		label: string
		tooltip: string
		testId: string
		copyText?: string
		outdated?: boolean
		primary: boolean
	}
}) {
	const [feedback, setFeedback] = useState<string | null>(null)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const mounted = useRef(true)
	const trackMounted = useCallback((node: HTMLElement | null) => {
		if (!node) return
		mounted.current = true
		return () => {
			mounted.current = false
			if (timer.current) clearTimeout(timer.current)
		}
	}, [])
	async function copy(event: React.MouseEvent) {
		if (!input.copyText) return
		event.preventDefault()
		let text = 'Copied'
		try {
			await writeClipboardText(input.copyText)
		} catch {
			text = 'Copy failed'
		}
		if (!mounted.current) return
		setFeedback(text)
		if (timer.current) clearTimeout(timer.current)
		timer.current = setTimeout(() => setFeedback(null), 2000)
	}

	const tooltipId = input.copyText ? copyTooltipId : statusTooltipId
	const copyAttrs = input.copyText
		? {
				'data-copy-prompt': '',
				'data-copy-text': input.copyText,
				'data-copy-tooltip': input.tooltip,
				...(input.outdated ? { 'data-fork-outdated-copy': '' } : {}),
			}
		: {}
	const statusAttrs = input.status
		? { 'data-package-title-status': input.status }
		: {}
	const shared = {
		'data-testid': input.testId,
		'aria-label': input.label,
		'aria-describedby': tooltipId,
		...statusAttrs,
		...copyAttrs,
	}
	const children = (
		<>
			{renderIcon(input.icon, { size: actionIconSize })}
			<span>{input.label}</span>
			<Tooltip id={tooltipId} {...edgeTooltipProps}>
				{feedback ?? input.tooltip}
			</Tooltip>
			<span role="status" css={visuallyHiddenCss}>
				{feedback ?? ''}
			</span>
		</>
	)
	const variant = input.primary ? 'primary' : 'secondary'
	if (input.href) {
		return (
			<Button
				ref={trackMounted}
				href={input.href}
				{...shared}
				variant={variant}
				css={packageActionCss}
				onClick={copy}
			>
				{children}
			</Button>
		)
	}
	return (
		<Button
			ref={trackMounted}
			type="button"
			{...shared}
			variant={variant}
			css={packageActionCss}
			onClick={copy}
		>
			{children}
		</Button>
	)
}

/**
 * The group sits at the right edge of the tab row on desktop, so tooltips
 * open leftward from the control's right edge. On mobile the controls drop
 * their positioning so tooltips anchor to the group's left gutter and never
 * run past the viewport. Centered tooltips ran off the viewport in both places.
 */
const edgeTooltipProps = {
	align: 'end',
	css: {
		[mq.mobile]: {
			left: 0,
			right: 'auto',
			'&::after': { display: 'none' },
		},
	},
} as const

/**
 * Repo actions use the shared Button at tab-row height: one primary for the
 * action the page exists for, secondary for everything else. Topic tags and
 * status badges never use these.
 */
const packageActionCss = {
	position: 'relative' as const,
	// A transform would make the control the tooltip's containing block again.
	[mq.mobile]: {
		position: 'static' as const,
		'&:not(:disabled):hover, &:not(:disabled):active': { transform: 'none' },
	},
	minHeight: '1.875rem',
	padding: `${spacing.sm} ${spacing.md}`,
	font: `650 0.875rem/1 ${typography.fontFamilyDisplay}`,
	'& > span:not([role="tooltip"])': {
		color: 'inherit',
	},
	'& > svg': {
		color: 'inherit',
	},
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '2px',
	},
}

const spinnerCss = {
	...inlineSpinnerCss,
	display: 'inline-block',
	width: actionIconSize,
	height: actionIconSize,
	border: '1.5px solid oklch(from currentColor l c h / 0.35)',
	borderTopColor: 'currentColor',
	// `inline-block` would otherwise beat the `hidden` attribute in idle.
	'&[hidden]': {
		display: 'none',
	},
}
