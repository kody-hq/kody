import { css } from '@tokenami/css'
import { useMemo, useState, type ReactNode } from 'react'
import { Badge } from './badge.tsx'
import { Button } from './button.tsx'
import { Checkbox, Radio } from './choice-controls.tsx'
import type { ComboboxOption } from './combobox.tsx'
import { Input } from './input.tsx'
import { Inline, Stack, stackCss } from './layout.tsx'
import {
	DEFAULT_ALLOWED_PACKAGES_PAGE_SIZE,
	buildPickerPackageIds,
	filterAllowedPackages,
	getPageSelectAllState,
	paginateAllowedPackages,
	toggleAllowedPackage,
	toggleAllowedPackagePage,
} from './allowed-packages-state.ts'
import { fieldLabelCss } from '#universal/styles/style-primitives.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'

const fieldsetProps = css(stackCss('sm'), {
	'--border': 'none',
	'--margin': 0,
	'--padding': 0,
	'--min-width': '0',
})

const [radioRowClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding-block': 'var(--space_xs)',
	'--cursor': 'pointer',
	'--min-width': '0',
})()

const listFrameProps = css(stackCss('xs'), {
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.md,
	'--background-color': colors.surface,
	'--overflow': 'hidden',
	'--min-width': '0',
})

const [listHeaderClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'auto minmax(0, 1fr)',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-bottom': '1px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
})()

const [listHeaderLabelClass] = css.compose({
	'--font-size': 'var(--size_xs)',
	'--font-weight': 'var(--weight_semibold)',
	'--letter-spacing': '0.06em',
	'--text-transform': 'uppercase',
	'--color': 'var(--color_text-muted)',
})()

const [listClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
})()

const [rowClass] = css.compose({
	'--border-bottom': '1px solid var(--color_border-subtle)',
	'--min-width': '0',
	'--last-child_border-bottom': 'none',
})()

const rowInnerCss = {
	'--display': 'grid',
	'--grid-template-columns': 'auto minmax(0, 1fr)',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--min-width': '0',
}

const rowLabelCss = css(rowInnerCss, { '--cursor': 'pointer' }).style

const [rowIdentityClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--{&_strong}_color': 'var(--color_text)',
	'--{&_strong}_font-size': 'var(--size_sm)',
	'--{&_strong}_overflow-wrap': 'anywhere',
	'--{&_code}_color': 'var(--color_text-muted)',
	'--{&_code}_font-size': 'var(--size_xs)',
	'--{&_code}_overflow-wrap': 'anywhere',
})()

const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const [emptyBoxClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_md)',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

/**
 * Credential package access control: optional "Any package in this org" vs
 * "Only selected packages" radio choice with count badge, single search input,
 * and a 10-per-page searchable checkbox list with page select-all.
 */
export function AllowedPackagesPicker(props: {
	id: string
	placeholder?: string
	options: ReadonlyArray<ComboboxOption>
	selected: ReadonlyArray<string>
	unknownLabel: ReactNode
	emptyText?: ReactNode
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
	const searchPlaceholder = props.placeholder ?? 'Search packages'
	const [onlySelectedMode, setOnlySelectedMode] = useState(
		() => props.selected.length > 0,
	)
	const [query, setQuery] = useState('')
	const [page, setPage] = useState(1)

	const restricted =
		!showScopeRadios || onlySelectedMode || props.selected.length > 0

	const byId = useMemo(
		() => new Map(props.options.map((option) => [option.id, option])),
		[props.options],
	)
	const selectedSet = useMemo(() => new Set(props.selected), [props.selected])
	const allIds = useMemo(
		() =>
			props.readOnly
				? Array.from(new Set(props.selected))
				: buildPickerPackageIds(props.options, props.selected),
		[props.options, props.readOnly, props.selected],
	)

	const filtered = useMemo(
		() => filterAllowedPackages(allIds, byId, query),
		[allIds, byId, query],
	)
	const paged = useMemo(
		() => paginateAllowedPackages(filtered, page, pageSize),
		[filtered, page, pageSize],
	)
	const selectAllState = getPageSelectAllState(paged.items, selectedSet)
	const radioGroupName = props.radioName ?? `${props.id}-scope`

	function handleSelectAny() {
		setOnlySelectedMode(false)
		setQuery('')
		setPage(1)
		props.onScopeChange?.(false)
		if (props.selected.length > 0 || props.onScopeChange) props.onChange([])
	}

	function handleSelectRestricted() {
		setOnlySelectedMode(true)
		if (!props.readOnly) props.onOpenChoices?.()
		props.onScopeChange?.(true)
	}

	const hasItems = allIds.length > 0

	const listContent = (
		<Stack gap="sm">
			{!props.readOnly && props.choicesStatus ? (
				<div className={mutedClass} role="status">
					{props.choicesStatus}
				</div>
			) : null}

			{hasItems ? (
				<>
					<div {...css({ '--min-width': '0' })}>
						<Input
							type="search"
							size="sm"
							aria-label={searchPlaceholder}
							placeholder={searchPlaceholder}
							value={query}
							disabled={props.disabled}
							onKeyDown={(event) => {
								if (event.key === 'Enter') event.preventDefault()
							}}
							onChange={(event) => {
								setQuery(event.currentTarget.value)
								setPage(1)
							}}
						/>
					</div>

					{!props.readOnly &&
					props.selected.length === 0 &&
					!props.choicesStatus &&
					props.emptyText ? (
						<p className={mutedClass}>{props.emptyText}</p>
					) : null}

					<div {...listFrameProps}>
						<div className={listHeaderClass}>
							{!props.readOnly ? (
								<Checkbox
									aria-label="Select all packages on this page"
									checked={selectAllState}
									disabled={props.disabled || paged.items.length === 0}
									onChange={() =>
										props.onChange(
											toggleAllowedPackagePage(props.selected, paged.items),
										)
									}
								/>
							) : (
								<span />
							)}
							<span className={listHeaderLabelClass}>Package</span>
						</div>
						{paged.items.length > 0 ? (
							<ul aria-label="Allowed packages" className={listClass}>
								{paged.items.map((packageId) => {
									const option = byId.get(packageId)
									const label = option?.label ?? packageId
									const isSelected = selectedSet.has(packageId)
									return (
										<li key={packageId} className={rowClass}>
											{!props.readOnly ? (
												<label
													{...css(
														rowLabelCss,
														props.disabled && { '--cursor': 'not-allowed' },
													)}
												>
													<Checkbox
														aria-label={`Select package ${label}`}
														checked={isSelected}
														disabled={props.disabled}
														onChange={() =>
															props.onChange(
																toggleAllowedPackage(props.selected, packageId),
															)
														}
													/>
													<span className={rowIdentityClass}>
														<strong>
															{option ? option.label : props.unknownLabel}
														</strong>
														<code>{packageId}</code>
													</span>
												</label>
											) : (
												<div {...css(rowInnerCss)}>
													<span />
													<span className={rowIdentityClass}>
														<strong>
															{option ? option.label : props.unknownLabel}
														</strong>
														<code>{packageId}</code>
													</span>
												</div>
											)}
										</li>
									)
								})}
							</ul>
						) : (
							<p className={emptyBoxClass}>
								No packages match "{query.trim()}".
							</p>
						)}
					</div>

					<Inline justify="between" align="center" gap="sm">
						<span className={mutedClass} data-testid={`${props.id}-showing`}>
							Showing {paged.showingCount} of {paged.total}
						</span>
						<Inline gap="sm" align="center">
							<span className={mutedClass} data-testid={`${props.id}-page`}>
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
				</>
			) : !props.readOnly && !props.choicesStatus && props.noOptionsText ? (
				<p className={mutedClass}>{props.noOptionsText}</p>
			) : props.readOnly && props.emptyText ? (
				<p className={mutedClass}>{props.emptyText}</p>
			) : null}
		</Stack>
	)

	if (!showScopeRadios) {
		return listContent
	}

	return (
		<Stack gap="sm">
			<fieldset {...fieldsetProps}>
				{props.scopeLegend ? (
					<legend {...css(fieldLabelCss)}>{props.scopeLegend}</legend>
				) : null}
				<label className={radioRowClass}>
					<Radio
						name={radioGroupName}
						checked={!restricted}
						disabled={props.disabled}
						onChange={handleSelectAny}
					/>
					<span>{props.defaultAccessLabel ?? 'Any package in this org'}</span>
				</label>
				<label className={radioRowClass}>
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
