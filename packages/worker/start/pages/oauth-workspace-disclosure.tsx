/** @jsxImportSource @emotion/react */
import type { OAuthAuthorizeConsentOrg } from '#universal/loader-data.ts'
import {
	descriptionCss,
	nativeDisclosureCss,
} from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Badge } from '../components/badge.tsx'

export function ConsentWorkspaceLabel({
	org,
}: {
	org: OAuthAuthorizeConsentOrg
}) {
	return (
		<span
			css={{
				display: 'flex',
				flexWrap: 'wrap',
				alignItems: 'baseline',
				columnGap: spacing.sm,
				rowGap: spacing.xs,
				minWidth: 0,
				overflowWrap: 'anywhere',
			}}
		>
			<strong>@{org.slug}</strong>
			{org.displayName ? (
				<span css={descriptionCss}>{org.displayName}</span>
			) : null}
			{org.role ? <Badge>{org.role}</Badge> : null}
		</span>
	)
}

export const consentWorkspaceListCss = {
	maxHeight: '15rem',
	overflowY: 'auto' as const,
	listStyle: 'none',
	margin: 0,
	padding: spacing.xs,
	display: 'grid',
	gap: spacing.sm,
}

export function ConsentWorkspaceDisclosure(props: {
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>
	summary: string
}) {
	if (props.orgs.length === 0)
		return <p css={descriptionCss}>{props.summary}</p>
	return (
		<details css={nativeDisclosureCss}>
			<summary>{props.summary}</summary>
			<ul css={consentWorkspaceListCss}>
				{props.orgs.map((org) => (
					<li key={org.slug}>
						<ConsentWorkspaceLabel org={org} />
					</li>
				))}
			</ul>
		</details>
	)
}
