import { css } from '@tokenami/css'
import type { z } from 'zod'
import type { fileStorageUsageSchema } from '#universal/file-storage.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Tooltip } from '../components/tooltip.tsx'

const storageTooltipId = 'workspace-storage-usage-tooltip'

function formatStorageMebibytes(bytes: number) {
	const mebibytes = bytes / (1024 * 1024)
	return mebibytes > 0 && mebibytes < 0.01
		? '<0.01'
		: new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(
				mebibytes,
			)
}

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
			: `${formatStorageMebibytes(usedBytes)} MiB of ${formatStorageMebibytes(includedBytes)} MiB included storage used`
	const notes = [
		external && 'New revisions use your bucket.',
		full && 'Included storage is full.',
		!writesEnabled && 'File storage is unavailable.',
	].filter((note) => typeof note === 'string')
	return {
		fraction:
			usedBytes === null || includedBytes <= 0
				? 0
				: Math.min(1, usedBytes / includedBytes),
		blocked: full || !writesEnabled,
		label: [`${summary}.`, ...notes].join(' '),
	}
}

/** Files toolbar storage: a usage meter plus the bucket settings cog. */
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
	const { fraction, blocked, label } = describeStorageUsage({
		usage,
		writesEnabled,
	})
	return (
		<div
			{...css({
				'--display': 'inline-flex',
				'--align-items': 'center',
				'--gap': spacing.xs,
				'--flex-shrink': 0,
			})}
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
				{...css({
					'--display': 'inline-flex',
					'--align-items': 'center',
					'--height': '28px',
					'--padding-inline': spacing.xs,
					'--border-radius': radius.sm,
					'--outline-offset': '1px',

					// Touch taps focus without :focus-visible, so show the totals on focus.
					'--no-hover_{&:focus:not([data-tooltip-dismissed])>[role="tooltip"]}_opacity': 1,
					'--no-hover_{&:focus:not([data-tooltip-dismissed])>[role="tooltip"]}_visibility':
						'visible',
				})}
			>
				<span
					aria-hidden="true"
					{...css({
						'--display': 'block',
						'--width': '36px',
						'--height': '6px',
						'--border-radius': radius.full,
						'--background': colors.border,
						'--overflow': 'hidden',
					})}
				>
					<span
						data-storage-fill=""
						{...css({
							'--display': 'block',
							'--height': '100%',
							'--width': `${fraction * 100}%`,
							'--min-width': fraction > 0 ? '2px' : '0',
							'--border-radius': radius.full,
							'--background': blocked ? colors.danger : colors.primary,
						})}
					/>
				</span>
				<Tooltip id={storageTooltipId} side="bottom" align="end">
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
