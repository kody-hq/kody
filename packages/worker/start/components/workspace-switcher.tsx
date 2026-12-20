import { css } from '@tokenami/css'
import { useCallback, useRef, useState } from 'react'
import { useRouteContext } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { loadWorkspaceInviteCount } from '#start/server/shell'
import { createPageQuery } from '../page-query.ts'
import { Menu, MenuTrigger, type MenuActions } from './menu.tsx'
import {
	closeDetailsAndFocusToggle,
	mobileNavigationLink,
	useCloseOnNavigation,
} from './close-on-navigation.ts'
import { workspaceSwitchHref } from '#client/routes/account-rail.ts'
import {
	SwitcherPopup,
	renderIconWell,
	renderSwitcherRow,
	switcherActionsCss,
	switcherEyebrowCss,
	switcherListCss,
	type SwitcherRow,
} from './switcher-menu.tsx'
import { renderIcon } from './icon.tsx'
import {
	orgIdentity,
	orgRoleLabel,
	orgSwitcherEntries,
	type OrganizationSummary,
	type WorkspaceSwitchTarget,
	type OrgSwitcherEntry,
} from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	transitions,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import { UserAvatar } from './user-avatar.tsx'

export type WorkspaceSwitcherData = {
	/** The organization the rail belongs to. */
	currentSlug: string
	organizations: ReadonlyArray<OrganizationSummary>
	inviteCount: number
	username: string
	displayName: string
	avatarUrl: string | null
	switchTarget?: WorkspaceSwitchTarget
}

/**
 * Desktop rail heading or the narrow rail drawer. Both render on every page
 * (CSS shows one), so each needs its own panel id and anchor name.
 */
export type WorkspaceSwitcherPlacement = 'rail' | 'drawer'

function triggerTestId(placement: WorkspaceSwitcherPlacement) {
	switch (placement) {
		case 'rail':
			return 'org-switcher'
		case 'drawer':
			return 'org-switcher-drawer'
		default: {
			const exhaustive: never = placement
			return exhaustive
		}
	}
}

/**
 * The organization rows, then Create organization and Invites. Each org row
 * keeps the current page when the target org can open it, otherwise opens
 * that org's workspace home.
 */
function workspaceSwitcherRows(data: WorkspaceSwitcherData) {
	const viewer = { displayName: data.displayName, avatarUrl: data.avatarUrl }
	const listed = data.organizations.some((org) => org.slug === data.currentSlug)
	// Stale session lists can omit the URL org on `/@slug/-/…`. Show a
	// member-shaped row for it so it can still be seen and re-selected,
	// without inventing Owner-only (Billing) links.
	const synthesized: OrganizationSummary | null = listed
		? null
		: {
				slug: data.currentSlug,
				displayName: null,
				role: 'member',
				personal: data.currentSlug === data.username,
			}
	const toRow = (entry: OrgSwitcherEntry): SwitcherRow => {
		switch (entry.kind) {
			case 'create':
				return {
					key: 'create',
					href: routes.accountOrganizationsNew.href(),
					label: 'Create organization',
					detail: null,
					ariaCurrent: undefined,
					selected: false,
					leading: renderIconWell('plus'),
					badge: null,
				}
			case 'invites':
				return {
					key: 'invites',
					href: `${routes.accountOrganizations.href()}#invites`,
					label: 'Invites',
					detail: null,
					ariaCurrent: undefined,
					selected: false,
					leading: renderIconWell('mail'),
					badge: entry.count > 0 ? String(entry.count) : null,
				}
			case 'org': {
				const identity = orgIdentity(entry.org, viewer)
				const role = entry.showRole ? orgRoleLabel(entry.org.role) : null
				const selected = entry.org.slug === data.currentSlug
				return {
					key: entry.org.slug,
					href: workspaceSwitchHref(data.switchTarget, entry.org),
					label: identity.name,
					detail: identity.hasName
						? [identity.handle, role].filter(Boolean).join(' · ')
						: role,
					ariaCurrent: selected ? 'true' : undefined,
					selected,
					leading: (
						<UserAvatar
							displayName={identity.avatarName}
							avatarUrl={identity.avatarUrl}
							size={28}
							variant="well"
						/>
					),
					badge: null,
				}
			}
			default: {
				const exhaustive: never = entry
				return exhaustive
			}
		}
	}
	const entries = orgSwitcherEntries(data.organizations, data.inviteCount)
	const orgRows = entries.filter((entry) => entry.kind === 'org').map(toRow)
	return {
		current:
			data.organizations.find((org) => org.slug === data.currentSlug) ??
			synthesized,
		orgRows: synthesized
			? [toRow({ kind: 'org', org: synthesized, showRole: true }), ...orgRows]
			: orgRows,
		actionRows: entries.filter((entry) => entry.kind !== 'org').map(toRow),
	}
}

const workspaceInviteCountQuery = createPageQuery(
	'loadWorkspaceInviteCount',
	loadWorkspaceInviteCount,
)

/** The current organization opens the workspace switcher in the rail or drawer. */
export function WorkspaceSwitcher(
	props: WorkspaceSwitcherData & { placement: WorkspaceSwitcherPlacement },
) {
	const menuActions = useRef<MenuActions>(null)
	const { actorKey } = useRouteContext({ from: '__root__' })
	const [open, setOpen] = useState(false)
	const invites = useQuery({
		...workspaceInviteCountQuery(actorKey, undefined),
		enabled: open && actorKey !== null,
	})
	const trigger = useRef<HTMLButtonElement>(null)
	const closeOnNavigation = useCloseOnNavigation(
		useCallback(() => menuActions.current?.close(), []),
	)
	const triggerRef = useCallback((node: HTMLButtonElement | null) => {
		trigger.current = node
		const drawer = node?.closest('details')
		if (!drawer) return
		const close = () => {
			if (!drawer.open) menuActions.current?.close()
		}
		drawer.addEventListener('toggle', close)
		return () => {
			trigger.current = null
			drawer.removeEventListener('toggle', close)
		}
	}, [])
	const { placement } = props
	const { current, orgRows, actionRows } = workspaceSwitcherRows({
		...props,
		inviteCount: invites.isError
			? props.inviteCount
			: (invites.data ?? props.inviteCount),
	})
	const identity = current
		? orgIdentity(current, {
				displayName: props.displayName,
				avatarUrl: props.avatarUrl,
			})
		: null
	const label = identity?.handle ?? `@${props.currentSlug}`
	return (
		<div
			ref={closeOnNavigation}
			data-account-nav-heading
			className={headingClass}
		>
			<Menu
				key={props.placement}
				actionsRef={menuActions}
				onOpenChange={setOpen}
			>
				<MenuTrigger
					id={triggerTestId(placement)}
					ref={triggerRef}
					aria-label={`${label}: switch organization`}
					title={current?.displayName ?? undefined}
					data-testid={triggerTestId(placement)}
					{...css(triggerCss)}
				>
					<UserAvatar
						displayName={identity?.avatarName ?? label}
						avatarUrl={identity?.avatarUrl ?? null}
						size={24}
						variant="well"
					/>
					<span data-rail-label className={triggerLabelClass}>
						{label}
					</span>
					<span data-rail-label aria-hidden="true" className={chevronClass}>
						{renderIcon('chevron-down', { size: '1rem' })}
					</span>
				</MenuTrigger>
				<SwitcherPopup
					testId={`${triggerTestId(placement)}-panel`}
					label="Switch organization"
					align="start"
					width={placement === 'drawer' ? 'var(--anchor-width)' : '20rem'}
					onClickCapture={
						placement === 'drawer'
							? (event) => {
									const drawer = trigger.current?.closest('details')
									if (drawer && mobileNavigationLink(event)) {
										closeDetailsAndFocusToggle(drawer)
									}
								}
							: undefined
					}
				>
					<p {...css(switcherEyebrowCss)}>Organizations</p>
					<div
						role="group"
						aria-label="Organizations"
						{...css(switcherListCss)}
					>
						{orgRows.map((row) => renderSwitcherRow(row, true))}
					</div>
					{actionRows.length > 0 ? (
						<div {...css(switcherActionsCss)}>
							{actionRows.map((row) => renderSwitcherRow(row, true))}
						</div>
					) : null}
				</SwitcherPopup>
			</Menu>
		</div>
	)
}

const [headingClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--padding': '0 0 var(--space_sm)',
	'--margin': 0,
	'--min-width': '0',
})()

const triggerCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--width': '100%',
	'--min-width': '0',
	'--min-height': '44px',
	'--padding': `${spacing.xs} ${spacing.sm} ${spacing.xs} ${spacing.sm}`,
	'--box-sizing': 'border-box',
	'--border-radius': '12px',
	'--border': `1px solid color-mix(in srgb, ${colors.border} 30%, ${colors.surface})`,
	'--background': colors.surface,
	'--color': colors.text,

	// Buttons do not inherit the page face on their own.
	'--font': `650 0.875rem/1 ${typography.fontFamily}`,
	'--text-align': 'start',
	'--cursor': 'pointer',
	'--transition': `border-color ${transitions.fast}, background-color ${transitions.fast}`,
	'--{&[data-popup-open]}_border-color': `color-mix(in srgb, ${colors.border} 65%, ${colors.surface})`,
	'--{&[data-popup-open]}_background-color': colors.surface,
	'--focus-visible_outline': `2px solid ${colors.primary}`,
	'--focus-visible_outline-offset': '3px',
	'--fine-pointer_hover_border-color': `color-mix(in srgb, ${colors.border} 65%, ${colors.surface})`,
}

const [triggerLabelClass] = css.compose({
	'--flex': '1 1 auto',
	'--min-width': '0',
	// The font shorthand is line-height 1; overflow on that line box would
	// clip descenders and the @.
	'--line-height': 1.25,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
})()

const [chevronClass] = css.compose({
	'--display': 'inline-flex',
	'--flex-shrink': 0,
	'--color': 'var(--color_text-muted)',
	'--transition': 'rotate 180ms var(--ease_out)',
	'--{[data-popup-open]>&}_rotate': '180deg',
	'--reduce-motion_transition': 'none',
})()
