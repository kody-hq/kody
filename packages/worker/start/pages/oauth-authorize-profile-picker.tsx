import { css } from '@tokenami/css'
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
import { Input } from '../components/input.tsx'
import { Radio } from '../components/choice-controls.tsx'
import { Badge } from '../components/badge.tsx'
import { useState } from 'react'
import { consentWorkspaceListCss } from './oauth-workspace-disclosure.tsx'

export function AuthorizeProfileField(props: {
	profiles: ReadonlyArray<OAuthConsentProfile & { orgSlug?: string }>
	profileId: string
	onChange: (id: string) => void
}) {
	const [query, setQuery] = useState('')
	const filter = query.trim().toLowerCase()
	const filtered = props.profiles.filter(
		(profile) =>
			profile.id === props.profileId ||
			`${profile.name} @${profile.orgSlug ?? ''}`
				.toLowerCase()
				.includes(filter),
	)
	if (!props.profiles.length)
		return (
			<p {...css(descriptionCss)}>No active agent profiles are available.</p>
		)
	return (
		<div
			{...css({ '--display': 'grid', '--gap': spacing.sm, '--min-width': '0' })}
		>
			<label {...css(fieldCss)}>
				<span {...css(fieldLabelCss)}>Find an agent profile</span>
				<Input
					type="search"
					placeholder="Search profiles or workspaces"
					value={query}
					onChange={(event) => setQuery(event.currentTarget.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') event.preventDefault()
					}}
				/>
			</label>
			<fieldset
				{...css({
					'--border': '0',
					'--margin': 0,
					'--padding': 0,
					'--min-width': '0',
				})}
			>
				<legend {...css(fieldLabelCss)}>Connect as</legend>
				<ul {...css(consentWorkspaceListCss)}>
					{filtered.map((profile) => (
						<li key={profile.id}>
							<label
								{...css({
									'--display': 'flex',
									'--align-items': 'center',
									'--flex-wrap': 'wrap',
									'--gap': spacing.sm,
								})}
							>
								<Radio
									name="profile_id"
									value={profile.id}
									checked={props.profileId === profile.id}
									onChange={() => props.onChange(profile.id)}
								/>
								<strong>{profile.name}</strong>
								{profile.orgSlug ? <Badge>@{profile.orgSlug}</Badge> : null}
								<span
									{...css(descriptionCss, { '--max-30rem_display': 'none' })}
								>
									{profile.grantCount}{' '}
									{profile.grantCount === 1 ? 'grant' : 'grants'}
									{profile.expiresAt
										? ` · expires ${profile.expiresAt.slice(0, 10)} UTC`
										: ' · no expiry'}
								</span>
							</label>
						</li>
					))}
				</ul>
			</fieldset>
			{filtered.length === 0 ? (
				<p {...css(descriptionCss)}>No matching profiles.</p>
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
