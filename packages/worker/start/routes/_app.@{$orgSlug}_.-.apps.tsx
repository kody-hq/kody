/** @jsxImportSource @emotion/react */
import { useAppLauncher, type AppLauncher } from '../app-launch.ts'
import { workspaceHistoryIds } from '../workspace-history.ts'
import {
	AppMenu,
	WorkspaceAppViewer,
} from '../components/workspace-app-viewer.tsx'
import { Button } from '../components/button.tsx'
import { css } from '@emotion/react'
import { useState, useSyncExternalStore } from 'react'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { loadOrgApps } from '#start/server/org-management'
import {
	AccountManagementShell,
	AccountPageHeader,
} from '../pages/account-management-components.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { WorkspaceAppsEmptyState } from '../components/workspace-apps-empty-state.tsx'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { IdentityIconMark } from '../components/identity-icon-mark.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	filterWorkspaceApps,
	workspaceAppKey,
} from '#universal/workspace-apps.ts'
import { Input, Select } from '../components/input.tsx'

const pageQuery = createPageQuery('loadOrgApps', loadOrgApps)
export const Route = createFileRoute('/_app/@{$orgSlug}_/-/apps')({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: ['q', 'visibility', 'sort', 'view', 'app'],
		workspaceSwitch: { section: 'apps' },
		navigation: { rail: 'workspace', item: 'apps' },
		orgScope: { section: 'apps' },
		shell: { gutters: 'page' },
	},
	validateSearch: (search: Record<string, unknown>) => ({
		app: typeof search.app === 'string' && search.app ? search.app : undefined,
		q: typeof search.q === 'string' ? search.q : '',
		visibility:
			search.visibility === 'private' || search.visibility === 'public'
				? search.visibility
				: 'all',
		sort:
			search.sort === 'name' ||
			search.sort === 'created' ||
			search.sort === 'updated'
				? search.sort
				: 'recent',
		view:
			search.view === 'icons' ||
			search.view === 'list' ||
			search.view === 'cards'
				? search.view
				: undefined,
	}),
	search: {
		middlewares: [
			stripSearchParams({
				q: '',
				visibility: 'all',
				sort: 'recent',
			}),
		],
	},
	beforeLoad: ({ params }) => ({ pageQueryInput: { slug: params.orgSlug } }),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: () => ({ meta: [{ title: 'Apps' }] }),
	component: Page,
})

function subscribeView(notify: () => void) {
	window.addEventListener('storage', notify)
	return () => window.removeEventListener('storage', notify)
}

function readView() {
	try {
		const value = localStorage.getItem('kody.apps.view')
		if (value === 'cards' || value === 'list') return value
	} catch {
		// The view still works without storage.
	}
	return 'icons'
}

function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const { data } = usePageQuery(pageQuery(actorKey, pageQueryInput))
	const { orgSlug } = Route.useParams()
	const { app: selected } = Route.useSearch()
	const navigate = Route.useNavigate()
	const launcher = useAppLauncher(orgSlug)
	return (
		<>
			<WorkspaceAppViewer
				key={JSON.stringify([actorKey, orgSlug])}
				apps={data.apps}
				selected={selected}
				launcher={launcher}
				close={() =>
					void navigate({
						search: (previous) => ({ ...previous, app: undefined }),
						replace: true,
					})
				}
			/>
			{!selected && <AppList data={data} launcher={launcher} />}
		</>
	)
}

type AppsData = Awaited<ReturnType<typeof loadOrgApps>>

function AppList({
	data,
	launcher,
}: {
	data: AppsData
	launcher: AppLauncher
}) {
	const { pageLocation } = Route.useRouteContext()
	const { slug: orgSlug } = launcher
	const { q, visibility, sort, view: urlView } = Route.useSearch()
	const navigate = Route.useNavigate()
	const preferred = useSyncExternalStore(subscribeView, readView, () => 'icons')
	const view = urlView ?? preferred
	const [filtersOpen, setFiltersOpen] = useState(false)
	const { pinned, recent } = workspaceHistoryIds(launcher.work.history, orgSlug)
	const apps = filterWorkspaceApps(data.apps, {
		query: q,
		visibility,
		sort,
		recent: [...pinned, ...recent],
	})
	return (
		<AccountManagementShell layout="list" currentHref={pageLocation.href}>
			<AccountPageHeader
				entity="apps"
				title="Apps"
				currentHref={pageLocation.href}
			/>
			{data.apps.length > 0 && (
				<div css={toolbarCss}>
					<Input
						type="search"
						aria-label="Search apps"
						css={{ flex: 1, minWidth: 0 }}
						value={q}
						onChange={(event) => {
							const q = event.target.value
							void navigate({
								search: (previous) => ({ ...previous, q }),
								replace: true,
								resetScroll: false,
							})
						}}
						placeholder="Search apps"
					/>
					<Button
						variant={
							visibility !== 'all' || filtersOpen ? 'secondary' : 'ghost'
						}
						iconOnly
						css={{ '@media (min-width: 761px)': { display: 'none' } }}
						title="Filter, sort and view"
						aria-label="Filter, sort and view"
						aria-expanded={filtersOpen}
						onClick={() => setFiltersOpen(!filtersOpen)}
					>
						{renderIcon('filter', { size: '1.1rem' })}
					</Button>
					<div
						css={{
							display: 'contents',
							'@media (max-width: 760px)': {
								display: filtersOpen ? 'flex' : 'none',
								flex: '1 0 100%',
								flexWrap: 'wrap',
								alignItems: 'end',
								gap: spacing.sm,
							},
						}}
					>
						<label css={controlLabelCss}>
							Package visibility
							<Select
								value={visibility}
								onChange={(event) => {
									const visibility = event.target.value as
										| 'all'
										| 'public'
										| 'private'
									void navigate({
										search: (previous) => ({ ...previous, visibility }),
										resetScroll: false,
									})
								}}
							>
								<option value="all">All packages</option>
								<option value="public">Public packages</option>
								<option value="private">Private packages</option>
							</Select>
						</label>
						<label css={controlLabelCss}>
							Sort by
							<Select
								value={sort}
								onChange={(event) => {
									const sort = event.target.value as
										| 'recent'
										| 'name'
										| 'created'
										| 'updated'
									void navigate({
										search: (previous) => ({ ...previous, sort }),
										resetScroll: false,
									})
								}}
							>
								<option value="recent">Pinned and recent</option>
								<option value="updated">Recently updated</option>
								<option value="created">Recently created</option>
								<option value="name">Name</option>
							</Select>
						</label>
						<fieldset css={viewCss}>
							<legend css={visuallyHiddenCss}>View</legend>
							{(
								[
									{ mode: 'icons', label: 'Icon view', icon: 'apps' },
									{ mode: 'cards', label: 'Card view', icon: 'view-cards' },
									{ mode: 'list', label: 'List view', icon: 'view-list' },
								] as const
							).map(({ mode, label, icon }) => (
								<Button
									key={mode}
									type="button"
									aria-label={label}
									title={label}
									aria-pressed={view === mode}
									variant={view === mode ? 'secondary' : 'ghost'}
									iconOnly
									onClick={() => {
										try {
											localStorage.setItem('kody.apps.view', mode)
										} catch {
											/* The view still works without storage. */
										}
										void navigate({
											search: (previous) => ({ ...previous, view: mode }),
											resetScroll: false,
										})
									}}
								>
									{renderIcon(icon, { size: '1rem' })}
								</Button>
							))}
						</fieldset>
					</div>
				</div>
			)}
			{data.apps.length === 0 ? (
				<WorkspaceAppsEmptyState orgSlug={orgSlug} />
			) : apps.length === 0 ? (
				<p data-testid="workspace-apps-filtered-empty">
					No apps match your search or filters.
				</p>
			) : (
				<ul
					css={
						view === 'list' ? listCss : view === 'icons' ? iconGridCss : gridCss
					}
					data-testid="workspace-apps"
				>
					{apps.map((app) =>
						view === 'icons' ? (
							<AppIcon
								key={workspaceAppKey(app)}
								app={app}
								launcher={launcher}
							/>
						) : (
							<li
								key={workspaceAppKey(app)}
								css={[cardCss, view === 'list' && listCardCss]}
							>
								<div css={[artCss, view !== 'cards' && compactArtCss]}>
									<IdentityIconMark
										name={app.name}
										iconUrl={app.iconUrl}
										size="detail"
									/>
								</div>
								<div css={[bodyCss, view === 'list' && listBodyCss]}>
									<h2 css={titleCss}>{app.name}</h2>
									{app.description && (
										<p css={descriptionCss}>{app.description}</p>
									)}
									<div css={linksCss}>
										{app.appHref && (
											<Button
												href={app.appHref}
												{...launcher.link(app)}
												variant="primary"
												reloadDocument
											>
												{launcher.defaults.has(workspaceAppKey(app))
													? 'Open in browser'
													: 'Open app'}
											</Button>
										)}
										{app.appHref ? (
											<AppMenu app={app} launcher={launcher} />
										) : (
											app.canOpenDetail !== false && (
												<Button
													variant="secondary"
													href={routes.communityPackage.href({
														username: data.username,
														kodyId: app.kodyId,
													})}
												>
													Package
												</Button>
											)
										)}
									</div>
								</div>
							</li>
						),
					)}
				</ul>
			)}
		</AccountManagementShell>
	)
}

function AppIcon({
	app,
	launcher,
}: {
	app: AppsData['apps'][number]
	launcher: AppLauncher
}) {
	const { slug, work, defaults } = launcher
	const opensInBrowser = app.appHref && defaults.has(workspaceAppKey(app))
	const mark = (
		<>
			<IdentityIconMark name={app.name} iconUrl={app.iconUrl} size="app" />
			<span>
				{app.name}
				{opensInBrowser ? renderIcon('arrow-up-right') : null}
			</span>
		</>
	)
	return (
		<li css={iconTileCss}>
			{app.appHref ? (
				<a
					href={app.appHref}
					{...launcher.link(app)}
					aria-description={opensInBrowser ? 'Opens in browser' : undefined}
					css={iconTileLinkCss}
				>
					{mark}
				</a>
			) : app.canOpenDetail !== false ? (
				<SiteLink
					href={routes.communityPackage.href({
						username: slug,
						kodyId: app.kodyId,
					})}
					css={iconTileLinkCss}
				>
					{mark}
				</SiteLink>
			) : (
				<div css={iconTileLinkCss}>{mark}</div>
			)}
			{app.appHref && (
				<div css={iconMenuCss}>
					<AppMenu app={app} launcher={launcher} />
				</div>
			)}
			{work.isPinned(workspaceAppKey(app)) && (
				<span
					css={{
						position: 'absolute',
						top: spacing.sm,
						left: spacing.sm,
						color: colors.primaryText,
						pointerEvents: 'none',
					}}
				>
					{renderIcon('star', { title: 'Pinned' })}
				</span>
			)}
		</li>
	)
}

const iconMenuCss = css({
	position: 'absolute',
	top: 0,
	right: 0,
	'& button': { color: colors.textMuted },
	'@media (max-width:600px)': {
		'& button': {
			minWidth: 32,
			minHeight: 32,
			width: 32,
			height: 32,
			borderRadius: '50%',
			background: colors.surface,
			border: '1px solid ' + colors.borderSubtle,
			// Leave a full touch target around the small menu button.
			'&::after': { content: '""', position: 'absolute', inset: -6 },
		},
	},
})

const gridCss = css({
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))',
	gap: spacing.lg,
	listStyle: 'none',
	padding: 0,
	margin: 0,
})
const cardCss = css({
	border: `1px solid ${colors.border}`,
	borderRadius: 12,
	overflow: 'hidden',
	display: 'flex',
	flexDirection: 'column',
})
const artCss = css({
	aspectRatio: '16 / 9',
	display: 'grid',
	placeItems: 'center',
	background: colors.primarySoftest,
})
const bodyCss = css({
	padding: spacing.lg,
	display: 'flex',
	flexDirection: 'column',
	flex: 1,
	gap: spacing.md,
})
const titleCss = css({ margin: 0, fontSize: 20 })
const descriptionCss = css({ margin: 0, lineHeight: 1.5 })
const linksCss = css({
	display: 'flex',
	gap: spacing.lg,
	marginTop: 'auto',
	paddingTop: spacing.sm,
})

const toolbarCss = css({
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'end',
	gap: spacing.md,
	marginBottom: spacing.md,
	'@media (min-width: 761px)': { '& > input': { minWidth: '8rem' } },
})
const controlLabelCss = css({
	display: 'grid',
	gap: spacing.sm,
	fontSize: 13,
	fontWeight: 600,
})
const viewCss = css({
	display: 'flex',
	gap: spacing.xs,
	border: 0,
	margin: 0,
	padding: 0,
})
const listCss = css(gridCss, { gridTemplateColumns: '1fr', gap: spacing.sm })
const iconGridCss = css(gridCss, {
	gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 136px), 1fr))',
	gap: spacing.md,
	'@media (max-width: 600px)': {
		gridTemplateColumns: 'repeat(auto-fill, minmax(102px, 1fr))',
		gap: spacing.xs,
	},
})
const listCardCss = css({ flexDirection: 'row', alignItems: 'center' })
const compactArtCss = css({ aspectRatio: 'auto', padding: spacing.md })
const listBodyCss = css({
	flexDirection: 'row',
	alignItems: 'center',
	flexWrap: 'wrap',
	padding: spacing.md,
	'& > p': { flex: '1 1 220px' },
})
const iconTileCss = css({ listStyle: 'none', position: 'relative' })
const iconTileLinkCss = css({
	'@media (max-width: 600px)': {
		paddingInline: spacing.xs,
		fontSize: 13,
		'& > span:first-of-type': {
			width: '4rem',
			height: '4rem',
			borderRadius: '1rem',
		},
	},
	display: 'flex',
	flexDirection: 'column',
	alignItems: 'center',
	gap: spacing.sm,
	padding: spacing.md,
	color: colors.text,
	textAlign: 'center',
	textDecoration: 'none',
	fontSize: 14,
	fontWeight: 600,
	overflowWrap: 'anywhere',
	borderRadius: 12,
	'&:hover': { background: colors.primarySoftest },
	'&:focus-visible': { outline: `2px solid ${colors.primary}` },
})
