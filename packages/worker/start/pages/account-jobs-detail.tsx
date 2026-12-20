import { css } from '@tokenami/css'
import type { loadJobParams } from '#start/server/account-collections'
import { PageSection } from '../components/page-section.tsx'
import {
	jobParamsQuery,
	jobRecentRunsQuery,
	type JobDetailForPage,
} from '../jobs-query.ts'
import { TextLink } from '../components/text-link.tsx'
import { Table } from '../components/table.tsx'
import { Button } from '../components/button.tsx'
import { AutomationExecutionSettings } from '../components/automation-execution-settings.tsx'
import { formatTimestamp } from '#client/format-timestamp.ts'
import {
	AccountManagementMessage,
	IdValue,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { recordBodyCss } from './record-table.tsx'
import { renderHighlightedCode } from '../components/syntax-highlight.tsx'
import {
	packageHrefFromScope,
	packageScopeFromNameOrOwner,
} from '#universal/community-links.ts'
import { plainHighlightedCode } from '#universal/highlighted-code.ts'
import type { AccountJobDetail } from '#universal/loader-data.ts'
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
import {
	type PostAccountJobsAction,
	formatDurationMs,
	runNowSuccessMessage,
	runNowSuccessTone,
	statusColor,
	statusLabel,
} from './account-jobs-shared.ts'
function packageValue(
	username: string,
	job: Pick<AccountJobDetail, 'packageName' | 'packageKodyId'>,
) {
	const scope = packageScopeFromNameOrOwner({
		packageName: job.packageName,
		ownerUsername: username,
		kodyId: job.packageKodyId,
	})
	if (scope && job.packageName) {
		return (
			<TextLink href={packageHrefFromScope(scope)}>{job.packageName}</TextLink>
		)
	}
	return job.packageName ?? 'Package'
}
export function renderJobDetailPlaceholder(title: string, body: string) {
	return (
		<div {...css(recordBodyCss, { '--gap': spacing.sm })}>
			<h2
				{...css({
					'--margin': 0,
					'--font-size': typography.fontSize.lg,
					'--font-weight': typography.fontWeight.semibold,
					'--color': colors.text,
				})}
			>
				{title}
			</h2>
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>{body}</p>
		</div>
	)
}
export function renderAccountJobDetail(input: {
	actorKey: string | null
	username: string
	orgSlug?: string | null
	currentHref: string
	detail: JobDetailForPage
	isMutating: boolean
	runJobAction: PostAccountJobsAction<{ id: string }>
	setKillSwitchAction: PostAccountJobsAction<{
		id: string
		killSwitchEnabled: boolean
	}>
	navigateToList: () => void
}) {
	const {
		username,
		detail,
		isMutating,
		runJobAction,
		setKillSwitchAction,
		navigateToList,
	} = input
	return (
		<section {...css(recordBodyCss)}>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2 {...css(cardTitleCss)}>{detail.name}</h2>
				<p {...css(descriptionCss)}>
					Package-owned job. Schedule and name are owned by package publish;
					kill switch and run-now are available here. Use the kill switch to
					stop it.
				</p>
			</div>

			<MetadataGrid
				items={[
					{
						label: 'Package',
						value: packageValue(username, detail),
					},
					{
						label: 'Expires',
						value: detail.expiresAt ? (
							<>
								{detail.expired ? 'Expired ' : ''}
								<TimestampValue value={detail.expiresAt} />
							</>
						) : (
							'Never'
						),
					},
					{
						label: 'Status',
						value: (
							<span {...css({ '--color': statusColor(detail) })}>
								{statusLabel(detail)}
							</span>
						),
					},
					...(detail.enabled
						? []
						: [
								{
									label: 'Why it is off',
									value: detail.disabledReason ?? 'No reason was saved.',
								},
							]),
					{
						label: 'Schedule',
						value: detail.scheduleSummary,
					},
					{
						label: 'Timezone',
						value: detail.timezone,
					},
					{
						label: 'Next run',
						value: <TimestampValue value={detail.nextRunAt} />,
					},
					{
						label: 'Last run',
						value: <TimestampValue value={detail.lastRunAt} />,
					},
					{
						label: 'Last duration',
						value: formatDurationMs(detail.lastDurationMs),
					},
					{
						label: 'Runs',
						value: `${detail.runCount} total · ${detail.successCount} ok · ${detail.errorCount} error`,
					},
					{
						label: 'Storage id',
						value: <IdValue value={detail.storageId} label="storage id" />,
					},
					{
						label: 'Source id',
						value: <IdValue value={detail.sourceId} label="source id" />,
					},
					{
						label: 'Published commit',
						value: detail.publishedCommit ? (
							<IdValue
								value={detail.publishedCommit}
								label="published commit"
							/>
						) : (
							'—'
						),
					},
					{
						label: 'Updated',
						value: <TimestampValue value={detail.updatedAt} />,
					},
				]}
			/>

			{input.orgSlug ? (
				<AutomationExecutionSettings
					orgSlug={input.orgSlug}
					target={{ kind: 'job', jobId: detail.id }}
				/>
			) : null}

			{detail.lastRunError ? (
				<AccountManagementMessage tone="error">
					{detail.lastRunError}
				</AccountManagementMessage>
			) : null}

			<p {...css(descriptionCss)}>
				To change this job&apos;s schedule or name, update the package job
				declaration and publish the package again.
			</p>

			{input.orgSlug ? (
				<PageSection
					key={`runs:${detail.id}`}
					query={jobRecentRunsQuery(input.actorKey, {
						orgSlug: input.orgSlug,
						jobId: detail.id,
					})}
					label="Recent runs"
					loadWhenVisible
					minBlockSize="3rem"
					placeholder={null}
				>
					{(runs) =>
						runs ? renderJobRecentRuns(runs, input.currentHref) : null
					}
				</PageSection>
			) : null}

			{input.orgSlug && detail.hasParams ? (
				<PageSection
					key={`params:${detail.id}`}
					query={jobParamsQuery(input.actorKey, {
						orgSlug: input.orgSlug,
						jobId: detail.id,
					})}
					label="Params"
					loadWhenVisible
					minBlockSize="3rem"
					placeholder={null}
				>
					{(result) => (result ? renderJobParams(result) : null)}
				</PageSection>
			) : null}

			<div
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
				})}
			>
				<Button
					type="button"
					disabled={isMutating}
					onClick={() =>
						runJobAction({
							id: detail.id,
							successMessage: runNowSuccessMessage,
							successTone: runNowSuccessTone,
							failureMessage: 'Unable to run job now.',
						})
					}
					variant="primary"
				>
					Run now
				</Button>
				<Button
					type="button"
					disabled={isMutating}
					onClick={() =>
						setKillSwitchAction({
							id: detail.id,
							killSwitchEnabled: !detail.killSwitchEnabled,
							successMessage: () =>
								detail.killSwitchEnabled
									? 'Cleared kill switch.'
									: 'Enabled kill switch.',
							failureMessage: 'Unable to update kill switch.',
						})
					}
					variant="secondary"
				>
					{detail.killSwitchEnabled
						? 'Clear kill switch'
						: 'Enable kill switch'}
				</Button>
			</div>
		</section>
	)
}

function renderJobRecentRuns(
	runs: AccountJobDetail['recentRuns'],
	currentHref: string,
) {
	return (
		<div {...css(fieldCss)}>
			<span {...css(fieldLabelCss)}>Recent runs</span>
			{runs.length === 0 ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					No runs recorded yet.
				</p>
			) : (
				<div
					{...css({
						'--overflow-x': 'auto',
						'--border': `1px solid ${colors.border}`,
						'--border-radius': radius.md,
					})}
				>
					<Table>
						<thead>
							<tr>
								{[
									'Started',
									'Finished',
									'Status',
									'Trigger',
									'Duration',
									'Error',
									'',
								].map((heading) => (
									<th
										key={heading || 'logs'}
										{...css({
											'--text-align': 'left',
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
											'--color': colors.textMuted,
											'--font-weight': typography.fontWeight.medium,
										})}
									>
										{heading}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{runs.map((run) => (
								<tr key={run.id}>
									<td
										{...css({
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
										})}
									>
										{formatTimestamp(run.startedAt)}
									</td>
									<td
										{...css({
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
										})}
									>
										{formatTimestamp(run.finishedAt)}
									</td>
									<td
										{...css({
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
											'--color':
												run.status === 'error'
													? colors.error
													: run.status === 'running'
														? colors.textMuted
														: colors.primary,
										})}
									>
										{run.status}
									</td>
									<td
										{...css({
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
										})}
									>
										{run.trigger}
									</td>
									<td
										{...css({
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
										})}
									>
										{formatDurationMs(run.durationMs)}
									</td>
									<td
										{...css({
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
											'--color': colors.textMuted,
											'--max-width': '16rem',
											'--overflow-wrap': 'anywhere',
										})}
									>
										{run.error ?? '—'}
									</td>
									<td
										{...css({
											'--padding': spacing.sm,
											'--border-bottom': `1px solid ${colors.border}`,
										})}
									>
										<TextLink
											href={relocateAccountHref(
												`/account/activity/${encodeURIComponent(run.id)}`,
												currentHref,
											)}
										>
											Logs
										</TextLink>
									</td>
								</tr>
							))}
						</tbody>
					</Table>
				</div>
			)}
		</div>
	)
}

function renderJobParams(
	result: NonNullable<Awaited<ReturnType<typeof loadJobParams>>>,
) {
	return (
		<div {...css(fieldCss)}>
			<span {...css(fieldLabelCss)}>Params</span>
			<div
				{...css({
					'--{&_pre}_margin': 0,
					'--{&_pre}_padding': spacing.sm,
					'--{&_pre}_border-radius': radius.md,
					'--{&_pre}_border': `1px solid ${colors.border}`,
					'--{&_pre}_font-family': 'monospace',
					'--{&_pre}_font-size': typography.fontSize.sm,
					'--{&_pre}_overflow-x': 'auto',
					'--{&_pre}_white-space': 'pre-wrap',
				})}
			>
				{renderHighlightedCode(
					result.highlighted ??
						plainHighlightedCode(
							JSON.stringify(result.params, null, 2),
							'json',
						),
				)}
			</div>
		</div>
	)
}
