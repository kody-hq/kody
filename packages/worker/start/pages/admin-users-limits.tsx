import { css, type TokenamiProperties } from '@tokenami/css'
import { Field } from '../components/field.tsx'
import { Table } from '../components/table.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'

import { useState, useRef, type FormEvent } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	adminOrgLimitsQuery,
	adminOrgLimitMutationOptions,
	type LimitChange,
} from '../admin-user-controls-query.ts'
import { formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import type { AdminOrgLimits } from '#universal/loader-data.ts'
type AdminOrgLimitRow = AdminOrgLimits['limits'][number]
import {
	isUnlimitedLimit,
	limitOverrideKeys,
	type LimitOverrideKey,
	type LimitOverrideValue,
} from '#universal/plans.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
} from './account-management-components.tsx'
import { Input, Select } from '../components/input.tsx'

function formatLimit(limit: number | null) {
	if (limit === null) return 'No window'
	return isUnlimitedLimit(limit) ? 'Unlimited' : formatIntegerNumber(limit)
}

function formatOverrideValue(value: LimitOverrideValue) {
	return value === 'unlimited' ? 'Unlimited' : formatIntegerNumber(value)
}

function parseValueText(text: string): LimitOverrideValue | null {
	const trimmed = text.trim().toLowerCase()
	if (trimmed === 'unlimited') return 'unlimited'
	const value = Number(trimmed.replaceAll(',', '').replaceAll('_', ''))
	return Number.isSafeInteger(value) && value >= 0 ? value : null
}

/**
 * Admin limit overrides for one org: plan vs effective caps, and a form to
 * set, change, or remove an override with a reason. Every change is
 * recorded in the org audit log.
 */
export function AdminOrgLimitsPanel({
	orgId,
	organizationSlug,
	personalOrganizationMissing = false,
}: {
	orgId: string
	organizationSlug?: string
	personalOrganizationMissing?: boolean
}) {
	const { actorKey } = useRouteContext({ from: '__root__' })
	const client = useQueryClient()
	const query = useQuery(adminOrgLimitsQuery(actorKey, orgId))
	const limits = query.data
	const mutation = useMutation(adminOrgLimitMutationOptions(client))
	const capture = useSubmitterScope()
	const saving = mutation.isPending
	const busy = useRef(false)
	const [key, setKey] = useState<LimitOverrideKey>(limitOverrideKeys[0])
	const [valueText, setValueText] = useState('')
	const [expiresText, setExpiresText] = useState('')
	const [reasonText, setReasonText] = useState('')
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	async function save(change: LimitChange) {
		if (busy.current) return
		if (!reasonText.trim()) {
			setFeedback(createUiFeedback('A reason is required.', 'error'))
			return
		}
		busy.current = true
		setFeedback(createUiFeedback(null))
		const isCurrent = capture()
		try {
			await mutation.mutateAsync({
				actorKey,
				orgId,
				change,
				reason: reasonText.trim(),
			})
			if (isCurrent()) {
				setFeedback(
					createUiFeedback(
						change.value === null ? 'Override removed.' : 'Override saved.',
						'info',
					),
				)
				setValueText('')
				setExpiresText('')
			}
		} catch (error) {
			if (isCurrent()) {
				setFeedback(
					createUiFeedback(
						error instanceof Error
							? error.message
							: 'Unable to save the override.',
						'error',
					),
				)
			}
		} finally {
			busy.current = false
		}
	}
	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const value = parseValueText(valueText)
		if (value === null) {
			setFeedback(
				createUiFeedback('Enter a whole number or "unlimited".', 'error'),
			)
			return
		}
		const date = expiresText ? new Date(expiresText) : null
		if (date && Number.isNaN(date.getTime())) {
			setFeedback(createUiFeedback('Enter a valid expiration date.', 'error'))
			return
		}
		void save({ key, value, expiresAt: date?.toISOString() ?? null })
	}

	function renderRow(row: AdminOrgLimitRow) {
		return (
			<tr key={row.key} data-admin-org-limit={row.key}>
				<td {...css(cellCss)}>{row.label}</td>
				<td {...numberCellProps}>{formatLimit(row.planLimit)}</td>
				<td {...numberCellProps} data-admin-org-limit-effective>
					{formatLimit(row.effectiveLimit)}
				</td>
				<td {...css(cellCss)}>
					{row.override ? (
						<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							<span>
								{formatOverrideValue(row.override.value)}
								{row.override.active ? '' : ' (expired)'}
								{row.override.expiresAt ? (
									<> until {formatTimestampDate(row.override.expiresAt)}</>
								) : null}
							</span>
							<span {...css({ '--color': colors.textMuted })}>
								{row.override.reason}
							</span>
							<Button
								type="button"
								disabled={saving}
								variant="secondary"
								{...css(removeButtonCss)}
								onClick={() =>
									void save({ key: row.key, value: null, expiresAt: null })
								}
							>
								Remove
							</Button>
						</span>
					) : (
						<span {...css({ '--color': colors.textMuted })}>None</span>
					)}
				</td>
			</tr>
		)
	}

	return (
		<AccountManagementPanel
			title="Limit overrides"
			description={
				<>
					{organizationSlug ? (
						<>
							<a href={`/admin/orgs/${encodeURIComponent(organizationSlug)}`}>
								Open personal organization
							</a>
							.{' '}
						</>
					) : personalOrganizationMissing ? (
						<>No personal organization. </>
					) : null}
					Raise any daily, weekly, or monthly cap for this org. The enforced
					limit is the larger of the plan limit and the override. Credits and
					billing are unchanged. Every change is recorded in the org audit log
					with your username and the reason.
				</>
			}
		>
			{message || query.error ? (
				<AccountManagementMessage tone={query.error ? 'error' : messageTone}>
					{message ??
						(personalOrganizationMissing
							? 'No personal organization.'
							: query.error?.message)}
				</AccountManagementMessage>
			) : null}
			{limits ? (
				<>
					<div {...css({ '--overflow-x': 'auto' })}>
						<Table aria-label="Org limits">
							<thead>
								<tr>
									<th className={headClass}>Limit</th>
									<th className={headClass}>Plan</th>
									<th className={headClass}>Effective</th>
									<th className={headClass}>Override</th>
								</tr>
							</thead>
							<tbody>{limits.limits.map(renderRow)}</tbody>
						</Table>
					</div>
					<form
						noValidate
						aria-label="Set limit override"
						{...css({
							'--display': 'grid',
							'--gap': spacing.md,
							'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
							'--align-items': 'end',
							'--mobile_grid-template-columns': '1fr',
						})}
						onSubmit={submit}
					>
						<Field label="Limit">
							<Select
								value={key}
								disabled={saving}
								onChange={(event) =>
									setKey(event.currentTarget.value as LimitOverrideKey)
								}
							>
								{limits.limits.map((row) => (
									<option key={row.key} value={row.key}>
										{row.label}
									</option>
								))}
							</Select>
						</Field>
						<Field label={<>Value (or "unlimited")</>}>
							<Input
								type="text"
								autoComplete="off"
								value={valueText}
								disabled={saving}
								onChange={(event) => setValueText(event.currentTarget.value)}
							/>
						</Field>
						<Field label="Expires (optional)">
							<Input
								type="datetime-local"
								value={expiresText}
								disabled={saving}
								onChange={(event) => setExpiresText(event.currentTarget.value)}
							/>
						</Field>
						<Field label="Reason (required)">
							<Input
								type="text"
								autoComplete="off"
								maxLength={500}
								value={reasonText}
								disabled={saving}
								onChange={(event) => setReasonText(event.currentTarget.value)}
							/>
						</Field>
						<Button
							type="submit"
							disabled={saving || valueText.trim() === ''}
							variant="primary"
						>
							{saving ? 'Saving…' : 'Save override'}
						</Button>
					</form>
				</>
			) : message || query.error ? null : (
				<LoadingIndicator label="Loading limits…" />
			)}
		</AccountManagementPanel>
	)
}

const removeButtonCss: TokenamiProperties = { '--justify-self': 'start' }
const [headClass] = css.compose({
	'--text-align': 'left',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--color': 'var(--color_text-muted)',
	'--font-weight': 'var(--weight_medium)',
})()
const cellCss: TokenamiProperties = {
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--vertical-align': 'top',
	'--border-top': `1px solid ${colors.border}`,
} as const
const numberCellProps = css(cellCss, {
	'--font-variant-numeric': 'tabular-nums',
})
