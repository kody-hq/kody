/** @jsxImportSource @emotion/react */
import type {
	OAuthAuthorizeConsentOrg,
	OAuthConsentProfile,
} from '#universal/loader-data.ts'
import {
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Input, Select } from '../components/input.tsx'
import { Badge } from '../components/badge.tsx'
import { useState } from 'react'

export function AuthorizeProfileField(props: {
	profiles: ReadonlyArray<OAuthConsentProfile & { orgSlug?: string }>
	profileId: string
	onChange: (id: string) => void
}) {
	const [query, setQuery] = useState('')
	const filter = query.trim().toLowerCase()
	const selected = props.profiles.find(
		(profile) => profile.id === props.profileId,
	)
	const filtered = props.profiles.filter(
		(profile) =>
			profile.id === props.profileId ||
			`${profile.name} @${profile.orgSlug ?? ''}`
				.toLowerCase()
				.includes(filter),
	)
	if (!props.profiles.length)
		return <p css={descriptionCss}>No active agent profiles are available.</p>
	return (
		<div css={{ display: 'grid', gap: spacing.sm, minWidth: 0 }}>
			<label css={fieldCss}>
				<span css={fieldLabelCss}>Find an agent profile</span>
				<Input
					type="search"
					placeholder="Search profiles or workspaces"
					value={query}
					onChange={(event) => setQuery(event.currentTarget.value)}
				/>
			</label>
			<label css={{ ...fieldCss, minWidth: 0 }}>
				<span css={fieldLabelCss}>Connect as</span>
				<Select
					name="profile_id"
					value={props.profileId}
					onChange={(event) => props.onChange(event.currentTarget.value)}
					css={{ minWidth: 0, maxWidth: '100%' }}
				>
					<option value="">Choose an agent profile</option>
					{filtered.map((profile) => (
						<option key={profile.id} value={profile.id}>
							{`${'\u00a0\u00a0'.repeat(profile.depth)}${profile.name}${profile.orgSlug ? ` @${profile.orgSlug}` : ''} (${profile.grantCount} ${profile.grantCount === 1 ? 'grant' : 'grants'}${profile.expiresAt ? `, expires ${profile.expiresAt.slice(0, 10)} UTC` : ', no expiry'})`}
						</option>
					))}
				</Select>
			</label>
			{filtered.length === 0 ? (
				<p css={descriptionCss}>No matching profiles.</p>
			) : null}
			{selected?.orgSlug ? (
				<p css={descriptionCss}>
					<Badge>@{selected.orgSlug}</Badge> Profile access only
				</p>
			) : null}
		</div>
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
