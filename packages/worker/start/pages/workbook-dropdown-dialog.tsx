import { css } from '@tokenami/css'
import { Button, getButtonCss } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Input, Textarea } from '../components/input.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { useState } from 'react'

import {
	workbookDropdownSchema,
	workbookValidationNeedsUpper,
	workbookValidationOperators,
	workbookTextValidationNeedsValue,
	workbookTextValidationOperators,
	type WorkbookTextValidationOperator,
	type WorkbookValidationOperator,
	parseWorkbookFilterDate,
	workbookDateEpoch,
	workbookMillisecondsPerDay,
	type WorkbookDropdown,
} from '#universal/workspace-workbook.ts'
import { Combobox } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { WorkbookColorMenu } from './workbook-color-menu.tsx'

export function WorkbookDropdownDialog(props: {
	address: string
	rule: WorkbookDropdown
	sourceAddress?: string
	resolveSource: (value: string) => WorkbookDropdown['source']
	readSourceOptions: (
		source: NonNullable<WorkbookDropdown['source']>,
	) => Array<string>
	editing: boolean
	onSave: (rule: WorkbookDropdown) => void
	onClose: () => void
	onRemove: () => void
}) {
	const [text, setText] = useState(props.rule.options.join('\n'))
	const [allowInvalid, setAllowInvalid] = useState(
		Boolean(props.rule.allowInvalid),
	)
	const [mode, setMode] = useState(
		props.rule.validation &&
			'wholeNumbers' in props.rule.validation &&
			props.rule.validation.wholeNumbers
			? 'whole'
			: (props.rule.validation?.kind ?? (props.rule.source ? 'range' : 'list')),
	)
	const initialBounds =
		props.rule.validation?.kind === 'number' ||
		props.rule.validation?.kind === 'date' ||
		props.rule.validation?.kind === 'textLength'
			? props.rule.validation
			: undefined
	const initialText =
		props.rule.validation?.kind === 'text' ? props.rule.validation : undefined
	const [textOperator, setTextOperator] =
		useState<WorkbookTextValidationOperator>(
			initialText?.operator ?? 'contains',
		)
	const [validationText, setValidationText] = useState(initialText?.value ?? '')
	const textMode = mode === 'text'
	const needsTextValue = workbookTextValidationNeedsValue(textOperator)
	const boundsValue = (value: number | undefined) =>
		value === undefined || !props.editing
			? ''
			: props.rule.validation?.kind === 'date'
				? new Date(workbookDateEpoch + value * workbookMillisecondsPerDay)
						.toISOString()
						.slice(0, 10)
				: String(value)
	const [minimum, setMinimum] = useState(boundsValue(initialBounds?.minimum))
	const [maximum, setMaximum] = useState(boundsValue(initialBounds?.maximum))
	const boundsMode =
		mode === 'number' ||
		mode === 'whole' ||
		mode === 'date' ||
		mode === 'textLength'
	const validationMode = boundsMode || textMode || mode === 'validDate'
	const [operator, setOperator] = useState<WorkbookValidationOperator>(
		initialBounds?.operator ?? 'between',
	)
	const needsUpper = workbookValidationNeedsUpper(operator)
	const readBound = (value: string) =>
		mode === 'date'
			? parseWorkbookFilterDate(value)
			: value.trim()
				? Number(value)
				: undefined
	const [displayStyle, setDisplayStyle] = useState(
		props.rule.displayStyle ?? 'arrow',
	)
	const [source, setSource] = useState(props.sourceAddress ?? '')
	const options = [
		...new Set(
			text
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean),
		),
	]
	const [colorOption, setColorOption] = useState('')
	const [optionColors, setOptionColors] = useState(
		props.rule.optionColors ?? [],
	)
	const range =
		mode === 'range' ? props.resolveSource(source.trim()) : undefined
	const colorChoices = range
		? props.readSourceOptions(range)
		: mode === 'list'
			? options
			: []
	const activeColorOption = colorChoices.includes(colorOption)
		? colorOption
		: colorChoices[0]
	const rule = workbookDropdownSchema.safeParse({
		...props.rule,
		options: mode === 'list' ? options : [],
		validation: boundsMode
			? {
					kind: mode === 'whole' ? 'number' : mode,
					wholeNumbers: mode === 'whole' ? true : undefined,
					operator: operator === 'between' ? undefined : operator,
					minimum: readBound(minimum),
					maximum: needsUpper ? readBound(maximum) : undefined,
				}
			: textMode
				? {
						kind: 'text',
						operator: textOperator,
						value: needsTextValue ? validationText : undefined,
					}
				: mode === 'validDate'
					? { kind: 'validDate' }
					: undefined,
		source: range,
		optionColors:
			!validationMode && optionColors.length ? optionColors : undefined,
		allowInvalid: allowInvalid ? true : undefined,
		displayStyle: validationMode ? undefined : displayStyle,
	})
	const title = `${validationMode ? 'Data validation' : 'Dropdown'} · ${props.address}`
	return (
		<ModalDialog label={title} onClose={props.onClose} width={440}>
			<form
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
				onSubmit={(event) => {
					event.preventDefault()
					if (rule.success) props.onSave(rule.data)
				}}
			>
				<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>{title}</h2>
				<Combobox
					id={title + '-source'}
					label={validationMode ? 'Criteria' : 'Options source'}
					selectOnly
					options={[
						{ id: 'list', label: 'Entered options' },
						{ id: 'range', label: 'Dropdown from a range' },
						{ id: 'number', label: 'Number' },
						{ id: 'whole', label: 'Whole number' },
						{ id: 'date', label: 'Date comparison' },
						{ id: 'validDate', label: 'Valid date' },
						{ id: 'text', label: 'Text' },
						{ id: 'textLength', label: 'Text length' },
					]}
					value={mode}
					onChange={setMode}
				/>
				{boundsMode ? (
					<>
						<Combobox
							id={title + '-comparison'}
							label="Comparison"
							selectOnly
							options={Object.entries(workbookValidationOperators).map(
								([id, labels]) => ({
									id,
									label: labels[mode === 'date' ? 'date' : 'number'],
								}),
							)}
							value={operator}
							onChange={(value) => {
								if (Object.hasOwn(workbookValidationOperators, value))
									setOperator(value as WorkbookValidationOperator)
							}}
						/>
						<div
							{...css({
								'--display': 'grid',
								'--grid-template-columns': needsUpper ? '1fr 1fr' : '1fr',
								'--gap': spacing.sm,
							})}
						>
							{(
								[
									[
										needsUpper
											? mode === 'date'
												? 'Start date'
												: 'Minimum'
											: mode === 'date'
												? 'Date'
												: 'Value',
										minimum,
										setMinimum,
									],
									...(needsUpper
										? [
												[
													mode === 'date' ? 'End date' : 'Maximum',
													maximum,
													setMaximum,
												] as const,
											]
										: []),
								] as const
							).map(([label, value, setValue]) => (
								<label
									key={label}
									{...css({
										'--display': 'grid',
										'--gap': `calc(${spacing.xs} * 6 / 4)`,
									})}
								>
									{label}
									<Input
										type={mode === 'date' ? 'date' : 'number'}
										step={
											mode === 'textLength'
												? 1
												: mode === 'date'
													? undefined
													: 'any'
										}
										min={mode === 'textLength' ? 0 : undefined}
										value={value}
										onChange={(event) => setValue(event.currentTarget.value)}
									/>
								</label>
							))}
						</div>
					</>
				) : textMode ? (
					<>
						<Combobox
							id={title + '-text-comparison'}
							label="Comparison"
							selectOnly
							options={Object.entries(workbookTextValidationOperators).map(
								([id, label]) => ({ id, label }),
							)}
							value={textOperator}
							onChange={(value) => {
								if (Object.hasOwn(workbookTextValidationOperators, value))
									setTextOperator(value as WorkbookTextValidationOperator)
							}}
						/>
						{needsTextValue && (
							<label
								{...css({
									'--display': 'grid',
									'--gap': `calc(${spacing.xs} * 6 / 4)`,
								})}
							>
								Text to match
								<Input
									value={validationText}
									maxLength={250}
									onChange={(event) =>
										setValidationText(event.currentTarget.value)
									}
								/>
							</label>
						)}
					</>
				) : mode === 'validDate' ? null : mode === 'range' ? (
					<label
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 6 / 4)`,
						})}
					>
						Source range
						<Input
							placeholder="A1:A10 or a named range"
							value={source}
							onChange={(event) => setSource(event.currentTarget.value)}
						/>
					</label>
				) : (
					<label
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 6 / 4)`,
						})}
					>
						Options, one per line
						<Textarea
							{...css({ '--resize': 'vertical' })}
							rows={5}
							maxLength={3100}
							value={text}
							onChange={(event) => setText(event.currentTarget.value)}
						/>
					</label>
				)}
				{!validationMode && (
					<Combobox
						id={title + '-display-style'}
						label="Display style"
						selectOnly
						options={[
							{ id: 'arrow', label: 'Arrow' },
							{ id: 'chip', label: 'Chip' },
							{ id: 'plain', label: 'Plain text' },
						]}
						value={displayStyle}
						onChange={(value) => {
							if (value === 'arrow' || value === 'chip' || value === 'plain')
								setDisplayStyle(value)
						}}
					/>
				)}
				{activeColorOption && (
					<details>
						<summary {...css({ '--cursor': 'pointer' })}>Option colors</summary>
						<div
							{...css({
								'--display': 'grid',
								'--grid-template-columns': 'minmax(0, 1fr) auto',
								'--align-items': 'end',
								'--gap': spacing.sm,
								'--margin-top': spacing.sm,
							})}
						>
							<Combobox
								id={title + '-color-option'}
								label="Option"
								options={colorChoices.map((option) => ({
									id: option,
									label: option,
								}))}
								value={activeColorOption}
								onChange={setColorOption}
							/>
							<WorkbookColorMenu
								kind="fill"
								label="Option color"
								value={
									optionColors.find(
										({ option }) => option === activeColorOption,
									)?.color
								}
								buttonCss={getButtonCss({ variant: 'ghost', size: 'md' })}
								onChange={(color) =>
									setOptionColors((current) => {
										const next = current.filter(
											({ option }) => option !== activeColorOption,
										)
										return color && next.length < 100
											? [...next, { option: activeColorOption, color }]
											: next
									})
								}
							/>
						</div>
					</details>
				)}
				<label
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.sm,
					})}
				>
					<Checkbox
						checked={allowInvalid}
						onChange={(event) => setAllowInvalid(event.currentTarget.checked)}
					/>
					Warn instead of rejecting other values
				</label>
				<div
					{...css({
						'--display': 'flex',
						'--justify-content': 'flex-end',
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
							{validationMode ? 'Remove rule' : 'Remove dropdown'}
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
						disabled={!rule.success}
					>
						{validationMode ? 'Save rule' : 'Save dropdown'}
					</Button>
				</div>
			</form>
		</ModalDialog>
	)
}
