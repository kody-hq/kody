import { css } from '@tokenami/css'
import {
	formatDurationMs,
	logLevelColor,
	runAttributionSubtitle,
	runDisplayName,
	startedByClientLabel,
	startedByHandleLabel,
	statusColor,
	statusLabel,
	surfaceLabel,
	triageLabel,
} from './account-activity-shared.ts'
import { renderInlineWorkflowNameSubtitle } from './workflow-name-display.tsx'
import {
	AccountManagementMessage,
	IdValue,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { recordBodyCss } from './record-table.tsx'
import { renderHighlightedCode } from '../components/syntax-highlight.tsx'
import { plainHighlightedCode } from '#universal/highlighted-code.ts'
import type { AccountActivityRunDetail } from '#universal/loader-data.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	cardTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'

export function renderActivityRunDetail(detail: AccountActivityRunDetail) {
	const attribution = runAttributionSubtitle(detail)
	return (
		<section
			{...css(recordBodyCss, {
				'--overflow-wrap': 'anywhere',
				'--{&>*}_min-width': '0',
			})}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2 {...css(cardTitleCss)}>{runDisplayName(detail)}</h2>
				{renderInlineWorkflowNameSubtitle({
					displayedName: runDisplayName(detail),
					idempotencyKey: detail.idempotencyKey,
				})}
				{attribution ? <p {...css(descriptionCss)}>{attribution}</p> : null}
				<p {...css(descriptionCss)}>
					{surfaceLabel(detail.surface)} run with{' '}
					{detail.logCount === 1
						? '1 captured log line'
						: `${detail.logCount} captured log lines`}
					.
				</p>
			</div>

			<MetadataGrid
				items={[
					{
						label: 'Status',
						value: (
							<span {...css({ '--color': statusColor(detail.status) })}>
								{statusLabel(detail.status)}
							</span>
						),
					},
					{
						label: 'Triage',
						value: triageLabel(detail),
					},
					{
						label: 'Triage note',
						value: detail.triageNote ?? '—',
					},
					{
						label: 'Triaged at',
						value: <TimestampValue value={detail.triagedAt} />,
					},
					{
						label: 'Triaged by',
						value: detail.triagedBy ?? '—',
					},
					{
						label: 'Surface',
						value: surfaceLabel(detail.surface),
					},
					{
						label: 'Started by',
						value: startedByHandleLabel(detail.startedBy),
					},
					{
						label: 'Client',
						value: startedByClientLabel(detail.startedBy) ?? 'Unknown',
					},
					{
						label: 'Entry',
						value: detail.entry ?? '—',
					},
					{
						label: 'Worker id',
						value: detail.workerId ? (
							<IdValue value={detail.workerId} label="worker id" />
						) : (
							'—'
						),
					},
					{
						label: 'Started',
						value: <TimestampValue value={detail.startedAt} />,
					},
					{
						label: 'Finished',
						value: <TimestampValue value={detail.finishedAt} />,
					},
					{
						label: 'Duration',
						value: formatDurationMs(detail.durationMs),
					},
					{
						label: 'Package id',
						value: detail.packageId ? (
							<IdValue value={detail.packageId} label="package id" />
						) : (
							'—'
						),
					},
					{
						label: 'Job id',
						value: detail.jobId ? (
							<IdValue value={detail.jobId} label="job id" />
						) : (
							'—'
						),
					},
					{
						label: 'Workflow id',
						value: detail.workflowId ? (
							<IdValue value={detail.workflowId} label="workflow id" />
						) : (
							'—'
						),
					},
					{
						label: 'Storage id',
						value: detail.storageId ? (
							<IdValue value={detail.storageId} label="storage id" />
						) : (
							'—'
						),
					},
					{
						label: 'Source id',
						value: detail.sourceId ? (
							<IdValue value={detail.sourceId} label="source id" />
						) : (
							'—'
						),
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
						label: 'Run id',
						value: <IdValue value={detail.id} label="run id" />,
					},
				]}
			/>

			{detail.errorMessage ? (
				<AccountManagementMessage tone="error">
					{detail.errorName
						? `${detail.errorName}: ${detail.errorMessage}`
						: detail.errorMessage}
				</AccountManagementMessage>
			) : null}

			<div {...css(fieldCss)}>
				<span {...css(fieldLabelCss)}>Logs</span>
				{detail.logs.length === 0 ? (
					<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
						No log lines were captured for this run.
					</p>
				) : (
					<pre
						{...css({
							'--margin': 0,
							'--padding': spacing.md,
							'--border-radius': radius.md,
							'--border': `1px solid ${colors.border}`,
							'--background-color': colors.background,
							'--color': colors.text,
							'--font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
							'--font-size': typography.fontSize.sm,
							'--overflow-x': 'auto',
							'--white-space': 'pre-wrap',
							'--overflow-wrap': 'anywhere',
							'--display': 'grid',
							'--gap': spacing.xs,
						})}
					>
						{detail.logs.map((entry) => (
							<span
								key={`${entry.sequence}-${entry.level}`}
								{...css({
									'--display': 'grid',
									'--grid-template-columns': '4.5rem minmax(0, 1fr)',
									'--gap': spacing.sm,
									'--color': logLevelColor(entry.level),
									'--max-600_grid-template-columns': 'minmax(0, 1fr)',
									'--max-600_gap': spacing.xs,
								})}
							>
								<span
									{...css({
										'--color': colors.textMuted,
										'--text-transform': 'uppercase',
										'--font-size': typography.fontSize.xs,
										'--line-height': '1.5rem',
									})}
								>
									{entry.level}
								</span>
								<span>{entry.message}</span>
							</span>
						))}
					</pre>
				)}
			</div>

			{Object.keys(detail.metadata).length > 0 ? (
				<div {...css(fieldCss)}>
					<span {...css(fieldLabelCss)}>Metadata</span>
					<div
						{...css({
							'--min-width': '0',
							'--{&_pre}_margin': 0,
							'--{&_pre}_padding': spacing.sm,
							'--{&_pre}_border-radius': radius.md,
							'--{&_pre}_border': `1px solid ${colors.border}`,
							'--{&_pre}_font-family':
								'ui-monospace, SFMono-Regular, Menlo, monospace',
							'--{&_pre}_font-size': typography.fontSize.sm,
							'--{&_pre}_overflow-x': 'auto',
							'--{&_pre}_white-space': 'pre-wrap',
							'--{&_pre}_overflow-wrap': 'anywhere',
						})}
					>
						{renderHighlightedCode(
							detail.metadataHighlighted ??
								plainHighlightedCode(
									JSON.stringify(detail.metadata, null, 2),
									'json',
								),
						)}
					</div>
				</div>
			) : null}
		</section>
	)
}
