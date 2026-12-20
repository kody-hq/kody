import { css } from '@tokenami/css'
import { Checkbox } from '../components/choice-controls.tsx'
import { Button, getButtonCss } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import { useId, useState } from 'react'

import { spacing, colors } from '#universal/styles/tokens.ts'
import {
	workbookConditionalKinds,
	workbookDatePeriods,
	parseWorkbookFilterDate,
	resolveWorkbookAddress,
	validWorkbookScaleBounds,
	type WorkbookConditionalFormat,
	type WorkbookConditionalKind,
	type WorkbookConditionalRulePlacement,
} from '#universal/workspace-workbook.ts'
import { Combobox } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { WorkbookColorMenu } from './workbook-color-menu.tsx'

export const conditionalFormatColors = {
	green: colors.primary,
	amber: colors.warning,
	red: colors.danger,
}

export function workbookScaleFill(color: string, background: string) {
	return `color-mix(in srgb, ${color} 32%, ${background})`
}

const conditions = Object.entries(workbookConditionalKinds)
	.filter(([kind]) => kind !== 'bandedRows')
	.map(([id, { label }]) => ({ id, label }))

const rulePlacements = [
	{ id: 'current', label: 'Keep position' },
	{ id: 'up', label: 'Move up' },
	{ id: 'down', label: 'Move down' },
	{ id: 'top', label: 'Move to top' },
	{ id: 'bottom', label: 'Move to bottom' },
]

export function WorkbookConditionalFormatDialog(props: {
	address: string
	sheet: Parameters<typeof resolveWorkbookAddress>[0]
	rule: WorkbookConditionalFormat
	editing: boolean
	canReorder: boolean
	onSave: (
		rule: WorkbookConditionalFormat,
		placement: WorkbookConditionalRulePlacement,
	) => void
	onClose: () => void
	onRemove: () => void
}) {
	const [rule, setRule] = useState(props.rule)
	const [placement, setPlacement] =
		useState<WorkbookConditionalRulePlacement>('current')
	const [address, setAddress] = useState(props.address)
	const range = resolveWorkbookAddress(props.sheet, address)
	const id = useId()
	if (rule.kind === 'bandedRows' && rule.bandColors) {
		const bandColors = rule.bandColors
		return (
			<ModalDialog
				label="Alternating colors"
				onClose={props.onClose}
				width={420}
			>
				<form
					{...css({
						'--display': 'grid',
						'--gap': `calc(${spacing.xs} * 12 / 4)`,
					})}
					onSubmit={(event) => {
						event.preventDefault()
						if (range) props.onSave({ ...rule, ...range.bounds }, 'current')
					}}
				>
					<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>
						Alternating colors
					</h2>
					<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						Apply to range
						<Input
							value={address}
							aria-invalid={Boolean(address && !range)}
							onChange={(event) => setAddress(event.currentTarget.value)}
						/>
					</label>
					{(
						[
							['header', 'Header'],
							['first', 'First row color'],
							['second', 'Second row color'],
							['footer', 'Footer'],
						] as const
					).map(([key, label]) => (
						<div
							key={key}
							role="group"
							aria-label={label}
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--justify-content': 'space-between',
							})}
						>
							<span>{label}</span>
							<WorkbookColorMenu
								kind="fill"
								value={bandColors[key]}
								buttonCss={getButtonCss({ variant: 'ghost', size: 'sm' })}
								onChange={(color) =>
									setRule({
										...rule,
										bandColors: {
											...bandColors,
											[key]:
												color ??
												(key === 'first' || key === 'second'
													? props.rule.bandColors?.[key]
													: undefined),
										},
									})
								}
							/>
						</div>
					))}
					<div
						{...css({
							'--display': 'flex',
							'--justify-content': 'flex-end',
							'--gap': spacing.sm,
						})}
					>
						{props.editing && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={props.onRemove}
							>
								Remove alternating colors
							</Button>
						)}
						<Button type="submit" variant="primary" size="sm" disabled={!range}>
							Apply
						</Button>
					</div>
				</form>
			</ModalDialog>
		)
	}

	const { operand } = workbookConditionalKinds[rule.kind]
	const value = rule.value.trim()
	const upper = rule.upper?.trim()
	const scale = operand === 'scale'
	const midpoint = rule.midpointColor ? rule.midpoint?.trim() : undefined
	const hasMaximum = scale || operand === 'range'
	const validCondition = scale
		? validWorkbookScaleBounds(value, upper, midpoint, rule.scaleTypes)
		: operand === 'formula'
			? value.startsWith('=') && Boolean(value.slice(1).trim())
			: operand === 'datePeriod'
				? Object.hasOwn(workbookDatePeriods, value)
				: operand === 'none' ||
					(Boolean(value) &&
						(operand === 'text' ||
							(operand === 'date'
								? parseWorkbookFilterDate(value) !== undefined
								: Number.isFinite(Number(value)))) &&
						(operand !== 'range' ||
							Boolean(
								upper &&
								Number.isFinite(Number(upper)) &&
								Number(value) <= Number(upper),
							)))
	const valid =
		validCondition &&
		(scale ||
			!rule.hideFill ||
			rule.bold ||
			rule.italic ||
			rule.underline ||
			rule.strikethrough ||
			rule.textColor)
	function scaleType(key: 'minimum' | 'midpoint' | 'maximum', label: string) {
		return (
			<Combobox
				id={id + '-' + key}
				label={label + ' type'}
				selectOnly
				options={[
					{ id: 'number', label: 'Number or automatic' },
					{ id: 'percent', label: 'Percent' },
					{ id: 'percentile', label: 'Percentile' },
				]}
				value={rule.scaleTypes?.[key] ?? 'number'}
				onChange={(type) =>
					setRule((current) => ({
						...current,
						scaleTypes: {
							...current.scaleTypes,
							[key]:
								type === 'percent' || type === 'percentile' ? type : undefined,
						},
					}))
				}
			/>
		)
	}

	const title = `Conditional formatting · ${props.address}`
	return (
		<ModalDialog label={title} onClose={props.onClose} width={440}>
			<form
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
				onSubmit={(event) => {
					event.preventDefault()
					if (valid && range)
						props.onSave(
							{
								...rule,
								...range.bounds,
								value: operand === 'none' ? '' : value,
								upper: hasMaximum ? upper : undefined,
								hideFill: scale ? undefined : rule.hideFill,
								textColor: scale ? undefined : rule.textColor,
								bold: scale ? undefined : rule.bold,
								italic: scale ? undefined : rule.italic,
								underline: scale ? undefined : rule.underline,
								strikethrough: scale ? undefined : rule.strikethrough,
								upperColor: scale ? (rule.upperColor ?? 'green') : undefined,
								midpoint: scale ? midpoint : undefined,
								midpointColor: scale ? rule.midpointColor : undefined,
								scaleTypes: scale ? rule.scaleTypes : undefined,
							},
							placement,
						)
				}}
			>
				<h2 {...css({ '--font-size': '1rem', '--margin': 0 })}>{title}</h2>
				<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
					Apply to range
					<Input
						value={address}
						placeholder="A1:B10"
						aria-invalid={Boolean(address && !range)}
						onChange={(event) => setAddress(event.currentTarget.value)}
					/>
				</label>
				<Combobox
					id={id}
					label="Condition"
					selectOnly
					options={conditions}
					value={rule.kind}
					onChange={(kind) => {
						if (Object.hasOwn(workbookConditionalKinds, kind))
							setRule({
								...rule,
								kind: kind as WorkbookConditionalKind,
								...(kind === 'datePeriod' && rule.kind !== kind
									? { value: 'today' }
									: {}),
								...(kind === 'scale' && rule.kind !== 'scale'
									? { value: '', upper: '', color: 'red', upperColor: 'green' }
									: {}),
							})
					}}
				/>
				{props.editing && props.canReorder && (
					<Combobox
						id={id + '-priority'}
						label="Rule priority"
						selectOnly
						options={rulePlacements}
						value={placement}
						onChange={(next) => {
							if (
								next === 'current' ||
								next === 'top' ||
								next === 'bottom' ||
								next === 'up' ||
								next === 'down'
							)
								setPlacement(next)
						}}
					/>
				)}
				{scale && (
					<div
						role="img"
						aria-label="Color scale preview"
						{...css({
							'--height': '20px',
							'--border-radius': '4px',
							'--border': `1px solid ${colors.border}`,
							'--background-image': `linear-gradient(90deg in srgb, ${[
								rule.color,
								rule.midpointColor,
								rule.upperColor ?? 'green',
							]
								.filter((color) => color !== undefined)
								.map((color) =>
									workbookScaleFill(
										conditionalFormatColors[
											color as keyof typeof conditionalFormatColors
										] ?? color,
										colors.background,
									),
								)
								.join(', ')})`,
						})}
					/>
				)}
				{scale && scaleType('minimum', 'Minimum')}
				{operand === 'datePeriod' && (
					<Combobox
						id={id + '-period'}
						label="Date period"
						selectOnly
						options={Object.entries(workbookDatePeriods).map(
							([id, period]) => ({ id, label: period.label }),
						)}
						value={rule.value}
						onChange={(value) => setRule({ ...rule, value })}
					/>
				)}
				{operand !== 'none' && operand !== 'datePeriod' && (
					<Input
						aria-label={
							operand === 'formula'
								? 'Formula'
								: hasMaximum
									? 'Minimum value'
									: 'Condition value'
						}
						type={operand === 'date' ? 'date' : 'text'}
						placeholder={
							operand === 'formula'
								? '=$A2>5'
								: operand === 'text'
									? 'Text to match'
									: scale
										? rule.scaleTypes?.minimum
											? '0 to 100'
											: 'Automatic minimum'
										: operand === 'range'
											? 'Minimum'
											: 'Number'
						}
						value={rule.value}
						maxLength={250}
						onChange={(event) =>
							setRule({ ...rule, value: event.currentTarget.value })
						}
					/>
				)}
				{(rule.kind === 'contains' || rule.kind === 'notContains') && (
					<label
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.sm,
						})}
					>
						<Checkbox
							checked={Boolean(rule.wildcards)}
							onChange={(event) =>
								setRule({
									...rule,
									wildcards: event.currentTarget.checked ? true : undefined,
								})
							}
						/>
						Match wildcards (* and ?)
					</label>
				)}

				{scale && scaleType('maximum', 'Maximum')}
				{hasMaximum && (
					<Input
						aria-label="Maximum value"
						placeholder={
							rule.scaleTypes?.maximum
								? '0 to 100'
								: scale
									? 'Automatic maximum'
									: 'Maximum'
						}
						value={rule.upper ?? ''}
						maxLength={250}
						onChange={(event) =>
							setRule({ ...rule, upper: event.currentTarget.value })
						}
					/>
				)}
				{scale && (
					<label
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.sm,
						})}
					>
						<Checkbox
							{...css({ '--accent-color': colors.primary })}
							checked={Boolean(rule.midpointColor)}
							onChange={(event) =>
								setRule({
									...rule,
									scaleTypes: event.currentTarget.checked
										? rule.scaleTypes
										: { ...rule.scaleTypes, midpoint: undefined },
									midpointColor: event.currentTarget.checked
										? 'amber'
										: undefined,
								})
							}
						/>
						Use a midpoint
					</label>
				)}
				{scale && rule.midpointColor && scaleType('midpoint', 'Midpoint')}
				{scale && rule.midpointColor && (
					<Input
						aria-label="Midpoint value"
						placeholder={
							rule.scaleTypes?.midpoint ? '0 to 100' : 'Automatic midpoint'
						}
						value={rule.midpoint ?? ''}
						maxLength={250}
						onChange={(event) =>
							setRule({ ...rule, midpoint: event.currentTarget.value })
						}
					/>
				)}
				{!scale && (
					<fieldset
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
							'--border': '0',
							'--padding': 0,
							'--margin': 0,
						})}
					>
						<legend>Style</legend>
						{(
							[
								{ field: 'hideFill', label: 'Fill', checked: !rule.hideFill },
								{ field: 'bold', label: 'Bold', checked: Boolean(rule.bold) },
								{
									field: 'italic',
									label: 'Italic',
									checked: Boolean(rule.italic),
								},
								{
									field: 'underline',
									label: 'Underline',
									checked: Boolean(rule.underline),
								},
								{
									field: 'strikethrough',
									label: 'Strikethrough',
									checked: Boolean(rule.strikethrough),
								},
							] as const
						).map(({ field, label, checked }) => (
							<label
								key={field}
								{...css({
									'--display': 'flex',
									'--align-items': 'center',
									'--gap': spacing.xs,
								})}
							>
								<Checkbox
									{...css({ '--accent-color': colors.primary })}
									checked={checked}
									onChange={(event) =>
										setRule({
											...rule,
											[field]: (
												field === 'hideFill'
													? !event.currentTarget.checked
													: event.currentTarget.checked
											)
												? true
												: undefined,
										})
									}
								/>
								{label}
							</label>
						))}
						<WorkbookColorMenu
							kind="text"
							value={rule.textColor}
							buttonCss={getButtonCss({ variant: 'ghost', size: 'sm' })}
							onChange={(textColor) =>
								setRule({ ...rule, textColor: textColor ?? undefined })
							}
						/>
					</fieldset>
				)}
				{(scale || !rule.hideFill) && (
					<RuleColor
						label={scale ? 'Minimum color' : 'Highlight color'}
						current={rule.color}
						onChange={(color) => setRule({ ...rule, color })}
					/>
				)}
				{scale && rule.midpointColor && (
					<RuleColor
						label="Midpoint color"
						current={rule.midpointColor}
						onChange={(midpointColor) => setRule({ ...rule, midpointColor })}
					/>
				)}
				{scale && (
					<RuleColor
						label="Maximum color"
						current={rule.upperColor ?? 'green'}
						onChange={(upperColor) => setRule({ ...rule, upperColor })}
					/>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--justify-content': 'flex-end',
						'--flex-wrap': 'wrap',
						'--gap': spacing.xs,
					})}
				>
					{props.editing && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={props.onRemove}
						>
							Remove rule
						</Button>
					)}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={props.onClose}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						variant="primary"
						size="sm"
						disabled={!valid || !range}
					>
						Save rule
					</Button>
				</div>
			</form>
		</ModalDialog>
	)
}

function RuleColor({
	label,
	current,
	onChange,
}: {
	label: string
	current: WorkbookConditionalFormat['color']
	onChange: (color: WorkbookConditionalFormat['color']) => void
}) {
	return (
		<div
			role="group"
			aria-label={label}
			{...css({
				'--display': 'flex',
				'--align-items': 'center',
				'--gap': spacing.xs,
			})}
		>
			{label !== 'Highlight color' && (
				<span
					aria-hidden="true"
					{...css({ '--min-width': '104px', '--font-size': '0.8125rem' })}
				>
					{label}
				</span>
			)}
			{(['green', 'amber', 'red'] as const).map((color) => (
				<Button
					variant="ghost"
					key={color}
					type="button"
					aria-label={color}
					aria-pressed={current === color}
					{...css({
						'--background':
							current === color ? colors.primarySoftest : undefined,
					})}
					onClick={() => onChange(color)}
				>
					<span
						aria-hidden="true"
						{...css({
							'--background': conditionalFormatColors[color],
							'--width': '14px',
							'--height': '14px',
							'--border-radius': '4px',
						})}
					/>
				</Button>
			))}
			<WorkbookColorMenu
				kind="fill"
				label={label + ' palette'}
				value={current.startsWith('#') ? current : undefined}
				buttonCss={getButtonCss({ variant: 'ghost', size: 'sm' })}
				onChange={(value) => onChange(value ?? 'green')}
			/>
		</div>
	)
}
