/** @jsxImportSource @emotion/react */
import { useState, type ReactNode } from 'react'
import { spacing } from '#universal/styles/tokens.ts'
import {
	fieldLabelCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'

export type ComboboxOption = {
	id: string
	label: string
	/** Extra prefix-match strings for the filterable picker. */
	keywords?: Array<string>
	/** Short muted text after the label, such as a handle or the kind of thing. */
	description?: string
}

export type ComboboxFieldProps = {
	id: string
	label: string
	hideLabel?: boolean
	placeholder?: string
	minListWidth?: number
	/** Keep a `SelectCombobox` trigger at toolbar height on touch. */
	compact?: boolean
	value: string
	options: Array<ComboboxOption>
	disabled?: boolean
	onChange: (value: string) => void
	onOpenChange?: (open: boolean) => void
	optionsStatus?: string
}

export function ComboboxField({
	id,
	label,
	hideLabel,
	children,
}: Pick<ComboboxFieldProps, 'id' | 'label' | 'hideLabel'> & {
	children: (
		portalContainer: HTMLElement | undefined,
		labelId: string,
	) => ReactNode
}) {
	const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(
		null,
	)
	const labelId = `${id}-label`
	return (
		<div
			ref={(element) => {
				if (element)
					setPortalContainer(
						element.closest<HTMLElement>(
							'dialog, [role="dialog"], [role="alertdialog"], [popover], :fullscreen',
						),
					)
			}}
			css={{ display: 'grid', gap: spacing.xs, minWidth: 0 }}
		>
			<label
				id={labelId}
				htmlFor={id}
				css={hideLabel ? visuallyHiddenCss : fieldLabelCss}
			>
				{label}
			</label>
			{children(portalContainer ?? undefined, labelId)}
		</div>
	)
}
