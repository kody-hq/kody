import { compactCorners } from './control-corners.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import { loadOrgRepositoryCounts } from '#start/server/org-management'
import { createPageQuery } from '../page-query.ts'
import { stackCss } from './layout.tsx'
import { Badge } from './badge.tsx'
import { Button } from './button.tsx'
import { TextLink } from './text-link.tsx'
import { SiteLink } from './site-link.tsx'

import {
	communityActivityVerb,
	formatCommunityActivityDate,
} from '#universal/community-activity-display.ts'
import { formatCommunityPublishedDate } from '#universal/community-display.ts'
import { renderCommunityListingName } from './community-listing-name.tsx'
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
import { spacing } from '#universal/styles/tokens.ts'
import { cardCss, descriptionCss } from '#universal/styles/style-primitives.ts'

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
}

/**
 * Package cards carry two unrelated timestamps: the community listing's
 * published_at and the owner's local saved-package edit time. Only the
 * published date lines up with the activity feed. Owners see a republish
 * reminder when the listing pin is behind the package published commit,
 * not when `updated_at` lands after `published_at` from the same publish.
 */
function renderProfilePackageDates(
	pkg: PublicProfilePackageItem,
	options: { isSelf: boolean },
) {
	if (!pkg.communityPublishedAt) {
		return `Edited ${formatCommunityPublishedDate(pkg.updatedAt)}`
	}
	const published = `Published ${formatCommunityPublishedDate(pkg.communityPublishedAt)}`
	if (!options.isSelf || !pkg.needsRepublish) return published
	return `${published} · edited ${formatCommunityPublishedDate(pkg.updatedAt)}, not republished`
}

type ProfileFilterChoice<Filter extends string> = {
	value: Filter
	label: string
	title?: string
}

function renderProfileFilterNav<Filter extends string>(input: {
	label: string
	ariaLabel: string
	testId: string
	selected: Filter
	choices: Array<ProfileFilterChoice<Filter>>
	hrefFor: (value: Filter) => string
}) {
	return (
		<nav
			aria-label={input.ariaLabel}
			data-testid={input.testId}
			className={filterNavClass}
		>
			<span aria-hidden="true" className={filterNavLabelClass}>
				{input.label}
			</span>
			{input.choices.map((choice) => (
				<SiteLink
					key={choice.value}
					href={input.hrefFor(choice.value)}
					rel="nofollow"
					aria-current={input.selected === choice.value ? 'page' : undefined}
					title={choice.title}
					resetScroll={false}
					{...css(filterLinkCss)}
				>
					{choice.label}
				</SiteLink>
			))}
		</nav>
	)
}

/**
 * GET filter pills above the package list, in the same grammar as the
 * community category chips. Every link carries the other active filters and
 * the search query so narrowing one axis never resets another. Guests only
 * get listing, package, app, and sort; visibility, hidden, and "needs
 * republish" describe owner-only inventory the client ignores for them anyway.
 */
function renderProfilePackageFilters(input: {
	basePath?: string
	username: string
	filters: ProfilePackageFilters
	isSelf: boolean
	filtersActive: boolean
}) {
	const { username, filters, isSelf, basePath } = input
	const listingChoices: Array<
		ProfileFilterChoice<ProfilePackageListingFilter>
	> = [
		{ value: 'all', label: 'All' },
		{ value: 'published', label: 'Published' },
		{ value: 'unpublished', label: 'Not published' },
	]
	if (isSelf) {
		listingChoices.push({
			value: 'ahead',
			label: 'Needs republish',
			title:
				'Published packages whose listing pin is behind the latest published commit',
		})
	}
	return (
		<details
			data-testid="profile-package-filters"
			open={input.filtersActive ? true : undefined}
			{...css(filterDetailsCss)}
		>
			<summary className={filterSummaryClass}>Filters</summary>
			<div className={filterToolbarClass}>
				{isSelf
					? renderProfileFilterNav<ProfilePackageVisibilityFilter>({
							label: 'Visibility',
							ariaLabel: 'Filter repositories by visibility',
							testId: 'profile-package-filter-visibility',
							selected: filters.visibility,
							choices: [
								{ value: 'all', label: 'All' },
								{ value: 'public', label: 'Public' },
								{ value: 'private', label: 'Private' },
							],
							hrefFor: (visibility) =>
								buildProfileHref({
									basePath,
									username,
									...filters,
									visibility,
								}),
						})
					: null}
				{renderProfileFilterNav<ProfilePackageListingFilter>({
					label: 'Listing',
					ariaLabel:
						'Filter repositories by whether they are published to Community',
					testId: 'profile-package-filter-listing',
					selected: filters.listing,
					choices: listingChoices,
					hrefFor: (listing) =>
						buildProfileHref({ basePath, username, ...filters, listing }),
				})}
				{isSelf
					? renderProfileFilterNav<ProfilePackageHiddenFilter>({
							label: 'Hidden',
							ariaLabel: 'Filter repositories by hidden state',
							testId: 'profile-package-filter-hidden',
							selected: filters.hidden,
							choices: [
								{ value: 'all', label: 'All' },
								{ value: 'yes', label: 'Hidden' },
								{ value: 'no', label: 'Visible' },
							],
							hrefFor: (hidden) =>
								buildProfileHref({ basePath, username, ...filters, hidden }),
						})
					: null}
				{renderProfileFilterNav<ProfilePackagePresenceFilter>({
					label: 'Package',
					ariaLabel: 'Filter repositories by whether they have a package',
					testId: 'profile-package-filter-package',
					selected: filters.package,
					choices: [
						{ value: 'all', label: 'All' },
						{ value: 'yes', label: 'Has package' },
						{ value: 'no', label: 'No package' },
					],
					hrefFor: (packagePresence) =>
						buildProfileHref({
							basePath,
							username,
							...filters,
							package: packagePresence,
						}),
				})}
				{renderProfileFilterNav<ProfilePackageAppFilter>({
					label: 'App',
					ariaLabel: 'Filter repositories by whether they have an app',
					testId: 'profile-package-filter-app',
					selected: filters.app,
					choices: [
						{ value: 'all', label: 'All' },
						{ value: 'yes', label: 'Has app' },
						{ value: 'no', label: 'No app' },
					],
					hrefFor: (app) =>
						buildProfileHref({ basePath, username, ...filters, app }),
				})}
				{renderProfileFilterNav<ProfilePackageSort>({
					label: 'Sort',
					ariaLabel: 'Sort repositories',
					testId: 'profile-package-sort',
					selected: filters.sort,
					choices: [
						{ value: 'updated', label: 'Updated' },
						{ value: 'created', label: 'Created' },
						{ value: 'name', label: 'Name' },
					],
					hrefFor: (sort) =>
						buildProfileHref({
							basePath,
							username,
							...filters,
							sort,
							dir: defaultProfilePackageSortDirection(sort),
						}),
				})}
				{renderProfileFilterNav<ProfilePackageSortDirection>({
					label: 'Order',
					ariaLabel: 'Sort direction',
					testId: 'profile-package-sort-dir',
					selected: filters.dir,
					choices: [
						{ value: 'asc', label: 'Ascending' },
						{ value: 'desc', label: 'Descending' },
					],
					hrefFor: (dir) =>
						buildProfileHref({ basePath, username, ...filters, dir }),
				})}
			</div>
		</details>
	)
}

function countNoun(count: number, singular: string, plural: string) {
	return count === 1 ? `1 ${singular}` : `${count} ${plural}`
}

function renderProfilePackageSignifiers(pkg: PublicProfilePackageItem) {
	const hasCommunityListing = pkg.communityListingId != null
	const signifiers: Array<{ name: IconName; title: string; show: boolean }> = [
		{ name: 'box', title: 'Package', show: pkg.hasPackage },
		{ name: 'folder', title: 'Repo', show: !pkg.hasPackage },
		{
			name: 'lock',
			title: 'Private',
			show: pkg.isPrivate === true,
		},
		{
			name: 'eye',
			title: 'Hidden',
			show: pkg.hidden === true,
		},
		{
			name: 'share',
			title: 'Published to community',
			show: hasCommunityListing,
		},
		{
			name: 'inbox',
			title: 'Not published to Community',
			show: pkg.hasPackage && !hasCommunityListing && pkg.isPrivate !== true,
		},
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
		{ name: 'globe', title: 'Has an app', show: pkg.hasApp },
	]
	return (
		<span
			data-testid="profile-package-signifiers"
			className={packageSignifiersClass}
		>
			{signifiers
				.filter((signifier) => signifier.show)
				.map((signifier) => (
					<span
						key={signifier.name}
						title={signifier.title}
						data-signifier={signifier.name}
						className={packageSignifierClass}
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

const profilePackagePageSize = 24
const repositoryCountsQuery = createPageQuery(
	'loadOrgRepositoryCounts',
	loadOrgRepositoryCounts,
)

export function ProfileContent(props: ProfileContentProps) {
	const { profile, packages, activity, query, isSelf } = props
	const [showAllPackages, setShowAllPackages] = useState(false)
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
	const visiblePackages = filterProfilePackages(packages, {
		...filters,
		query: props.queryAppliedByLoader ? '' : filters.query,
	})
	const shownPackages = showAllPackages
		? visiblePackages
		: visiblePackages.slice(0, profilePackagePageSize)
	const scope = props.repositoryCounts
	const countQueries = useQueries({
		queries: scope
			? chunkArray(
					shownPackages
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
	const hiddenPackageCount = visiblePackages.length - shownPackages.length
	const showFilters =
		isSelf || packages.length > 0 || Boolean(query) || toolbarActive

	return (
		<div data-testid="profile-frame" {...css(profileFrameCss)}>
			<section {...css(sectionCss)} data-testid="profile-packages">
				{showFilters
					? renderProfilePackageFilters({
							username: profile.username,
							basePath: props.basePath,
							filters,
							isSelf,
							filtersActive: toolbarActive,
						})
					: null}
				{visiblePackages.length === 0 ? (
					<p className={emptyClass} data-testid="profile-packages-empty">
						{renderProfilePackagesEmptyCopy({
							query,
							filtersActive,
							hasLoadedPackages: packages.length > 0,
							isSelf,
						})}
					</p>
				) : (
					<ul className={packageListClass}>
						{shownPackages.map((pkg) => {
							const openMergeRequestCount = pkg.hasPackage
								? (props.openMergeRequestCounts?.get(pkg.kodyId) ?? 0)
								: 0
							const packageHref =
								pkg.canOpenDetail !== false
									? routes.communityPackage.href({
											username: profile.username,
											kodyId: pkg.communityListingKodyId ?? pkg.kodyId,
										})
									: null
							const listingHref = pkg.communityListingId
								? getCommunityListingHref({
										listingId: pkg.communityListingId,
										ownerUsername: profile.username,
										kodyId: pkg.communityListingKodyId,
									})
								: null
							return (
								<li key={pkg.kodyId} {...packageCardProps}>
									<div className={packageHeadingClass}>
										<IdentityIconMark
											name={pkg.name}
											iconUrl={pkg.iconUrl}
											size="card"
											testId="profile-package-icon"
										/>
										<div className={packageTitleGroupClass}>
											{listingHref ? (
												<SiteLink
													href={listingHref}
													title="fork"
													aria-label="fork"
													className={forkButtonClass}
												>
													{renderIcon('git-fork', { size: '16px' })}
												</SiteLink>
											) : null}
											<h3 className={packageNameClass} title={pkg.name}>
												{packageHref ? (
													<SiteLink
														href={packageHref}
														className={packageNameLinkClass}
													>
														{renderCommunityListingName(pkg.name)}
													</SiteLink>
												) : (
													<span data-testid="profile-package-name-nolink">
														{renderCommunityListingName(pkg.name)}
													</span>
												)}
											</h3>
											{renderProfilePackageSignifiers({
												...pkg,
												...counts.get(pkg.kodyId),
											})}
										</div>
									</div>
									{openMergeRequestCount > 0 ? (
										<div>
											<Badge tone="accent">
												{countNoun(
													openMergeRequestCount,
													'open merge request',
													'open merge requests',
												)}
											</Badge>
										</div>
									) : null}
									{pkg.description ? (
										<p {...css(descriptionCss)}>{pkg.description}</p>
									) : null}
									{pkg.tags.length > 0 ? (
										<ul className={tagListClass}>
											{pkg.tags.map((tag) => (
												<li key={tag} className={tagPillClass}>
													{tag}
												</li>
											))}
										</ul>
									) : null}
									<p className={mutedClass}>
										{renderProfilePackageDates(pkg, { isSelf })}
									</p>
								</li>
							)
						})}
					</ul>
				)}
				{hiddenPackageCount > 0 || showAllPackages ? (
					<div className={packageMoreClass}>
						<p className={mutedClass} data-testid="profile-packages-count">
							Showing {shownPackages.length} of {visiblePackages.length}
						</p>
						{visiblePackages.length > profilePackagePageSize ? (
							<Button
								type="button"
								size="sm"
								variant="secondary"
								aria-expanded={showAllPackages}
								data-testid="profile-packages-show-all"
								onClick={() => setShowAllPackages((value) => !value)}
							>
								{showAllPackages
									? 'Show fewer'
									: `Show all (${visiblePackages.length})`}
							</Button>
						) : null}
					</div>
				) : null}
			</section>

			{activity !== null ? (
				<section {...css(activitySectionCss)} data-testid="profile-activity">
					<h2 className={sectionTitleClass}>Recent activity</h2>
					<p className={mutedClass} data-testid="profile-activity-hint">
						Community publishes and forks. Editing a repository without
						republishing it does not appear here.
					</p>
					{activity.length === 0 ? (
						<p {...css(descriptionCss)}>No public activity yet.</p>
					) : (
						<ul className={activityListClass}>
							{activity.map((item) => (
								<li
									key={`${item.type}:${item.listingId}:${item.createdAt}`}
									className={activityItemClass}
								>
									<span className={activityActorClass}>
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
										className={mutedClass}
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

const [activityActorClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const sectionCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': spacing.md,
} satisfies TokenamiProperties

const filterDetailsCss = { '--margin': 0 } satisfies TokenamiProperties

const [filterSummaryClass] = css.compose({
	'--cursor': 'pointer',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.8rem',
	'--font-weight': 600,
	'--text-transform': 'uppercase',
	'--letter-spacing': '0.04em',
	'--width': 'fit-content',
	'--line-height': '1.75rem',
})()

const [filterToolbarClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--margin-top': 'var(--space_sm)',
})()

/* Same bordered-pill grammar as the community category chips, sized down. */
const [filterNavClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--{&_a}_display': 'inline-flex',
	'--{&_a}_align-items': 'center',
	'--{&_a}_min-height': '1.75rem',
	'--{&_a}_background-color': 'var(--color_surface)',
	'--{&_a}_border': '1px solid var(--color_border)',
	'--{&_a}_border-radius': '0.375rem',
	'--squircle_{&_a}_border-radius': '0.75rem',
	'--squircle_{&_a}_corner-shape': 'squircle',
	'--{&_a}_padding': '0.1rem var(--space_sm)',
})()

const [filterNavLabelClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.7rem',
	'--font-weight': 600,
	'--text-transform': 'uppercase',
	'--letter-spacing': '0.04em',
	'--min-width': '4.5rem',
})()

const [, filterLinkCss] = css.compose({
	includes: [compactCorners],
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--min-height': '1.75rem',
	'--padding': '0.1rem var(--space_sm)',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.75rem',
	'--font-weight': 650,
	'--line-height': 1.2,
	'--text-decoration': 'none',
	'--hover_color': 'var(--color_text)',
	'--current_background-color': 'var(--color_primary-soft)',
	'--current_border-color': 'var(--color_primary-soft)',
	'--current_color': 'var(--color_primary-text)',
})()

const profileFrameCss = stackCss('xl')

const activitySectionCss = sectionCss

const [emptyClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--max-width': '42ch',
	'--text-wrap': 'pretty',
})()

const [sectionTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_lg)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
})()

const [packageListClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': 'var(--space_md)',
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
})()

const packageCardProps = css(cardCss, {
	'--grid-template-columns': 'minmax(0, 1fr)',
})

const [packageHeadingClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--flex-wrap': 'wrap',
})()

const [packageTitleGroupClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--min-width': '0',
	'--flex': '1 1 auto',
})()

const [packageSignifiersClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--flex': 'none',
	'--color': 'var(--color_text-muted)',
})()

const [packageSignifierClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--line-height': 0,
})()

const [packageNameClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
	'--min-width': '0',
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
})()

const [packageMoreClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_sm)',
})()

const [packageNameLinkClass] = css.compose({
	'--color': 'currentColor',
	'--text-decoration': 'none',
	'--hover_color': 'var(--color_primary-text)',
})()

const [forkButtonClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--flex': 'none',
	'--width': '1.75rem',
	'--height': '1.75rem',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'transparent',
	'--color': 'var(--color_text-muted)',
	'--text-decoration': 'none',
	'--transition':
		'color var(--transition_fast), border-color var(--transition_fast), background-color var(--transition_fast)',
	'--fine-pointer_hover_color': 'var(--color_primary-text)',
	'--fine-pointer_hover_border-color': 'var(--color_primary-text)',
	'--fine-pointer_hover_background-color': 'var(--color_primary-softest)',
})()

const [tagListClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_xs)',
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
})()

const [tagPillClass] = css.compose({
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--border-radius': 'var(--radius_full)',
	'--background-color': 'var(--color_primary-softest)',
	'--color': 'var(--color_primary-text)',
	'--font-size': 'var(--size_sm)',
})()

const [activityListClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
})()

const [activityItemClass] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--flex-wrap': 'wrap',
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text)',
})()

const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()
