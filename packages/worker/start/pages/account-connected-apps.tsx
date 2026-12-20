import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'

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
	swapLabelCss,
} from '#universal/styles/style-primitives.ts'
import { radius, spacing } from '#universal/styles/tokens.ts'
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
		mutationFn: (packageId: string) =>
			removeConnectedAppRunApproval({ data: { packageId } }),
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
		void runApprovalMutation.mutateAsync(app.packageId).then(
			() => {
				if (isCurrent())
					toast.success(`${app.appName} will ask before it runs as you again.`)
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
				description="Remove an approval to make that app ask the next time you open it."
				ariaLabel="Apps allowed to run as you"
			>
				{payload.runApprovals.length > 0 ? (
					<ul className={listClass}>
						{payload.runApprovals.map((app) => (
							<li key={app.packageId} className={rowClass}>
								<AppMark iconUrl={null} />
								<div className={rowBodyClass}>
									<span className={rowTitleClass}>{app.appName}</span>
									<span className={mutedClass}>
										By {app.publisherName} (@{app.publisher})
									</span>
								</div>
								<Button
									type="button"
									variant="secondary"
									aria-label={`Remove approval for ${app.appName}`}
									disabled={
										runApprovalMutation.isPending &&
										runApprovalMutation.variables === app.packageId
									}
									onClick={() => removeRunApproval(app)}
								>
									Remove
								</Button>
							</li>
						))}
					</ul>
				) : (
					<p className={emptyClass}>
						You have no approvals to run apps as you.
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
						<p role="status" className={emptyClass}>
							Signed-in apps could not load.
						</p>
					) : !signInRows ? (
						<p role="status" className={emptyClass}>
							Loading signed-in apps…
						</p>
					) : apps.length > 0 ? (
						<ul className={listClass} data-testid="connected-apps-list">
							{apps.map((app) => {
								const armKey = `app:${app.appKey}`
								return (
									<li
										key={app.appKey}
										className={rowClass}
										data-testid="connected-app"
									>
										<AppMark iconUrl={app.iconUrl} />
										<div className={rowBodyClass}>
											<span className={rowTitleClass}>{app.appName}</span>
											<span className={mutedClass}>By {app.publisherName}</span>
											<ul
												className={allowsClass}
												aria-label={`${app.appName} can`}
											>
												{app.allows.map((allow, index) => {
													const scope = allow.scope
													const scopeArmKey = `scope:${app.appKey}:${scope}`
													return (
														<li
															key={scope ?? `${allow.label}:${index}`}
															{...css(scope ? scopeRowCss : undefined)}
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
											<span className={mutedClass}>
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
						<p className={emptyClass}>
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
						<p className={emptyClass}>
							Connected agents could not load. Try again soon.
						</p>
					) : !agentRows ? (
						<p role="status" className={emptyClass}>
							Loading agents…
						</p>
					) : agentGroups.length > 0 ? (
						<ul className={listClass} data-testid="connected-app-agents-list">
							{agentGroups.map((group) => {
								const armKey = `agent:${group.label}`
								return (
									<li
										key={group.label}
										className={rowClass}
										data-testid="connected-app-agent"
									>
										<AgentMark icon={group.icon} />
										<div className={rowBodyClass}>
											<span className={rowTitleClass}>
												{group.label}
												{group.members.length > 1
													? ` (${group.members.length} connections)`
													: ''}
											</span>
											<span className={mutedClass}>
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
												<span key={profile} className={mutedClass}>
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
						<p className={emptyClass}>
							No agents are connected to your Kody account.
						</p>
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
		<div {...css(revokeActionsCss)}>
			<Button
				type="button"
				aria-label={
					props.armed ? `Confirm revoke ${props.name}` : `Revoke ${props.name}`
				}
				variant="danger"
				{...css(swapLabelCss)}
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
						<p role="status" className={emptyClass}>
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
		<div {...css(scopeRevokeActionsCss)}>
			{options.loading || options.failed ? (
				<p role="status" className={emptyClass}>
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
				{...css(swapLabelCss)}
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
			{...css(swapLabelCss)}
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
			{...css(getLogoWellCss({ size: '2.25rem', radius: radius.md }))}
		>
			{iconUrl ? (
				<img
					src={iconUrl}
					alt=""
					width={24}
					height={24}
					className={markImageClass}
				/>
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
			{...css(getLogoWellCss({ size: '2.25rem', radius: radius.md }))}
		>
			{icon ? (
				<img
					src={publicAsset(`/images/icons/${icon}.svg`)}
					alt=""
					width={20}
					height={20}
					className={markImageClass}
				/>
			) : (
				renderIcon('dots-horizontal', { size: '18' })
			)}
		</span>
	)
}

const [listClass] = css.compose({
	'--list-style': 'none',
	'--padding': 0,
	'--margin': 0,
	'--display': 'grid',
	'--gap': 'var(--space_lg)',
})()

const [rowClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'auto minmax(0, 1fr) auto',
	'--align-items': 'start',
	'--gap': 'var(--space_md)',
})()

const [rowBodyClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
})()

const [rowTitleClass] = css.compose({
	'--color': 'var(--color_text)',
	'--font-weight': 'var(--weight_medium)',
	'--overflow-wrap': 'anywhere',
})()

const [mutedClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const [allowsClass] = css.compose({
	'--margin': 0,
	'--padding-inline-start': 'var(--space_lg)',
	'--color': 'var(--color_text)',
	'--font-size': 'var(--size_sm)',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()

const scopeRowCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': spacing.sm,
}

const revokeActionsCss: TokenamiProperties = {
	'--display': 'grid',
	'--justify-items': 'end',
	'--gap': spacing.xs,
}

const scopeRevokeActionsCss: TokenamiProperties = {
	'--display': 'grid',
	'--justify-items': 'end',
	'--gap': spacing.xs,
}

const [emptyClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--margin': 0,
})()

const [markImageClass] = css.compose({
	'--display': 'block',
	'--width': '1.35rem',
	'--height': '1.35rem',
	'--object-fit': 'contain',
})()
