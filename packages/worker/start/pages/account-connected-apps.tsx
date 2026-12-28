/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import type { CSSObject } from '@emotion/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from '#client/toast.ts'
import {
	removeConnectedAppRunApproval,
	revokeConnectedApp,
	revokeConnectedAppAgent,
	revokeConnectedAppScope,
} from '#start/server/account-mutations'
import {
	connectedAgentProfileLabels,
	groupConnectedAgents,
} from '#universal/connected-mcp-agents.ts'
import type {
	AccountConnectedAppsLoaderData,
	AccountConnectedAppView,
} from '#universal/loader-data.ts'
import {
	getLogoWellCss,
	getSwapLabelCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { renderIcon } from '../components/icon.tsx'
import { usePageInvalidation } from '../page-invalidation.ts'
import { publicAsset } from '../public-assets.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	TimestampValue,
} from './account-management-components.tsx'
import { AccountConnectedAppDisconnectOptions } from './account-connected-apps-disconnect-options.tsx'

import {
	loadConnectedAppsSection,
	loadConnectedAppRevokeOptions,
} from '#start/server/account-collections'
import { createPageQuery } from '../page-query.ts'
import { usePageSectionVisibility } from '../components/page-section.tsx'

const connectedAppsSectionQuery = createPageQuery(
	'loadConnectedAppsSection',
	loadConnectedAppsSection,
)

const disconnectOptionsQuery = createPageQuery(
	'loadConnectedAppRevokeOptions',
	loadConnectedAppRevokeOptions,
)

type DisconnectOptionsInput = {
	actorKey: string | null
	appKey: string
	scope?: string
}

function useDisconnectOptions(armed: boolean, input?: DisconnectOptionsInput) {
	const query = useQuery({
		...disconnectOptionsQuery(input?.actorKey ?? null, {
			appKey: input?.appKey ?? '',
			scope: input?.scope,
		}),
		enabled: armed && Boolean(input),
	})
	return {
		credentials: query.isError ? [] : (query.data ?? []),
		loading: Boolean(input) && armed && query.isPending,
		failed: Boolean(input) && armed && query.isError,
	}
}

/**
 * `/account/connected-apps`: what can act with this person's Kody identity.
 * Package apps they signed in to with Kody, and agents they connected. Each
 * can be revoked. Raw ids stay out of the page.
 */
export function AccountConnectedAppsPage({
	payload,
	currentHref,
	actorKey,
}: {
	payload: Pick<AccountConnectedAppsLoaderData, 'runApprovals'>
	currentHref: string
	actorKey: string | null
}) {
	const capture = useSubmitterScope()
	const invalidate = usePageInvalidation('permissions')
	const [removedApps, setRemovedApps] = useState<ReadonlySet<string>>(
		() => new Set(),
	)
	const [removedAgents, setRemovedAgents] = useState<ReadonlySet<string>>(
		() => new Set(),
	)
	const [armed, setArmed] = useState<string | null>(null)
	const appMutation = useMutation({
		gcTime: 0,
		mutationFn: (input: {
			appKey: string
			disconnectCredentialIds: Array<string>
		}) => revokeConnectedApp({ data: input }),
		onMutate: () => invalidate,
		onSettled: (_result, _error, _input, reconcile) => reconcile?.(),
	})
	const agentMutation = useMutation({
		gcTime: 0,
		mutationFn: (clientId: string) =>
			revokeConnectedAppAgent({ data: { clientId } }),
		onMutate: () => invalidate,
		onSettled: (_result, _error, _input, reconcile) => reconcile?.(),
	})
	const scopeMutation = useMutation({
		gcTime: 0,
		mutationFn: (input: {
			appKey: string
			scope: string
			disconnectCredentialIds: Array<string>
		}) => revokeConnectedAppScope({ data: input }),
		onMutate: () => invalidate,
		onSettled: (_result, _error, _input, reconcile) => reconcile?.(),
	})
	const runApprovalMutation = useMutation({
		gcTime: 0,
		mutationFn: (app: { packageId: string; appId: string }) =>
			removeConnectedAppRunApproval({
				data: { packageId: app.packageId, appId: app.appId },
			}),
		onMutate: () => invalidate,
		onSettled: (_result, _error, _input, reconcile) => reconcile?.(),
	})
	const signInsVisibility = usePageSectionVisibility()
	const agentsVisibility = usePageSectionVisibility()
	const signIns = useQuery({
		...connectedAppsSectionQuery(actorKey, { section: 'sign-ins' }),
		enabled: signInsVisibility.shouldLoad,
	})
	const agents = useQuery({
		...connectedAppsSectionQuery(actorKey, { section: 'agents' }),
		enabled: agentsVisibility.shouldLoad,
	})
	const signInRows =
		signIns.data && 'apps' in signIns.data ? signIns.data.apps : undefined
	const agentData =
		agents.data && 'agents' in agents.data ? agents.data : undefined
	const agentRows = agentData?.agents
	const apps = signInRows?.filter((app) => !removedApps.has(app.appKey)) ?? []
	const agentGroups = groupConnectedAgents(
		agentRows?.filter((agent) => !removedAgents.has(agent.clientId)) ?? [],
	)

	function revokeApp(
		app: AccountConnectedAppView,
		disconnectCredentialIds: Array<string> = [],
	) {
		setArmed(null)
		const isCurrent = capture()
		setRemovedApps((current) => new Set(current).add(app.appKey))
		void appMutation
			.mutateAsync({ appKey: app.appKey, disconnectCredentialIds })
			.then(
				() => {
					if (isCurrent())
						toast.success(`${app.appName} can no longer use your Kody account.`)
				},
				(error: unknown) => {
					setRemovedApps((current) => {
						const next = new Set(current)
						next.delete(app.appKey)
						return next
					})
					if (isCurrent()) {
						toast.error(
							error instanceof Error ? error.message : 'Unable to revoke.',
						)
					}
				},
			)
	}

	function revokeAgent(clientIds: ReadonlyArray<string>, label: string) {
		setArmed(null)
		const isCurrent = capture()
		setRemovedAgents((current) => {
			const next = new Set(current)
			for (const clientId of clientIds) next.add(clientId)
			return next
		})
		void Promise.all(
			clientIds.map((clientId) => agentMutation.mutateAsync(clientId)),
		).then(
			() => {
				if (isCurrent()) toast.success(`${label} disconnected.`)
			},
			(error: unknown) => {
				setRemovedAgents((current) => {
					const next = new Set(current)
					for (const clientId of clientIds) next.delete(clientId)
					return next
				})
				if (isCurrent()) {
					toast.error(
						error instanceof Error ? error.message : 'Unable to disconnect.',
					)
				}
			},
		)
	}

	function revokeAppScope(
		app: AccountConnectedAppView,
		scope: string,
		disconnectCredentialIds: Array<string>,
	) {
		const isCurrent = capture()
		void scopeMutation
			.mutateAsync({ appKey: app.appKey, scope, disconnectCredentialIds })
			.then(
				() => {
					if (isCurrent()) toast.success('That access has been revoked.')
				},
				(error: unknown) => {
					if (isCurrent())
						toast.error(
							error instanceof Error ? error.message : 'Unable to revoke.',
						)
				},
			)
	}

	function removeRunApproval(
		app: AccountConnectedAppsLoaderData['runApprovals'][number],
	) {
		const isCurrent = capture()
		void runApprovalMutation
			.mutateAsync({
				packageId: app.packageId,
				appId: app.appId,
			})
			.then(
				() => {
					if (isCurrent())
						toast.success(
							`${app.appName} will ask before it runs as you again.`,
						)
				},
				(error: unknown) => {
					if (isCurrent())
						toast.error(
							error instanceof Error
								? error.message
								: 'Unable to remove approval.',
						)
				},
			)
	}

	return (
		<AccountManagementShell layout="form" currentHref={currentHref}>
			<AccountPageHeader
				title="Connected apps"
				description="Manage apps and agents you connected to your Kody account."
				currentHref={currentHref}
			/>
			<AccountManagementPanel
				title="Apps allowed to run as you"
				// The removal hint only helps once there is something to remove.
				description={
					payload.runApprovals.length > 0
						? 'Remove an approval to make that app ask the next time you open it.'
						: undefined
				}
				ariaLabel="Apps allowed to run as you"
			>
				{payload.runApprovals.length > 0 ? (
					<ul css={listCss}>
						{payload.runApprovals.map((app) => (
							<li key={`${app.packageId}:${app.appId}`} css={rowCss}>
								<AppMark iconUrl={null} />
								<div css={rowBodyCss}>
									<span css={rowTitleCss}>{app.appName}</span>
									<span css={mutedCss}>
										By {app.publisherName} (@{app.publisher})
									</span>
								</div>
								<Button
									type="button"
									variant="secondary"
									aria-label={`Remove approval for ${app.appName}`}
									disabled={
										runApprovalMutation.isPending &&
										runApprovalMutation.variables?.packageId ===
											app.packageId &&
										runApprovalMutation.variables.appId === app.appId
									}
									onClick={() => removeRunApproval(app)}
								>
									Remove
								</Button>
							</li>
						))}
					</ul>
				) : (
					<p css={emptyCss}>
						No apps can run as you. An app asks when you first open it, and the
						ones you approve show up here.
					</p>
				)}
			</AccountManagementPanel>
			<div ref={signInsVisibility.observeSection}>
				<AccountManagementPanel
					title="Apps you signed in to"
					description="Package apps that know who you are through Sign in with Kody. An app runs with its publisher's credentials; it uses your own data or credentials only where you allowed it."
					ariaLabel="Apps you signed in to"
				>
					{signIns.isError ? (
						<p role="status" css={emptyCss}>
							Signed-in apps could not load.
						</p>
					) : !signInRows ? (
						<p role="status" css={emptyCss}>
							Loading signed-in apps…
						</p>
					) : apps.length > 0 ? (
						<ul css={listCss} data-testid="connected-apps-list">
							{apps.map((app) => {
								const armKey = `app:${app.appKey}`
								return (
									<li key={app.appKey} css={rowCss} data-testid="connected-app">
										<AppMark iconUrl={app.iconUrl} />
										<div css={rowBodyCss}>
											<span css={rowTitleCss}>{app.appName}</span>
											<span css={mutedCss}>By {app.publisherName}</span>
											<ul css={allowsCss} aria-label={`${app.appName} can`}>
												{app.allows.map((allow, index) => {
													const scope = allow.scope
													const scopeArmKey = `scope:${app.appKey}:${scope}`
													return (
														<li
															key={scope ?? `${allow.label}:${index}`}
															css={scope ? scopeRowCss : undefined}
														>
															<span>{allow.label}</span>
															{scope ? (
																<ScopeRevokeButton
																	label={allow.label}
																	armed={armed === scopeArmKey}
																	disconnectOptions={
																		scope.startsWith('need:')
																			? { actorKey, appKey: app.appKey, scope }
																			: undefined
																	}
																	onArm={() => setArmed(scopeArmKey)}
																	onDisarm={() => setArmed(null)}
																	onConfirm={(ids) =>
																		revokeAppScope(app, scope, ids)
																	}
																/>
															) : null}
														</li>
													)
												})}
											</ul>
											<span css={mutedCss}>
												Last used{' '}
												<TimestampValue
													value={app.lastUsedAt}
													fallback="never"
												/>
												{' · '}
												Signed in <TimestampValue value={app.connectedAt} />
											</span>
										</div>
										<RevokeButton
											name={app.appName}
											armed={armed === armKey}
											disconnectOptions={{ actorKey, appKey: app.appKey }}
											onArm={() => setArmed(armKey)}
											onDisarm={() => setArmed(null)}
											onConfirm={(ids) => revokeApp(app, ids)}
										/>
									</li>
								)
							})}
						</ul>
					) : (
						<p css={emptyCss}>
							You have not signed in to any package apps with Kody.
						</p>
					)}
				</AccountManagementPanel>
			</div>
			<div ref={agentsVisibility.observeSection}>
				<AccountManagementPanel
					title="Agents"
					description="AI hosts you connected to Kody over MCP, in any of your organizations. Revoking one disconnects it everywhere."
					ariaLabel="Connected agents"
				>
					{agentData?.agentsUnavailable || agents.isError ? (
						<p css={emptyCss}>
							Connected agents could not load. Try again soon.
						</p>
					) : !agentRows ? (
						<p role="status" css={emptyCss}>
							Loading agents…
						</p>
					) : agentGroups.length > 0 ? (
						<ul css={listCss} data-testid="connected-app-agents-list">
							{agentGroups.map((group) => {
								const armKey = `agent:${group.label}`
								return (
									<li
										key={group.label}
										css={rowCss}
										data-testid="connected-app-agent"
									>
										<AgentMark icon={group.icon} />
										<div css={rowBodyCss}>
											<span css={rowTitleCss}>
												{group.label}
												{group.members.length > 1
													? ` (${group.members.length} connections)`
													: ''}
											</span>
											<span css={mutedCss}>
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
											{[
												...new Set(
													group.members.flatMap(connectedAgentProfileLabels),
												),
											].map((profile) => (
												<span key={profile} css={mutedCss}>
													{profile}
												</span>
											))}
										</div>
										<RevokeButton
											name={group.label}
											armed={armed === armKey}
											onArm={() => setArmed(armKey)}
											onDisarm={() => setArmed(null)}
											onConfirm={() =>
												revokeAgent(
													group.members.map((member) => member.clientId),
													group.label,
												)
											}
										/>
									</li>
								)
							})}
						</ul>
					) : (
						<p css={emptyCss}>No agents are connected to your Kody account.</p>
					)}
				</AccountManagementPanel>
			</div>
		</AccountManagementShell>
	)
}

function RevokeButton(props: {
	name: string
	armed: boolean
	disconnectOptions?: DisconnectOptionsInput
	onArm: () => void
	onDisarm: () => void
	onConfirm: (ids: Array<string>) => void
}) {
	const options = useDisconnectOptions(props.armed, props.disconnectOptions)
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	)
	return (
		<div css={revokeActionsCss}>
			<Button
				type="button"
				aria-label={
					props.armed ? `Confirm revoke ${props.name}` : `Revoke ${props.name}`
				}
				variant="danger"
				css={dangerButtonCss}
				disabled={options.loading}
				onClick={() => {
					if (props.armed)
						props.onConfirm(
							options.credentials
								.filter(({ id }) => selectedIds.has(id))
								.map(({ id }) => id),
						)
					else {
						setSelectedIds(new Set())
						props.onArm()
					}
				}}
			>
				<span
					data-swap-label
					data-active={props.armed ? undefined : true}
					aria-hidden={props.armed ? 'true' : undefined}
				>
					Revoke
				</span>
				<span
					data-swap-label
					data-active={props.armed ? true : undefined}
					aria-hidden={props.armed ? undefined : 'true'}
				>
					Confirm revoke
				</span>
			</Button>
			{props.armed ? (
				<>
					{options.loading || options.failed ? (
						<p role="status" css={emptyCss}>
							{options.loading
								? 'Loading credentials…'
								: 'Credentials could not load. You can still revoke access.'}
						</p>
					) : null}
					<AccountConnectedAppDisconnectOptions
						credentials={options.credentials}
						selectedIds={selectedIds}
						onChange={(ids) => setSelectedIds(ids)}
					/>
					<Button type="button" variant="secondary" onClick={props.onDisarm}>
						Cancel
					</Button>
				</>
			) : null}
		</div>
	)
}

function ScopeRevokeButton(props: {
	label: string
	armed: boolean
	disconnectOptions?: DisconnectOptionsInput
	onArm: () => void
	onDisarm: () => void
	onConfirm: (ids: Array<string>) => void
}) {
	const options = useDisconnectOptions(props.armed, props.disconnectOptions)
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	)
	return props.armed ? (
		<div css={scopeRevokeActionsCss}>
			{options.loading || options.failed ? (
				<p role="status" css={emptyCss}>
					{options.loading
						? 'Loading credentials…'
						: 'Credentials could not load. You can still revoke access.'}
				</p>
			) : null}
			<AccountConnectedAppDisconnectOptions
				credentials={options.credentials}
				selectedIds={selectedIds}
				onChange={(ids) => setSelectedIds(ids)}
			/>
			<Button
				type="button"
				aria-label={`Confirm revoke ${props.label}`}
				variant="danger"
				css={dangerButtonCss}
				disabled={options.loading}
				onClick={() =>
					props.onConfirm(
						options.credentials
							.filter(({ id }) => selectedIds.has(id))
							.map(({ id }) => id),
					)
				}
			>
				Confirm revoke
			</Button>
			<Button type="button" variant="secondary" onClick={props.onDisarm}>
				Cancel
			</Button>
		</div>
	) : (
		<Button
			type="button"
			aria-label={`Revoke ${props.label}`}
			variant="danger"
			css={dangerButtonCss}
			onClick={() => {
				setSelectedIds(new Set())
				props.onArm()
			}}
		>
			Revoke
		</Button>
	)
}

function AppMark({ iconUrl }: { iconUrl: string | null }) {
	return (
		<span
			aria-hidden="true"
			css={getLogoWellCss({ size: '2.25rem', radius: radius.md })}
		>
			{iconUrl ? (
				<img src={iconUrl} alt="" width={24} height={24} css={markImageCss} />
			) : (
				renderIcon('box', { size: '18' })
			)}
		</span>
	)
}

function AgentMark({ icon }: { icon: string | null }) {
	return (
		<span
			aria-hidden="true"
			css={getLogoWellCss({ size: '2.25rem', radius: radius.md })}
		>
			{icon ? (
				<img
					src={publicAsset(`/images/icons/${icon}.svg`)}
					alt=""
					width={20}
					height={20}
					css={markImageCss}
				/>
			) : (
				renderIcon('robot', { size: '18' })
			)}
		</span>
	)
}

const listCss: CSSObject = {
	listStyle: 'none',
	padding: 0,
	margin: 0,
	display: 'grid',
	gap: spacing.lg,
}

const rowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'auto minmax(0, 1fr) auto',
	alignItems: 'start',
	gap: spacing.md,
}

const rowBodyCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
}

const rowTitleCss: CSSObject = {
	color: colors.text,
	fontWeight: typography.fontWeight.medium,
	overflowWrap: 'anywhere',
}

const mutedCss: CSSObject = {
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const allowsCss: CSSObject = {
	margin: 0,
	paddingInlineStart: spacing.lg,
	color: colors.text,
	fontSize: typography.fontSize.sm,
	display: 'grid',
	gap: spacing.xs,
}

const scopeRowCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.sm,
}

const revokeActionsCss: CSSObject = {
	display: 'grid',
	justifyItems: 'end',
	gap: spacing.xs,
}

const scopeRevokeActionsCss: CSSObject = {
	display: 'grid',
	justifyItems: 'end',
	gap: spacing.xs,
}

const emptyCss: CSSObject = { color: colors.textMuted, margin: 0 }

const markImageCss: CSSObject = {
	display: 'block',
	width: '1.35rem',
	height: '1.35rem',
	objectFit: 'contain',
}

const dangerButtonCss = getSwapLabelCss()
