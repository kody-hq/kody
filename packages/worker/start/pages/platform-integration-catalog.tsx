import { css, type TokenamiProperties } from '@tokenami/css'
import { SiteLink } from '../components/site-link.tsx'
import { ProviderMark } from '../components/provider-icons.tsx'
import type { PlatformIntegrationCatalogItem } from '#universal/oauth-connect.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

const catalogListCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fit, minmax(min(16rem, 100%), 1fr))',
	'--gap': spacing.sm,
}

const [catalogLinkClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md)',
	'--border-radius': 'var(--radius_lg)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--hover_border-color': 'var(--color_primary)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
})()

/**
 * One-click connect links for discoverable (enabled + published) built-ins.
 * Callers render nothing when `items` is empty — the server only sends
 * published apps, so an all-draft deployment shows no catalog at all.
 */
export function renderPlatformIntegrationCatalog(input: {
	items: ReadonlyArray<PlatformIntegrationCatalogItem>
	testId: string
}) {
	return (
		<ul {...css(catalogListCss)} data-testid={input.testId}>
			{input.items.map((item) => (
				<li key={item.slug} data-testid={`platform-integration-${item.slug}`}>
					<SiteLink href={item.connectHref} className={catalogLinkClass}>
						<ProviderMark
							providerKey={item.provider}
							label={item.label}
							logoPath={item.logoPath}
							catalogLogoPath={item.catalogLogoPath}
							size="2.25rem"
						/>
						<span
							{...css({
								'--display': 'grid',
								'--gap': spacing.xs,
								'--min-width': '0',
							})}
						>
							<span
								{...css({ '--font-weight': typography.fontWeight.semibold })}
							>
								Connect {item.label}
							</span>
							{item.description ? (
								<span
									{...css({
										'--color': colors.textMuted,
										'--font-size': typography.fontSize.sm,
									})}
								>
									{item.description}
								</span>
							) : null}
						</span>
					</SiteLink>
				</li>
			))}
		</ul>
	)
}
