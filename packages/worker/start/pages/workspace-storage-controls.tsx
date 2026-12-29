/** @jsxImportSource @emotion/react */
import type { z } from 'zod'
import type { fileStorageUsageSchema } from '#universal/file-storage.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Tooltip } from '../components/tooltip.tsx'

const storageTooltipId = 'workspace-storage-usage-tooltip'

const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
export function formatStorageSize(bytes: number) {
	let value = bytes
	let unit = 0
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1000
		unit++
	}
	return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${units[unit]}`
}

/** From here on the meter warns before uploads start to fail. */
const almostFullFraction = 0.9

export function describeStorageUsage({
	usage,
	writesEnabled,
}: {
	usage: z.infer<typeof fileStorageUsageSchema>
	writesEnabled: boolean
}) {
	const { includedBytes, usedBytes, external } = usage
	const full =
		!external &&
		includedBytes > 0 &&
		usedBytes !== null &&
		usedBytes >= includedBytes
	const summary =
		usedBytes === null
			? 'Storage usage is unavailable'
			: `${formatStorageSize(usedBytes)} of ${formatStorageSize(includedBytes)} used`
	const fraction =
		usedBytes === null || includedBytes <= 0
			? 0
			: Math.min(1, usedBytes / includedBytes)
	const almostFull = !external && !full && fraction >= almostFullFraction
	const notes = [
		external && 'New revisions use your bucket.',
		full && 'Included storage is full.',
		almostFull && 'Included storage is almost full.',
		!writesEnabled && 'File storage is unavailable.',
	].filter((note) => typeof note === 'string')
	return {
		fraction,
		blocked: full || !writesEnabled,
		/** Shown beside the bar: a colour alone does not say what is wrong. */
		status: full
			? ('Full' as const)
			: almostFull
				? ('Almost full' as const)
				: null,
		label: [`${summary}.`, ...notes].join(' '),
	}
}

const storageTooltipShift = '--storage-tooltip-shift'
const storageTooltipGutter = 16

/**
 * The tooltip ends at the meter's right edge. Where the meter sits near the
 * left of a narrow screen, that puts its start off screen: move it right by
 * the missing distance, and its arrow back by the same.
 */
function keepStorageTooltipOnScreen(event: { currentTarget: HTMLElement }) {
	const meter = event.currentTarget
	const tooltip = meter.querySelector<HTMLElement>('[role="tooltip"]')
	if (!tooltip) return
	const start = meter.getBoundingClientRect().right - tooltip.offsetWidth
	meter.style.setProperty(
		storageTooltipShift,
		`${Math.max(0, storageTooltipGutter - start)}px`,
	)
}

/** Files toolbar storage: a usage meter and storage settings. */
export function WorkspaceStorageControls({
	usage,
	writesEnabled,
	onOpenSettings,
}: {
	usage: z.infer<typeof fileStorageUsageSchema>
	writesEnabled: boolean
	/** Omitted for members who cannot manage storage. */
	onOpenSettings?: () => void
}) {
	const { fraction, blocked, status, label } = describeStorageUsage({
		usage,
		writesEnabled,
	})
	return (
		<div
			css={{
				display: 'inline-flex',
				alignItems: 'center',
				gap: spacing.xs,
				flexShrink: 0,
			}}
		>
			<span
				role="meter"
				// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users need the same exact numbers as hover.
				tabIndex={0}
				aria-label="Included storage"
				aria-valuemin={0}
				aria-valuemax={1}
				aria-valuenow={fraction}
				aria-valuetext={label}
				aria-describedby={storageTooltipId}
				onFocus={keepStorageTooltipOnScreen}
				onPointerEnter={keepStorageTooltipOnScreen}
				css={{
					display: 'inline-flex',
					alignItems: 'center',
					gap: spacing.xs,
					height: 28,
					paddingInline: spacing.xs,
					borderRadius: radius.sm,
					outlineOffset: 1,
					// Touch taps focus without :focus-visible, so show the totals on focus.
					'@media (hover: none)': {
						'&:focus:not([data-tooltip-dismissed]) > [role="tooltip"]': {
							opacity: 1,
							visibility: 'visible',
						},
					},
				}}
			>
				<span
					aria-hidden="true"
					css={{
						display: 'block',
						width: 36,
						height: 6,
						borderRadius: radius.full,
						background: colors.border,
						overflow: 'hidden',
						// A phone toolbar has no room for both: the words say more.
						'@media (max-width: 600px)': status
							? { display: 'none' }
							: undefined,
					}}
				>
					<span
						data-storage-fill=""
						css={{
							display: 'block',
							height: '100%',
							width: `${fraction * 100}%`,
							minWidth: fraction > 0 ? 2 : 0,
							borderRadius: radius.full,
							background: blocked
								? colors.danger
								: status
									? colors.warning
									: colors.primary,
						}}
					/>
				</span>
				{status && (
					// The meter's value text already says this to assistive tech.
					<span
						aria-hidden="true"
						data-storage-status=""
						css={{
							fontSize: typography.fontSize.xs,
							fontWeight: typography.fontWeight.medium,
							lineHeight: 1,
							whiteSpace: 'nowrap',
							color: blocked ? colors.danger : colors.warningText,
						}}
					>
						{status}
					</span>
				)}
				<Tooltip
					id={storageTooltipId}
					side="bottom"
					align="end"
					css={{
						'&&': {
							right: `calc(-1 * var(${storageTooltipShift}, 0px))`,
							'&::after': {
								right: `calc(1rem + var(${storageTooltipShift}, 0px))`,
							},
						},
					}}
				>
					{label}
				</Tooltip>
			</span>
			{onOpenSettings && (
				<Button
					type="button"
					variant="ghost"
					size="xs"
					iconOnly
					aria-label="Storage settings"
					title="Storage settings"
					onClick={onOpenSettings}
				>
					{renderIcon('settings', { size: '16px' })}
				</Button>
			)}
		</div>
	)
}
