/** @jsxImportSource @emotion/react */
import { NavigationReference } from './workspace-navigation-guide.tsx'
import { useWorkspaceShortcuts } from '../workspace-library-query.ts'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { useMatches, useRouteContext } from '@tanstack/react-router'
import type { MatchedPageNavigation } from '../page-navigation.ts'
import { appShellForMatches } from '../app-shell.ts'
import type { CSSObject } from '@emotion/react'
import {
	useCallback,
	useContext,
	useEffectEvent,
	useId,
	useRef,
	useState,
	type ReactNode,
	type FormEvent,
	type Ref,
} from 'react'
import { listToasts, subscribeToasts, toast } from '#client/toast.ts'
import { useExternalInstanceSync } from '../lib/primitives.ts'
import { isAfterPageAction, ToastPortal } from '../components/toaster.tsx'
import { surfaceCardCss } from '#universal/styles/surface.ts'
import {
	WorkspaceSwitcher,
	type WorkspaceSwitcherData,
} from '../components/workspace-switcher.tsx'
import {
	WorkspaceLayoutContext,
	WorkspaceAppContext,
} from '../workspace-layout-context.ts'
import { organizationsWithSignupFallback } from '#universal/org-pages.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { formatNullableTimestamp } from '../components/local-timestamp.tsx'
import {
	colors,
	mq,
	radius,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import {
	disclosureCss,
	fieldLabelCss,
	hoverMq,
	layoutMaxWidths,
	pageGutter,
} from '#universal/styles/style-primitives.ts'
import { useShellData } from '../routes/__root.tsx'
import { getSessionDisplayName, type SessionInfo } from '#client/session.ts'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import {
	accountRailGroups,
	adminNavItems,
	accountRailOrgSlug,
	isAccountNavItemSelected,
	railTabsForSelection,
	workspaceRailGroups,
	type AccountRailGroup,
} from '#client/routes/account-rail.ts'
import {
	EntityExplainer,
	resolveEntityExplainer,
	type EntityExplainerId,
} from './entity-explainer.tsx'
import { AccountSectionTabs } from './account-section-tabs.tsx'
import {
	AccountManagementLinkNav,
	accountManagementNarrowMq,
} from './account-management-link-nav.tsx'

export {
	AccountManagementInlineLinkNav,
	accountManagementNarrowMq,
} from './account-management-link-nav.tsx'

/*
 * Account-area visual language, ported from the redesign prototype
 * (`landing/account.html` + the `.account-*` blocks in `landing/styles.css`).
 * Sections use shared card surfaces, headings speak in the
 * display face, ledes are muted and measured, and nav links are quiet pills
 * that only go green when current.
 */

/** Shared account section card. */
const accountSectionCss: CSSObject = {
	...surfaceCardCss,
	padding: `clamp(${spacing.md}, 2vw, ${spacing.lg})`,
	scrollMarginTop: '5.5rem',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.md,
}

/** `.account-section h2` — display face, quiet weight. */
const accountSectionTitleCss: CSSObject = {
	margin: 0,
	minWidth: 0,
	overflowWrap: 'anywhere',
	fontSize: typography.fontSize.lg,
	fontWeight: typography.fontWeight.semibold,
	letterSpacing: '-0.014em',
	color: colors.text,
	lineHeight: 1.2,
}

/** `.account-section > p` — muted lede with a reading measure. */
const accountSectionLedeCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.base,
	maxWidth: '60ch',
	textWrap: 'balance' as const,
	// A phone wraps a lede over three or more lines, where balancing
	// leaves a quarter of the card empty beside every line.
	[mq.mobile]: { textWrap: 'pretty' },
}

/** `.verified` — the little green status pill next to the account email. */

/** `.account-actions` — wrapping row of small pill/ghost actions. */
export const accountActionsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	// A text link beside a button sits on the button's center line, not its top.
	alignItems: 'center',
	gap: spacing.sm,
}

/** `.account-more` — quiet green disclosure ("Change email"). */
/** Kept for existing `details`; new code renders `Disclosure`. */
export const accountDisclosureCss: CSSObject = disclosureCss

type AccountManagementSlot = ReactNode

type WorkspacePageLayout = 'form' | 'detail' | 'list' | 'dashboard'

// The former 72rem shell minus its 200px navigation, 4.5rem gap, and 5rem gutters.
const previousContentWidth = `calc(${layoutMaxWidths.extended} - 200px - 9.5rem)`

const workspacePageWidths: Record<WorkspacePageLayout, string> = {
	form: previousContentWidth,
	detail: previousContentWidth,
	list: 'none',
	dashboard: 'none',
}

type AccountManagementShellProps = {
	/** Content shape inside the shared workspace, independent of the sidebar. */
	layout?: WorkspacePageLayout
	currentHref?: string
	/**
	 * Optional cap on the content column (not the whole grid). Useful for
	 * pages whose forms read better on a narrower measure.
	 */
	maxWidth?: string
	/**
	 * The route is refetching this location while its last good content stays
	 * on screen (`usePageQuery` keeps the previous payload). Marks the
	 * shell `aria-busy` and announces it to assistive tech without moving
	 * layout. Leave unset on the cold path where the route shows its own
	 * loading copy.
	 */
	busy?: boolean
	ref?: Ref<HTMLElement>
	children: AccountManagementSlot
}

/** Prototype `.account` section rhythm: margin between blocks in the content column. */
const accountSectionGap = 'clamp(2rem, 4vw, 2.75rem)'

export function AccountManagementShell(props: AccountManagementShellProps) {
	const shell = useMatches({ select: appShellForMatches })
	const sharedLayout = useContext(WorkspaceLayoutContext)
	const hasNavigation = Boolean(
		props.currentHref && shell.mode !== 'focused' && !sharedLayout,
	)
	return (
		<section
			ref={props.ref}
			data-account-shell
			data-workspace-page-layout={
				sharedLayout ? (props.layout ?? 'detail') : undefined
			}
			aria-busy={props.busy ? 'true' : undefined}
			css={{
				width: '100%',
				maxWidth: sharedLayout
					? props.maxWidth &&
						(props.layout === 'form' || props.layout === 'detail')
						? `min(${previousContentWidth}, ${props.maxWidth})`
						: workspacePageWidths[props.layout ?? 'detail']
					: hasNavigation
						? layoutMaxWidths.extended
						: (props.maxWidth ?? layoutMaxWidths.extended),
				margin: sharedLayout ? 0 : '0 auto',
				flexGrow: 1,
				boxSizing: 'border-box',
				display: 'grid',
				alignContent: 'start',
				padding: sharedLayout ? 0 : `0 ${pageGutter} clamp(3rem, 7vw, 5rem)`,
				...(hasNavigation
					? {
							gridTemplateColumns: '200px minmax(0, 1fr)',
							columnGap: `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} + ${spacing.lg}))`,
						}
					: {}),
				[accountManagementNarrowMq]: { gridTemplateColumns: 'minmax(0, 1fr)' },
			}}
		>
			{hasNavigation && props.currentHref ? <ShellNavigation /> : null}
			<div
				data-account-content
				css={{
					minWidth: 0,
					paddingTop: sharedLayout ? 0 : 'clamp(2rem, 5vw, 3.5rem)',
					display: 'grid',
					alignContent: 'start',
					alignItems: 'start',
					gap: hasNavigation ? accountSectionGap : spacing.xl,
					...(!sharedLayout && props.maxWidth
						? { '& > *': { maxWidth: props.maxWidth } }
						: {}),
					[accountManagementNarrowMq]: {
						gap: spacing.xl,
						paddingTop: sharedLayout
							? 0
							: hasNavigation
								? spacing.xl
								: 'clamp(2rem, 5vw, 3.5rem)',
					},
				}}
			>
				{props.busy ? <LoadingIndicator label="Loading…" overlay /> : null}
				{props.children}
			</div>
		</section>
	)
}

export function ShellWorkspaceSwitcher({
	data,
}: {
	data: WorkspaceSwitcherData
}) {
	return (
		<div
			data-rail-switcher
			css={{
				flexShrink: 0,
				padding: `0 ${spacing.md} ${spacing.md}`,
				transition: 'padding 240ms cubic-bezier(.22,1,.36,1)',
				// Narrow layouts use the drawer switcher inside the mobile menu.
				[accountManagementNarrowMq]: { display: 'none' },
			}}
		>
			<WorkspaceSwitcher {...data} placement="rail" />
		</div>
	)
}

export function ShellNavigation({
	navigation,
	shellRail,
	mobileFooter,
}: {
	navigation?: MatchedPageNavigation
	shellRail?: ReturnType<typeof pageRail>
	mobileFooter?: ReactNode
} = {}) {
	const session = useShellData().session
	const context = useRouteContext({ strict: false })
	const pageNavigation = navigation ?? context.pageNavigation
	const admin = pageNavigation?.rail === 'admin'
	const rail = shellRail ?? pageRail({ session, navigation: pageNavigation })
	const isMember = rail.groups.some((group) =>
		group.items.some((item) => item.id === 'library'),
	)
	const launcher = useContext(WorkspaceAppContext)
	const work =
		pageNavigation?.item === 'library' || pageNavigation?.item === 'apps'
			? (new URLSearchParams(context.pageLocation?.searchStr).get(
					pageNavigation.item === 'apps' ? 'app' : 'work',
				) ?? undefined)
			: undefined
	const shortcuts = useWorkspaceShortcuts(
		context.actorKey ?? null,
		isMember ? rail.workspaceSwitcher?.currentSlug : undefined,
		work,
		pageNavigation?.item === 'library' || pageNavigation?.item === 'home'
			? null
			: (context.pageLocation?.pathname ?? ''),
		launcher,
	)
	const workSelected = shortcuts.some((g) =>
		g.items.some((item) => item.active),
	)
	const links = railLinkGroups(
		rail.groups,
		workSelected ? undefined : pageNavigation?.item,
	)
	const pageTitle = useMatches({
		select: (matches) =>
			matches.at(-1)?.meta?.find((entry) => typeof entry?.title === 'string')
				?.title,
	})
	return (
		<div
			data-account-navigation
			css={{
				minWidth: 0,
				[accountManagementNarrowMq]: {
					paddingTop: `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
				},
			}}
		>
			{isMember ? <NavigationReference groups={rail.groups} /> : null}
			<AccountManagementLinkNav
				mobileFooter={mobileFooter}
				workspaceSwitcher={admin ? undefined : rail.workspaceSwitcher}
				// Rail copy lives in ShellWorkspaceSwitcher above the scroll region;
				// keep the drawer copy so narrow viewports still get a switcher.
				workspaceSwitcherPlacement={shellRail ? 'drawer' : 'both'}
				label={admin ? 'Admin sections' : rail.label}
				currentFallback={pageTitle}
				heading={admin || shellRail ? undefined : rail.heading}
				groups={
					admin
						? [
								{
									label: null,
									items: adminNavItems.map((item) => ({
										href: item.href,
										label: item.label,
										icon: item.icon,
										active: item.id === pageNavigation?.item,
									})),
								},
							]
						: [...links.slice(0, 1), ...shortcuts, ...links.slice(1)]
				}
			/>
		</div>
	)
}

type AccountManagementHeaderProps = {
	/** Context above the H1, such as the package a decision is about. */
	eyebrow?: AccountManagementSlot
	title: string
	description?: string
	actions?: AccountManagementSlot
	titleAside?: AccountManagementSlot
}

export function AccountManagementHeader(props: AccountManagementHeaderProps) {
	return (
		<header
			css={{
				display: 'flex',
				justifyContent: 'space-between',
				alignItems: 'flex-start',
				gap: spacing.md,
				flexWrap: 'wrap',
			}}
		>
			<Stack gap="sm" css={{ minWidth: 0 }}>
				{props.eyebrow ?? null}
				<Inline gap="xs" wrap={false}>
					<h1
						css={{
							fontSize: 'var(--page-title-size, clamp(1.75rem, 3vw, 2rem))',
							fontWeight: 650,
							letterSpacing: '-0.026em',
							overflowWrap: 'anywhere',
							lineHeight: 1.08,
							color: colors.text,
							margin: 0,
						}}
					>
						{props.title}
					</h1>
					{props.titleAside ?? null}
				</Inline>
				{props.description ? (
					<p css={{ color: colors.textMuted, margin: 0 }}>
						{props.description}
					</p>
				) : null}
			</Stack>
			{props.actions ? <Inline>{props.actions}</Inline> : null}
		</header>
	)
}

type AccountPageHeaderProps = {
	entity?: EntityExplainerId
	eyebrow?: AccountManagementSlot
	title: string
	description?: string
	currentHref: string
	actions?: AccountManagementSlot
}

function railLinkGroups(
	groups: Array<AccountRailGroup>,
	itemId: string | undefined,
) {
	return groups.map((group) => ({
		label: group.label,
		disclosureIcon: group.disclosureIcon,
		note: group.note,
		items: group.items.flatMap((item) =>
			group.disclosureIcon && item.tabs
				? item.tabs.map((tab) => ({
						href: tab.href,
						label: tab.label,
						icon: tab.icon ?? item.icon,
						active: tab.id === itemId,
					}))
				: [
						{
							id: item.id,
							href: item.href,
							label: item.label,
							icon: item.icon,
							...(item.experiment ? { experiment: true } : {}),
							active: isAccountNavItemSelected(item, itemId),
						},
					],
		),
	}))
}

export function pageRail(input: {
	session: SessionInfo | null
	navigation: MatchedPageNavigation | undefined
}) {
	const organizations = input.session?.organizations ?? []
	if (input.navigation?.rail !== 'workspace') {
		return {
			label: 'Account sections',
			heading: { eyebrow: 'Account' },
			workspaceSwitcher: undefined,
			groups: accountRailGroups({
				chat: isFeatureFlagEnabled(input.session, 'kody-chat'),
			}),
		}
	}
	const orgSlug = accountRailOrgSlug({
		orgSlug:
			input.navigation.orgSlug ??
			(organizations.some((org) => org.slug === input.navigation?.profileSlug)
				? (input.navigation.profileSlug ?? null)
				: null),
		organizations,
		username: input.session?.username,
	})
	// No slug yet means `/account/...` fallbacks, which redirect to the
	// signup organization.
	const org = organizations.find((entry) => entry.slug === orgSlug)
	const personal =
		orgSlug === null || (org?.personal ?? orgSlug === input.session?.username)
	// Prefer the session role when the org is listed. Collaborators keep
	// `null`. When the list is stale on a team URL, use member-shaped links
	// (Settings/Members/Teams/Grants/Collaborators, no Billing) so chrome
	// stays on the URL org without assuming a role that shows billing links.
	const role =
		org !== undefined
			? org.role
			: personal
				? ('owner' as const)
				: orgSlug !== null
					? ('member' as const)
					: null
	const session = input.session
	return {
		label: 'Workspace sections',
		heading: {
			eyebrow: 'Workspace',
			name: orgSlug ? `@${orgSlug}` : undefined,
		},
		workspaceSwitcher:
			session && orgSlug
				? {
						currentSlug: orgSlug,
						organizations: organizationsWithSignupFallback({
							organizations,
							username: session.username,
						}),
						inviteCount: session.inviteCount ?? 0,
						username: session.username,
						displayName: getSessionDisplayName(session),
						avatarUrl: session.avatarUrl,
						switchTarget: input.navigation?.workspaceSwitch,
					}
				: undefined,
		groups: workspaceRailGroups({
			orgSlug,
			personal,
			role,
			profileUsername: session?.username,
			executionContexts: isFeatureFlagEnabled(session, 'execution-contexts'),
			files: isFeatureFlagEnabled(session, 'files-workspace'),
			chat: isFeatureFlagEnabled(session, 'kody-chat'),
		}),
	}
}

/**
 * Section rail plus the page title. Person settings (profile, security,
 * organizations) take the account rail; everything an organization owns
 * takes the workspace rail, headed by the organization it belongs to. The
 * desktop rail occupies its own grid column and sets the shell height from
 * the first server-rendered frame. The phone menu is in normal flow and comes first, above the
 * H1. An entity explainer, when this page has one, is the info button
 * beside the H1.
 */
export function AccountPageHeader(props: AccountPageHeaderProps) {
	{
		const session = useShellData().session
		const explainer = resolveEntityExplainer(props.entity)
		const { pageNavigation } = useRouteContext({ strict: false })
		const rail = pageRail({ session, navigation: pageNavigation })
		const tabs = railTabsForSelection(rail.groups, pageNavigation?.item)

		return (
			<>
				<AccountManagementHeader
					eyebrow={props.eyebrow}
					title={props.title}
					description={props.description}
					actions={props.actions}
					titleAside={explainer ? <EntityExplainer copy={explainer} /> : null}
				/>
				{tabs ? (
					<AccountSectionTabs label={tabs.label} tabs={tabs.tabs} />
				) : null}
			</>
		)
	}
}

type AdminPageHeaderProps = {
	title: string
	description: string
	currentHref: string
}

export function AdminPageHeader(props: AdminPageHeaderProps) {
	return (
		<AccountManagementHeader
			title={props.title}
			description={props.description}
		/>
	)
}

type AccountManagementMessageProps = {
	children: AccountManagementSlot
	tone?: 'info' | 'error'
	/** Keeps the message in the flow, for a view that replaces what was there. */
	inline?: boolean
}

/**
 * Shows an action result as a toast. A toast floats over the page, so a status
 * that arrives after a save never pushes the content below it. Toasts keep the
 * status and alert live regions.
 */
export function AccountManagementStatusToast(props: {
	tone: AccountManagementMessageProps['tone'] | undefined
	children: string | null | undefined
	/**
	 * Clear the message state here. It runs when the toast times out or the
	 * person closes it, so the same message can show again on the next attempt.
	 */
	onDismiss: () => void
}) {
	const id = useId()
	const text = props.children
	const tone = props.tone
	// Reads the latest render, so a toast that ends after a newer message
	// committed does not clear that newer message.
	const onDismiss = useEffectEvent(
		(shownText: string, shownTone: typeof tone) => {
			if (shownText === text && shownTone === tone) props.onDismiss()
		},
	)
	useExternalInstanceSync(() => {
		if (!text) return
		if (tone === 'error') toast.error(text, { id })
		else toast.success(text, { id })
		const unsubscribe = subscribeToasts(() => {
			if (listToasts().some((item) => item.id === id)) return
			unsubscribe()
			onDismiss(text, tone)
		})
		return () => {
			unsubscribe()
			toast.dismiss(id)
		}
	}, [id, text, tone])
	return null
}

type StatusMessage = { text: string; tone: 'info' | 'error' }

/** One status message for a page whose actions report both results and failures. */
export function useStatusMessage(
	initial: string | null = null,
	initialTone: StatusMessage['tone'] = 'info',
) {
	const [status, setStatus] = useState<StatusMessage | null>(
		initial ? { text: initial, tone: initialTone } : null,
	)
	const setMessage = useCallback((text: string | null) => {
		setStatus(text ? { text, tone: 'info' } : null)
	}, [])
	const setErrorMessage = useCallback((text: string | null) => {
		setStatus(text ? { text, tone: 'error' } : null)
	}, [])
	return { status, message: status?.text ?? null, setMessage, setErrorMessage }
}

/**
 * A page message. One that arrives with the page stays in the flow. One that
 * appears because of something the person just did floats as a toast, so it
 * never pushes the content below it.
 */
export function AccountManagementMessage(props: AccountManagementMessageProps) {
	const [floats] = useState(() => !props.inline && isAfterPageAction())
	const [dismissed, setDismissed] = useState(false)
	// A closed message comes back when the page reports a result again, so a
	// repeated failure with the same text is still shown. The page reports a
	// result by rendering this message again after the person acts.
	const actedSinceDismiss = useRef(false)
	useExternalInstanceSync(() => {
		if (!dismissed) return
		actedSinceDismiss.current = false
		const mark = (event: Event) => {
			const target = event.target
			if (target instanceof Element && target.closest('[data-testid="toast"]'))
				return
			actedSinceDismiss.current = true
		}
		const events = ['click', 'change', 'submit'] as const
		for (const type of events) document.addEventListener(type, mark, true)
		return () => {
			for (const type of events) document.removeEventListener(type, mark, true)
		}
	}, [dismissed])
	useExternalInstanceSync(() => {
		if (dismissed && actedSinceDismiss.current) setDismissed(false)
		// oxlint-disable-next-line react/exhaustive-deps -- props change on every render from the page, which is the signal
	}, [dismissed, props])
	// New content is always shown, even if the last message was closed.
	const [shownContent, setShownContent] = useState(props.children)
	if (shownContent !== props.children) {
		setShownContent(props.children)
		if (dismissed) setDismissed(false)
	}
	if (floats) {
		// Fields can point at this text as their description, so it stays in
		// the page after the toast is closed.
		if (dismissed) return <span hidden>{props.children}</span>
		return (
			<ToastPortal
				tone={props.tone === 'error' ? 'error' : 'info'}
				onDismiss={() => setDismissed(true)}
			>
				{props.children}
			</ToastPortal>
		)
	}
	return (
		<p
			role={props.tone === 'error' ? 'alert' : 'status'}
			aria-live={props.tone === 'error' ? 'assertive' : 'polite'}
			css={{
				color: props.tone === 'error' ? colors.error : colors.text,
				margin: 0,
			}}
		>
			{props.children}
		</p>
	)
}

type AccountManagementPanelProps = {
	id?: string
	title?: AccountManagementSlot
	description?: AccountManagementSlot
	children?: AccountManagementSlot
	asForm?: boolean
	onSubmit?: (event: FormEvent<HTMLFormElement>) => void
	ariaLabel?: string
	/** Heading id; the section is then labelled by its heading. */
	headingId?: string
	/** Controls on the heading row, aligned to the end. */
	actions?: AccountManagementSlot
	/** `attention` marks a section that lists something to fix. */
	tone?: 'default' | 'attention'
	testId?: string
	/** Marks the section `aria-busy` while its content loads or saves. */
	busy?: boolean
}

export function AccountManagementPanel(props: AccountManagementPanelProps) {
	const title = props.title ? (
		<h2 id={props.headingId} css={accountSectionTitleCss}>
			{props.title}
		</h2>
	) : null
	const content = () => (
		<>
			{props.title || props.description || props.actions ? (
				<Stack gap="sm">
					{props.actions ? (
						<Inline justify="between" gap="sm">
							{title}
							<Inline>{props.actions}</Inline>
						</Inline>
					) : (
						title
					)}
					{props.description ? (
						<p css={accountSectionLedeCss}>{props.description}</p>
					) : null}
				</Stack>
			) : null}
			{props.children}
		</>
	)
	const sectionCss =
		props.tone === 'attention'
			? [accountSectionCss, accountSectionAttentionCss]
			: accountSectionCss

	return props.asForm ? (
		<form
			id={props.id}
			method="post"
			noValidate
			css={sectionCss}
			data-testid={props.testId}
			data-account-section=""
			onSubmit={props.onSubmit}
		>
			{content()}
		</form>
	) : (
		<section
			id={props.id}
			aria-label={props.headingId ? undefined : props.ariaLabel}
			aria-labelledby={props.headingId}
			aria-busy={props.busy || undefined}
			data-testid={props.testId}
			data-account-section=""
			css={sectionCss}
		>
			{content()}
		</section>
	)
}

/** Warning edge on the shared card; the copy carries the message. */
const accountSectionAttentionCss: CSSObject = {
	borderColor: `color-mix(in srgb, ${colors.warning} 55%, ${colors.borderSubtle})`,
	boxShadow: `inset 3px 0 0 ${colors.warning}`,
	'@media (prefers-color-scheme: dark)': {
		boxShadow: `inset 3px 0 0 ${colors.warning}`,
	},
}

type MetadataGridProps = {
	items: Array<{
		/** Defaults to `label`; pass one when two rows can share a label. */
		key?: string
		label: string
		value: AccountManagementSlot
	}>
}

export function MetadataGrid(props: MetadataGridProps) {
	return (
		<dl
			css={{
				display: 'grid',
				// Columns come from the room available rather than a per-page
				// count. A declared `columns={3}` divided the 376px detail pane
				// into 115px columns, which is a third of a UUID. The 14rem floor
				// is what an id needs at the `IdValue` size; below two of those
				// the band is a single column on its own, at every viewport,
				// without a breakpoint having to guess the container's width.
				// The `min()` keeps the floor from overflowing a container
				// narrower than the floor itself.
				gridTemplateColumns: 'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))',
				gap: spacing.md,
				margin: 0,
			}}
		>
			{props.items.map((item) => (
				<div key={item.key ?? item.label} css={{ minWidth: 0 }}>
					<dt css={fieldLabelCss}>{item.label}</dt>
					<dd
						css={{
							margin: 0,
							color: colors.text,
							minWidth: 0,
							overflowWrap: 'anywhere',
						}}
					>
						{item.value}
					</dd>
				</div>
			))}
		</dl>
	)
}

/**
 * An identifier is a copy target, not a sentence. The value stays on one line
 * and clips, so a 36-character UUID can no longer break a metadata column into
 * five lines of hex.
 *
 * The whole string stays in the DOM — clipping is CSS, never a truncated
 * substring — so a screen reader still reads the id in full, and `user-select:
 * all` turns one click into a whole-value selection for anyone the clipboard
 * button does not work for. `title` is the mouse-hover convenience on top of
 * that, not the mechanism.
 */
export function IdValue(props: {
	value: string
	visibleCharacters?: number
	/** Field name, so the copy button says which id it takes. */
	label: string
}) {
	return (
		<span
			css={{
				display: 'flex',
				alignItems: 'center',
				gap: spacing.xs,
				minWidth: 0,
			}}
		>
			<code
				title={props.value}
				css={{
					minWidth: 0,
					overflow: 'hidden',
					textOverflow: 'ellipsis',
					whiteSpace: 'nowrap',
					userSelect: 'all',
					fontFamily: 'monospace',
					fontSize: typography.fontSize.sm,
					padding: `${spacing.xs} ${spacing.sm}`,
					borderRadius: radius.sm,
					border: `1px solid ${colors.border}`,
					backgroundColor: colors.background,
					color: colors.text,
				}}
			>
				{props.visibleCharacters === undefined ? (
					props.value
				) : (
					<span
						css={{
							display: 'block',
							overflow: 'hidden',
							textOverflow: 'ellipsis',
							maxWidth: `${props.visibleCharacters + 1}ch`,
						}}
					>
						{props.value}
					</span>
				)}
			</code>
			{/* The icon follows the ID; the label names what it copies. */}
			<CopyTextButton
				value={props.value}
				iconOnly
				ariaLabel={`Copy ${props.label}`}
			/>
		</span>
	)
}

/**
 * A timestamp in a metadata cell reads as one token: a locale string breaking
 * after its comma looks like two values, and tabular figures keep a column of
 * them from shifting sideways as the digits change.
 */
export function TimestampValue(props: {
	value: string | null
	fallback?: string
}) {
	return (
		<span
			css={{
				whiteSpace: 'nowrap',
				fontVariantNumeric: 'tabular-nums',
			}}
		>
			{formatNullableTimestamp(props.value, props.fallback ?? '—')}
		</span>
	)
}

/**
 * Quiet surface callout, matching the prototype's `.onboard-callout` chrome.
 * The redesign never uses green as a background wash — emphasis lives in the
 * callout's copy and action, not its border.
 */
export const noticeCardCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	padding: spacing.lg,
	...surfaceCardCss,
}
