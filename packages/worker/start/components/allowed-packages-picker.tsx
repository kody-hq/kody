/** @jsxImportSource @emotion/react */
import { useMemo, useState, type ReactNode } from 'react'
import { Badge } from './badge.tsx'
import { Button } from './button.tsx'
import { Checkbox, Radio } from './choice-controls.tsx'
import { Combobox, type ComboboxOption } from './combobox.tsx'
import { Input } from './input.tsx'
import { Inline, Stack, stackCss } from './layout.tsx'
import {
	DEFAULT_ALLOWED_PACKAGES_PAGE_SIZE,
	addAllowedPackageId,
	filterAllowedPackages,
	getPageSelectAllState,
	paginateAllowedPackages,
	pruneCheckedIds,
	removeSelectedPackages,
	togglePageSelection,
	toggleRowSelection,
} from './allowed-packages-state.ts'
import { fieldLabelCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

const fieldsetCss = {
	...stackCss('sm'),
	border: 'none',
	margin: 0,
	padding: 0,
	minWidth: 0,
}

const radioRowCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
	paddingBlock: spacing.xs,
	cursor: 'pointer',
	minWidth: 0,
}

const listFrameCss = {
	...stackCss('xs'),
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	backgroundColor: colors.surface,
	overflow: 'hidden',
	minWidth: 0,
}

const listHeaderCss = {
	display: 'grid',
	gridTemplateColumns: 'auto minmax(0, 1fr)',
	alignItems: 'center',
	gap: spacing.sm,
	padding: `${spacing.sm} ${spacing.md}`,
	borderBottom: `1px solid ${colors.border}`,
	backgroundColor: colors.background,
}

const listHeaderLabelCss = {
	fontSize: typography.fontSize.xs,
	fontWeight: typography.fontWeight.semibold,
	letterSpacing: '0.06em',
	textTransform: 'uppercase' as const,
	color: colors.textMuted,
}

const listCss = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
}

const rowCss = {
	display: 'grid',
	gridTemplateColumns: 'auto minmax(0, 1fr)',
	alignItems: 'center',
	gap: spacing.sm,
	padding: `${spacing.sm} ${spacing.md}`,
	borderBottom: `1px solid ${colors.borderSubtle}`,
	minWidth: 0,
	'&:last-child': {
		borderBottom: 'none',
	},
}

const rowIdentityCss = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
	'& strong': {
		color: colors.text,
		fontSize: typography.fontSize.sm,
		overflowWrap: 'anywhere' as const,
	},
	'& code': {
		color: colors.textMuted,
		fontSize: typography.fontSize.xs,
		overflowWrap: 'anywhere' as const,
	},
}

const pickerBoxCss = {
	...stackCss('sm'),
	padding: spacing.sm,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	backgroundColor: colors.background,
	minWidth: 0,
}

const mutedCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const emptyBoxCss = {
	margin: 0,
	padding: spacing.md,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

/**
 * Credential package access control: optional "Any package in this org" vs
 * "Only selected packages" radio choice with count badge, search input,
 * 10-per-page selectable list with page select-all, bulk Remove, and an
 * "Add packages" searchable picker.
 */
export function AllowedPackagesPicker(props: {
	id: string
	placeholder?: string
	options: ReadonlyArray<ComboboxOption>
	selected: ReadonlyArray<string>
	unknownLabel: ReactNode
	emptyText?: ReactNode
	allSelectedText: ReactNode
	noOptionsText?: ReactNode
	onOpenChoices?: () => void
	choicesStatus?: ReactNode
	/** Called with the full next allowed-package id list. */
	onChange: (next: Array<string>) => void
	/** Show the "Any package in this org" vs "Only selected packages" radios. */
	showScopeRadios?: boolean
	scopeLegend?: string
	defaultAccessLabel?: string
	onScopeChange?: (restricted: boolean) => void
	radioName?: string
	disabled?: boolean
	readOnly?: boolean
	pageSize?: number
}) {
	const showScopeRadios = props.showScopeRadios ?? true
	const pageSize = props.pageSize ?? DEFAULT_ALLOWED_PACKAGES_PAGE_SIZE
	const [onlySelectedMode, setOnlySelectedMode] = useState(
		() => props.selected.length > 0,
	)
	const [query, setQuery] = useState('')
	const [page, setPage] = useState(1)
	const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set())
	const [pickerOpen, setPickerOpen] = useState(false)

	const restricted =
		!showScopeRadios || onlySelectedMode || props.selected.length > 0

	const byId = useMemo(
		() => new Map(props.options.map((option) => [option.id, option])),
		[props.options],
	)
	const selectedSet = useMemo(() => new Set(props.selected), [props.selected])
	const available = useMemo(
		() => props.options.filter((option) => !selectedSet.has(option.id)),
		[props.options, selectedSet],
	)

	const activeChecked = useMemo(
		() => pruneCheckedIds(checkedIds, props.selected),
		[checkedIds, props.selected],
	)

	const filtered = useMemo(
		() => filterAllowedPackages(props.selected, byId, query),
		[props.selected, byId, query],
	)
	const paged = useMemo(
		() => paginateAllowedPackages(filtered, page, pageSize),
		[filtered, page, pageSize],
	)
	const selectAllState = getPageSelectAllState(paged.items, activeChecked)
	const radioGroupName = props.radioName ?? `${props.id}-scope`

	function handleSelectAny() {
		setOnlySelectedMode(false)
		setPickerOpen(false)
		setQuery('')
		setPage(1)
		setCheckedIds(new Set())
		props.onScopeChange?.(false)
		if (props.selected.length > 0 || props.onScopeChange) props.onChange([])
	}

	function handleSelectRestricted() {
		setOnlySelectedMode(true)
		props.onScopeChange?.(true)
	}

	function handleAdd(packageId: string) {
		const next = addAllowedPackageId(props.selected, packageId)
		if (next.length !== props.selected.length) {
			setPage(1)
			props.onChange(next)
		}
	}

	function handleBulkRemove() {
		if (activeChecked.size === 0) return
		const next = removeSelectedPackages(props.selected, activeChecked)
		setCheckedIds(new Set())
		props.onChange(next)
	}

	const listContent = (
		<Stack gap="sm">
			<Inline gap="sm" align="center" justify="between">
				<div css={{ flex: '1 1 14rem', minWidth: 0 }}>
					<Input
						type="search"
						size="sm"
						aria-label="Search allowed packages"
						placeholder="Search allowed packages"
						value={query}
						disabled={props.disabled}
						onChange={(event) => {
							setQuery(event.currentTarget.value)
							setPage(1)
						}}
					/>
				</div>
				{!props.readOnly ? (
					<Inline gap="sm" align="center">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={
								props.disabled ||
								(!props.onOpenChoices && available.length === 0)
							}
							aria-expanded={pickerOpen}
							data-testid={`${props.id}-add-button`}
							onClick={() => {
								if (!pickerOpen) props.onOpenChoices?.()
								setPickerOpen(!pickerOpen)
							}}
						>
							Add packages
						</Button>
						<Button
							type="button"
							variant="danger"
							size="sm"
							disabled={props.disabled || activeChecked.size === 0}
							data-testid={`${props.id}-bulk-remove`}
							onClick={handleBulkRemove}
						>
							{activeChecked.size > 0
								? `Remove (${activeChecked.size})`
								: 'Remove'}
						</Button>
					</Inline>
				) : null}
			</Inline>

			{!props.readOnly && pickerOpen ? (
				<div css={pickerBoxCss} data-testid={`${props.id}-picker-panel`}>
					{props.choicesStatus ? (
						<p css={mutedCss} role="status">
							{props.choicesStatus}
						</p>
					) : available.length > 0 ? (
						<Combobox
							key={`${props.id}:${props.selected.length}`}
							id={props.id}
							label="Add allowed package"
							placeholder={props.placeholder ?? 'Search packages to add'}
							value=""
							options={available}
							disabled={props.disabled}
							onChange={(packageId) => {
								if (packageId) handleAdd(packageId)
							}}
						/>
					) : props.options.length > 0 ? (
						<p css={mutedCss}>{props.allSelectedText}</p>
					) : props.noOptionsText ? (
						<p css={mutedCss}>{props.noOptionsText}</p>
					) : null}
					<div>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => setPickerOpen(false)}
						>
							Done
						</Button>
					</div>
				</div>
			) : null}

			{!props.readOnly &&
			!pickerOpen &&
			props.options.length === 0 &&
			props.noOptionsText ? (
				<p css={mutedCss}>{props.noOptionsText}</p>
			) : null}

			{props.selected.length > 0 ? (
				<div css={listFrameCss}>
					<div css={listHeaderCss}>
						{!props.readOnly ? (
							<Checkbox
								aria-label="Select all packages on this page"
								checked={selectAllState}
								disabled={props.disabled || paged.items.length === 0}
								onChange={() =>
									setCheckedIds(togglePageSelection(paged.items, activeChecked))
								}
							/>
						) : (
							<span />
						)}
						<span css={listHeaderLabelCss}>Package</span>
					</div>
					{paged.items.length > 0 ? (
						<ul aria-label="Allowed packages" css={listCss}>
							{paged.items.map((packageId) => {
								const option = byId.get(packageId)
								const label = option?.label ?? packageId
								const isChecked = activeChecked.has(packageId)
								return (
									<li key={packageId} css={rowCss}>
										{!props.readOnly ? (
											<Checkbox
												aria-label={`Select package ${label}`}
												checked={isChecked}
												disabled={props.disabled}
												onChange={() =>
													setCheckedIds(
														toggleRowSelection(packageId, activeChecked),
													)
												}
											/>
										) : (
											<span />
										)}
										<span css={rowIdentityCss}>
											<strong>
												{option ? option.label : props.unknownLabel}
											</strong>
											<code>{packageId}</code>
										</span>
									</li>
								)
							})}
						</ul>
					) : (
						<p css={emptyBoxCss}>No allowed packages match "{query.trim()}".</p>
					)}
				</div>
			) : props.emptyText ? (
				<p css={mutedCss}>{props.emptyText}</p>
			) : null}

			{props.selected.length > 0 ? (
				<Inline justify="between" align="center" gap="sm">
					<span css={mutedCss} data-testid={`${props.id}-showing`}>
						Showing {paged.showingCount} of {paged.total}
					</span>
					<Inline gap="sm" align="center">
						<span css={mutedCss} data-testid={`${props.id}-page`}>
							Page {paged.page} of {paged.totalPages}
						</span>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={props.disabled || paged.page <= 1}
							onClick={() => setPage(paged.page - 1)}
						>
							Previous
						</Button>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={props.disabled || paged.page >= paged.totalPages}
							onClick={() => setPage(paged.page + 1)}
						>
							Next
						</Button>
					</Inline>
				</Inline>
			) : null}
		</Stack>
	)

	if (!showScopeRadios) {
		return listContent
	}

	return (
		<Stack gap="sm">
			<fieldset css={fieldsetCss}>
				{props.scopeLegend ? (
					<legend css={fieldLabelCss}>{props.scopeLegend}</legend>
				) : null}
				<label css={radioRowCss}>
					<Radio
						name={radioGroupName}
						checked={!restricted}
						disabled={props.disabled}
						onChange={handleSelectAny}
					/>
					<span>{props.defaultAccessLabel ?? 'Any package in this org'}</span>
				</label>
				<label css={radioRowCss}>
					<Radio
						name={radioGroupName}
						checked={restricted}
						disabled={props.disabled}
						onChange={handleSelectRestricted}
					/>
					<span>Only selected packages</span>
					<Badge tone="neutral" data-testid={`${props.id}-count-badge`}>
						{props.selected.length}
					</Badge>
				</label>
			</fieldset>
			{restricted ? listContent : null}
		</Stack>
	)
}
