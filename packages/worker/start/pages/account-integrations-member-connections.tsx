/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useParams } from '@tanstack/react-router'
import { settleConnectionResources } from '../connection-resource-settlement.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { buildConnectOauthHref } from '#universal/oauth-connect.ts'
import type {
	OrgAppMemberConnection,
	OrgAppMemberConnectionsData,
} from '#universal/loader-data.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	insetCardCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'
import {
	loadOrgAppMemberConnectionsFn,
	revokeOrgAppMemberConnectionFn,
} from '#start/server/org-member-connections'

export function OrgAppMemberConnections(props: {
	appSlug: string
	title?: string
	notFound?: ReactNode
}) {
	const { orgSlug } = useParams({ strict: false }) as { orgSlug?: string }
	const { appSlug, title = appSlug } = props
	const queryClient = useQueryClient()
	const { actorKey } = useMatchedPageScope()
	const connections = useQuery({
		queryKey: ['org-app-member-connections', orgSlug, appSlug],
		queryFn: () =>
			loadOrgAppMemberConnectionsFn({ data: { orgSlug: orgSlug!, appSlug } }),
		enabled: Boolean(orgSlug),
		retry: false,
		refetchOnWindowFocus: false,
	})
	const data: OrgAppMemberConnectionsData | null = connections.data ?? null
	const [actionMessage, setMessage] = useState<string | null>(null)
	const message =
		actionMessage ??
		(connections.error
			? connections.error instanceof Error
				? connections.error.message
				: 'Unable to load connections.'
			: null)
	const [armed, setArmed] = useState<string | null>(null)
	const [revoking, setRevoking] = useState<string | null>(null)
	async function reload() {
		await connections.refetch()
	}
	if (connections.isPending && orgSlug) return null
	if (!data?.teamOrg || (!data.canConnectOwn && !data.own))
		return props.notFound ?? null

	async function revoke(connection: OrgAppMemberConnection) {
		if (!orgSlug) return
		if (armed !== connection.credentialId) {
			setArmed(connection.credentialId)
			return
		}
		setArmed(null)
		setRevoking(connection.credentialId)
		setMessage(null)
		try {
			const result = await revokeOrgAppMemberConnectionFn({
				data: { orgSlug, credentialId: connection.credentialId },
			})
			setMessage(
				result.upstream === 'revoked' || result.upstream === 'already_invalid'
					? 'Removed your connection and revoked it with the provider.'
					: "Removed your connection. The provider did not confirm the revoke, so it may still list this app under your account's authorized apps.",
			)
			await Promise.all([
				reload(),
				// The page header counts the app's connections.
				settleConnectionResources(queryClient, actorKey, orgSlug, [
					'loadIntegrationsPage',
				]),
			])
		} catch (error) {
			setMessage(
				error instanceof Error
					? error.message
					: 'Unable to revoke that connection.',
			)
		} finally {
			setRevoking(null)
		}
	}

	function revokeButton(connection: OrgAppMemberConnection) {
		const confirming = armed === connection.credentialId
		return (
			<Button
				type="button"
				data-testid="revoke-member-connection"
				variant="danger"
				disabled={revoking === connection.credentialId}
				onBlur={() => setArmed(null)}
				onClick={() => void revoke(connection)}
				aria-label={`${confirming ? 'Confirm disconnect' : 'Disconnect'} your ${title} connection`}
			>
				{revoking === connection.credentialId
					? 'Disconnecting…'
					: confirming
						? 'Confirm disconnect'
						: 'Disconnect'}
			</Button>
		)
	}

	function row(connection: OrgAppMemberConnection) {
		return (
			<li
				key={connection.credentialId}
				css={{
					...insetCardCss,
					display: 'flex',
					flexWrap: 'wrap',
					alignItems: 'center',
					justifyContent: 'space-between',
					gap: spacing.sm,
					listStyle: 'none',
				}}
			>
				<div css={{ display: 'grid', gap: spacing.xs }}>
					<strong>You</strong>
					<span css={descriptionCss}>
						{connection.accountLabel ? `${connection.accountLabel} · ` : null}
						Connected {formatTimestampDate(connection.connectedAt)}
					</span>
				</div>
				{revokeButton(connection)}
			</li>
		)
	}

	return (
		<section
			css={{ display: 'grid', gap: spacing.sm }}
			data-testid="org-app-member-connections"
		>
			<h3 css={sectionTitleCss}>Members' own accounts</h3>
			<p css={descriptionCss}>
				Members can connect their own {title} account through this app. Each
				connection belongs to the member and works only in this org, only in
				their own runs. Your connection details are private. Leaving the org
				disconnects it from this organization.
			</p>
			{data.own ? (
				<ul css={{ display: 'grid', gap: spacing.sm, margin: 0, padding: 0 }}>
					{row(data.own)}
				</ul>
			) : null}
			{data.canConnectOwn ? (
				<Button
					href={buildConnectOauthHref({
						name: appSlug,
						appSlug,
						orgSlug,
						mode: 'personal',
					})}
					variant="primary"
					css={{
						display: 'inline-flex',
						justifySelf: 'start',
						textDecoration: 'none',
					}}
				>
					{data.own ? 'Reconnect your account' : 'Connect your own account'}
				</Button>
			) : null}
			{message ? (
				<p role="status" css={{ ...descriptionCss, color: colors.text }}>
					{message}
				</p>
			) : null}
		</section>
	)
}
