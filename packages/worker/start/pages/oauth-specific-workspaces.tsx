import { css } from '@tokenami/css'
import { useState } from 'react'
import type { OAuthAuthorizeConsentOrg } from '#universal/loader-data.ts'
import { maxSelectedOrgs } from '#worker/orgs/oauth-grant.ts'
import {
	descriptionCss,
	fieldCss,
	visuallyHiddenCss,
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
		<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
			<label {...css(fieldCss)}>
				<span {...css(visuallyHiddenCss)}>Filter workspaces</span>
				<Input
					type="search"
					placeholder="Filter workspaces..."
					value={search}
					onChange={(event) => setSearch(event.currentTarget.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') event.preventDefault()
					}}
				/>
			</label>
			<div
				{...css({
					'--display': 'flex',
					'--justify-content': 'space-between',
					'--align-items': 'center',
				})}
				aria-live="polite"
			>
				<span {...css(descriptionCss)}>Choose up to {maxSelectedOrgs}</span>
				<Badge>
					{props.selected.length} of {props.orgs.length} selected
				</Badge>
			</div>
			{props.selected.map((slug) => (
				<input key={slug} type="hidden" name="workspace_org" value={slug} />
			))}
			{filtered.length ? (
				<ul {...css(consentWorkspaceListCss, { '--align-content': 'start' })}>
					{filtered.map((org) => {
						const checked = props.selected.includes(org.slug)
						return (
							<li key={org.slug}>
								<label
									{...css({
										'--display': 'flex',
										'--align-items': 'baseline',
										'--gap': spacing.sm,
									})}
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
				<p {...css(descriptionCss)}>No matching eligible workspaces.</p>
			)}
		</div>
	)
}
