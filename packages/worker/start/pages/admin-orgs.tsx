/** @jsxImportSource @emotion/react */
import { Inline } from '../components/layout.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useRouter } from '@tanstack/react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import {
	grantAdminCreditsToOrg,
	setAdminOrgCompedSeats,
	setAdminOrgCreditEligibility,
	setAdminOrgPlan,
} from '#start/server/admin-controls'
import {
	loadAdminOrgs,
	loadAdminOrgSeatQuantityReport,
} from '#start/server/admin-orgs'
import {
	adminOrgSortKeys,
	readAdminListSort,
	type AdminOrgSort,
} from '#universal/admin-list-sort.ts'
import { readEveryPage } from './record-table-export-pages.ts'
import { parseDollarsToCents } from '#client/routes/credit-amount-input.ts'
import {
	formatMicroUsd,
	validateCreditAdminGrantCents,
} from '#universal/credits.ts'
import { planNames, type PlanName } from '#universal/plans.ts'
import { colors, mq, spacing } from '#universal/styles/tokens.ts'
import { fieldCss } from '#universal/styles/style-primitives.ts'
import { isWithinSoftDeleteRestoreWindow } from '#worker/soft-delete/window.ts'
import type {
	AdminOrgDetail,
	AdminOrgsData,
	AdminOrgStatus,
	AdminOrgKind,
} from '#worker/admin/orgs-data.ts'
import {
	AccountManagementPanel,
	AccountManagementShell,
	AccountManagementMessage,
	AdminPageHeader,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { AdminFileStorageQuota } from './admin-file-storage-quota.tsx'
import { AdminOrgLimitsPanel } from './admin-users-limits.tsx'
import {
	formatAdminCreditLedgerKind,
	formatAdminEntitlementLadder,
	formatAdminOrganizationRole,
	formatAdminPlanLabel,
} from './admin-display-labels.ts'
import {
	RecordTable,
	RecordTableSearch,
	RecordTableSelect,
	type RecordTableRow,
} from './record-table.tsx'
import { Input, Select } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

const secondaryButtonCss = {
	justifySelf: 'start',
}

function AdminOrgSeatSyncPanel(props: { currentHref: string }) {
	const report = useQuery({
		queryKey: ['admin-org-seat-sync', props.currentHref],
		staleTime: 30_000,
		queryFn: () =>
			loadAdminOrgSeatQuantityReport({
				data: {
					returnTo: props.currentHref,
					checkStripe: false,
					limit: 100,
					offset: 0,
				},
			}),
	})
	const stripe = useMutation({
		mutationFn: (offset: number) =>
			loadAdminOrgSeatQuantityReport({
				data: {
					returnTo: props.currentHref,
					checkStripe: true,
					limit: 100,
					offset,
				},
			}),
	})
	const stripeReport = stripe.data?.stripe
	return (
		<AccountManagementPanel
			title="Seat sync"
			description="Stripe seat quantity changes from the last 30 days, in aggregate. No organization names are shown."
		>
			{report.data ? (
				<>
					<MetadataGrid
						items={[
							{ label: 'Events', value: report.data.syncs.events },
							{ label: 'Organizations', value: report.data.syncs.orgs },
						]}
					/>
					<RecordTable
						mode="none"
						ariaLabel="Seat sync history"
						emptyLabel="No seat changes recorded."
						columns={[
							{ key: 'change', label: 'Old → new seats', primary: true },
							{
								key: 'orgs',
								label: 'Organizations',
								align: 'end',
								sortType: 'number',
							},
						]}
						dataControls={{
							exportName: 'seat-sync-history',
							visibilityKey: 'admin-org-seat-sync',
						}}
						rows={report.data.syncs.changes.map((change) => ({
							id: `${change.previousQuantity}-${change.nextQuantity}`,
							cells: {
								change: `${change.previousQuantity} → ${change.nextQuantity}`,
								orgs: change.orgs,
							},
						}))}
					/>
				</>
			) : report.isError ? (
				<AccountManagementMessage tone="error">
					{report.error.message}
				</AccountManagementMessage>
			) : (
				<LoadingIndicator label="Loading seat changes…" />
			)}
			<Button
				type="button"
				variant="secondary"
				css={secondaryButtonCss}
				disabled={stripe.isPending}
				onClick={() => stripe.mutate(0)}
				pending={stripe.isPending}
				pendingLabel="Comparing…"
			>
				Compare with Stripe
			</Button>
			{stripe.isError ? (
				<AccountManagementMessage tone="error">
					{stripe.error.message}
				</AccountManagementMessage>
			) : null}
			{stripeReport ? (
				<>
					<MetadataGrid
						items={[
							{ label: 'Checked', value: stripeReport.checked },
							{ label: 'Matching', value: stripeReport.matching },
							{ label: 'Mismatched', value: stripeReport.mismatched },
							{ label: 'Skipped', value: stripeReport.skipped },
						]}
					/>
					<RecordTable
						mode="none"
						ariaLabel="Stripe seat mismatches"
						emptyLabel="No seat mismatches."
						columns={[
							{ key: 'stripe', label: 'Stripe seats', primary: true },
							{ key: 'live', label: 'Live seats' },
							{ key: 'orgs', label: 'Organizations', align: 'end' },
						]}
						// One Stripe page at a time: sorting it would mislead.
						dataControls={{
							sorting: false,
							pageSize: false,
							exportName: 'stripe-seat-mismatches',
							visibilityKey: 'admin-org-seat-mismatches',
						}}
						rows={stripeReport.mismatches.map((mismatch) => ({
							id: `${mismatch.stripeQuantity}-${mismatch.liveSeats}`,
							cells: {
								stripe: mismatch.stripeQuantity,
								live: mismatch.liveSeats,
								orgs: mismatch.orgs,
							},
						}))}
					/>
					{stripeReport.nextOffset !== null ? (
						<Button
							type="button"
							variant="primary"
							disabled={stripe.isPending}
							onClick={() => stripe.mutate(stripeReport.nextOffset!)}
						>
							Next page
						</Button>
					) : null}
				</>
			) : null}
		</AccountManagementPanel>
	)
}

function AdminOrgPlanForm(props: { orgId: string; manualPlan: PlanName }) {
	const router = useRouter()
	const [plan, setPlan] = useState(props.manualPlan)
	const [reason, setReason] = useState('')
	const [message, setMessage] = useState<string | null>(null)
	const mutation = useMutation({
		mutationFn: () =>
			setAdminOrgPlan({
				data: {
					orgId: props.orgId,
					plan: plan as PlanName,
					reason,
				},
			}),
		onSuccess: async (result) => {
			setMessage(
				result.changed
					? 'Manual plan updated.'
					: 'Organization is already on that plan.',
			)
			setReason('')
			await router.invalidate()
		},
		onError: (error) => setMessage(error.message),
	})
	return (
		<form
			aria-label="Set organization manual plan"
			onSubmit={(event) => {
				event.preventDefault()
				setMessage(null)
				mutation.mutate()
			}}
			css={{
				display: 'grid',
				gap: spacing.md,
				gridTemplateColumns: 'minmax(0, 12rem) minmax(0, 1fr) auto',
				alignItems: 'end',
				[mq.mobile]: { gridTemplateColumns: '1fr' },
			}}
		>
			<Field label="Manual grant">
				<Select
					value={plan}
					onChange={(event) => setPlan(event.currentTarget.value as PlanName)}
					disabled={mutation.isPending}
				>
					{planNames.map((name) => (
						<option key={name} value={name}>
							{formatAdminPlanLabel(name)}
						</option>
					))}
				</Select>
			</Field>
			<Field label="Reason">
				<Input
					required
					value={reason}
					onChange={(event) => setReason(event.currentTarget.value)}
					disabled={mutation.isPending}
				/>
			</Field>
			<Button
				type="submit"
				variant="primary"
				disabled={mutation.isPending}
				pending={mutation.isPending}
				pendingLabel="Saving…"
			>
				Save
			</Button>
			{message ? (
				<div css={{ gridColumn: '1 / -1' }}>
					<AccountManagementMessage tone={mutation.isError ? 'error' : 'info'}>
						{message}
					</AccountManagementMessage>
				</div>
			) : null}
		</form>
	)
}

function compedSeatsDormantNote(plan: AdminOrgDetail['plan']): string {
	if (plan.manualPlan === 'free') return ' (not binding: free manual plan)'
	if (plan.stripePlan != null && plan.stripePlan !== 'free') {
		return ' (not binding: paid Stripe plan)'
	}
	return ''
}

function AdminOrgCompedSeatsForm(props: {
	orgId: string
	compedSeats: number | null
}) {
	const router = useRouter()
	const [seats, setSeats] = useState(
		props.compedSeats === null ? '' : String(props.compedSeats),
	)
	const [reason, setReason] = useState('')
	const [message, setMessage] = useState<string | null>(null)
	const mutation = useMutation({
		mutationFn: () => {
			const trimmed = seats.trim()
			return setAdminOrgCompedSeats({
				data: {
					orgId: props.orgId,
					compedSeats: trimmed === '' ? null : Number(trimmed),
					reason,
				},
			})
		},
		onSuccess: async (result) => {
			setMessage(
				result.changed
					? 'Comped seats updated.'
					: 'Organization already has that seat comp.',
			)
			setReason('')
			await router.invalidate()
		},
		onError: (error) => setMessage(error.message),
	})
	return (
		<form
			aria-label="Set organization comped seats"
			onSubmit={(event) => {
				event.preventDefault()
				setMessage(null)
				mutation.mutate()
			}}
			css={{
				display: 'grid',
				gap: spacing.md,
				gridTemplateColumns: 'minmax(0, 12rem) minmax(0, 1fr) auto',
				alignItems: 'end',
				[mq.mobile]: { gridTemplateColumns: '1fr' },
			}}
		>
			<Field label="Comped seats" description="Leave empty for no cap.">
				<Input
					type="number"
					inputMode="numeric"
					min={1}
					step={1}
					value={seats}
					onChange={(event) => setSeats(event.currentTarget.value)}
					disabled={mutation.isPending}
				/>
			</Field>
			<Field label="Reason">
				<Input
					required
					value={reason}
					onChange={(event) => setReason(event.currentTarget.value)}
					disabled={mutation.isPending}
				/>
			</Field>
			<Button
				type="submit"
				variant="primary"
				disabled={mutation.isPending}
				pending={mutation.isPending}
				pendingLabel="Saving…"
			>
				Save
			</Button>
			{message ? (
				<div css={{ gridColumn: '1 / -1' }}>
					<AccountManagementMessage tone={mutation.isError ? 'error' : 'info'}>
						{message}
					</AccountManagementMessage>
				</div>
			) : null}
		</form>
	)
}

function AdminOrgCreditsForms(props: {
	orgId: string
	creditsEligible: boolean
}) {
	const router = useRouter()
	const [amountText, setAmountText] = useState('')
	const [grantReason, setGrantReason] = useState('')
	const [grantMessage, setGrantMessage] = useState<string | null>(null)
	const [eligible, setEligible] = useState(props.creditsEligible)
	const [eligibilityReason, setEligibilityReason] = useState('')
	const [eligibilityMessage, setEligibilityMessage] = useState<string | null>(
		null,
	)
	const grant = useMutation({
		mutationFn: (input: { amountCents: number; reason: string }) =>
			grantAdminCreditsToOrg({ data: { orgId: props.orgId, ...input } }),
		onSuccess: async (result) => {
			setGrantMessage(`Granted ${formatMicroUsd(result.amountCents * 10_000)}.`)
			setAmountText('')
			setGrantReason('')
			await router.invalidate()
		},
		onError: (error) => setGrantMessage(error.message),
	})
	const eligibility = useMutation({
		mutationFn: (input: { creditsEligible: boolean; reason: string }) =>
			setAdminOrgCreditEligibility({
				data: { orgId: props.orgId, ...input },
			}),
		onSuccess: async (result) => {
			setEligibilityMessage(
				result.changed
					? 'Credit eligibility updated.'
					: 'Credit eligibility is already set that way.',
			)
			setEligibilityReason('')
			await router.invalidate()
		},
		onError: (error) => setEligibilityMessage(error.message),
	})
	function submitGrant(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const amount = validateCreditAdminGrantCents(
			parseDollarsToCents(amountText) ?? Number.NaN,
		)
		if (!amount.ok) {
			setGrantMessage(amount.error)
			return
		}
		if (!grantReason.trim()) {
			setGrantMessage('A reason is required.')
			return
		}
		setGrantMessage(null)
		grant.mutate({ amountCents: amount.cents, reason: grantReason })
	}
	return (
		<div css={{ display: 'grid', gap: spacing.lg }}>
			<form
				aria-label="Grant organization credits"
				onSubmit={submitGrant}
				css={{
					display: 'grid',
					gap: spacing.md,
					gridTemplateColumns: 'minmax(0, 10rem) minmax(0, 1fr) auto',
					alignItems: 'end',
					[mq.mobile]: { gridTemplateColumns: '1fr' },
				}}
			>
				<Field label="Amount ($)">
					<Input
						inputMode="decimal"
						required
						value={amountText}
						onChange={(event) => setAmountText(event.currentTarget.value)}
						disabled={grant.isPending}
					/>
				</Field>
				<Field label="Reason">
					<Input
						required
						value={grantReason}
						onChange={(event) => setGrantReason(event.currentTarget.value)}
						disabled={grant.isPending}
					/>
				</Field>
				<Button
					type="submit"
					variant="primary"
					disabled={grant.isPending}
					pending={grant.isPending}
					pendingLabel="Granting…"
				>
					Grant
				</Button>
				{grantMessage ? (
					<div css={{ gridColumn: '1 / -1' }}>
						<AccountManagementMessage
							tone={
								grant.isError || !grantMessage.startsWith('Granted')
									? 'error'
									: 'info'
							}
						>
							{grantMessage}
						</AccountManagementMessage>
					</div>
				) : null}
			</form>
			<form
				aria-label="Set organization credit eligibility"
				onSubmit={(event) => {
					event.preventDefault()
					if (!eligibilityReason.trim()) {
						setEligibilityMessage('A reason is required.')
						return
					}
					setEligibilityMessage(null)
					eligibility.mutate({
						creditsEligible: eligible,
						reason: eligibilityReason,
					})
				}}
				css={{
					display: 'grid',
					gap: spacing.md,
					gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto',
					alignItems: 'end',
					[mq.mobile]: { gridTemplateColumns: '1fr' },
				}}
			>
				<label css={{ ...fieldCss, display: 'flex', alignItems: 'center' }}>
					<Checkbox
						checked={eligible}
						onChange={(event) => setEligible(event.currentTarget.checked)}
						disabled={eligibility.isPending}
					/>
					<span>Admin credits eligible</span>
				</label>
				<Field label="Reason">
					<Input
						required
						value={eligibilityReason}
						onChange={(event) =>
							setEligibilityReason(event.currentTarget.value)
						}
						disabled={eligibility.isPending}
					/>
				</Field>
				<Button
					type="submit"
					variant="primary"
					disabled={eligibility.isPending}
					pending={eligibility.isPending}
					pendingLabel="Saving…"
				>
					Save eligibility
				</Button>
				{eligibilityMessage ? (
					<div css={{ gridColumn: '1 / -1' }}>
						<AccountManagementMessage
							tone={
								eligibility.isError ||
								eligibilityMessage === 'A reason is required.'
									? 'error'
									: 'info'
							}
						>
							{eligibilityMessage}
						</AccountManagementMessage>
					</div>
				) : null}
			</form>
		</div>
	)
}

function orgRow(org: AdminOrgsData['items'][number]): RecordTableRow {
	return {
		id: org.slug,
		href: `/admin/orgs/${encodeURIComponent(org.slug)}`,
		values: {
			organization: org.displayName
				? `${org.displayName} (@${org.slug})`
				: `@${org.slug}`,
			credits:
				org.creditBalanceMicroUsd == null
					? ''
					: org.creditBalanceMicroUsd / 1_000_000,
			created: org.createdAt,
		},
		cells: {
			organization: (
				<span css={{ display: 'grid' }}>
					<span>{org.displayName || `@${org.slug}`}</span>
					{org.kind === 'team' ? (
						<span css={{ color: colors.textMuted }}>@{org.slug}</span>
					) : null}
				</span>
			),
			kind: org.kind === 'personal' ? 'Personal' : 'Team',
			plan: org.effectivePlan,
			seats: org.seats,
			credits:
				org.creditBalanceMicroUsd == null
					? '—'
					: formatMicroUsd(org.creditBalanceMicroUsd),
			state: org.deletedAt ? 'Deleted' : org.suspendedAt ? 'Suspended' : 'Live',
			created: <TimestampValue value={org.createdAt} />,
		},
	}
}

export function AdminOrgsPage(props: {
	payload: AdminOrgsData
	currentHref: string
	status: AdminOrgStatus
	kind: AdminOrgKind | 'all'
	query: string
	sort: AdminOrgSort | undefined
}) {
	const router = useRouter()
	function updateFilters(next: {
		query?: string
		status?: string
		kind?: string
	}) {
		const url = new URL(props.currentHref, 'http://localhost')
		// Each filter drops its own default from the URL: status defaults to
		// `live` (so `all` must stay), kind defaults to `all`.
		const defaults: Record<string, string> = { status: 'live', kind: 'all' }
		for (const [key, value] of Object.entries(next)) {
			if (!value || value === defaults[key])
				url.searchParams.delete(key === 'query' ? 'q' : key)
			else url.searchParams.set(key === 'query' ? 'q' : key, value)
		}
		url.searchParams.delete('page')
		void router.navigate({
			href: `${url.pathname}${url.search}`,
			replace: true,
		})
	}
	function sortBy(sort: AdminOrgSort) {
		const url = new URL(props.currentHref, 'http://localhost')
		url.searchParams.set('sort', sort.id)
		if (sort.desc) url.searchParams.set('desc', 'true')
		else url.searchParams.delete('desc')
		url.searchParams.delete('page')
		void router.navigate({
			href: `${url.pathname}${url.search}`,
			replace: true,
			resetScroll: false,
		})
	}
	function goToPage(page: number) {
		const url = new URL(props.currentHref, 'http://localhost')
		url.searchParams.set('page', String(page))
		void router.navigate({
			href: `${url.pathname}${url.search}`,
			replace: true,
		})
	}
	return (
		<AccountManagementShell layout="list" currentHref={props.currentHref}>
			<AdminPageHeader
				title="Organizations"
				description="Review organization plans, seats, credits, budgets, and lifecycle state."
				currentHref={props.currentHref}
			/>
			<AdminFileStorageQuota />
			<RecordTable
				mode="none"
				ariaLabel="Organizations"
				countLabel={`${props.payload.items.length} of ${props.payload.total} organizations`}
				emptyLabel="No organizations match the current filters."
				toolbar={
					<>
						<RecordTableSearch
							label="Search organizations"
							placeholder="Search slug or display name"
							value={props.query}
							onInput={(query) => updateFilters({ query })}
						/>
						<RecordTableSelect
							label="Filter organizations by status"
							value={props.status}
							onChange={(status) => updateFilters({ status })}
						>
							<option value="live">Live</option>
							<option value="deleted">Deleted</option>
							<option value="all">All</option>
						</RecordTableSelect>
						<RecordTableSelect
							label="Filter organizations by kind"
							value={props.kind}
							onChange={(kind) => updateFilters({ kind })}
						>
							<option value="all">All kinds</option>
							<option value="personal">Personal</option>
							<option value="team">Team</option>
						</RecordTableSelect>
					</>
				}
				columns={[
					{ key: 'organization', label: 'Organization', primary: true },
					{ key: 'kind', label: 'Kind' },
					// The effective plan is computed after the query, so the server
					// cannot sort by it.
					{ key: 'plan', label: 'Plan', sortable: false },
					{ key: 'seats', label: 'Seats', align: 'end', sortType: 'number' },
					{
						key: 'credits',
						label: 'Credits',
						align: 'end',
						sortType: 'number',
					},
					{ key: 'state', label: 'State' },
					{ key: 'created', label: 'Created' },
				]}
				// The server pages, searches, filters, and sorts this list.
				dataControls={{
					manual: true,
					pageSize: false,
					state: { sorting: props.sort ? [props.sort] : [] },
					onStateChange: ({ sorting }) => {
						const sort = readAdminListSort(
							{ sort: sorting?.[0]?.id, desc: sorting?.[0]?.desc },
							adminOrgSortKeys,
						)
						if (sort) sortBy(sort)
					},
					exportName: 'organizations',
					exportRows: async () =>
						(
							await readEveryPage(
								async (page) => {
									const data = await loadAdminOrgs({
										data: {
											query: props.query,
											status: props.status,
											kind: props.kind,
											sort: props.sort,
											page,
											pageSize: 100,
											returnTo: props.currentHref,
										},
									})
									if (data.forbidden) throw new Error('Admin access required.')
									return { rows: data.payload.items, total: data.payload.total }
								},
								(org) => org.id,
							)
						).map(orgRow),
					visibilityKey: 'admin-orgs',
					defaultHidden: ['created'],
				}}
				rows={props.payload.items.map(orgRow)}
			/>
			{props.payload.total > props.payload.pageSize ? (
				<Inline
					justify="between"
					css={{ color: colors.textMuted, padding: spacing.sm }}
				>
					<span>
						Page {props.payload.page} of{' '}
						{Math.ceil(props.payload.total / props.payload.pageSize)}
					</span>
					<Inline gap="sm">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={props.payload.page <= 1}
							onClick={() => goToPage(props.payload.page - 1)}
						>
							Previous
						</Button>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={
								props.payload.page * props.payload.pageSize >=
								props.payload.total
							}
							onClick={() => goToPage(props.payload.page + 1)}
						>
							Next
						</Button>
					</Inline>
				</Inline>
			) : null}
			<AdminOrgSeatSyncPanel currentHref={props.currentHref} />
		</AccountManagementShell>
	)
}

export function AdminOrgDetailPage(props: {
	payload: AdminOrgDetail
	currentHref: string
}) {
	const org = props.payload.org
	const data = props.payload
	const softDelete = data.softDelete
	const isDeleted = Boolean(softDelete?.deletedAt)
	return (
		<AccountManagementShell layout="detail" currentHref={props.currentHref}>
			<AdminPageHeader
				title={org.displayName || `@${org.slug}`}
				description={`@${org.slug} · ${org.kind === 'personal' ? 'Personal organization' : 'Team organization'}`}
				currentHref={props.currentHref}
			/>
			{softDelete?.deletedAt ? (
				<AccountManagementMessage tone="error">
					This organization is deleted.{' '}
					{isWithinSoftDeleteRestoreWindow(softDelete.deletedAt) ? (
						<>
							Restorable until{' '}
							<TimestampValue value={softDelete.restoreDeadline} />.
						</>
					) : (
						'The restore window has passed.'
					)}
				</AccountManagementMessage>
			) : null}
			<AccountManagementPanel title="Overview">
				<MetadataGrid
					items={[
						{ label: 'Handle', value: `@${org.slug}` },
						{
							label: 'Kind',
							value: org.kind === 'personal' ? 'Personal' : 'Team',
						},
						{
							label: 'Created',
							value: <TimestampValue value={org.createdAt} />,
						},
						{
							label: 'Updated',
							value: <TimestampValue value={org.updatedAt} />,
						},
						{
							label: 'Suspended',
							value: <TimestampValue value={org.suspendedAt} fallback="No" />,
						},
						{ label: 'Teams', value: String(data.teamsCount) },
					]}
				/>
			</AccountManagementPanel>
			{data.softDelete ? (
				<AccountManagementPanel title="Deleted">
					<MetadataGrid
						items={[
							{
								label: 'Deleted',
								value: <TimestampValue value={data.softDelete.deletedAt} />,
							},
							{
								label: 'Deletion started',
								value: <TimestampValue value={data.softDelete.deletingAt} />,
							},
							{
								label: 'Restore deadline',
								value: (
									<TimestampValue value={data.softDelete.restoreDeadline} />
								),
							},
						]}
					/>
				</AccountManagementPanel>
			) : null}
			<AccountManagementPanel
				title="Plan"
				description="Set the manual plan grant for this organization."
			>
				<MetadataGrid
					items={[
						{ label: 'Manual grant', value: data.plan.manualPlan },
						{
							label: 'Stripe subscription',
							value: data.plan.stripePlan ?? 'None',
						},
						{ label: 'Effective plan', value: data.plan.effectivePlan },
						{
							label: 'Entitlement ladder',
							value: formatAdminEntitlementLadder(data.plan.entitlementLadder),
						},
						{
							label: 'Stripe customer',
							value: data.plan.stripeCustomerLinked ? 'Linked' : 'Not linked',
						},
						{
							label: 'Admin credits',
							value: data.plan.adminCreditsEligible
								? 'Eligible'
								: 'Not eligible',
						},
						{
							label: 'Stripe credits',
							value: data.plan.stripeCreditsEligible
								? 'Eligible'
								: 'Not eligible',
						},
						{
							label: 'Credits eligible',
							value: data.plan.creditsEligible ? 'Yes' : 'No',
						},
						{
							label: 'Comped seats',
							value:
								data.seats.comped === null
									? 'No cap'
									: `${data.seats.live} of ${data.seats.comped} used${compedSeatsDormantNote(data.plan)}`,
						},
					]}
				/>
				{isDeleted ? (
					<p>Billing changes are unavailable for a deleted organization.</p>
				) : (
					<>
						<AdminOrgPlanForm
							key={org.id}
							orgId={org.id}
							manualPlan={data.plan.manualPlan}
						/>
						<AdminOrgCompedSeatsForm
							key={`${org.id}-seats`}
							orgId={org.id}
							compedSeats={data.seats.comped}
						/>
					</>
				)}
			</AccountManagementPanel>
			<AccountManagementPanel title="Seats & members">
				<p css={{ margin: 0 }}>
					{data.seats.live} {data.seats.live === 1 ? 'seat' : 'seats'} (owners
					and members) · {data.seats.billingOnly} billing-only{' '}
					{data.seats.billingOnly === 1 ? 'member' : 'members'}
				</p>
				<AdminOrgMembersTable members={data.members} />
			</AccountManagementPanel>
			<AccountManagementPanel title="Budgets">
				<MetadataGrid
					items={[
						{
							label: 'Default user budget',
							value:
								data.budgets.defaultUserBudgetMicroUsd == null
									? 'None'
									: formatMicroUsd(data.budgets.defaultUserBudgetMicroUsd),
						},
						{
							label: 'Automation budget',
							value:
								data.budgets.automationBudgetMicroUsd == null
									? 'None'
									: formatMicroUsd(data.budgets.automationBudgetMicroUsd),
						},
					]}
				/>
				<RecordTable
					mode="none"
					ariaLabel="Per-user budget overrides"
					emptyLabel="No per-user budget overrides."
					columns={[
						{ key: 'username', label: 'Username', primary: true },
						{
							key: 'budget',
							label: 'Individual budget',
							align: 'end',
							sortType: 'number',
						},
						{
							key: 'effective',
							label: 'Effective budget',
							align: 'end',
							sortType: 'number',
						},
					]}
					dataControls={{
						search: { label: 'Search budget overrides' },
						exportName: 'org-budget-overrides',
						visibilityKey: 'admin-org-budget-overrides',
					}}
					rows={data.members
						.filter((member) => member.individualBudgetMicroUsd !== null)
						.map((member) => ({
							id: member.stableUserId,
							href: adminMemberUserHref(member),
							values: {
								budget: microUsdToDollars(member.individualBudgetMicroUsd),
								effective: microUsdToDollars(member.effectiveBudgetMicroUsd),
							},
							cells: {
								username: member.username,
								budget:
									member.individualBudgetMicroUsd == null
										? '—'
										: formatMicroUsd(member.individualBudgetMicroUsd),
								effective:
									member.effectiveBudgetMicroUsd == null
										? '—'
										: formatMicroUsd(member.effectiveBudgetMicroUsd),
							},
						}))}
				/>
			</AccountManagementPanel>
			<AccountManagementPanel title="Credits">
				<p css={{ margin: 0 }}>
					Balance: {formatMicroUsd(data.wallet.balanceMicroUsd)} ·{' '}
					{data.wallet.unlocked ? 'Unlocked' : 'Locked'}
				</p>
				<RecordTable
					mode="none"
					ariaLabel="Recent credit ledger"
					columns={[
						{ key: 'type', label: 'Type', primary: true },
						{
							key: 'amount',
							label: 'Amount',
							align: 'end',
							sortType: 'number',
						},
						{ key: 'description', label: 'Description' },
						{ key: 'created', label: 'Created', searchable: false },
						{ key: 'granter', label: 'Granted by' },
					]}
					dataControls={{
						search: { label: 'Search credit ledger' },
						exportName: 'org-credit-ledger',
						visibilityKey: 'admin-org-credit-ledger',
					}}
					rows={data.wallet.recent.map((item, index) => ({
						id: `${item.createdAt}-${index}`,
						values: {
							amount: item.amountMicroUsd / 1_000_000,
							created: item.createdAt,
						},
						cells: {
							type: formatAdminCreditLedgerKind(item.kind),
							amount: formatMicroUsd(item.amountMicroUsd),
							description: item.description,
							created: <TimestampValue value={item.createdAt} />,
							granter: item.grantedByUsername ?? '—',
						},
					}))}
				/>
				{isDeleted ? null : (
					<AdminOrgCreditsForms
						key={org.id}
						orgId={org.id}
						creditsEligible={data.plan.adminCreditsEligible}
					/>
				)}
			</AccountManagementPanel>
			{data.softDelete?.deletedAt ? (
				<AccountManagementPanel title="Limits">
					<p>Limit overrides are not available for a deleted organization.</p>
				</AccountManagementPanel>
			) : (
				<>
					<AdminOrgLimitsPanel orgId={org.id} />
					<AdminFileStorageQuota key={org.id} orgId={org.id} />
				</>
			)}
		</AccountManagementShell>
	)
}

function AdminOrgMembersTable(props: { members: AdminOrgDetail['members'] }) {
	return (
		<RecordTable
			mode="none"
			ariaLabel="Organization members"
			emptyLabel={props.members.length ? 'No members match.' : 'No members.'}
			columns={[
				{ key: 'username', label: 'Username', primary: true },
				{ key: 'role', label: 'Role' },
				{ key: 'joined', label: 'Joined', searchable: false },
				{
					key: 'budget',
					label: 'Effective budget',
					align: 'end',
					searchable: false,
					sortType: 'number',
				},
				{ key: 'state', label: 'State' },
			]}
			dataControls={{
				search: {
					label: 'Search members',
					placeholder: 'Search username, role, or state',
				},
				exportName: 'org-members',
				visibilityKey: 'admin-org-members',
			}}
			rows={props.members.map((member) => ({
				id: member.stableUserId,
				href: adminMemberUserHref(member),
				values: {
					joined: member.joinedAt,
					budget: microUsdToDollars(member.effectiveBudgetMicroUsd),
				},
				cells: {
					username: member.username,
					role: formatAdminOrganizationRole(member.role),
					joined: <TimestampValue value={member.joinedAt} />,
					budget:
						member.effectiveBudgetMicroUsd == null
							? 'None'
							: formatMicroUsd(member.effectiveBudgetMicroUsd),
					state: member.userDeletedAt
						? 'Deleted user'
						: member.membershipDeletedAt
							? 'Membership removed'
							: 'Live',
				},
			}))}
		/>
	)
}

function microUsdToDollars(value: number | null) {
	return value == null ? null : value / 1_000_000
}

/** Deleted users only resolve on the users page with `status=deleted`. */
function adminMemberUserHref(member: {
	stableUserId: string
	userDeletedAt: string | null
}) {
	const href = `/admin/users/${encodeURIComponent(member.stableUserId)}`
	return member.userDeletedAt ? `${href}?status=deleted` : href
}
