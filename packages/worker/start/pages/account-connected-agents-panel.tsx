import { css, type TokenamiProperties } from '@tokenami/css'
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
	swapLabelCss,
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
					description="AI hosts and agent API tokens you approved for this organization. Same-named hosts are grouped. Labels are best-effort from the host name or redirect. Already connected does not block reconnect: use View connect steps for a second login, new machine, or reinstall."
					ariaLabel="Connected agents"
				>
					{groups.length > 0 ? (
						<ul
							{...css({
								'--list-style': 'none',
								'--padding': 0,
								'--margin': 0,
								'--display': 'grid',
								'--gap': spacing.md,
							})}
						>
							{groups.map((group) => (
								<li
									key={group.label}
									data-testid="connected-agent-group"
									data-agent-label={group.label}
									className={groupItemClass}
								>
									<details className={groupDetailsClass}>
										<summary className={groupSummaryClass}>
											<ConnectedAgentMark icon={group.icon} />
											<span
												{...css({
													'--font-weight': typography.fontWeight.medium,
													'--color': colors.text,
												})}
											>
												{group.label}
											</span>
											{group.members.length > 1 ? (
												<>
													<span
														aria-hidden="true"
														{...css({
															'--color': colors.textMuted,
															'--font-size': typography.fontSize.sm,
														})}
													>
														({group.members.length})
													</span>
													<span className="visually-hidden">
														{`${group.members.length} connections`}
													</span>
												</>
											) : null}
											<span
												{...css({
													'--color': colors.textMuted,
													'--font-size': typography.fontSize.sm,
												})}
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
											{...css({
												'--list-style': 'none',
												'--padding': 0,
												'--margin': 0,
												'--display': 'grid',
												'--gap': spacing.sm,
											})}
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
														className={connectionRowClass}
													>
														<span
															{...css({
																'--display': 'grid',
																'--grid-template-columns': 'minmax(0, 1fr)',
																'--gap': spacing.xs,
															})}
														>
															<code
																title={agent.clientId}
																{...css({
																	'--color': colors.text,
																	'--font-size': typography.fontSize.sm,
																	'--overflow-wrap': 'anywhere',
																})}
															>
																{connectionLabel}
															</code>
															<div
																{...css({
																	'--display': 'flex',
																	'--flex-wrap': 'wrap',
																	'--gap': spacing.xs,
																})}
															>
																{connectedAgentScopeLabels(agent, orgSlug).map(
																	(scope) => (
																		<Badge
																			key={scope}
																			{...css(connectionBadgeCss)}
																		>
																			{scope}
																		</Badge>
																	),
																)}
																{connectedAgentProfileLabels(agent).map(
																	(profile) => (
																		<Badge
																			key={profile}
																			{...css(connectionBadgeCss)}
																		>
																			{profile}
																		</Badge>
																	),
																)}
															</div>
															<span
																{...css({
																	'--color': colors.textMuted,
																	'--font-size': typography.fontSize.sm,
																})}
															>
																Last used{' '}
																<TimestampValue
																	value={agent.lastUsedAt}
																	fallback="unknown"
																/>
															</span>
															<span
																{...css({
																	'--color': colors.textMuted,
																	'--font-size': typography.fontSize.sm,
																})}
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
															{...css(
																swapLabelCss,
																Boolean(revokeScope) && {
																	'--max-width': '10rem',
																	'--swap-label_white-space': 'normal',
																},
															)}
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
											className={viewStepsLinkClass}
										>
											View connect steps
										</SiteLink>
									) : null}
								</li>
							))}
						</ul>
					) : agentTokens.length > 0 ? null : (
						<p {...css({ '--color': colors.textMuted, '--margin': 0 })}>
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
					{options?.actions ? (
						<div {...css(accountActionsCss)}>{options.actions}</div>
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
			{...css({ '--display': 'grid', '--gap': spacing.sm })}
		>
			<h3
				{...css({
					'--margin': 0,
					'--font-size': typography.fontSize.sm,
					'--font-weight': typography.fontWeight.medium,
					'--color': colors.text,
				})}
			>
				Agent API tokens
			</h3>
			<p
				{...css({
					'--margin': 0,
					'--color': colors.textMuted,
					'--font-size': typography.fontSize.sm,
				})}
			>
				Tokens you approved for agents that connected with a code. Revoking one
				stops that agent on its next request.
			</p>
			<ul
				{...css({
					'--list-style': 'none',
					'--padding': 0,
					'--margin': 0,
					'--display': 'grid',
					'--gap': spacing.sm,
				})}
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
							className={tokenRowClass}
						>
							<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
								<span
									{...css({
										'--font-weight': typography.fontWeight.medium,
										'--color': colors.text,
									})}
								>
									{token.name}
								</span>
								<code
									{...css({
										'--color': colors.textMuted,
										'--font-size': typography.fontSize.sm,
										'--overflow-wrap': 'anywhere',
									})}
								>
									{token.id}
								</code>
								<span
									{...css({
										'--color': colors.textMuted,
										'--font-size': typography.fontSize.sm,
									})}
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
								{...css(swapLabelCss)}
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
		return (
			<span
				aria-hidden="true"
				data-testid="connected-agent-mark-fallback"
				{...css({
					'--display': 'grid',
					'--place-items': 'center',
					'--flex': 'none',
					'--width': '1.75rem',
					'--height': '1.75rem',
					'--color': colors.textMuted,
				})}
			>
				{renderIcon('dots-horizontal', { size: '18' })}
			</span>
		)
	}
	return (
		<span
			aria-hidden="true"
			{...css(getLogoWellCss({ size: '1.75rem', radius: radius.md }))}
		>
			<img
				src={publicAsset(`/images/icons/${icon}.svg`)}
				alt=""
				width={20}
				height={20}
				{...css({
					'--display': 'block',
					'--width': '1.15rem',
					'--height': '1.15rem',
					'--object-fit': 'contain',
				})}
			/>
		</span>
	)
}

const [groupItemClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'start',
	'--gap': 'var(--space_sm)',
	'--column-gap': 'var(--space_md)',
})()

const [groupDetailsClass] = css.compose({
	'--min-width': '0',
	'--{&[open]>summary}_margin-bottom': 'var(--space_sm)',
})()

const [groupSummaryClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--cursor': 'pointer',
	'--flex-wrap': 'wrap',
})()

const [viewStepsLinkClass] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_medium)',
	'--text-decoration': 'none',
	'--white-space': 'nowrap',
	'--padding-block': 'var(--space_xs)',
	'--hover_color': 'var(--color_text)',
})()

const [connectionRowClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'start',
	'--gap': 'var(--space_md)',
	'--padding-inline-start': 'var(--space_lg)',
})()

const connectionBadgeCss: TokenamiProperties = {
	'--max-width': '100%',
	'--white-space': 'normal',
	'--overflow-wrap': 'anywhere',
}

const [tokenRowClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'start',
	'--gap': 'var(--space_md)',
})()
