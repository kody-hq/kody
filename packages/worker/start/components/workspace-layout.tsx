import { mergeProps } from '@base-ui/react/merge-props'
import { css } from '@tokenami/css'
import { WorkspaceUploads } from './workspace-uploads.tsx'
import { compactControlCss } from './field-control-styles.ts'
import { Button } from './button.tsx'
import { useWorkspaceRail } from './use-workspace-rail.ts'
import { CommandTrigger } from '../commands/provider.tsx'
import { Outlet, useMatches } from '@tanstack/react-router'
import { useShellData } from '../routes/__root.tsx'
import { workspaceLayoutNavigation } from '../workspace-layout-policy.ts'
import { WorkspaceLayoutContext } from '../workspace-layout-context.ts'
import {
	ShellNavigation,
	ShellWorkspaceSwitcher,
} from '../pages/account-management-components.tsx'
import { BrandContextMenu } from './brand-context-menu.tsx'
import { DemoIndicator } from './demo-indicator.tsx'
import { GuestBanner } from '../pages/guest-banner.tsx'
import { KodyMark } from './kody-mark.tsx'
import { AccountMenu } from './org-switcher.tsx'
import { SiteLink } from './site-link.tsx'
import { renderIcon } from './icon.tsx'
import { workspaceTextureCss } from '#universal/styles/style-primitives.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'

export function WorkspaceLayout() {
	const rail = useWorkspaceRail()
	const { session } = useShellData()
	const matches = useMatches()
	const navigation = workspaceLayoutNavigation(matches, session)
	const fullPanel = matches.some(
		(match) => match.staticData.navigation?.item === 'files',
	)
	if (!navigation || !session) return <Outlet />
	const resources = (
		<nav
			aria-label="Resources"
			{...css({
				'--display': 'grid',
				'--gap': spacing.xs,
				'--border-top': `1px solid ${colors.border}`,
				'--padding-top': spacing.md,
				'--font-size': '0.875rem',
				'--{&_a}_display': 'flex',
				'--{&_a}_align-items': 'center',
				'--{&_a}_gap': spacing.sm,
				'--{&_a}_padding': `${spacing.sm} ${spacing.sm}`,
				'--{&_a}_border-radius': '0.5rem',
				'--{&_a}_color': colors.textMuted,
				'--{&_a}_text-decoration': 'none',
				'--{&_a:hover}_background': colors.primarySoftest,
				'--{&_a:hover}_color': colors.text,
			})}
		>
			<h2
				data-rail-label
				{...css({
					'--margin': `0 0 ${spacing.xs}`,
					'--padding-inline': spacing.sm,
					'--font-size': '0.7rem',
					'--font-weight': 600,
					'--letter-spacing': '0.06em',
					'--text-transform': 'uppercase',
					'--color': colors.textMuted,
				})}
			>
				Resources
			</h2>
			<SiteLink href="/docs">
				<span aria-hidden="true">{renderIcon('book', { size: '1rem' })}</span>
				<span data-rail-label>Documentation</span>
			</SiteLink>
		</nav>
	)
	const adminLink = session.roles.includes('admin') ? (
		<div
			{...css({
				'--flex-shrink': 0,
				'--padding': `${spacing.md} ${spacing.md}`,
				'--border-top': `1px solid ${colors.border}`,
			})}
		>
			<SiteLink
				href="/admin/users"
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--gap': spacing.sm,
					'--padding': `${spacing.sm} ${spacing.sm}`,
					'--border-radius': '0.5rem',
					'--color': colors.textMuted,
					'--text-decoration': 'none',
					'--font-size': '0.875rem',
					'--hover_background': colors.primarySoftest,
					'--hover_color': colors.text,
				})}
			>
				<span aria-hidden="true">{renderIcon('shield', { size: '1rem' })}</span>
				<span data-rail-label>Admin</span>
			</SiteLink>
		</div>
	) : null
	return (
		<WorkspaceUploads>
			<WorkspaceLayoutContext value={true}>
				<div
					data-workspace-layout
					data-workspace-files={fullPanel || undefined}
					{...css({
						'--display': 'grid',
						'--grid-template-columns': `${rail.compact ? 52 : 248}px minmax(0, 1fr)`,
						'--transition':
							'grid-template-columns 240ms cubic-bezier(.22,1,.36,1)',
						'--reduce-motion_transition': 'none',
						'--min-height': 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
						'--width': '100%',
						'--max-600_grid-template-columns': 'minmax(0, 1fr)',
						'--max-600_grid-template-rows': 'auto 1fr',
					})}
				>
					<aside
						aria-label="Workspace navigation"
						ref={rail.element}
						tabIndex={-1}
						{...rail.behavior}
						data-rail-compact={rail.compact || undefined}
						data-rail-expanded={rail.expanded || undefined}
						className={workspaceRailClass}
					>
						<div
							{...css({
								'--width': '248px',
								'--height': '100%',
								'--min-height': '0',
								'--display': 'flex',
								'--flex-direction': 'column',
								'--flex-shrink': 0,
								'--box-sizing': 'border-box',
								'--max-600_width': '100%',
							})}
						>
							<div
								data-rail-header
								{...css({
									'--transition': 'padding 240ms cubic-bezier(.22,1,.36,1)',
									'--padding': spacing.md,
									'--flex-shrink': 0,
									'--display': 'flex',
									'--align-items': 'center',
									'--justify-content': 'space-between',
								})}
							>
								<BrandContextMenu>
									<SiteLink
										href="/"
										aria-label="Kody home"
										{...css({
											'--display': 'inline-flex',
											'--align-items': 'center',
											'--gap': spacing.xs,
											'--color': colors.text,
											'--text-decoration': 'none',
											'--font': `700 1.5rem/1 ${typography.fontFamilyDisplay}`,
											'--letter-spacing': '-0.01em',
										})}
									>
										<span
											data-rail-mark
											{...css({
												'--display': 'flex',
												'--align-items': 'center',
												'--justify-content': 'center',
												'--width': '36px',
												'--height': '28px',
												'--flex-shrink': 0,
											})}
										>
											<KodyMark size={24} />
										</span>
										<span data-rail-label>Kody</span>
									</SiteLink>
								</BrandContextMenu>
								<div
									data-rail-label
									{...css({
										'--display': 'flex',
										'--align-items': 'center',
										'--gap': spacing.xs,
									})}
								>
									<CommandTrigger />
									<AccountMenu
										placement="sidebar"
										organizations={session.organizations ?? []}
										username={session.username}
										displayName={session.username || session.email}
										avatarUrl={session.avatarUrl}
									/>
								</div>
							</div>
							<ShellWorkspaceSwitcher navigation={navigation} />
							<div
								data-workspace-scroll
								{...mergeProps(
									{ className: 'fade-y fade-size-xs' },
									css({
										'--flex': 1,
										'--min-height': '0',
										'--overflow-y': 'auto',
										'--padding': `0 ${spacing.md} ${spacing.md}`,
										'--display': 'flex',
										'--flex-direction': 'column',
										'--gap': spacing.md,
										'--{&>*}_flex-shrink': 0,
										'--max-600_overflow': 'visible',
										'--max-600_mask-image': 'none',
										'--max-600_flex': 'none',
									}),
								)}
							>
								{session.featureFlags['demo-indicator'] ? (
									<DemoIndicator />
								) : null}
								<ShellNavigation
									navigation={navigation}
									mobileFooter={
										<>
											{resources}
											{adminLink}
										</>
									}
									separateWorkspaceSwitcher
								/>
								<div {...css({ '--max-600_display': 'none' })}>{resources}</div>
							</div>
							<div {...css({ '--max-600_display': 'none' })}>{adminLink}</div>
							<div
								data-rail-mode-bar
								{...css({
									'--padding': spacing.sm,
									'--transition': 'opacity 140ms ease, visibility 140ms',
									'--flex-shrink': 0,
									'--border-top': `1px solid ${colors.borderSubtle}`,
									'--max-600_display': 'none',
								})}
							>
								<div
									role="group"
									aria-label="Sidebar mode"
									{...css({
										'--opacity': 0.7,
										'--transition': 'opacity 180ms ease',
										'--{&:hover,&:focus-within}_opacity': 1,
										'--{&:hover,&:focus-within}_transition-duration': '0ms',
										'--no-hover_opacity': 1,
										'--reduce-motion_transition': 'none',
										'--display': 'grid',
										'--grid-template-columns':
											'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.3fr)',
										'--gap': '2px',
										'--width': '100%',
										'--box-sizing': 'border-box',
									})}
								>
									<Button
										variant="ghost"
										size="xs"
										ref={rail.toggle}
										onClick={() => rail.setMode('compact')}
										aria-label="Hide sidebar"
										title="Keep sidebar compact"
										aria-pressed={rail.mode === 'compact'}
										{...css(sidebarModeButton)}
									>
										{renderIcon('sidebar-collapse', { size: '12px' })}
										<span data-rail-label>Hide</span>
									</Button>
									<Button
										variant="ghost"
										size="xs"
										{...css(sidebarModeButton)}
										onClick={() => rail.setMode('auto')}
										aria-label="Automatic sidebar"
										aria-pressed={rail.mode === 'auto'}
										title="Adjust sidebar to screen width"
									>
										{renderIcon('sidebar-auto', { size: '12px' })}
										Auto
									</Button>
									<Button
										variant="ghost"
										size="xs"
										onClick={() => rail.setMode('show')}
										aria-label="Keep sidebar open"
										aria-pressed={rail.mode === 'show'}
										title="Keep sidebar open until mobile"
										data-rail-label
										{...css(sidebarModeButton)}
									>
										{renderIcon('lock', { size: '12px' })}
										Keep open
									</Button>
								</div>
							</div>
						</div>
					</aside>
					<main
						id="main"
						tabIndex={-1}
						data-workspace-panel
						{...css(
							{
								'--isolation': 'isolate',
								'--z-index': 0,
								'--min-width': '0',
								'--position': 'relative',
								'--background': colors.background,
							},
							workspaceTextureCss,
							compactControlCss,
							{
								'--wide-light_after_content': '""',
								'--wide-light_after_position': 'absolute',
								'--wide-light_after_inset-block': '0',
								'--wide-light_after_inset-inline-start':
									rail.compact && rail.expanded ? `${248 - 52}px` : '0',
								'--wide-light_after_transition':
									'inset-inline-start 240ms cubic-bezier(.22,1,.36,1)',
								'--wide-light-still_after_transition': 'none',
								'--wide-light_after_width': '24px',
								'--wide-light_after_z-index': 2,
								'--wide-light_after_pointer-events': 'none',
								'--wide-light_after_background': `linear-gradient(90deg, color-mix(in srgb, ${colors.text} 3%, transparent), transparent)`,
								'--font-size': '0.875rem',
								'--line-height': 1.5,
								'--coarse_control-font-size': '1rem',
								'--coarse_control-min-height': '44px',
								'--padding': fullPanel
									? 0
									: 'clamp(var(--space_md), 3vw, calc(var(--space_xl) + var(--space_sm)))',
								'--display': fullPanel ? 'flex' : undefined,
							},
						)}
					>
						{session.guest ? <GuestBanner guest={session.guest} /> : null}
						<Outlet />
					</main>
				</div>
			</WorkspaceLayoutContext>
		</WorkspaceUploads>
	)
}

const sidebarModeButton = {
	'--min-width': '0',
	'--padding-inline': spacing.sm,
	'--{&[aria-pressed=true]}_background': colors.primarySoft,
} as const

const [workspaceRailClass] = css.compose({
	'--position': 'sticky',
	'--width': '52px',
	'--min-601_{&[data-rail-expanded]}_width': '248px',
	'--overflow': 'clip',
	'--transition':
		'width 240ms cubic-bezier(.22,1,.36,1), box-shadow 240ms ease',

	// Keep the icon column centered in the narrow rail, including its flyout.
	'--min-601_rail-shift_transform': 'translateX(-8px)',
	'--min-601_rail-shift_width': '264px',
	'--min-601_rail-modes_padding-inline': 'var(--space_md)',
	'--min-601_collapsed-switcher_padding-bottom': 'var(--space_xs)',
	'--min-601_collapsed-heading_padding-bottom': 0,
	'--min-601_collapsed-scroll_gap': 0,
	'--min-601_collapsed-resources_padding-top': 0,
	'--min-601_collapsed-resources_border-top': '0',
	'--min-601_collapsed-resource_width': '36px',
	'--min-601_collapsed-resource_box-sizing': 'border-box',
	'--min-601_collapsed-resource_padding-inline': 'var(--space_sm)',
	'--min-601_collapsed-resource-icon_display': 'flex',
	'--min-601_collapsed-resource-icon_flex': '0 0 16px',
	'--min-601_collapsed-resource-icon_justify-content': 'center',
	'--min-601_collapsed-resource-heading_max-height': '0',
	'--min-601_collapsed-resource-heading_margin': 0,
	'--min-601_collapsed-resource-heading_overflow': 'hidden',
	'--min-601_collapsed-header_padding-block': 'var(--space_xs)',
	'--min-601_collapsed-button_width': '36px',
	'--min-601_collapsed-button_min-height': '36px',
	'--min-601_collapsed-button_padding': '2px',
	'--min-601_collapsed-button_border-color': 'transparent',
	'--min-601_collapsed-button_background': 'transparent',
	'--min-601_collapsed-button_border-radius': '10px',
	'--min-601_collapsed-avatar_width': '30px',
	'--min-601_collapsed-avatar_height': '30px',
	'--min-601_collapsed-avatar_font-size': '12px',
	'--min-601_collapsed-section_max-height': '0',
	'--min-601_collapsed-section_padding-top': 0,
	'--min-601_collapsed-section_padding-bottom': 0,
	'--min-601_collapsed-section_opacity': 0,
	'--min-601_collapsed-link_width': '36px',
	'--min-601_collapsed-link_box-sizing': 'border-box',
	'--min-601_collapsed-link_padding': 'var(--space_sm) var(--space_sm)',
	'--min-601_collapsed-mark_width': '26px',
	'--min-601_collapsed-mark_height': '19.1px',
	'--min-601_collapsed-mark_margin-left': 0,
	'--{&>div}_transition': 'transform 240ms cubic-bezier(.22,1,.36,1)',
	'--rail-section_max-height': '48px',
	'--rail-section_overflow': 'hidden',
	'--rail-section_transition':
		'max-height 240ms cubic-bezier(.22,1,.36,1), padding 240ms cubic-bezier(.22,1,.36,1), opacity 140ms ease',
	'--rail-mark_width': '33px',
	'--rail-mark_height': '24px',
	'--rail-mark_margin-left': 0,
	'--rail-mark_transition':
		'width 240ms cubic-bezier(.22,1,.36,1), height 240ms cubic-bezier(.22,1,.36,1), margin 240ms cubic-bezier(.22,1,.36,1)',
	'--rail-button_padding-left': 'var(--space_xs)',
	'--rail-avatar_transition':
		'width 240ms cubic-bezier(.22,1,.36,1), height 240ms cubic-bezier(.22,1,.36,1), font-size 240ms ease',
	'--rail-button_transition':
		'width 240ms cubic-bezier(.22,1,.36,1), min-height 240ms cubic-bezier(.22,1,.36,1), padding 240ms cubic-bezier(.22,1,.36,1), border-radius 240ms ease',
	'--rail-link_padding-inline': 'var(--space_sm)',
	'--rail-icon_width': '16px',
	'--rail-icon_height': '16px',
	'--rail-link_white-space': 'nowrap',
	'--rail-link_min-height': '34px',
	'--rail-link_box-sizing': 'border-box',
	'--rail-link_transition':
		'padding 240ms cubic-bezier(.22,1,.36,1), width 240ms cubic-bezier(.22,1,.36,1), background-color 140ms ease, color 140ms ease',
	'--{&_[data-account-nav]_a:hover}_transition':
		'padding 240ms cubic-bezier(.22,1,.36,1), width 240ms cubic-bezier(.22,1,.36,1)',
	'--rail-label_transition':
		'opacity 140ms ease, transform 220ms cubic-bezier(.22,1,.36,1)',
	'--collapsed-modes_opacity': 0,
	'--collapsed-modes_visibility': 'hidden',
	'--collapsed-modes_pointer-events': 'none',
	'--min-601_collapsed-label_opacity': 0,
	'--min-601_collapsed-label_transform': 'translateX(-4px)',
	'--min-601_collapsed-label_pointer-events': 'none',
	'--reduce-motion_transition': 'none',
	'--reduce-motion_rail-motion_transition': 'none',
	'--top': 'var(--desktop-toolbar-height, 0px)',
	'--height': 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
	'--box-sizing': 'border-box',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--font-size': '0.9375rem',
	'--line-height': 1.5,
	'--background':
		'color-mix(in srgb, var(--color_background) 40%, var(--color_surface))',
	'--dark_background':
		'color-mix(in srgb, var(--color_background) 60%, var(--color_surface))',
	'--border-right': '1px solid var(--color_border-subtle)',
	'--z-index': 10,
	'--{&[data-rail-compact][data-rail-expanded]}_z-index': 40,
	'--{&_[data-account-navigation]}_min-height': '0',
	'--{&_[data-account-navigation]}_padding-top': 0,
	'--{&_[data-account-nav]}_width': '100%',
	'--{&_[data-account-nav]}_height': 'auto',
	'--{&_[data-account-nav]>div}_position': 'static',
	'--{&_[data-account-nav]>div}_padding-top': 0,
	'--max-600_width': '100%',
	'--max-600_overflow': 'visible',
	'--max-600_rail-label_opacity': 1,
	'--max-600_rail-label_transform': 'none',
	'--max-600_rail-label_pointer-events': 'auto',
	'--max-600_position': 'relative',
	'--max-600_top': '0',
	'--max-600_height': 'auto',
	'--max-600_border-right': '0',
	'--max-600_box-shadow':
		'0 4px 18px color-mix(in srgb, var(--color_text) 3%, transparent)',
	'--compact-dark_box-shadow': 'none',
	'--compact-dark_border-bottom': '1px solid var(--color_border-subtle)',
	'--max-600_{&_[data-account-navigation]}_overflow': 'visible',
	'--max-600_{&_[data-account-navigation]}_padding-top': 0,
})()
