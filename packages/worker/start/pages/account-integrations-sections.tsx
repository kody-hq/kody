import { css, type TokenamiProperties } from '@tokenami/css'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import type { ReactNode } from 'react'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { relocateAccountHref } from '#universal/org-pages.ts'
import type { AccountIntegrationsLoaderData } from '#universal/loader-data.ts'
import type { PlatformIntegrationCatalogItem } from '#universal/oauth-connect.ts'
import { routes } from '#universal/routes.ts'
import { docHref } from '#universal/docs-nav.ts'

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

const providerCatalogGridCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fit, minmax(min(22rem, 100%), 1fr))',
	'--gap': spacing.lg,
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
			{...css({
				'--display': 'grid',
				'--gap': spacing.md,
				'--padding': spacing.lg,
				'--border-radius': radius.lg,
				'--border': `1px solid ${colors.primary}`,
				'--background-color': colors.primarySoftest,
			})}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2
					{...css({
						'--margin': 0,
						'--font-size': typography.fontSize.lg,
						'--font-weight': typography.fontWeight.semibold,
						'--color': colors.text,
					})}
				>
					Approve integration access
				</h2>
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					{approval.alreadyGranted ? (
						<>
							Package{' '}
							<strong {...css({ '--color': colors.text })}>
								{approval.packageKodyId ?? approval.packageId}
							</strong>{' '}
							can already use integration <code>{approval.name}</code>
							{approval.usageMode === 'any' ? ' from any context.' : '.'}
						</>
					) : (
						<>
							Allow package{' '}
							<strong {...css({ '--color': colors.text })}>
								{approval.packageKodyId ?? approval.packageId}
							</strong>{' '}
							to use integration <code>{approval.name}</code>.
						</>
					)}
				</p>
			</div>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.xs,
				})}
			>
				{approval.alreadyGranted ? (
					<Button
						href={relocateAccountHref(
							'/account/integrations',
							props.currentHref,
						)}
						variant="primary"
						{...css({
							'--display': 'inline-flex',
							'--text-decoration': 'none',
						})}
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
							{...css({
								'--display': 'inline-flex',
								'--text-decoration': 'none',
							})}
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
			{...css(recordBodyCss, { '--gap': spacing.sm })}
			data-testid={`${kind}-not-found`}
		>
			<h2
				{...css({
					'--margin': 0,
					'--font-size': typography.fontSize.lg,
					'--font-weight': typography.fontWeight.semibold,
					'--color': colors.text,
				})}
			>
				{kind === 'connection'
					? 'Connection not found'
					: 'Integration not found'}
			</h2>
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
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
				{...css(advancedDetailsCss)}
				data-testid="integrations-how-connections-work"
			>
				<summary>How connections work</summary>
				{renderByokExplainer({ image: 'keys' })}
			</details>

			<section {...css({ '--display': 'grid', '--gap': spacing.lg })}>
				<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
					<h2 {...css(sectionTitleCss)}>Set up with your agent</h2>
					<p {...css(descriptionCss)}>{setupIntro}</p>
				</div>

				<div {...css(providerCatalogGridCss)}>
					{integrationProviderSuggestions.map((provider) => (
						<article key={provider.id} {...css(cardCss)}>
							<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
								<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
									<h3
										{...css(cardTitleCss, {
											'--display': 'flex',
											'--align-items': 'center',
											'--gap': spacing.sm,
										})}
									>
										<ProviderIcon providerId={provider.id} />
										{provider.name}
									</h3>
									<p {...css(descriptionCss)}>{provider.tagline}</p>
									{provider.guideSlug ? (
										<p
											{...css({
												'--margin': 0,
												'--font-size': typography.fontSize.sm,
											})}
										>
											<TextLink href={docHref(provider.guideSlug)}>
												Setup guide
											</TextLink>
										</p>
									) : null}
								</div>
								<div>
									<CopyTextButton
										value={orgScopedAgentPrompt(
											buildIntegrationSetupPrompt(provider),
											orgSlug,
										)}
										idleLabel="Copy setup prompt"
										variant="ghost"
										size="sm"
									/>
								</div>
							</div>
						</article>
					))}

					<article {...css(cardCss)}>
						<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
							<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
								<h3
									{...css(cardTitleCss, {
										'--display': 'flex',
										'--align-items': 'center',
										'--gap': spacing.sm,
									})}
								>
									{PlugIcon()}
									Something else
								</h3>
								<p {...css(descriptionCss)}>
									If it has an API, your Kody can learn to use it.
								</p>
							</div>
							<div>
								<CopyTextButton
									value={orgScopedAgentPrompt(
										buildCustomIntegrationSetupPrompt(),
										orgSlug,
									)}
									idleLabel="Copy setup prompt"
									variant="ghost"
									size="sm"
								/>
							</div>
						</div>
					</article>
				</div>
			</section>
		</>
	)
}

export function renderIntegrationsPlatformCatalog(
	platformCatalog: ReadonlyArray<PlatformIntegrationCatalogItem>,
) {
	return platformCatalog.length > 0 ? (
		<section {...css({ '--display': 'grid', '--gap': spacing.lg })}>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2 {...css(sectionTitleCss)}>Connect with Kody</h2>
				<p {...css(descriptionCss)}>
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
