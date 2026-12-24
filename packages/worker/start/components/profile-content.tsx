/** @jsxImportSource @emotion/react */
import { useState, type FormEvent, type ReactNode } from 'react'
import { useQueries } from '@tanstack/react-query'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import { loadOrgRepositoryCounts } from '#start/server/org-management'
import { writeClipboardText } from '#client/clipboard.ts'
import { toast } from '#client/toast.ts'
import { createPageQuery } from '../page-query.ts'
import { stackCss } from './layout.tsx'
import { Badge } from './badge.tsx'
import { Button } from './button.tsx'
import { Select } from './input.tsx'
import { TextLink } from './text-link.tsx'
import type { ContextAction } from './context-menu-surface.tsx'
import {
	RecordTable,
	type RecordTableColumn,
	type RecordTableRow,
} from '../pages/record-table.tsx'
/** @jsxRuntime automatic */
import type { CSSObject } from '@emotion/react'

import {
	communityActivityVerb,
	formatCommunityActivityDate,
} from '#universal/community-activity-display.ts'
import { formatCommunityPublishedDate } from '#universal/community-display.ts'
import { IdentityIconMark } from './identity-icon-mark.tsx'
import type {
	ProfilePackageAppFilter,
	ProfilePackageFilters,
	ProfilePackageHiddenFilter,
	ProfilePackageListingFilter,
	ProfilePackagePresenceFilter,
	ProfilePackageSort,
	ProfilePackageSortDirection,
	ProfilePackageVisibilityFilter,
	PublicCommunityActivityItem,
	PublicCommunityProfile,
	PublicProfilePackageItem,
} from '#universal/community-public-types.ts'
import { getCommunityListingHref } from '#universal/community-links.ts'
import { renderIcon, type IconName } from './icon.tsx'
import {
	buildProfileHref,
	defaultProfilePackageSortDirection,
	filterProfilePackages,
	profilePackageFiltersAreActive,
	profilePackageSortIsActive,
} from '#universal/profile-search.ts'
import { routes } from '#universal/routes.ts'
import { UserAvatar } from './user-avatar.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'

export type ProfileContentProps = {
	basePath?: string
	profile: PublicCommunityProfile
	packages: Array<PublicProfilePackageItem>
	activity: Array<PublicCommunityActivityItem> | null
	query: string | null
	visibility?: ProfilePackageVisibilityFilter
	listing?: ProfilePackageListingFilter
	hidden?: ProfilePackageHiddenFilter
	app?: ProfilePackageAppFilter
	package?: ProfilePackagePresenceFilter
	sort?: ProfilePackageSort
	dir?: ProfilePackageSortDirection
	isSelf: boolean
	/** Server already applied `q` (capped inventory). Do not AND-filter again. */
	queryAppliedByLoader?: boolean
	repositoryCounts?: { orgSlug: string; actorKey: string | null }
	openMergeRequestCounts?: ReadonlyMap<string, number>
	/**
	 * The toolbar's search box. The page supplies it because live search
	 * navigates; without one the toolbar has filters only.
	 */
	search?: ReactNode
	/**
	 * Client navigation for filter and sort changes. Without it (before
	 * hydration, or with scripts off) the toolbar is a plain GET form.
	 */
	onNavigate?: (href: string) => void
}

type ProfileFilterChoice<Filter extends string> = {
	value: Filter
	label: string
}

/**
 * One compact select per filter axis. Each is a named field of the toolbar's
 * GET form, so a change submits every other axis and the search with it and
 * narrowing one never resets another. With scripts on, a change navigates at
 * once. The first option names the axis, because the selects have no visible
 * label.
 */
function ProfileFilterSelect<Filter extends string>(props: {
	name: string
	ariaLabel: string
	testId: string
	selected: Filter
	choices: Array<ProfileFilterChoice<Filter>>
	onChange?: (value: Filter) => void
}) {
	return (
		<Select
			size="sm"
			name={props.name}
			aria-label={props.ariaLabel}
			data-testid={props.testId}
			data-active={
				props.selected === props.choices[0]?.value ? undefined : 'true'
			}
			value={props.onChange ? props.selected : undefined}
			defaultValue={props.onChange ? undefined : props.selected}
			onChange={
				props.onChange
					? (event) => props.onChange?.(event.currentTarget.value as Filter)
					: undefined
			}
			css={filterSelectCss}
		>
			{props.choices.map((choice) => (
				<option key={choice.value} value={choice.value}>
					{choice.label}
				</option>
			))}
		</Select>
	)
}

/**
 * The filter row under the toolbar. Guests only get listing, package, app,
 * and sort; visibility, hidden, and "needs republish" describe owner-only
 * inventory the client ignores for them anyway.
 */
function ProfilePackageFilterRow(input: {
	basePath?: string
	username: string
	filters: ProfilePackageFilters
	isSelf: boolean
	open: boolean
	onNavigate?: (href: string) => void
}) {
	const { username, filters, isSelf, basePath, onNavigate } = input
	const go = onNavigate
		? (next: Partial<ProfilePackageFilters>) =>
				onNavigate(
					buildProfileHref({ basePath, username, ...filters, ...next }),
				)
		: undefined
	const listingChoices: Array<
		ProfileFilterChoice<ProfilePackageListingFilter>
	> = [
		{ value: 'all', label: 'Any listing' },
		{ value: 'published', label: 'Published' },
		{ value: 'unpublished', label: 'Not published' },
	]
	if (isSelf) {
		listingChoices.push({ value: 'ahead', label: 'Needs republish' })
	}
	return (
		<div
			data-testid="profile-package-filters"
			data-profile-filter-row=""
			data-open={input.open ? 'true' : undefined}
			css={filterRowCss}
		>
			{isSelf ? (
				<ProfileFilterSelect<ProfilePackageVisibilityFilter>
					name="visibility"
					ariaLabel="Filter repositories by visibility"
					testId="profile-package-filter-visibility"
					selected={filters.visibility}
					choices={[
						{ value: 'all', label: 'Any visibility' },
						{ value: 'public', label: 'Public' },
						{ value: 'private', label: 'Private' },
					]}
					onChange={go && ((visibility) => go({ visibility }))}
				/>
			) : null}
			<ProfileFilterSelect<ProfilePackagePresenceFilter>
				name="package"
				ariaLabel="Filter repositories by whether they have a package"
				testId="profile-package-filter-package"
				selected={filters.package}
				choices={[
					{ value: 'all', label: 'Any kind' },
					{ value: 'yes', label: 'Packages' },
					{ value: 'no', label: 'Plain repositories' },
				]}
				onChange={go && ((packagePresence) => go({ package: packagePresence }))}
			/>
			<ProfileFilterSelect<ProfilePackageListingFilter>
				name="listing"
				ariaLabel="Filter repositories by whether they are published to Community"
				testId="profile-package-filter-listing"
				selected={filters.listing}
				choices={listingChoices}
				onChange={go && ((listing) => go({ listing }))}
			/>
			<ProfileFilterSelect<ProfilePackageAppFilter>
				name="app"
				ariaLabel="Filter repositories by whether they have an app"
				testId="profile-package-filter-app"
				selected={filters.app}
				choices={[
					{ value: 'all', label: 'Any app' },
					{ value: 'yes', label: 'Has app' },
					{ value: 'no', label: 'No app' },
				]}
				onChange={go && ((app) => go({ app }))}
			/>
			{isSelf ? (
				<ProfileFilterSelect<ProfilePackageHiddenFilter>
					name="hidden"
					ariaLabel="Filter repositories by hidden state"
					testId="profile-package-filter-hidden"
					selected={filters.hidden}
					choices={[
						{ value: 'all', label: 'Shown or hidden' },
						{ value: 'yes', label: 'Hidden' },
						{ value: 'no', label: 'Shown' },
					]}
					onChange={go && ((hidden) => go({ hidden }))}
				/>
			) : null}
			<ProfileFilterSelect<ProfilePackageSort>
				name="sort"
				ariaLabel="Sort repositories"
				testId="profile-package-sort"
				selected={filters.sort}
				choices={[
					{ value: 'updated', label: 'Sort by updated' },
					{ value: 'created', label: 'Sort by created' },
					{ value: 'name', label: 'Sort by name' },
				]}
				onChange={
					go &&
					((sort) =>
						go({ sort, dir: defaultProfilePackageSortDirection(sort) }))
				}
			/>
			<ProfileFilterSelect<ProfilePackageSortDirection>
				name="dir"
				ariaLabel="Sort direction"
				testId="profile-package-sort-dir"
				selected={filters.dir}
				choices={[
					{ value: 'desc', label: 'Descending' },
					{ value: 'asc', label: 'Ascending' },
				]}
				onChange={go && ((dir) => go({ dir }))}
			/>
		</div>
	)
}

function countNoun(count: number, singular: string, plural: string) {
	return count === 1 ? `1 ${singular}` : `${count} ${plural}`
}

/**
 * What the columns do not already say: the kind, visibility, and published
 * state have their own cells, so only the counts ride along with the name.
 */
function renderProfilePackageSignifiers(pkg: PublicProfilePackageItem) {
	const signifiers: Array<{ name: IconName; title: string; show: boolean }> = [
		{
			name: 'cloud',
			title: countNoun(pkg.webhookCount, 'webhook', 'webhooks'),
			show: pkg.webhookCount > 0,
		},
		{
			name: 'briefcase',
			title: countNoun(pkg.jobCount, 'job', 'jobs'),
			show: pkg.jobCount > 0,
		},
	]
	const shown = signifiers.filter((signifier) => signifier.show)
	if (shown.length === 0) return null
	return (
		<span data-testid="profile-package-signifiers" css={packageSignifiersCss}>
			{shown.map((signifier) => (
				<span
					key={signifier.name}
					title={signifier.title}
					data-signifier={signifier.name}
					css={packageSignifierCss}
				>
					{renderIcon(signifier.name, {
						size: '0.95em',
						title: signifier.title,
					})}
				</span>
			))}
		</span>
	)
}

function renderProfilePackagesEmptyCopy(input: {
	query: string | null
	filtersActive: boolean
	hasLoadedPackages: boolean
	isSelf: boolean
}) {
	if (input.filtersActive && input.hasLoadedPackages) {
		return 'No repositories matched these filters.'
	}
	if (input.query) return 'No repositories matched your search.'
	if (input.filtersActive) return 'No repositories matched these filters.'
	return input.isSelf
		? 'You have no repositories yet.'
		: 'No public repositories to take yet.'
}

function packageKindLabel(pkg: PublicProfilePackageItem) {
	if (!pkg.hasPackage) return 'Repository'
	return pkg.hasApp ? 'Package with app' : 'Package'
}

function packageVisibilityLabel(pkg: PublicProfilePackageItem) {
	const visibility = pkg.isPrivate === true ? 'Private' : 'Public'
	return pkg.hidden === true ? `${visibility}, hidden` : visibility
}

/**
 * A listing's published_at and the owner's saved-package edit time are
 * unrelated timestamps, so they get a column each. Owners see a republish
 * reminder when the listing pin is behind the package published commit, not
 * when `updated_at` lands after `published_at` from the same publish.
 */
function packagePublishedLabel(pkg: PublicProfilePackageItem) {
	if (pkg.communityPublishedAt)
		return formatCommunityPublishedDate(pkg.communityPublishedAt, 'short')
	if (pkg.communityListingId) return 'Published'
	return pkg.hasPackage ? 'Not published' : '—'
}

/** Rows the lazy webhook and job counts are read for (two pages of the table). */
const profilePackageCountWindow = 48
const repositoryCountsQuery = createPageQuery(
	'loadOrgRepositoryCounts',
	loadOrgRepositoryCounts,
)

const sortColumns = ['name', 'updated', 'created'] as const

export function ProfileContent(props: ProfileContentProps) {
	const { profile, packages, activity, query, isSelf, onNavigate } = props
	const filters: ProfilePackageFilters = {
		query: query ?? '',
		visibility: props.visibility ?? 'all',
		listing: props.listing ?? 'all',
		hidden: props.hidden ?? 'all',
		app: props.app ?? 'all',
		package: props.package ?? 'all',
		sort: props.sort ?? 'updated',
		dir: props.dir ?? 'desc',
	}
	const filtersActive = profilePackageFiltersAreActive(filters)
	const toolbarActive = filtersActive || profilePackageSortIsActive(filters)
	const [filtersOpen, setFiltersOpen] = useState(toolbarActive)
	const activeFilterCount =
		[
			filters.visibility,
			filters.listing,
			filters.hidden,
			filters.app,
			filters.package,
		].filter((value) => value !== 'all').length +
		(profilePackageSortIsActive(filters) ? 1 : 0)
	const visiblePackages = filterProfilePackages(packages, {
		...filters,
		query: props.queryAppliedByLoader ? '' : filters.query,
	})
	const scope = props.repositoryCounts
	const countQueries = useQueries({
		queries: scope
			? chunkArray(
					visiblePackages
						.slice(0, profilePackageCountWindow)
						.filter((pkg) => pkg.hasPackage)
						.map((pkg) => pkg.kodyId),
					48,
				).map((packageSlugs) =>
					repositoryCountsQuery(scope.actorKey, {
						slug: scope.orgSlug,
						packageSlugs,
					}),
				)
			: [],
	})
	const counts = new Map(
		countQueries.flatMap(({ data }) =>
			(data ?? []).map((entry) => [entry.kodyId, entry] as const),
		),
	)
	const showToolbar =
		isSelf || packages.length > 0 || Boolean(query) || toolbarActive
	const listPath =
		props.basePath ?? routes.profile.href({ username: profile.username })

	// The profile page gives the list a narrower column beside the identity
	// card, at the larger public type scale: it leaves the Published column to
	// the Columns menu so the description keeps room.
	const inWorkspaceList = Boolean(props.basePath)
	const dateWidth = inWorkspaceList ? '6.75rem' : '8rem'
	const columns: Array<RecordTableColumn> = [
		{ key: 'name', label: 'Name', primary: true, width: '28%' },
		{
			key: 'description',
			label: 'Description',
			sortable: false,
			stacked: 'bare',
		},
		// A phone card shows the next four columns as one line instead.
		{
			key: 'summary',
			label: 'Summary',
			sortable: false,
			searchable: false,
			hideable: false,
			stacked: 'only',
		},
		...(isSelf
			? [
					{
						key: 'visibility',
						label: 'Visibility',
						sortable: false,
						width: '6.5rem',
						stacked: 'hidden' as const,
					},
				]
			: []),
		{
			key: 'kind',
			label: 'Kind',
			sortable: false,
			width: '7.5rem',
			stacked: 'hidden',
		},
		{
			key: 'published',
			label: 'Published',
			sortable: false,
			width: '7.5rem',
			stacked: 'hidden',
		},
		{ key: 'updated', label: 'Updated', width: dateWidth, stacked: 'hidden' },
		{ key: 'created', label: 'Created', width: dateWidth, stacked: 'hidden' },
		{ key: 'tags', label: 'Tags', sortable: false, stacked: 'hidden' },
	]

	const rows: Array<RecordTableRow> = visiblePackages.map((base) => {
		const pkg = { ...base, ...counts.get(base.kodyId) }
		const openMergeRequestCount = pkg.hasPackage
			? (props.openMergeRequestCounts?.get(pkg.kodyId) ?? 0)
			: 0
		const packageHref =
			pkg.canOpenDetail !== false
				? routes.communityPackage.href({
						username: profile.username,
						kodyId: pkg.communityListingKodyId ?? pkg.kodyId,
					})
				: undefined
		const listingHref = pkg.communityListingId
			? getCommunityListingHref({
					listingId: pkg.communityListingId,
					ownerUsername: profile.username,
					kodyId: pkg.communityListingKodyId,
				})
			: null
		const published = packagePublishedLabel(pkg)
		const signifiers = renderProfilePackageSignifiers(pkg)
		return {
			id: pkg.kodyId,
			href: packageHref,
			values: {
				name: pkg.name,
				description: pkg.description,
				visibility: packageVisibilityLabel(pkg),
				kind: packageKindLabel(pkg),
				published: pkg.communityPublishedAt ?? '',
				updated: pkg.updatedAt,
				created: pkg.createdAt,
				tags: pkg.tags.join(', '),
			},
			cells: {
				name: (
					<span css={nameCellCss} title={pkg.name}>
						<IdentityIconMark
							name={pkg.name}
							iconUrl={pkg.iconUrl}
							size="rail"
							testId="profile-package-icon"
						/>
						{/* One line: a break after the scope would double the row. */}
						<span css={nameTextCss}>{pkg.name}</span>
					</span>
				),
				description: pkg.description ? (
					<span css={clampCss} title={pkg.description}>
						{pkg.description}
					</span>
				) : (
					<span css={emptyDescriptionCss}>—</span>
				),
				summary: (
					<span css={summaryCellCss}>
						{isSelf ? <span>{packageVisibilityLabel(pkg)}</span> : null}
						<span>{packageKindLabel(pkg)}</span>
						{isSelf && pkg.needsRepublish ? (
							<Badge tone="warning">Needs republish</Badge>
						) : pkg.communityListingId ? (
							<span>Published</span>
						) : null}
						<span>
							Updated {formatCommunityPublishedDate(pkg.updatedAt, 'short')}
						</span>
					</span>
				),
				visibility: (
					<span css={iconCellCss}>
						{renderIcon(pkg.isPrivate === true ? 'lock' : 'globe', {
							size: '0.95em',
						})}
						{packageVisibilityLabel(pkg)}
					</span>
				),
				kind: (
					<span css={iconCellCss}>
						{renderIcon(pkg.hasPackage ? 'box' : 'folder', {
							size: '0.95em',
						})}
						{packageKindLabel(pkg)}
					</span>
				),
				published:
					isSelf && pkg.needsRepublish ? (
						<span
							title={`${published}. The listing is behind the latest published commit.`}
						>
							<Badge tone="warning">Needs republish</Badge>
						</span>
					) : listingHref ? (
						<TextLink
							tone="muted"
							href={listingHref}
							title="Open the Community listing"
							css={stampCss}
						>
							{published}
						</TextLink>
					) : (
						<span css={mutedCellCss}>{published}</span>
					),
				updated: (
					<span css={stampCss}>
						{formatCommunityPublishedDate(pkg.updatedAt, 'short')}
					</span>
				),
				created: (
					<span css={stampCss}>
						{formatCommunityPublishedDate(pkg.createdAt, 'short')}
					</span>
				),
				tags: pkg.tags.length > 0 ? pkg.tags.join(', ') : '—',
			},
			primaryAccessory:
				signifiers || openMergeRequestCount > 0 ? (
					<>
						{signifiers}
						{openMergeRequestCount > 0 ? (
							<Badge
								tone="accent"
								title={countNoun(
									openMergeRequestCount,
									'open merge request',
									'open merge requests',
								)}
							>
								{/* Short beside the name; the full words stay for readers. */}
								{openMergeRequestCount} open
								<span css={visuallyHiddenCss}>
									{openMergeRequestCount === 1
										? ' merge request'
										: ' merge requests'}
								</span>
							</Badge>
						) : null}
					</>
				) : undefined,
		}
	})

	function rowActions(row: RecordTableRow): Array<ContextAction> {
		const pkg = visiblePackages.find((item) => item.kodyId === row.id)
		if (!pkg) return []
		return [
			{
				id: 'copy-name',
				label: 'Copy name',
				run: async () => {
					try {
						await writeClipboardText(pkg.name)
						toast.success('Name copied.')
					} catch {
						toast.error('Could not copy the name.')
					}
				},
			},
		]
	}

	function submitToolbar(event: FormEvent<HTMLFormElement>) {
		if (!onNavigate) return
		event.preventDefault()
		const search = new URLSearchParams()
		for (const [key, value] of new FormData(event.currentTarget))
			if (typeof value === 'string') search.append(key, value)
		onNavigate(
			buildProfileHref({
				basePath: props.basePath,
				username: profile.username,
				...filters,
				query: search.get('q') ?? filters.query,
			}),
		)
	}

	return (
		<div data-testid="profile-frame" css={profileFrameCss}>
			<section css={sectionCss} data-testid="profile-packages">
				<RecordTable
					mode="none"
					ariaLabel="Repositories"
					scrollHeight="none"
					stackWhenNarrow
					columns={columns}
					rows={rows}
					rowActions={rowActions}
					dataControls={{
						visibilityKey: inWorkspaceList
							? 'repositories'
							: isSelf
								? 'profile-repositories-own'
								: 'profile-repositories',
						defaultHidden: inWorkspaceList
							? ['created', 'tags']
							: ['published', 'created', 'tags'],
						// The URL owns the order, so a shared link sorts the same way
						// and the list works as plain GET links without scripts.
						state: {
							sorting: [{ id: filters.sort, desc: filters.dir === 'desc' }],
						},
						onStateChange: (patch) => {
							if (!patch.sorting || !onNavigate) return
							const next = patch.sorting[0]
							const sort = sortColumns.find((id) => id === next?.id)
							onNavigate(
								buildProfileHref({
									basePath: props.basePath,
									username: profile.username,
									...filters,
									sort: sort ?? 'updated',
									dir: sort
										? next?.desc
											? 'desc'
											: 'asc'
										: defaultProfilePackageSortDirection('updated'),
								}),
							)
						},
					}}
					countLabel={`${visiblePackages.length} of ${packages.length}`}
					collectionEmpty={
						packages.length === 0 && !query && !toolbarActive && !isSelf
					}
					emptyContent={
						visiblePackages.length === 0 ? (
							<p css={emptyCss} data-testid="profile-packages-empty">
								{renderProfilePackagesEmptyCopy({
									query,
									filtersActive,
									hasLoadedPackages: packages.length > 0,
									isSelf,
								})}
							</p>
						) : undefined
					}
					toolbar={
						showToolbar ? (
							<form
								method="get"
								action={listPath}
								role="search"
								onSubmit={submitToolbar}
								css={toolbarFormCss}
							>
								{props.search}
								<Button
									type="button"
									variant="secondary"
									size="sm"
									aria-expanded={filtersOpen}
									data-testid="profile-package-filters-toggle"
									onClick={() => setFiltersOpen(!filtersOpen)}
								>
									{renderIcon('filter')} Filters
									{activeFilterCount ? ` (${activeFilterCount})` : ''}
								</Button>
								{toolbarActive ? (
									<Button
										variant="ghost"
										size="sm"
										href={buildProfileHref({
											basePath: props.basePath,
											username: profile.username,
											query: filters.query,
										})}
										rel="nofollow"
										resetScroll={false}
									>
										Clear all
									</Button>
								) : null}
								{/* Scripts off: the row is always open and the form needs a
								    button. With scripts, typing and choosing apply at once. */}
								<noscript>
									<style>{noscriptFilterCss}</style>
									<Button type="submit" variant="secondary" size="sm">
										Apply
									</Button>
								</noscript>
								<ProfilePackageFilterRow
									username={profile.username}
									basePath={props.basePath}
									filters={filters}
									isSelf={isSelf}
									open={filtersOpen}
									onNavigate={onNavigate}
								/>
							</form>
						) : undefined
					}
				/>
			</section>

			{activity !== null ? (
				<section css={activitySectionCss} data-testid="profile-activity">
					<h2 css={sectionTitleCss}>Recent activity</h2>
					<p css={mutedCss} data-testid="profile-activity-hint">
						Community publishes and forks. Editing a repository without
						republishing it does not appear here.
					</p>
					{activity.length === 0 ? (
						<p css={descriptionCss}>No public activity yet.</p>
					) : (
						<ul css={activityListCss}>
							{activity.map((item) => (
								<li
									key={`${item.type}:${item.listingId}:${item.createdAt}`}
									css={activityItemCss}
								>
									<span css={activityActorCss}>
										<UserAvatar
											displayName={item.actorDisplayName}
											avatarUrl={item.actorAvatarUrl}
											size={32}
										/>
										<span>
											{communityActivityVerb(item.type)}{' '}
											<TextLink
												tone="muted"
												href={getCommunityListingHref({
													listingId: item.listingId,
													listingName: item.listingName,
													kodyId: item.listingKodyId,
												})}
											>
												{item.listingName}
											</TextLink>
										</span>
									</span>
									<time
										dateTime={item.createdAt}
										css={mutedCss}
										title={item.createdAt}
									>
										{formatCommunityActivityDate(item.createdAt)}
									</time>
								</li>
							))}
						</ul>
					)}
				</section>
			) : null}
		</div>
	)
}

const noscriptFilterCss =
	'[data-profile-filter-row]{display:flex !important}[data-testid="profile-package-filters-toggle"]{display:none !important}'

const activityActorCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.sm,
} satisfies CSSObject

const sectionCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.md,
} satisfies CSSObject

/* The form adds no box: its controls are the toolbar's own flex items. */
const toolbarFormCss = {
	display: 'contents',
} satisfies CSSObject

const filterRowCss = {
	display: 'none',
	order: 1,
	flexBasis: '100%',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
	'&[data-open]': { display: 'flex' },
} satisfies CSSObject

const filterSelectCss = {
	width: 'auto',
	flex: 'none',
	'&[data-active]': {
		borderColor: colors.primary,
		color: colors.primaryText,
	},
	'@container (max-width: 620px)': { flex: '1 1 9rem' },
} satisfies CSSObject

const profileFrameCss = stackCss('xl')

const activitySectionCss = sectionCss

const emptyCss = {
	margin: 0,
	padding: spacing.lg,
	color: colors.textMuted,
	textWrap: 'pretty' as const,
} satisfies CSSObject

const sectionTitleCss = {
	margin: 0,
	fontSize: typography.fontSize.lg,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
} satisfies CSSObject

const nameCellCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	minWidth: 0,
} satisfies CSSObject

const nameTextCss = {
	minWidth: 0,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
	fontWeight: typography.fontWeight.semibold,
} satisfies CSSObject

const clampCss = {
	display: 'block',
	minWidth: 0,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
	color: colors.textMuted,
} satisfies CSSObject

/* A dash holds the column in the table; a phone card just skips the line. */
const emptyDescriptionCss = {
	color: colors.textMuted,
	'@container (max-width: 620px)': { display: 'none' },
} satisfies CSSObject

const mutedCellCss = {
	color: colors.textMuted,
} satisfies CSSObject

const iconCellCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.xs,
	whiteSpace: 'nowrap' as const,
	color: colors.textMuted,
} satisfies CSSObject

/* The phone card's one meta line: values separated by middle dots. */
const summaryCellCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	columnGap: spacing.sm,
	color: colors.textMuted,
	'& > * + *::before': {
		content: '"·"',
		marginRight: spacing.sm,
	},
} satisfies CSSObject

const stampCss = {
	whiteSpace: 'nowrap' as const,
	fontVariantNumeric: 'tabular-nums',
	color: colors.textMuted,
} satisfies CSSObject

const packageSignifiersCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.xs,
	flex: 'none',
	color: colors.textMuted,
} satisfies CSSObject

const packageSignifierCss = {
	display: 'inline-flex',
	alignItems: 'center',
	lineHeight: 0,
} satisfies CSSObject

const activityListCss = {
	display: 'grid',
	gap: spacing.sm,
	margin: 0,
	padding: 0,
	listStyle: 'none',
} satisfies CSSObject

const activityItemCss = {
	display: 'flex',
	justifyContent: 'space-between',
	gap: spacing.md,
	flexWrap: 'wrap' as const,
	fontSize: typography.fontSize.sm,
	color: colors.text,
} satisfies CSSObject

const mutedCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
} satisfies CSSObject
