/** @jsxImportSource @emotion/react */
import { useState, type ReactElement, type ReactNode } from 'react'
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import { overlayPopupCss, overlayPositionerCss } from './overlay-styles.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'

export function ControlTooltip({
	trigger,
	children,
	forceOpen,
	side = 'bottom',
}: {
	trigger: ReactElement
	children: ReactNode
	forceOpen?: boolean
	side?: 'bottom' | 'right'
}) {
	const [open, setOpen] = useState(false)
	return (
		<BaseTooltip.Root
			open={forceOpen === undefined ? undefined : forceOpen || open}
			onOpenChange={forceOpen === undefined ? undefined : setOpen}
		>
			<BaseTooltip.Trigger render={trigger} delay={350} />
			<BaseTooltip.Portal>
				<BaseTooltip.Positioner
					side={side}
					sideOffset={side === 'right' ? 14 : 6}
					css={overlayPositionerCss}
				>
					<BaseTooltip.Popup
						css={{
							...overlayPopupCss,
							padding: `${spacing.xs} ${spacing.sm}`,
							fontSize: 12,
							color: colors.text,
						}}
					>
						{children}
					</BaseTooltip.Popup>
				</BaseTooltip.Positioner>
			</BaseTooltip.Portal>
		</BaseTooltip.Root>
	)
}
