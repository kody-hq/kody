import { controlCorners } from './control-corners.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { SiteLink } from './site-link.tsx'

import type { CSSProperties } from 'react'
import type { PublicCommunityListing } from '#universal/community-public-types.ts'
import {
	communityPackageCategoryCopy,
	countCommunityListingsByCategory,
	visibleCommunityBrowseCategories,
	type CommunityCategoryCounts,
	type CommunityListingCategory,
} from '#universal/community-categories.ts'
import {
	formatCommunityAdaptationEffort,
	formatCommunityPublishedDate,
} from '#universal/community-display.ts'
import { renderCommunityEmptyState } from './community-empty-state.tsx'
import { CommunityListingIcon } from './community-listing-icon.tsx'
import {
	FORKED_COPY_TOOLTIP,
	FORK_OUTDATED_COPY_TOOLTIP,
	renderCopyPromptPill,
	renderForkAheadPill,
} from './fork-outdated-copy-button.tsx'
import { getCommunityListingHref } from '#universal/community-links.ts'
import { renderCommunityListingName } from './community-listing-name.tsx'
import { Badge, getBadgeCss } from './badge.tsx'
import {
	buildCommunityIndexHref,
	defaultCommunityListingSort,
	type CommunityListingSort,
} from '#universal/community-search.ts'
import type { CommunityIndexGroup } from '#universal/loader-data.ts'
import { colors, transitions } from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'

/**
 * Server-rendered community listings (the `community-listings` frame),
 * restyled to the redesign prototype's `.pkg-grid` / `.pkg-card` grammar
 * (`landing/community.html`). This HTML is injected by the frame mechanism —
 * no client component hydrates here, so the card entrance is a pure CSS
 * animation (gated on `html.js` + reduced-motion) that replays whenever the
 * frame loads or reloads, with a per-card stagger set inline by the server.
 */

export type CommunityListingsContentProps = {
	listings: Array<PublicCommunityListing>
	groups?: Array<CommunityIndexGroup> | null
	categoryCounts?: CommunityCategoryCounts | null
	query: string | null
	sort?: CommunityListingSort
	category?: CommunityListingCategory | null
	/** Org whose installs the badges show; links keep it as `?org=`. */
	installOrg?: string | null
	createPromptOrg?: string | null
}

function formatCount(count: number, noun: string) {
	return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function communitySortHint(sort: CommunityListingSort) {
	switch (sort) {
		case 'newest':
			return 'Newest first: last published, including updates.'
		case 'best':
			return 'Best first: ratings, then recency.'
		default: {
			const exhaustive: never = sort
			throw new Error(`Unhandled community listing sort: ${String(exhaustive)}`)
		}
	}
}

function renderCommunityBrowseToolbar(input: {
	query: string | null
	sort: CommunityListingSort
	category: CommunityListingCategory | null
	visibleCategories: Array<CommunityListingCategory>
	showCategoryNav: boolean
	showSort: boolean
	installOrg: string | null
}) {
	if (!input.showCategoryNav && !input.showSort) return null
	return (
		<div className={browseToolbarClass}>
			{input.showCategoryNav ? (
				<nav
					aria-label="Filter public packages by category"
					data-testid="community-listings-categories"
					className={categoryNavClass}
				>
					<SiteLink
						href={buildCommunityIndexHref({
							installOrg: input.installOrg,
							query: input.query,
							sort: input.sort,
						})}
						aria-current={input.category == null ? 'page' : undefined}
						{...css(sortLinkCss)}
					>
						All
					</SiteLink>
					{input.visibleCategories.map((category) => (
						<SiteLink
							key={category}
							href={buildCommunityIndexHref({
								installOrg: input.installOrg,
								query: input.query,
								sort: input.sort,
								category,
							})}
							aria-current={input.category === category ? 'page' : undefined}
							title={communityPackageCategoryCopy[category].description}
							{...css(sortLinkCss)}
						>
							{communityPackageCategoryCopy[category].label}
						</SiteLink>
					))}
				</nav>
			) : null}
			{input.showSort ? (
				<nav
					aria-label="Sort public packages"
					data-testid="community-listings-sort"
					className={sortToolbarClass}
				>
					<p className={sortHintClass}>{communitySortHint(input.sort)}</p>
					<div role="group" aria-label="Sort order" {...css(sortGroupCss)}>
						<SiteLink
							href={buildCommunityIndexHref({
								installOrg: input.installOrg,
								query: input.query,
								sort: 'best',
								category: input.category,
							})}
							aria-current={input.sort === 'best' ? 'page' : undefined}
							{...css(sortLinkCss)}
						>
							Best
						</SiteLink>
						<SiteLink
							href={buildCommunityIndexHref({
								installOrg: input.installOrg,
								query: input.query,
								sort: 'newest',
								category: input.category,
							})}
							aria-current={input.sort === 'newest' ? 'page' : undefined}
							title="Last published first, including republished updates"
							{...css(sortLinkCss)}
						>
							Newest
						</SiteLink>
					</div>
				</nav>
			) : null}
		</div>
	)
}

function renderCommunityListingCard(
	listing: PublicCommunityListing,
	index: number,
	options?: { showCategory?: boolean; installOrg?: string | null },
) {
	const href = getCommunityListingHref({
		listingId: listing.id,
		listingName: listing.name,
		kodyId: listing.kodyId,
	})
	return (
		<li
			key={listing.id}
			{...css(listingCardCss, {
				'--reveal-delay': `${Math.min(index, 5) * 60}ms`,
			} as CSSProperties)}
		>
			<div className={listingHeadClass}>
				<CommunityListingIcon listing={listing} size="card" />
				<div className={listingTitleBlockClass}>
					<h2 className={listingNameClass}>
						<SiteLink
							href={
								options?.installOrg
									? `${href}?${new URLSearchParams({ org: options.installOrg })}`
									: href
							}
							className={listingLinkClass}
						>
							{renderCommunityListingName(listing.name)}
						</SiteLink>
					</h2>
					{listing.trusted || listing.viewerInstall ? (
						<span className={listingBadgeGroupClass}>
							{listing.trusted ? (
								<Badge
									tone="accent"
									data-testid={`community-listing-trusted-${listing.id}`}
									title="An admin reviewed this exact version and marked it trusted."
									{...css({ '--cursor': 'help' })}
								>
									Trusted
								</Badge>
							) : null}
							{renderCommunityViewerInstallBadge({ listing })}
						</span>
					) : null}
				</div>
			</div>
			<p
				className={listingDescriptionClass}
				data-testid={`community-listing-description-${listing.id}`}
			>
				{listing.description}
			</p>
			{listing.tags.length > 0 || options?.showCategory ? (
				<ul aria-label="Tags" className={communityTagListClass}>
					{options?.showCategory ? (
						<li
							data-testid={`community-listing-category-${listing.id}`}
							{...css(communityTagPillCss)}
						>
							{communityPackageCategoryCopy[listing.category].label}
						</li>
					) : null}
					{listing.tags.map((tag) => (
						<li key={tag} {...css(communityTagPillCss)}>
							{tag}
						</li>
					))}
				</ul>
			) : null}
			<p className={statsClass}>
				{listing.ratingCount > 0 ? (
					/*
					 * Every other stat in this row says what it is
					 * ("12 forks", "effort …"), but the
					 * rating is a glyph and two bare numbers, which
					 * announced as "black star 4.5 (12)". The glyph is
					 * decorative and the numbers get a spoken label.
					 */
					<span {...css(ratingCss)}>
						<span aria-hidden="true" {...css(ratingStarCss)}>
							★
						</span>
						<span {...css(visuallyHiddenCss)}>
							{listing.averageStars == null
								? `not yet rated, ${formatCount(listing.ratingCount, 'rating')}`
								: `rated ${listing.averageStars.toFixed(1)} out of 5 from ${formatCount(listing.ratingCount, 'rating')}`}
						</span>
						<span aria-hidden="true">
							{' '}
							{listing.averageStars == null
								? '—'
								: listing.averageStars.toFixed(1)}{' '}
							({listing.ratingCount})
						</span>
					</span>
				) : (
					<span>No ratings yet</span>
				)}
				<span data-testid={`community-listing-forks-${listing.id}`}>
					{formatCount(listing.forkCount, 'fork')}
				</span>
				{listing.version ? (
					<span data-testid={`community-listing-version-${listing.id}`}>
						<span {...css(visuallyHiddenCss)}>Version </span>
						{listing.version}
					</span>
				) : null}
				<span
					data-testid={`community-listing-published-${listing.id}`}
					title={`Last published ${formatCommunityPublishedDate(listing.publishedAt)}`}
				>
					<span {...css(visuallyHiddenCss)}>Published </span>
					{formatCommunityPublishedDate(listing.publishedAt)}
				</span>
				{listing.averageAdaptationEffort == null ? null : (
					<span>
						effort{' '}
						{formatCommunityAdaptationEffort(listing.averageAdaptationEffort)}
					</span>
				)}
			</p>
		</li>
	)
}

function renderCommunityListingGrid(
	listings: Array<PublicCommunityListing>,
	options?: { showCategory?: boolean; installOrg?: string | null },
) {
	return (
		<ul className={listingGridClass}>
			{listings.map((listing, index) =>
				renderCommunityListingCard(listing, index, options),
			)}
		</ul>
	)
}

/** Card-only: on the detail page these live in the repository action group. */
function renderCommunityViewerInstallBadge(input: {
	listing: PublicCommunityListing
}) {
	const install = input.listing.viewerInstall
	if (install?.listingAhead && install.listingAheadPrompt) {
		return renderCopyPromptPill({
			label: 'Fork outdated',
			prompt: install.listingAheadPrompt,
			testId: `community-listing-ahead-${input.listing.id}`,
			tooltip: FORK_OUTDATED_COPY_TOOLTIP,
			tone: 'outdated',
			href: install.listingDiffHref,
		})
	}
	if (install?.forkAhead && install.listingDiffHref) {
		return renderForkAheadPill({
			href: install.listingDiffHref,
			testId: `community-listing-fork-ahead-${input.listing.id}`,
		})
	}
	if (install) {
		const testId = `community-listing-viewer-install-${input.listing.id}`
		if (install.status === 'installed') {
			return (
				<Badge tone="accent" data-testid={testId}>
					Installed
				</Badge>
			)
		}
		return renderCopyPromptPill({
			label: 'Forked',
			prompt: install.agentPrompt,
			testId,
			tooltip: FORKED_COPY_TOOLTIP,
			tone: 'badge',
		})
	}
	return null
}

export function CommunityListingsContent(props: CommunityListingsContentProps) {
	const { listings, query } = props
	const sort = props.sort ?? defaultCommunityListingSort
	const category = props.category ?? null
	const groups = props.groups ?? null
	const installOrg = props.installOrg ?? null
	const categoryCounts =
		props.categoryCounts ?? countCommunityListingsByCategory(listings)
	const visibleCategories = visibleCommunityBrowseCategories({
		counts: categoryCounts,
		selected: category,
	})
	const emptyCatalog =
		listings.length === 0 && query == null && category == null
	const showCategoryNav = visibleCategories.length > 0 || category != null
	const showSort = !emptyCatalog

	return (
		<div data-testid="community-listings-frame">
			{renderCommunityBrowseToolbar({
				query,
				sort,
				category,
				visibleCategories,
				showCategoryNav,
				showSort,
				installOrg,
			})}
			{listings.length === 0 ? (
				renderCommunityEmptyState({
					query,
					sort,
					category,
					installOrg,
					createPromptOrg: props.createPromptOrg,
				})
			) : groups != null && groups.length > 0 ? (
				<div
					data-testid="community-listings-overview"
					className={overviewClass}
				>
					{groups.map((group) => {
						const label = communityPackageCategoryCopy[group.category].label
						const hasMore = group.total > group.listings.length
						return (
							<section
								key={group.category}
								aria-labelledby={`community-category-${group.category}`}
								{...css(overviewSectionCss)}
							>
								<header className={overviewHeadClass}>
									<div>
										<h2
											id={`community-category-${group.category}`}
											className={overviewTitleClass}
										>
											{label}
										</h2>
										<p className={overviewHintClass}>
											{communityPackageCategoryCopy[group.category].description}
										</p>
									</div>
									{hasMore ? (
										<SiteLink
											href={buildCommunityIndexHref({
												query,
												sort,
												category: group.category,
												installOrg,
											})}
											className={overviewSeeAllClass}
										>
											See all {label}
										</SiteLink>
									) : null}
								</header>
								{renderCommunityListingGrid(group.listings, { installOrg })}
							</section>
						)
					})}
				</div>
			) : (
				renderCommunityListingGrid(listings, {
					showCategory: query != null,
					installOrg,
				})
			)}
		</div>
	)
}

/* ---------- styles ---------- */

const [browseToolbarClass] = css.compose({
	'--margin':
		'clamp(var(--space_xl), 5vw, calc(var(--space_2xl) + var(--space_sm))) 0 0',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'var(--space_md)',
})()

const [categoryNavClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--{&_a}_display': 'inline-flex',
	'--{&_a}_align-items': 'center',
	'--{&_a}_min-height': '44px',
	'--{&_a}_background-color': 'var(--color_surface)',
	'--{&_a}_border': '1.5px solid var(--color_border)',
	'--{&_a}_border-radius': '0.625rem',
	'--squircle_{&_a}_border-radius': '1.125rem',
	'--squircle_{&_a}_corner-shape': 'squircle',
	'--{&_a}_padding': 'var(--space_xs) var(--space_md)',
})()

const [sortToolbarClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md) var(--space_md)',
	'--flex-wrap': 'wrap',
})()

const [overviewClass] = css.compose({
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'clamp(var(--space_xl), 4vw, var(--space_2xl))',
	'--margin-top': 'var(--space_md)',
})()

const overviewSectionCss = { '--min-width': '0' } satisfies TokenamiProperties

const [overviewHeadClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-end',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md) var(--space_md)',
	'--flex-wrap': 'wrap',
	'--margin-bottom': 'var(--space_md)',
})()

const [overviewTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': '1.15rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.014em',
})()

const [overviewHintClass] = css.compose({
	'--margin': 'var(--space_xs) 0 0',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.88rem',
})()

const [overviewSeeAllClass] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--font-size': '0.9rem',
	'--font-weight': 650,
	'--text-underline-offset': '0.18em',
	'--white-space': 'nowrap',
})()

const [sortHintClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.88rem',
})()

const [, sortGroupCss] = css.compose({
	includes: [controlCorners],
	'--display': 'inline-flex',
	'--align-items': 'stretch',
	'--background-color': 'var(--color_surface)',
	'--border': '1.5px solid var(--color_border)',
	'--padding': 'var(--space_xs)',
})()

const [, sortLinkCss] = css.compose({
	includes: [controlCorners],
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--min-height': '44px',
	'--padding': 'var(--space_xs) var(--space_md)',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.88rem',
	'--font-weight': 650,
	'--line-height': 1.2,
	'--text-decoration': 'none',
	'--transition':
		'background-color 140ms var(--ease_out), color 140ms var(--ease_out)',
	'--hover_color': 'var(--color_text)',
	'--current_background-color': 'var(--color_primary-soft)',
	'--current_color': 'var(--color_primary-text)',
})()

const [listingGridClass] = css.compose({
	'--list-style': 'none',
	'--margin': 'var(--space_md) 0 0',
	'--padding': 0,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fill, minmax(min(19rem, 100%), 1fr))',
	'--gap': 'var(--space_md)',
})()

/* Surface card with green hover border + lift; whole card is the target via
   the stretched name link. Entrance reuses the shared `card-in` keyframes
   from public/styles.css (declared inside the same reduced-motion media
   block), staggered by the inline `--reveal-delay`. */
const listingCardCss = css(getSurfaceCardCss({ interactive: true }), {
	'--position': 'relative',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 3.2,
	'--padding-block': 5.2,
	'--padding-inline': 5.6,
	'--motion_has-js_animation': `card-in 600ms ${transitions.easeOut} var(--reveal-delay, 0ms) backwards`,
}).style

const [listingHeadClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': 'var(--space_sm)',
})()

const [listingTitleBlockClass] = css.compose({
	'--min-width': '0',
	'--flex': 1,
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'var(--space_sm)',
})()

const [listingNameClass] = css.compose({
	'--margin': 0,
	'--font-size': '1.12rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.012em',
	'--line-height': 1.2,
	'--overflow-wrap': 'anywhere',
	'--min-width': '0',
})()

/* The whole card is the target; the link just names it. */
const [listingLinkClass] = css.compose({
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--transition': 'color 140ms var(--ease_out)',
	'--hover_color': 'var(--color_primary-text)',
	'--after_content': '""',
	'--after_position': 'absolute',
	'--after_inset': '0',
})()

const [listingBadgeGroupClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_xs)',
})()

const [listingDescriptionClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.95rem',
	'--line-height': 1.55,
	'--text-wrap': 'balance',
})()

/* Hairline tag chips (`.pkg-tags`), shared with the detail head. */
const [communityTagListClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_xs)',
})()

const communityTagPillCss = getBadgeCss('neutral')

/* Stats sit on the card floor, over a top hairline. */
const [statsClass] = css.compose({
	'--margin': 'auto 0 0',
	'--padding-top': 'var(--space_md)',
	'--border-top': '1px solid var(--color_border)',
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_xs) var(--space_md)',
	'--font-size': '0.88rem',
	'--color': 'var(--color_text-muted)',
	'--{&_span}_white-space': 'nowrap',
})()

const ratingCss = {
	'--color': colors.text,
	'--font-weight': 600,
} satisfies TokenamiProperties

const ratingStarCss = {
	'--color': colors.primaryText,
} satisfies TokenamiProperties
