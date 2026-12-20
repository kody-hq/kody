import { css, type TokenamiProperties } from '@tokenami/css'
import { useState } from 'react'
import {
	useMutation,
	useQueryClient,
	type QueryKey,
} from '@tanstack/react-query'
import {
	bindBuildProviderPackage,
	reviewBuildProviderPackage,
	unbindBuildProviderPackage,
	type readBuildProviders,
} from '#start/server/build-providers'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Alert } from '../components/alert.tsx'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { Field } from '../components/field.tsx'
import { Select } from '../components/input.tsx'
import { Section, Stack } from '../components/layout.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { Table } from '../components/table.tsx'
import { orgDomainMutationOptions } from './org-domain-mutation.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
} from './account-management-components.tsx'

export type BuildProvidersView = NonNullable<
	Awaited<ReturnType<typeof readBuildProviders>>
>
type Binding = BuildProvidersView['bindings'][number]
type Review = {
	providerId: string
	commit: string
	version: number
	canProbe: boolean
}

const priorities = [0, 1, 2, 3, 4, 5, 6, 7] as const
const orgDefault = ''

/** Turn `{ error }` results from the server into thrown errors for React Query. */
async function unwrap<T>(result: Promise<T | { error: string }>): Promise<T> {
	const value = await result
	if (value && typeof value === 'object' && 'error' in value)
		throw new Error(value.error)
	return value
}

export function OrgSettingsBuildProviders({
	view,
	orgSlug,
	queryKey,
}: {
	view: BuildProvidersView
	orgSlug: string
	queryKey: QueryKey
}) {
	const client = useQueryClient()
	const [message, setMessage] = useState<{
		text: string
		tone: 'info' | 'error'
	} | null>(null)
	const [adding, setAdding] = useState<{ target: string } | null>(null)
	// One row carries the approval the owner clicked; clearing a list has none.
	const [removing, setRemoving] = useState<
		| ({ target: string; remaining: number } & (
				| { priority: number; approvalId: string }
				| { priority: null; approvalId: null }
		  ))
		| null
	>(null)
	const unbind = useMutation(
		orgDomainMutationOptions(
			client,
			queryKey,
			(input: {
				data: Parameters<typeof unbindBuildProviderPackage>[0]['data']
			}) => unwrap(unbindBuildProviderPackage(input)),
		),
	)
	const names = new Map(view.packages.map((row) => [row.id, row.name]))
	const packageName = (id: string) => names.get(id) ?? id
	const groups = new Map<string, Array<Binding>>()
	for (const binding of view.bindings) {
		const list = groups.get(binding.target_package_id) ?? []
		list.push(binding)
		groups.set(binding.target_package_id, list)
	}
	const targets = [
		orgDefault,
		...[...groups.keys()].filter((target) => target !== orgDefault),
	]
	const targetLabel = (target: string) =>
		target === orgDefault ? 'Org default' : packageName(target)

	return (
		<AccountManagementPanel
			id="build-providers"
			title="Build providers"
			description="Packages approved to build this org's apps on their own runners. When you publish an app, Kody asks its providers in priority order. An app with its own list ignores the org default. When every provider declines, Kody uses execution contexts and Kody Cloud."
			actions={
				<Button
					type="button"
					size="sm"
					data-testid="build-providers-add"
					onClick={() => {
						setMessage(null)
						setAdding({ target: orgDefault })
					}}
				>
					Add provider
				</Button>
			}
		>
			<Stack data-testid="org-settings-build-providers">
				{message ? (
					<AccountManagementMessage tone={message.tone}>
						{message.text}
					</AccountManagementMessage>
				) : null}
				{targets.map((target) => {
					const bindings = groups.get(target) ?? []
					return (
						<Section
							key={target || 'org-default'}
							title={targetLabel(target)}
							description={
								target === orgDefault
									? 'Used by every app without its own list.'
									: 'Replaces the org default for this app.'
							}
							actions={
								bindings.length > 0 && target !== orgDefault ? (
									<Button
										type="button"
										size="xs"
										variant="ghost"
										onClick={() =>
											setRemoving({
												target,
												priority: null,
												approvalId: null,
												remaining: 0,
											})
										}
									>
										Use org default
									</Button>
								) : null
							}
						>
							{bindings.length === 0 ? (
								<p {...css(mutedCss)}>
									No providers. Apps build on execution contexts or Kody Cloud.
								</p>
							) : (
								<div {...css({ '--overflow-x': 'auto' })}>
									<Table aria-label={`${targetLabel(target)} build providers`}>
										<thead>
											<tr>
												<th scope="col">Priority</th>
												<th scope="col">Provider</th>
												<th scope="col">Commit</th>
												<th scope="col">Approved</th>
												<th scope="col">
													<span {...css(visuallyHiddenCss)}>Actions</span>
												</th>
											</tr>
										</thead>
										<tbody>
											{bindings.map((binding) => (
												<tr key={binding.priority}>
													<td>
														<Badge>{binding.priority}</Badge>
													</td>
													<td>
														<span {...css(blockCss)}>
															<strong>{binding.provider_id}</strong>
														</span>
														<span {...css(blockCss, mutedCss)}>
															{packageName(binding.provider_package_id)}
														</span>
													</td>
													<td>
														<code
															className={commitClass}
															title={binding.provider_commit}
														>
															{binding.provider_commit.slice(0, 12)}
														</code>
													</td>
													<td>{formatTimestampDate(binding.approved_at)}</td>
													<td>
														<Button
															type="button"
															size="xs"
															variant="ghost"
															aria-label={`Remove ${binding.provider_id} at priority ${binding.priority}`}
															onClick={() =>
																setRemoving({
																	target,
																	priority: binding.priority,
																	approvalId: binding.approval_id,
																	remaining: bindings.length - 1,
																})
															}
														>
															Remove
														</Button>
													</td>
												</tr>
											))}
										</tbody>
									</Table>
								</div>
							)}
						</Section>
					)
				})}
			</Stack>
			{adding ? (
				<AddProviderDialog
					view={view}
					orgSlug={orgSlug}
					queryKey={queryKey}
					initialTarget={adding.target}
					onClose={() => setAdding(null)}
					onAdded={(text) => {
						setAdding(null)
						setMessage({ tone: 'info', text })
					}}
				/>
			) : null}
			<Dialog
				open={removing !== null}
				role="alertdialog"
				onClose={() => {
					if (!unbind.isPending) setRemoving(null)
				}}
				title={
					removing?.priority == null
						? `Remove every provider for ${removing ? targetLabel(removing.target) : ''}?`
						: `Remove the provider at priority ${removing.priority}?`
				}
				description={
					removing?.target === orgDefault
						? 'Apps without their own list stop using it on their next publish.'
						: removing && removing.remaining > 0
							? "The app's other providers stay active, so it keeps ignoring the org default."
							: 'This app goes back to the org default on its next publish.'
				}
			>
				<DialogActions>
					<Button
						type="button"
						variant="secondary"
						disabled={unbind.isPending}
						onClick={() => setRemoving(null)}
					>
						Cancel
					</Button>
					<Button
						type="button"
						variant="danger"
						disabled={unbind.isPending}
						data-testid="build-providers-remove-confirm"
						onClick={() => {
							if (!removing) return
							setMessage(null)
							unbind.mutate(
								removing.priority === null
									? {
											orgSlug,
											targetPackageId: removing.target,
											priority: null,
											approvalId: null,
										}
									: {
											orgSlug,
											targetPackageId: removing.target,
											priority: removing.priority,
											approvalId: removing.approvalId,
										},
								{
									onSuccess: (result) => {
										setRemoving(null)
										setMessage({
											tone: 'info',
											text: result.removed
												? 'Provider removed.'
												: removing.approvalId
													? 'That approval changed since this page loaded, so nothing was removed. Check the list and try again.'
													: 'Nothing to remove. It was already gone.',
										})
									},
									onError: (error) => {
										setRemoving(null)
										setMessage({ tone: 'error', text: error.message })
									},
								},
							)
						}}
					>
						{unbind.isPending ? 'Removing…' : 'Remove'}
					</Button>
				</DialogActions>
			</Dialog>
		</AccountManagementPanel>
	)
}

function AddProviderDialog({
	view,
	orgSlug,
	queryKey,
	initialTarget,
	onClose,
	onAdded,
}: {
	view: BuildProvidersView
	orgSlug: string
	queryKey: QueryKey
	initialTarget: string
	onClose: () => void
	onAdded: (message: string) => void
}) {
	const client = useQueryClient()
	const [providerPackageId, setProviderPackageId] = useState('')
	const [target, setTarget] = useState(initialTarget)
	const [priority, setPriority] = useState(0)
	const [review, setReview] = useState<Review | null>(null)
	const [approved, setApproved] = useState(false)
	// The slot as it was when the owner gave consent, not when they submit.
	const [consentSlot, setConsentSlot] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const reviewMutation = useMutation({
		mutationFn: (data: { orgSlug: string; providerPackageId: string }) =>
			unwrap(reviewBuildProviderPackage({ data })),
	})
	const bind = useMutation(
		orgDomainMutationOptions(
			client,
			queryKey,
			(input: {
				data: Parameters<typeof bindBuildProviderPackage>[0]['data']
			}) => unwrap(bindBuildProviderPackage(input)),
		),
	)
	const pending = reviewMutation.isPending || bind.isPending
	const apps = view.packages.filter(
		(row) => row.hasApp && row.id !== providerPackageId,
	)
	const occupied = view.bindings.find(
		(row) => row.target_package_id === target && row.priority === priority,
	)
	// The server refuses a provider twice in one list; say so before the review.
	const duplicate = view.bindings.find(
		(row) =>
			row.target_package_id === target &&
			row.provider_package_id === providerPackageId &&
			row.priority !== priority,
	)
	const providerName =
		view.packages.find((row) => row.id === providerPackageId)?.name ?? ''
	const resetReview = () => {
		setReview(null)
		setApproved(false)
		setError(null)
	}

	return (
		<Dialog
			open
			size="md"
			onClose={() => {
				if (!pending) onClose()
			}}
			title="Add a build provider"
			description="Pick a published package that declares kody.buildProvider, then review the exact commit you are approving."
		>
			<form
				{...css(formCss)}
				onSubmit={(event) => {
					event.preventDefault()
					setError(null)
					if (!review) {
						reviewMutation.mutate(
							{ orgSlug, providerPackageId },
							{
								onSuccess: setReview,
								onError: (failure) => setError(failure.message),
							},
						)
						return
					}
					if (!approved) return
					bind.mutate(
						{
							orgSlug,
							providerPackageId,
							providerCommit: review.commit,
							targetPackageId: target,
							priority,
							approveExecutableBuilds: true,
							expectedApprovalId: consentSlot,
						},
						{
							onSuccess: (row) =>
								onAdded(
									`${row.provider_id} approved at priority ${row.priority}.`,
								),
							onError: (failure) => {
								// A moved slot or a new provider commit needs a fresh review.
								setReview(null)
								setApproved(false)
								setError(failure.message)
							},
						},
					)
				}}
			>
				<Field label="Provider package">
					<Select
						required
						value={providerPackageId}
						disabled={pending}
						data-testid="build-providers-package"
						onChange={(event) => {
							setProviderPackageId(event.currentTarget.value)
							if (event.currentTarget.value === target) setTarget(orgDefault)
							resetReview()
						}}
					>
						<option value="" disabled>
							Choose a package
						</option>
						{view.packages.map((row) => (
							<option key={row.id} value={row.id}>
								{row.name}
							</option>
						))}
					</Select>
				</Field>
				<Field
					label="Applies to"
					description="An app's own list replaces the org default entirely."
				>
					<Select
						value={target}
						disabled={pending}
						onChange={(event) => {
							// Consent covers one scope. A new target needs a fresh checkbox.
							setTarget(event.currentTarget.value)
							setApproved(false)
						}}
					>
						<option value={orgDefault}>Org default</option>
						{apps.map((row) => (
							<option key={row.id} value={row.id}>
								{row.name}
							</option>
						))}
					</Select>
				</Field>
				<Field
					label="Priority"
					description={
						occupied
							? `Replaces ${occupied.provider_id}, which is at this priority now.`
							: 'Kody asks lower numbers first.'
					}
				>
					<Select
						value={String(priority)}
						disabled={pending}
						onChange={(event) => {
							setPriority(Number(event.currentTarget.value))
							setApproved(false)
						}}
					>
						{priorities.map((value) => (
							<option key={value} value={value}>
								{value === 0 ? '0 (first)' : value === 7 ? '7 (last)' : value}
							</option>
						))}
					</Select>
				</Field>
				{review ? (
					<Stack gap="sm" data-testid="build-providers-review">
						<dl {...css(reviewListCss)}>
							<dt>Provider</dt>
							<dd>
								{review.providerId}{' '}
								<span {...css(mutedCss)}>
									({providerName}, version {review.version})
								</span>
							</dd>
							<dt>Commit</dt>
							<dd>
								<code className={commitClass}>{review.commit}</code>
							</dd>
							<dt>Declines jobs</dt>
							<dd>
								{review.canProbe
									? 'Yes. It exports ./canBuild and can pass on apps it cannot build.'
									: 'No. Without ./canBuild it takes every generated-assets job in this list and skips regular bundles. Kody does not check whether it suits a particular app.'}
							</dd>
						</dl>
						<Alert tone="error">
							This provider and its runners can supply executable server code as
							well as public files. Kody checks the source and upload hashes but
							cannot prove the runner built them from this commit. Approve only
							code and credentials you have reviewed. Changing the provider
							later needs a new approval.
						</Alert>
						<label {...css(checkRowCss)}>
							<Checkbox
								checked={approved}
								disabled={pending}
								data-testid="build-providers-approve"
								onChange={(event) => {
									setApproved(event.currentTarget.checked)
									setConsentSlot(occupied?.approval_id ?? null)
								}}
							/>
							I reviewed this commit and trust it to build{' '}
							{target === orgDefault
								? 'every app without its own list'
								: (view.packages.find((row) => row.id === target)?.name ??
									'this app')}
							.
						</label>
					</Stack>
				) : null}
				{duplicate ? (
					<Alert tone="error" data-testid="build-providers-duplicate">
						This provider is already in this list at priority{' '}
						{duplicate.priority}. Pick priority {duplicate.priority} to approve
						its current commit, or remove it first.
					</Alert>
				) : null}
				{error ? (
					<Alert
						tone="error"
						role="alert"
						{...css({ '--overflow-wrap': 'anywhere' })}
					>
						{error}
					</Alert>
				) : null}
				<DialogActions>
					<Button
						type="button"
						variant="secondary"
						disabled={pending}
						onClick={onClose}
					>
						Cancel
					</Button>
					{review ? (
						<Button
							type="submit"
							disabled={!approved || pending || Boolean(duplicate)}
							data-testid="build-providers-bind"
						>
							{bind.isPending ? 'Approving…' : 'Approve provider'}
						</Button>
					) : (
						<Button
							type="submit"
							disabled={!providerPackageId || pending || Boolean(duplicate)}
							data-testid="build-providers-review-button"
						>
							{reviewMutation.isPending ? 'Checking…' : 'Review commit'}
						</Button>
					)}
				</DialogActions>
			</form>
		</Dialog>
	)
}

const mutedCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
}
const blockCss: TokenamiProperties = { '--display': 'block' }
const [commitClass] = css.compose({
	'--font-family': 'var(--font_mono)',
	'--font-size': 'var(--size_sm)',
	'--overflow-wrap': 'anywhere',
})()
const formCss: TokenamiProperties = { '--display': 'grid', '--gap': spacing.md }
const checkRowCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': spacing.sm,
}
const reviewListCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'max-content 1fr',
	'--column-gap': spacing.md,
	'--row-gap': spacing.sm,
	'--margin': 0,
	'--{&_dt}_color': colors.textMuted,
	'--{&_dd}_margin': 0,
	'--{&_dd}_min-width': '0',
}
