/** @jsxImportSource @emotion/react */
import { credentialRedirectFor } from '#universal/credential-redirects.ts'
import {
	listSearchParams,
	RecordBackLink,
	useReturnToList,
} from './record-navigation.tsx'
import { Button } from '../components/button.tsx'
import { connectSecretsInput } from '../connect-input.ts'
import type { ListDetailSelection } from '#client/list-detail-route.ts'
import {
	type ApprovalAction,
	getScopeLabel,
} from '#client/routes/account-approval-shared.ts'
import { getNewSecretValueAutofocusKey } from '#client/routes/new-secret-query.ts'
import {
	approveSecretAccess,
	rejectSecretAccess,
} from '#start/server/account-mutations'
import type { AccountSecretsLoaderData } from '#universal/loader-data.ts'
import { relocateAccountHref } from '#universal/org-pages.ts'
import type { CSSObject } from '@emotion/react'
import { buildAccountSecretPath } from '@kody-internal/shared/account-secret-route.ts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { spacing } from '#universal/styles/tokens.ts'
import {
	noTemporaryChange,
	temporaryChangeExpiresAt,
} from '#universal/temporary-change.ts'
import {
	ReservedMessage,
	TemporaryChangeField,
} from './temporary-change-field.tsx'
import { Combobox, type ComboboxOption } from '../components/combobox.tsx'
import { secretMutationOptions } from '../secret-mutation.ts'
import { secretsSearch } from '../filter-search.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	AccountManagementStatusToast,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import {
	isPackageSecretApprovalAlreadyGranted,
	renderAlreadyAddedNotice,
	renderPackageSecretApprovalPage,
	renderSecretApprovalCard,
} from './account-secrets-approval.tsx'
import { SecretEditor } from './account-secrets-editor.tsx'
import {
	secretMutationResources,
	useSecretEditor,
} from './use-secret-editor.ts'
import {
	type SecretFilterScope,
	buildBaseSecretsHref,
	buildNewSecretHref,
	buildSecretHref,
	createEditorStateFromNewSecretQuery,
	createEditorStateFromSecret,
	createEmptyEditorState,
	filterSecrets,
	formatRelativeTtl,
	getAlreadyAddedNotice,
	getDataRefreshKey,
	readAccountSecretsSaveWarning,
	readFilterState,
	secretsBasePath,
} from './account-secrets-shared.ts'
import {
	RecordTable,
	RecordTableSearch,
	RecordTableSelect,
	recordCellClamp,
	recordStampCss,
} from './record-table.tsx'
const clampedCellCss = recordCellClamp(26)

/**
 * A fixed measure that fits a package name beside the scope select on a wide
 * row. On a narrow container it takes a row of its own: sharing one with the
 * select squeezed both below their labels ("All sco…").
 */
const packageFilterSlotCss: CSSObject = {
	flex: '0 1 15rem',
	minWidth: '9rem',
	'@container (max-width: 620px)': { flex: '1 1 100%' },
}

export function AccountSecretsPage({
	payload,
	currentHref,
	selection,
	packageApproval,
}: {
	payload: AccountSecretsLoaderData
	currentHref: string
	selection: { selectedId: string | null; isCreating: boolean }
	packageApproval: boolean
}) {
	const packageOptions = payload.packageOptions
	const packagesById = new Map(
		payload.packages.map((pkg) => [
			pkg.id,
			{ kodyId: pkg.kodyId, name: pkg.name },
		]),
	)
	const secrets = payload.secrets
	const selectedSecret = payload.selectedSecret
	const approval = payload.approval
		? {
				...payload.approval,
				names: payload.approval.names.length
					? payload.approval.names
					: [payload.approval.name],
			}
		: null
	const [completedPackageApproval, setCompletedPackageApproval] =
		useState<ApprovalAction | null>(null)
	const [packageApprovalHref, setPackageApprovalHref] = useState<string | null>(
		currentHref,
	)
	const queryClient = useQueryClient()
	const { actorKey, orgSlug, pageLocation } = useMatchedPageScope()
	const router = useRouter()
	const returnToList = useReturnToList()
	const listSearch = listSearchParams(currentHref, ['q', 'scope', 'package'])
	const legacyHref = relocateAccountHref(
		buildBaseSecretsHref(listSearch),
		currentHref,
	)
	const listHref =
		credentialRedirectFor(new URL(legacyHref, 'https://kody.local')) ??
		legacyHref
	const navigate = (href: string, replace = false) =>
		void router.navigate({
			to: relocateAccountHref(href, currentHref),
			replace,
		})
	const editor = useSecretEditor({
		actorKey,
		orgSlug,
		resources: secretMutationResources,
		initialEditorState: selection.isCreating
			? createEditorStateFromNewSecretQuery(payload.packageOptions, currentHref)
			: payload.selectedSecret
				? createEditorStateFromSecret(payload.selectedSecret)
				: createEmptyEditorState(payload.packageOptions),
		initialMessage:
			readAccountSecretsSaveWarning(payload) ?? payload.approvalError ?? null,
		getSearch: getCurrentSearch,
		onSaved: (secret, wasCreating) => {
			if (secret)
				navigate(
					buildSecretHref(
						secret,
						wasCreating ? listSearch : getCurrentSearch(),
					),
					true,
				)
		},
		onSaveRefused: navigate,
		onDeleted: () => void returnToList(listHref),
	})
	const {
		editorState,
		setEditorState,
		savedEditorState,
		setSavedEditorState,
		message,
		messageStatus,
		setMessage,
		setErrorMessage,
		hideSecretValue,
		setDeleteArmed,
		setDisconnectArmed,
		saveState,
		runExclusiveActor,
		capture,
		resetMutations,
	} = editor
	const approve = useMutation(
		secretMutationOptions(
			queryClient,
			actorKey,
			orgSlug,
			secretMutationResources,
			approveSecretAccess,
		),
	)
	const reject = useMutation(
		secretMutationOptions(
			queryClient,
			actorKey,
			orgSlug,
			secretMutationResources,
			rejectSecretAccess,
		),
	)
	const [expiration, setExpiration] = useState(noTemporaryChange)
	const [expirationError, setExpirationError] = useState<string | null>(null)
	const submittingApprovalAction = approve.isPending
		? 'approve'
		: reject.isPending
			? 'reject'
			: null
	function getCurrentHref() {
		return currentHref
	}

	function getCurrentSearch() {
		return new URL(getCurrentHref(), 'http://localhost').search
	}

	function buildHrefWithUpdatedFilters(
		nextFilters: Partial<ReturnType<typeof readFilterState>>,
		options?: { pathname?: string },
	) {
		const currentUrl = new URL(getCurrentHref(), 'http://localhost')
		const filters = {
			...readFilterState(pageLocation.search, packageOptions),
			...nextFilters,
		}
		return router.buildLocation({
			to: options?.pathname ?? currentUrl.pathname,
			search: {
				...pageLocation.search,
				q:
					nextFilters.search === undefined
						? secretsSearch(pageLocation.search).q
						: filters.search || undefined,
				scope: filters.scope === 'all' ? undefined : filters.scope,
				package: filters.packageId || undefined,
			},
		}).href
	}

	function updateFilters(next: Partial<ReturnType<typeof readFilterState>>) {
		const matchedUrl = new URL(currentHref, 'http://localhost')
		const samePage = router.latestLocation.pathname === matchedUrl.pathname
		return router.navigate({
			to: matchedUrl.pathname,
			replace: true,
			resetScroll: false,
			search: (previous: Record<string, unknown>) => {
				const search: Record<string, unknown> = samePage
					? { ...previous }
					: { ...pageLocation.search }
				if (next.search !== undefined) {
					if (next.search) search.q = next.search
					else delete search.q
				}
				if (next.scope !== undefined) {
					if (next.scope === 'all') delete search.scope
					else search.scope = next.scope
					if (next.scope === 'user') delete search.package
				}
				if (next.packageId !== undefined) {
					if (next.packageId) search.package = next.packageId
					else delete search.package
				}
				return search
			},
		})
	}

	function applyPayload(
		payload: AccountSecretsLoaderData,
		selection: ListDetailSelection,
		nextMessage: string | null,
		preserveDraft = false,
	) {
		setDeleteArmed(false)
		setDisconnectArmed(false)
		hideSecretValue()
		if (!preserveDraft) {
			const freshEditor = selection.isCreating
				? createEditorStateFromNewSecretQuery(
						payload.packageOptions,
						currentHref,
					)
				: payload.selectedSecret
					? createEditorStateFromSecret(payload.selectedSecret)
					: createEmptyEditorState(payload.packageOptions)
			setEditorState(freshEditor)
			setSavedEditorState(freshEditor)
		}
		const warning = readAccountSecretsSaveWarning(payload)
		if (!warning && nextMessage) {
			setMessage(nextMessage)
			return
		}
		setErrorMessage(
			warning ??
				payload.approvalError ??
				(selection.selectedId && !payload.selectedSecret && !payload.approval
					? 'Secret not found.'
					: null),
		)
	}

	function formatAllowedPackageLabel(packageId: string) {
		const meta = packagesById.get(packageId)
		return meta
			? `${meta.kodyId} (${packageId})`
			: `Unknown package (${packageId})`
	}

	function approvalExpirationField(subject: string) {
		return (
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<TemporaryChangeField
					draft={expiration}
					onChange={(next) => {
						setExpiration(next)
						setExpirationError(null)
					}}
					disabled={submittingApprovalAction != null}
					subject={subject}
				/>
				<ReservedMessage error={expirationError} />
			</div>
		)
	}

	async function submitApproval(action: ApprovalAction) {
		let expiresAt: string | null = null
		if (action === 'approve') {
			try {
				expiresAt = temporaryChangeExpiresAt(expiration)
				setExpirationError(null)
			} catch (caught) {
				setExpirationError(
					caught instanceof Error ? caught.message : 'Pick an expiration.',
				)
				return
			}
		}
		if (!runExclusiveActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runExclusiveActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				if (!approval || submittingApprovalAction != null) return

				setMessage(null)

				const isCurrent = capture()
				try {
					const currentUrl = new URL(getCurrentHref(), 'http://localhost')
					const requestUrl = new URL(currentUrl)
					requestUrl.search = currentUrl.search
					if (selection.selectedId) {
						requestUrl.searchParams.set('selected', selection.selectedId)
					}
					const input = {
						orgSlug: orgSlug ?? undefined,
						refresh: connectSecretsInput(requestUrl.search),
					}
					const outcome =
						action === 'approve'
							? await approve.mutateAsync({ ...input, expiresAt })
							: await reject.mutateAsync(input)
					if (!isCurrent()) return
					resetMutations()
					approve.reset()
					reject.reset()
					const isPackageApproval = Boolean(approval.requestedPackageId)

					setMessage(
						isPackageApproval
							? null
							: outcome.action === 'approve'
								? 'Approved requested host.'
								: 'Rejected host approval request.',
					)
					if (isPackageApproval) {
						setCompletedPackageApproval(action)
						return
					}

					if (typeof window !== 'undefined' && window.location.search) {
						const nextHref = payload.selectedSecret
							? buildHrefWithUpdatedFilters(
									{},
									{
										pathname: buildAccountSecretPath({
											name: payload.selectedSecret.name,
											scope: payload.selectedSecret.scope,
											packageId: payload.selectedSecret.packageId,
										}),
									},
								)
							: buildHrefWithUpdatedFilters({}, { pathname: secretsBasePath })
						const nextUrl = new URL(nextHref, window.location.href)
						nextUrl.searchParams.delete('allowed-host')
						nextUrl.searchParams.delete('capability')
						nextUrl.searchParams.delete('package_id')
						nextUrl.searchParams.delete('package')
						nextUrl.searchParams.delete('names')
						nextUrl.searchParams.delete('name')
						// `navigate` is async (preload-then-commit); the commit render
						// consumes its preloaded data through `secretsData`.
						navigate(`${nextUrl.pathname}${nextUrl.search}`)
					}
				} catch (error) {
					if (!isCurrent()) return
					resetMutations()
					approve.reset()
					reject.reset()

					setErrorMessage(
						error instanceof Error
							? error.message
							: 'Unable to process approval.',
					)
				} finally {
					if (isCurrent()) {
						resetMutations()
						approve.reset()
						reject.reset()
					}
				}
			})()
		} finally {
			runExclusiveActor.send({ type: 'SETTLED' })
		}
	}

	const isRefreshingForLocationChange = false
	const [lastPayload, setLastPayload] = useState(payload)
	const dataKey = getDataRefreshKey(currentHref)
	const [lastLocation, setLastLocation] = useState(dataKey)
	if (
		(lastPayload !== payload || lastLocation !== dataKey) &&
		saveState === 'idle' &&
		submittingApprovalAction === null
	) {
		setLastPayload(payload)
		setLastLocation(dataKey)
		applyPayload(
			payload,
			selection,
			null,
			lastLocation === dataKey &&
				JSON.stringify(editorState) !== JSON.stringify(savedEditorState),
		)
	}

	const filters = readFilterState(pageLocation.search, packageOptions)
	const filteredSecrets = filterSecrets(secrets, filters, packagesById)
	const packageSelectOptions: Array<ComboboxOption> = packageOptions.map(
		(packageOption) => {
			const metadata = packagesById.get(packageOption.id)
			return {
				id: packageOption.id,
				label: metadata?.kodyId ?? packageOption.title,
				keywords: [packageOption.id],
			}
		},
	)
	const filterPackageOptions: Array<ComboboxOption> = [
		{ id: '', label: 'All packages' },
		...packageSelectOptions,
	]

	const activeSecretId = selection.selectedId ?? selectedSecret?.id ?? null
	const isMutating = saveState !== 'idle' || submittingApprovalAction != null
	const canCreatePackageSecrets = packageOptions.length > 0
	const showEditor = selection.isCreating || selectedSecret != null
	const secretValueAutofocusKey = getNewSecretValueAutofocusKey(currentHref)
	if (packageApprovalHref !== currentHref) {
		setPackageApprovalHref(currentHref)
		setCompletedPackageApproval(null)
	}

	if (packageApproval) {
		const approvalError = payload.approvalError ?? null
		const pageApprovalError = approvalError
		const alreadyGranted =
			approval != null &&
			completedPackageApproval !== 'reject' &&
			isPackageSecretApprovalAlreadyGranted({
				secrets,
				approval,
			})
		return renderPackageSecretApprovalPage({
			currentHref,
			orgSlug,
			approval,
			approvalError: pageApprovalError,
			packagesById,
			completed: completedPackageApproval,
			alreadyGranted,
			submittingAction: submittingApprovalAction,
			message: message && message !== pageApprovalError ? message : null,
			onSubmit: (action) => {
				void submitApproval(action)
			},
			expiration: approvalExpirationField('packages'),
		})
	}

	const alreadyAddedNotice = getAlreadyAddedNotice({
		href: currentHref,
		selectedSecret,
		approval,
		formatPackageId: formatAllowedPackageLabel,
	})
	const approvalCard =
		approval &&
		!isRefreshingForLocationChange &&
		!alreadyAddedNotice?.hostAlreadyAdded &&
		!alreadyAddedNotice?.packageAlreadyAdded
			? approval
			: null
	const isDetail = selection.isCreating || activeSecretId != null

	return (
		<AccountManagementShell
			layout={isDetail ? 'detail' : 'list'}
			currentHref={currentHref}
			busy={false}
		>
			{isDetail ? (
				<RecordBackLink href={listHref}>Back to secrets</RecordBackLink>
			) : (
				<AccountPageHeader
					entity="secrets"
					title="Secrets"
					description="Passwords and tokens Kody can use for you."
					currentHref={currentHref}
					actions={
						<Button
							type="button"
							disabled={isMutating}
							onClick={() => {
								if (isMutating) return
								navigate(buildNewSecretHref(getCurrentSearch()))
							}}
							variant="primary"
						>
							New secret
						</Button>
					}
				/>
			)}

			{approvalCard
				? renderSecretApprovalCard({
						approvalCard,
						packagesById,
						disabled: isMutating || isRefreshingForLocationChange,
						onSubmit: (action) => void submitApproval(action),
						expiration: approvalExpirationField(
							approvalCard.requestedPackageId ? 'packages' : 'hosts',
						),
					})
				: null}
			{alreadyAddedNotice
				? renderAlreadyAddedNotice(alreadyAddedNotice.items)
				: null}

			<AccountManagementStatusToast
				tone={messageStatus?.tone}
				onDismiss={() => setMessage(null)}
			>
				{message}
			</AccountManagementStatusToast>

			{isDetail ? (
				showEditor ? (
					<SecretEditor
						{...editor.editorProps}
						isCreating={selection.isCreating}
						selectedSecret={selectedSecret}
						packageOptions={packageOptions}
						packageSelectOptions={packageSelectOptions}
						canCreatePackageSecrets={canCreatePackageSecrets}
						isMutating={isMutating}
						secretValueAutofocusKey={secretValueAutofocusKey}
						disconnected={selectedSecret?.disconnected === true}
					/>
				) : (
					<h1>Secret not found</h1>
				)
			) : (
				<RecordTable
					ariaLabel="Saved secrets"
					countLabel={`${filteredSecrets.length} of ${secrets.length} shown`}
					collectionEmpty={
						secrets.length === 0 &&
						!filters.search &&
						filters.scope === 'all' &&
						!filters.packageId
					}
					emptyLabel={
						secrets.length === 0
							? 'No secrets yet. Create one to get started.'
							: 'No secrets match the current filters.'
					}
					toolbar={
						<>
							<RecordTableSearch
								label="Search secrets"
								placeholder="Search secrets"
								value={secretsSearch(pageLocation.search).q ?? ''}
								onInput={(value) => {
									return updateFilters({ search: value })
								}}
							/>
							<RecordTableSelect
								label="Filter secrets by scope"
								value={filters.scope}
								onChange={(value) => {
									const nextScope = value as SecretFilterScope
									updateFilters({ scope: nextScope })
								}}
							>
								<option value="all">All scopes</option>
								<option value="user">User</option>
								<option value="package">Package</option>
							</RecordTableSelect>
							{packageOptions.length > 0 ? (
								<span css={packageFilterSlotCss}>
									<Combobox
										key={`secret-package-filter:${filters.packageId}`}
										id="secret-package-filter"
										label="Filter secrets by package"
										hideLabel
										placeholder="All packages"
										value={filters.scope === 'user' ? '' : filters.packageId}
										disabled={filters.scope === 'user'}
										options={filterPackageOptions}
										onChange={(packageId) => {
											updateFilters({ packageId })
										}}
									/>
								</span>
							) : null}
						</>
					}
					columns={[
						{ key: 'name', label: 'Secret', primary: true },
						{ key: 'scope', label: 'Scope' },
						{ key: 'package', label: 'Package' },
						{ key: 'description', label: 'Description' },
						{ key: 'ttl', label: 'Expires' },
					]}
					dataControls={{
						pageSize: false,
						visibilityKey: 'secrets',
						exportName: 'secrets',
					}}
					rows={filteredSecrets.map((secret) => ({
						id: secret.id,
						href: isMutating
							? undefined
							: relocateAccountHref(
									buildSecretHref(secret, getCurrentSearch()),
									currentHref,
								),
						cells: {
							name: (
								<span css={clampedCellCss}>
									{secret.name}
									{secret.disconnected ? ' (disconnected)' : ''}
								</span>
							),
							scope: getScopeLabel(secret.scope),
							package: (
								<span css={clampedCellCss}>{secret.packageTitle || '—'}</span>
							),
							description: (
								<span css={clampedCellCss}>{secret.description || '—'}</span>
							),
							ttl: (
								<span css={recordStampCss}>
									{secret.disconnected
										? 'Disconnected'
										: formatRelativeTtl(secret.ttlMs)}
								</span>
							),
						},
						values: {
							name: secret.name,
							package: secret.packageTitle ?? '',
							description: secret.description,
							ttl: secret.disconnected
								? 'Disconnected'
								: (secret.expiresAt ?? ''),
						},
					}))}
				/>
			)}
		</AccountManagementShell>
	)
}
