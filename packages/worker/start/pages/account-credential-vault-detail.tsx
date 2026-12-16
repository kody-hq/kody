/** @jsxImportSource @emotion/react */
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
	const localReads =
		input.localReads?.credentialId === binding.id ? input.localReads : null
	return (
		<section aria-label={`${name} details`} css={{ minWidth: 0 }}>
			<div css={{ display: 'grid', gap: spacing.md, marginBottom: spacing.lg }}>
				<p css={mutedCss}>Custom secret provider · Org</p>
				<h1 css={pageTitleCss}>{name}</h1>
				<p css={descriptionCss}>
					Unlocked by <strong>{binding.doorSecretName}</strong> in{' '}
					{input.packageName}.
				</p>
				<div>
					<Button
						href={orgResourcePath(input.orgSlug, 'secret-providers')}
						variant="secondary"
					>
						Manage secret providers
					</Button>
				</div>
			</div>
			<CredentialDirectGrantsSection grants={input.directGrants} />
			<CredentialSection title="Advanced settings">
				<div css={fieldCss} id={fillPlacementAnchor}>
					<span css={fieldLabelCss}>Fill placement</span>
					<div css={{ display: 'grid', gap: spacing.xs }}>
						<CredentialFillPlacementEditor
							key={`${binding.id}:placement`}
							credentialId={binding.id}
							placement={binding.placement}
							orgSlug={input.orgSlug}
						/>
						<p css={mutedCss}>
							Applies to every request that uses a value from this vault. Only
							an owner can widen it here; code can only narrow it.
						</p>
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
