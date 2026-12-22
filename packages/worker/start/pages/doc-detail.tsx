/** @jsxImportSource @emotion/react */
import { publicAsset } from '../public-assets.ts'
import { renderExperimentFlagCallout } from './experiment-flag-callout.tsx'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import { getSelfServeExperimentForDoc } from '#universal/feature-flags/experiments.ts'
import type { CSSObject } from '@emotion/react'
import { type CSSProperties, type ReactNode, useMemo } from 'react'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import type { DocDetailLoaderData } from '#universal/loader-data.ts'
import type { WalkthroughHostPick } from '#universal/walkthrough-hosts.ts'
import type { SessionInfo } from '#client/session.ts'
import { routes } from '#universal/routes.ts'
import { findDocsNavSection } from '#universal/docs-nav.ts'
import { extractDocWatchMarkdown } from '#universal/doc-youtube.ts'
import { userHasRole } from '#universal/permissions.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import {
	articleMeasure,
	pageHeadCss,
	proseCss,
} from '#universal/styles/style-primitives.ts'
import { renderMarkdownNodes } from '../components/markdown-view.tsx'
import {
	nextMarkdownHeadingId,
	parseKodyMarkdown,
} from '#universal/markdown.ts'
import { markdownInlineText } from '#universal/markdown-first-party.ts'
import { SiteLink } from '../components/site-link.tsx'
import {
	formatLastVerified,
	renderDocsPager,
	renderDocsShell,
} from './docs-shell.tsx'
import { HowKodyWorksWalkthrough } from './how-kody-works-walkthrough.tsx'
import { renderGoogleOauthWalkthrough } from './google-oauth-walkthrough.tsx'
const interactiveDocRenderers: Readonly<
	Record<
		string,
		(
			highlights?: Record<string, HighlightedCode>,
			hosts?: WalkthroughHostPick,
		) => ReactNode
	>
> = {
	'how-kody-works': (highlights, hosts) => (
		<HowKodyWorksWalkthrough highlights={highlights} hosts={hosts} />
	),
	'google-oauth': (highlights) => renderGoogleOauthWalkthrough(highlights),
}

function stripLeadingH1(body: string): string {
	return body.replace(/^# [^\n]*\n+/, '')
}

function describeDoc(doc: DocDetailLoaderData): string {
	if (doc.lastVerified) {
		return `Verified against the ${doc.provider ?? 'provider'} console, ${formatLastVerified(doc.lastVerified)}`
	}
	if (doc.audience === 'agents') {
		return 'Agent playbook: written for the agent connected to your account; you can read along'
	}
	return 'Official Kody doc'
}

const options = {
	headingOffset: 0,
	linkRel: 'noopener noreferrer',
	linkPolicy: 'first-party' as const,
	copyCodeBlocks: true,
	headingIds: true,
}

export function DocDetailRoute({
	doc,
	session,
}: {
	doc: DocDetailLoaderData
	session: SessionInfo | null
}) {
	const slug = doc.slug
	const isAdmin = Boolean(session && userHasRole(session, 'admin'))

	const renderedBody = useMemo(
		() =>
			renderMarkdownNodes(stripLeadingH1(doc.body), {
				...options,
				fences: doc.bodyFences,
			}),
		[doc.body, doc.bodyFences],
	)
	const sections = useMemo(
		() => (interactiveDocRenderers[doc.slug] ? [] : listDocSections(doc.body)),
		[doc.slug, doc.body],
	)
	const watch = useMemo(
		() =>
			interactiveDocRenderers[doc.slug]
				? renderMarkdownNodes(
						extractDocWatchMarkdown(stripLeadingH1(doc.body)) ?? '',
						options,
					)
				: [],
		[doc.slug, doc.body],
	)
	return renderDocsShell({
		current: slug,
		isAdmin,
		children: (
			<article css={docPageCss}>
				<header css={docHeadCss}>
					<p
						data-rise
						style={{ '--rise': '0' } as CSSProperties}
						css={docEyebrowCss}
					>
						{doc.category === 'provider' ? (
							<SiteLink href={routes.docsConnect.href()}>
								Connect a provider
							</SiteLink>
						) : (
							(findDocsNavSection(doc.slug)?.label ?? 'Docs')
						)}
					</p>
					<h1
						data-docs-heading
						tabIndex={-1}
						data-rise
						style={{ '--rise': '1' } as CSSProperties}
					>
						{doc.title}
					</h1>
					<p
						data-rise
						style={{ '--rise': '2' } as CSSProperties}
						css={docMetaCss}
					>
						{describeDoc(doc)}
					</p>
				</header>
				{renderDocExperimentCallout(doc.slug, session)}

				{doc.image && doc.imageAlt ? (
					<img
						src={publicAsset(doc.image)}
						alt={doc.imageAlt}
						width={1024}
						height={1024}
						loading="eager"
						decoding="async"
						data-rise
						style={{ '--rise': '3' } as CSSProperties}
						css={docImageCss}
					/>
				) : null}

				{sections.length >= minSectionsForContents ? (
					<details css={docContentsCss} data-testid="doc-contents">
						<summary>On this page</summary>
						<ol>
							{sections.map((section) => (
								<li key={section.id}>
									<a href={`#${section.id}`}>{section.title}</a>
								</li>
							))}
						</ol>
					</details>
				) : null}

				{watch.length ? <div css={docProseCss}>{watch}</div> : null}

				{interactiveDocRenderers[doc.slug]?.(
					doc.walkthroughHighlights,
					doc.walkthroughHosts,
				) ?? <div css={docProseCss}>{renderedBody}</div>}

				{renderDocsPager(doc.slug, isAdmin)}

				<footer css={docFootCss}>
					<p>
						Working with an agent? This page is also plain markdown at{' '}
						<SiteLink
							href={routes.docDetailMarkdown.href({ slug: doc.slug })}
							reloadDocument
						>
							/docs/{doc.slug}.md
						</SiteLink>
						, or load it over MCP with{' '}
						<code>{`search({ entity: 'guide:${doc.id}' })`}</code>.
					</p>
				</footer>
			</article>
		),
	})
}

/* Blog post rhythm on the 43rem measure. */

// Tables scroll inside the article column; the sidebar leaves no room for
// the blog's viewport-centered breakout.
const docProseCss = proseCss

const docPageCss = {
	maxWidth: articleMeasure,
	minWidth: 0,
	padding: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) 0 clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies CSSObject

const docEyebrowCss = {
	margin: 0,
	fontSize: '0.8rem',
	fontWeight: 650,
	letterSpacing: '0.08em',
	textTransform: 'uppercase' as const,
	color: colors.primaryText,
	'& a': {
		color: 'inherit',
		textDecoration: 'none',
	},
} satisfies CSSObject

const docHeadCss = {
	position: 'relative' as const,
	isolation: 'isolate' as const,
	'&::before': {
		...pageHeadCss['&::before'],
		inset: '-90% -30% -250%',
		background: `radial-gradient(ellipse 46% 55% at 70% 30%, oklch(from ${colors.text} l c h / 0.05), transparent 72%)`,
	},
	'& h1': {
		margin: `${spacing.sm} 0 0`,
		fontSize: 'clamp(2.1rem, 5vw, 3rem)',
		fontWeight: 760,
		letterSpacing: '-0.028em',
		lineHeight: 1.06,
		textWrap: 'balance' as const,
	},
	'& > p + p': {
		marginTop: spacing.md,
	},
} satisfies CSSObject

const docMetaCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.88rem',
	'& a': {
		color: colors.primaryText,
	},
} satisfies CSSObject

const docImageCss = {
	display: 'block',
	width: '100%',
	height: 'auto',
	margin: `clamp(${spacing.lg}, 4vw, ${spacing.xl}) 0 clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	borderRadius: radius.card,
	border: `1px solid ${colors.border}`,
} satisfies CSSObject

const docFootCss = {
	marginTop: `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	paddingTop: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	borderTop: `1px solid ${colors.border}`,
	'& p': {
		margin: 0,
		color: colors.textMuted,
		fontSize: '0.95rem',
	},
	'& a': {
		color: colors.primaryText,
	},
} satisfies CSSObject

/** A short page reads fine top to bottom; a list only helps past this. */
const minSectionsForContents = 4

/**
 * The page's top-level `##` sections, with the ids the renderer gives them.
 * Ids are numbered in document order across every heading, so this walks
 * nested blocks too and keeps only the top-level h2s.
 */
function listDocSections(body: string) {
	const used = new Map<string, number>()
	const sections: Array<{ id: string; title: string }> = []
	const walk = (nodes: ReadonlyArray<unknown>, topLevel: boolean) => {
		for (const node of nodes) {
			if (!node || typeof node !== 'object') continue
			const block = node as {
				type?: string
				depth?: number
				children?: unknown
				items?: unknown
			}
			if (block.type === 'heading') {
				const title = markdownInlineText(
					block.children as Parameters<typeof markdownInlineText>[0],
				)
				const id = nextMarkdownHeadingId(used, title)
				if (topLevel && block.depth === 2) sections.push({ id, title })
				continue
			}
			if (block.type === 'paragraph') continue
			if (Array.isArray(block.children)) walk(block.children, false)
			if (Array.isArray(block.items)) walk(block.items, false)
		}
	}
	walk(parseKodyMarkdown(stripLeadingH1(body), true).children, true)
	return sections
}

const docContentsCss = {
	marginTop: `clamp(${spacing.lg}, 4vw, ${spacing.xl})`,
	padding: `${spacing.sm} ${spacing.md}`,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.card,
	fontSize: '0.92rem',
	'& > summary': {
		cursor: 'pointer',
		fontWeight: 600,
		color: colors.primaryText,
		width: 'fit-content',
	},
	'& > ol': {
		margin: `${spacing.sm} 0 ${spacing.xs}`,
		paddingLeft: spacing.lg,
		display: 'grid',
		gap: spacing.xs,
	},
	'& a': {
		color: colors.text,
		textDecoration: 'none',
		'&:hover': { color: colors.primaryText, textDecoration: 'underline' },
	},
} satisfies CSSObject

function renderDocExperimentCallout(
	slug: string,
	session: SessionInfo | null | undefined,
) {
	const experiment = getSelfServeExperimentForDoc(slug)
	if (!experiment) return null
	return renderExperimentFlagCallout({
		experiment,
		loggedIn: Boolean(session),
		enabled: isFeatureFlagEnabled(session, experiment.flagKey),
	})
}
