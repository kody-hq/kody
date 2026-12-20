import { mergeProps } from '@base-ui/react/merge-props'
import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from './button.tsx'
import { CommandTrigger } from '../commands/provider.tsx'
import { DemoIndicator } from './demo-indicator.tsx'
import { dismissOpenPopoverPanel } from '#client/popover-open.ts'

import { BrandContextMenu } from './brand-context-menu.tsx'
import { FeaturesMenu } from './features-menu.tsx'
import { KodyMark } from './kody-mark.tsx'
import { SiteLink } from './site-link.tsx'
import { lazy, Suspense, useRef, useState } from 'react'
import {
	closeDetails,
	mobileNavigationLink,
	useCloseOnNavigation,
} from './close-on-navigation.ts'
import type { OrganizationSession } from './org-switcher.tsx'
import {
	colors,
	layoutMaxWidths,
	pageGutter,
	shadows,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import {
	siteHeaderBrandMinHeight,
	siteHeaderNavPaddingBlock,
} from '#universal/styles/style-primitives.ts'

export type SiteHeaderProps = {
	focused?: boolean
	loggedIn: boolean
	organizationSession: OrganizationSession | null
	displayName: string
	username: string
	avatarUrl: string | null
	showAdminLink: boolean
	showDemoIndicator: boolean
	loginHref: string
	currentPathname: string
}

/**
 * Sticky site header from the 2026 landing redesign: brand, marketing nav
 * (Features · Community · Docs · Pricing · Blog), and the organization and account menu. The bottom hairline is a static CSS border so
 * it paints before JS.
 */
const marketingLinks = [
	{ href: '/community', label: 'Community' },
	{ href: '/docs', label: 'Docs' },
	{ href: '/pricing', label: 'Pricing' },
	{ href: '/blog', label: 'Blog' },
] as const

/**
 * `aria-current="page"` for a nav link: exact match, or a subpath of the
 * link's section (`/blog/why` marks Blog).
 */
function ariaCurrent(currentPathname: string, href: string) {
	return currentPathname === href || currentPathname.startsWith(`${href}/`)
		? ('page' as const)
		: undefined
}

/** One id: the invoker points at the panel with `popovertarget`. */
const menuPanelId = 'site-menu'

export function SiteHeader(props: SiteHeaderProps) {
	const [menuOpen, setMenuOpen] = useState(false)
	const menuToggle = useRef<HTMLButtonElement>(null)
	const closeOnNavigation = useCloseOnNavigation<HTMLDivElement>(
		dismissOpenPopoverPanel,
		{ on: 'path' },
	)
	function onMenuToggle(event: { newState?: string }) {
		setMenuOpen(event.newState === 'open')
	}

	if (props.focused)
		return (
			<header
				data-focused-header
				{...mergeProps({ className: 'site-header' }, css(headerCss))}
			>
				<div {...css(navCss)}>
					<BrandContextMenu>
						<SiteLink href="/" {...css(brandCss)}>
							<KodyMark size={34} />
							<span>Kody</span>
						</SiteLink>
					</BrandContextMenu>
					<div
						{...css({
							'--margin-left': 'auto',
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.md,
						})}
					>
						{props.loggedIn ? (
							<>
								<div
									{...css({
										'--display': 'flex',
										'--align-items': 'center',
										'--gap': spacing.xs,
									})}
								>
									<CommandTrigger />
									<Suspense
										fallback={
											<span
												aria-hidden="true"
												{...css({ '--width': '44px', '--height': '44px' })}
											/>
										}
									>
										<AccountMenu
											username={props.username}
											displayName={props.displayName}
											avatarUrl={props.avatarUrl}
											organizations={
												props.organizationSession?.organizations ?? []
											}
										/>
									</Suspense>
								</div>
							</>
						) : (
							<SiteLink href={props.loginHref} className={navLoginClass}>
								Log in
							</SiteLink>
						)}
					</div>
				</div>
			</header>
		)

	return (
		<header {...mergeProps({ className: 'site-header' }, css(headerCss))}>
			<nav aria-label="Main" {...css(navCss)}>
				<BrandContextMenu>
					<SiteLink href="/" {...css(brandCss)}>
						<KodyMark size={34} />
						<span>Kody</span>
					</SiteLink>
				</BrandContextMenu>
				<div className={navLinksClass}>
					<FeaturesMenu currentPathname={props.currentPathname} />
					{marketingLinks.map((link) => (
						<SiteLink
							key={link.href}
							href={link.href}
							aria-current={ariaCurrent(props.currentPathname, link.href)}
						>
							{link.label}
						</SiteLink>
					))}
					{props.showAdminLink ? (
						<SiteLink
							href="/admin/users"
							aria-current={ariaCurrent(props.currentPathname, '/admin/users')}
						>
							Admin
						</SiteLink>
					) : null}
				</div>
				<div className={navActionsClass}>
					{props.loggedIn ? (
						<>
							<div
								{...css({
									'--display': 'flex',
									'--align-items': 'center',
									'--gap': spacing.xs,
								})}
							>
								<CommandTrigger />
								<Suspense
									fallback={
										<span
											aria-hidden="true"
											{...css({ '--width': '44px', '--height': '44px' })}
										/>
									}
								>
									<AccountMenu
										organizations={
											props.organizationSession?.organizations ?? []
										}
										username={props.username}
										displayName={props.displayName}
										avatarUrl={props.avatarUrl}
									/>
								</Suspense>
							</div>
							{props.showDemoIndicator ? <DemoIndicator /> : null}
						</>
					) : (
						<SiteLink href={props.loginHref} className={navLoginClass}>
							Log in
						</SiteLink>
					)}
				</div>
				<Button
					size="md"
					variant="secondary"
					iconOnly
					type="button"
					ref={menuToggle}
					popoverTarget={menuPanelId}
					aria-label="Menu"
					aria-expanded={menuOpen ? 'true' : 'false'}
					data-open={menuOpen ? '' : undefined}
					{...css(menuToggleCss)}
				>
					<span aria-hidden="true" className={burgerClass}>
						<span />
						<span />
						<span />
					</span>
				</Button>
				<div
					ref={closeOnNavigation}
					id={menuPanelId}
					popover="auto"
					{...css(menuPanelCss)}
					onClickCapture={(event) => {
						const link = mobileNavigationLink(event)
						if (!link) return
						const submenu = link.closest('details')
						if (submenu && event.currentTarget.contains(submenu)) {
							closeDetails(submenu)
						}
						dismissOpenPopoverPanel(event.currentTarget)
						menuToggle.current?.focus({ preventScroll: true })
					}}
					onToggle={(event) => onMenuToggle(event.nativeEvent)}
				>
					<div className={menuGroupClass}>
						<FeaturesMenu currentPathname={props.currentPathname} mobile />
						{marketingLinks.map((link) => (
							<SiteLink
								key={link.href}
								href={link.href}
								aria-current={ariaCurrent(props.currentPathname, link.href)}
							>
								{link.label}
							</SiteLink>
						))}
						{props.showAdminLink ? (
							<SiteLink
								href="/admin/users"
								aria-current={ariaCurrent(
									props.currentPathname,
									'/admin/users',
								)}
							>
								Admin
							</SiteLink>
						) : null}
					</div>
					{props.organizationSession ? (
						<Suspense fallback={null}>
							<PhoneAccountGroups
								session={props.organizationSession}
								currentPathname={props.currentPathname}
							/>
						</Suspense>
					) : (
						<div className={menuGroupClass}>
							<SiteLink href={props.loginHref}>Log in</SiteLink>
						</div>
					)}
				</div>
			</nav>
		</header>
	)
}

// Signed-out pages can render their header without loading the account menu.
const AccountMenu = lazy(() =>
	import('./org-switcher.tsx').then((module) => ({
		default: module.AccountMenu,
	})),
)
const PhoneAccountGroups = lazy(() =>
	import('./org-switcher.tsx').then((module) => ({
		default: module.PhoneAccountGroups,
	})),
)

const headerCss: TokenamiProperties = {
	'--position': 'sticky',
	'--top': 'var(--desktop-toolbar-height, 0px)',
	'--z-index': 10,
	'--background': colors.background,
	'--relative-background_background': `oklch(from ${colors.background} l c h / 0.85)`,
	'--blur_backdrop-filter': 'blur(14px)',
}

const navCss: TokenamiProperties = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--padding': `${siteHeaderNavPaddingBlock} ${pageGutter}`,
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.xl,
	'--flex-wrap': 'wrap',
	'--max-820_gap': spacing.md,
	'--compact-nav_gap': spacing.md,
}

const brandCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--min-height': siteHeaderBrandMinHeight,
	'--font': `700 1.75rem/1 ${typography.fontFamilyDisplay}`,
	'--color': colors.text,
	'--text-decoration': 'none',
	'--letter-spacing': '-0.01em',
	'--hover_color': colors.text,
}

/**
 * Below this the inline nav and session corner would crowd the brand, so both
 * fold into the menu panel. Wider than the mobile token: it is the width the
 * links themselves stop fitting, not a device class.
 */

const [navLinksClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--compact-nav_gap': 'var(--space_md)',
	'--gap': 'var(--space_lg)',
	'--margin-right': 'auto',
	'--{&>a}_color': 'var(--color_text-muted)',
	'--{&>a}_text-decoration': 'none',
	'--{&>a}_font-weight': 500,
	'--{&>a}_font-size': '0.98rem',
	'--{&>a}_transition': 'color var(--transition_fast)',
	'--{&>a:hover}_color': 'var(--color_text)',
	'--{&>a[aria-current="page"]}_color': 'var(--color_text)',
	'--max-820_display': 'none',
})()

const [navActionsClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	// The links are gone at this width, so the actions take the free space
	// and keep the toggle pinned to the right edge.
	'--max-820_display': 'flex',
	'--max-820_margin-left': 'auto',
	'--max-820_gap': 'var(--space_sm)',
})()

const menuToggleCss: TokenamiProperties = {
	'--{&&}_display': 'none',
	'--max-820_{&&}_display': 'inline-flex',
}

/** Three rules that fold into a cross. Transform-only, so it stays composited. */
const [burgerClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--width': '18px',
	'--{&>span}_display': 'block',
	'--{&>span}_height': '2px',
	'--{&>span}_border-radius': '2px',
	'--{&>span}_background-color': 'currentColor',
	'--{&>span}_transition':
		'translate 180ms var(--ease_out), rotate 180ms var(--ease_out), opacity 120ms var(--ease_out), scale 120ms var(--ease_out)',
	// The end state still changes under reduced motion , only the tweening goes.
	'--reduce-motion_{&>span}_transition': 'none',
	'--{[data-open]_&>span:nth-of-type(1)}_translate': '0 6px',
	'--{[data-open]_&>span:nth-of-type(1)}_rotate': '45deg',
	'--{[data-open]_&>span:nth-of-type(2)}_opacity': 0,
	'--{[data-open]_&>span:nth-of-type(2)}_scale': '0.4',
	'--{[data-open]_&>span:nth-of-type(3)}_translate': '0 -6px',
	'--{[data-open]_&>span:nth-of-type(3)}_rotate': '-45deg',
})()

/**
 * The menu is a native popover: the top layer, light dismiss, Escape, and
 * focus return all come from the platform, and the entrance is a plain
 * transition thanks to `@starting-style` plus discrete `display`/`overlay`.
 * 180ms, the dropdown budget , this opens often enough that it must not
 * make anyone wait.
 */
const menuPanelCss: TokenamiProperties = {
	'--position': 'fixed',
	'--inset': 'auto',
	'--top': '4.15rem',
	'--left': pageGutter,
	'--right': pageGutter,
	'--width': 'auto',
	'--max-width': 'none',
	'--max-height': 'calc(100dvh - 5.5rem)',
	'--overflow-y': 'auto',
	'--margin': 0,
	'--padding': spacing.sm,

	// No base `display`: a closed popover must keep the UA's `display: none`,
	// or the invisible fixed panel keeps swallowing taps where the menu was.
	// The `display … allow-discrete` transition holds `grid` through the exit.
	'--gap': spacing.xs,
	'--border': `1.5px solid ${colors.border}`,
	'--border-radius': '18px',
	'--background-color': colors.surface,
	'--box-shadow': shadows.md,
	'--color': colors.text,
	'--opacity': 0,
	'--translate': '0 -8px',
	'--scale': '0.98',
	'--transform-origin': 'top center',
	'--transition': `opacity 180ms ${transitions.easeOut}, translate 180ms ${transitions.easeOut}, scale 180ms ${transitions.easeOut}, display 180ms allow-discrete, overlay 180ms allow-discrete`,
	'--{&:popover-open}_display': 'grid',
	'--{&:popover-open}_opacity': 1,
	'--{&:popover-open}_translate': '0 0',
	'--{&:popover-open}_scale': '1',
	'--starting_{&:popover-open}_opacity': 0,
	'--starting_{&:popover-open}_translate': '0 -8px',
	'--starting_{&:popover-open}_scale': '0.98',
	'--backdrop_background-color': 'oklch(0 0 0 / 0.4)',
	'--backdrop_opacity': 0,
	'--backdrop_transition': `opacity 180ms ${transitions.easeOut}, display 180ms allow-discrete, overlay 180ms allow-discrete`,
	'--{&:popover-open::backdrop}_opacity': 1,
	'--starting_{&:popover-open::backdrop}_opacity': 0,
	'--reduce-motion_translate': 'none',
	'--reduce-motion_scale': 'none',
	'--reduce-motion_transition': `opacity 120ms ${transitions.easeOut}, display 120ms allow-discrete, overlay 120ms allow-discrete`,

	// Desktop never sees it; the inline nav is the menu there. `:popover-open`
	// is repeated so this outranks the open state's `display: grid`.
	'--min-821_display': 'none',
	'--min-821_{&:popover-open}_display': 'none',
}

const [menuGroupClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--siblings_margin-top': 'var(--space_xs)',
	'--siblings_padding-top': 'var(--space_sm)',
	'--siblings_border-top': '1px solid var(--color_border)',
	'--{&>a}_display': 'flex',
	'--{&>a}_align-items': 'center',
	// Comfortable target on a phone, not a cramped text link.
	'--{&>a}_min-height': '44px',
	'--{&>a}_padding': '0 var(--space_md)',
	'--{&>a}_border-radius': '12px',
	'--{&>a}_color': 'var(--color_text)',
	'--{&>a}_text-decoration': 'none',
	'--{&>a}_font-weight': 550,
	'--{&>a}_font-size': '1rem',
	'--{&>a}_transition':
		'background-color var(--transition_fast), color var(--transition_fast)',
	'--{&>a[aria-current="page"]}_color': 'var(--color_primary-text)',
	'--{&>a[aria-current="page"]}_background-color': 'var(--color_primary-soft)',
	'--{&>a:active}_background-color': 'var(--color_primary-softest)',
	'--fine-pointer_{&>a:hover}_background-color': 'var(--color_primary-softest)',
})()

const [navLoginClass] = css.compose({
	'--font-weight': 550,
	'--font-size': '0.98rem',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--padding': 'var(--space_sm) var(--space_xs)',
	'--white-space': 'nowrap',
	'--hover_color': 'var(--color_primary-text)',
})()
