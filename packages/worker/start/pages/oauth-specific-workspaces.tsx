/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import type { OAuthAuthorizeConsentOrg } from '#universal/loader-data.ts'
import { maxSelectedOrgs } from '#worker/orgs/oauth-grant.ts'
import {
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Badge } from '../components/badge.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Input } from '../components/input.tsx'
import {
	ConsentWorkspaceLabel,
	consentWorkspaceListCss,
} from './oauth-workspace-disclosure.tsx'

export function SpecificWorkspaces(props: {
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>
	selected: ReadonlyArray<string>
	onChange: (selection: Array<string>) => void
}) {
	const [search, setSearch] = useState('')
	const filtered = props.orgs.filter((org) =>
		`@${org.slug} ${org.displayName ?? ''}`
			.toLowerCase()
			.includes(search.trim().toLowerCase()),
	)
	return (
		<div css={{ display: 'grid', gap: spacing.sm }}>
			<label css={fieldCss}>
				<span css={fieldLabelCss}>Filter workspaces</span>
				<Input
					type="search"
					value={search}
					onChange={(event) => setSearch(event.currentTarget.value)}
				/>
			</label>
			<div aria-live="polite">
				<Badge>
					{props.selected.length} / {maxSelectedOrgs} selected
				</Badge>
			</div>
			{props.selected.map((slug) => (
				<input key={slug} type="hidden" name="workspace_org" value={slug} />
			))}
			{filtered.length ? (
				<ul
					css={{
						...consentWorkspaceListCss,
						height: '15rem',
						alignContent: 'start',
					}}
				>
					{filtered.map((org) => {
						const checked = props.selected.includes(org.slug)
						return (
							<li key={org.slug}>
								<label
									css={{
										display: 'flex',
										alignItems: 'baseline',
										gap: spacing.sm,
									}}
								>
									<Checkbox
										checked={checked}
										disabled={
											!checked && props.selected.length >= maxSelectedOrgs
										}
										onChange={() =>
											props.onChange(
												checked
													? props.selected.filter((slug) => slug !== org.slug)
													: [...props.selected, org.slug],
											)
										}
									/>
									<ConsentWorkspaceLabel org={org} />
								</label>
							</li>
						)
					})}
				</ul>
			) : (
				<p css={descriptionCss}>No matching eligible workspaces.</p>
			)}
		</div>
	)
}
