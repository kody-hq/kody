import { css, type TokenamiProperties } from '@tokenami/css'
import type { CSSProperties } from 'react'
import type { DocsConnectLoaderData } from '#universal/loader-data.ts'
import { docHref } from '#universal/docs-nav.ts'
import { articleMeasure, colors, spacing } from '#universal/styles/tokens.ts'
import { pageHeadCss } from '#universal/styles/style-primitives.ts'
import { SiteLink } from '../components/site-link.tsx'
import {
	docListCss,
	docsGroupCss,
	docsGroupHeadingCss,
	renderDocListItem,
	renderDocsShell,
} from './docs-shell.tsx'
export function DocsConnectRoute({
	data,
	isAdmin,
}: {
	data: DocsConnectLoaderData
	isAdmin: boolean
}) {
	const guides = data.guides
	return renderDocsShell({
		current: 'connect',
		isAdmin,
		children: (
			<section {...css(connectPageCss)}>
				<header {...connectHeadProps}>
					<p data-rise style={{ '--rise': '0' } as CSSProperties}>
						Docs
					</p>
					<h1
						data-docs-heading
						tabIndex={-1}
						data-rise
						style={{ '--rise': '1' } as CSSProperties}
					>
						Connect a provider
					</h1>
					<p data-rise style={{ '--rise': '2' } as CSSProperties}>
						How to connect Discord, GitHub, Google, Notion, Origin, Salesforce,
						Slack, or Spotify to Kody. Each walkthrough is verified against the
						real console. Append <code>.md</code> to hand it to your agent.
					</p>
					<p data-rise style={{ '--rise': '3' } as CSSProperties}>
						Provider not listed? Follow{' '}
						<SiteLink href={docHref('integration-bootstrap')}>
							Integration bootstrap
						</SiteLink>{' '}
						and{' '}
						<SiteLink href={docHref('oauth')}>
							OAuth (bring your own app)
						</SiteLink>
						, or store a key with{' '}
						<SiteLink href={docHref('secret-backed-integration')}>
							Secret-backed integrations
						</SiteLink>
						.
					</p>
				</header>

				{guides !== null ? (
					<>
						<section {...css(docsGroupCss)}>
							<h2 {...css(docsGroupHeadingCss)}>Providers</h2>
							<ul {...css(docListCss)}>
								{guides.map((guide, index) => renderDocListItem(guide, index))}
							</ul>
						</section>
						<section {...css(docsGroupCss)}>
							<h2 {...css(docsGroupHeadingCss)}>Related</h2>
							<ul {...css(docListCss)}>
								<li data-rise style={{ '--rise': '2' } as CSSProperties}>
									<SiteLink
										href={docHref('local-mcp-tunnels')}
										className={relatedLinkClass}
									>
										<strong>Connect a home MCP server</strong>
										<span className={relatedSummaryClass}>
											Run a local MCP process (vault, CLI, or home devices) and
											connect it to Kody.
										</span>
									</SiteLink>
								</li>
								<li data-rise style={{ '--rise': '3' } as CSSProperties}>
									<SiteLink
										href={docHref('locked-mcp-server')}
										className={relatedLinkClass}
									>
										<strong>Lock an MCP server to a package</strong>
										<span className={relatedSummaryClass}>
											Keep a connected server's tools off execute and other
											packages.
										</span>
									</SiteLink>
								</li>
							</ul>
						</section>
					</>
				) : null}
			</section>
		),
	})
}

const connectPageCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	'--max-width': articleMeasure,
	'--min-width': '0',
	'--padding': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) 0 clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies TokenamiProperties

const connectEyebrowCss = {
	'--font-size': '0.8rem',
	'--font-weight': 650,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
	'--color': colors.primaryText,
} satisfies TokenamiProperties

const connectHintCss = {
	'--font-size': '0.95rem',
	'--color': colors.textMuted,
	'--max-width': '58ch',
} satisfies TokenamiProperties

const connectHeadProps = css(
	{
		'--display': 'grid',
		'--gap': spacing.sm,
	},
	pageHeadCss,
	{
		'--text-align': 'left',
		'--{&_h1}_margin': 0,
		'--{&_h1}_font-size': 'clamp(2.1rem, 5vw, 3rem)',
		'--{&>p}_margin': 0,
		'--{&>p:first-of-type}_font-size': connectEyebrowCss['--font-size'],
		'--{&>p:first-of-type}_font-weight': connectEyebrowCss['--font-weight'],
		'--{&>p:first-of-type}_letter-spacing':
			connectEyebrowCss['--letter-spacing'],
		'--{&>p:first-of-type}_text-transform':
			connectEyebrowCss['--text-transform'],
		'--{&>p:first-of-type}_color': connectEyebrowCss['--color'],
		'--{&>p:last-of-type}_font-size': connectHintCss['--font-size'],
		'--{&>p:last-of-type}_color': connectHintCss['--color'],
		'--{&>p:last-of-type}_max-width': connectHintCss['--max-width'],
		'--{&_a}_color': colors.primaryText,
		'--{&_a}_text-decoration': 'underline',
		'--{&_a}_text-underline-offset': '0.15em',
	},
)

const [relatedLinkClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_md) 0',
	'--text-decoration': 'none',
	'--color': 'currentColor',
	'--{&_strong}_font-size': '1.08rem',
	'--{&_strong}_font-weight': 700,
	'--{&_strong}_letter-spacing': '-0.012em',
	'--{&_strong}_color': 'var(--color_primary-text)',
})()

const [relatedSummaryClass] = css.compose({
	'--display': 'block',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.95rem',
	'--line-height': 1.5,
	'--max-width': '62ch',
})()
