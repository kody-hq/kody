import { proseCss } from '../components/prose.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'
import { renderExperimentFlagCallout } from './experiment-flag-callout.tsx'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import { getSelfServeExperimentForDoc } from '#universal/feature-flags/experiments.ts'

import { type CSSProperties, type ReactNode, useMemo } from 'react'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import type { DocDetailLoaderData } from '#universal/loader-data.ts'
import type { WalkthroughHostPick } from '#universal/walkthrough-hosts.ts'
import type { SessionInfo } from '#client/session.ts'
import { routes } from '#universal/routes.ts'
import { findDocsNavSection } from '#universal/docs-nav.ts'
import { extractDocWatchMarkdown } from '#universal/doc-youtube.ts'
import { userHasRole } from '#universal/permissions.ts'
import {
	articleMeasure,
	colors,
	radius,
	spacing,
} from '#universal/styles/tokens.ts'
import { pageHeadCss } from '#universal/styles/style-primitives.ts'
import { renderMarkdownNodes } from '../components/markdown-view.tsx'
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
			<article {...css(docPageCss)}>
				<header {...css(docHeadCss)}>
					<p
						data-rise
						{...css(docEyebrowCss, { '--rise': '0' } as CSSProperties)}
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
					<p data-rise {...css(docMetaCss, { '--rise': '2' } as CSSProperties)}>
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
						{...css(docImageCss, { '--rise': '3' } as CSSProperties)}
					/>
				) : null}

				{watch.length ? <div {...css(proseCss)}>{watch}</div> : null}

				{interactiveDocRenderers[doc.slug]?.(
					doc.walkthroughHighlights,
					doc.walkthroughHosts,
				) ?? <div {...css(proseCss)}>{renderedBody}</div>}

				{renderDocsPager(doc.slug, isAdmin)}

				<footer {...css(docFootCss)}>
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

const docPageCss = {
	'--max-width': articleMeasure,
	'--min-width': '0',
	'--padding': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) 0 clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies TokenamiProperties

const docEyebrowCss = {
	'--margin': 0,
	'--font-size': '0.8rem',
	'--font-weight': 650,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
	'--color': colors.primaryText,
	'--{&_a}_color': 'currentColor',
	'--{&_a}_text-decoration': 'none',
} satisfies TokenamiProperties

const docHeadCss = {
	'--position': 'relative',
	'--isolation': 'isolate',
	'--before_content': pageHeadCss['--before_content'],
	'--before_position': pageHeadCss['--before_position'],
	'--before_z-index': pageHeadCss['--before_z-index'],
	'--before_mask-image': pageHeadCss['--before_mask-image'],
	'--before_mask-position': pageHeadCss['--before_mask-position'],
	'--before_mask-size': pageHeadCss['--before_mask-size'],
	'--before_mask-repeat': pageHeadCss['--before_mask-repeat'],
	'--before_pointer-events': pageHeadCss['--before_pointer-events'],
	'--before_inset': '-90% -30% -250%',
	'--before_background': `radial-gradient(ellipse 46% 55% at 70% 30%, oklch(from ${colors.text} l c h / 0.05), transparent 72%)`,
	'--{&_h1}_margin': `${spacing.sm} 0 0`,
	'--{&_h1}_font-size': 'clamp(2.1rem, 5vw, 3rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.028em',
	'--{&_h1}_line-height': 1.06,
	'--{&_h1}_text-wrap': 'balance',
	'--{&>p+p}_margin-top': spacing.md,
} satisfies TokenamiProperties

const docMetaCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.88rem',
	'--{&_a}_color': colors.primaryText,
} satisfies TokenamiProperties

const docImageCss = {
	'--display': 'block',
	'--width': '100%',
	'--height': 'auto',
	'--margin': `clamp(${spacing.lg}, 4vw, ${spacing.xl}) 0 clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	'--border-radius': radius.card,
	'--border': `1px solid ${colors.border}`,
} satisfies TokenamiProperties

const docFootCss = {
	'--margin-top': `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	'--padding-top': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--border-top': `1px solid ${colors.border}`,
	'--{&_p}_margin': 0,
	'--{&_p}_color': colors.textMuted,
	'--{&_p}_font-size': '0.95rem',
	'--{&_a}_color': colors.primaryText,
} satisfies TokenamiProperties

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
