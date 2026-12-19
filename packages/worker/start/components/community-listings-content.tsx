/** @jsxImportSource @emotion/react */
import { tokenami } from './tokenami.ts'
import { mergeCss } from './merge-css.ts'
import { SiteLink } from './site-link.tsx'
/** @jsxRuntime automatic */
import type { CSSObject } from '@emotion/react'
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
import { colors, transitions, spacing } from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	visuallyHiddenCss,
	getSquircleCss,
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
		<div {...tokenami(browseToolbarCss)}>
			{input.showCategoryNav ? (
				<nav
					aria-label="Filter public packages by category"
					data-testid="community-listings-categories"
					css={categoryNavCss}
				>
					<SiteLink
						href={buildCommunityIndexHref({
							installOrg: input.installOrg,
							query: input.query,
							sort: input.sort,
						})}
						aria-current={input.category == null ? 'page' : undefined}
						css={sortLinkCss}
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
							css={sortLinkCss}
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
					{...tokenami(sortToolbarCss)}
				>
					<p {...tokenami(sortHintCss)}>{communitySortHint(input.sort)}</p>
					<div role="group" aria-label="Sort order" css={sortGroupCss}>
						<SiteLink
							href={buildCommunityIndexHref({
								installOrg: input.installOrg,
								query: input.query,
								sort: 'best',
								category: input.category,
							})}
							aria-current={input.sort === 'best' ? 'page' : undefined}
							css={sortLinkCss}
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
							css={sortLinkCss}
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
			style={
				{ '--reveal-delay': `${Math.min(index, 5) * 60}ms` } as CSSProperties
			}
			css={listingCardCss}
		>
			<div {...tokenami(listingHeadCss)}>
				<CommunityListingIcon listing={listing} size="card" />
				<div {...tokenami(listingTitleBlockCss)}>
					<h2 {...tokenami(listingNameCss)}>
						<SiteLink
							href={
								options?.installOrg
									? `${href}?${new URLSearchParams({ org: options.installOrg })}`
									: href
							}
							{...tokenami(listingLinkCss)}
						>
							{renderCommunityListingName(listing.name)}
						</SiteLink>
					</h2>
					{listing.trusted || listing.viewerInstall ? (
						<span {...tokenami(listingBadgeGroupCss)}>
							{listing.trusted ? (
								<Badge
									tone="accent"
									data-testid={`community-listing-trusted-${listing.id}`}
									title="An admin reviewed this exact version and marked it trusted."
									css={{ cursor: 'help' }}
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
				{...tokenami(listingDescriptionCss)}
				data-testid={`community-listing-description-${listing.id}`}
			>
				{listing.description}
			</p>
			{listing.tags.length > 0 || options?.showCategory ? (
				<ul aria-label="Tags" {...tokenami(communityTagListCss)}>
					{options?.showCategory ? (
						<li
							data-testid={`community-listing-category-${listing.id}`}
							css={communityTagPillCss}
						>
							{communityPackageCategoryCopy[listing.category].label}
						</li>
					) : null}
					{listing.tags.map((tag) => (
						<li key={tag} css={communityTagPillCss}>
							{tag}
						</li>
					))}
				</ul>
			) : null}
			<p {...tokenami(statsCss)}>
				{listing.ratingCount > 0 ? (
					/*
					 * Every other stat in this row says what it is
					 * ("12 forks", "effort …"), but the
					 * rating is a glyph and two bare numbers, which
					 * announced as "black star 4.5 (12)". The glyph is
					 * decorative and the numbers get a spoken label.
					 */
					<span {...tokenami(ratingCss)}>
						<span aria-hidden="true" {...tokenami(ratingStarCss)}>
							★
						</span>
						<span css={visuallyHiddenCss}>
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
						<span css={visuallyHiddenCss}>Version </span>
						{listing.version}
					</span>
				) : null}
				<span
					data-testid={`community-listing-published-${listing.id}`}
					title={`Last published ${formatCommunityPublishedDate(listing.publishedAt)}`}
				>
					<span css={visuallyHiddenCss}>Published </span>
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
		<ul {...tokenami(listingGridCss)}>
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
					{...tokenami(overviewCss)}
				>
					{groups.map((group) => {
						const label = communityPackageCategoryCopy[group.category].label
						const hasMore = group.total > group.listings.length
						return (
							<section
								key={group.category}
								aria-labelledby={`community-category-${group.category}`}
								{...tokenami(overviewSectionCss)}
							>
								<header {...tokenami(overviewHeadCss)}>
									<div>
										<h2
											id={`community-category-${group.category}`}
											{...tokenami(overviewTitleCss)}
										>
											{label}
										</h2>
										<p {...tokenami(overviewHintCss)}>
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
											{...tokenami(overviewSeeAllCss)}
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

const browseToolbarCss = {
	'--margin': `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} + ${spacing.sm})) 0 0`,
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'var(--spacing_md)',
} as const

const categoryNavCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
	'& a': {
		display: 'inline-flex',
		alignItems: 'center',
		minHeight: '44px',
		backgroundColor: colors.surface,
		border: `1.5px solid ${colors.border}`,
		...getSquircleCss('sm'),
		padding: `${spacing.xs} ${spacing.md}`,
	},
} satisfies CSSObject

const sortToolbarCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': `${spacing.md} ${spacing.md}`,
	'--flex-wrap': 'wrap',
} as const

const overviewCss = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--margin-top': 'var(--spacing_md)',
} as const

const overviewSectionCss = {
	'--min-width': '0',
} as const

const overviewHeadCss = {
	'--display': 'flex',
	'--align-items': 'flex-end',
	'--justify-content': 'space-between',
	'--gap': `${spacing.md} ${spacing.md}`,
	'--flex-wrap': 'wrap',
	'--margin-bottom': 'var(--spacing_md)',
} as const

const overviewTitleCss = {
	'--margin': '0',
	'--font-size': '1.15rem',
	'--font-weight': '720',
	'--letter-spacing': '-0.014em',
} as const

const overviewHintCss = {
	'--margin': `${spacing.xs} 0 0`,
	'--color': 'var(--color_textMuted)',
	'--font-size': '0.88rem',
} as const

const overviewSeeAllCss = {
	'--color': 'var(--color_primaryText)',
	'--font-size': '0.9rem',
	'--font-weight': '650',
	'--text-underline-offset': '0.18em',
	'--white-space': 'nowrap',
} as const

const sortHintCss = {
	'--margin': '0',
	'--color': 'var(--color_textMuted)',
	'--font-size': '0.88rem',
} as const

const sortGroupCss = {
	display: 'inline-flex',
	alignItems: 'stretch',
	backgroundColor: colors.surface,
	border: `1.5px solid ${colors.border}`,
	...getSquircleCss('md'),
	padding: spacing.xs,
} satisfies CSSObject

const sortLinkCss = {
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	minHeight: '44px',
	padding: `${spacing.xs} ${spacing.md}`,
	...getSquircleCss('sm'),
	color: colors.textMuted,
	fontSize: '0.88rem',
	fontWeight: 650,
	lineHeight: 1.2,
	textDecoration: 'none',
	transition: `background-color 140ms ${transitions.easeOut}, color 140ms ${transitions.easeOut}`,
	'&:hover': {
		color: colors.text,
	},
	'&[aria-current="page"]': {
		backgroundColor: colors.primarySoft,
		color: colors.primaryText,
	},
} satisfies CSSObject

const listingGridCss = {
	'--list-style': 'none',
	'--margin': `${spacing.md} 0 0`,
	'--padding': '0',
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fill, minmax(min(19rem, 100%), 1fr))',
	'--gap': 'var(--spacing_md)',
} as const

/* Surface card with green hover border + lift; whole card is the target via
   the stretched name link. Entrance reuses the shared `card-in` keyframes
   from public/styles.css (declared inside the same reduced-motion media
   block), staggered by the inline `--reveal-delay`. */
const listingCardCss = mergeCss(getSurfaceCardCss({ interactive: true }), {
	position: 'relative' as const,
	display: 'flex',
	flexDirection: 'column' as const,
	gap: '0.8rem',
	padding: '1.3rem 1.4rem',
	'@media (prefers-reduced-motion: no-preference)': {
		':root.js &': {
			animation: `card-in 600ms ${transitions.easeOut} var(--reveal-delay, 0ms) backwards`,
		},
	},
})

const listingHeadCss = {
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': 'var(--spacing_sm)',
} as const

const listingTitleBlockCss = {
	'--min-width': '0',
	'--flex': '1',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'var(--spacing_sm)',
} as const

const listingNameCss = {
	'--margin': '0',
	'--font-size': '1.12rem',
	'--font-weight': '720',
	'--letter-spacing': '-0.012em',
	'--line-height': '1.2',
	'--overflow-wrap': 'anywhere',
	'--min-width': '0',
} as const

/* The whole card is the target; the link just names it. */
const listingLinkCss = {
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--transition': `color 140ms ${transitions.easeOut}`,
	'--hover_color': 'var(--color_primaryText)',
	'--after_content': '""',
	'--after_position': 'absolute',
	'--after_inset': '0',
} as const

const listingBadgeGroupCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--spacing_xs)',
} as const

const listingDescriptionCss = {
	'--margin': '0',
	'--color': 'var(--color_textMuted)',
	'--font-size': '0.95rem',
	'--line-height': '1.55',
	'--text-wrap': 'balance',
} as const

/* Hairline tag chips (`.pkg-tags`), shared with the detail head. */
const communityTagListCss = {
	'--list-style': 'none',
	'--margin': '0',
	'--padding': '0',
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--spacing_xs)',
} as const

const communityTagPillCss = getBadgeCss('neutral')

/* Stats sit on the card floor, over a top hairline. */
const statsCss = {
	'--margin': 'auto 0 0',
	'--padding-top': 'var(--spacing_md)',
	'--border-top': `1px solid ${colors.border}`,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': `${spacing.xs} ${spacing.md}`,
	'--font-size': '0.88rem',
	'--color': 'var(--color_textMuted)',
	'--span_white-space': 'nowrap',
} as const

const ratingCss = {
	'--color': 'var(--color_text)',
	'--font-weight': '600',
} as const

const ratingStarCss = {
	'--color': 'var(--color_primaryText)',
} as const
