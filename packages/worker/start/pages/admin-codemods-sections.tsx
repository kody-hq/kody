/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { formatFindings } from '#client/routes/admin-codemods-shared.ts'
import type {
	AdminCodemodListItem,
	AdminCodemodRunItemListItem,
	AdminCodemodRunListItem,
} from '#universal/loader-data.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { css } from '@emotion/react'
import type { ButtonHTMLAttributes } from 'react'
import { formatNullableTimestamp } from '../components/local-timestamp.tsx'
import {
	AccountManagementMessage,
	AccountManagementPanel,
} from './account-management-components.tsx'
import {
	RecordTable,
	recordBodyCss,
	recordCellClamp,
	recordStampCss,
	type RecordTableColumn,
} from './record-table.tsx'
/**
 * The live run and the history drill-down list the same item shape, so they
 * share one column set.
 */
const codemodItemColumns: Array<RecordTableColumn> = [
	{ key: 'kodyId', label: 'kodyId', primary: true },
	{ key: 'userId', label: 'userId' },
	{ key: 'status', label: 'status' },
	{ key: 'changedPaths', label: 'changedPaths' },
	{ key: 'findings', label: 'findings' },
	{ key: 'error', label: 'error' },
]
const clampedCellCss = css(recordCellClamp(24))
type CodemodItemDisplay = {
	id: string
	kodyId: string
	userId: string
	status: string
	changedPaths: Array<string>
	findings: Array<{
		path: string | null
		message: string
	}>
	error: string | null
}
type DestructiveButtonProps = (
	action: string,
	id: string,
	onConfirm: () => void,
) => Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onBlur' | 'onClick'>
function formatChangedPaths(paths: Array<string>) {
	if (paths.length === 0) return 'None'
	const shown = paths.slice(0, 3).join(', ')
	return paths.length > 3 ? `${shown} +${paths.length - 3} more` : shown
}

export function renderCodemodItemsTable(input: {
	ariaLabel: string
	emptyLabel?: string
	items: Array<CodemodItemDisplay>
}) {
	return (
		<RecordTable
			mode="none"
			ariaLabel={input.ariaLabel}
			scrollHeight="28rem"
			emptyLabel={input.emptyLabel ?? 'No items.'}
			columns={codemodItemColumns}
			// Live results stream in and history loads more on demand, so the
			// loaded rows are partial: search them, but do not sort or page.
			dataControls={{
				search: { label: 'Search items' },
				sorting: false,
				pageSize: false,
				exportName: 'codemod-items',
				visibilityKey: 'admin-codemod-items',
			}}
			rows={input.items.map((item) => ({
				id: item.id,
				values: {
					userId: item.userId,
					changedPaths: item.changedPaths.join(' '),
					error: item.error,
				},
				cells: {
					kodyId: item.kodyId,
					userId: <span css={clampedCellCss}>{item.userId}</span>,
					status: item.status,
					changedPaths: (
						<span
							css={clampedCellCss}
							title={item.changedPaths.join('\n') || undefined}
						>
							{formatChangedPaths(item.changedPaths)}
						</span>
					),
					findings: formatFindings(item.findings),
					error: <span css={clampedCellCss}>{item.error ?? '—'}</span>,
				},
			}))}
		/>
	)
}
export function renderRegisteredCodemodsPanel(
	codemods: Array<AdminCodemodListItem>,
) {
	return (
		<AccountManagementPanel
			title="Registered codemods"
			description="Transforms available to the package codemod engine."
		>
			{codemods.length === 0 ? (
				<p css={{ margin: 0, color: colors.textMuted }}>
					No package codemods are registered.
				</p>
			) : (
				<RecordTable
					mode="none"
					ariaLabel="Registered codemods"
					columns={[
						{ key: 'id', label: 'Codemod', primary: true },
						{ key: 'description', label: 'Description' },
					]}
					dataControls={{
						search: { label: 'Search codemods' },
						exportName: 'registered-codemods',
						visibilityKey: 'admin-registered-codemods',
					}}
					rows={codemods.map((codemod) => ({
						id: codemod.id,
						values: { id: codemod.id },
						cells: {
							id: (
								<code css={{ fontSize: typography.fontSize.sm }}>
									{codemod.id}
								</code>
							),
							description: codemod.description,
						},
					}))}
				/>
			)}
		</AccountManagementPanel>
	)
}
export function RunHistoryPanel(input: {
	refreshFailed?: boolean
	runs: Array<AdminCodemodRunListItem>
	selectedHistoryRunId: string | null
	historyRun: AdminCodemodRunListItem | null
	historyItems: Array<AdminCodemodRunItemListItem>
	historyLoading: boolean
	historyError: string | null
	historyNextAfterId: string | null
	canMutate: boolean
	isRevertConfirmActive: (runId: string) => boolean
	getDestructiveButtonProps: DestructiveButtonProps
	onShowDetails: (runId: string) => void
	onLoadMore: () => void
	onRevert: (run: AdminCodemodRunListItem) => void
}) {
	const {
		runs,
		selectedHistoryRunId,
		historyRun,
		historyItems,
		historyLoading,
		historyError,
		historyNextAfterId,
		canMutate,
	} = input
	return (
		<AccountManagementPanel
			title="Run history"
			description="Recent fleet and filtered package codemod runs."
		>
			{input.refreshFailed ? (
				<AccountManagementMessage tone="error">
					Run history may be out of date. Reload before retrying.
				</AccountManagementMessage>
			) : null}
			{runs.length === 0 ? (
				input.refreshFailed ? null : (
					<p css={{ margin: 0, color: colors.textMuted }}>
						No runs recorded yet.
					</p>
				)
			) : (
				<RecordTable
					mode="expand"
					ariaLabel="Codemod run history"
					selectedId={selectedHistoryRunId}
					columns={[
						{ key: 'run', label: 'Run ID', primary: true },
						{ key: 'created', label: 'Created' },
						{ key: 'codemod', label: 'Codemod' },
						{ key: 'mode', label: 'Mode' },
						{ key: 'status', label: 'Status' },
						{ key: 'scope', label: 'Scope' },
						{ key: 'initiatedBy', label: 'Initiated by' },
						{
							key: 'actions',
							label: 'Actions',
							sortable: false,
							searchable: false,
						},
					]}
					dataControls={{
						search: { label: 'Search runs' },
						// Paging could hide the expanded run.
						pageSize: false,
						// The server sends the newest 50 runs; sorting part of the
						// history would mislead.
						sorting: runs.length < 50,
						exportName: 'codemod-runs',
						visibilityKey: 'admin-codemod-runs',
					}}
					rows={runs.map((run) => {
						const revertConfirmActive = input.isRevertConfirmActive(run.id)
						// Abandoned and failed apply runs can hold applied items
						// too; only an actively-paging run is off limits for revert.
						const canRevert =
							!input.refreshFailed &&
							run.mode === 'apply' &&
							run.status !== 'running'
						return {
							id: run.id,
							values: {
								run: run.id,
								created: run.createdAt,
								codemod: run.codemodId,
								scope: run.scopeUserId ?? 'fleet',
								initiatedBy: run.initiatedByUserId,
							},
							cells: {
								run: (
									<code
										title={run.id}
										css={{ fontSize: typography.fontSize.sm }}
									>
										{run.id.slice(0, 8)}
									</code>
								),
								created: (
									<span css={recordStampCss}>
										{formatNullableTimestamp(run.createdAt)}
									</span>
								),
								codemod: (
									<code css={{ fontSize: typography.fontSize.sm }}>
										{run.codemodId}
									</code>
								),
								mode: run.mode,
								status: run.status,
								scope: (
									<span css={clampedCellCss}>{run.scopeUserId ?? 'fleet'}</span>
								),
								initiatedBy: (
									<span css={clampedCellCss}>{run.initiatedByUserId}</span>
								),
								actions: (
									<span
										css={{
											display: 'flex',
											gap: spacing.xs,
											flexWrap: 'wrap',
										}}
									>
										<Button
											type="button"
											disabled={historyLoading}
											onClick={() => {
												input.onShowDetails(run.id)
											}}
											variant="secondary"
										>
											{selectedHistoryRunId === run.id && historyLoading ? (
												<LoadingIndicator inline label="Loading details" />
											) : (
												'Details'
											)}
										</Button>
										{canRevert ? (
											<Button
												type="button"
												disabled={!canMutate}
												{...input.getDestructiveButtonProps(
													'revert-history',
													run.id,
													() => {
														input.onRevert(run)
													},
												)}
												variant="danger"
											>
												{revertConfirmActive ? 'Confirm revert' : 'Revert'}
											</Button>
										) : null}
									</span>
								),
							},
						}
					})}
					record={
						selectedHistoryRunId ? (
							<div css={recordBodyCss}>
								<p css={descriptionCss}>
									Details for <code>{selectedHistoryRunId}</code>
									{historyRun
										? ` · ${historyRun.mode} · ${historyRun.status}`
										: ''}
								</p>
								{historyLoading && historyItems.length === 0 ? (
									<LoadingIndicator label="Loading items…" />
								) : null}
								{historyError ? (
									<AccountManagementMessage tone="error">
										{historyError}
									</AccountManagementMessage>
								) : null}
								{historyItems.length > 0 ? (
									renderCodemodItemsTable({
										ariaLabel: 'Run items',
										items: historyItems,
									})
								) : !historyLoading && !historyError ? (
									<p
										css={{
											margin: 0,
											color: colors.textMuted,
										}}
									>
										No items for this run.
									</p>
								) : null}
								{historyNextAfterId ? (
									<Button
										type="button"
										disabled={historyLoading}
										onClick={() => {
											input.onLoadMore()
										}}
										variant="secondary"
									>
										{historyLoading ? (
											<LoadingIndicator inline label="Loading…" />
										) : (
											'Load more'
										)}
									</Button>
								) : null}
							</div>
						) : null
					}
				/>
			)}
		</AccountManagementPanel>
	)
}
