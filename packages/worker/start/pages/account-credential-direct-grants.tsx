/** @jsxImportSource @emotion/react */
import type { CredentialDirectGrant } from '#universal/credentials-list.ts'
import { fieldLabelCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { CredentialSection } from './credential-presentation.tsx'

const groups = [
	['user', 'Individuals'],
	['team', 'Teams'],
	['profile', 'Agent profiles'],
	['org', null],
] as const

const presetLabels = {
	use: 'Use',
	contribute: 'Contribute',
	manage: 'Manage',
}

export function CredentialDirectGrantsSection({
	grants,
}: {
	grants?: ReadonlyArray<CredentialDirectGrant> | null
}) {
	if (!grants) return null
	return (
		<CredentialSection
			title="Who has access"
			summary={`${grants.length} direct ${grants.length === 1 ? 'grant' : 'grants'}`}
		>
			<p css={{ margin: 0, color: colors.textMuted }}>
				Org Owners and Admins have access through their roles. Only direct
				grants are listed below.
			</p>
			{grants.length === 0 ? (
				<p css={{ margin: 0 }}>No direct grants.</p>
			) : (
				groups.map(([subjectType, label]) => {
					const rows = grants.filter(
						(grant) => grant.subjectType === subjectType,
					)
					if (rows.length === 0) return null
					return (
						<div key={subjectType}>
							{label ? (
								<h3 css={[fieldLabelCss, { margin: 0 }]}>{label}</h3>
							) : null}
							<dl css={{ margin: 0 }}>
								{rows.map((grant) => (
									<div
										key={grant.id}
										css={{
											display: 'flex',
											flexWrap: 'wrap',
											justifyContent: 'space-between',
											gap: spacing.xs,
											paddingBlock: spacing.xs,
											overflowWrap: 'anywhere',
										}}
									>
										<dt>{grant.subjectLabel}</dt>
										<dd css={{ margin: 0, color: colors.textMuted }}>
											{grant.preset
												? presetLabels[grant.preset]
												: `Custom: ${grant.permissions.join(', ')}`}
										</dd>
									</div>
								))}
							</dl>
						</div>
					)
				})
			)}
		</CredentialSection>
	)
}
