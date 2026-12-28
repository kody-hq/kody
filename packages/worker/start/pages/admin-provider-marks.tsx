/** @jsxImportSource @emotion/react */
import { SiteLink } from '../components/site-link.tsx'
import { toast } from '#client/toast.ts'
import {
	RecordBackLink,
	recordHref,
	useListState,
	useReturnToList,
} from './record-navigation.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import { publicAsset } from '../public-assets.ts'
import type { ProviderMarkSaveInput } from '#universal/admin-provider-mutations.ts'
import {
	saveAdminProviderMark,
	deleteAdminProviderMark,
} from '#start/server/admin-mutations'
import type { CSSObject } from '@emotion/react'
import {
	useCallback,
	useRef,
	useState,
	type ChangeEvent,
	type FormEvent,
} from 'react'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useMutation } from '@tanstack/react-query'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'

import {
	filterMarks,
	groupMarks,
	splitAliasInput,
} from '#client/routes/admin-provider-marks-shared.ts'
import type {
	AdminProviderMark,
	AdminProviderMarksLoaderData,
} from '#universal/loader-data.ts'
import {
	fieldCss,
	fieldLabelCss,
	getLogoWellCss,
	hoverMq,
	nativeDisclosureCss,
	getFieldControlCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountManagementHeader,
} from './account-management-components.tsx'
import { RecordTableSearch, recordBodyCss } from './record-table.tsx'
import { Input } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

type ActionState = 'idle' | 'saving' | 'deleting'

const markGroupCss = {
	...nativeDisclosureCss,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	padding: spacing.sm,
	'& > summary': {
		...nativeDisclosureCss['& > summary'],
		width: '100%',
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'center',
		gap: spacing.sm,
		fontVariantNumeric: 'tabular-nums',
	},
	'&[open] > summary': { marginBottom: spacing.sm },
} satisfies CSSObject

const markGridCss = {
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fill, minmax(2.25rem, 1fr))',
	gap: spacing.xs,
} satisfies CSSObject

const markTileCss = {
	display: 'grid',
	placeItems: 'center',
	aspectRatio: '1 / 1',
	padding: spacing.xs,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.sm,
	background: 'transparent',
	color: 'inherit',
	cursor: 'pointer',
	minWidth: 0,
	textDecoration: 'none',
	[hoverMq]: {
		'&:hover': { backgroundColor: colors.background },
	},
} satisfies CSSObject

export function AdminProviderMarksRoute({
	initialData,
}: {
	initialData: AdminProviderMarksLoaderData
}) {
	const marks = initialData.marks
	const currentHref = useMatchedPageScope().pageLocation.href
	const search = new URL(currentHref, 'https://kody.local').searchParams
	const creating = search.get('create') === '1'
	const selectedSlug = search.get('mark')
	if (!creating && selectedSlug === null) {
		return <ProviderMarkList marks={marks} currentHref={currentHref} />
	}
	const listHref = recordHref(
		recordHref(currentHref, 'mark', null),
		'create',
		null,
	)
	return (
		<ProviderMarkEditor
			key={creating ? 'create' : `edit:${selectedSlug}`}
			currentHref={currentHref}
			listHref={listHref}
			creating={creating}
			editingMark={
				creating
					? null
					: (marks.find((mark) => mark.slug === selectedSlug) ?? null)
			}
		/>
	)
}

function ProviderMarkList({
	marks,
	currentHref,
}: {
	marks: AdminProviderMarksLoaderData['marks']
	currentHref: string
}) {
	const [search, setSearch] = useListState('provider-marks:search', '')
	const [openGroups, setOpenGroups] = useListState(
		'provider-marks:groups',
		() => new Set<string>(),
	)
	function setGroup(key: string, open: boolean) {
		setOpenGroups((previous) => {
			if (previous.has(key) === open) return previous
			const next = new Set(previous)
			if (open) next.add(key)
			else next.delete(key)
			return next
		})
	}

	function renderMarkGlyph(
		mark: Pick<AdminProviderMark, 'label' | 'logoPath'>,
	) {
		return (
			<span css={getLogoWellCss({ size: '1.75rem', radius: '0' })}>
				{mark.logoPath ? (
					<img
						src={publicAsset(mark.logoPath)}
						alt=""
						width={20}
						height={20}
						css={{
							display: 'block',
							width: '70%',
							height: '70%',
							objectFit: 'contain',
						}}
					/>
				) : (
					mark.label.trim().charAt(0).toUpperCase() || '?'
				)}
			</span>
		)
	}

	const filteredMarks = filterMarks(marks, search)
	const groups = groupMarks(filteredMarks)
	const searchActive = search.trim().length > 0
	return (
		<AccountManagementShell layout="list" currentHref={currentHref}>
			<AccountManagementHeader
				title="Admin provider marks"
				description="These marks identify saved integrations. Login and onboarding use their own icons."
				actions={
					<Button
						data-record-link
						resetScroll
						href={recordHref(currentHref, 'create', '1')}
					>
						Add mark
					</Button>
				}
			/>
			<RecordTableSearch
				key="provider-marks-search"
				label="Filter marks"
				placeholder="Filter marks"
				value={search}
				onInput={(value) => {
					setSearch(value)
				}}
			/>
			<p
				css={{
					margin: 0,
					color: colors.textMuted,
					fontSize: typography.fontSize.sm,
					fontVariantNumeric: 'tabular-nums',
				}}
			>
				{searchActive
					? `${filteredMarks.length} match${filteredMarks.length === 1 ? '' : 'es'} of ${marks.length} marks`
					: `${marks.length} marks`}
			</p>
			{filteredMarks.length === 0 ? (
				<p css={{ color: colors.textMuted }}>
					{searchActive
						? 'No marks match this filter.'
						: 'No provider marks yet.'}
				</p>
			) : (
				<div
					data-testid="provider-mark-groups"
					css={{
						display: 'grid',
						gap: spacing.sm,
					}}
				>
					{groups.map((group) => {
						const groupOpen = searchActive || openGroups.has(group.key)
						return (
							<details
								key={group.key}
								open={groupOpen}
								data-testid={`mark-group-${group.key}`}
								css={markGroupCss}
								onToggle={(event) => {
									if (!searchActive)
										setGroup(group.key, event.currentTarget.open)
								}}
							>
								<summary>
									<span>{group.key}</span>
									<span css={{ color: colors.textMuted }}>
										{group.marks.length}
									</span>
								</summary>
								{groupOpen ? (
									<div css={markGridCss}>
										{group.marks.map((item) => (
											<SiteLink
												key={item.slug}
												title={`${item.label} (${item.slug})`}
												aria-label={`${item.label} (${item.slug})`}
												data-testid={`mark-tile-${item.slug}`}
												data-record-link
												resetScroll
												href={recordHref(currentHref, 'mark', item.slug)}
												css={markTileCss}
											>
												{renderMarkGlyph(item)}
											</SiteLink>
										))}
									</div>
								) : null}
							</details>
						)
					})}
				</div>
			)}
		</AccountManagementShell>
	)
}

function ProviderMarkEditor({
	currentHref,
	listHref,
	creating,
	editingMark,
}: {
	currentHref: string
	listHref: string
	creating: boolean
	editingMark: AdminProviderMark | null
}) {
	const returnToList = useReturnToList()
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const [pendingLogoBase64, setPendingLogoBase64] = useState<
		string | undefined
	>(undefined)
	const logoReadRevision = useRef(0)
	const logoReader = useRef<FileReader | null>(null)
	const [removeLogoChecked, setRemoveLogoChecked] = useState(false)
	const [deleteConfirmed, setDeleteConfirmed] = useState(false)
	const busy = useRef(false)
	const mounted = useRef(true)
	const captureSubmitter = useSubmitterScope()
	const invalidate = usePageInvalidation(mutationResources)
	const saveMutation = useMutation({
		gcTime: 0,
		mutationFn: saveAdminProviderMark,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const removeMutation = useMutation({
		gcTime: 0,
		mutationFn: deleteAdminProviderMark,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const actionState: ActionState = saveMutation.isPending
		? 'saving'
		: removeMutation.isPending
			? 'deleting'
			: 'idle'

	const trackMounted = useCallback((node: HTMLElement | null) => {
		if (!node) return
		mounted.current = true
		return () => {
			mounted.current = false
			logoReader.current?.abort()
		}
	}, [])
	function handleLogoFileChange(event: ChangeEvent<HTMLInputElement>) {
		const input = event.currentTarget
		if (!(input instanceof HTMLInputElement)) return
		const file = input.files?.[0]
		if (!file) {
			logoReadRevision.current += 1
			setPendingLogoBase64(undefined)

			return
		}
		setRemoveLogoChecked(false)
		const revision = ++logoReadRevision.current
		logoReader.current?.abort()
		const reader = new FileReader()
		logoReader.current = reader
		reader.onload = () => {
			if (revision !== logoReadRevision.current || !mounted.current) return
			if (typeof reader.result !== 'string') return
			const commaIndex = reader.result.indexOf(',')
			setPendingLogoBase64(
				commaIndex >= 0 ? reader.result.slice(commaIndex + 1) : reader.result,
			)
		}
		reader.readAsDataURL(file)
	}

	async function submitAction(
		submit: () => Promise<unknown>,
		successMessage: string,
	) {
		if (busy.current) return
		const isCurrent = captureSubmitter()
		busy.current = true
		setFeedback(createUiFeedback(null))

		try {
			await submit()
			if (!mounted.current || !isCurrent()) return
			toast.success(successMessage)
			await returnToList(listHref)
		} catch (error) {
			if (!mounted.current || !isCurrent()) return
			setFeedback(
				createUiFeedback(
					error instanceof Error
						? error.message
						: 'Unable to save provider mark.',
					'error',
				),
			)
			return
		} finally {
			busy.current = false
		}
	}

	function handleSaveFormSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const formData = new FormData(event.currentTarget)
		const slug = editingMark?.slug ?? String(formData.get('slug') ?? '').trim()
		const label = String(formData.get('label') ?? '').trim()
		const aliases = splitAliasInput(String(formData.get('aliases') ?? ''))
		if (!slug) {
			setFeedback(createUiFeedback('Slug is required.', 'error'))

			return
		}
		const body: ProviderMarkSaveInput = {
			slug,
			label,
			aliases,
		}
		if (removeLogoChecked) {
			body.logoBase64 = ''
		} else if (pendingLogoBase64 !== undefined) {
			body.logoBase64 = pendingLogoBase64
		}
		void submitAction(
			() => saveMutation.mutateAsync({ data: body }),
			`Saved provider mark ${slug}.`,
		)
	}

	function handleDelete(mark: AdminProviderMark) {
		void submitAction(
			() => removeMutation.mutateAsync({ data: { slug: mark.slug } }),
			`Deleted provider mark ${mark.slug}.`,
		)
	}

	const isMutating = actionState !== 'idle'
	return (
		<AccountManagementShell
			ref={trackMounted}
			layout="detail"
			currentHref={currentHref}
			busy={isMutating}
		>
			<RecordBackLink href={listHref}>Back to provider marks</RecordBackLink>
			{message ? (
				<AccountManagementMessage tone={messageTone}>
					{message}
				</AccountManagementMessage>
			) : null}
			{!creating && !editingMark ? (
				<h1>Provider mark not found</h1>
			) : (
				<form
					method="post"
					data-testid="provider-mark-editor"
					css={recordBodyCss}
					onSubmit={handleSaveFormSubmit}
				>
					<h1>
						{editingMark ? `Edit ${editingMark.slug}` : 'New provider mark'}
					</h1>
					<Field label="Slug">
						<Input
							name="slug"
							required
							disabled={isMutating || editingMark != null}
							defaultValue={editingMark?.slug ?? ''}
							placeholder="google"
						/>
					</Field>
					<Field label="Label">
						<Input
							name="label"
							disabled={isMutating}
							defaultValue={editingMark?.label ?? ''}
							placeholder="Google"
						/>
					</Field>
					<label css={fieldCss}>
						<span css={fieldLabelCss}>
							Aliases (provider keys and authorize hosts)
						</span>
						<Input
							name="aliases"
							disabled={isMutating}
							defaultValue={editingMark?.aliases.join(', ') ?? ''}
							placeholder="accounts.google.com, googleapis.com"
						/>
						<span
							css={{
								color: colors.textMuted,
								fontSize: typography.fontSize.sm,
							}}
						>
							{editingMark?.builtInAliases.length
								? `Built-in matches (not stored): ${editingMark.builtInAliases.join(', ')}.`
								: `Also matches this slug as a host label and family keys like ${editingMark?.slug ?? 'slug'}-*.`}
						</span>
					</label>
					<label css={fieldCss}>
						<span css={fieldLabelCss}>Logo</span>
						<input
							data-field-ring
							name="logo"
							type="file"
							accept="image/svg+xml,image/png,image/jpeg,image/webp"
							disabled={isMutating}
							css={getFieldControlCss()}
							onChange={handleLogoFileChange}
						/>
					</label>
					{editingMark?.logoPath ? (
						<label
							css={{
								...fieldCss,
								display: 'flex',
								flexDirection: 'row',
								alignItems: 'center',
								gap: spacing.sm,
							}}
						>
							<img
								src={publicAsset(editingMark.logoPath)}
								alt=""
								width={32}
								height={32}
							/>
							<Checkbox
								name="removeLogo"
								checked={removeLogoChecked}
								disabled={isMutating}
								onChange={(event) => {
									const checkbox = event.currentTarget
									if (!(checkbox instanceof HTMLInputElement)) return
									setRemoveLogoChecked(checkbox.checked)
								}}
							/>
							<span css={fieldLabelCss}>Remove logo</span>
						</label>
					) : null}
					<div
						css={{
							display: 'flex',
							gap: spacing.sm,
							flexWrap: 'wrap',
						}}
					>
						<Button
							type="submit"
							disabled={isMutating}
							variant="primary"
							pending={actionState === 'saving'}
							pendingLabel="Saving…"
						>
							Save mark
						</Button>
						<Button
							type="button"
							disabled={isMutating}
							variant="secondary"
							onClick={() => void returnToList(listHref)}
						>
							Cancel
						</Button>
						{editingMark ? (
							<Button
								type="button"
								disabled={isMutating}
								variant="danger"
								onBlur={() => setDeleteConfirmed(false)}
								onClick={() => {
									if (deleteConfirmed) handleDelete(editingMark)
									else setDeleteConfirmed(true)
								}}
							>
								{deleteConfirmed
									? 'Click again to delete'
									: actionState === 'deleting'
										? 'Deleting…'
										: 'Delete'}
							</Button>
						) : null}
					</div>
				</form>
			)}
		</AccountManagementShell>
	)
}
const mutationResources = [
	'loadAdminProviderMarks',
	'loadIntegrationsPage',
	'loadMcpServersPage',
	'loadOnboarding',
] as const
