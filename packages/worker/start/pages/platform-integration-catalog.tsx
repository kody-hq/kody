/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'

import { matchesSearchQuery } from '#client/search-filter.ts'
import {
	hostedMcpSetupHref,
	type HostedMcpPreset,
} from '#universal/hosted-mcp-presets.ts'
import {
	sectionTitleCss,
	descriptionCss,
} from '#universal/styles/style-primitives.ts'
import { SiteLink } from '../components/site-link.tsx'
import { ProviderMark } from '../components/provider-icons.tsx'
import type { PlatformIntegrationCatalogItem } from '#universal/oauth-connect.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

const catalogListCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fit, minmax(min(16rem, 100%), 1fr))',
	gap: spacing.sm,
}

const catalogLinkCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	padding: spacing.md,
	borderRadius: radius.lg,
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.surface,
	color: colors.text,
	textDecoration: 'none',
	'&:hover': { borderColor: colors.primary },
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '2px',
	},
}

/**
 * One-click connect links for discoverable (enabled + published) built-ins.
 * Callers render nothing when `items` is empty — the server only sends
 * published apps, so an all-draft deployment shows no catalog at all.
 */
export function renderPlatformIntegrationCatalog(input: {
	items: ReadonlyArray<PlatformIntegrationCatalogItem>
	testId: string
}) {
	return <ConnectionLinks {...input} kind="platform-integration" />
}

function HostedMcpCatalog({
	orgSlug,
	items,
}: {
	orgSlug: string
	items: ReadonlyArray<HostedMcpPreset>
}) {
	return (
		<ConnectionLinks
			kind="hosted-mcp"
			testId="integrations-hosted-catalog"
			items={items.map((preset) => ({
				slug: preset.name,
				provider: preset.name,
				label: preset.label,
				description: preset.description,
				connectHref: hostedMcpSetupHref(orgSlug, preset),
			}))}
		/>
	)
}

function ConnectionLinks(input: {
	items: ReadonlyArray<{
		slug: string
		provider: string
		label: string
		description: string | null
		connectHref: string
		logoPath?: string | null
		catalogLogoPath?: string | null
	}>
	kind: 'platform-integration' | 'hosted-mcp'
	testId: string
}) {
	return (
		<ul css={catalogListCss} data-testid={input.testId}>
			{input.items.map((item) => (
				<li key={item.slug} data-testid={`${input.kind}-${item.slug}`}>
					<SiteLink href={item.connectHref} css={catalogLinkCss}>
						<ProviderMark
							providerKey={item.provider}
							label={item.label}
							logoPath={item.logoPath}
							catalogLogoPath={item.catalogLogoPath}
							size="2.25rem"
						/>
						<span css={{ display: 'grid', gap: spacing.xs, minWidth: 0 }}>
							<span
								css={{
									fontWeight: typography.fontWeight.semibold,
									overflowWrap: 'anywhere',
								}}
							>
								Connect {item.label}
							</span>
							{item.description ? (
								<span
									css={{
										color: colors.textMuted,
										overflowWrap: 'anywhere',
										fontSize: typography.fontSize.sm,
									}}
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

export function renderIntegrationCatalogs(
	apps: ReadonlyArray<PlatformIntegrationCatalogItem>,
	hosted: ReadonlyArray<HostedMcpPreset> | null,
	search: string,
	orgSlug: string,
) {
	const platform = renderIntegrationsPlatformCatalog(apps, search)
	if (hosted === null) {
		return (
			<div css={{ display: 'grid', gap: spacing.xl, minWidth: 0 }}>
				{platform}
				<p css={descriptionCss} role="status">
					Hosted tools couldn’t load. Refresh the page to try again.
				</p>
			</div>
		)
	}
	const tools = hosted.filter((preset) =>
		matchesSearchQuery(search, [
			preset.name,
			preset.label,
			preset.description,
			preset.url,
		]),
	)
	if (!tools.length) return platform
	return (
		<div css={{ display: 'grid', gap: spacing.xl, minWidth: 0 }}>
			{platform}
			<section
				aria-labelledby="hosted-tools-title"
				css={{ display: 'grid', gap: spacing.lg }}
			>
				<div css={{ display: 'grid', gap: spacing.xs }}>
					<h2 id="hosted-tools-title" css={sectionTitleCss}>
						Tools hosted by providers
					</h2>
					<p css={descriptionCss}>
						Choose a service to use its tools in this workspace. Manage access
						under MCP servers. If a package asks for an OAuth account, use
						direct sign-in instead.
					</p>
				</div>
				<HostedMcpCatalog orgSlug={orgSlug} items={tools} />
			</section>
		</div>
	)
}

export function renderIntegrationsPlatformCatalog(
	platformCatalog: ReadonlyArray<PlatformIntegrationCatalogItem>,
	search: string,
) {
	const items = platformCatalog.filter((app) =>
		matchesSearchQuery(search, [
			app.label,
			app.provider,
			app.slug,
			app.description,
		]),
	)
	return items.length > 0 ? (
		<section css={{ display: 'grid', gap: spacing.lg }}>
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<h2 css={sectionTitleCss}>Connect with Kody</h2>
				<p css={descriptionCss}>
					Choose a service, sign in and review the permissions before you
					approve. You won’t need developer credentials.
				</p>
			</div>
			{renderPlatformIntegrationCatalog({
				items,
				testId: 'integrations-platform-catalog',
			})}
		</section>
	) : null
}
