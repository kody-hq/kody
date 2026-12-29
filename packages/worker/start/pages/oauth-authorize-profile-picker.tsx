/** @jsxImportSource @emotion/react */
import type {
	OAuthAuthorizeConsentOrg,
	OAuthConsentProfile,
} from '#universal/loader-data.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { ProfilePicker } from '../components/profile-picker.tsx'

export function AuthorizeProfileField(props: {
	profiles: ReadonlyArray<OAuthConsentProfile & { orgSlug?: string }>
	profileId: string
	onChange: (id: string) => void
}) {
	if (!props.profiles.length)
		return <p css={descriptionCss}>No active agent profiles are available.</p>
	return (
		<ProfilePicker
			label="Connect as"
			name="profile_id"
			searchPlaceholder="Search profiles or workspaces"
			profiles={props.profiles}
			value={props.profileId}
			onChange={props.onChange}
			describe={(profile) =>
				`${profile.grantCount} ${profile.grantCount === 1 ? 'grant' : 'grants'} · ${
					profile.expiresAt
						? `expires ${profile.expiresAt.slice(0, 10)} UTC`
						: 'no expiry'
				}`
			}
		/>
	)
}

export function workspaceConsentProfiles(
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>,
	pinnedSlug: string | null,
) {
	return orgs.flatMap((org) =>
		pinnedSlug && org.slug !== pinnedSlug
			? []
			: (org.profiles ?? []).map((profile) => ({
					...profile,
					orgSlug: org.slug,
				})),
	)
}
