import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'

import { useExternalInstanceSync } from '../lib/primitives.ts'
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
import { filterWorkspaceApps } from '#universal/workspace-apps.ts'
import { Input, Select } from '../components/input.tsx'

const pageQuery = createPageQuery('loadOrgApps', loadOrgApps)
export const Route = createFileRoute('/_app/@{$orgSlug}_/-/apps')({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: ['q', 'visibility', 'sort', 'view'],
		workspaceSwitch: { section: 'apps' },
		navigation: { rail: 'workspace', item: 'apps' },
		orgScope: { section: 'apps' },
		shell: { gutters: 'page' },
	},
	validateSearch: (search: Record<string, unknown>) => ({
		q: typeof search.q === 'string' ? search.q : '',
		visibility:
			search.visibility === 'private' || search.visibility === 'public'
				? search.visibility
				: 'all',
		sort:
			search.sort === 'name' || search.sort === 'created'
				? search.sort
				: 'updated',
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
				sort: 'updated',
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

function Page() {
	const { actorKey, pageQueryInput, pageLocation } = Route.useRouteContext()
	const { data } = usePageQuery(pageQuery(actorKey, pageQueryInput))
	const { orgSlug } = Route.useParams()
	const { q, visibility, sort, view: urlView } = Route.useSearch()
	const navigate = Route.useNavigate()
	const view = urlView ?? 'cards'
	useExternalInstanceSync(() => {
		if (urlView) return
		let preferred: 'icons' | 'cards' | 'list' = 'cards'
		try {
			const saved = localStorage.getItem('kody.apps.view')
			if (saved === 'icons' || saved === 'list' || saved === 'cards')
				preferred = saved
		} catch {
			// Storage can be unavailable in private browsing or restricted contexts.
		}
		// Runs as the page arrives, so it must not cancel that arrival's
		// scroll to the top.
		void navigate({
			search: (previous) => ({ ...previous, view: preferred }),
			replace: true,
		})
	}, [navigate, urlView])
	const apps = filterWorkspaceApps(data.apps, { query: q, visibility, sort })
	return (
		<AccountManagementShell layout="list" currentHref={pageLocation.href}>
			<AccountPageHeader
				entity="apps"
				title="Apps"
				currentHref={pageLocation.href}
			/>
			{data.apps.length > 0 && (
				<div {...css(toolbarCss)}>
					<label {...searchLabelProps}>
						<span>Search apps</span>
						<Input
							type="search"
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
					</label>
					<label {...css(controlLabelCss)}>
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
					<label {...css(controlLabelCss)}>
						Sort by
						<Select
							value={sort}
							onChange={(event) => {
								const sort = event.target.value as
									| 'name'
									| 'created'
									| 'updated'
								void navigate({
									search: (previous) => ({ ...previous, sort }),
									resetScroll: false,
								})
							}}
						>
							<option value="updated">Recently updated</option>
							<option value="created">Recently created</option>
							<option value="name">Name</option>
						</Select>
					</label>
					<fieldset {...css(viewCss)}>
						<legend>View</legend>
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
			)}
			{data.apps.length === 0 ? (
				<WorkspaceAppsEmptyState orgSlug={orgSlug} />
			) : apps.length === 0 ? (
				<p data-testid="workspace-apps-filtered-empty">
					No apps match your search or filters.
				</p>
			) : (
				<ul
					{...css(
						view === 'list'
							? listCss
							: view === 'icons'
								? iconGridCss
								: gridCss,
					)}
					data-testid="workspace-apps"
				>
					{apps.map((app) =>
						view === 'icons' ? (
							<li key={app.kodyId} {...css(iconTileCss)}>
								{app.appHref ? (
									<a href={app.appHref} className={iconTileLinkClass}>
										<IdentityIconMark
											name={app.name}
											iconUrl={app.iconUrl}
											size="app"
										/>
										<span>{app.name}</span>
									</a>
								) : app.canOpenDetail !== false ? (
									<SiteLink
										href={routes.communityPackage.href({
											username: data.username,
											kodyId: app.kodyId,
										})}
										className={iconTileLinkClass}
									>
										<IdentityIconMark
											name={app.name}
											iconUrl={app.iconUrl}
											size="app"
										/>
										<span>{app.name}</span>
									</SiteLink>
								) : (
									<div className={iconTileLinkClass}>
										<IdentityIconMark
											name={app.name}
											iconUrl={app.iconUrl}
											size="app"
										/>
										<span>{app.name}</span>
									</div>
								)}
							</li>
						) : (
							<li
								key={app.kodyId}
								{...css(cardCss, view === 'list' && listCardCss)}
							>
								<div {...css(artCss, view !== 'cards' && compactArtCss)}>
									<IdentityIconMark
										name={app.name}
										iconUrl={app.iconUrl}
										size="detail"
									/>
								</div>
								<div {...css(bodyCss, view === 'list' && listBodyCss)}>
									<h2 {...css(titleCss)}>{app.name}</h2>
									{app.description && (
										<p {...css(descriptionCss)}>{app.description}</p>
									)}
									<div className={linksClass}>
										{app.appHref && (
											<Button
												href={app.appHref}
												variant="primary"
												reloadDocument
											>
												Open app
											</Button>
										)}
										{app.canOpenDetail !== false && (
											<Button
												variant="secondary"
												href={routes.communityPackage.href({
													username: data.username,
													kodyId: app.kodyId,
												})}
											>
												Package
											</Button>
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
const gridCss = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))',
	'--gap': spacing.lg,
	'--list-style': 'none',
	'--padding': 0,
	'--margin': 0,
} as const
const cardCss = {
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '12px',
	'--overflow': 'hidden',
	'--display': 'flex',
	'--flex-direction': 'column',
} as const
const artCss = {
	'--aspect-ratio': '16 / 9',
	'--display': 'grid',
	'--place-items': 'center',
	'--background': colors.primarySoftest,
} as const
const bodyCss = {
	'--padding': spacing.lg,
	'--display': 'flex',
	'--flex-direction': 'column',
	'--flex': 1,
	'--gap': spacing.md,
} as const
const titleCss = { '--margin': 0, '--font-size': '20px' } as const
const descriptionCss = { '--margin': 0, '--line-height': 1.5 } as const
const [linksClass] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_lg)',
	'--margin-top': 'auto',
	'--padding-top': 'var(--space_sm)',
})()

const toolbarCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'end',
	'--gap': spacing.md,
	'--margin-bottom': spacing.lg,
} as const
const controlLabelCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--font-size': '13px',
	'--font-weight': 600,
} as const
const searchLabelProps = css(controlLabelCss, { '--flex': '1 1 220px' })
const viewCss = {
	'--display': 'flex',
	'--gap': spacing.xs,
	'--border': '0',
	'--margin': 0,
	'--padding': 0,
	'--{&_legend}_font-size': '13px',
	'--{&_legend}_font-weight': 600,
	'--{&_legend}_padding': 0,
	'--{&_legend}_margin-bottom': spacing.sm,
} as const
const listCss = css(gridCss, {
	'--grid-template-columns': '1fr',
	'--gap': spacing.sm,
}).style
const iconGridCss = css(gridCss, {
	'--grid-template-columns': 'repeat(auto-fill, minmax(min(100%, 180px), 1fr))',
	'--gap': spacing.md,
}).style
const listCardCss = {
	'--flex-direction': 'row',
	'--align-items': 'center',
} as const
const compactArtCss = {
	'--aspect-ratio': 'auto',
	'--padding': spacing.md,
} as const
const listBodyCss = {
	'--flex-direction': 'row',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--padding': spacing.md,
	'--{&>p}_flex': '1 1 220px',
} as const
const iconTileCss = { '--list-style': 'none' } as const
const [iconTileLinkClass] = css.compose({
	'--display': 'flex',
	'--flex-direction': 'column',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_md)',
	'--color': 'var(--color_text)',
	'--text-align': 'center',
	'--text-decoration': 'none',
	'--font-size': '14px',
	'--font-weight': 600,
	'--overflow-wrap': 'anywhere',
	'--border-radius': '12px',
	'--hover_background': 'var(--color_primary-softest)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
})()
