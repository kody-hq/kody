/** @jsxImportSource @emotion/react */
import {
	noTemporaryChange,
	temporaryChangeExpiresAt,
	type TemporaryGrantView,
} from '#universal/temporary-change.ts'
import {
	ReservedMessage,
	TemporaryChangeField,
	TemporaryGrantsNote,
} from './temporary-change-field.tsx'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'
import { toast } from '#client/toast.ts'
import {
	saveSecretAccess,
	setIntegrationUsage,
} from '#start/server/account-mutations'
import type { CredentialListItem } from '#universal/credential-contracts.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import { AllowedPackagesPicker } from '../components/allowed-packages-picker.tsx'
import { CredentialSection } from './credential-presentation.tsx'
import {
	formatAccessBadge,
	formatAccessSummary,
} from '../components/allowed-packages-state.ts'
import { Button } from '../components/button.tsx'
import type { ComboboxOption } from '../components/combobox.tsx'
import { Inline, Section } from '../components/layout.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'

const summaryCss = {
	margin: 0,
	color: colors.text,
	fontSize: typography.fontSize.sm,
}

const statusCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

function editsAccessInline(kind: CredentialListItem['kind']) {
	switch (kind) {
		case 'secret':
		case 'url':
		case 'login':
		case 'signing':
			return true
		case 'oauth':
		case 'mcp':
			return false
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}

function samePackageSet(
	left: ReadonlyArray<string>,
	right: ReadonlyArray<string>,
): boolean {
	if (left.length !== right.length) return false
	const sortedLeft = [...left].sort((a, b) => a.localeCompare(b))
	const sortedRight = [...right].sort((a, b) => a.localeCompare(b))
	return sortedLeft.every((id, index) => id === sortedRight[index])
}

export type CredentialAccessPackageOption = {
	id: string
	kodyId: string
	name?: string
}

/**
 * Unified Access panel on the credential detail page: shows the concise access
 * sentence plus the radio scope toggle and searchable paged package checklist.
 */
export function CredentialAccessPanel(props: {
	credential: CredentialListItem
	editOrgSlug: string
	packages: ReadonlyArray<CredentialAccessPackageOption>
	packagesById: ReadonlyMap<string, { kodyId: string }>
	editPinnedOAuth?: boolean
	temporaryGrants?: ReadonlyArray<TemporaryGrantView>
	children: ReactNode
}) {
	const { credential, editOrgSlug, packages, packagesById } = props
	const queryClient = useQueryClient()
	const { actorKey } = useMatchedPageScope()

	const [savedOverride, setSavedOverride] = useState<{
		from: ReadonlyArray<string>
		value: Array<string>
	} | null>(null)
	const committed =
		savedOverride && savedOverride.from === credential.lockedToPackageIds
			? savedOverride.value
			: credential.lockedToPackageIds

	const [draftOverride, setDraftOverride] = useState<{
		base: ReadonlyArray<string>
		value: Array<string>
	} | null>(null)
	const draft =
		draftOverride && draftOverride.base === committed
			? draftOverride.value
			: committed

	const [editing, setEditing] = useState(false)
	const [restricted, setRestricted] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [status, setStatus] = useState<string | null>(null)
	const [expiration, setExpiration] = useState(noTemporaryChange)

	const options = useMemo<Array<ComboboxOption>>(
		() =>
			packages.map((pkg) => ({
				id: pkg.id,
				label: pkg.kodyId,
				keywords: pkg.name ? [pkg.id, pkg.name] : [pkg.id],
			})),
		[packages],
	)

	const mutation = useMutation({
		mutationFn: async (next: {
			allowedPackages: Array<string>
			expiresAt: string | null
		}) => {
			const sorted = [...next.allowedPackages].sort((left, right) =>
				left.localeCompare(right),
			)
			if (props.editPinnedOAuth) {
				await setIntegrationUsage({
					data: {
						orgSlug: editOrgSlug,
						input: {
							name: credential.name,
							pinnedCredentialId: credential.id,
							usageMode: sorted.length === 0 ? 'any' : 'packages',
							allowedPackageIds: sorted,
						},
					},
				})
				return sorted
			}
			await saveSecretAccess({
				data: {
					orgSlug: editOrgSlug || undefined,
					credentialId: credential.id,
					name: credential.name,
					allowedPackages: sorted,
					expiresAt: next.expiresAt,
				},
			})
			return sorted
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: ['page', actorKey, 'loadCredentialsPage'],
			})
			void queryClient.invalidateQueries({
				queryKey: ['page', actorKey, 'loadSecretsPage'],
			})
		},
	})

	function renderSection(summary: string, content: ReactNode) {
		return (
			<CredentialSection title="Which packages can use it?" summary={summary}>
				<Section title="Access" data-testid="credential-access-panel">
					{content}
				</Section>
				{props.children}
			</CredentialSection>
		)
	}
	if (credential.packageId) {
		const ownerName =
			packagesById.get(credential.packageId)?.kodyId ?? credential.packageId
		return renderSection(
			ownerName,
			<p css={summaryCss} data-testid="credential-access-summary">
				Only {ownerName} can use this credential.
			</p>,
		)
	}

	const canEdit = props.editPinnedOAuth || editsAccessInline(credential.kind)
	const isDirty = !samePackageSet(draft, committed)

	function handleDraftChange(next: Array<string>) {
		setDraftOverride({ base: committed, value: next })
		setError(null)
		setStatus(null)
	}

	function handleCancel() {
		setEditing(false)
		setDraftOverride(null)
		setError(null)
		setStatus(null)
	}

	async function handleSave() {
		if (mutation.isPending) return
		setError(null)
		setStatus(null)
		try {
			const saved = await mutation.mutateAsync({
				allowedPackages: draft,
				expiresAt: props.editPinnedOAuth
					? null
					: temporaryChangeExpiresAt(expiration),
			})
			setSavedOverride({ from: credential.lockedToPackageIds, value: saved })
			setDraftOverride(null)
			setEditing(false)
			setStatus('Access saved.')
			toast.success('Access saved.')
		} catch (caught) {
			setError(
				caught instanceof Error
					? caught.message
					: 'Could not save package access.',
			)
		}
	}

	return renderSection(
		committed.length ? formatAccessBadge(committed.length) : 'Default access',
		<>
			{!editing ? (
				<Inline gap="sm">
					<p css={summaryCss} data-testid="credential-access-summary">
						{canEdit && !props.editPinnedOAuth && !committed.length
							? 'Packages you created or adopted can use this credential. Other community packages need your approval.'
							: formatAccessSummary(committed.length)}
					</p>
					{canEdit ? (
						<Button
							size="sm"
							variant="secondary"
							type="button"
							onClick={() => {
								setRestricted(committed.length > 0)
								setExpiration(noTemporaryChange)
								setEditing(true)
								setStatus(null)
							}}
						>
							Edit access
						</Button>
					) : null}
				</Inline>
			) : null}
			{!editing ? (
				<TemporaryGrantsNote
					grants={props.temporaryGrants}
					dimension="package"
					labels={
						new Map(
							[...packagesById].map(([id, pkg]) => [id, pkg.kodyId] as const),
						)
					}
				/>
			) : null}
			{status ? (
				<p role="status" css={statusCss}>
					{status}
				</p>
			) : null}
			{canEdit && editing ? (
				<>
					{!props.editPinnedOAuth ? (
						<p css={statusCss}>
							Selecting packages blocks all others. A package you select can
							also change or delete this credential.
						</p>
					) : null}
					<AllowedPackagesPicker
						defaultAccessLabel={
							props.editPinnedOAuth ? undefined : 'Use default access'
						}
						id={`credential-access-${credential.id}`}
						options={options}
						selected={draft}
						unknownLabel="Unknown package"
						emptyText="No packages selected yet. Check packages below, or choose the first option to restore default access."
						noOptionsText="This org has no packages yet."
						disabled={mutation.isPending}
						onScopeChange={setRestricted}
						onChange={handleDraftChange}
					/>

					{!props.editPinnedOAuth ? (
						<TemporaryChangeField
							draft={expiration}
							onChange={setExpiration}
							disabled={mutation.isPending}
							subject="packages"
						/>
					) : null}
					<Inline gap="sm">
						<Button
							type="button"
							variant="primary"
							size="sm"
							disabled={
								mutation.isPending || !isDirty || (restricted && !draft.length)
							}
							data-testid="credential-access-save"
							onClick={() => void handleSave()}
							pending={mutation.isPending}
							pendingLabel="Saving..."
						>
							Save access
						</Button>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={mutation.isPending}
							onClick={handleCancel}
						>
							Cancel
						</Button>
					</Inline>
					<ReservedMessage error={error} />
				</>
			) : !canEdit && draft.length > 0 ? (
				<AllowedPackagesPicker
					id={`credential-access-${credential.id}`}
					options={options}
					selected={draft}
					unknownLabel="Unknown package"
					showScopeRadios={false}
					readOnly
					onChange={() => {}}
				/>
			) : null}
		</>,
	)
}
