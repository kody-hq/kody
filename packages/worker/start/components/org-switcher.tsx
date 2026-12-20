import { css } from '@tokenami/css'
import { useDesktopMachine } from './desktop-execution.tsx'
import { Menu, MenuItem, MenuTrigger, type MenuActions } from './menu.tsx'
import {
	SwitcherPopup,
	renderSwitcherRow,
	renderIconWell,
	switcherActionsCss,
	switcherEyebrowCss,
	switcherLeadingCss,
	switcherRowCss,
	switcherRowDetailCss,
	switcherRowLabelCss,
	switcherRowTextCss,
	type SwitcherRow,
} from './switcher-menu.tsx'
import { useCallback, useContext, useRef, useState } from 'react'
import { useLoaderData, useRouteContext } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import {
	AccountPickerPreview,
	AccountsPicker,
	PickerButton,
} from './account-picker.tsx'
import { navigateAfterAccountChange } from '../account-change.ts'
import { useShellData } from '../routes/__root.tsx'
import { useHydrated } from './use-hydrated.ts'
import { renderIcon, type IconName } from './icon.tsx'
import { useCloseOnNavigation } from './close-on-navigation.ts'
import { workspaceHomeHref } from '#client/routes/account-rail.ts'
import { UserAvatar } from './user-avatar.tsx'
import {
	urlOrgSlug,
	orderOrganizations,
	orgRoleManagesBilling,
	orgSlugFromOrgOwnedPath,
	orgSlugFromPathname,
	orgUsagePath,
	organizationsWithSignupFallback,
	type OrganizationSummary,
	orgRoleLabel,
} from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { signOut } from '#start/server/security-mutations'
import {
	colors,
	radius,
	transitions,
	spacing,
} from '#universal/styles/tokens.ts'
function LogoutRow({ menu = false }: { menu?: boolean }) {
	const preview = useContext(AccountPickerPreview)
	const queryClient = useQueryClient()
	const logout = useServerFn(signOut)
	const { actorKey } = useRouteContext({ from: '__root__' })
	const mutation = useMutation({
		mutationFn: () => logout({ data: { expectedActor: actorKey } }),
		onSuccess: async ({ location }) => {
			await queryClient.cancelQueries()
			queryClient.clear()
			if (location === '/login') window.location.assign(location)
			else navigateAfterAccountChange(location)
		},
	})
	const button = (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- switcher menu row, rendered inside MenuItem like the other rows
		<button
			type="submit"
			disabled={mutation.isPending}
			data-testid="org-switcher-logout"
			{...css(switcherButtonRowCss)}
		>
			<span {...css(switcherLeadingCss)}>{renderIconWell('lock')}</span>
			<span {...css(switcherRowTextCss)}>
				<span {...css(switcherRowLabelCss)}>Log out</span>
			</span>
		</button>
	)
	return (
		<form
			method="post"
			onSubmit={(event) => {
				event.preventDefault()
				if (!preview) mutation.mutate()
			}}
			{...css({ '--margin': 0, '--display': 'grid' })}
		>
			{menu ? (
				<MenuItem
					nativeButton
					disabled={mutation.isPending}
					closeOnClick={false}
					render={button}
				/>
			) : (
				button
			)}
			{mutation.error ? <p role="alert">{mutation.error.message}</p> : null}
		</form>
	)
}

export type OrganizationSession = {
	organizations: Array<OrganizationSummary>
	inviteCount: number
	username: string
}
export function PhoneAccountGroups(props: {
	session: OrganizationSession
	currentPathname: string
}) {
	const switcher = useAccountPicker()
	const organizations = organizationsWithSignupFallback({
		organizations: props.session.organizations,
		username: props.session.username,
	})
	return (
		<div data-testid="site-menu-account">
			{switcher.open ? (
				switcher.picker
			) : (
				<>
					{renderManageGroup({
						links: accountMenuManageLinks({
							pathname: props.currentPathname,
							organizations,
						}),
						currentPathname: props.currentPathname,
						divided: false,
					})}
					{switcher.trigger}
					{renderAccountGroup({
						username: props.session.username,
						currentPathname: props.currentPathname,
						organizations,
						heading: true,
						divided: true,
					})}
				</>
			)}
		</div>
	)
}

export function usageHrefForAccountMenu(input: {
	pathname: string
	organizations: ReadonlyArray<
		Pick<OrganizationSummary, 'slug' | 'personal' | 'role'>
	>
	username: string
}) {
	const personal =
		input.organizations.find((org) => org.personal)?.slug ??
		input.username.trim()
	const personalHref = personal ? orgUsagePath(personal) : routes.account.href()
	const usageOrgSlug = (slug: string) => {
		const org = input.organizations.find((entry) => entry.slug === slug)
		return org && orgRoleManagesBilling(org.role) ? orgUsagePath(slug) : null
	}
	const owned = orgSlugFromOrgOwnedPath(input.pathname)
	if (owned) return usageOrgSlug(owned) ?? personalHref
	const fromPath = orgSlugFromPathname(input.pathname)
	if (fromPath) return usageOrgSlug(fromPath) ?? personalHref
	return personalHref
}

function accountRows(input: {
	username: string
	currentPathname: string
	organizations: ReadonlyArray<OrganizationSummary>
}): Array<SwitcherRow> {
	const pageCurrent = (href: string) =>
		input.currentPathname === href ? ('page' as const) : undefined
	const row = (
		key: string,
		href: string,
		label: string,
		icon: IconName,
	): SwitcherRow => ({
		key,
		href,
		label,
		detail: null,
		ariaCurrent: pageCurrent(href),
		selected: false,
		leading: renderIconWell(icon),
		badge: null,
	})
	return [
		...(input.username
			? [
					row(
						'account-profile',
						routes.profile.href({ username: input.username }),
						'Public profile',
						'globe',
					),
				]
			: []),
		row('account-settings', routes.account.href(), 'Account settings', 'user'),
		row(
			'account-feedback',
			routes.accountFeedback.href(),
			'Feedback',
			'message',
		),
		row(
			'account-organizations',
			routes.accountOrganizations.href(),
			'Organizations',
			'users',
		),
		row(
			'account-usage',
			usageHrefForAccountMenu({
				pathname: input.currentPathname,
				organizations: input.organizations,
				username: input.username,
			}),
			'Usage & credits',
			'chart',
		),
	]
}

export type AccountMenuManageLink = {
	key: string
	href: string
	label: string
	detail: string | null
	icon: IconName
}

/**
 * The account menu's Organizations links: one @slug row per workspace, the current
 * one first, each opening that workspace's home. Each workspace rail lists every
 * section, so any section stays two clicks from the avatar. Unlike switcher
 * rows, which keep the current page, these always open a workspace home.
 */
function accountMenuManageLinks(input: {
	pathname: string
	organizations: ReadonlyArray<OrganizationSummary>
}): Array<AccountMenuManageLink> {
	const ordered = orderOrganizations(input.organizations)
	const currentSlug = urlOrgSlug(input)
	if (!currentSlug) return ordered.map(manageLink)
	const current = ordered.find((org) => org.slug === currentSlug)
	return [
		...(current ? [manageLink(current)] : []),
		...ordered.filter((org) => org.slug !== currentSlug).map(manageLink),
	]
}

function manageLink(org: OrganizationSummary): AccountMenuManageLink {
	return {
		key: `manage-${org.slug}`,
		href: workspaceHomeHref(org),
		label: `@${org.slug}`,
		detail: orgRoleLabel(org.role),
		icon: org.personal ? 'user' : 'users',
	}
}

function renderManageGroup(input: {
	links: ReadonlyArray<AccountMenuManageLink>
	currentPathname: string
	divided: boolean
	menu?: boolean
}) {
	if (input.links.length === 0) return null
	return (
		<div
			role="group"
			aria-label="Organizations"
			data-testid="account-menu-manage-group"
			{...css(input.divided ? switcherActionsCss : switcherAccountListCss)}
		>
			<p {...css(switcherEyebrowCss)}>Organizations</p>
			{input.links.map((link) =>
				renderSwitcherRow(
					{
						key: link.key,
						href: link.href,
						label: link.label,
						detail: link.detail,
						ariaCurrent:
							input.currentPathname === link.href ? 'page' : undefined,
						selected: false,
						leading: renderIconWell(link.icon),
						badge: null,
					},
					input.menu,
				),
			)}
		</div>
	)
}

function useAccountPicker(menu = false) {
	const [open, setOpen] = useState(false)
	const preview = useContext(AccountPickerPreview)
	const { accountSwitching } = useShellData()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const hydrated = useHydrated()
	const enabled = Boolean(preview) || (accountSwitching && hydrated)
	const trigger = useRef<HTMLButtonElement>(null)
	return {
		open: enabled && open,
		trigger: enabled ? (
			<div {...css(switcherActionsCss)}>
				<PickerButton
					menu={menu}
					buttonRef={trigger}
					onClick={() => setOpen(true)}
					testId="switch-account"
				>
					<span {...css(switcherLeadingCss)}>{renderIconWell('users')}</span>
					<span {...css(switcherRowLabelCss)}>Switch account</span>
					{renderIcon('chevron-right', { size: '1rem' })}
				</PickerButton>
			</div>
		) : null,
		picker:
			enabled && open ? (
				<AccountsPicker
					expectedActor={actorKey}
					menu={menu}
					onBack={() => {
						setOpen(false)
						requestAnimationFrame(() => trigger.current?.focus())
					}}
				/>
			) : null,
	}
}

function renderAccountGroup(input: {
	username: string
	currentPathname: string
	organizations: ReadonlyArray<OrganizationSummary>
	heading: boolean
	divided: boolean
	menu?: boolean
}) {
	return (
		<div
			role="group"
			aria-label="Your account"
			data-testid="org-switcher-account-group"
			{...css(input.divided ? switcherActionsCss : switcherAccountListCss)}
		>
			{input.heading ? <p {...css(switcherEyebrowCss)}>Your account</p> : null}
			{accountRows(input).map((row) => renderSwitcherRow(row, input.menu))}
			<LogoutRow key="logout" menu={input.menu} />
		</div>
	)
}

export function AccountMenu(props: {
	placement?: 'header' | 'sidebar'
	organizations?: Array<OrganizationSummary>
	username: string
	displayName: string
	avatarUrl: string | null
}) {
	const desktop = useDesktopMachine()
	const switcher = useAccountPicker(true)
	const menuActions = useRef<MenuActions>(null)
	const {
		shellLocation: { pathname },
	} = useLoaderData({ from: '__root__' })
	const closeOnNavigation = useCloseOnNavigation(
		useCallback(() => menuActions.current?.close(), []),
	)
	const organizations = organizationsWithSignupFallback({
		organizations: props.organizations ?? [],
		username: props.username,
	})
	const manageLinks = accountMenuManageLinks({
		pathname,
		organizations,
	})
	const name = props.displayName.trim() || props.username
	return (
		<div ref={closeOnNavigation} {...css(orgSwitcherCss)}>
			<Menu actionsRef={menuActions}>
				<MenuTrigger
					id={`account-menu-${props.placement ?? 'header'}`}
					aria-label={`${name}: your account`}
					data-testid="account-menu"
					{...css(
						accountMenuButtonCss,
						props.placement === 'sidebar' && {
							'--width': '38px',
							'--height': '38px',
							'--coarse_width': '44px',
							'--coarse_height': '44px',
						},
					)}
				>
					<UserAvatar
						displayName={name}
						avatarUrl={props.avatarUrl}
						size={props.placement === 'sidebar' ? 28 : 34}
						variant="well"
					/>
				</MenuTrigger>
				<SwitcherPopup
					testId="account-menu-panel"
					label="Your account"
					align={props.placement === 'sidebar' ? 'start' : 'end'}
					width="16rem"
				>
					{switcher.open ? (
						switcher.picker
					) : (
						<>
							<div className={accountMenuIdentityClass}>
								<span {...css(switcherRowLabelCss)}>{name}</span>
								{props.username ? (
									<span
										{...css(switcherRowDetailCss)}
									>{`@${props.username}`}</span>
								) : null}
							</div>
							{desktop
								? renderSwitcherRow(
										{
											key: 'this-machine',
											href: '/account/execution-contexts',
											label: 'This machine',
											detail: null,
											ariaCurrent: undefined,
											selected: false,
											leading: renderIconWell('server'),
											badge: null,
										},
										true,
									)
								: null}
							{renderManageGroup({
								links: manageLinks,
								currentPathname: pathname,
								divided: false,
								menu: true,
							})}
							{switcher.trigger}
							{renderAccountGroup({
								username: props.username,
								currentPathname: pathname,
								organizations,
								heading: false,
								divided: manageLinks.length > 0,
								menu: true,
							})}
						</>
					)}
				</SwitcherPopup>
			</Menu>
		</div>
	)
}

const orgSwitcherCss = { '--position': 'relative' }

const switcherButtonRowCss = css(switcherRowCss, {
	'--width': '100%',
	'--border': 'none',
	'--background': 'transparent',
	'--text-align': 'start',
	'--cursor': 'pointer',
}).style

const accountMenuButtonCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '44px',
	'--height': '44px',
	'--padding': 0,

	// Avatar trigger: the circle frames a round avatar.
	// oxlint-disable-next-line kody-custom/no-raw-button-style
	'--border-radius': radius.full,
	'--border': `1.5px solid ${colors.border}`,
	'--background': 'transparent',
	'--cursor': 'pointer',
	'--transition': `border-color ${transitions.fast}`,
	'--{&[data-popup-open]}_border-color': colors.textMuted,
	'--fine-pointer_hover_border-color': colors.textMuted,
}

const [accountMenuIdentityClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_sm) var(--space_sm) var(--space_sm)',
	'--border-bottom': '1px solid var(--color_border)',
	'--min-width': '0',
})()

const switcherAccountListCss = {
	'--display': 'grid',
	'--gap': '0.1rem',
	'--padding-top': spacing.xs,
}
