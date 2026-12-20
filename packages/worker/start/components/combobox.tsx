import { css } from '@tokenami/css'
import { Combobox as BaseCombobox } from '@base-ui/react/combobox'
import {
	ComboboxField,
	type ComboboxFieldProps,
	type ComboboxOption,
} from './combobox-field.tsx'
import { SelectCombobox } from './select-combobox.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { selectControlCss } from './field-control-styles.ts'

import { renderIcon } from './icon.tsx'
import {
	overlayItemCss,
	overlayPopupCss,
	overlayPositionerCss,
} from './overlay-styles.ts'

export type { ComboboxOption } from './combobox-field.tsx'

type ComboboxProps = ComboboxFieldProps & {
	/** Typed text, so callers can offer an option built from it. */
	onInputValueChange?: (value: string, reason: string) => void
	selectOnly?: boolean
	onSearchInput?: () => void
}

function matchesOption(option: ComboboxOption, query: string) {
	const normalized = query.toLocaleLowerCase()
	return [
		option.label,
		...option.label.split(/[^\p{L}\p{N}]+/u).slice(1),
		...(option.keywords ?? []),
	].some((value) => value.toLocaleLowerCase().startsWith(normalized))
}

export function Combobox(props: ComboboxProps) {
	if (props.selectOnly) return <SelectCombobox {...props} />
	const selected =
		props.options.find((option) => option.id === props.value) ?? null
	const popup = css(overlayPopupCss, {
		'--width': `max(var(--anchor-width), ${props.minListWidth ?? 0}px)`,
	})
	return (
		<ComboboxField
			id={props.id}
			label={props.label}
			hideLabel={props.hideLabel}
		>
			{(portalContainer) => (
				<BaseCombobox.Root
					onOpenChange={props.onOpenChange}
					autoHighlight
					items={props.options}
					value={selected?.id ? selected : null}
					onValueChange={(option) => {
						if (option) props.onChange(option.id)
					}}
					itemToStringLabel={(option) => option.label}
					itemToStringValue={(option) => option.id}
					isItemEqualToValue={(option, value) => option.id === value.id}
					filter={matchesOption}
					onInputValueChange={(value, details) => {
						props.onInputValueChange?.(value, details.reason)
						if (details.reason === 'input-change') props.onSearchInput?.()
					}}
					disabled={props.disabled}
				>
					<BaseCombobox.Input
						id={props.id}
						data-field-ring
						placeholder={props.placeholder}
						{...css(selectControlCss, { '--cursor': 'text' })}
					/>
					<BaseCombobox.Portal container={portalContainer}>
						<BaseCombobox.Positioner
							sideOffset={4}
							{...css(overlayPositionerCss)}
						>
							<BaseCombobox.Popup {...popup}>
								{props.optionsStatus ? (
									<div role="status" {...css({ '--padding': spacing.sm })}>
										{props.optionsStatus}
									</div>
								) : null}
								<BaseCombobox.Empty {...css({ '--padding': spacing.sm })}>
									No results
								</BaseCombobox.Empty>
								<BaseCombobox.List>
									{(option: ComboboxOption) => (
										<BaseCombobox.Item
											key={option.id}
											value={option}
											{...css(overlayItemCss)}
										>
											<span {...css({ '--width': '1rem' })}>
												<BaseCombobox.ItemIndicator>
													{renderIcon('check', { size: '1rem' })}
												</BaseCombobox.ItemIndicator>
											</span>
											{option.label}
										</BaseCombobox.Item>
									)}
								</BaseCombobox.List>
							</BaseCombobox.Popup>
						</BaseCombobox.Positioner>
					</BaseCombobox.Portal>
				</BaseCombobox.Root>
			)}
		</ComboboxField>
	)
}
