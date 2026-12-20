import { css, type TokenamiProperties } from '@tokenami/css'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { useMatches, useRouteContext } from '@tanstack/react-router'
import type { MatchedPageNavigation } from '../page-navigation.ts'
import { appShellForMatches } from '../app-shell.ts'

import { useContext, type ReactNode, type FormEvent, type Ref } from 'react'
import { surfaceCardCss } from '#universal/styles/surface.ts'
import { WorkspaceSwitcher } from '../components/workspace-switcher.tsx'
import { WorkspaceLayoutContext } from '../workspace-layout-context.ts'
import { organizationsWithSignupFallback } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { formatNullableTimestamp } from '../components/local-timestamp.tsx'
import {
	colors,
	layoutMaxWidths,
	pageGutter,
	radius,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import { fieldLabelCss } from '#universal/styles/style-primitives.ts'
import { useShellData } from '../routes/__root.tsx'
import { getSessionDisplayName, type SessionInfo } from '#client/session.ts'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import {
	accountRailGroups,
	accountRailOrgSlug,
	isAccountNavItemSelected,
	railTabsForSelection,
	workspaceRailGroups,
	type AccountRailGroup,
} from '#client/routes/account-rail.ts'
import type { IconName } from '../components/icon.tsx'
import {
	EntityExplainer,
	resolveEntityExplainer,
	type EntityExplainerId,
} from './entity-explainer.tsx'
import { AccountSectionTabs } from './account-section-tabs.tsx'
import { AccountManagementLinkNav } from './account-management-link-nav.tsx'

export { AccountManagementInlineLinkNav } from './account-management-link-nav.tsx'

/*
 * Account-area visual language, ported from the redesign prototype
 * (`landing/account.html` + the `.account-*` blocks in `landing/styles.css`).
 * Sections use shared card surfaces, headings speak in the
 * display face, ledes are muted and measured, and nav links are quiet pills
 * that only go green when current.
 */

/** Shared account section card. */
const accountSectionCss: TokenamiProperties = css(surfaceCardCss, {
	'--padding': `clamp(${spacing.md}, 2vw, ${spacing.lg})`,
	'--scroll-margin-top': '5.5rem',
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': spacing.md,
}).style

/** `.account-section h2` — display face, quiet weight. */
const accountSectionTitleCss: TokenamiProperties = {
	'--margin': 0,
	'--min-width': '0',
	'--overflow-wrap': 'anywhere',
	'--font-size': typography.fontSize.lg,
	'--font-weight': typography.fontWeight.semibold,
	'--letter-spacing': '-0.014em',
	'--color': colors.text,
	'--line-height': 1.2,
}

/** `.account-section > p` — muted lede with a reading measure. */
const accountSectionLedeCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.base,
	'--max-width': '60ch',
	'--text-wrap': 'balance',
}

/** `.verified` — the little green status pill next to the account email. */

/** `.account-actions` — wrapping row of small pill/ghost actions. */
export const accountActionsCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
}

/** `.account-more` — quiet green disclosure ("Change email"). */
export const accountDisclosureCss: TokenamiProperties = {
	'--{&>summary}_cursor': 'pointer',
	'--{&>summary}_font-weight': 600,
	'--{&>summary}_color': colors.primaryText,
	'--{&>summary}_width': 'fit-content',
	'--{&>summary}_min-height': '44px',
	'--{&>summary}_box-sizing': 'border-box',
	'--{&>summary}_padding-block': spacing.sm,
	'--{&>summary}_transition': `color ${transitions.fast}`,
	'--fine-pointer_{&>summary:hover}_color': colors.text,
	'--{&[open]>summary}_margin-bottom': spacing.sm,
	'--motion_{&>:not(summary)}_transition': `opacity 200ms ${transitions.easeOut}, translate 200ms ${transitions.easeOut}`,
	'--starting_{&>:not(summary)}_opacity': 0,
	'--starting_{&>:not(summary)}_translate': '0 4px',
}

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
			{...css(
				{
					'--width': '100%',
					'--max-width': sharedLayout
						? props.maxWidth &&
							(props.layout === 'form' || props.layout === 'detail')
							? `min(${previousContentWidth}, ${props.maxWidth})`
							: workspacePageWidths[props.layout ?? 'detail']
						: hasNavigation
							? layoutMaxWidths.extended
							: (props.maxWidth ?? layoutMaxWidths.extended),
					'--margin': sharedLayout ? 0 : '0 auto',
					'--flex-grow': 1,
					'--box-sizing': 'border-box',
					'--display': 'grid',
					'--align-content': 'start',
					'--padding': sharedLayout
						? 0
						: `0 ${pageGutter} clamp(var(--space_2xl), 7vw, calc(var(--space_2xl) + var(--space_xl)))`,
				},
				hasNavigation
					? {
							'--grid-template-columns': '200px minmax(0, 1fr)',
							'--column-gap': `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} + ${spacing.lg}))`,
						}
					: {},
				{ '--max-600_grid-template-columns': 'minmax(0, 1fr)' },
			)}
		>
			{hasNavigation && props.currentHref ? <ShellNavigation /> : null}
			<div
				data-account-content
				{...css(
					{
						'--min-width': '0',
						'--padding-top': sharedLayout
							? 0
							: 'clamp(var(--space_xl), 5vw, calc(var(--space_2xl) + var(--space_sm)))',
						'--display': 'grid',
						'--align-content': 'start',
						'--align-items': 'start',
						'--gap': hasNavigation ? accountSectionGap : spacing.xl,
					},
					!sharedLayout && props.maxWidth
						? { '--{&>*}_max-width': props.maxWidth }
						: {},
					{
						'--max-600_gap': spacing.xl,
						'--max-600_padding-top': sharedLayout
							? 0
							: hasNavigation
								? spacing.xl
								: 'clamp(var(--space_xl), 5vw, calc(var(--space_2xl) + var(--space_sm)))',
					},
				)}
			>
				{props.busy ? <LoadingIndicator label="Loading…" overlay /> : null}
				{props.children}
			</div>
		</section>
	)
}

export function ShellWorkspaceSwitcher({
	navigation,
}: {
	navigation: MatchedPageNavigation
}) {
	const session = useShellData().session
	const rail = pageRail({ session, navigation })
	if (navigation.rail === 'admin' || !rail.workspaceSwitcher) return null
	return (
		<div
			data-rail-switcher
			{...css({
				'--flex-shrink': 0,
				'--padding': `0 ${spacing.md} ${spacing.md}`,
				'--transition': 'padding 240ms cubic-bezier(.22,1,.36,1)',

				// Narrow layouts use the drawer switcher inside the mobile menu.
				'--max-600_display': 'none',
			})}
		>
			<WorkspaceSwitcher {...rail.workspaceSwitcher} placement="rail" />
		</div>
	)
}

export function ShellNavigation({
	navigation,
	separateWorkspaceSwitcher = false,
	mobileFooter,
}: {
	navigation?: MatchedPageNavigation
	separateWorkspaceSwitcher?: boolean
	mobileFooter?: ReactNode
} = {}) {
	const session = useShellData().session
	const context = useRouteContext({ strict: false })
	const pageNavigation = navigation ?? context.pageNavigation
	const admin = pageNavigation?.rail === 'admin'
	const rail = pageRail({ session, navigation: pageNavigation })
	return (
		<div
			data-account-navigation
			{...css({
				'--min-width': '0',
				'--max-600_padding-top': `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
			})}
		>
			<AccountManagementLinkNav
				mobileFooter={mobileFooter}
				workspaceSwitcher={admin ? undefined : rail.workspaceSwitcher}
				// Rail copy lives in ShellWorkspaceSwitcher above the scroll region;
				// keep the drawer copy so narrow viewports still get a switcher.
				workspaceSwitcherPlacement={
					separateWorkspaceSwitcher ? 'drawer' : 'both'
				}
				label={admin ? 'Admin sections' : rail.label}
				heading={admin || separateWorkspaceSwitcher ? undefined : rail.heading}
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
						: railLinkGroups(rail.groups, pageNavigation?.item)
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
			{...css({
				'--display': 'flex',
				'--justify-content': 'space-between',
				'--align-items': 'flex-start',
				'--gap': spacing.md,
				'--flex-wrap': 'wrap',
			})}
		>
			<Stack gap="sm" {...css({ '--min-width': '0' })}>
				{props.eyebrow ?? null}
				<Inline gap="xs" wrap={false}>
					<h1
						{...css({
							'--font-size': 'clamp(1.75rem, 3vw, 2rem)',
							'--font-weight': 650,
							'--letter-spacing': '-0.026em',
							'--line-height': 1.08,
							'--color': colors.text,
							'--margin': 0,
						})}
					>
						{props.title}
					</h1>
					{props.titleAside ?? null}
				</Inline>
				{props.description ? (
					<p {...css({ '--color': colors.textMuted, '--margin': 0 })}>
						{props.description}
					</p>
				) : null}
			</Stack>
			{props.actions ? <Inline>{props.actions}</Inline> : null}
		</header>
	)
}

const adminNavItems = [
	{
		href: '/admin/orgs',
		label: 'Organizations',
		icon: 'users',
		id: 'orgs',
	},
	{
		href: '/admin/users',
		label: 'Users',
		icon: 'users',
		id: 'users',
	},
	{
		href: '/admin/insights',
		label: 'Insights',
		icon: 'pie-chart',
		id: 'insights',
	},
	{
		href: '/admin/reserved-usernames',
		label: 'Reserved usernames',
		icon: 'user-cross',
		id: 'reserved-usernames',
	},
	{
		href: '/admin/feature-flags',
		label: 'Feature flags',
		icon: 'flag',
		id: 'feature-flags',
	},
	{
		href: '/admin/platform-integrations',
		label: 'Platform integrations',
		icon: 'globe',
		id: 'platform-integrations',
	},
	{
		href: '/admin/starter-templates',
		label: 'Starter templates',
		icon: 'box',
		id: 'starter-templates',
	},
	{
		href: '/admin/provider-marks',
		label: 'Provider marks',
		icon: 'photo',
		id: 'provider-marks',
	},
	{
		href: '/admin/codemods',
		label: 'Codemods',
		icon: 'code',
		id: 'codemods',
	},
	{
		href: '/admin/roles',
		label: 'Roles',
		icon: 'shield',
		id: 'roles',
	},
	{
		href: '/admin/community-reports',
		label: 'Community reports',
		icon: 'warning-triangle',
		id: 'community-reports',
	},
	{
		href: routes.adminPlatformFeedback.href(),
		label: 'Platform feedback',
		icon: 'message',
		id: 'platform-feedback',
	},
	{
		href: '/admin/system-email',
		label: 'System email',
		icon: 'inbox',
		id: 'system-email',
	},
] as const satisfies ReadonlyArray<{
	href: string
	label: string
	icon: IconName
	id: string
}>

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
		note: group.note,
		items: group.items.map((item) => ({
			href: item.href,
			label: item.label,
			icon: item.icon,
			...(item.experiment ? { experiment: true } : {}),
			active: isAccountNavItemSelected(item, itemId),
		})),
	}))
}

function pageRail(input: {
	session: SessionInfo | null
	navigation: MatchedPageNavigation | undefined
}) {
	const organizations = input.session?.organizations ?? []
	if (input.navigation?.rail !== 'workspace') {
		return {
			label: 'Account sections',
			heading: { eyebrow: 'Account' },
			workspaceSwitcher: undefined,
			groups: accountRailGroups(),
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
	// stays on the URL org without inventing Owner-only Billing.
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
}

export function AccountManagementMessage(props: AccountManagementMessageProps) {
	return (
		<p
			role={props.tone === 'error' ? 'alert' : 'status'}
			aria-live={props.tone === 'error' ? 'assertive' : 'polite'}
			{...css({
				'--color': props.tone === 'error' ? colors.error : colors.text,
				'--margin': 0,
			})}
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
		<h2 id={props.headingId} {...css(accountSectionTitleCss)}>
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
						<p {...css(accountSectionLedeCss)}>{props.description}</p>
					) : null}
				</Stack>
			) : null}
			{props.children}
		</>
	)
	const sectionProps = css(
		accountSectionCss,
		props.tone === 'attention' && accountSectionAttentionCss,
	)

	return props.asForm ? (
		<form
			id={props.id}
			method="post"
			noValidate
			{...sectionProps}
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
			{...sectionProps}
		>
			{content()}
		</section>
	)
}

/** Warning edge on the shared card; the copy carries the message. */
const accountSectionAttentionCss: TokenamiProperties = {
	'--border-color': `color-mix(in srgb, ${colors.warning} 55%, ${colors.borderSubtle})`,
	'--box-shadow': `inset 3px 0 0 ${colors.warning}`,
	'--dark_box-shadow': `inset 3px 0 0 ${colors.warning}`,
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
			{...css({
				'--display': 'grid',

				// Columns come from the room available rather than a per-page
				// count. A declared `columns={3}` divided the 376px detail pane
				// into 115px columns, which is a third of a UUID. The 14rem floor
				// is what an id needs at the `IdValue` size; below two of those
				// the band is a single column on its own, at every viewport,
				// without a breakpoint having to guess the container's width.
				// The `min()` keeps the floor from overflowing a container
				// narrower than the floor itself.
				'--grid-template-columns':
					'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))',
				'--gap': spacing.md,
				'--margin': 0,
			})}
		>
			{props.items.map((item) => (
				<div key={item.key ?? item.label} {...css({ '--min-width': '0' })}>
					<dt {...css(fieldLabelCss)}>{item.label}</dt>
					<dd
						{...css({
							'--margin': 0,
							'--color': colors.text,
							'--min-width': '0',
							'--overflow-wrap': 'anywhere',
						})}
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
			{...css({
				'--display': 'flex',
				'--align-items': 'center',
				'--gap': spacing.xs,
				'--min-width': '0',
			})}
		>
			<code
				title={props.value}
				{...css({
					'--min-width': '0',
					'--overflow': 'hidden',
					'--text-overflow': 'ellipsis',
					'--white-space': 'nowrap',
					'--user-select': 'all',
					'--font-family': 'monospace',
					'--font-size': typography.fontSize.sm,
					'--padding': `${spacing.xs} ${spacing.sm}`,
					'--border-radius': radius.sm,
					'--border': `1px solid ${colors.border}`,
					'--background-color': colors.background,
					'--color': colors.text,
				})}
			>
				{props.visibleCharacters === undefined ? (
					props.value
				) : (
					<span
						{...css({
							'--display': 'block',
							'--overflow': 'hidden',
							'--text-overflow': 'ellipsis',
							'--max-width': `${props.visibleCharacters + 1}ch`,
						})}
					>
						{props.value}
					</span>
				)}
			</code>
			<CopyTextButton
				value={props.value}
				variant="chip"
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
			{...css({
				'--white-space': 'nowrap',
				'--font-variant-numeric': 'tabular-nums',
			})}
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
export const noticeCardCss: TokenamiProperties = css(
	{
		'--display': 'grid',
		'--gap': spacing.md,
		'--padding': spacing.lg,
	},
	surfaceCardCss,
).style
