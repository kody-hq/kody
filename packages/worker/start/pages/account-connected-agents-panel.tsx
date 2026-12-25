/** @jsxImportSource @emotion/react */
import { Disclosure } from '../components/disclosure.tsx'
import { Button } from '../components/button.tsx'
import { Badge } from '../components/badge.tsx'
import { publicAsset } from '../public-assets.ts'
import { toast } from '#client/toast.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	useMutation,
	useMutationState,
	useQueryClient,
} from '@tanstack/react-query'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	connectedAgentMutationOptions,
	connectedAgentTokenMutationOptions,
	type ConnectedAgentRevoke,
	type ConnectedAgentTokenRevoke,
} from '../connected-agent-mutation.ts'
import { useState, type ReactNode } from 'react'
import type { CSSObject } from '@emotion/react'
import { SiteLink } from '../components/site-link.tsx'
import {
	AccountManagementPanel,
	TimestampValue,
	accountActionsCss,
} from './account-management-components.tsx'
import {
	accountConnectionsNewHref,
	isAccountConnectionAgent,
} from '#universal/account-connections.ts'
import {
	connectedAgentConnectionLabel,
	connectedAgentProfileLabels,
	connectedAgentScopeLabels,
	groupConnectedAgents,
} from '#universal/connected-mcp-agents.ts'
import type {
	AccountAgentApiTokenListItem,
	AccountConnectedAgentsLoaderData,
} from '#universal/loader-data.ts'
import { renderIcon } from '../components/icon.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	getLogoWellCss,
	getSwapLabelCss,
} from '#universal/styles/style-primitives.ts'

export function useAccountConnectedAgents(
	initialPayload: AccountConnectedAgentsLoaderData,
) {
	const queryClient = useQueryClient()
	const { actorKey, orgSlug, pageLocation } = useMatchedPageScope()
	const capture = useSubmitterScope()
	const pending = useMutationState({
		filters: {
			mutationKey: ['connectedAgents', actorKey, orgSlug],
			exact: true,
			status: 'pending',
		},
		select: (mutation) => mutation.state.variables as ConnectedAgentRevoke,
	})
	const agents = initialPayload.agents.filter(
		(agent) => !pending.some((write) => write.clientId === agent.clientId),
	)
	const pendingTokens = useMutationState({
		filters: {
			mutationKey: ['connectedAgentTokens', actorKey, orgSlug],
			exact: true,
			status: 'pending',
		},
		select: (mutation) => mutation.state.variables as ConnectedAgentTokenRevoke,
	})
	const agentTokens = initialPayload.agentTokens.filter(
		(token) => !pendingTokens.some((write) => write.tokenId === token.id),
	)
	const currentHref = pageLocation.href
	const [revokeArmed, setRevokeArmed] = useState<string | null>(null)
	const mutation = useMutation({
		mutationKey: ['connectedAgents', actorKey, orgSlug],
		...connectedAgentMutationOptions(queryClient),
	})
	const tokenMutation = useMutation({
		mutationKey: ['connectedAgentTokens', actorKey, orgSlug],
		...connectedAgentTokenMutationOptions(queryClient),
	})
	function revokeAgentToken(tokenId: string) {
		setRevokeArmed(null)
		const isCurrent = capture()
		tokenMutation.mutate(
			{ tokenId, orgSlug, actorKey },
			{
				onSuccess: () => {
					if (isCurrent()) toast.success('Agent API token revoked.')
				},
				onError: (error) => {
					if (isCurrent()) toast.error(error.message)
				},
			},
		)
	}
	function revokeAgent(clientId: string) {
		setRevokeArmed(null)
		const isCurrent = capture()
		mutation.mutate(
			{ clientId, orgSlug, actorKey },
			{
				onSuccess: () => {
					if (isCurrent()) toast.success('Agent disconnected.')
				},
				onError: (error) => {
					if (isCurrent()) toast.error(error.message)
				},
			},
		)
	}

	return {
		revokeAgent,
		/** Current list after optimistic revokes — Add connection marks use this. */
		listAgents() {
			return agents
		},
		/** `actions` renders under the list (the Connections list page puts Add connection there). */
		render(options?: { actions?: ReactNode }) {
			const groups = groupConnectedAgents(agents)
			return (
				<AccountManagementPanel
					title="Connected agents"
					description="AI hosts and agent API tokens you approved for this organization."
					ariaLabel="Connected agents"
				>
					{groups.length > 0 ? (
						<ul
							css={{
								listStyle: 'none',
								padding: 0,
								margin: 0,
								display: 'grid',
								gap: spacing.md,
							}}
						>
							{groups.map((group) => (
								<li
									key={group.label}
									data-testid="connected-agent-group"
									data-agent-label={group.label}
									css={groupItemCss}
								>
									<details css={groupDetailsCss}>
										<summary css={groupSummaryCss}>
											<ConnectedAgentMark icon={group.icon} />
											<span
												css={{
													fontWeight: typography.fontWeight.medium,
													color: colors.text,
												}}
											>
												{group.label}
											</span>
											{group.members.length > 1 ? (
												<>
													<span
														aria-hidden="true"
														css={{
															color: colors.textMuted,
															fontSize: typography.fontSize.sm,
														}}
													>
														({group.members.length})
													</span>
													<span className="visually-hidden">
														{`${group.members.length} connections`}
													</span>
												</>
											) : null}
											<span
												css={{
													color: colors.textMuted,
													fontSize: typography.fontSize.sm,
												}}
											>
												Last used{' '}
												<TimestampValue
													value={group.lastUsedAt}
													fallback="unknown"
												/>
												{' · '}
												Connected{' '}
												<TimestampValue
													value={group.connectedAt}
													fallback="at an unknown time"
												/>
											</span>
										</summary>
										<ul
											css={{
												listStyle: 'none',
												padding: 0,
												margin: 0,
												display: 'grid',
												gap: spacing.sm,
											}}
										>
											{group.members.map((agent) => {
												const revokeIsArmed = revokeArmed === agent.clientId
												const connectionLabel = connectedAgentConnectionLabel(
													agent.clientId,
												)
												const revokeName =
													group.members.length > 1
														? `${agent.label} (${connectionLabel})`
														: agent.label
												const revokeScope = agent.grantScopes?.some(
													(scope) => scope.mode !== 'single',
												)
													? ' from all workspaces'
													: ''
												return (
													<li
														key={agent.clientId}
														data-testid="connected-agent-connection"
														data-client-id={agent.clientId}
														css={connectionRowCss}
													>
														<span
															css={{
																display: 'grid',
																gridTemplateColumns: 'minmax(0, 1fr)',
																gap: spacing.xs,
															}}
														>
															<code
																title={agent.clientId}
																css={{
																	color: colors.text,
																	fontSize: typography.fontSize.sm,
																	overflowWrap: 'anywhere',
																}}
															>
																{connectionLabel}
															</code>
															<div
																css={{
																	display: 'flex',
																	flexWrap: 'wrap',
																	gap: spacing.xs,
																}}
															>
																{connectedAgentScopeLabels(agent, orgSlug).map(
																	(scope) => (
																		<Badge key={scope} css={connectionBadgeCss}>
																			{scope}
																		</Badge>
																	),
																)}
																{connectedAgentProfileLabels(agent).map(
																	(profile) => (
																		<Badge
																			key={profile}
																			css={connectionBadgeCss}
																		>
																			{profile}
																		</Badge>
																	),
																)}
															</div>
															<span
																css={{
																	color: colors.textMuted,
																	fontSize: typography.fontSize.sm,
																}}
															>
																Last used{' '}
																<TimestampValue
																	value={agent.lastUsedAt}
																	fallback="unknown"
																/>
															</span>
															<span
																css={{
																	color: colors.textMuted,
																	fontSize: typography.fontSize.sm,
																}}
															>
																Connected{' '}
																<TimestampValue
																	value={agent.connectedAt}
																	fallback="at an unknown time"
																/>
															</span>
														</span>
														<Button
															type="button"
															aria-label={
																revokeIsArmed
																	? `Confirm revoke ${revokeName}${revokeScope}`
																	: `Revoke ${revokeName}${revokeScope}`
															}
															variant="danger"
															css={[
																dangerButtonCss,
																revokeScope && {
																	maxWidth: '10rem',
																	'& > [data-swap-label]': {
																		whiteSpace: 'normal',
																	},
																},
															]}
															onBlur={() => setRevokeArmed(null)}
															onClick={() => {
																if (revokeIsArmed) {
																	setRevokeArmed(null)
																	void revokeAgent(agent.clientId)
																} else setRevokeArmed(agent.clientId)
															}}
														>
															<span
																data-swap-label
																data-active={revokeIsArmed ? undefined : true}
																aria-hidden={revokeIsArmed ? 'true' : undefined}
															>
																Revoke{revokeScope}
															</span>
															<span
																data-swap-label
																data-active={revokeIsArmed ? true : undefined}
																aria-hidden={revokeIsArmed ? undefined : 'true'}
															>
																Confirm revoke{revokeScope}
															</span>
														</Button>
													</li>
												)
											})}
										</ul>
									</details>
									{isAccountConnectionAgent(group.kind) ? (
										<SiteLink
											href={accountConnectionsNewHref(group.kind, currentHref)}
											data-testid="connected-agent-view-steps"
											data-agent-kind={group.kind}
											resetScroll={false}
											css={viewStepsLinkCss}
										>
											View connect steps
										</SiteLink>
									) : null}
								</li>
							))}
						</ul>
					) : agentTokens.length > 0 ? null : (
						<p css={{ color: colors.textMuted, margin: 0 }}>
							No agents have authorized yet. Connect one from onboarding or your
							MCP host.
						</p>
					)}
					{agentTokens.length > 0 ? (
						<AgentApiTokenList
							tokens={agentTokens}
							revokeArmed={revokeArmed}
							setRevokeArmed={setRevokeArmed}
							onRevoke={revokeAgentToken}
						/>
					) : null}
					{groups.length > 0 ? (
						<Disclosure summary="About this list" tone="muted">
							<p css={{ color: colors.textMuted, margin: 0 }}>
								Same-named hosts are grouped, and labels are best-effort from
								the host name or redirect. Being connected does not block a
								reconnect: use View connect steps for a second login, a new
								machine, or a reinstall.
							</p>
						</Disclosure>
					) : null}
					{options?.actions ? (
						<div css={accountActionsCss}>{options.actions}</div>
					) : null}
				</AccountManagementPanel>
			)
		},
	}
}

/**
 * API tokens an auth.md agent claim minted (`POST /agent/claim`). They are
 * not OAuth grants, so they get their own rows; revoking one revokes the
 * token itself.
 */
function AgentApiTokenList({
	tokens,
	revokeArmed,
	setRevokeArmed,
	onRevoke,
}: {
	tokens: ReadonlyArray<AccountAgentApiTokenListItem>
	revokeArmed: string | null
	setRevokeArmed: (value: string | null) => void
	onRevoke: (tokenId: string) => void
}) {
	return (
		<section
			aria-label="Agent API tokens"
			data-testid="connected-agent-tokens"
			css={{ display: 'grid', gap: spacing.sm }}
		>
			<h3
				css={{
					margin: 0,
					fontSize: typography.fontSize.sm,
					fontWeight: typography.fontWeight.medium,
					color: colors.text,
				}}
			>
				Agent API tokens
			</h3>
			<p
				css={{
					margin: 0,
					color: colors.textMuted,
					fontSize: typography.fontSize.sm,
				}}
			>
				Tokens you approved for agents that connected with a code. Revoking one
				stops that agent on its next request.
			</p>
			<ul
				css={{
					listStyle: 'none',
					padding: 0,
					margin: 0,
					display: 'grid',
					gap: spacing.sm,
				}}
			>
				{tokens.map((token) => {
					const armKey = `token:${token.id}`
					const revokeIsArmed = revokeArmed === armKey
					const revokeName = `${token.name} (${token.id})`
					return (
						<li
							key={token.id}
							data-testid="connected-agent-token"
							data-token-id={token.id}
							css={tokenRowCss}
						>
							<span css={{ display: 'grid', gap: spacing.xs }}>
								<span
									css={{
										fontWeight: typography.fontWeight.medium,
										color: colors.text,
									}}
								>
									{token.name}
								</span>
								<code
									css={{
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
										overflowWrap: 'anywhere',
									}}
								>
									{token.id}
								</code>
								<span
									css={{
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
									}}
								>
									Last used{' '}
									<TimestampValue value={token.lastUsedAt} fallback="never" />
									{' · '}
									Approved{' '}
									<TimestampValue
										value={token.createdAt}
										fallback="at an unknown time"
									/>
									{' · '}
									Expires{' '}
									<TimestampValue value={token.expiresAt} fallback="unknown" />
								</span>
							</span>
							<Button
								type="button"
								aria-label={
									revokeIsArmed
										? `Confirm revoke ${revokeName}`
										: `Revoke ${revokeName}`
								}
								variant="danger"
								css={dangerButtonCss}
								onBlur={() => setRevokeArmed(null)}
								onClick={() => {
									if (revokeIsArmed) onRevoke(token.id)
									else setRevokeArmed(armKey)
								}}
							>
								<span
									data-swap-label
									data-active={revokeIsArmed ? undefined : true}
									aria-hidden={revokeIsArmed ? 'true' : undefined}
								>
									Revoke
								</span>
								<span
									data-swap-label
									data-active={revokeIsArmed ? true : undefined}
									aria-hidden={revokeIsArmed ? undefined : 'true'}
								>
									Confirm revoke
								</span>
							</Button>
						</li>
					)
				})}
			</ul>
		</section>
	)
}

function ConnectedAgentMark({ icon }: { icon: string | null }) {
	if (!icon) {
		// A generic agent glyph in the same well as a known host's logo. Three
		// dots here read as a row menu that does nothing.
		return (
			<span
				aria-hidden="true"
				data-testid="connected-agent-mark-fallback"
				css={getLogoWellCss({ size: '1.75rem', radius: radius.md })}
			>
				{renderIcon('robot', { size: '1rem' })}
			</span>
		)
	}
	return (
		<span
			aria-hidden="true"
			css={getLogoWellCss({ size: '1.75rem', radius: radius.md })}
		>
			<img
				src={publicAsset(`/images/icons/${icon}.svg`)}
				alt=""
				width={20}
				height={20}
				css={{
					display: 'block',
					width: '1.15rem',
					height: '1.15rem',
					objectFit: 'contain',
				}}
			/>
		</span>
	)
}

const groupItemCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	alignItems: 'start',
	gap: spacing.sm,
	columnGap: spacing.md,
}

const groupDetailsCss: CSSObject = {
	minWidth: 0,
	'&[open] > summary': { marginBottom: spacing.sm },
}

const groupSummaryCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	cursor: 'pointer',
	flexWrap: 'wrap' as const,
}

const viewStepsLinkCss: CSSObject = {
	color: colors.primaryText,
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.medium,
	textDecoration: 'none',
	whiteSpace: 'nowrap' as const,
	paddingBlock: spacing.xs,
	'&:hover': {
		color: colors.text,
	},
}

const connectionRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	alignItems: 'start',
	gap: spacing.md,
	paddingInlineStart: spacing.lg,
}

const connectionBadgeCss: CSSObject = {
	maxWidth: '100%',
	whiteSpace: 'normal',
	overflowWrap: 'anywhere',
}

const tokenRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	alignItems: 'start',
	gap: spacing.md,
}

const dangerButtonCss = getSwapLabelCss()
