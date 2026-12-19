/** @jsxImportSource @emotion/react */
import type { OAuthAuthorizeConsentOrg } from '#universal/loader-data.ts'
import {
	descriptionCss,
	nativeDisclosureCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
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
	maxHeight: '13.5rem',
	overflowY: 'auto' as const,
	listStyle: 'none',
	margin: 0,
	padding: spacing.xs,
	display: 'grid',
	gap: spacing.xs,
}

export const consentDisclosureCss = {
	...nativeDisclosureCss,
	'& > summary': {
		...nativeDisclosureCss['& > summary'],
		minHeight: 0,
		paddingBlock: spacing.xs,
		fontSize: typography.fontSize.sm,
		color: colors.textMuted,
	},
}

export const consentWorkspaceTabsCss = {
	width: '100%',
	'& > [role="tab"]': { flex: 1 },
	'@media (max-width: 30rem)': {
		flexDirection: 'column' as const,
		'& > [role="tab"]': { width: '100%' },
	},
}

function ConsentWorkspaceList({
	orgs,
}: {
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>
}) {
	return (
		<ul css={consentWorkspaceListCss}>
			{orgs.map((org) => (
				<li key={org.slug}>
					<ConsentWorkspaceLabel org={org} />
				</li>
			))}
		</ul>
	)
}

export function ConsentWorkspaceDisclosure(props: {
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>
	summary: string
}) {
	if (props.orgs.length === 0) return null
	return (
		<details css={consentDisclosureCss}>
			<summary>{props.summary}</summary>
			<ConsentWorkspaceList orgs={props.orgs} />
		</details>
	)
}

export function AllConsentWorkspaces(props: {
	included: ReadonlyArray<OAuthAuthorizeConsentOrg>
	excluded: ReadonlyArray<OAuthAuthorizeConsentOrg>
}) {
	return (
		<details css={consentDisclosureCss}>
			<summary>
				{props.included.length} workspaces included · {props.excluded.length}{' '}
				excluded
			</summary>
			<p>Included workspaces</p>
			<ConsentWorkspaceList orgs={props.included} />
			{props.excluded.length > 0 ? (
				<>
					<p>Require a dedicated connection</p>
					<ConsentWorkspaceList orgs={props.excluded} />
				</>
			) : null}
		</details>
	)
}

export function LockedConsentWorkspace({ slug }: { slug: string }) {
	return (
		<p css={descriptionCss} data-testid="oauth-authorize-org-locked">
			Workspace <Badge>@{slug}</Badge>{' '}
			<span data-testid="oauth-authorize-org-locked-reason">
				Locked by the connection link
			</span>
		</p>
	)
}
