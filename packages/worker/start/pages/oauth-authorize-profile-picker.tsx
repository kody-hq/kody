/** @jsxImportSource @emotion/react */
import type { OAuthAuthorizeConsentOrg } from '#universal/loader-data.ts'
import { fieldCss, fieldLabelCss } from '#universal/styles/style-primitives.ts'
import { Select } from '../components/input.tsx'

export function oauthConsentProfiles(
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>,
	orgSlug: string | null,
) {
	return orgs.find((org) => org.slug === orgSlug)?.profiles ?? []
}

export function AuthorizeProfileField(props: {
	profiles: ReturnType<typeof oauthConsentProfiles>
	profileId: string
	onChange: (id: string) => void
}) {
	if (!props.profiles.length) return null
	return (
		<label css={{ ...fieldCss, minWidth: 0 }}>
			<span css={fieldLabelCss}>Connect as</span>
			<Select
				name="profile_id"
				value={props.profileId}
				onChange={(event) => props.onChange(event.currentTarget.value)}
				css={{ minWidth: 0, maxWidth: '100%' }}
			>
				<option value="">Full account (no profile)</option>
				{props.profiles.map((profile) => (
					<option key={profile.id} value={profile.id}>
						{`${'\u00a0\u00a0'.repeat(profile.depth)}${profile.name} (${profile.grantCount} ${profile.grantCount === 1 ? 'grant' : 'grants'}${profile.expiresAt ? `, expires ${profile.expiresAt.slice(0, 10)} UTC` : ', no expiry'})`}
					</option>
				))}
			</Select>
		</label>
	)
}
