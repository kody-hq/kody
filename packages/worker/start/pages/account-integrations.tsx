/** @jsxImportSource @emotion/react */
import {
	noTemporaryChange,
	temporaryChangeExpiresAt,
} from '#universal/temporary-change.ts'
import {
	ReservedMessage,
	TemporaryChangeField,
} from './temporary-change-field.tsx'
import { RecordBackLink, useReturnToList } from './record-navigation.tsx'
import { Button } from '../components/button.tsx'
import { PageSection } from '../components/page-section.tsx'
import { integrationCatalogQuery } from '../integration-catalog-query.ts'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import { useShellData } from '../routes/__root.tsx'
import { DeviceExtensions } from './device-extensions.tsx'
import {
	setIntegrationUsage,
	approveIntegrationPackage,
	disconnectIntegration,
	deleteOauthApp,
} from '#start/server/account-mutations'
import { textSearch } from '../filter-search.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { relocateAccountHref } from '#universal/org-pages.ts'
import {
	useMutation,
	useMutationState,
	useQueryClient,
} from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { updateOrgPagePayload } from '../org-page-cache.ts'
import { settleConnectionResources } from '../connection-resource-settlement.ts'
import {
	integrationMutationOptions,
	projectIntegrationWrites,
	type IntegrationWrite,
} from '../integration-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import type {
	AccountIntegrationListItem,
	AccountIntegrationsLoaderData,
	AccountOauthAppListItem,
} from '#universal/loader-data.ts'
import { useCallback, useState, useRef, useMemo } from 'react'
import { useUndoableAction } from '../components/use-undoable-action.ts'
import { UndoToast } from '../components/undo-toast.tsx'
import {
	AccountManagementStatusToast,
	useStatusMessage,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { RecordTable, RecordTableSearch } from './record-table.tsx'
import {
	type IntegrationUsageDraft,
	buildIntegrationHref,
	connectionLabel,
	credentialsConnectionsHref,
	deletedAppCopy,
	filterOauthApps,
	hostFromUrl,
	integrationListId,
	isBuiltInApp,
	oauthAppStatusLabel,
	oauthAppTitle,
	type IntegrationsSelection,
	resolveIntegrationsSelection,
} from './account-integrations-shared.ts'
import {
	renderIntegrationRecord,
	renderNamedProvider,
} from './account-integrations-detail.tsx'
import {
	renderIntegrationsPlatformCatalog,
	renderIntegrationCatalogs,
} from './platform-integration-catalog.tsx'
import {
	renderApprovalCard,
	renderIntegrationsSetupSections,
	renderRecordNotFound,
} from './account-integrations-sections.tsx'

export function AccountIntegrationsPage({
	payload,
	currentHref,
	selection,
}: {
	payload: AccountIntegrationsLoaderData
	currentHref: string
	selection: IntegrationsSelection
}) {
	const queryClient = useQueryClient()
	const { actorKey, orgSlug, pageLocation } = useMatchedPageScope()
	const session = useShellData().session
	const personal =
		session?.organizations?.find((org) => org.slug === orgSlug)?.personal ??
		orgSlug === session?.username
	const capture = useSubmitterScope()
	const writes = useMutationState({
		filters: {
			mutationKey: ['integrations', actorKey, orgSlug],
			exact: true,
			status: 'pending',
		},
		select: (mutation) => mutation.state.variables as IntegrationWrite,
	})
	const projected = useMemo(
		() => projectIntegrationWrites(payload, writes),
		[payload, writes],
	)
	const integrations = projected.integrations
	const apps = projected.apps
	const platformCatalog = payload.platformCatalog ?? []
	const approval = payload.approval ?? null
	function updatePayload(
		update: (
			data: AccountIntegrationsLoaderData,
		) => AccountIntegrationsLoaderData,
		scope = { orgSlug },
	) {
		updateOrgPagePayload(
			queryClient,
			actorKey,
			'loadIntegrationsPage',
			scope,
			update,
		)
	}
	const mutation = useMutation({
		mutationKey: ['integrations', actorKey, orgSlug],
		...integrationMutationOptions(queryClient),
	})
	function invalidatePages() {
		return settleConnectionResources(queryClient, actorKey, orgSlug, [
			'loadIntegrationsPage',
			'loadIntegrationPlatformCatalog',
		])
	}
	const [usageDrafts, setUsageDrafts] = useState(
		new Map<string, IntegrationUsageDraft>(),
	)
	const [usageSavingName, setUsageSavingName] = useState<string | null>(null)
	// The draft belongs to one approval: a new target starts without one.
	const approvalTarget = approval
		? `${approval.name}\n${approval.packageId}`
		: null
	const [approvalDraft, setApprovalDraft] = useState({
		target: approvalTarget,
		draft: noTemporaryChange,
	})
	const approvalExpiration =
		approvalDraft.target === approvalTarget
			? approvalDraft.draft
			: noTemporaryChange
	const setApprovalExpiration = (draft: typeof noTemporaryChange) =>
		setApprovalDraft({ target: approvalTarget, draft })
	const [approvalExpirationError, setApprovalExpirationError] = useState<
		string | null
	>(null)
	const [approvalSubmitting, setApprovalSubmitting] = useState(false)
	const { status, setMessage, setErrorMessage } = useStatusMessage()

	const router = useRouter()
	const returnToList = useReturnToList()
	const [deleteArmed, setDeleteArmed] = useState(false)
	const [disconnectArmed, setDisconnectArmed] = useState<string | null>(null)
	const deleteAppConfirmation = {
		armed: deleteArmed,
		arm: () => setDeleteArmed(true),
		reset: () => setDeleteArmed(false),
	}
	const undoable = useUndoableAction()
	const [holdingOptimisticRemoval, setHoldingOptimisticRemoval] =
		useState(false)
	const mounted = useRef(false)
	const live = useRef({ integrations, apps })
	const trackShell = useCallback(
		(node: HTMLElement | null) => {
			if (!node) return
			live.current = { integrations, apps }
			mounted.current = true
			return () => {
				mounted.current = false
			}
		},
		[integrations, apps],
	)

	function isHoldingOptimisticRemoval() {
		return Boolean(undoable.pending) || holdingOptimisticRemoval
	}

	function getDisconnectConfirmation(name: string) {
		return {
			armed: disconnectArmed === name,
			arm: () => setDisconnectArmed(name),
			reset: () => setDisconnectArmed(null),
		}
	}

	function listHref() {
		return `${relocateAccountHref('/account/integrations', currentHref)}${getCurrentSearch()}`
	}

	function currentSelectionMissing() {
		return Boolean(
			resolveIntegrationsSelection({
				selection,
				apps: live.current.apps,
				integrations: live.current.integrations,
			}).missingKind,
		)
	}

	function finishOptimisticRemoval() {
		setHoldingOptimisticRemoval(false)
		if (!mounted.current || getCurrentHref() !== currentHref) return
		if (currentSelectionMissing()) {
			void returnToList(listHref())
			return
		}
	}

	function usageDraftFor(connection: AccountIntegrationListItem) {
		return (
			usageDrafts.get(connection.name) ?? {
				usageMode:
					connection.usageMode === 'packages'
						? ('packages' as const)
						: ('any' as const),
				allowedPackageIds: [...(connection.allowedPackageIds ?? [])],
			}
		)
	}

	function setUsageDraft(name: string, draft: IntegrationUsageDraft) {
		setUsageDrafts((current) => new Map(current).set(name, draft))
	}

	async function submitUsage(connection: AccountIntegrationListItem) {
		if (usageSavingName) return
		const isCurrent = capture()
		setMessage(null)
		const draft = usageDraftFor(connection)
		let expiresAt: string | null
		try {
			expiresAt = temporaryChangeExpiresAt(
				draft.expiration ?? noTemporaryChange,
			)
		} catch (error) {
			setErrorMessage(
				error instanceof Error ? error.message : 'Pick an expiration.',
			)
			return
		}
		setUsageSavingName(connection.name)
		try {
			await mutation.mutateAsync({
				orgSlug,
				actorKey,
				write: () =>
					setIntegrationUsage({
						data: {
							orgSlug: orgSlug ?? undefined,
							input: {
								name: connection.name,
								usageMode: draft.usageMode,
								allowedPackageIds:
									draft.usageMode === 'packages' ? draft.allowedPackageIds : [],
								expiresAt,
							},
						},
					}),
			})
			if (!isCurrent()) return
			setUsageDrafts((current) => {
				const next = new Map(current)
				next.delete(connection.name)
				return next
			})
			setMessage(`Updated usage for ${connectionLabel(connection)}.`)
		} catch (error) {
			if (!isCurrent()) return
			setErrorMessage(
				error instanceof Error
					? error.message
					: 'Unable to update integration usage.',
			)
		} finally {
			if (isCurrent()) setUsageSavingName(null)
		}
	}

	async function submitApproval() {
		if (!approval || approvalSubmitting) return
		const isCurrent = capture()
		setMessage(null)
		let expiresAt: string | null
		try {
			expiresAt = temporaryChangeExpiresAt(approvalExpiration)
			setApprovalExpirationError(null)
		} catch (error) {
			setApprovalExpirationError(
				error instanceof Error ? error.message : 'Pick an expiration.',
			)
			return
		}
		setApprovalSubmitting(true)
		try {
			await mutation.mutateAsync({
				orgSlug,
				actorKey,
				write: () =>
					approveIntegrationPackage({
						data: {
							orgSlug: orgSlug ?? undefined,
							input: {
								name: approval.name,
								packageId: approval.packageId,
								expiresAt,
							},
						},
					}),
			})
			if (!isCurrent()) return
			if (getCurrentHref() !== currentHref) return
			void returnToList(listHref())
		} catch (error) {
			if (!isCurrent()) return
			setErrorMessage(
				error instanceof Error
					? error.message
					: 'Unable to approve that package.',
			)
		} finally {
			if (isCurrent()) setApprovalSubmitting(false)
		}
	}

	async function startDisconnect(connection: {
		name: string
		accountLabel?: string | null
	}) {
		const isCurrent = capture()
		setMessage(null)
		let decide!: (commit: boolean) => void
		const decision = new Promise<boolean>((resolve) => {
			decide = resolve
		})
		const write = mutation.mutateAsync({
			orgSlug,
			actorKey,
			write: () =>
				disconnectIntegration({
					data: {
						orgSlug: orgSlug ?? undefined,
						input: { name: connection.name },
					},
				}),
			decision,
			removeNames: [connection.name],
		})
		setDisconnectArmed(null)
		setHoldingOptimisticRemoval(true)
		await undoable.start({
			message: `Disconnected ${connectionLabel(connection)}.`,
			onCommit: async () => {
				try {
					decide(true)
					await write
					if (!isCurrent()) return
					finishOptimisticRemoval()
				} catch (error) {
					if (!isCurrent()) return
					setHoldingOptimisticRemoval(false)
					setErrorMessage(
						error instanceof Error
							? error.message
							: 'Unable to disconnect that account.',
					)
				}
			},
			onUndo: async () => {
				decide(false)
				await write
				if (!isCurrent()) return
				setHoldingOptimisticRemoval(false)
			},
		})
	}

	async function startDeleteApp(app: AccountOauthAppListItem) {
		const isCurrent = capture()
		setMessage(null)
		const title = oauthAppTitle(app)
		const connectionCount = app.connections.length
		let decide!: (commit: boolean) => void
		const decision = new Promise<boolean>((resolve) => {
			decide = resolve
		})
		const write = mutation.mutateAsync({
			orgSlug,
			actorKey,
			write: () =>
				deleteOauthApp({
					data: {
						orgSlug: orgSlug ?? undefined,
						input: { appSlug: app.slug },
					},
				}),
			decision,
			removeNames: app.connections.map((connection) => connection.name),
			removeApp: integrationListId(app),
		})
		setDeleteArmed(false)
		setHoldingOptimisticRemoval(true)
		await undoable.start({
			message: deletedAppCopy(title, connectionCount),
			onCommit: async () => {
				try {
					decide(true)
					await write
					if (!isCurrent()) return
					finishOptimisticRemoval()
				} catch (error) {
					if (!isCurrent()) return
					setHoldingOptimisticRemoval(false)
					setErrorMessage(
						error instanceof Error
							? error.message
							: 'Unable to delete that integration.',
					)
				}
			},
			onUndo: async () => {
				decide(false)
				await write
				if (!isCurrent()) return
				setHoldingOptimisticRemoval(false)
			},
		})
	}

	function getCurrentHref() {
		return router.state.location.href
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

	function applyRotatedApp(rotatedApp: AccountOauthAppListItem) {
		updatePayload((data) => ({
			...data,
			apps: (data.apps ?? []).map((entry) =>
				entry.slug === rotatedApp.slug && !entry.platform ? rotatedApp : entry,
			),
			integrations: data.integrations.map((entry) =>
				entry.appSlug === rotatedApp.slug && !entry.platform
					? {
							...entry,
							clientId: rotatedApp.clientId,
							hasClientSecret: rotatedApp.hasClientSecret,
							appLabel: rotatedApp.label,
						}
					: entry,
			),
		}))
		void invalidatePages()
	}

	const filters = textSearch(pageLocation.search)
	const search = filters.q?.trim() ?? ''
	const filteredApps = filterOauthApps(apps, search)
	const { selectedApp, managedConnectionName, missingKind } =
		resolveIntegrationsSelection({
			selection,
			apps,
			integrations,
		})
	const showIntegrationNotFound =
		missingKind === 'integration' && !isHoldingOptimisticRemoval()
	const showConnectionNotFound =
		missingKind === 'connection' && !isHoldingOptimisticRemoval()
	const managedConnection = managedConnectionName
		? (integrations.find(
				(connection) => connection.name === managedConnectionName,
			) ?? null)
		: null

	const isDetail = selectedApp != null || missingKind != null

	return (
		<AccountManagementShell
			ref={trackShell}
			layout={isDetail ? 'detail' : 'list'}
			currentHref={currentHref}
			busy={false}
		>
			{isDetail ? (
				<RecordBackLink href={listHref()}>Back to integrations</RecordBackLink>
			) : (
				<AccountPageHeader
					entity="integrations"
					title="Integrations"
					description="Search for a service to connect or manage a saved connection."
					currentHref={currentHref}
					actions={
						orgSlug ? (
							<Button
								href={credentialsConnectionsHref(orgSlug)}
								variant="secondary"
							>
								Connections in Credentials
							</Button>
						) : null
					}
				/>
			)}

			<AccountManagementStatusToast
				tone={status?.tone}
				onDismiss={() => setMessage(null)}
			>
				{status?.text}
			</AccountManagementStatusToast>

			{approval
				? renderApprovalCard({
						currentHref,
						approval,
						submitting: approvalSubmitting,
						onApprove: () => void submitApproval(),
						expiration: (
							<>
								<TemporaryChangeField
									draft={approvalExpiration}
									onChange={(next) => {
										setApprovalExpiration(next)
										setApprovalExpirationError(null)
									}}
									disabled={approvalSubmitting}
									subject="packages"
								/>
								<ReservedMessage error={approvalExpirationError} />
							</>
						),
					})
				: null}

			{isDetail ? (
				selectedApp ? (
					renderIntegrationRecord({
						canWriteShared: payload.canWriteShared ?? false,
						selectedApp,
						integrations,
						apps,
						managedConnectionName,
						managedConnection,
						currentHref,
						currentSearch: getCurrentSearch(),
						deleteAppConfirmation,
						getDisconnectConfirmation,
						startDeleteApp,
						startDisconnect,
						usageDraftFor,
						setUsageDraft,
						submitUsage,
						usageSavingName,
						onRotated: applyRotatedApp,
						orgSlug,
					})
				) : showConnectionNotFound ? (
					renderRecordNotFound('connection')
				) : showIntegrationNotFound ? (
					renderRecordNotFound('integration')
				) : null
			) : (
				<>
					<RecordTable
						stackWhenNarrow
						ariaLabel="Integrations"
						countLabel={`${filteredApps.length} of ${apps.length} saved integrations`}
						emptyLabel={
							apps.length === 0
								? 'No saved integrations yet.'
								: 'No saved integrations match your search.'
						}
						toolbar={
							<RecordTableSearch
								label="Search integrations"
								placeholder="Search services, hosts, or accounts"
								value={filters.q ?? ''}
								onInput={(value) => {
									return updateSearch(value)
								}}
							/>
						}
						columns={[
							{ key: 'name', label: 'Integration', primary: true },
							{ key: 'status', label: 'Status' },
							{
								key: 'accounts',
								label: 'Accounts',
								align: 'end',
								sortType: 'number',
							},
						]}
						dataControls={{
							pageSize: false,
							visibilityKey: 'integrations',
							exportName: 'integrations',
						}}
						rows={filteredApps.map((app) => ({
							id: integrationListId(app),
							href: buildIntegrationHref(app, getCurrentSearch(), currentHref),
							cells: {
								name: renderNamedProvider({
									providerKey: app.provider || app.slug,
									label: oauthAppTitle(app),
									logoPath: app.platformLogoPath ?? app.logoPath,
									autoLogoPath: app.autoLogoPath,
									catalogLogoPath: app.catalogLogoPath,
									host: hostFromUrl(app.authorizeUrl ?? app.tokenUrl),
									builtIn: isBuiltInApp(app),
								}),
								status: oauthAppStatusLabel(app, integrations),
								accounts: String(app.connectionCount),
							},
							values: {
								name: oauthAppTitle(app),
								accounts: app.connectionCount,
							},
						}))}
					/>

					{orgSlug &&
					personal &&
					isFeatureFlagEnabled(session, 'device-extensions') ? (
						<DeviceExtensions
							actorKey={actorKey}
							orgSlug={orgSlug}
							search={search}
						/>
					) : null}
					{renderIntegrationsSetupSections(
						search,
						orgSlug,
						orgSlug ? (
							<PageSection
								query={integrationCatalogQuery(actorKey, { orgSlug })}
								label="Built-in integrations"
								loadWhenVisible
								minBlockSize="1px"
								placeholder={null}
							>
								{({ apps, hosted }) =>
									renderIntegrationCatalogs(apps, hosted, search, orgSlug)
								}
							</PageSection>
						) : (
							renderIntegrationsPlatformCatalog(platformCatalog, search)
						),
					)}
				</>
			)}

			{undoable.pending ? (
				<UndoToast
					message={undoable.pending.message}
					undoLabel={undoable.pending.undoLabel}
					onUndo={() => {
						void undoable.undo()
					}}
				/>
			) : null}
		</AccountManagementShell>
	)
}
