/** @jsxImportSource @emotion/react */
import {
	readAddServerPrefill,
	resolveHostedMcpSetup,
	type HostedMcpSetupPreset,
} from '#universal/hosted-mcp-presets.ts'
import { ServicePicker } from './service-picker.tsx'
import { HostedMcpSetup } from './hosted-mcp-setup.tsx'
import { orgResourcePath } from '#universal/org-pages.ts'
import { Button } from '../components/button.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import { usePageCommands } from '../commands/context.tsx'
import { toast } from '#client/toast.ts'
import { createListDetailLinks } from '#client/list-detail-route.ts'
import { credentialsRoute } from '#client/routes/account-credentials-shared.ts'
import {
	clearOnboardingMcpOAuthReturnCookie,
	closeOnboardingMcpOAuthPopupIfOpened,
} from '#client/mcp-oauth-popup.ts'
import {
	addMcpServer,
	reconnectMcpServer,
	refreshMcpServer,
	setMcpServerEnabled,
	setMcpServerExposure,
	setMcpServerUsage,
	deleteMcpServer,
	setMcpServerOAuthClient,
	removeMcpServerOAuthClient,
} from '#start/server/account-mutations'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { cardTitleCss } from '#universal/styles/style-primitives.ts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { mcpServersStatusQuery } from '../mcp-servers-query.ts'
import { mcpServerMutationOptions } from './account-mcp-server-mutation.ts'
import { searchText, textSearch } from '../filter-search.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { renderMcpServerDetail } from './account-mcp-servers-detail.tsx'
import {
	renderAddMcpServerForm,
	renderOauthCallbackSection,
} from './account-mcp-servers-forms.tsx'
import {
	type AccountMcpServersPayload,
	type McpServerListItem,
	type McpServerUsageDraft,
	type MessageTone,
	filterServers,
	readOAuthResultFromHref,
	renderNamedServer,
	discoveredToolCount,
	stateColor,
	stateLabel,
} from './account-mcp-servers-shared.tsx'
import {
	RecordDot,
	RecordTable,
	RecordTableSearch,
	recordBodyCss,
	recordCellClamp,
} from './record-table.tsx'

const clampedCellCss = recordCellClamp(26)

const mcpServersRoute = createListDetailLinks('/account/mcp-servers')

/** A server's read-only view; managing it takes an explicit Manage server. */
function mcpServerViewHref(id: string, currentHref: string) {
	return credentialsRoute.buildDetailHref(id, '?kind=mcp', currentHref)
}

function useMcpWrite<TInput, TResult>(
	send: (input: { data: TInput }) => Promise<TResult>,
) {
	const client = useQueryClient()
	const { actorKey, orgSlug } = useMatchedPageScope()
	return useMutation(
		mcpServerMutationOptions(client, { actorKey, orgSlug }, (data: TInput) =>
			send({ data }),
		),
	)
}

export function AccountMcpServersPage({
	payload,
	hostedPreset = null,
	currentHref,
	selection,
}: {
	payload: AccountMcpServersPayload
	hostedPreset?: HostedMcpSetupPreset | null
	currentHref: string
	selection: { selectedId: string | null; isCreating: boolean }
}) {
	const { actorKey, orgSlug, pageLocation } = useMatchedPageScope()
	const captureSubmitter = useSubmitterScope()
	const addMutation = useMcpWrite(addMcpServer)
	const reconnectMutation = useMcpWrite(reconnectMcpServer)
	const refreshMutation = useMcpWrite(refreshMcpServer)
	const enabledMutation = useMcpWrite(setMcpServerEnabled)
	const usageMutation = useMcpWrite(setMcpServerUsage)
	const exposureMutation = useMcpWrite(setMcpServerExposure)
	const deleteMutation = useMcpWrite(deleteMcpServer)
	const oauthMutation = useMcpWrite(setMcpServerOAuthClient)
	const removeOauthMutation = useMcpWrite(removeMcpServerOAuthClient)
	const actionState = [
		addMutation,
		reconnectMutation,
		refreshMutation,
		enabledMutation,
		usageMutation,
		exposureMutation,
		deleteMutation,
		oauthMutation,
		removeOauthMutation,
	].some((mutation) => mutation.isPending)
		? 'busy'
		: 'idle'
	const statusQuery = useQuery({
		...mcpServersStatusQuery(actorKey, {
			orgSlug: orgSlug ?? '',
			includeStatus: true,
		}),
		enabled: Boolean(orgSlug) && payload.servers.length > 0,
	})
	const statusPending = statusQuery.isPending && Boolean(orgSlug)
	const servers = useMemo(() => {
		// Keep the last matching status visible during a failed refresh.
		// Setup checks freshness separately before offering a saved server.
		const details = statusQuery.data?.payload.servers
		if (!details) return payload.servers
		const byId = new Map(details.map((server) => [server.id, server]))
		return payload.servers.map((server) => {
			const detail = byId.get(server.id)
			if (!detail || detail.updatedAt !== server.updatedAt) return server
			const {
				state,
				connected,
				toolCount,
				authUrl,
				error,
				hasRefreshToken,
				oauthScopes,
				allowedTools,
				tools,
				catalogLogoPath,
				oauthClientId,
			} = detail
			return {
				...server,
				state,
				connected,
				toolCount,
				authUrl,
				error,
				hasRefreshToken,
				oauthScopes,
				allowedTools,
				tools,
				catalogLogoPath,
				oauthClientId,
			}
		})
	}, [payload.servers, statusQuery.data])
	usePageCommands(
		actionState === 'busy'
			? []
			: servers.map((server) => ({
					id: `refresh-mcp:${orgSlug}:${server.id}`,
					title: `Refresh ${server.name} tools`,
					kind: 'action',
					icon: 'refresh',
					run: async () => {
						const result = await refreshMutation.mutateAsync({
							orgSlug: orgSlug ?? undefined,
							id: server.id,
						})
						if (result.state === 'authorization_failed') {
							toast.error(result.error ?? 'Sign-in blocked')
							return
						}
						toast.success('Refreshed server tools')
					},
				})),
	)
	const savedPackages = payload.savedPackages ?? []
	const [usageDrafts, setUsageDrafts] = useState(
		new Map<string, McpServerUsageDraft>(),
	)
	const { oauthClientOrigin, oauthCallbackUrl, oauthClientMetadataUrl } =
		payload
	const creating = selection.isCreating
	const prefill = readAddServerPrefill(currentHref)
	const [addName, setAddName] = useState(creating ? prefill.name : '')
	const [addUrl, setAddUrl] = useState(creating ? prefill.url : '')
	const prefillKey = creating ? JSON.stringify(prefill) : null
	const [addBearerToken, setAddBearerToken] = useState('')
	const [seenPrefill, setSeenPrefill] = useState(prefillKey)
	if (prefillKey !== seenPrefill) {
		setSeenPrefill(prefillKey)
		setAddBearerToken('')
		if (creating) {
			setAddName(prefill.name)
			setAddUrl(prefill.url)
		}
	}
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(
			readOAuthResultFromHref(currentHref)?.message ?? null,
			readOAuthResultFromHref(currentHref)?.tone ?? 'info',
		),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const [deleteArmed, setDeleteArmed] = useState(false)
	const router = useRouter()
	const navigate = (href: string) =>
		void router.navigate({ to: href, resetScroll: false })

	function getCurrentHref() {
		return currentHref
	}

	function getCurrentSearch() {
		return new URL(getCurrentHref(), 'http://localhost').search
	}

	function updateSearch(q: string) {
		const pathname: string = pageLocation.pathname
		const samePage = router.latestLocation.pathname === pageLocation.pathname
		return router.navigate({
			to: pathname,
			replace: true,
			resetScroll: false,
			search: (previous: Record<string, unknown>) => {
				const search: Record<string, unknown> = samePage
					? previous
					: pageLocation.search
				return { ...search, q: q || undefined }
			},
		})
	}

	function showMessage(nextMessage: string | null, tone: MessageTone = 'info') {
		setFeedback(createUiFeedback(nextMessage, tone))
	}

	function applyPayload(
		payload: AccountMcpServersPayload,
		preserveDrafts = false,
	) {
		setUsageDrafts(
			new Map(
				payload.servers.map((server) => {
					const draft = usageDrafts.get(server.id)
					const previous = servers.find((item) => item.id === server.id)
					const oldSaved = previous
						? {
								usageMode:
									previous.usageMode === 'packages' ? 'packages' : 'any',
								allowedPackageIds: [...(previous.allowedPackageIds ?? [])],
							}
						: null
					const next: McpServerUsageDraft = {
						usageMode: server.usageMode === 'packages' ? 'packages' : 'any',
						allowedPackageIds: [...(server.allowedPackageIds ?? [])],
					}
					return [
						server.id,
						preserveDrafts &&
						draft &&
						JSON.stringify(draft) !== JSON.stringify(oldSaved)
							? draft
							: next,
					]
				}),
			),
		)

		setDeleteArmed(false)
	}

	async function postAction<T>(input: {
		write: () => Promise<T>
		successMessage: (payload: T) => string | null
		failureMessage: string
		afterSuccess?: (payload: T) => void
	}) {
		if (actionState !== 'idle') return false
		showMessage(null)
		const isSubmitterCurrent = captureSubmitter()
		try {
			const payload = await input.write()
			if (!isSubmitterCurrent() || router.state.location.href !== currentHref)
				return false
			setDeleteArmed(false)
			showMessage(input.successMessage(payload))
			input.afterSuccess?.(payload)
			return true
		} catch (error) {
			if (!isSubmitterCurrent() || router.state.location.href !== currentHref)
				return false
			showMessage(
				error instanceof Error ? error.message : input.failureMessage,
				'error',
			)
			return false
		}
	}

	async function addServer(form: HTMLFormElement) {
		const formData = new FormData(form)
		const name = String(formData.get('name') ?? '').trim()
		setAddName(name)
		const url = String(formData.get('url') ?? '').trim()
		setAddUrl(url)
		const token = String(formData.get('bearerToken') ?? '')
		setAddBearerToken(token)
		await submitServer({ name, url, bearerToken: token.trim() })
	}

	async function submitServer({
		name,
		url,
		bearerToken,
		hostedRevision,
		hostedName,
	}: {
		name: string
		url: string
		bearerToken?: string
		hostedRevision?: number
		hostedName?: string
	}) {
		if (!name) {
			showMessage('Server name is required.', 'error')
			return
		}
		if (!url) {
			showMessage('Server URL is required.', 'error')
			return
		}
		await postAction({
			write: () =>
				addMutation.mutateAsync({
					orgSlug: orgSlug ?? undefined,
					name,
					url,
					...(bearerToken ? { bearerToken } : {}),
					...(hostedRevision !== undefined ? { hostedRevision } : {}),
					...(hostedName ? { hostedName } : {}),
				}),
			successMessage: (payload) => {
				setAddName('')
				setAddUrl('')
				setAddBearerToken('')
				const added = payload
				if (added?.authUrl && added.state === 'authenticating') {
					return `Added MCP server "${added.name}". It requires authorization before its tools become available.`
				}
				return added
					? `Added MCP server "${added.name}" (${added.toolCount} tool${added.toolCount === 1 ? '' : 's'}).`
					: 'Added MCP server.'
			},
			failureMessage: 'Unable to add MCP server.',
			afterSuccess: (payload) => {
				if (!payload.selectedServerId) return
				navigate(
					mcpServersRoute.buildDetailHref(
						payload.selectedServerId,
						hosted ? '' : getCurrentSearch(),
						currentHref,
					),
				)
			},
		})
	}

	function getUsageDraft(server: McpServerListItem): McpServerUsageDraft {
		return (
			usageDrafts.get(server.id) ?? {
				usageMode: server.usageMode === 'packages' ? 'packages' : 'any',
				allowedPackageIds: [...(server.allowedPackageIds ?? [])],
			}
		)
	}

	const [lastPayload, setLastPayload] = useState(payload)
	if (lastPayload !== payload && actionState === 'idle') {
		setLastPayload(payload)
		applyPayload(payload, true)
	}

	const isMutating = actionState !== 'idle'
	const filters = textSearch(pageLocation.search)
	const approvalSearch: Record<string, unknown> = pageLocation.search
	const approvalPackageId =
		searchText(approvalSearch.package_id)?.trim() || null
	const approvalPackage = savedPackages.find(
		(item) => item.id === approvalPackageId,
	)
	const search = filters.q?.trim() ?? ''
	const filteredServers = filterServers(servers, search)
	const server =
		servers.find((item) => item.id === selection.selectedId) ?? null
	const showServerNotFound = selection.selectedId != null && !server
	const hosted = creating
		? resolveHostedMcpSetup(prefill, hostedPreset, servers, {
				statusUnavailable: statusQuery.isError,
			})
		: undefined
	if (
		creating &&
		prefill.listingRevision !== undefined &&
		!(hosted && orgSlug)
	) {
		return (
			<AccountManagementShell
				ref={finishOAuthReturn}
				layout="form"
				currentHref={currentHref}
				busy={false}
			>
				<AccountPageHeader
					entity="mcp-servers"
					currentHref={currentHref}
					title="Review this connection again"
					description="This listing changed or is no longer available. Check the current address and permissions in Integrations."
				/>
				{orgSlug ? (
					<Button href={orgResourcePath(orgSlug, 'integrations')}>
						Back to Integrations
					</Button>
				) : null}
			</AccountManagementShell>
		)
	}
	if (hosted && orgSlug) {
		const { preset, existingId, alternateName } = hosted
		return (
			<AccountManagementShell
				ref={finishOAuthReturn}
				layout="form"
				currentHref={currentHref}
				busy={isMutating}
			>
				<HostedMcpSetup
					preset={preset}
					orgSlug={orgSlug}
					currentHref={currentHref}
					existingHref={
						existingId
							? mcpServersRoute.buildDetailHref(existingId, '', currentHref)
							: null
					}
					alternateName={alternateName}
					busy={isMutating}
					checking={
						statusPending &&
						servers.some(
							(item) =>
								item.hostedListing === preset.name && item.url === preset.url,
						)
					}
					error={messageTone === 'error' ? message : null}
					onAdd={() =>
						void submitServer({
							name: alternateName ?? preset.name,
							...(alternateName ? { hostedName: preset.name } : {}),
							url: preset.url,
							hostedRevision: preset.revision,
						})
					}
				/>
			</AccountManagementShell>
		)
	}

	return (
		<AccountManagementShell
			ref={finishOAuthReturn}
			layout="list"
			currentHref={currentHref}
			busy={false}
		>
			<AccountPageHeader
				entity="mcp-servers"
				title="MCP servers"
				description="Connect remote MCP servers and use their tools as kody.mcp capabilities. Add a bearer token, or sign in with OAuth when a server asks."
				currentHref={currentHref}
				actions={
					<Button
						type="button"
						disabled={isMutating}
						onClick={() => {
							if (isMutating) return
							setDeleteArmed(false)
							showMessage(null)
							navigate(
								mcpServersRoute.buildNewHref(getCurrentSearch(), currentHref),
							)
						}}
						// An open record has its own solid button: the form's submit,
						// or the server's Reconnect.
						variant={
							selection.isCreating || selection.selectedId
								? 'secondary'
								: 'primary'
						}
					>
						Add server
					</Button>
				}
			/>

			{creating && prefill.url ? (
				<AccountManagementMessage tone="info">
					This is a custom connection. Check the server address before you sign
					in or enter a token.
				</AccountManagementMessage>
			) : null}

			{creating && orgSlug && !prefill.name && !prefill.url ? (
				<ServicePicker orgSlug={orgSlug} mode="mcp" />
			) : null}

			{oauthCallbackUrl
				? renderOauthCallbackSection({
						oauthClientOrigin,
						oauthCallbackUrl,
						oauthClientMetadataUrl,
					})
				: null}

			{statusQuery.isError && !creating ? (
				<AccountManagementMessage tone="error">
					{statusQuery.data
						? 'Could not refresh server status. The last known details may be out of date.'
						: 'Could not load server status. Try refreshing the page.'}
				</AccountManagementMessage>
			) : null}

			{message ? (
				<AccountManagementMessage
					tone={messageTone === 'error' ? 'error' : 'info'}
				>
					{message}
				</AccountManagementMessage>
			) : null}

			{
				<RecordTable
					mode="expand"
					stackWhenNarrow
					ariaLabel="Connected MCP servers"
					selectedId={selection.selectedId}
					recordLoading={Boolean(
						selection.selectedId &&
						!selection.isCreating &&
						!server &&
						!showServerNotFound,
					)}
					onNavigate={() => {
						setDeleteArmed(false)
						showMessage(null)
					}}
					countLabel={`${filteredServers.length} of ${servers.length} shown`}
					collectionEmpty={servers.length === 0 && !search}
					emptyLabel={
						servers.length === 0
							? 'No MCP servers yet. Add one to get started.'
							: 'No servers match the current filters.'
					}
					toolbar={
						<RecordTableSearch
							label="Search servers"
							placeholder="Search servers"
							value={filters.q ?? ''}
							onInput={(value) => {
								return updateSearch(value)
							}}
						/>
					}
					columns={[
						{ key: 'name', label: 'Server', primary: true },
						{ key: 'state', label: 'State' },
						{ key: 'enabled', label: 'Enabled' },
						{ key: 'url', label: 'URL' },
						{
							key: 'tools',
							label: 'Discovered tools',
							align: 'end',
							sortType: 'number',
						},
					]}
					dataControls={{
						// The expanded record must stay on screen, so the list never pages.
						pageSize: false,
						visibilityKey: 'mcp-servers',
						exportName: 'mcp-servers',
					}}
					createRow={
						selection.isCreating
							? {
									href: isMutating
										? undefined
										: mcpServersRoute.buildNewHref(
												getCurrentSearch(),
												currentHref,
											),
									label: 'New server',
								}
							: undefined
					}
					rows={filteredServers.map((item) => ({
						id: item.id,
						// An add, toggle, or removal is in flight; the expanded
						// editor owns the selection until it settles.
						href: isMutating
							? undefined
							: mcpServerViewHref(item.id, currentHref),
						cells: {
							name: renderNamedServer(item),
							state: (
								<span css={{ color: stateColor(item) }}>
									{statusPending && item.enabled
										? 'Checking…'
										: stateLabel(item)}
								</span>
							),
							enabled: (
								<RecordDot
									active={item.enabled}
									title={item.enabled ? 'Enabled' : 'Disabled'}
								/>
							),
							url: <span css={clampedCellCss}>{item.url}</span>,
							tools: String(discoveredToolCount(item) ?? '—'),
						},
						values: {
							name: item.name,
							state:
								statusPending && item.enabled ? 'Checking…' : stateLabel(item),
							enabled: item.enabled ? 'Enabled' : 'Disabled',
							url: item.url,
							tools: discoveredToolCount(item) ?? '',
						},
					}))}
					record={
						selection.isCreating ? (
							renderAddMcpServerForm({
								addName,
								addUrl,
								addBearerToken,
								isMutating,
								isBusy: actionState === 'busy',
								onSubmit: (form) => {
									void addServer(form)
								},
								onNameInput: (value) => {
									setAddName(value)
								},
								onUrlInput: (value) => {
									setAddUrl(value)
								},
								onBearerTokenInput: (value) => {
									setAddBearerToken(value)
								},
							})
						) : server ? (
							renderMcpServerDetail({
								server,
								statusPending,
								packageApproval: approvalPackage
									? {
											packageId: approvalPackage.id,
											packageName: approvalPackage.kodyId,
											alreadyGranted:
												server.usageMode !== 'packages' ||
												(server.allowedPackageIds ?? []).includes(
													approvalPackage.id,
												),
										}
									: null,
								onPackageApprove: () => {
									if (!approvalPackage) return
									void postAction({
										write: () =>
											usageMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
												usageMode: 'packages',
												allowedPackageIds: [
													...(server.allowedPackageIds ?? []),
													approvalPackage.id,
												],
											}),
										successMessage: () => 'Approved package for this server.',
										failureMessage: 'Unable to approve this package.',
									})
								},
								usageDraft: getUsageDraft(server),
								usageSaving:
									usageMutation.isPending &&
									usageMutation.variables?.id === server.id,
								isMutating,
								closeHref: mcpServerViewHref(server.id, currentHref),
								deleteArmed,
								deleting:
									deleteMutation.isPending &&
									deleteMutation.variables?.id === server.id,
								oauthClientSaving:
									oauthMutation.isPending &&
									oauthMutation.variables?.id === server.id,
								onDeleteArm: () => setDeleteArmed(true),
								onDeleteReset: () => setDeleteArmed(false),
								onUsageDraftChange: (draft) => {
									setUsageDrafts((current) =>
										new Map(current).set(server.id, draft),
									)
								},
								onUsageSave: () => {
									const draft = getUsageDraft(server)
									void postAction({
										write: () =>
											usageMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
												usageMode: draft.usageMode,
												allowedPackageIds:
													draft.usageMode === 'packages'
														? draft.allowedPackageIds
														: [],
											}),
										successMessage: () => 'Updated MCP server usage.',
										failureMessage: 'Unable to update MCP server usage.',
									})
								},
								exposureSaving:
									exposureMutation.isPending &&
									exposureMutation.variables?.id === server.id,
								onExposureSave: (exposure) => {
									void postAction({
										write: () =>
											exposureMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
												exposure,
											}),
										successMessage: () => 'Updated what this server publishes.',
										failureMessage: 'Unable to update published items.',
									})
								},
								onReconnect: () => {
									void postAction({
										write: () =>
											reconnectMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
											}),
										successMessage: (reconnected) => {
											if (reconnected.state === 'authorization_failed')
												return null
											return reconnected?.authUrl
												? 'Authorization needed. Open the new authorization link and approve access once more.'
												: 'Reconnected MCP server.'
										},
										failureMessage: 'Unable to reconnect MCP server.',
									})
								},
								onRefresh: () => {
									void postAction({
										write: () =>
											refreshMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
											}),
										successMessage: (result) =>
											result.state === 'authorization_failed'
												? null
												: 'Refreshed server tools.',
										failureMessage: 'Unable to refresh MCP server tools.',
									})
								},
								onToggleEnabled: () => {
									void postAction({
										write: () =>
											enabledMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
												enabled: !server.enabled,
											}),
										successMessage: () =>
											server.enabled
												? 'Disabled MCP server.'
												: 'Enabled MCP server.',
										failureMessage: 'Unable to update MCP server.',
									})
								},
								onOAuthClientSave: (client) =>
									postAction({
										write: () =>
											oauthMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
												...client,
											}),
										successMessage: (accepted) =>
											accepted.authUrl
												? 'Saved the OAuth client. Authorize the server to finish connecting.'
												: 'Saved the OAuth client.',
										failureMessage: 'Unable to save the OAuth client.',
									}),
								onOAuthClientRemove: () => {
									void postAction({
										write: () =>
											removeOauthMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
											}),
										successMessage: () => 'Removed the OAuth client.',
										failureMessage: 'Unable to remove the OAuth client.',
									})
								},
								onDelete: () => {
									void postAction({
										write: () =>
											deleteMutation.mutateAsync({
												orgSlug: orgSlug ?? undefined,
												id: server.id,
											}),
										// The list this returns to remounts the page, so an
										// inline message would never be seen; use a toast.
										successMessage: () => null,
										failureMessage: 'Unable to remove MCP server.',
										afterSuccess: () => {
											toast.success(`Removed MCP server ${server.name}.`)
											navigate(
												mcpServersRoute.buildListHref(
													getCurrentSearch(),
													currentHref,
												),
											)
										},
									})
								},
							})
						) : showServerNotFound ? (
							<div css={{ ...recordBodyCss, gap: spacing.sm }}>
								<h2 css={cardTitleCss}>Server not found</h2>
								<p css={{ margin: 0, color: colors.textMuted }}>
									This MCP server does not exist for this account or is
									unavailable.
								</p>
							</div>
						) : null
					}
				/>
			}
		</AccountManagementShell>
	)
}

function finishOAuthReturn(node: HTMLElement | null) {
	if (node && !closeOnboardingMcpOAuthPopupIfOpened())
		clearOnboardingMcpOAuthReturnCookie()
}
