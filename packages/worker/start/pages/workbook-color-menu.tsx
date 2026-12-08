/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuRadioGroup,
	MenuRadioItem,
	MenuRadioItemIndicator,
	MenuSeparator,
	MenuTrigger,
} from '../components/menu.tsx'
import type { CSSObject } from '@emotion/react'
import { useState } from 'react'
import { workbookColorSchema } from '#universal/workspace-workbook.ts'
import { getFieldControlCss } from '#universal/styles/style-primitives.ts'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { spacing, colors } from '#universal/styles/tokens.ts'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	overlayItemCss,
	overlayPopupCss,
} from '../components/overlay-styles.ts'

const palette = [
	['White', '#ffffff'],
	['Light gray', '#e5e7eb'],
	['Black', '#171717'],
	['Pale red', '#fecaca'],
	['Red', '#b91c1c'],
	['Pale amber', '#fef3c7'],
	['Amber', '#92400e'],
	['Pale green', '#bbf7d0'],
	['Green', '#166534'],
	['Pale blue', '#bfdbfe'],
	['Blue', '#1d4ed8'],
	['Pale purple', '#e9d5ff'],
	['Purple', '#6b21a8'],
] as const

export function WorkbookColorMenu(props: {
	kind: 'text' | 'fill' | 'tab'
	label?: string
	value: string | undefined
	buttonCss: CSSObject
	onChange: (value: string | null) => void
}) {
	const label =
		props.label ??
		(props.kind === 'tab'
			? 'Tab color'
			: props.kind === 'text'
				? 'Text color'
				: 'Fill color')
	const dialogLabel =
		props.kind === 'tab'
			? 'Custom tab color'
			: props.kind === 'text'
				? 'Custom text color'
				: 'Custom fill color'
	const [custom, setCustom] = useState<string>()
	const [invalid, setInvalid] = useState(false)
	const fallback = props.kind === 'text' ? '#171717' : '#ffffff'
	const typed = custom?.trim() ?? ''
	const parsed = workbookColorSchema.safeParse(
		typed.startsWith('#') ? typed : '#' + typed,
	)
	const preview = parsed.success ? parsed.data : fallback
	return (
		<>
			<Menu modal={false}>
				<ControlTooltip
					trigger={
						<MenuTrigger aria-label={label} css={props.buttonCss}>
							{renderIcon(props.kind === 'text' ? 'text-color' : 'fill-color', {
								size: '16px',
							})}
						</MenuTrigger>
					}
				>
					{label}
				</ControlTooltip>
				<MenuContent
					scopeHotkeys
					align="start"
					sideOffset={4}
					side={props.kind === 'tab' ? 'top' : undefined}

					aria-label={label}
					css={{ ...overlayPopupCss, maxHeight: 340, overflowY: 'auto' }}
				>
					<MenuRadioGroup
						value={props.value ?? 'default'}
						onValueChange={(value) =>
							props.onChange(value === 'default' ? null : value)
						}
					>
						<MenuRadioItem closeOnClick value="default" css={overlayItemCss}>
							Default
							<MenuRadioItemIndicator>
								{renderIcon('check', { size: '14px' })}
							</MenuRadioItemIndicator>
						</MenuRadioItem>
						{palette.map(([name, value]) => (
							<MenuRadioItem
								key={value}
								closeOnClick
								value={value}
								css={overlayItemCss}
							>
								<span
									aria-hidden="true"
									css={{
										width: 14,
										height: 14,
										borderRadius: 3,
										border: `1px solid ${colors.border}`,
										background: value,
									}}
								/>
								{name}
								<MenuRadioItemIndicator>
									{renderIcon('check', { size: '14px' })}
								</MenuRadioItemIndicator>
							</MenuRadioItem>
						))}
					</MenuRadioGroup>
					<MenuSeparator />
					<MenuItem
						css={overlayItemCss}
						onClick={() => {
							setInvalid(false)
							setCustom(props.value || fallback)
						}}
					>
						Custom color
					</MenuItem>
				</MenuContent>
			</Menu>
			{custom !== undefined && (
				<ModalDialog
					label={dialogLabel}
					width={360}
					onClose={() => setCustom(undefined)}
				>
					<h2
						css={{
							margin: `0 0 calc(${spacing.xs} * 12 / 4)`,
							fontSize: '1rem',
						}}
					>
						{dialogLabel}
					</h2>
					<form
						onSubmit={(event) => {
							event.preventDefault()
							if (!parsed.success) {
								setInvalid(true)
								return
							}
							props.onChange(parsed.data)
							setCustom(undefined)
						}}
					>
						<div
							css={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}
						>
							<input
								type="color"
								aria-label="Choose color"
								value={preview}
								css={{
									width: 40,
									height: 36,
									padding: 2,
									background: colors.surface,
									border: `1px solid ${colors.border}`,
									borderRadius: 4,
									cursor: 'pointer',
								}}
								onChange={(event) => {
									setCustom(event.currentTarget.value)
									setInvalid(false)
								}}
							/>
							<Input
								type="text"
								aria-label="Hex color"
								aria-invalid={invalid || undefined}
								value={custom}
								placeholder="#336699"
								spellCheck={false}
								css={{ ...getFieldControlCss(), flex: 1, minWidth: 0 }}
								onChange={(event) => {
									setCustom(event.currentTarget.value)
									setInvalid(false)
								}}
							/>
						</div>
						{invalid && (
							<p role="alert">Enter a six-digit hex color, like #336699.</p>
						)}
						<div
							css={{
								display: 'flex',
								justifyContent: 'end',
								gap: spacing.sm,
								marginTop: `calc(${spacing.xs} * 12 / 4)`,
							}}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setCustom(undefined)}
							>
								Cancel
							</Button>
							<Button type="submit" variant="ghost" size="sm">
								Apply color
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
		</>
	)
}
