/** @jsxImportSource @emotion/react */
import { Select } from '@base-ui/react/select'
import { ComboboxField, type ComboboxFieldProps } from './combobox-field.tsx'
import { spacing, typography } from '#universal/styles/tokens.ts'
import { getSelectControlCss } from '#universal/styles/style-primitives.ts'
import { renderIcon } from './icon.tsx'
import {
	overlayItemCss,
	overlayPopupCss,
	overlayPositionerCss,
} from './overlay-styles.ts'

// A compact trigger sits in a toolbar whose buttons stay 28px on touch.
const compactTriggerCss = {
	'@media (pointer: coarse)': {
		minHeight: 28,
		paddingBlock: spacing.xs,
		fontSize: typography.fontSize.sm,
	},
}

export function SelectCombobox(props: ComboboxFieldProps) {
	const selected =
		props.options.find((option) => option.id === props.value) ?? null
	const popupCss = {
		...overlayPopupCss,
		width: `max(var(--anchor-width), ${props.minListWidth ?? 0}px)`,
	}
	return (
		<ComboboxField
			id={props.id}
			label={props.label}
			hideLabel={props.hideLabel}
		>
			{(portalContainer, labelId) => (
				<Select.Root
					onOpenChange={props.onOpenChange}
					items={props.options.map(({ id, label }) => ({ value: id, label }))}
					value={selected?.id ?? null}
					onValueChange={(value) => {
						if (value !== null) props.onChange(value)
					}}
					disabled={props.disabled}
				>
					<Select.Trigger
						id={props.id}
						aria-labelledby={labelId}
						data-field-ring
						css={{
							...getSelectControlCss(),
							textAlign: 'left',
							userSelect: 'none',
							...(props.compact && compactTriggerCss),
						}}
					>
						<Select.Value placeholder={props.placeholder} />
					</Select.Trigger>
					<Select.Portal container={portalContainer}>
						<Select.Positioner
							alignItemWithTrigger={false}
							sideOffset={4}
							css={overlayPositionerCss}
						>
							<Select.Popup css={popupCss}>
								{props.optionsStatus ? (
									<div role="status" css={{ padding: spacing.sm }}>
										{props.optionsStatus}
									</div>
								) : null}
								<Select.List>
									{props.options.map((option) => (
										<Select.Item
											key={option.id}
											value={option.id}
											css={overlayItemCss}
										>
											<span css={{ width: '1rem' }}>
												<Select.ItemIndicator>
													{renderIcon('check', { size: '1rem' })}
												</Select.ItemIndicator>
											</span>
											<Select.ItemText>{option.label}</Select.ItemText>
										</Select.Item>
									))}
								</Select.List>
							</Select.Popup>
						</Select.Positioner>
					</Select.Portal>
				</Select.Root>
			)}
		</ComboboxField>
	)
}
