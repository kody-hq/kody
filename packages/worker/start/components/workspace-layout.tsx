/** @jsxImportSource @emotion/react */
import { routes } from '#universal/routes.ts'
import { WorkspaceGuideContext, useWorkspaceGuide } from '../workspace-guide.ts'
import { WorkspaceUploads } from './workspace-uploads.tsx'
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
import { accountManagementNarrowMq } from '../pages/account-management-link-nav.tsx'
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
	const guide = useWorkspaceGuide(
		session?.username ?? '',
		matches.at(-1)?.pathname ?? '',
	)
	const expanded = rail.expanded || Boolean(guide.step)
	const canTour =
		navigation?.rail === 'workspace' &&
		session?.organizations?.some(
			(org) =>
				org.role !== null &&
				(navigation.orgSlug ? org.slug === navigation.orgSlug : org.personal),
		)
	const chat = matches.some(
		(match) =>
			match.staticData.navigation?.item === 'chat' &&
			match.staticData.navigation.rail === 'workspace',
	)
	const fullPanel =
		chat ||
		matches.some((match) => match.staticData.navigation?.item === 'files')
	if (!navigation || !session) return <Outlet />
	const resources = (
		<nav
			aria-label="Resources"
			css={{
				display: 'grid',
				gap: spacing.xs,
				borderTop: `1px solid ${colors.border}`,
				paddingTop: spacing.md,
				fontSize: typography.fontSize.base,
				'& a, & button': {
					justifyContent: 'flex-start',
					fontWeight: 400,
					fontSize: 'inherit',
					lineHeight: 'inherit',
					display: 'flex',
					alignItems: 'center',
					gap: spacing.sm,
					padding: `${spacing.sm} ${spacing.sm}`,
					borderRadius: '0.5rem',
					color: colors.textMuted,
					textDecoration: 'none',
					'&:hover': {
						background: colors.primarySoftest,
						color: colors.text,
					},
				},
			}}
		>
			<h2
				data-rail-label
				css={{
					margin: `0 0 ${spacing.xs}`,
					paddingInline: spacing.sm,
					fontSize: typography.fontSize.xs,
					fontWeight: 600,
					letterSpacing: '0.06em',
					textTransform: 'uppercase',
					color: colors.textMuted,
				}}
			>
				Resources
			</h2>
			{canTour ? (
				<Button
					variant="ghost"
					size="sm"
					aria-label="Where did things move?"
					onClick={() => guide.show('reference')}
				>
					<span aria-hidden="true">
						{renderIcon('information', { size: '1rem' })}
					</span>
					<span data-rail-label>Where did things move?</span>
				</Button>
			) : null}
			{canTour ? (
				<SiteLink
					href={routes.accountFeedback.href()}
					aria-label="Give feedback"
				>
					<span aria-hidden="true">
						{renderIcon('message', { size: '1rem' })}
					</span>
					<span data-rail-label>Give feedback</span>
				</SiteLink>
			) : null}
			<SiteLink href="/docs">
				<span aria-hidden="true">{renderIcon('book', { size: '1rem' })}</span>
				<span data-rail-label>Documentation</span>
			</SiteLink>
		</nav>
	)
	const adminLink = session.roles.includes('admin') ? (
		<div
			css={{
				flexShrink: 0,
				padding: `${spacing.md} ${spacing.md}`,
				borderTop: `1px solid ${colors.border}`,
			}}
		>
			<SiteLink
				href="/admin/users"
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.sm,
					padding: `${spacing.sm} ${spacing.sm}`,
					borderRadius: '0.5rem',
					color: colors.textMuted,
					textDecoration: 'none',
					fontSize: typography.fontSize.base,
					'&:hover': {
						background: colors.primarySoftest,
						color: colors.text,
					},
				}}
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
					css={{
						display: 'grid',
						gridTemplateColumns: `${rail.compact ? 52 : 248}px minmax(0, 1fr)`,
						transition: 'grid-template-columns 240ms cubic-bezier(.22,1,.36,1)',
						'@media(prefers-reduced-motion:reduce)': { transition: 'none' },
						minHeight: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
						width: '100%',
						[accountManagementNarrowMq]: {
							gridTemplateColumns: 'minmax(0, 1fr)',
							gridTemplateRows: 'auto 1fr',
						},
					}}
				>
					<aside
						aria-label="Workspace navigation"
						ref={rail.element}
						tabIndex={-1}
						{...rail.behavior}
						data-compact-mobile-nav={
							(chat && !session.featureFlags['demo-indicator']) || undefined
						}
						data-rail-compact={rail.compact || undefined}
						data-rail-expanded={expanded || undefined}
						css={{
							position: 'sticky',
							width: expanded ? 248 : 52,
							overflow: 'clip',
							transition:
								'width 240ms cubic-bezier(.22,1,.36,1), box-shadow 240ms ease',
							// Keep the icon column centered in the narrow rail, including its flyout.
							'@media (min-width: 601px)': {
								'&[data-rail-compact] > div': {
									transform: 'translateX(-8px)',
									width: 264,
								},
								'&[data-rail-compact] [data-rail-mode-bar]': {
									paddingInline: spacing.md,
								},
								'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-switcher]':
									{ paddingBottom: spacing.xs },
								'&[data-rail-compact]:not([data-rail-expanded]) [data-account-nav-heading]':
									{ paddingBottom: 0 },
								'&[data-rail-compact]:not([data-rail-expanded]) [data-workspace-scroll]':
									{ gap: 0 },
								'&[data-rail-compact]:not([data-rail-expanded]) [aria-label="Resources"]':
									{ paddingTop: 0, borderTop: 0 },
								'&[data-rail-compact]:not([data-rail-expanded]) [aria-label="Resources"] :is(a,button)':
									{
										width: 36,
										boxSizing: 'border-box',
										paddingInline: spacing.sm,
										'& > span:first-of-type': {
											display: 'flex',
											flex: '0 0 16px',
											justifyContent: 'center',
										},
									},
								'&[data-rail-compact]:not([data-rail-expanded]) [aria-label="Resources"] h2':
									{ maxHeight: 0, margin: 0, overflow: 'hidden' },
								'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-header]':
									{ paddingBlock: spacing.xs },
								'&[data-rail-compact]:not([data-rail-expanded]) [data-account-nav-heading] button':
									{
										width: 36,
										minHeight: 36,
										padding: 2,
										borderColor: 'transparent',
										background: 'transparent',
										borderRadius: 10,
										'& > :first-child': { width: 30, height: 30, fontSize: 12 },
									},
								'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-section]':
									{ maxHeight: 0, paddingTop: 0, paddingBottom: 0, opacity: 0 },
								'&[data-rail-compact]:not([data-rail-expanded]) [data-account-nav] :is(a, summary)':
									{
										width: 36,
										boxSizing: 'border-box',
										padding: `${spacing.sm} ${spacing.sm}`,
									},
								'&[data-rail-compact]:not([data-rail-expanded]) [data-account-nav] details > div':
									{
										marginLeft: 0,
										paddingLeft: 0,
										borderLeft: 0,
									},
								'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-mark] > svg':
									{
										width: 26,
										height: 19.1,
										marginLeft: 0,
									},
							},
							'& > div': {
								transition: 'transform 240ms cubic-bezier(.22,1,.36,1)',
							},
							'& [data-rail-section]': {
								maxHeight: 48,
								overflow: 'hidden',
								transition:
									'max-height 240ms cubic-bezier(.22,1,.36,1), padding 240ms cubic-bezier(.22,1,.36,1), opacity 140ms ease',
							},
							'& [data-rail-mark] > svg': {
								width: 33,
								height: 24,
								marginLeft: 0,
								transition:
									'width 240ms cubic-bezier(.22,1,.36,1), height 240ms cubic-bezier(.22,1,.36,1), margin 240ms cubic-bezier(.22,1,.36,1)',
							},
							'& [data-account-nav-heading] button': {
								paddingLeft: spacing.xs,
								'& > :first-child': {
									transition:
										'width 240ms cubic-bezier(.22,1,.36,1), height 240ms cubic-bezier(.22,1,.36,1), font-size 240ms ease',
								},
								transition:
									'width 240ms cubic-bezier(.22,1,.36,1), min-height 240ms cubic-bezier(.22,1,.36,1), padding 240ms cubic-bezier(.22,1,.36,1), border-radius 240ms ease',
							},
							'& [data-account-nav] :is(a, summary)': {
								paddingInline: spacing.sm,
								'& [data-icon]': { width: 16, height: 16 },
								whiteSpace: 'nowrap',
								minHeight: 'var(--workspace-nav-row, 34px)',
								boxSizing: 'border-box',
								transition:
									'padding 240ms cubic-bezier(.22,1,.36,1), width 240ms cubic-bezier(.22,1,.36,1), background-color 140ms ease, color 140ms ease',
								'&:hover': {
									transition:
										'padding 240ms cubic-bezier(.22,1,.36,1), width 240ms cubic-bezier(.22,1,.36,1)',
								},
							},
							'& [data-rail-label]': {
								transition:
									'opacity 140ms ease, transform 220ms cubic-bezier(.22,1,.36,1)',
							},
							'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-mode-bar]':
								{ opacity: 0, visibility: 'hidden', pointerEvents: 'none' },
							'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-label]':
								{
									opacity: 0,
									transform: 'translateX(-4px)',
									pointerEvents: 'none',
								},
							'@media(prefers-reduced-motion:reduce)': {
								transition: 'none',
								'& [data-rail-header], & [data-rail-switcher], & [data-account-nav-heading] button > :first-child, & [data-rail-label], & [data-rail-section], & [data-account-nav] :is(a, summary), & [data-account-nav] :is(a, summary):hover, & [data-account-nav-heading] button, & > div, & [data-rail-mark] > svg':
									{ transition: 'none' },
							},
							top: 'var(--desktop-toolbar-height, 0px)',
							height: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
							boxSizing: 'border-box',
							display: 'flex',
							flexDirection: 'column',
							fontSize: typography.fontSize.base,
							lineHeight: 1.5,
							background: `color-mix(in srgb, ${colors.background} 40%, ${colors.surface})`,
							'@media (prefers-color-scheme: dark)': {
								background: `color-mix(in srgb, ${colors.background} 60%, ${colors.surface})`,
							},
							borderRight: `1px solid ${colors.borderSubtle}`,
							zIndex: rail.compact && expanded ? 40 : 10,
							'& [data-account-navigation]': {
								minHeight: 0,
								paddingTop: 0,
							},
							'& [data-account-navigation] :is(a,summary):has(+ [data-navigation-tip])':
								{
									color: colors.primaryText,
									background: colors.primarySoft,
									boxShadow: 'inset 3px 0 ' + colors.primary,
								},
							'& [data-account-nav]': { width: '100%', height: 'auto' },
							'& [data-account-nav] > div': {
								position: 'static',
								paddingTop: 0,
							},
							[accountManagementNarrowMq]: {
								'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-label]':
									{ opacity: 1, transform: 'none', pointerEvents: 'auto' },
								'&[data-compact-mobile-nav]': {
									'& > div': {
										flexDirection: 'row',
										alignItems: 'center',
										padding: spacing.xs,
										gap: spacing.xs,
									},
									'& [data-rail-header]': { padding: 0, gap: spacing.xs },
									'& [data-rail-header] span[data-rail-label]': {
										display: 'none',
									},
									'& [data-workspace-scroll]': {
										flex: 1,
										minWidth: 0,
										padding: 0,
									},
								},
								width: '100%',
								overflow: 'visible',
								'& [data-rail-label]': {
									opacity: 1,
									transform: 'none',
									pointerEvents: 'auto',
								},
								position: 'relative',
								top: 0,
								height: 'auto',
								borderRight: 0,
								boxShadow: `0 4px 18px color-mix(in srgb, ${colors.text} 3%, transparent)`,
								'@media (prefers-color-scheme: dark)': {
									boxShadow: 'none',
									borderBottom: `1px solid ${colors.borderSubtle}`,
								},
								'& [data-account-navigation]': {
									overflow: 'visible',
									paddingTop: 0,
								},
							},
						}}
					>
						<div
							css={{
								width: 248,
								height: '100%',
								minHeight: 0,
								display: 'flex',
								flexDirection: 'column',
								flexShrink: 0,
								boxSizing: 'border-box',
								[accountManagementNarrowMq]: { width: '100%' },
							}}
						>
							<div
								data-rail-header
								css={{
									transition: 'padding 240ms cubic-bezier(.22,1,.36,1)',
									padding: spacing.md,
									flexShrink: 0,
									display: 'flex',
									alignItems: 'center',
									justifyContent: 'space-between',
								}}
							>
								<BrandContextMenu>
									<SiteLink
										href="/"
										aria-label="Kody home"
										css={{
											display: 'inline-flex',
											alignItems: 'center',
											gap: spacing.xs,
											color: colors.text,
											textDecoration: 'none',
											font: `700 1.5rem/1 ${typography.fontFamilyDisplay}`,
											letterSpacing: '-0.01em',
										}}
									>
										<span
											data-rail-mark
											css={{
												display: 'flex',
												alignItems: 'center',
												justifyContent: 'center',
												width: 36,
												height: 28,
												flexShrink: 0,
											}}
										>
											<KodyMark size={24} />
										</span>
										<span data-rail-label>Kody</span>
									</SiteLink>
								</BrandContextMenu>
								<div
									data-rail-label
									css={{
										display: 'flex',
										alignItems: 'center',
										gap: spacing.xs,
									}}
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
								className="fade-y fade-size-xs"
								data-workspace-scroll
								css={{
									flex: 1,
									minHeight: 0,
									overflowY: 'auto',
									padding: `0 ${spacing.md} ${spacing.md}`,
									display: 'flex',
									flexDirection: 'column',
									gap: spacing.md,
									'& > *': { flexShrink: 0 },
									[accountManagementNarrowMq]: {
										overflow: 'visible',
										maskImage: 'none',
										flex: 'none',
									},
								}}
							>
								{session.featureFlags['demo-indicator'] ? (
									<DemoIndicator />
								) : null}
								<WorkspaceGuideContext value={canTour ? guide : null}>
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
								</WorkspaceGuideContext>
								<div css={{ [accountManagementNarrowMq]: { display: 'none' } }}>
									{resources}
								</div>
							</div>
							<div css={{ [accountManagementNarrowMq]: { display: 'none' } }}>
								{adminLink}
							</div>
							<div
								data-rail-mode-bar
								css={{
									padding: spacing.sm,
									transition: 'opacity 140ms ease, visibility 140ms',
									flexShrink: 0,
									borderTop: `1px solid ${colors.borderSubtle}`,
									[accountManagementNarrowMq]: { display: 'none' },
								}}
							>
								<div
									role="group"
									aria-label="Sidebar mode"
									css={{
										opacity: 0.7,
										transition: 'opacity 180ms ease',
										'&:hover, &:focus-within': {
											opacity: 1,
											transitionDuration: '0ms',
										},
										'@media (hover: none)': { opacity: 1 },
										'@media (prefers-reduced-motion: reduce)': {
											transition: 'none',
										},
										display: 'grid',
										gridTemplateColumns:
											'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.3fr)',
										gap: 2,
										width: '100%',
										boxSizing: 'border-box',
									}}
								>
									<Button
										variant="ghost"
										size="xs"
										ref={rail.toggle}
										onClick={() => rail.setMode('compact')}
										aria-label="Hide sidebar"
										title="Keep sidebar compact"
										aria-pressed={rail.mode === 'compact'}
										css={sidebarModeButton}
									>
										{renderIcon('sidebar-collapse', { size: '12px' })}
										<span data-rail-label>Hide</span>
									</Button>
									<Button
										variant="ghost"
										size="xs"
										css={sidebarModeButton}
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
										css={sidebarModeButton}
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
						css={{
							isolation: 'isolate',
							zIndex: 0,
							minWidth: 0,
							position: 'relative',
							background: colors.background,
							'&::before': workspaceTextureCss,
							'@media (min-width: 601px) and (prefers-color-scheme: light)': {
								'&::after': {
									content: '""',
									position: 'absolute',
									insetBlock: 0,
									insetInlineStart: rail.compact && expanded ? 248 - 52 : 0,
									transition:
										'inset-inline-start 240ms cubic-bezier(.22,1,.36,1)',
									'@media (prefers-reduced-motion: reduce)': {
										transition: 'none',
									},
									width: 24,
									zIndex: 2,
									pointerEvents: 'none',
									background: `linear-gradient(90deg, color-mix(in srgb, ${colors.text} 3%, transparent), transparent)`,
								},
							},
							fontSize: typography.fontSize.base,
							lineHeight: 1.5,
							'--control-font-size': typography.fontSize.base,
							'--control-line-height': '1.5',
							'--control-padding-y':
								'var(--workspace-control-padding, 0.375rem)',
							'--control-padding-x': '0.625rem',
							'@media (pointer: coarse)': {
								'--control-font-size': '1rem',
								'--control-min-height': '44px',
							},
							padding: fullPanel ? 0 : `clamp(1rem, 3vw, ${spacing.xl})`,
							display: fullPanel ? 'flex' : undefined,
						}}
					>
						{session.guest ? <GuestBanner guest={session.guest} /> : null}
						<WorkspaceGuideContext value={canTour ? guide : null}>
							<Outlet />
						</WorkspaceGuideContext>
					</main>
				</div>
			</WorkspaceLayoutContext>
		</WorkspaceUploads>
	)
}

const sidebarModeButton = {
	minWidth: 0,
	paddingInline: spacing.sm,
	'&[aria-pressed=true]': { background: colors.primarySoft },
} as const
