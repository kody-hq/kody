/** @jsxImportSource @emotion/react */
import { Badge } from '../components/badge.tsx'
import type { CSSObject } from '@emotion/react'
import { SiteLink } from '../components/site-link.tsx'
import { AccountManagementPanel } from './account-management-components.tsx'
import { IdentityIconMark } from '../components/identity-icon-mark.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	PackageRepoTabPanel,
	PackageRepoHeader,
} from '../components/package-repo-nav.tsx'
import { detailArticleCss } from '../components/community-detail-sections.tsx'
import { formatCommunityPublishedDate } from '#universal/community-display.ts'
import type {
	PackageForkView,
	PackageForksLoaderData,
} from '#universal/package-forks.ts'
import {
	stretchedLinkCss,
	stretchedLinkRowCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	listCss,
	mutedCopyCss,
	rowCss,
	rowDetailCss,
	rowNameCss,
	rowTextCss,
} from './package-collaborators-parts.tsx'

function forkCountLabel(count: number) {
	return `${count} ${count === 1 ? 'fork' : 'forks'}`
}

export function PackageForksRoute({
	payload,
}: {
	payload: PackageForksLoaderData
}) {
	const { shell, forks, total } = payload
	const hidden = total - forks.length
	return (
		<article css={detailArticleCss} data-testid="package-forks">
			<PackageRepoHeader {...shell} active="forks" />
			<PackageRepoTabPanel>
				<AccountManagementPanel
					title="Forks"
					ariaLabel="Forks"
					description={
						total === 0
							? undefined
							: `${forkCountLabel(total)} you can see. Private forks only show up for people who can open them.`
					}
				>
					{forks.length === 0 ? (
						<p css={mutedCopyCss} data-testid="package-forks-empty">
							{shell.isListed
								? 'No forks you can see yet. Public forks show up here once someone forks this package.'
								: 'This package is not listed publicly, so it has no forks yet.'}
						</p>
					) : (
						<ul css={listCss} data-testid="package-forks-list">
							{forks.map(renderFork)}
						</ul>
					)}
					{hidden > 0 ? (
						<p css={mutedCopyCss} data-testid="package-forks-more">
							Showing the newest {forks.length} of {total}.
						</p>
					) : null}
				</AccountManagementPanel>
			</PackageRepoTabPanel>
		</article>
	)
}

function renderFork(fork: PackageForkView) {
	const owner = fork.ownerDisplayName?.trim() || `@${fork.ownerSlug}`
	return (
		<li
			key={fork.id}
			data-testid="package-fork"
			data-private={fork.isPrivate ? 'true' : undefined}
			css={[rowCss, stretchedLinkRowCss]}
		>
			<IdentityIconMark name={fork.name} iconUrl={fork.iconUrl} size="card" />
			<span css={rowTextCss}>
				<span css={rowNameCss}>
					<SiteLink href={fork.href} css={forkNameLinkCss}>
						{fork.name}
					</SiteLink>
					{fork.isPrivate ? (
						<Badge
							css={{ marginInlineStart: spacing.sm }}
							data-testid="package-fork-private"
						>
							{renderIcon('lock', { size: '0.85em' })}
							Private
						</Badge>
					) : null}
				</span>
				{fork.description ? (
					<span css={rowDetailCss}>{fork.description}</span>
				) : null}
				<span css={rowDetailCss}>
					{renderIcon('git-fork', { size: '0.9em' })} Forked by {owner} on{' '}
					{formatCommunityPublishedDate(fork.createdAt)}
				</span>
			</span>
		</li>
	)
}

const forkNameLinkCss: CSSObject = {
	...stretchedLinkCss,
	color: colors.text,
	textDecoration: 'none',
	'&:hover': {
		color: colors.primaryText,
		textDecoration: 'underline',
		textUnderlineOffset: '0.18em',
	},
}
