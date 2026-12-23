/** @jsxImportSource @emotion/react */
import { useCallback, useRef, useState } from 'react'
import { useRouteContext } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { loadWorkspaceInviteCount } from '#start/server/shell'
import { useResourceLifetime } from '../lib/primitives.ts'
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
import { hoverMq } from '#universal/styles/style-primitives.ts'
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

export function switcherOrganizations(data: WorkspaceSwitcherData) {
	const current = data.organizations.find(
		(org) => org.slug === data.currentSlug,
	)
	if (current) return { current, organizations: data.organizations }
	// Stale session lists can omit the URL org on `/@slug/-/…`. Show a
	// member-shaped row for it so it can still be seen and re-selected,
	// without inventing Owner-only (Billing) links.
	const fallback: OrganizationSummary = {
		slug: data.currentSlug,
		displayName: null,
		role: 'member',
		personal: data.currentSlug === data.username,
	}
	return { current: fallback, organizations: [fallback, ...data.organizations] }
}

/** Each target keeps the page if available, otherwise it opens the org's home. */
function workspaceSwitcherRows(data: WorkspaceSwitcherData) {
	const { current, organizations } = switcherOrganizations(data)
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
				const identity = orgIdentity(entry.org, data)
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
	const entries = orgSwitcherEntries(organizations, data.inviteCount)
	return {
		current,
		orgRows: entries.filter((entry) => entry.kind === 'org').map(toRow),
		actionRows: entries.filter((entry) => entry.kind !== 'org').map(toRow),
	}
}

const workspaceInviteCountQuery = createPageQuery(
	'loadWorkspaceInviteCount',
	loadWorkspaceInviteCount,
)

/** The drawer, sidebar and tile menu all follow the visible trigger. */
export function useWorkspaceMenu(initialInviteCount: number) {
	const menuActions = useRef<MenuActions>(null)
	const trigger = useRef<HTMLButtonElement>(null)
	const [open, setOpen] = useState(false)
	const close = useCallback(() => menuActions.current?.close(), [])
	const triggerRef = useCloseOnNavigation<HTMLButtonElement>(close, {
		ref: trigger,
	})
	useResourceLifetime(() => {
		const button = trigger.current
		if (!open || !button) return () => {}
		// Portals outlive their anchors when a drawer closes or a breakpoint
		// swaps the two desktop controls.
		const drawer = button.closest('details')
		const closeIfHidden = () => {
			if ((drawer && !drawer.open) || !button.getClientRects().length) close()
		}
		drawer?.addEventListener('toggle', closeIfHidden)
		const observer = new IntersectionObserver(closeIfHidden)
		observer.observe(button)
		return () => {
			drawer?.removeEventListener('toggle', closeIfHidden)
			observer.disconnect()
		}
	}, [open, close])
	const { actorKey } = useRouteContext({ from: '__root__' })
	const invites = useQuery({
		...workspaceInviteCountQuery(actorKey, undefined),
		enabled: open && actorKey !== null,
	})
	const inviteCount = invites.isError
		? initialInviteCount
		: (invites.data ?? initialInviteCount)
	return { menuActions, setOpen, trigger, triggerRef, inviteCount }
}

/** The current organization opens the workspace switcher in the rail or drawer. */
export function WorkspaceSwitcher(
	props: WorkspaceSwitcherData & { placement: WorkspaceSwitcherPlacement },
) {
	const { menuActions, setOpen, trigger, triggerRef, inviteCount } =
		useWorkspaceMenu(props.inviteCount)
	const { placement } = props
	const { current, orgRows, actionRows } = workspaceSwitcherRows({
		...props,
		inviteCount,
	})
	const identity = orgIdentity(current, props)
	const label = identity.handle
	return (
		<div data-account-nav-heading css={headingCss}>
			<Menu
				key={props.placement}
				actionsRef={menuActions}
				onOpenChange={setOpen}
			>
				<MenuTrigger
					id={triggerTestId(placement)}
					ref={triggerRef}
					aria-label={`${label}: switch organization`}
					title={current.displayName ?? undefined}
					data-testid={triggerTestId(placement)}
					css={triggerCss}
				>
					<UserAvatar
						displayName={identity.avatarName}
						avatarUrl={identity.avatarUrl}
						size={24}
						variant="well"
					/>
					<span data-rail-label css={triggerLabelCss}>
						{label}
					</span>
					<span data-rail-label aria-hidden="true" css={chevronCss}>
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
					<p css={switcherEyebrowCss}>Organizations</p>
					<div role="group" aria-label="Organizations" css={switcherListCss}>
						{orgRows.map((row) => renderSwitcherRow(row, true))}
					</div>
					{actionRows.length > 0 ? (
						<div css={switcherActionsCss}>
							{actionRows.map((row) => renderSwitcherRow(row, true))}
						</div>
					) : null}
				</SwitcherPopup>
			</Menu>
		</div>
	)
}

const headingCss = {
	display: 'grid',
	gap: spacing.xs,
	padding: `0 0 ${spacing.sm}`,
	margin: 0,
	minWidth: 0,
}

const triggerCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	width: '100%',
	minWidth: 0,
	minHeight: '44px',
	padding: `${spacing.xs} ${spacing.sm} ${spacing.xs} ${spacing.sm}`,
	boxSizing: 'border-box' as const,
	borderRadius: '12px',
	border: `1px solid color-mix(in srgb, ${colors.border} 30%, ${colors.surface})`,
	background: colors.surface,
	color: colors.text,
	// Buttons do not inherit the page face on their own.
	font: `650 0.875rem/1 ${typography.fontFamily}`,
	textAlign: 'start' as const,
	cursor: 'pointer',
	transition: `border-color ${transitions.fast}, background-color ${transitions.fast}`,
	'&[data-popup-open]': {
		borderColor: `color-mix(in srgb, ${colors.border} 65%, ${colors.surface})`,
		backgroundColor: colors.surface,
	},
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 3,
	},
	[hoverMq]: {
		'&:hover': {
			borderColor: `color-mix(in srgb, ${colors.border} 65%, ${colors.surface})`,
		},
	},
}

const triggerLabelCss = {
	flex: '1 1 auto',
	minWidth: 0,
	// The font shorthand is line-height 1; overflow on that line box would
	// clip descenders and the @.
	lineHeight: 1.25,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
}

const chevronCss = {
	display: 'inline-flex',
	flexShrink: 0,
	color: colors.textMuted,
	transition: `rotate 180ms ${transitions.easeOut}`,
	'[data-popup-open] > &': { rotate: '180deg' },
	'@media (prefers-reduced-motion: reduce)': { transition: 'none' },
}
