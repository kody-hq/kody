import { css } from '@tokenami/css'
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
			{...css({
				'--display': 'flex',
				'--flex-wrap': 'wrap',
				'--align-items': 'baseline',
				'--column-gap': spacing.sm,
				'--row-gap': spacing.xs,
				'--min-width': '0',
				'--overflow-wrap': 'anywhere',
			})}
		>
			<strong>@{org.slug}</strong>
			{org.displayName ? (
				<span {...css(descriptionCss)}>{org.displayName}</span>
			) : null}
			{org.role ? <Badge>{org.role}</Badge> : null}
		</span>
	)
}

export const consentWorkspaceListCss = {
	'--max-height': '13.5rem',
	'--overflow-y': 'auto',
	'--list-style': 'none',
	'--margin': 0,
	'--padding': spacing.xs,
	'--display': 'grid',
	'--gap': spacing.xs,
}

export const consentDisclosureCss = css(nativeDisclosureCss, {
	'--{&>summary}_min-height': '0',
	'--{&>summary}_padding-block': spacing.xs,
	'--{&>summary}_font-size': typography.fontSize.sm,
	'--{&>summary}_color': colors.textMuted,
}).style

export const consentWorkspaceTabsCss = {
	'--width': '100%',
	'--{&>[role="tab"]}_flex': 1,
	'--max-30rem_flex-direction': 'column',
	'--max-30rem_{&>[role="tab"]}_width': '100%',
}

function ConsentWorkspaceList({
	orgs,
}: {
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>
}) {
	return (
		<ul {...css(consentWorkspaceListCss)}>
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
		<details {...css(consentDisclosureCss)}>
			<summary>{props.summary}</summary>
			<DedicatedConnectionHelp />
			<ConsentWorkspaceList orgs={props.orgs} />
		</details>
	)
}

function DedicatedConnectionHelp() {
	return (
		<p {...css(descriptionCss)}>
			Connect separately with <code>/mcp?org=&lt;slug&gt;</code>.
		</p>
	)
}

export function AllConsentWorkspaces(props: {
	included: ReadonlyArray<OAuthAuthorizeConsentOrg>
	excluded: ReadonlyArray<OAuthAuthorizeConsentOrg>
}) {
	return (
		<details {...css(consentDisclosureCss)}>
			<summary>
				{props.included.length} workspaces included · {props.excluded.length}{' '}
				excluded
			</summary>
			<div
				{...css({
					'--display': 'grid',
					'--gap': spacing.sm,
					'--grid-template-columns': props.excluded.length
						? 'repeat(2, minmax(0, 1fr))'
						: undefined,
					'--max-30rem_grid-template-columns': 'minmax(0, 1fr)',
				})}
			>
				<div>
					<p>Included workspaces</p>
					<ConsentWorkspaceList orgs={props.included} />
				</div>
				{props.excluded.length > 0 ? (
					<div>
						<p>Require a dedicated connection</p>
						<DedicatedConnectionHelp />
						<ConsentWorkspaceList orgs={props.excluded} />
					</div>
				) : null}
			</div>
		</details>
	)
}

export function LockedConsentWorkspace({ slug }: { slug: string }) {
	return (
		<p {...css(descriptionCss)} data-testid="oauth-authorize-org-locked">
			Workspace <Badge>@{slug}</Badge>{' '}
			<span data-testid="oauth-authorize-org-locked-reason">
				Locked by the connection link
			</span>
		</p>
	)
}
