/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import { createListDetailLinks } from '#client/list-detail-route.ts'
import { matchesSearchQuery } from '#client/search-filter.ts'
import { toast } from '#client/toast.ts'
import { deleteAccountMemory } from '#start/server/account-mutations'
import type {
	AccountMemoriesLoaderData,
	AccountMemoryListItem,
} from '#universal/loader-data.ts'
import { buildMemoriesExportFilename } from '#universal/memory-export.ts'
import { relocateAccountHref } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import {
	cardTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { useMutation } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { usePageInvalidation } from '../page-invalidation.ts'
import { memoriesSearch } from '../filter-search.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import {
	RecordChips,
	RecordTable,
	RecordTableSearch,
	recordBodyCss,
	recordCellClamp,
} from './record-table.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

const clampedCellCss = recordCellClamp(30)
// The summary takes the room the short columns leave, so it fills its cell.
const summaryCellCss = recordCellClamp(120)
/**
 * One line in the table. As a stacked card below 620px the text has room
 * to wrap, so it gets two lines before the ellipsis instead of one.
 */
const twoLineCardCss = {
	'@container (max-width: 620px)': {
		display: '-webkit-box',
		WebkitBoxOrient: 'vertical' as const,
		WebkitLineClamp: 2,
		maxWidth: '100%',
		whiteSpace: 'normal' as const,
	},
}
const twoLineCardCellCss = [clampedCellCss, twoLineCardCss]
const twoLineSummaryCellCss = [summaryCellCss, twoLineCardCss]

const accountMemoriesExportPath = routes.accountMemoriesExport.href()
const memoriesRoute = createListDetailLinks('/account/memories')

type MessageTone = 'info' | 'error'
type DeleteMode = 'soft' | 'hard' | null

function filterMemories(
	memories: Array<AccountMemoryListItem>,
	search: string,
) {
	return memories.filter((memory) =>
		matchesSearchQuery(search, [
			memory.subject,
			memory.category,
			memory.status,
			memory.summary,
			...memory.tags,
		]),
	)
}

function buildMemoriesExportHref(includeDeleted: boolean, org: string | null) {
	const requestUrl = new URL(accountMemoriesExportPath, 'http://localhost')
	if (includeDeleted) requestUrl.searchParams.set('includeDeleted', 'true')
	if (org) requestUrl.searchParams.set('org', org)
	return `${requestUrl.pathname}${requestUrl.search}`
}

function statusLabel(status: AccountMemoryListItem['status']) {
	switch (status) {
		case 'active':
			return 'Active'
		case 'archived':
			return 'Archived'
		case 'deleted':
			return 'Deleted'
		default:
			status satisfies never
			return 'Unknown'
	}
}

function statusColor(status: AccountMemoryListItem['status']) {
	switch (status) {
		case 'active':
			return colors.primary
		case 'archived':
			return colors.textMuted
		case 'deleted':
			return colors.error
		default:
			status satisfies never
			return colors.textMuted
	}
}

function formatOptional(value: string | null | undefined) {
	return value?.trim() ? value : '—'
}

export function AccountMemoriesPage({
	payload,
	currentHref,
	selectedId,
}: {
	payload: AccountMemoriesLoaderData
	currentHref: string
	selectedId: string | null
}) {
	const { actorKey, orgSlug, pageLocation } = useMatchedPageScope()
	const memories = payload.memories
	const selectedMemory = payload.selectedMemory
	const legacyReadOnly = payload.legacyReadOnly
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const [deleteMode, setDeleteMode] = useState<DeleteMode>(null)
	const invalidatePages = usePageInvalidation(mutationResources)
	const captureSubmitter = useSubmitterScope()
	const deleteMutation = useMutation({
		mutationKey: ['memories', actorKey, orgSlug],
		retry: false,
		mutationFn: async (input: {
			memoryId: string
			force: boolean
			orgSlug: string | null
			isCurrentSubmitter: () => boolean
		}) => {
			return deleteAccountMemory({
				data: {
					memoryId: input.memoryId,
					force: input.force,
					orgSlug: input.orgSlug ?? undefined,
				},
			})
		},
		onMutate: () => invalidatePages,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
		onError: (error, input) => {
			if (input.isCurrentSubmitter()) toast.error(error.message)
		},
	})
	const actionState = deleteMutation.isPending ? 'busy' : 'idle'
	const router = useRouter()
	const [returningToList, setReturningToList] = useState(false)
	const navigate = (href: string) =>
		router.navigate({
			to: relocateAccountHref(href, currentHref),
			resetScroll: false,
		})

	function getCurrentHref() {
		return currentHref
	}

	function getCurrentSearch() {
		return new URL(getCurrentHref(), 'http://localhost').search
	}

	function updateFilters(next: { search?: string; includeDeleted?: boolean }) {
		const matchedUrl = new URL(currentHref, 'http://localhost')
		const samePage = router.latestLocation.pathname === matchedUrl.pathname
		return router.navigate({
			to: matchedUrl.pathname,
			replace: true,
			resetScroll: false,
			search: (previous: Record<string, unknown>) => {
				// Keep an in-flight search edit when a second filter changes.
				// Another page's pending search never belongs to this toolbar.
				const search: Record<string, unknown> = samePage
					? { ...previous }
					: { ...pageLocation.search }
				if (next.search !== undefined) {
					if (next.search) search.q = next.search
					else delete search.q
				}
				if (next.includeDeleted !== undefined) {
					if (next.includeDeleted) search.includeDeleted = true
					else delete search.includeDeleted
				}
				return search
			},
		})
	}

	function showMessage(nextMessage: string | null, tone: MessageTone = 'info') {
		setFeedback(createUiFeedback(nextMessage, tone))
	}

	function clearDeleteMode() {
		setDeleteMode(null)
	}

	async function postDelete(input: { memoryId: string; force: boolean }) {
		if (legacyReadOnly || actionState !== 'idle' || returningToList) return
		showMessage(null)
		const isCurrentSubmitter = captureSubmitter()
		// Stay busy through the list return. The include-deleted checkbox
		// enables as soon as the mutation settles; a click in that gap races
		// this navigation and the list replace drops the new filter.
		setReturningToList(true)
		try {
			await deleteMutation.mutateAsync({
				...input,
				orgSlug,
				isCurrentSubmitter,
			})
			if (!isCurrentSubmitter()) return
			clearDeleteMode()
			// The list route remounts this page, so an inline message would be
			// lost on the way back; a toast survives the navigation.
			toast.success(
				input.force ? 'Memory permanently deleted.' : 'Memory soft-deleted.',
			)
			await navigate(memoriesRoute.buildListHref(getCurrentSearch()))
		} catch (error) {
			if (!isCurrentSubmitter()) return
			setDeleteMode(null)
			showMessage(
				error instanceof Error ? error.message : 'Unable to delete memory.',
				'error',
			)
		} finally {
			setReturningToList(false)
		}
	}

	// A background refresh of the same memory keeps the confirmation open;
	// only moving to another memory (or the list) dismisses it.
	const [lastSelectedId, setLastSelectedId] = useState(selectedId)
	if (lastSelectedId !== selectedId) {
		setLastSelectedId(selectedId)
		clearDeleteMode()
	}

	const isMutating = actionState !== 'idle' || returningToList
	const filters = memoriesSearch(pageLocation.search)
	const search = filters.q?.trim() ?? ''
	const includeDeleted = filters.includeDeleted
	const filteredMemories = filterMemories(memories, search)
	// Deleted memories load only on request, so "Include deleted" keeps its
	// toolbar even with nothing listed.
	const memoriesEmpty = memories.length === 0 && !search && !includeDeleted
	const detailMemory = selectedMemory?.id === selectedId ? selectedMemory : null
	const showMemoryNotFound = selectedId !== null && !detailMemory

	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={false}
		>
			<AccountPageHeader
				entity="memories"
				title="Memories"
				description={
					legacyReadOnly
						? 'Memory is personal-only. Team workspaces no longer keep a memory list, open your personal account Memories page.'
						: 'Personal long-term memories for your account. Agents create and update them; you can browse, filter, and delete here.'
				}
				currentHref={currentHref}
			/>

			{message ? (
				<AccountManagementMessage tone={messageTone}>
					{message}
				</AccountManagementMessage>
			) : null}

			{legacyReadOnly ? (
				<AccountManagementMessage tone="info">
					Team-org memory was retired (ADR 0072). Facts that lived here were
					copied to each reader&apos;s personal org. Shared org knowledge
					belongs in documented packages and org instructions, not memory. Open
					your personal org&apos;s Memories page to browse what agents recall.
				</AccountManagementMessage>
			) : null}
			{!legacyReadOnly ? (
				<>
					{memories.length >= 100 ? (
						<p
							css={{
								margin: 0,
								color: colors.textMuted,
								fontSize: typography.fontSize.sm,
							}}
						>
							Showing the 100 most recent personal memories.
						</p>
					) : null}
					<RecordTable
						mode="expand"
						stackWhenNarrow
						ariaLabel="Saved memories"
						selectedId={selectedId}
						onNavigate={() => {
							setDeleteMode(null)
							showMessage(null)
						}}
						countLabel={`${filteredMemories.length} of ${memories.length} shown`}
						collectionEmpty={memoriesEmpty}
						emptyLabel={
							memories.length === 0
								? 'No memories yet. Your agents save them as they work.'
								: 'No memories match the current filters.'
						}
						emptyAction={
							// The toolbar is gone with nothing to list, and deleted
							// memories would have no way back without it.
							memoriesEmpty ? (
								<Button
									type="button"
									variant="secondary"
									size="sm"
									disabled={isMutating}
									onClick={() => {
										updateFilters({ includeDeleted: true })
									}}
								>
									Show deleted memories
								</Button>
							) : undefined
						}
						toolbar={
							<>
								<RecordTableSearch
									label="Search memories"
									placeholder="Search subject, category, tags, summary"
									value={filters.q ?? ''}
									disabled={isMutating}
									onInput={(value) => {
										return updateFilters({ search: value })
									}}
								/>
								<label
									css={{
										display: 'flex',
										alignItems: 'center',
										gap: spacing.xs,
										flex: 'none',
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
										whiteSpace: 'nowrap',
									}}
								>
									<Checkbox
										checked={includeDeleted}
										disabled={isMutating}
										onChange={(event) => {
											updateFilters({
												includeDeleted: event.currentTarget.checked,
											})
										}}
									/>
									Include deleted
								</label>
								<Button
									href={buildMemoriesExportHref(includeDeleted, orgSlug)}
									download={buildMemoriesExportFilename()}
									variant="secondary"
									size="sm"
								>
									Export
								</Button>
							</>
						}
						columns={[
							// One-word columns stay narrow; the subject and summary,
							// which are sentences, take what is left.
							{ key: 'subject', label: 'Subject', primary: true, width: '26%' },
							{ key: 'status', label: 'Status', width: '7rem' },
							{ key: 'category', label: 'Category', width: '8rem' },
							{ key: 'tags', label: 'Tags', width: '18%' },
							{ key: 'summary', label: 'Summary' },
						]}
						dataControls={{
							// The expanded record must stay on screen, so the list never pages.
							// The toolbar's Export already covers every memory in full.
							pageSize: false,
							// The server sends the newest 100; sorting part of them misleads.
							sorting: payload.complete,
							visibilityKey: 'memories',
						}}
						rows={filteredMemories.map((item) => ({
							id: item.id,
							// A delete or restore is in flight; navigating away from
							// the row being mutated would strand the confirmation.
							href: isMutating
								? undefined
								: memoriesRoute.buildDetailHref(
										item.id,
										getCurrentSearch(),
										currentHref,
									),
							cells: {
								subject: <span css={twoLineCardCellCss}>{item.subject}</span>,
								status: (
									<span css={{ color: statusColor(item.status) }}>
										{statusLabel(item.status)}
									</span>
								),
								category: item.category ?? '—',
								tags: <RecordChips items={item.tags} empty="—" />,
								summary: (
									<span css={twoLineSummaryCellCss}>{item.summary}</span>
								),
							},
							values: {
								subject: item.subject,
								status: statusLabel(item.status),
								category: item.category ?? '',
								tags: item.tags.join(', '),
								summary: item.summary,
							},
						}))}
						record={
							detailMemory ? (
								<section css={recordBodyCss}>
									<div css={{ display: 'grid', gap: spacing.xs }}>
										<h2 css={cardTitleCss}>{detailMemory.subject}</h2>
										<p css={descriptionCss}>{detailMemory.summary}</p>
									</div>

									<MetadataGrid
										items={[
											{
												label: 'Status',
												value: (
													<span
														css={{
															color: statusColor(detailMemory.status),
														}}
													>
														{statusLabel(detailMemory.status)}
													</span>
												),
											},
											{
												label: 'Category',
												value: formatOptional(detailMemory.category),
											},
											{
												label: 'Tags',
												value:
													detailMemory.tags.length > 0
														? detailMemory.tags.join(', ')
														: '—',
											},
											{
												label: 'Dedupe key',
												value: formatOptional(detailMemory.dedupeKey),
											},
											{
												label: 'Created',
												value: (
													<TimestampValue value={detailMemory.createdAt} />
												),
											},
											{
												label: 'Updated',
												value: (
													<TimestampValue value={detailMemory.updatedAt} />
												),
											},
											{
												label: 'Last accessed',
												value: (
													<TimestampValue value={detailMemory.lastAccessedAt} />
												),
											},
											{
												label: 'Deleted',
												value: (
													<TimestampValue value={detailMemory.deletedAt} />
												),
											},
										]}
									/>

									<div css={fieldCss}>
										<span css={fieldLabelCss}>Details</span>
										<p
											css={{
												margin: 0,
												padding: spacing.sm,
												borderRadius: radius.md,
												border: `1px solid ${colors.border}`,
												backgroundColor: colors.background,
												color: colors.text,
												whiteSpace: 'pre-wrap',
												overflowWrap: 'anywhere',
											}}
										>
											{detailMemory.details.trim() ? detailMemory.details : '—'}
										</p>
									</div>

									<div css={fieldCss}>
										<span css={fieldLabelCss}>Source URIs</span>
										{detailMemory.sourceUris.length === 0 ? (
											<p css={{ margin: 0, color: colors.textMuted }}>—</p>
										) : (
											<ul
												css={{
													margin: 0,
													paddingLeft: spacing.lg,
													display: 'grid',
													gap: spacing.xs,
												}}
											>
												{detailMemory.sourceUris.map((uri) => (
													<li key={uri}>
														<SiteLink
															href={uri}
															target="_blank"
															rel="noreferrer"
															css={{
																color: colors.primary,
																overflowWrap: 'anywhere',
															}}
														>
															{uri}
														</SiteLink>
													</li>
												))}
											</ul>
										)}
									</div>

									{legacyReadOnly ? (
										<p css={{ margin: 0, color: colors.textMuted }}>
											Read-only legacy row. Manage personal memories on your
											personal org.
										</p>
									) : (
										<div
											css={{
												display: 'flex',
												gap: spacing.sm,
												flexWrap: 'wrap',
												alignItems: 'center',
											}}
										>
											<Button
												type="button"
												disabled={
													isMutating || detailMemory.status === 'deleted'
												}
												onClick={() => setDeleteMode('soft')}
												variant="danger"
											>
												Soft delete
											</Button>
											<Button
												type="button"
												disabled={isMutating}
												onClick={() => setDeleteMode('hard')}
												variant="danger"
											>
												Delete permanently
											</Button>
											<Dialog
												open={deleteMode !== null}
												onClose={() => {
													if (!isMutating) setDeleteMode(null)
												}}
												role="alertdialog"
												title={
													deleteMode === 'soft'
														? 'Soft delete this memory?'
														: 'Delete this memory permanently?'
												}
												data-testid="memory-delete-dialog"
											>
												<p css={{ margin: 0, overflowWrap: 'anywhere' }}>
													{deleteMode === 'soft'
														? `Agents stop using "${detailMemory.subject}". It stays in this list under Include deleted until you delete it permanently.`
														: `This removes "${detailMemory.subject}" for good. You cannot undo this.`}
												</p>
												<DialogActions>
													<Button
														type="button"
														variant="secondary"
														size="sm"
														disabled={isMutating}
														onClick={() => setDeleteMode(null)}
													>
														Cancel
													</Button>
													<Button
														type="button"
														variant="danger"
														size="sm"
														disabled={isMutating}
														data-testid="memory-delete-confirm"
														onClick={() => {
															void postDelete({
																memoryId: detailMemory.id,
																force: deleteMode === 'hard',
															})
														}}
														pending={isMutating}
														pendingLabel="Deleting..."
													>
														{deleteMode === 'soft'
															? 'Soft delete'
															: 'Delete permanently'}
													</Button>
												</DialogActions>
											</Dialog>
										</div>
									)}
								</section>
							) : showMemoryNotFound ? (
								<div css={{ ...recordBodyCss, gap: spacing.sm }}>
									<h2
										css={{
											margin: 0,
											fontSize: typography.fontSize.lg,
											fontWeight: typography.fontWeight.semibold,
											color: colors.text,
										}}
									>
										Memory not found
									</h2>
									<p css={{ margin: 0, color: colors.textMuted }}>
										This memory does not exist for this account or is
										unavailable.
									</p>
								</div>
							) : null
						}
					/>
				</>
			) : null}
		</AccountManagementShell>
	)
}

const mutationResources = [
	'loadMemoriesPage',
	'loadUsagePage',
	'loadOnboarding',
	'loadAccountPage',
] as const
