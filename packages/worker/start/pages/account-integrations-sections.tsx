/** @jsxImportSource @emotion/react */
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import type { ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { relocateAccountHref } from '#universal/org-pages.ts'
import type { AccountIntegrationsLoaderData } from '#universal/loader-data.ts'
import type { PlatformIntegrationCatalogItem } from '#universal/oauth-connect.ts'
import { docHref } from '#universal/docs-nav.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { ProviderIcon } from '../components/provider-icons.tsx'
import { renderIcon } from '../components/icon.tsx'
import { matchesSearchQuery } from '#client/search-filter.ts'
import type { HostedMcpPreset } from '#universal/hosted-mcp-presets.ts'
import { ConnectionOptions } from './connection-options.tsx'
import {
	HostedMcpCatalog,
	renderPlatformIntegrationCatalog,
} from './platform-integration-catalog.tsx'
import { recordBodyCss } from './record-table.tsx'
import {
	buildCustomIntegrationSetupPrompt,
	buildIntegrationSetupPrompt,
	integrationProviderSuggestions,
} from '#client/routes/integration-provider-catalog.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	cardTitleCss,
	descriptionCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'
import { advancedDetailsCss } from './account-integrations-detail.tsx'

function PlugIcon() {
	return renderIcon('plug', { size: '1.25em' })
}

export function renderApprovalCard(props: {
	currentHref: string
	approval: NonNullable<AccountIntegrationsLoaderData['approval']>
	submitting: boolean
	onApprove: () => void
}) {
	const { approval, submitting, onApprove } = props
	return (
		<section
			data-testid="integration-approval-card"
			css={{
				display: 'grid',
				gap: spacing.md,
				padding: spacing.lg,
				borderRadius: radius.lg,
				border: `1px solid ${colors.primary}`,
				backgroundColor: colors.primarySoftest,
			}}
		>
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<h2
					css={{
						margin: 0,
						fontSize: typography.fontSize.lg,
						fontWeight: typography.fontWeight.semibold,
						color: colors.text,
					}}
				>
					Approve integration access
				</h2>
				<p css={{ margin: 0, color: colors.textMuted }}>
					{approval.alreadyGranted ? (
						<>
							Package{' '}
							<strong css={{ color: colors.text }}>
								{approval.packageKodyId ?? approval.packageId}
							</strong>{' '}
							can already use integration <code>{approval.name}</code>
							{approval.usageMode === 'any' ? ' from any context.' : '.'}
						</>
					) : (
						<>
							Allow package{' '}
							<strong css={{ color: colors.text }}>
								{approval.packageKodyId ?? approval.packageId}
							</strong>{' '}
							to use integration <code>{approval.name}</code>.
						</>
					)}
				</p>
			</div>
			<div
				css={{
					display: 'flex',
					flexWrap: 'wrap',
					gap: spacing.xs,
				}}
			>
				{approval.alreadyGranted ? (
					<Button
						href={relocateAccountHref(
							'/account/integrations',
							props.currentHref,
						)}
						variant="primary"
						css={{ display: 'inline-flex', textDecoration: 'none' }}
					>
						Back to integrations
					</Button>
				) : (
					<>
						<Button
							type="button"
							data-testid="approve-integration-package"
							disabled={submitting}
							onClick={onApprove}
							variant="primary"
							pending={submitting}
							pendingLabel="Approving…"
						>
							Approve
						</Button>
						<Button
							href={relocateAccountHref(
								'/account/integrations',
								props.currentHref,
							)}
							variant="primary"
							css={{ display: 'inline-flex', textDecoration: 'none' }}
						>
							Cancel
						</Button>
					</>
				)}
			</div>
		</section>
	)
}

export function renderRecordNotFound(kind: 'connection' | 'integration') {
	return (
		<div
			css={{ ...recordBodyCss, gap: spacing.sm }}
			data-testid={`${kind}-not-found`}
		>
			<h2
				css={{
					margin: 0,
					fontSize: typography.fontSize.lg,
					fontWeight: typography.fontWeight.semibold,
					color: colors.text,
				}}
			>
				{kind === 'connection'
					? 'Connection not found'
					: 'Integration not found'}
			</h2>
			<p css={{ margin: 0, color: colors.textMuted }}>
				{kind === 'connection'
					? 'This connection does not exist for this account or is unavailable.'
					: 'This integration does not exist for this account or is unavailable.'}
			</p>
		</div>
	)
}

export function renderIntegrationsSetupSections(
	search: string,
	orgSlug: string | null,
	platformCatalog: ReactNode,
) {
	const suggestions = integrationProviderSuggestions.filter((provider) =>
		matchesSearchQuery(search, [provider.id, provider.name, provider.tagline]),
	)
	return (
		<>
			{platformCatalog}

			<details
				css={advancedDetailsCss}
				data-testid="integrations-how-connections-work"
			>
				<summary>How connections work</summary>
				<ConnectionOptions />
			</details>

			<section css={{ display: 'grid', gap: spacing.lg }}>
				<div css={{ display: 'grid', gap: spacing.xs }}>
					<h2 css={sectionTitleCss}>More ways to connect</h2>
					<p css={descriptionCss}>
						Open a setup guide or copy a prompt to ask your agent for help.
					</p>
				</div>

				<ul css={setupListCss}>
					{suggestions.map((provider) => (
						<SetupRow
							key={provider.id}
							id={provider.id}
							icon={<ProviderIcon providerId={provider.id} />}
							name={provider.name}
							tagline={provider.tagline}
							prompt={orgScopedAgentPrompt(
								buildIntegrationSetupPrompt(provider),
								orgSlug,
							)}
							guideHref={
								provider.guideSlug ? docHref(provider.guideSlug) : null
							}
						/>
					))}
					<SetupRow
						id="custom"
						icon={PlugIcon()}
						name="Something else"
						tagline="Check what a different service supports."
						prompt={orgScopedAgentPrompt(
							buildCustomIntegrationSetupPrompt(),
							orgSlug,
						)}
						guideHref={null}
					/>
				</ul>
			</section>
		</>
	)
}

/**
 * One provider on one row: logo, name over tagline, then icon buttons for the
 * prompt and the guide. The section intro says what the copied prompt is for.
 */
function SetupRow(props: {
	id: string
	icon: ReactNode
	name: string
	tagline: string
	prompt: string
	guideHref: string | null
}) {
	return (
		<li css={setupRowCss}>
			<span aria-hidden="true" css={setupIconCss}>
				{props.icon}
			</span>
			<div css={{ minWidth: 0 }}>
				<h3 css={[cardTitleCss, { fontSize: typography.fontSize.base }]}>
					{props.name}
				</h3>
				<p css={[descriptionCss, { fontSize: typography.fontSize.sm }]}>
					{props.tagline}
				</p>
			</div>
			<div css={{ display: 'flex', gap: spacing.xs }}>
				{props.guideHref ? (
					<ControlTooltip
						trigger={
							<Button
								href={props.guideHref}
								variant="ghost"
								size="sm"
								iconOnly
								aria-label={`${props.name} setup guide`}
							>
								{renderIcon('book', { size: '1rem' })}
							</Button>
						}
					>
						Setup guide
					</ControlTooltip>
				) : null}
				<CopyTextButton
					value={props.prompt}
					iconOnly
					ariaLabel={`Copy ${props.name} setup prompt`}
					tooltip={{
						id: `setup-prompt-${props.id}`,
						align: 'end',
						text: 'Copy setup prompt',
					}}
				/>
			</div>
		</li>
	)
}

const setupListCss = {
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fill, minmax(min(20rem, 100%), 1fr))',
	columnGap: spacing.lg,
	margin: 0,
	padding: 0,
	listStyle: 'none',
}

const setupRowCss = {
	display: 'grid',
	gridTemplateColumns: 'auto minmax(0, 1fr) auto',
	alignItems: 'center',
	gap: spacing.md,
	paddingBlock: spacing.sm,
	borderBottom: `1px solid ${colors.borderSubtle}`,
}

const setupIconCss = {
	display: 'inline-grid',
	placeItems: 'center',
	width: '1.75rem',
	height: '1.75rem',
	flex: 'none',
	'& > *': { maxWidth: '1.25rem', maxHeight: '1.25rem' },
}

export function renderIntegrationCatalogs(
	apps: ReadonlyArray<PlatformIntegrationCatalogItem>,
	hosted: ReadonlyArray<HostedMcpPreset>,
	search: string,
	orgSlug: string,
) {
	const tools = hosted.filter((preset) =>
		matchesSearchQuery(search, [
			preset.name,
			preset.label,
			preset.description,
			preset.url,
		]),
	)
	const platform = renderIntegrationsPlatformCatalog(apps, search)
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
						Use the tools a service offers in this workspace. Manage them under
						MCP servers. For direct access to a service’s API, connect it
						separately.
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
