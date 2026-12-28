/** @jsxImportSource @emotion/react */
import type { ReactNode } from 'react'
import { routes } from '#universal/routes.ts'
import { WorkspaceGuideContext, useWorkspaceGuide } from '../workspace-guide.ts'
import { WorkspaceUploads } from './workspace-uploads.tsx'
import { Button } from './button.tsx'
import { useWorkspaceRail } from './use-workspace-rail.ts'
import { CommandTrigger } from '../commands/provider.tsx'
import { Outlet, useMatches } from '@tanstack/react-router'
import { useHomeHref } from './use-home-href.ts'
import { useShellData } from '../routes/__root.tsx'
import type { MatchedPageNavigation } from '../page-navigation.ts'
import { workspaceLayoutNavigation } from '../workspace-layout-policy.ts'
import { useAppLauncher } from '../app-launch.ts'
import {
	WorkspaceLayoutContext,
	WorkspaceAppContext,
} from '../workspace-layout-context.ts'
import {
	pageRail,
	ShellNavigation,
	ShellWorkspaceSwitcher,
} from '../pages/account-management-components.tsx'
import { accountManagementNarrowMq } from '../pages/account-management-link-nav.tsx'
import { BrandContextMenu } from './brand-context-menu.tsx'
import { DemoIndicator } from './demo-indicator.tsx'
import { GuestBanner } from '../pages/guest-banner.tsx'
import { KodyMark } from './kody-mark.tsx'
import {
	OrganizationRail,
	OrganizationTitle,
	organizationRailMq,
	organizationRailWidth,
} from './organization-rail.tsx'
import { AccountMenu } from './org-switcher.tsx'
import { SiteLink } from './site-link.tsx'
import { renderIcon } from './icon.tsx'
import { workspaceTextureCss } from '#universal/styles/style-primitives.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import { organizationsWithSignupFallback } from '#universal/org-pages.ts'
import { getSessionDisplayName, type SessionInfo } from '#client/session.ts'

function WorkspaceProviders({
	slug,
	children,
}: {
	slug?: string
	children: ReactNode
}) {
	return (
		<WorkspaceLayoutContext value={true}>
			{slug ? <WorkspaceApps slug={slug}>{children}</WorkspaceApps> : children}
		</WorkspaceLayoutContext>
	)
}

function WorkspaceApps({
	slug,
	children,
}: {
	slug: string
	children: ReactNode
}) {
	const launcher = useAppLauncher(slug)
	return <WorkspaceAppContext value={launcher}>{children}</WorkspaceAppContext>
}

export function WorkspaceRouteLayout() {
	const { session } = useShellData()
	const matches = useMatches()
	const navigation = workspaceLayoutNavigation(matches, session)
	if (!navigation || !session) return <Outlet />
	const chat = matches.some(
		(match) =>
			match.staticData.navigation?.item === 'chat' &&
			match.staticData.navigation.rail === 'workspace',
	)
	const app = matches.some(
		(match) =>
			match.staticData.navigation?.item === 'apps' &&
			'app' in match.search &&
			Boolean(match.search.app),
	)
	const files = matches.some(
		(match) => match.staticData.navigation?.item === 'files',
	)
	return (
		<WorkspaceLayout
			session={session}
			navigation={navigation}
			pathname={matches.at(-1)?.pathname ?? ''}
			panel={app ? 'app' : chat ? 'chat' : files ? 'files' : 'page'}
		>
			<Outlet />
		</WorkspaceLayout>
	)
}

export function WorkspaceLayout({
	session,
	navigation,
	pathname,
	panel,
	as: Panel = 'main',
	children,
}: {
	session: SessionInfo
	navigation: MatchedPageNavigation
	pathname: string
	panel: 'app' | 'chat' | 'files' | 'page'
	as?: 'main' | 'div'
	children: ReactNode
}) {
	const rail = useWorkspaceRail()
	const homeHref = useHomeHref()
	const guide = useWorkspaceGuide(session.username, pathname)
	const expanded = rail.expanded || Boolean(guide.step)
	const memberOrg =
		navigation.rail === 'workspace'
			? session.organizations?.find(
					(org) =>
						org.role !== null &&
						(navigation.orgSlug
							? org.slug === navigation.orgSlug
							: org.personal),
				)
			: undefined
	const canTour = Boolean(memberOrg)
	const chat = panel === 'chat'
	const viewingApp = panel === 'app'
	const fullPanel = panel !== 'page'
	const shellRail = pageRail({ session, navigation })
	const switcher = shellRail.workspaceSwitcher
	// Pages outside an organization (account settings and the like) keep the
	// organization tiles, with the signup organization selected.
	const organizations = organizationsWithSignupFallback({
		organizations: session.organizations ?? [],
		username: session.username,
	})
	const tileData = switcher ?? {
		currentSlug:
			organizations.find((org) => org.personal)?.slug ?? session.username,
		organizations,
		inviteCount: session.inviteCount ?? 0,
		username: session.username,
		displayName: getSessionDisplayName(session),
		avatarUrl: session.avatarUrl,
	}
	// Guest access stays available in the list, but doesn't count as membership.
	const tiles =
		tileData.organizations.filter((org) => org.role !== null).length >= 3
	const columns = `${rail.compact ? compactRailWidth : railWidth}px minmax(0, 1fr)`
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
			data-rail-admin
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
			<WorkspaceProviders slug={memberOrg?.slug}>
				<div
					data-workspace-layout
					data-workspace-files={fullPanel || undefined}
					css={{
						display: 'grid',
						gridTemplateColumns: columns,
						...(tiles && {
							[organizationRailMq]: {
								gridTemplateColumns: `${organizationRailWidth}px ${columns}`,
								'& [data-rail-switcher], & [data-rail-wordmark]': {
									display: 'none',
								},
							},
						}),
						transition: 'grid-template-columns 240ms cubic-bezier(.22,1,.36,1)',
						'@media(prefers-reduced-motion:reduce)': { transition: 'none' },
						minHeight: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
						width: '100%',
						[accountManagementNarrowMq]: {
							gridTemplateColumns: 'minmax(0, 1fr)',
							gridTemplateRows: viewingApp ? 'minmax(0, 1fr)' : 'auto 1fr',
							...(viewingApp ? { '& > aside': { display: 'none' } } : {}),
						},
					}}
				>
					{tiles ? (
						<OrganizationRail data={tileData} homeHref={homeHref} />
					) : null}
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
							width: expanded ? railWidth : compactRailWidth,
							overflow: 'clip',
							transition:
								'width 240ms cubic-bezier(.22,1,.36,1), box-shadow 240ms ease',
							// Center the same icon column at either spacing scale, including its flyout.
							'@media (min-width: 601px)': {
								'&[data-rail-compact] > div': {
									transform: `translateX(calc(${railIconInset}px - ${spacing.md}))`,
									width: `calc(${railWidth}px + ${spacing.md} - ${railIconInset}px)`,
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
								'&[data-rail-compact]:not([data-rail-expanded]) :is([aria-label="Resources"], [data-rail-admin], [data-account-nav]) :is(a,button,summary)':
									{
										boxSizing: 'border-box',
										position: 'relative',
										width: railIconWidth,
										justifyContent: 'center',
										paddingInline: 0,
										// Hidden labels must not push the icon or a pinned app's larger mark off center.
										'& > [data-rail-label]': { position: 'absolute' },
									},
								'&[data-rail-compact]:not([data-rail-expanded]) [aria-label="Resources"] h2':
									{ maxHeight: 0, margin: 0, overflow: 'hidden' },
								'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-header]':
									{ paddingBlock: spacing.xs },
								'&[data-rail-compact]:not([data-rail-expanded]) [data-account-nav-heading] button':
									{
										width: railIconWidth,
										minHeight: railIconWidth,
										padding: 2,
										borderColor: 'transparent',
										background: 'transparent',
										borderRadius: 10,
										'& > :is(img, span):not([data-rail-label])': {
											width: 30,
											height: 30,
											fontSize: 12,
										},
									},
								'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-section]':
									{ maxHeight: 0, paddingTop: 0, paddingBottom: 0, opacity: 0 },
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
							...(tiles && {
								[organizationRailMq]: {
									'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-header]':
										{
											paddingBlock: spacing.md,
											'& [data-org-title], & [data-rail-tools] > :last-child': {
												display: 'none',
											},
											'& [data-rail-tools]': {
												opacity: 1,
												transform: 'none',
												pointerEvents: 'auto',
												width: railIconWidth,
												height: 38,
												justifyContent: 'center',
											},
										},
								},
							}),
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
								'& > :is(img, span):not([data-rail-label])': {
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
							'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-mode-bar] [role=group]':
								{
									gridTemplateColumns: `${railIconWidth}px`,
									'& > button:not(:first-of-type)': { display: 'none' },
								},
							'&[data-rail-compact]:not([data-rail-expanded]) [data-rail-label]':
								{
									opacity: 0,
									transform: 'translateX(-4px)',
									pointerEvents: 'none',
								},
							'@media(prefers-reduced-motion:reduce)': {
								transition: 'none',
								'& [data-rail-header], & [data-rail-switcher], & [data-account-nav-heading] button > :is(img, span):not([data-rail-label]), & [data-rail-label], & [data-rail-section], & [data-account-nav] :is(a, summary), & [data-account-nav] :is(a, summary):hover, & [data-account-nav-heading] button, & > div, & [data-rail-mark] > svg':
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
								width: railWidth,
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
								<div data-rail-wordmark css={{ display: 'flex' }}>
									<BrandContextMenu>
										<SiteLink
											href={homeHref}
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
													width: railIconWidth,
													height: 28,
													flexShrink: 0,
												}}
											>
												<KodyMark size={24} />
											</span>
											<span data-rail-label>Kody</span>
										</SiteLink>
									</BrandContextMenu>
								</div>
								{tiles ? <OrganizationTitle data={tileData} /> : null}
								<div
									data-rail-tools
									data-rail-label
									css={{
										flexShrink: 0,
										display: 'flex',
										alignItems: 'center',
										gap: spacing.xs,
									}}
								>
									<CommandTrigger iconSize="16px" />
									<AccountMenu
										placement="sidebar"
										organizations={session.organizations ?? []}
										username={session.username}
										displayName={session.username || session.email}
										avatarUrl={session.avatarUrl}
									/>
								</div>
							</div>
							{switcher ? <ShellWorkspaceSwitcher data={switcher} /> : null}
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
										shellRail={shellRail}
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
										{...(!expanded && rail.expandBehavior)}
										onClick={() => rail.setMode(expanded ? 'compact' : 'show')}
										aria-label={expanded ? 'Hide sidebar' : 'Expand sidebar'}
										title={expanded ? 'Keep sidebar compact' : 'Expand sidebar'}
										aria-pressed={
											expanded ? rail.mode === 'compact' : undefined
										}
										css={sidebarModeButton}
									>
										{renderIcon(
											expanded ? 'sidebar-collapse' : 'sidebar-expand',
											{
												size: expanded ? '12px' : '16px',
											},
										)}
										{expanded ? <span data-rail-label>Hide</span> : null}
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
					<Panel
						id={Panel === 'main' ? 'main' : undefined}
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
									insetInlineStart:
										rail.compact && expanded ? railWidth - compactRailWidth : 0,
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
							padding: fullPanel ? 0 : `clamp(1rem, 3vw, ${spacing.xl})`,
							display: fullPanel ? 'flex' : undefined,
						}}
					>
						{session.guest ? <GuestBanner guest={session.guest} /> : null}
						<WorkspaceGuideContext value={canTour ? guide : null}>
							{children}
						</WorkspaceGuideContext>
					</Panel>
				</div>
			</WorkspaceProviders>
		</WorkspaceUploads>
	)
}

const railWidth = 248
const compactRailWidth = 52
const railIconWidth = 36
const railIconInset = (compactRailWidth - railIconWidth) / 2

const sidebarModeButton = {
	minWidth: 0,
	paddingInline: spacing.sm,
	'&[aria-pressed=true]': { background: colors.primarySoft },
} as const
