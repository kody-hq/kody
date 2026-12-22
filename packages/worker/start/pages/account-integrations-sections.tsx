/** @jsxImportSource @emotion/react */
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import type { ReactNode } from 'react'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { relocateAccountHref } from '#universal/org-pages.ts'
import type { AccountIntegrationsLoaderData } from '#universal/loader-data.ts'
import type { PlatformIntegrationCatalogItem } from '#universal/oauth-connect.ts'
import { docHref } from '#universal/docs-nav.ts'
import type { CSSObject } from '@emotion/react'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { ProviderIcon } from '../components/provider-icons.tsx'
import { renderIcon } from '../components/icon.tsx'
import { renderByokExplainer } from './byok-explainer.tsx'
import { renderPlatformIntegrationCatalog } from './platform-integration-catalog.tsx'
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
	cardCss,
	cardTitleCss,
	descriptionCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'
import { advancedDetailsCss } from './account-integrations-detail.tsx'

const providerCatalogGridCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fit, minmax(min(22rem, 100%), 1fr))',
	gap: spacing.md,
}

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
						>
							{submitting ? 'Approving…' : 'Approve'}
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
	setupIntro: string,
	orgSlug: string | null,
	platformCatalog: ReactNode,
) {
	return (
		<>
			{platformCatalog}

			<details
				css={advancedDetailsCss}
				data-testid="integrations-how-connections-work"
			>
				<summary>How connections work</summary>
				{renderByokExplainer({ image: 'keys' })}
			</details>

			<section css={{ display: 'grid', gap: spacing.lg }}>
				<div css={{ display: 'grid', gap: spacing.xs }}>
					<h2 css={sectionTitleCss}>Set up with your agent</h2>
					<p css={descriptionCss}>{setupIntro}</p>
				</div>

				<div css={providerCatalogGridCss}>
					{integrationProviderSuggestions.map((provider) => (
						<SetupCard
							key={provider.id}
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
					<SetupCard
						icon={PlugIcon()}
						name="Something else"
						tagline="If it has an API, your Kody can learn to use it."
						prompt={orgScopedAgentPrompt(
							buildCustomIntegrationSetupPrompt(),
							orgSlug,
						)}
						guideHref={null}
					/>
				</div>
			</section>
		</>
	)
}

/**
 * One provider: a fixed icon slot so every name lines up whatever the logo's
 * shape, the tagline, then the prompt and guide on one row.
 */
function SetupCard(props: {
	icon: ReactNode
	name: string
	tagline: string
	prompt: string
	guideHref: string | null
}) {
	return (
		<article css={setupCardCss}>
			<span aria-hidden="true" css={setupIconCss}>
				{props.icon}
			</span>
			<div css={{ display: 'grid', gap: spacing.sm, minWidth: 0 }}>
				<div css={{ display: 'grid', gap: '0.125rem' }}>
					<h3 css={[cardTitleCss, { fontSize: typography.fontSize.base }]}>
						{props.name}
					</h3>
					<p css={[descriptionCss, { fontSize: typography.fontSize.sm }]}>
						{props.tagline}
					</p>
				</div>
				<div css={setupActionsCss}>
					<CopyTextButton
						value={props.prompt}
						idleLabel="Copy setup prompt"
						variant="ghost"
						size="sm"
					/>
					{props.guideHref ? (
						<TextLink tone="muted" href={props.guideHref}>
							Setup guide
						</TextLink>
					) : null}
				</div>
			</div>
		</article>
	)
}

const setupCardCss = {
	...cardCss,
	display: 'grid',
	gridTemplateColumns: 'auto minmax(0, 1fr)',
	alignItems: 'start',
	gap: spacing.md,
	padding: spacing.md,
}

const setupIconCss = {
	display: 'inline-grid',
	placeItems: 'center',
	width: '1.75rem',
	height: '1.75rem',
	flex: 'none',
	'& > *': { maxWidth: '1.5rem', maxHeight: '1.5rem' },
}

const setupActionsCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.md,
}

export function renderIntegrationsPlatformCatalog(
	platformCatalog: ReadonlyArray<PlatformIntegrationCatalogItem>,
) {
	return platformCatalog.length > 0 ? (
		<section css={{ display: 'grid', gap: spacing.lg }}>
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<h2 css={sectionTitleCss}>Connect with Kody</h2>
				<p css={descriptionCss}>
					These use Kody's built-in OAuth apps, so there is nothing to set up
					first.
				</p>
			</div>
			{renderPlatformIntegrationCatalog({
				items: platformCatalog,
				testId: 'integrations-platform-catalog',
			})}
		</section>
	) : null
}
