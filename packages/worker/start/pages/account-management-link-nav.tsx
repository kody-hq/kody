import { css, type TokenamiProperties } from '@tokenami/css'
import {
	closeDetails,
	closeDetailsOnLinkClick,
	useCloseOnNavigation,
} from '../components/close-on-navigation.ts'

import type { ReactNode } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { ExperimentBadge } from '../components/experiment-badge.tsx'
import { renderIcon, type IconName } from '../components/icon.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	accountRailGapBelowHeader,
	siteHeaderHeight,
} from '#universal/styles/style-primitives.ts'
import {
	WorkspaceSwitcher,
	type WorkspaceSwitcherData,
} from '../components/workspace-switcher.tsx'

type AccountManagementLinkNavItem = {
	href: string
	label: string
	active: boolean
	icon?: IconName
	/** Marks a feature that is still an experiment. */
	experiment?: boolean
}

type AccountManagementLinkNavGroup = {
	note?: string
	label: string | null
	items: Array<AccountManagementLinkNavItem>
}

type AccountManagementLinkNavProps = {
	mobileFooter?: ReactNode
	label: string
	/** Names whose settings these are: "Account", or "Workspace" plus `@slug`. */
	heading?: { eyebrow: string; name?: string }
	/** Draws the heading as the organization switcher (workspace rails). */
	workspaceSwitcher?: WorkspaceSwitcherData
	/**
	 * Where to render `workspaceSwitcher`. `drawer` keeps the mobile menu
	 * switcher when the desktop rail copy lives outside this component.
	 */
	workspaceSwitcherPlacement?: 'both' | 'rail' | 'drawer'
	groups: Array<AccountManagementLinkNavGroup>
}

type AccountManagementInlineLinkNavProps = {
	label: string
	items: Array<AccountManagementLinkNavItem>
}

const railHeadingCss = {
	'--display': 'grid',
	'--gap': '0.1rem',
	'--padding': `0 ${spacing.sm} ${spacing.sm}`,
	'--margin': 0,
	'--min-width': '0',
}

const railEyebrowCss = {
	'--font-size': '0.72rem',
	'--font-weight': 650,
	'--letter-spacing': '0.06em',
	'--text-transform': 'uppercase',
	'--color': colors.textMuted,
}

const railNameCss = {
	'--font-weight': 650,
	'--font-size': '0.875rem',
	'--color': colors.text,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
}

const [railGroupLabelClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_md) var(--space_sm) var(--space_xs)',
	'--font-size': '0.72rem',
	'--font-weight': 650,
	'--letter-spacing': '0.06em',
	'--text-transform': 'uppercase',
	'--color': 'var(--color_text-muted)',
})()

const [railGroupClass] = css.compose({
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': '0.1rem',
})()

function renderRailHeading(heading: AccountManagementLinkNavProps['heading']) {
	if (!heading) return null
	return (
		<p {...css(railHeadingCss)} data-account-nav-heading>
			<span {...css(railEyebrowCss)}>{heading.eyebrow}</span>
			{heading.name ? <span {...css(railNameCss)}>{heading.name}</span> : null}
		</p>
	)
}

function renderRailGroups(
	groups: Array<AccountManagementLinkNavGroup>,
	linkClass: string | undefined,
) {
	return groups.map((group, index) => (
		<div
			key={group.label ?? `group-${index}`}
			role={group.label ? 'group' : undefined}
			aria-label={group.label ?? undefined}
			className={railGroupClass}
		>
			{group.label ? (
				<p data-rail-section aria-hidden="true" className={railGroupLabelClass}>
					<span data-rail-label>{group.label}</span>
				</p>
			) : null}
			{group.note ? (
				<p
					{...css({
						'--margin': 0,
						'--padding': `${spacing.xs} ${spacing.sm} ${spacing.sm}`,
						'--font-size': '0.8rem',
						'--line-height': 1.4,
						'--color': colors.textMuted,
					})}
					data-rail-label
					data-testid="account-rail-group-note"
				>
					{group.note}
				</p>
			) : null}
			{renderAccountNavLinks(group.items, linkClass)}
		</div>
	))
}

// Both the desktop rail and the mobile drawer render every link on the server.
const accountLink = css.compose({
	'--position': 'relative',
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--color': 'var(--color_text-muted)',
	'--font-weight': 'var(--weight_normal)',
	'--font-size': '0.875rem',
	'--text-decoration': 'none',
	'--transition':
		'color var(--transition_fast), background-color var(--transition_fast)',
	'--{&_[data-icon]}_flex': 'none',
	'--fine-pointer_hover_color': 'var(--color_text)',
	'--fine-pointer_hover_background-color': 'var(--color_surface)',
	'--fine-pointer_hover_transition': 'none',
	'--current_font-weight': 'var(--weight_medium)',
	'--current_color': 'var(--color_primary-text)',
	'--current_background-color': 'var(--color_primary-soft)',
})

const [railLinkClass] = css.compose({
	includes: [accountLink],
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--border-radius': '10px',
})()

const [mobileLinkClass] = css.compose({
	includes: [accountLink],
	'--min-height': '44px',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-radius': '0.45rem',
})()

const [accountMobileMenuClass] = css.compose({
	'--display': 'none',
	'--position': 'relative',
	'--border': '1px solid var(--color_border)',
	'--border-radius': '0.75rem',
	'--background': 'var(--color_surface)',
	'--{&>summary}_display': 'flex',
	'--{&>summary}_align-items': 'center',
	'--{&>summary}_gap': 'var(--space_sm)',
	'--{&>summary}_min-height': '44px',
	'--{&>summary}_padding': 'var(--space_sm) var(--space_md)',
	'--{&>summary}_cursor': 'pointer',
	'--{&>summary}_font-weight': 650,
	'--{&>summary}_color': 'var(--color_text)',
	'--{&>summary}_list-style': 'none',
	'--{&>summary::-webkit-details-marker}_display': 'none',
	'--{&>summary::marker}_content': '""',
	'--{&>summary_[data-icon]}_flex': 'none',
	'--{&>summary_[data-icon]}_color': 'var(--color_text-muted)',
	'--{&>div}_position': 'absolute',
	'--{&>div}_top': '100%',
	'--{&>div}_inset-inline': '0',
	'--{&>div}_z-index': 1,
	'--{&>div}_max-height': '65dvh',
	'--{&>div}_overflow-y': 'auto',
	'--{&>div}_border': '1px solid var(--color_border)',
	'--{&>div}_border-radius': '0.75rem',
	'--{&>div}_background': 'var(--color_surface)',
	'--{&_nav}_display': 'grid',
	'--{&_nav}_gap': '0.1rem',
	'--{&_nav}_padding': 'var(--space_sm) var(--space_sm) var(--space_sm)',
	'--max-600_display': 'block',
})()

const accountMobileMenuCurrentCss: TokenamiProperties = {
	'--color': colors.textMuted,
	'--font-weight': 500,
	'--font-size': '0.9rem',
}

function renderAccountNavLinks(
	items: Array<AccountManagementLinkNavItem>,
	linkClass: string | undefined,
) {
	return items.map((item) => (
		<SiteLink
			key={item.href}
			href={item.href}
			aria-current={item.active ? 'page' : undefined}
			className={linkClass}
		>
			{item.icon ? renderIcon(item.icon, { size: '1.05em' }) : null}
			<span data-rail-label>
				{item.label}
				{item.experiment ? (
					<ExperimentBadge id={`experiment-rail-${item.href}`} superscript />
				) : null}
			</span>
		</SiteLink>
	))
}

export function AccountManagementLinkNav(props: AccountManagementLinkNavProps) {
	const closeOnNavigation = useCloseOnNavigation(closeDetails)
	{
		const current = props.groups
			.flatMap((group) => group.items)
			.find((item) => item.active)
		const switcherPlacement = props.workspaceSwitcherPlacement ?? 'both'
		const showRailSwitcher =
			Boolean(props.workspaceSwitcher) &&
			(switcherPlacement === 'both' || switcherPlacement === 'rail')
		const showDrawerSwitcher =
			Boolean(props.workspaceSwitcher) &&
			(switcherPlacement === 'both' || switcherPlacement === 'drawer')
		return (
			<>
				<nav
					aria-label={props.label}
					data-account-nav
					{...css({
						// Normal flow reserves the full rail height in server-rendered HTML.
						'--height': '100%',
						'--width': '200px',
						'--max-600_display': 'none',
					})}
				>
					<div
						{...css({
							// Sticks at the header bottom so natural and sticky
							// tops match (no short-list jump). Padding restores
							// the established long-list breathing room so the
							// first rail content lands at `accountRailContentTop`.
							'--position': 'sticky',
							'--top': siteHeaderHeight,
							'--padding-top': accountRailGapBelowHeader,
							'--display': 'flex',
							'--flex-direction': 'column',
							'--gap': '0.1rem',
						})}
					>
						{showRailSwitcher && props.workspaceSwitcher ? (
							<WorkspaceSwitcher
								{...props.workspaceSwitcher}
								placement="rail"
							/>
						) : (
							renderRailHeading(props.heading)
						)}
						{renderRailGroups(props.groups, railLinkClass)}
					</div>
				</nav>
				<details
					className={accountMobileMenuClass}
					ref={closeOnNavigation}
					onClickCapture={closeDetailsOnLinkClick}
				>
					<summary>
						{renderIcon('menu', { size: '1.05em' })}
						<span>
							{props.heading?.name ?? props.heading?.eyebrow ?? props.label}
						</span>
						{current ? (
							<span {...css(accountMobileMenuCurrentCss)}>{current.label}</span>
						) : null}
					</summary>
					<div>
						<nav aria-label={props.label}>
							{showDrawerSwitcher && props.workspaceSwitcher ? (
								<WorkspaceSwitcher
									{...props.workspaceSwitcher}
									placement="drawer"
								/>
							) : null}
							{renderRailGroups(props.groups, mobileLinkClass)}
						</nav>
						{props.mobileFooter}
					</div>
				</details>
			</>
		)
	}
}

/**
 * In-flow pill row for filters and other secondary link sets. Do not use
 * `AccountManagementLinkNav` for this — that component is the unique
 * `[data-account-nav]` rail rendered in the shell navigation column.
 */
export function AccountManagementInlineLinkNav(
	props: AccountManagementInlineLinkNavProps,
) {
	return (
		<nav
			aria-label={props.label}
			{...css({
				'--display': 'flex',
				'--flex-wrap': 'wrap',
				'--align-items': 'center',
				'--gap': spacing.xs,
			})}
		>
			{props.items.map((item) => (
				<SiteLink
					key={item.href}
					href={item.href}
					aria-current={item.active ? 'page' : undefined}
					className={mobileLinkClass}
				>
					{item.label}
					{item.experiment ? (
						<ExperimentBadge id={`experiment-menu-${item.href}`} />
					) : null}
				</SiteLink>
			))}
		</nav>
	)
}
