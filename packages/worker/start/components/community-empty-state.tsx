/** @jsxImportSource @emotion/react */
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { Button } from './button.tsx'
import { SiteLink } from './site-link.tsx'
/** @jsxRuntime automatic */
import type { CSSObject } from '@emotion/react'

import {
	communityPackageCategoryCopy,
	type CommunityListingCategory,
} from '#universal/community-categories.ts'
import { routes } from '#universal/routes.ts'
import { docHref } from '#universal/docs-nav.ts'
import {
	buildCommunityIndexHref,
	type CommunityListingSort,
} from '#universal/community-search.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { getButtonCss } from '#universal/styles/style-primitives.ts'

function buildCreatePackagePrompt(query: string) {
	return `I searched Kody Community for "${query}" and found no published package. Create this package for me. First open search({ entity: ["guide:package_authoring", "guide:package_lifecycle"] }). Then choose a scoped package.json name (@you/leaf) and call packageGetGitRemote({ create: true, kody_id: '@you/leaf' }) to create its repository. Build, test, and publish a useful package that matches my search.`
}

/**
 * Catalog and search-miss empty state for the community listings frame.
 * Rendered only when the resolved listings query is actually empty — not as
 * a loading placeholder, so first paint never flashes "no results."
 */
export function renderCommunityEmptyState(input: {
	query: string | null
	sort?: CommunityListingSort
	category?: CommunityListingCategory | null
	installOrg?: string | null
	createPromptOrg?: string | null
	promptOpen?: boolean
}) {
	const { query, sort, category, installOrg, createPromptOrg, promptOpen } =
		input
	if (query) {
		const createPackagePrompt = orgScopedAgentPrompt(
			buildCreatePackagePrompt(query),
			createPromptOrg,
		)
		return (
			<div css={emptyCss} data-testid="community-listings-empty">
				<h2 css={emptyTitleCss}>Nothing matched that search.</h2>
				<p css={emptyTextCss}>
					No published public package matches <strong>{query}</strong> yet. You
					can ask your agent to create it.
				</p>
				<details css={createPackageCss} open={promptOpen}>
					<summary css={getButtonCss({ variant: 'primary', size: 'lg' })}>
						Ask your agent to create this package
					</summary>
					<div css={promptPanelCss}>
						<p css={promptIntroCss}>
							Copy this prompt into your MCP-capable agent:
						</p>
						<pre css={promptCss} data-testid="community-create-prompt">
							<code>{createPackagePrompt}</code>
						</pre>
					</div>
				</details>
				<p css={secondaryCtaCss}>
					<Button
						href={docHref('package-authoring')}
						variant="secondary"
						size="lg"
					>
						Read the package authoring guide
					</Button>
					<SiteLink
						href={buildCommunityIndexHref({ sort, category, installOrg })}
						css={secondaryLinkCss}
					>
						Clear search
					</SiteLink>
				</p>
			</div>
		)
	}

	if (category) {
		const copy = communityPackageCategoryCopy[category]
		return (
			<div css={emptyCss} data-testid="community-listings-empty">
				<h2 css={emptyTitleCss}>
					Nothing in <em>{copy.label}</em> yet.
				</h2>
				<p css={emptyTextCss}>{copy.description}</p>
				<p css={emptyCtaCss}>
					<Button
						href={buildCommunityIndexHref({ sort, installOrg })}
						variant="secondary"
						size="lg"
					>
						Browse all packages
					</Button>
				</p>
			</div>
		)
	}

	return (
		<div css={emptyCss} data-testid="community-listings-empty">
			<h2 css={emptyTitleCss}>
				The shelf is <em>waiting</em>.
			</h2>
			<p css={emptyTextCss}>
				Nobody has published a public package yet. Ask your agent to share
				something useful. Forks keep their own history.
			</p>
			<p css={emptyCtaCss}>
				<Button href={routes.onboarding.href()} variant="primary" size="lg">
					Connect your agent
				</Button>
			</p>
		</div>
	)
}

const emptyCss = {
	margin: `${spacing.md} 0 0`,
	maxWidth: '40rem',
} satisfies CSSObject

const emptyTitleCss = {
	margin: 0,
	fontSize: 'clamp(1.5rem, 2.8vw, 2rem)',
	fontWeight: 740,
	letterSpacing: '-0.022em',
	lineHeight: 1.12,
	'& em': {
		fontStyle: 'normal',
		color: colors.primaryText,
	},
} satisfies CSSObject

const emptyTextCss = {
	margin: `${spacing.md} 0 0`,
	color: colors.textMuted,
	maxWidth: '46ch',
	textWrap: 'pretty' as const,
} satisfies CSSObject

const emptyCtaCss = {
	margin: `${spacing.lg} 0 0`,
} satisfies CSSObject

const createPackageCss = {
	marginTop: spacing.lg,
	'&[open] > summary': {
		marginBottom: spacing.md,
	},
	'& > summary': {
		cursor: 'pointer',
		listStyle: 'none',
		width: 'fit-content',
	},
	'& > summary::-webkit-details-marker': {
		display: 'none',
	},
} satisfies CSSObject

const promptPanelCss = {
	padding: spacing.md,
	backgroundColor: colors.surface,
	border: `1px solid ${colors.border}`,
	borderRadius: '0.8rem',
} satisfies CSSObject

const promptIntroCss = {
	margin: `0 0 ${spacing.sm}`,
	color: colors.textMuted,
	fontSize: '0.9rem',
} satisfies CSSObject

const promptCss = {
	margin: 0,
	whiteSpace: 'pre-wrap' as const,
	overflowWrap: 'anywhere' as const,
	fontFamily: 'inherit',
	fontSize: '0.95rem',
	lineHeight: 1.55,
	userSelect: 'text' as const,
} satisfies CSSObject

const secondaryCtaCss = {
	margin: `${spacing.md} 0 0`,
	display: 'flex',
	alignItems: 'center',
	flexWrap: 'wrap' as const,
	gap: spacing.md,
} satisfies CSSObject

const secondaryLinkCss = {
	color: colors.primaryText,
	fontWeight: 650,
	textUnderlineOffset: '0.18em',
} satisfies CSSObject
