/** @jsxImportSource @emotion/react */
/** @jsxRuntime automatic */
import { Badge } from '../components/badge.tsx'
import {
	useState,
	type CSSProperties,
	type FormEvent,
	type ReactNode,
} from 'react'
import { useRouter } from '@tanstack/react-router'
import { SiteLink } from './site-link.tsx'
import { Button } from './button.tsx'
import { Input, Textarea } from './input.tsx'
import { openPackageMergeRequestFromWebsite } from '#start/server/package-mutations'
import { routes } from '#universal/routes.ts'
import type { PublicCommunityListing } from '#universal/community-public-types.ts'
import { communityPackageCategoryCopy } from '#universal/community-categories.ts'
import { buildCommunityIndexHref } from '#universal/community-search.ts'
import {
	formatCommunityAdaptationEffort,
	formatCommunityPublishedDate,
	formatCommunityStars,
	shortCommunityCommit,
} from '#universal/community-display.ts'
import {
	type PackageRepoActions,
	renderPackageRepoActions,
} from './package-title-actions.tsx'
import {
	fallbackDefaultBranchName,
	getPackageTreeHref,
} from '#universal/package-files.ts'
import {
	PackageRepoTabPanel,
	renderPackageRepoChrome,
} from './package-repo-nav.tsx'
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
	pendingChanges?: {
		packageId: string
		openCount: number
		openRequests: Array<{ id: string; title: string; branch: string }>
		branchesWithoutRequests: Array<{ branch: string; commit: string }>
	}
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
		pendingChanges,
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
			{renderPackageRepoChrome({
				username,
				kodyId,
				isPrivate,
				isListed: listing != null,
				hasPackage: isPackage,
				viewerIsOwner,
				viewerCanManage,
				viewerCanManageAccess,
				viewerCanSeeConnectedPeople,
				active: 'repo',
				filesHref,
				installOrg: props.installOrg,
				description,
				ownerProfilePublic,
				iconUrl: markUrl,
				iconName: listing?.name ?? kodyId,
				animate: true,
				actions: renderPackageRepoActions(repoActions),
			})}

			<PackageRepoTabPanel>
				{listing
					? renderListingHead({
							listing,
							showSourceAheadStatus:
								listing.sourceAhead === true && !repoActions?.publishHref,
						})
					: null}

				{pendingChanges ? (
					<PendingChangesSection
						username={username}
						kodyId={kodyId}
						pendingChanges={pendingChanges}
					/>
				) : null}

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

function PendingChangesSection(props: {
	username: string
	kodyId: string
	pendingChanges: NonNullable<CommunityDetailContentProps['pendingChanges']>
}) {
	const { pendingChanges } = props
	return (
		<section data-testid="package-pending-changes" css={pendingChangesCss}>
			<h2 css={pendingChangesHeadingCss}>Pending changes</h2>
			<p data-testid="package-pending-change-count" css={{ margin: 0 }}>
				{pendingChanges.openCount} open merge request
				{pendingChanges.openCount === 1 ? '' : 's'}
			</p>
			{pendingChanges.openRequests.map((request) => (
				<p
					key={request.id}
					data-testid="package-pending-change-item"
					css={{ margin: 0 }}
				>
					<SiteLink
						href={routes.communityPackageMergeRequest.href({
							username: props.username,
							kodyId: props.kodyId,
							requestId: request.id,
						})}
					>
						{request.title}
					</SiteLink>{' '}
					<code>{request.branch}</code>
				</p>
			))}
			<SiteLink
				data-testid="package-pending-changes-list-link"
				href={routes.communityPackageMergeRequests.href({
					username: props.username,
					kodyId: props.kodyId,
				})}
			>
				View all merge requests
			</SiteLink>
			{pendingChanges.branchesWithoutRequests.length > 0 ? (
				<div css={pendingBranchesCss}>
					<h3 css={pendingChangesHeadingCss}>Branches without a request</h3>
					{pendingChanges.branchesWithoutRequests.map((branch) => (
						<PendingBranchRequestForm
							key={branch.branch}
							packageId={pendingChanges.packageId}
							branch={branch.branch}
							commit={branch.commit}
							username={props.username}
							kodyId={props.kodyId}
						/>
					))}
				</div>
			) : null}
		</section>
	)
}

function PendingBranchRequestForm(props: {
	packageId: string
	branch: string
	commit: string
	username: string
	kodyId: string
}) {
	const router = useRouter()
	const [title, setTitle] = useState(`Changes from ${props.branch}`)
	const [description, setDescription] = useState('')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	async function open(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		setBusy(true)
		setError(null)
		try {
			const request = await openPackageMergeRequestFromWebsite({
				data: {
					packageId: props.packageId,
					branch: props.branch,
					title,
					description,
				},
			})
			await router.navigate({
				href: routes.communityPackageMergeRequest.href({
					username: props.username,
					kodyId: props.kodyId,
					requestId: request.id,
				}),
			})
		} catch (reason) {
			setError(
				reason instanceof Error ? reason.message : 'Unable to open request.',
			)
		} finally {
			setBusy(false)
		}
	}
	return (
		<details data-testid="package-branch-without-request">
			<summary>
				<code>{props.branch}</code> at <code>{props.commit.slice(0, 12)}</code>
			</summary>
			<form onSubmit={(event) => void open(event)} css={branchFormCss}>
				<label htmlFor={`merge-request-title-${props.branch}`}>Title</label>
				<Input
					id={`merge-request-title-${props.branch}`}
					value={title}
					maxLength={200}
					required
					onChange={(event) => setTitle(event.currentTarget.value)}
				/>
				<label htmlFor={`merge-request-description-${props.branch}`}>
					Description
				</label>
				<Textarea
					id={`merge-request-description-${props.branch}`}
					value={description}
					maxLength={20_000}
					rows={3}
					onChange={(event) => setDescription(event.currentTarget.value)}
				/>
				{error ? <p role="alert">{error}</p> : null}
				<Button
					type="submit"
					data-testid="package-open-merge-request"
					variant="secondary"
					disabled={busy}
				>
					{busy ? 'Opening…' : 'Open merge request'}
				</Button>
			</form>
		</details>
	)
}

const pendingChangesCss = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.sm,
	border: `1px solid ${colors.border}`,
	borderRadius: '0.55rem',
	backgroundColor: colors.surface,
}

const pendingChangesHeadingCss = {
	margin: 0,
	fontSize: '0.95rem',
	fontWeight: 650,
	color: colors.text,
}

const pendingBranchesCss = {
	display: 'grid',
	gap: spacing.xs,
	marginTop: spacing.xs,
}

const branchFormCss = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.sm,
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
			<p data-testid="plain-repo-git-remote-hint" css={plainRepoHintTextCss}>
				Clone or push with a short-lived remote from{' '}
				<code>repoGetGitRemote</code> (plain repos are not on public{' '}
				<code>.git</code> smart HTTP).
			</p>
		</section>
	)
}

const plainRepoHintsCss = {
	display: 'flex',
	flexDirection: 'column' as const,
	gap: spacing.sm,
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
