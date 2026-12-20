import { css } from '@tokenami/css'
import type { CredentialDirectGrant } from '#universal/credentials-list.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Section } from '../components/layout.tsx'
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
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				Org Owners and Admins have access through their roles. Only direct
				grants are listed below.
			</p>
			{grants.length === 0 ? (
				<p {...css({ '--margin': 0 })}>No direct grants.</p>
			) : (
				groups.map(([subjectType, label]) => {
					const rows = grants.filter(
						(grant) => grant.subjectType === subjectType,
					)
					if (rows.length === 0) return null
					const list = (
						<dl key={subjectType} {...css({ '--margin': 0 })}>
							{rows.map((grant) => (
								<div
									key={grant.id}
									{...css({
										'--display': 'flex',
										'--flex-wrap': 'wrap',
										'--justify-content': 'space-between',
										'--gap': spacing.xs,
										'--padding-block': spacing.xs,
										'--overflow-wrap': 'anywhere',
									})}
								>
									<dt>{grant.subjectLabel}</dt>
									<dd {...css({ '--margin': 0, '--color': colors.textMuted })}>
										{grant.preset
											? presetLabels[grant.preset]
											: `Custom: ${grant.permissions.join(', ')}`}
									</dd>
								</div>
							))}
						</dl>
					)
					return label ? (
						<Section key={subjectType} title={label}>
							{list}
						</Section>
					) : (
						list
					)
				})
			)}
		</CredentialSection>
	)
}
