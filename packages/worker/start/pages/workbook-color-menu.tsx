/** @jsxImportSource @emotion/react */
import { Menu } from '@base-ui/react/menu'
import { ScopedMenuPopup } from '../components/scoped-menu-popup.tsx'
import type { CSSObject } from '@emotion/react'
import { useState } from 'react'
import { workbookColorSchema } from '#universal/workspace-workbook.ts'
import {
	getGhostButtonCss,
	inputCss,
} from '#universal/styles/style-primitives.ts'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { colors } from '#universal/styles/tokens.ts'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	overlayItemCss,
	overlayPopupCss,
	overlayPositionerCss,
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
			<Menu.Root modal={false}>
				<ControlTooltip
					trigger={
						<Menu.Trigger aria-label={label} css={props.buttonCss}>
							{renderIcon(props.kind === 'text' ? 'text-color' : 'fill-color', {
								size: '16px',
							})}
						</Menu.Trigger>
					}
				>
					{label}
				</ControlTooltip>
				<Menu.Portal>
					<Menu.Positioner
						align="start"
						sideOffset={4}
						side={props.kind === 'tab' ? 'top' : undefined}
						css={overlayPositionerCss}
					>
						<ScopedMenuPopup
							aria-label={label}
							css={{ ...overlayPopupCss, maxHeight: 340, overflowY: 'auto' }}
						>
							<Menu.RadioGroup
								value={props.value ?? 'default'}
								onValueChange={(value) =>
									props.onChange(value === 'default' ? null : value)
								}
							>
								<Menu.RadioItem
									closeOnClick
									value="default"
									css={overlayItemCss}
								>
									Default
									<Menu.RadioItemIndicator>
										{renderIcon('check', { size: '14px' })}
									</Menu.RadioItemIndicator>
								</Menu.RadioItem>
								{palette.map(([name, value]) => (
									<Menu.RadioItem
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
										<Menu.RadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</Menu.RadioItemIndicator>
									</Menu.RadioItem>
								))}
							</Menu.RadioGroup>
							<Menu.Separator />
							<Menu.Item
								css={overlayItemCss}
								onClick={() => {
									setInvalid(false)
									setCustom(props.value || fallback)
								}}
							>
								Custom color
							</Menu.Item>
						</ScopedMenuPopup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
			{custom !== undefined && (
				<ModalDialog
					label={dialogLabel}
					width={360}
					onClose={() => setCustom(undefined)}
				>
					<h2 css={{ margin: '0 0 12px', fontSize: '1rem' }}>{dialogLabel}</h2>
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
						<div css={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
							<input
								type="text"
								aria-label="Hex color"
								aria-invalid={invalid || undefined}
								value={custom}
								placeholder="#336699"
								spellCheck={false}
								css={{ ...inputCss, flex: 1, minWidth: 0 }}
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
								gap: 8,
								marginTop: 12,
							}}
						>
							<button
								type="button"
								css={getGhostButtonCss({ size: 'sm' })}
								onClick={() => setCustom(undefined)}
							>
								Cancel
							</button>
							<button type="submit" css={getGhostButtonCss({ size: 'sm' })}>
								Apply color
							</button>
						</div>
					</form>
				</ModalDialog>
			)}
		</>
	)
}
