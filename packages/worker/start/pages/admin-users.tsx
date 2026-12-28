/** @jsxImportSource @emotion/react */
import {
	RecordBackLink,
	recordHref,
	useReturnToList,
} from './record-navigation.tsx'
import { routes } from '#universal/routes.ts'
import { SiteLink } from '../components/site-link.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useActorRef } from '@xstate/react'
import { submissionGateState } from '#client/routes/submission-gate-state.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { isAdminUserVerificationFilter } from '#universal/email-verification-delivery.ts'
import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from '@tanstack/react-query'
import { useRouteContext, useRouter } from '@tanstack/react-router'
import { type FormEvent, useCallback, useState } from 'react'
import { adminUsersFilters, adminUsersSearch } from '../admin-users-input.ts'
import {
	adminUserSortKeys,
	readAdminListSort,
	type AdminUserSort,
} from '#universal/admin-list-sort.ts'
import { readEveryPage } from './record-table-export-pages.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import {
	type AdminUserFilterState,
	buildUserDetailHrefFrom,
} from '#client/routes/admin-users-shared.ts'
import {
	readAdminUsersPage,
	readAdminUserUsage,
} from '#start/server/admin-controls'
import {
	assignAdminUserRole,
	removeAdminUserRole,
	suspendAdminUser,
	unsuspendAdminUser,
	resumeAdminUserEmail,
	verifyAdminUserEmail,
	mintAdminUserVerificationUrl,
	createAdminUser,
} from '#start/server/admin-mutations'
import type {
	AdminCreatedUserSetup,
	AdminUsersLoaderData,
} from '#universal/loader-data.ts'
import type { RoleName } from '#universal/permissions.ts'
import {
	AccountManagementMessage,
	AccountManagementStatusToast,
	useStatusMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AdminPageHeader,
	TimestampValue,
} from './account-management-components.tsx'
import { AdminCreateUserPanel } from './admin-users-create.tsx'
import {
	type AdminUsersActionState,
	AdminUserDetail,
} from './admin-users-detail.tsx'
import {
	recordCellClamp,
	RecordChips,
	RecordTable,
	RecordTableSearch,
	RecordTableSelect,
	type RecordTableRow,
} from './record-table.tsx'
const clampedCellCss = recordCellClamp(28)
type UsageStatus = 'loading' | 'ready' | 'error'
export function AdminUsersPage(props: {
	payload: AdminUsersLoaderData
	currentHref: string
	selectedStableUserId: string | null
}) {
	const invalidatePages = usePageInvalidation(mutationResources)
	const invalidateOwnPermissions = usePageInvalidation('permissions', {
		refreshShell: true,
	})
	const { actorKey } = useRouteContext({ from: '__root__' })
	const router = useRouter()
	const { pageLocation } = useMatchedPageScope()
	const client = useQueryClient()
	const captureScope = useSubmitterScope()
	const availableRoles = props.payload.availableRoles
	const selectedUserFallback = props.payload.selectedUser
	const [loadAdditionalPages, setLoadAdditionalPages] = useState(false)
	const listFilters = adminUsersFilters(pageLocation.search)
	const additional = useInfiniteQuery({
		queryKey: ['admin-users-pages', actorKey, listFilters],
		initialPageParam: props.payload.page + 1,
		enabled:
			loadAdditionalPages &&
			props.payload.page * props.payload.pageSize < props.payload.total,
		queryFn: ({ pageParam, signal }) =>
			readAdminUsersPage({
				data: {
					...listFilters,
					page: pageParam,
				},
				signal,
			}),
		getNextPageParam: (last) =>
			last.page * last.pageSize < last.total ? last.page + 1 : undefined,
	})
	const userMap = new Map(
		props.payload.users.map((user) => [user.stableUserId, user]),
	)
	for (const page of additional.data?.pages ?? [])
		for (const user of page.users)
			if (!userMap.has(user.stableUserId)) userMap.set(user.stableUserId, user)
	const usersSnapshot = {
		items: [...userMap.values()],
		hasMore: additional.data
			? additional.hasNextPage
			: props.payload.page * props.payload.pageSize < props.payload.total,
		totalCount: props.payload.total,
		isLoadingMore: additional.isFetching,
		error: additional.error?.message ?? null,
	}
	const write = useMutation({
		mutationFn: async (input: {
			perform: () =>
				| ReturnType<typeof createAdminUser>
				| ReturnType<typeof mintAdminUserVerificationUrl>
				| ReturnType<typeof assignAdminUserRole>
			actorKey: string | null
			target: string | null
			permissions: boolean
			action: Exclude<AdminUsersActionState, 'idle'>
		}) => input.perform(),
		onMutate: (input) => ({
			reconcile: input.permissions ? invalidateOwnPermissions : invalidatePages,
		}),
		onSettled: async (_data, _error, input, snapshot) => {
			await Promise.all([
				snapshot?.reconcile(),
				client.invalidateQueries({
					queryKey: ['admin-users-pages', input.actorKey],
				}),
				client.invalidateQueries({
					queryKey: [
						'admin-user',
						input.actorKey,
						...(input.target ? [input.target] : []),
					],
				}),
			])
		},
		gcTime: 0,
	})
	function submitUserChange(
		target: string | null,
		perform: () =>
			| ReturnType<typeof createAdminUser>
			| ReturnType<typeof mintAdminUserVerificationUrl>
			| ReturnType<typeof assignAdminUserRole>,
		action: Exclude<AdminUsersActionState, 'idle'>,
	) {
		return write.mutateAsync({
			perform,
			actorKey,
			target,
			permissions: target === actorKey,
			action,
		})
	}

	const { status, setMessage, setErrorMessage } = useStatusMessage()
	const runExclusiveActor = useActorRef(submissionGateState)
	const actionState: AdminUsersActionState = write.isPending
		? (write.variables?.action ?? 'idle')
		: 'idle'
	const [createdUser, setCreatedUser] = useState<AdminCreatedUserSetup | null>(
		null,
	)
	const [verificationLink, setVerificationLink] = useState<{
		url: string
		stableUserId: string
	} | null>(null)
	const mintedVerifyUrl = verificationLink?.url ?? null
	const mintedVerifyUrlForStableUserId = verificationLink?.stableUserId ?? null
	const [selectedRoleToAssign, setSelectedRoleToAssign] = useState(
		'user' as RoleName,
	)
	function getCurrentHref() {
		return props.currentHref
	}
	function resolveSelectedUser() {
		const selectedStableUserId = props.selectedStableUserId
		if (selectedStableUserId == null) return null
		return (
			usersSnapshot.items.find(
				(user) => user.stableUserId === selectedStableUserId,
			) ??
			(selectedUserFallback?.stableUserId === selectedStableUserId
				? selectedUserFallback
				: null)
		)
	}

	function updateFilters(
		next: Partial<AdminUserFilterState> & { sort?: AdminUserSort },
	) {
		const matchedUrl = pageLocation
		const pathname: string = matchedUrl.pathname
		const samePage = router.latestLocation.pathname === matchedUrl.pathname
		return router.navigate({
			to: pathname,
			replace: true,
			resetScroll: false,
			search: (previous: Record<string, unknown>) => {
				const search: Record<string, unknown> = samePage
					? { ...previous }
					: { ...pageLocation.search }
				for (const [filter, key] of [
					['search', 'q'],
					['role', 'role'],
					['verification', 'verification'],
					['status', 'status'],
				] as const) {
					const value = next[filter]
					if (value === undefined) continue
					if (value) search[key] = value
					else delete search[key]
				}
				if (next.sort) {
					search.sort = next.sort.id
					if (next.sort.desc) search.desc = true
					else delete search.desc
				}
				delete search.page
				return search
			},
		})
	}

	function buildUserDetailHref(stableUserId: string) {
		return buildUserDetailHrefFrom(getCurrentHref(), stableUserId)
	}
	const hasMoreUsers = usersSnapshot.hasMore
	const { isFetching: fetchingMore, fetchNextPage } = additional
	const loadMoreUsers = useCallback(async () => {
		if (fetchingMore || !hasMoreUsers) return false
		if (!loadAdditionalPages) setLoadAdditionalPages(true)
		else await fetchNextPage()
		return true
	}, [fetchingMore, hasMoreUsers, loadAdditionalPages, fetchNextPage])
	async function submitRoleAction(action: 'assign_role' | 'remove_role') {
		if (!runExclusiveActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runExclusiveActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				const isSubmissionCurrent = captureScope()
				const selectedUser = resolveSelectedUser()
				if (!selectedUser || actionState !== 'idle') return

				setMessage(null)
				try {
					await submitUserChange(
						selectedUser.stableUserId,
						() =>
							(action === 'assign_role'
								? assignAdminUserRole
								: removeAdminUserRole)({
								data: {
									stableUserId: selectedUser.stableUserId,
									role: selectedRoleToAssign,
								},
							}),
						action === 'assign_role' ? 'assigning' : 'removing',
					)
					if (!isSubmissionCurrent()) return
					setMessage(
						action === 'assign_role'
							? `Assigned ${selectedRoleToAssign} role.`
							: `Removed ${selectedRoleToAssign} role.`,
					)
				} catch (error) {
					if (!isSubmissionCurrent()) return

					setErrorMessage(
						error instanceof Error
							? error.message
							: 'Unable to update user roles.',
					)
				}
			})()
		} finally {
			runExclusiveActor.send({ type: 'SETTLED' })
		}
	}
	async function submitVerificationAction(
		action: 'mark_email_verified' | 'mint_verify_url',
	) {
		if (!runExclusiveActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runExclusiveActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				const isSubmissionCurrent = captureScope()
				const selectedUser = resolveSelectedUser()
				if (!selectedUser || actionState !== 'idle') return

				setMessage(null)
				try {
					const payload = await submitUserChange(
						selectedUser.stableUserId,
						() =>
							(action === 'mint_verify_url'
								? mintAdminUserVerificationUrl
								: verifyAdminUserEmail)({
								data: { stableUserId: selectedUser.stableUserId },
							}),
						'verifying',
					)
					if (!isSubmissionCurrent()) return
					if (
						action === 'mint_verify_url' &&
						'verifyUrl' in payload &&
						payload.verifyUrl
					) {
						setVerificationLink({
							url: payload.verifyUrl,
							stableUserId: selectedUser.stableUserId,
						})
						setMessage(
							'Minted a one-time verify link. Send it over a path that is not kody.codes.',
						)
					} else {
						setVerificationLink(null)
						setMessage('Marked email verified.')
					}
				} catch (error) {
					if (!isSubmissionCurrent()) return

					setErrorMessage(
						error instanceof Error
							? error.message
							: 'Unable to update verification.',
					)
				}
			})()
		} finally {
			runExclusiveActor.send({ type: 'SETTLED' })
		}
	}
	async function submitModerationAction(
		action: 'suspend_user' | 'unsuspend_user' | 'resume_email_outbound',
	) {
		if (!runExclusiveActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runExclusiveActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				const isSubmissionCurrent = captureScope()
				const selectedUser = resolveSelectedUser()
				if (!selectedUser || actionState !== 'idle') return

				setMessage(null)
				try {
					await submitUserChange(
						selectedUser.stableUserId,
						() =>
							(action === 'suspend_user'
								? suspendAdminUser
								: action === 'unsuspend_user'
									? unsuspendAdminUser
									: resumeAdminUserEmail)({
								data: { stableUserId: selectedUser.stableUserId },
							}),
						'moderating',
					)
					if (!isSubmissionCurrent()) return
					setMessage(
						action === 'suspend_user'
							? 'Account suspended.'
							: action === 'unsuspend_user'
								? 'Account suspension cleared.'
								: 'Outbound email resumed.',
					)
				} catch (error) {
					if (!isSubmissionCurrent()) return

					setErrorMessage(
						error instanceof Error
							? error.message
							: 'Unable to update the account.',
					)
				}
			})()
		} finally {
			runExclusiveActor.send({ type: 'SETTLED' })
		}
	}
	async function submitCreateUser(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (!runExclusiveActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runExclusiveActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				if (!(event.currentTarget instanceof HTMLFormElement)) return
				if (actionState !== 'idle') return
				const form = event.currentTarget
				const formData = new FormData(form)
				const isSubmissionCurrent = captureScope()

				setCreatedUser(null)
				setMessage(null)
				try {
					const payload = await submitUserChange(
						null,
						() =>
							createAdminUser({
								data: {
									email: String(formData.get('email') ?? '').trim(),
									username: String(formData.get('username') ?? '').trim(),
								},
							}),
						'creatingUser',
					)
					if (!isSubmissionCurrent()) return
					setCreatedUser(
						'createdUser' in payload ? payload.createdUser : createdUser,
					)
					setMessage('User created. Copy the setup link below.')

					if ('createdUser' in payload && payload.createdUser) form.reset()
				} catch (error) {
					if (!isSubmissionCurrent()) return

					setErrorMessage(
						error instanceof Error ? error.message : 'Unable to create user.',
					)
				}
			})()
		} finally {
			runExclusiveActor.send({ type: 'SETTLED' })
		}
	}
	const sentinelRef = useCallback(
		(node: HTMLDivElement | null) => {
			if (!node) return
			const observer = new IntersectionObserver(
				(entries) => {
					if (entries.some((entry) => entry.isIntersecting))
						void loadMoreUsers()
				},
				{ rootMargin: '400px' },
			)
			observer.observe(node)
			return () => observer.disconnect()
		},
		// oxlint-disable-next-line react/exhaustive-deps -- reobserve after each page so a visible sentinel loads again
		[loadMoreUsers, usersSnapshot.items.length, usersSnapshot.isLoadingMore],
	)
	const currentHref = props.currentHref
	const pending = false

	const { items: users, hasMore, totalCount, isLoadingMore } = usersSnapshot
	const filters: AdminUserFilterState = {
		search: listFilters.query,
		role: listFilters.role,
		verification: isAdminUserVerificationFilter(listFilters.verification)
			? listFilters.verification
			: '',
		status: listFilters.status,
	}
	const hasActiveFilters = Boolean(
		filters.search ||
		filters.role ||
		filters.verification ||
		filters.status === 'deleted',
	)
	const selectedStableUserId = props.selectedStableUserId
	const selectedUser = resolveSelectedUser()
	const isMutating = actionState !== 'idle'
	const selectedUsageId = selectedUser?.stableUserId ?? null
	const usageQuery = useQuery({
		meta: { actorKey },
		queryKey: ['admin-user', actorKey, selectedUsageId, 'usage'],
		enabled: selectedUsageId !== null && !selectedUser?.deleted_at,
		queryFn: ({ signal }) =>
			readAdminUserUsage({ data: { stableUserId: selectedUsageId! }, signal }),
	})
	const usageData = usageQuery.data
	const usageStatus: UsageStatus = usageQuery.isPending
		? 'loading'
		: usageQuery.isError
			? 'error'
			: 'ready'
	const usageMessage = usageQuery.error?.message ?? null
	const usageFailedForStableUserId = usageQuery.isError ? selectedUsageId : null

	// Never render one account's usage under another account's header
	// while the drill-down request is still in flight.
	const selectedUsage =
		selectedUser &&
		usageData &&
		usageData.stableUserId === selectedUser.stableUserId
			? usageData
			: null
	function userRow(
		user: AdminUsersLoaderData['users'][number],
	): RecordTableRow {
		return {
			id: user.stableUserId,
			// A role or plan mutation is in flight against the selected
			// user; navigating away mid-write would strand it.
			href: isMutating ? undefined : buildUserDetailHref(user.stableUserId),
			cells: {
				username: user.username,
				email: <span css={clampedCellCss}>{user.email}</span>,
				roles: <RecordChips items={user.roles} empty="No roles" />,
				joined: <TimestampValue value={user.created_at} />,
				active: user.last_active_at ? (
					<TimestampValue value={user.last_active_at} />
				) : (
					'—'
				),
			},
			values: {
				email: user.email,
				roles: user.roles.join(', '),
				joined: user.created_at,
				active: user.last_active_at ?? '',
			},
		}
	}
	const listHref = recordHref(
		`/admin/users${pageLocation.searchStr}`,
		'selected',
		null,
	)
	const returnToList = useReturnToList()
	const isDetail = selectedStableUserId != null

	return (
		<AccountManagementShell
			layout={isDetail ? 'detail' : 'list'}
			currentHref={currentHref}
			busy={pending}
		>
			{isDetail ? (
				<RecordBackLink href={listHref}>Back to users</RecordBackLink>
			) : (
				<AdminPageHeader
					title="Admin users"
					description="Review account metadata and manage role assignments. Plans and billing live on organizations. User content is never shown here."
					currentHref={currentHref}
				/>
			)}
			<AccountManagementStatusToast
				tone={status?.tone}
				onDismiss={() => setMessage(null)}
			>
				{status?.text}
			</AccountManagementStatusToast>

			{isDetail ? (
				selectedUser ? (
					<AdminUserDetail
						key={selectedUser.stableUserId}
						{...{
							selectedUser,
							orgs: props.payload.selectedUserOrgs,
							availableRoles,
							actionState,
							selectedRoleToAssign,
							mintedVerifyUrl,
							mintedVerifyUrlForStableUserId,
							usageStatus:
								selectedUsage || usageFailedForStableUserId === selectedUsageId
									? usageStatus
									: 'loading',
							usageMessage,
							usageFailedForStableUserId,
							selectedUsage,
							onRoleToAssignChange: (role) => {
								setSelectedRoleToAssign(role)
							},
							onSubmitRoleAction: (action) => void submitRoleAction(action),
							onSubmitVerificationAction: (action) =>
								void submitVerificationAction(action),
							onSubmitModerationAction: (action) =>
								void submitModerationAction(action),
							onAccountDeleted: (handle, handleReleased) => {
								setMessage(
									handleReleased
										? `Deleted @${handle}. The handle was released.`
										: `Deleted @${handle}. The handle is still reserved.`,
								)
								void invalidatePages()
								void returnToList(listHref)
							},
						}}
					/>
				) : (
					<h1>User not found</h1>
				)
			) : (
				<>
					{props.payload.deletionReviews?.length ? (
						<AccountManagementPanel title="Your pending deletion requests">
							{props.payload.deletionReviews.map((request) => (
								<div key={request.id}>
									<SiteLink
										href={routes.adminAccountDeletion.href({
											approvalId: request.id,
										})}
									>
										Review deletion of @{request.username}
									</SiteLink>
									{' · '}
									<TimestampValue value={request.createdAt} />
								</div>
							))}
						</AccountManagementPanel>
					) : null}
					{usersSnapshot.error ? (
						<AccountManagementMessage tone="error">
							{usersSnapshot.error}
						</AccountManagementMessage>
					) : null}
					<AdminCreateUserPanel
						{...{
							actionState,
							createdUser,
							isMutating,
							onSubmit: submitCreateUser,
						}}
					/>
					<RecordTable
						busy={pending}
						ariaLabel="User accounts"
						// Unconditional: the snapshot keeps the previous window during a
						// refetch, and dropping the slot mid-refetch resized the search
						// field the reader is typing into.
						countLabel={`${users.length} of ${totalCount} ${totalCount === 1 ? 'account' : 'accounts'}`}
						emptyLabel={
							hasActiveFilters
								? 'No users match the current filters.'
								: 'No users found.'
						}
						toolbar={
							<>
								<RecordTableSearch
									label="Search users"
									placeholder="Search by username or email"
									value={adminUsersSearch(pageLocation.search).q ?? ''}
									onInput={(value) => {
										return updateFilters({ search: value })
									}}
								/>
								<RecordTableSelect
									label="Filter users by status"
									value={filters.status}
									onChange={(value) => {
										updateFilters({
											status: value === 'deleted' ? 'deleted' : 'live',
										})
									}}
								>
									<option value="live">Live</option>
									<option value="deleted">Deleted</option>
								</RecordTableSelect>
								<RecordTableSelect
									label="Filter users by role"
									value={filters.role}
									onChange={(value) => {
										updateFilters({ role: value })
									}}
								>
									<option value="">All roles</option>
									{availableRoles.map((role) => (
										<option key={role} value={role}>
											{role}
										</option>
									))}
								</RecordTableSelect>
								<RecordTableSelect
									label="Filter users by verification"
									value={filters.verification}
									onChange={(value) => {
										updateFilters({
											verification: value === 'stalled' ? 'stalled' : '',
										})
									}}
								>
									<option value="">All verification</option>
									<option value="stalled">Stalled accepted</option>
								</RecordTableSelect>
							</>
						}
						columns={[
							{ key: 'username', label: 'Username', primary: true },
							{ key: 'email', label: 'Email' },
							{ key: 'roles', label: 'Roles', sortable: false },
							{ key: 'joined', label: 'Joined' },
							{ key: 'active', label: 'Last active' },
						]}
						rows={users.map(userRow)}
						dataControls={{
							// The server filters and sorts; more rows load on scroll.
							manual: true,
							pageSize: false,
							state: { sorting: listFilters.sort ? [listFilters.sort] : [] },
							onStateChange: ({ sorting }) => {
								const sort = readAdminListSort(
									{ sort: sorting?.[0]?.id, desc: sorting?.[0]?.desc },
									adminUserSortKeys,
								)
								if (sort) void updateFilters({ sort })
							},
							visibilityKey: 'admin-users',
							exportName: 'admin-users',
							exportRows: async () =>
								(
									await readEveryPage(
										async (page) => {
											const data = await readAdminUsersPage({
												data: { ...listFilters, page, pageSize: 100 },
											})
											return { rows: data.users, total: data.total }
										},
										(user) => user.stableUserId,
									)
								).map(userRow),
						}}
						footer={
							hasMore ? (
								<div ref={sentinelRef}>
									<Button
										type="button"
										disabled={isLoadingMore}
										onClick={() => void loadMoreUsers()}
										variant="secondary"
										css={{ width: '100%' }}
									>
										{isLoadingMore ? (
											<LoadingIndicator inline label="Loading more…" />
										) : (
											'Load more'
										)}
									</Button>
								</div>
							) : null
						}
					/>
				</>
			)}
		</AccountManagementShell>
	)
}

const mutationResources = [
	'loadAdminUsers',
	'loadAdminRoles',
	'loadAdminInsights',
	'loadAccountPage',
	'loadProfile',
	'loadUsagePage',
	'loadBillingPage',
] as const
