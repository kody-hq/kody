import { css } from '@tokenami/css'
import { Badge } from '../components/badge.tsx'
import type { CSSProperties, ReactNode } from 'react'
import { SiteLink } from './site-link.tsx'
import type { PublicCommunityListing } from '#universal/community-public-types.ts'
import { communityPackageCategoryCopy } from '#universal/community-categories.ts'
import { buildCommunityIndexHref } from '#universal/community-search.ts'
import {
	formatCommunityAdaptationEffort,
	formatCommunityPublishedDate,
	formatCommunityStars,
	shortCommunityCommit,
} from '#universal/community-display.ts'
import type { PackageRepoActions } from '#universal/package-repo-actions.ts'
import {
	fallbackDefaultBranchName,
	getPackageTreeHref,
} from '#universal/package-files.ts'
import { PackageRepoTabPanel, PackageRepoHeader } from './package-repo-nav.tsx'
import { packageForksHref } from '#universal/package-forks.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'

/**
 * Server-rendered package head (the `community-detail` frame): GitHub-style
 * icon + `@owner / name` + visibility + Repo/Files/Settings tabs with the
 * repository action group, then the public catalog extras (status badges,
 * category and topics, facts) when a listing exists.
 */

/** GitHub-rendered agent docs for plain repos (not a /docs catalog guide). */
const plainReposPromoteDocsHref =
	'https://github.com/kody-hq/kody/blob/main/docs/use/repos.md#promote-flow'

export type CommunityDetailContentProps = {
	/** Repo tab body, rendered in the shared package tab panel. */
	children?: ReactNode
	listing: PublicCommunityListing | null
	username: string
	kodyId: string
	description: string
	isPrivate: boolean
	ownerProfilePublic: boolean
	viewerIsOwner: boolean
	viewerCanManage: boolean
	viewerCanManageAccess?: boolean
	viewerCanSeeConnectedPeople?: boolean
	repoActions: PackageRepoActions | null
	treeRef?: string
	/** Defaults to true. Plain repos pass false for the Repo mark. */
	hasPackage?: boolean
	/** Picked install org, kept on catalog links. */
	installOrg?: string | null
	/**
	 * Plain repos only (owners/members): root package.json at the indexed
	 * commit. Surfaces promote-to-package guidance — no website promote API.
	 */
	packageShaped?: boolean
	iconUrl?: string | null
	openMergeRequestCount?: number
}

export function CommunityDetailContent(props: CommunityDetailContentProps) {
	const {
		listing,
		username,
		kodyId,
		description,
		isPrivate,
		ownerProfilePublic,
		viewerIsOwner,
		viewerCanManage,
		viewerCanManageAccess,
		viewerCanSeeConnectedPeople,
		repoActions,
		treeRef,
		hasPackage,
		packageShaped,
		iconUrl,
		openMergeRequestCount,
		children,
	} = props
	const markUrl = listing?.iconUrl ?? iconUrl ?? null
	const isPackage = hasPackage !== false
	const showPlainRepoOwnerHints = !isPackage && viewerIsOwner

	const filesHref = getPackageTreeHref({
		username,
		kodyId,
		listingId: listing?.id,
		ref: listing?.defaultBranch ?? treeRef ?? fallbackDefaultBranchName,
	})

	return (
		<div data-testid="community-detail-frame">
			<PackageRepoHeader
				username={username}
				kodyId={kodyId}
				isPrivate={isPrivate}
				isListed={listing != null}
				hasPackage={isPackage}
				viewerIsOwner={viewerIsOwner}
				viewerCanManage={viewerCanManage}
				viewerCanManageAccess={viewerCanManageAccess}
				viewerCanSeeConnectedPeople={viewerCanSeeConnectedPeople}
				openMergeRequestCount={openMergeRequestCount}
				active="repo"
				filesHref={filesHref}
				installOrg={props.installOrg}
				description={description}
				ownerProfilePublic={ownerProfilePublic}
				iconUrl={markUrl}
				iconName={listing?.name ?? kodyId}
				animate
				repoActions={repoActions}
			/>

			<PackageRepoTabPanel>
				{listing
					? renderListingHead({
							listing,
							showSourceAheadStatus:
								listing.sourceAhead === true && !repoActions?.publishHref,
						})
					: null}

				{showPlainRepoOwnerHints
					? renderPlainRepoOwnerHints({
							kodyId,
							packageShaped: packageShaped === true,
						})
					: null}

				{listing ? (
					<div>
						<p
							data-rise
							data-testid="community-detail-topics"
							{...css(topicsCss, { '--rise': '3' } as CSSProperties)}
						>
							<SiteLink
								href={buildCommunityIndexHref({
									category: listing.category,
									installOrg: props.installOrg,
								})}
								data-testid="community-listing-category"
								className={detailCategoryLinkClass}
							>
								{communityPackageCategoryCopy[listing.category].label}
							</SiteLink>
							{listing.tags.length > 0 ? (
								<>
									<span aria-hidden="true" {...css(topicSeparatorCss)}>
										·
									</span>
									<span {...css(visuallyHiddenCss)}>Topics: </span>
									<span data-testid="community-detail-tags">
										{listing.tags.join(', ')}
									</span>
								</>
							) : null}
						</p>

						<dl data-rise {...css(metaCss, { '--rise': '4' } as CSSProperties)}>
							{listing.version ? (
								<div>
									<dt>Version</dt>
									<dd data-testid="community-detail-version">
										{listing.version}
									</dd>
								</div>
							) : null}
							<div>
								<dt>License</dt>
								<dd>{listing.license}</dd>
							</div>
							<div>
								<dt>Published</dt>
								<dd>{formatCommunityPublishedDate(listing.publishedAt)}</dd>
							</div>
							<div>
								<dt>Pinned commit</dt>
								<dd>
									<code>{shortCommunityCommit(listing.pinnedCommit)}</code>
								</dd>
							</div>
							<div>
								<dt>Rating</dt>
								<dd data-testid="community-detail-rating">
									{formatCommunityStars(
										listing.averageStars,
										listing.ratingCount,
									)}
								</dd>
							</div>
							<div>
								<dt>Forks</dt>
								<dd>
									<SiteLink
										href={packageForksHref({ username, kodyId })}
										data-testid="community-detail-forks"
										className={detailCategoryLinkClass}
									>
										{listing.forkCount}
									</SiteLink>
								</dd>
							</div>
							<div>
								<dt>Adaptation effort</dt>
								<dd>
									{formatCommunityAdaptationEffort(
										listing.averageAdaptationEffort,
									)}
								</dd>
							</div>
						</dl>
					</div>
				) : null}
				{children}
			</PackageRepoTabPanel>
		</div>
	)
}

/** Statuses only. Anything clickable belongs in the repository action group. */
function renderListingHead(input: {
	listing: PublicCommunityListing
	showSourceAheadStatus: boolean
}) {
	if (!input.showSourceAheadStatus && !input.listing.featured) return null
	return (
		<header
			data-rise
			{...css(listingHeadCss, { '--rise': '2' } as CSSProperties)}
		>
			<div className={listingBadgeGroupClass}>
				{input.showSourceAheadStatus ? (
					<Badge
						data-testid="community-detail-source-ahead-badge"
						title="Default-branch HEAD is newer than the last package publish. Source at HEAD is already public; runtime still uses the published commit."
					>
						HEAD ahead of published
					</Badge>
				) : null}
				{input.listing.featured ? (
					<Badge
						data-testid="community-detail-featured-badge"
						title="An admin featured this package as an onboarding starter install."
					>
						Featured
					</Badge>
				) : null}
			</div>
		</header>
	)
}

const listingHeadCss = {
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': spacing.md,
}

const [listingBadgeGroupClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_xs)',
})()

function buildPromoteToPackagePrompt(kodyId: string) {
	return `Promote my plain Kody repo "${kodyId}" to a saved package. Open search({ entity: "capability:repoPromoteToPackage" }) if needed, then call repoPromoteToPackage({ name: "${kodyId}" }). Root package.json is already at HEAD.`
}

/**
 * Plain repos have no public smart-HTTP clone URL (that lane is packages /
 * listings only). Owners mint a short-lived Artifacts remote via MCP.
 * Promote is MCP/Open API only — no website mutate endpoint.
 */
function renderPlainRepoOwnerHints(input: {
	kodyId: string
	packageShaped: boolean
}) {
	return (
		<section
			data-rise
			data-testid="plain-repo-owner-hints"
			{...css(plainRepoHintsCss, { '--rise': '2' } as CSSProperties)}
		>
			{input.packageShaped ? (
				<details className={plainRepoPromoteClass}>
					<summary className={plainRepoPromoteSummaryClass}>
						Promote to package
					</summary>
					<div className={plainRepoPromptPanelClass}>
						<p className={plainRepoHintTextClass}>
							Root <code>package.json</code> is at HEAD. Ask your agent to run{' '}
							<code>repoPromoteToPackage</code>, or follow the{' '}
							<SiteLink
								href={plainReposPromoteDocsHref}
								data-testid="plain-repo-promote-docs"
								rel="noopener noreferrer"
								target="_blank"
							>
								promote docs
							</SiteLink>
							.
						</p>
						<pre
							className={plainRepoPromptClass}
							data-testid="plain-repo-promote-prompt"
						>
							<code>{buildPromoteToPackagePrompt(input.kodyId)}</code>
						</pre>
					</div>
				</details>
			) : null}
			<p
				data-testid="plain-repo-git-remote-hint"
				className={plainRepoHintTextClass}
			>
				Clone or push with a short-lived remote from{' '}
				<code>repoGetGitRemote</code> (plain repos are not on public{' '}
				<code>.git</code> smart HTTP).
			</p>
		</section>
	)
}

const plainRepoHintsCss = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': spacing.sm,
}

const [plainRepoPromoteClass] = css.compose({
	'--border': '1px solid var(--color_border)',
	'--border-radius': '0.55rem',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--background-color': 'var(--color_surface)',
})()

const [plainRepoPromoteSummaryClass] = css.compose({
	'--cursor': 'pointer',
	'--font-weight': 600,
	'--font-size': '0.92rem',
	'--color': 'var(--color_text)',
	'--list-style': 'none',
	'--{&::-webkit-details-marker}_display': 'none',
})()

const [plainRepoPromptPanelClass] = css.compose({
	'--margin-top': 'var(--space_sm)',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'var(--space_sm)',
})()

const [plainRepoHintTextClass] = css.compose({
	'--margin': 0,
	'--font-size': '0.88rem',
	'--line-height': 1.45,
	'--color': 'var(--color_text-muted)',
	'--{&_code}_font': '500 0.84em/1.2 ui-monospace, "SF Mono", Menlo, monospace',
	'--{&_code}_color': 'var(--color_text)',
	'--{&_a}_color': 'var(--color_primary-text)',
	'--{&_a}_font-weight': 550,
	'--{&_a}_text-decoration': 'underline',
	'--{&_a}_text-underline-offset': '0.18em',
})()

const [plainRepoPromptClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-radius': '0.45rem',
	'--background-color': 'var(--color_background)',
	'--border': '1px solid var(--color_border)',
	'--overflow-x': 'auto',
	'--font': '500 0.8rem/1.4 ui-monospace, "SF Mono", Menlo, monospace',
	'--color': 'var(--color_text)',
	'--white-space': 'pre-wrap',
})()

/* Category and topics read as one line of metadata: only the category is a
   link, and nothing here borrows the pill shape the action group uses. */
const topicsCss = {
	'--margin': 0,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'baseline',
	'--gap': `${spacing.xs} ${spacing.sm}`,
	'--font-size': '0.92rem',
	'--line-height': 1.5,
	'--color': colors.textMuted,
}

const topicSeparatorCss = { '--color': colors.textMuted }

const [detailCategoryLinkClass] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--font-weight': 550,
	'--text-decoration': 'underline',
	'--text-underline-offset': '0.18em',
	'--hover_color': 'var(--color_text)',
})()

const metaCss = {
	'--margin': `${spacing.lg} 0 0`,
	'--padding': `${spacing.md} 0`,
	'--border-block': `1px solid ${colors.border}`,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': `${spacing.sm} ${spacing.xl}`,
	'--font-size': '0.92rem',
	'--{&>div}_display': 'flex',
	'--{&>div}_gap': spacing.sm,
	'--{&>div}_align-items': 'baseline',
	'--{&_dt}_margin': 0,
	'--{&_dt}_color': colors.textMuted,
	'--{&_dd}_margin': 0,
	'--{&_dd}_color': colors.text,
	'--{&_dd}_font-weight': 550,
	'--{&_dd_code}_font':
		'500 0.88rem/1.2 ui-monospace, "SF Mono", Menlo, monospace',
}
