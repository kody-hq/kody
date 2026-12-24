/** @jsxImportSource @emotion/react */
import { renderBreakableName } from '../components/breakable-name.tsx'
import { Button } from '../components/button.tsx'
import { css } from '@emotion/react'
import { CredentialSection } from './credential-presentation.tsx'
import { CredentialDirectGrantsSection } from './account-credential-direct-grants.tsx'

import { CredentialFillPlacementEditor } from './account-credential-fill-placement-editor.tsx'
import {
	CredentialLocalReadsSection,
	CredentialLocalReadsUnavailable,
} from './account-credential-local-reads.tsx'

import { fillPlacementAnchor } from '#universal/credential-placement-approval.ts'
import type {
	CredentialDirectGrant,
	CredentialLocalReadsView,
	CredentialProviderBindingItem,
} from '#universal/credentials-list.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import {
	pageTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'

const mutedCss = css({ margin: 0, color: colors.textMuted })

/** A custom secret provider (vault) credential: who unlocks it and where its values may be sent. */
export function renderVaultCredentialDetail(input: {
	binding: CredentialProviderBindingItem
	directGrants?: ReadonlyArray<CredentialDirectGrant> | null
	packageName: string
	orgSlug: string
	localReads?: CredentialLocalReadsView | null
	/** The binding id whose local reads failed to load, if any. */
	localReadsUnavailableFor?: string | null
}) {
	const { binding } = input
	const name = binding.provider ?? binding.providerId
	const providersHref = orgResourcePath(input.orgSlug, 'secret-providers')
	const createKeySearch = new URLSearchParams({ binding: binding.id })
	const localReads =
		input.localReads?.credentialId === binding.id ? input.localReads : null
	return (
		<section aria-label={`${name} details`} css={{ minWidth: 0 }}>
			<div css={{ display: 'grid', gap: spacing.md, marginBottom: spacing.lg }}>
				<p css={mutedCss}>Custom secret provider · Org</p>
				<h1 css={[pageTitleCss, { overflowWrap: 'anywhere' }]}>
					{renderBreakableName(name)}
				</h1>
				<p css={descriptionCss}>
					Provider connection: The unlock token{' '}
					<strong>{binding.doorSecretName}</strong> in {input.packageName}{' '}
					unlocks access to the external vault.
				</p>
				<div>
					<Button href={providersHref} variant="secondary">
						Manage secret providers
					</Button>
				</div>
			</div>
			<CredentialDirectGrantsSection grants={input.directGrants} />
			<CredentialSection title="Advanced settings">
				<div css={fieldCss} id={fillPlacementAnchor}>
					<span css={fieldLabelCss}>Fill placement</span>
					<div css={{ display: 'grid', gap: spacing.xs }}>
						<p css={mutedCss}>
							<strong>Vault-wide defaults:</strong> Widening fill placement here
							widens permissions for every value fetched directly from this
							vault. Only an owner can widen it here; code can only narrow it.
						</p>
						<p css={mutedCss}>
							<strong>Individual vault-backed Keys:</strong> If only one item
							needs a different placement, such as request body fill, create a
							Key instead. A Key pins one vault item field to approved hosts and
							has its own fill placement. Each package also needs a grant for
							that item field.
						</p>
						<div>
							<Button
								href={`${providersHref}?${createKeySearch}#create-vault-key`}
								variant="secondary"
							>
								Create a vault-backed Key
							</Button>
						</div>
						<CredentialFillPlacementEditor
							key={`${binding.id}:placement`}
							credentialId={binding.id}
							placement={binding.placement}
							orgSlug={input.orgSlug}
						/>
					</div>
				</div>
			</CredentialSection>
			{localReads || input.localReadsUnavailableFor === binding.id ? (
				<CredentialSection
					title="Copying to a computer"
					summary={
						localReads ? (localReads.enabled ? 'On' : 'Off') : 'Could not load'
					}
				>
					{localReads ? (
						<CredentialLocalReadsSection
							key={`${binding.id}:local-reads`}
							view={localReads}
							orgSlug={input.orgSlug}
							vault
						/>
					) : (
						<CredentialLocalReadsUnavailable />
					)}
				</CredentialSection>
			) : null}
		</section>
	)
}
