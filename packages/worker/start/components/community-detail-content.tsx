/** @jsxImportSource @emotion/react */
/** @jsxRuntime automatic */
import { Badge } from '../components/badge.tsx'
import type { CSSProperties, ReactNode } from 'react'
import { SiteLink } from './site-link.tsx'
import { CopyTextButton } from './copy-text-button.tsx'
import {
	buildRepositoryStartPrompt,
	repositoryCloneUrl,
} from '#universal/repository-create.ts'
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
	/** Site origin, for the plain repo clone address. */
	origin?: string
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
		origin,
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
							username,
							kodyId,
							origin,
							packageShaped: packageShaped === true,
						})
					: null}

				{listing ? (
					<div>
						<p
							data-rise
							style={{ '--rise': '3' } as CSSProperties}
							data-testid="community-detail-topics"
							css={topicsCss}
						>
							<SiteLink
								href={buildCommunityIndexHref({
									category: listing.category,
									installOrg: props.installOrg,
								})}
								data-testid="community-listing-category"
								css={detailCategoryLinkCss}
							>
								{communityPackageCategoryCopy[listing.category].label}
							</SiteLink>
							{listing.tags.length > 0 ? (
								<>
									<span aria-hidden="true" css={topicSeparatorCss}>
										·
									</span>
									<span css={visuallyHiddenCss}>Topics: </span>
									<span data-testid="community-detail-tags">
										{listing.tags.join(', ')}
									</span>
								</>
							) : null}
						</p>

						<dl
							data-rise
							style={{ '--rise': '4' } as CSSProperties}
							css={metaCss}
						>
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
										css={detailCategoryLinkCss}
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
			style={{ '--rise': '2' } as CSSProperties}
			css={listingHeadCss}
		>
			<div css={listingBadgeGroupCss}>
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
	display: 'flex',
	alignItems: 'flex-start',
	gap: spacing.md,
}

const listingBadgeGroupCss = {
	display: 'flex',
	alignItems: 'center',
	flexWrap: 'wrap' as const,
	gap: spacing.xs,
}

function buildPromoteToPackagePrompt(kodyId: string) {
	return `Promote my plain Kody repo "${kodyId}" to a saved package. Open search({ entity: "capability:repoPromoteToPackage" }) if needed, then call repoPromoteToPackage({ name: "${kodyId}" }). Root package.json is already at HEAD.`
}

/**
 * Plain repos clone and push at `/@owner/name.git` once git holds a Kody
 * credential (docs/guides/auth-setup-git.md); only anonymous reads are
 * refused. The page cannot tell an empty repo from a filled one, so the way
 * in is always shown to its owner. Promote is MCP/Open API only — no website
 * mutate endpoint.
 */
function renderPlainRepoOwnerHints(input: {
	username: string
	kodyId: string
	origin?: string
	packageShaped: boolean
}) {
	const repository = input.origin
		? { origin: input.origin, owner: input.username, name: input.kodyId }
		: null
	const cloneCommand = repository
		? `git clone ${repositoryCloneUrl(repository)}`
		: null
	return (
		<section
			data-rise
			style={{ '--rise': '2' } as CSSProperties}
			data-testid="plain-repo-owner-hints"
			css={plainRepoHintsCss}
		>
			{input.packageShaped ? (
				<details css={plainRepoPromoteCss}>
					<summary css={plainRepoPromoteSummaryCss}>Promote to package</summary>
					<div css={plainRepoPromptPanelCss}>
						<p css={plainRepoHintTextCss}>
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
							css={plainRepoPromptCss}
							data-testid="plain-repo-promote-prompt"
						>
							<code>{buildPromoteToPackagePrompt(input.kodyId)}</code>
						</pre>
					</div>
				</details>
			) : null}
			{repository && cloneCommand ? (
				<div css={plainRepoCloneRowCss}>
					<code data-testid="plain-repo-clone-command" css={plainRepoCloneCss}>
						{cloneCommand}
					</code>
					<CopyTextButton
						variant="chip"
						value={cloneCommand}
						title="Copy clone command"
						ariaLabel="Copy clone command"
					/>
					<CopyTextButton
						variant="secondary"
						size="sm"
						value={buildRepositoryStartPrompt({
							...repository,
							existing: true,
						})}
						idleLabel="Copy prompt for your agent"
					/>
				</div>
			) : null}
			<p data-testid="plain-repo-git-remote-hint" css={plainRepoHintTextCss}>
				Run <code>npx @kodycodes/cli@latest auth setup-git</code> once so git
				can sign in to Kody. Pushes to <code>main</code> go live right away.
			</p>
		</section>
	)
}

const plainRepoHintsCss = {
	display: 'flex',
	flexDirection: 'column' as const,
	gap: spacing.sm,
}

const plainRepoCloneRowCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
}

const plainRepoCloneCss = {
	font: '500 0.84rem/1.4 ui-monospace, "SF Mono", Menlo, monospace',
	color: colors.text,
	overflowWrap: 'anywhere' as const,
}

const plainRepoPromoteCss = {
	border: `1px solid ${colors.border}`,
	borderRadius: '0.55rem',
	padding: `${spacing.sm} ${spacing.md}`,
	backgroundColor: colors.surface,
}

const plainRepoPromoteSummaryCss = {
	cursor: 'pointer',
	fontWeight: 600,
	fontSize: '0.92rem',
	color: colors.text,
	listStyle: 'none' as const,
	'&::-webkit-details-marker': { display: 'none' },
}

const plainRepoPromptPanelCss = {
	marginTop: spacing.sm,
	display: 'flex',
	flexDirection: 'column' as const,
	gap: spacing.sm,
}

const plainRepoHintTextCss = {
	margin: 0,
	fontSize: '0.88rem',
	lineHeight: 1.45,
	color: colors.textMuted,
	'& code': {
		font: '500 0.84em/1.2 ui-monospace, "SF Mono", Menlo, monospace',
		color: colors.text,
	},
	'& a': {
		color: colors.primaryText,
		fontWeight: 550,
		textDecoration: 'underline',
		textUnderlineOffset: '0.18em',
	},
}

const plainRepoPromptCss = {
	margin: 0,
	padding: `${spacing.sm} ${spacing.md}`,
	borderRadius: '0.45rem',
	backgroundColor: colors.background,
	border: `1px solid ${colors.border}`,
	overflowX: 'auto' as const,
	font: '500 0.8rem/1.4 ui-monospace, "SF Mono", Menlo, monospace',
	color: colors.text,
	whiteSpace: 'pre-wrap' as const,
}

/* Category and topics read as one line of metadata: only the category is a
   link, and nothing here borrows the pill shape the action group uses. */
const topicsCss = {
	margin: 0,
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'baseline',
	gap: `${spacing.xs} ${spacing.sm}`,
	fontSize: '0.92rem',
	lineHeight: 1.5,
	color: colors.textMuted,
}

const topicSeparatorCss = {
	color: colors.textMuted,
}

const detailCategoryLinkCss = {
	color: colors.primaryText,
	fontWeight: 550,
	textDecoration: 'underline',
	textUnderlineOffset: '0.18em',
	'&:hover': {
		color: colors.text,
	},
}

const metaCss = {
	margin: `${spacing.lg} 0 0`,
	padding: `${spacing.md} 0`,
	borderBlock: `1px solid ${colors.border}`,
	display: 'flex',
	flexWrap: 'wrap' as const,
	gap: `${spacing.sm} ${spacing.xl}`,
	fontSize: '0.92rem',
	'& > div': {
		display: 'flex',
		gap: spacing.sm,
		alignItems: 'baseline',
	},
	'& dt': {
		margin: 0,
		color: colors.textMuted,
	},
	'& dd': {
		margin: 0,
		color: colors.text,
		fontWeight: 550,
	},
	'& dd code': {
		font: '500 0.88rem/1.2 ui-monospace, "SF Mono", Menlo, monospace',
	},
}
