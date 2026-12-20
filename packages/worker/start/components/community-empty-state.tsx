import { css } from '@tokenami/css'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { Button, getButtonCss } from './button.tsx'
import { SiteLink } from './site-link.tsx'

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
			<div className={emptyClass} data-testid="community-listings-empty">
				<h2 className={emptyTitleClass}>Nothing matched that search.</h2>
				<p className={emptyTextClass}>
					No published public package matches <strong>{query}</strong> yet. You
					can ask your agent to create it.
				</p>
				<details className={createPackageClass} open={promptOpen}>
					<summary {...getButtonCss({ variant: 'primary', size: 'lg' })}>
						Ask your agent to create this package
					</summary>
					<div className={promptPanelClass}>
						<p className={promptIntroClass}>
							Copy this prompt into your MCP-capable agent:
						</p>
						<pre className={promptClass} data-testid="community-create-prompt">
							<code>{createPackagePrompt}</code>
						</pre>
					</div>
				</details>
				<p className={secondaryCtaClass}>
					<Button
						href={docHref('package-authoring')}
						variant="secondary"
						size="lg"
					>
						Read the package authoring guide
					</Button>
					<SiteLink
						href={buildCommunityIndexHref({ sort, category, installOrg })}
						className={secondaryLinkClass}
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
			<div className={emptyClass} data-testid="community-listings-empty">
				<h2 className={emptyTitleClass}>
					Nothing in <em>{copy.label}</em> yet.
				</h2>
				<p className={emptyTextClass}>{copy.description}</p>
				<p className={emptyCtaClass}>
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
		<div className={emptyClass} data-testid="community-listings-empty">
			<h2 className={emptyTitleClass}>
				The shelf is <em>waiting</em>.
			</h2>
			<p className={emptyTextClass}>
				Nobody has published a public package yet. Ask your agent to share
				something useful. Forks keep their own history.
			</p>
			<p className={emptyCtaClass}>
				<Button href={routes.onboarding.href()} variant="primary" size="lg">
					Connect your agent
				</Button>
			</p>
		</div>
	)
}

const [emptyClass] = css.compose({
	'--margin': 'var(--space_md) 0 0',
	'--max-width': '40rem',
})()

const [emptyTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': 'clamp(1.5rem, 2.8vw, 2rem)',
	'--font-weight': 740,
	'--letter-spacing': '-0.022em',
	'--line-height': 1.12,
	'--{&_em}_font-style': 'normal',
	'--{&_em}_color': 'var(--color_primary-text)',
})()

const [emptyTextClass] = css.compose({
	'--margin': 'var(--space_md) 0 0',
	'--color': 'var(--color_text-muted)',
	'--max-width': '46ch',
	'--text-wrap': 'pretty',
})()

const [emptyCtaClass] = css.compose({
	'--margin': 'var(--space_lg) 0 0',
})()

const [createPackageClass] = css.compose({
	'--margin-top': 'var(--space_lg)',
	'--{&[open]>summary}_margin-bottom': 'var(--space_md)',
	'--{&>summary}_cursor': 'pointer',
	'--{&>summary}_list-style': 'none',
	'--{&>summary}_width': 'fit-content',
	'--{&>summary::-webkit-details-marker}_display': 'none',
})()

const [promptPanelClass] = css.compose({
	'--padding': 'var(--space_md)',
	'--background-color': 'var(--color_surface)',
	'--border': '1px solid var(--color_border)',
	'--border-radius': '0.8rem',
})()

const [promptIntroClass] = css.compose({
	'--margin': '0 0 var(--space_sm)',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.9rem',
})()

const [promptClass] = css.compose({
	'--font-family': 'var(--font_body)',
	'--margin': 0,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
	'--font-size': '0.95rem',
	'--line-height': 1.55,
	'--user-select': 'text',
})()

const [secondaryCtaClass] = css.compose({
	'--margin': 'var(--space_md) 0 0',
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_md)',
})()

const [secondaryLinkClass] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--font-weight': 650,
	'--text-underline-offset': '0.18em',
})()
