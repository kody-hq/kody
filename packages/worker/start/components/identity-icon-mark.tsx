import { css } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'
import { identityIconMonogramLetter } from '#universal/identity-icon-leaf.ts'
import { colors } from '#universal/styles/tokens.ts'

type IdentityIconMarkSize = 'card' | 'starter' | 'detail' | 'app'

type IdentityIconMarkProps = {
	name: string
	iconUrl: string | null
	size: IdentityIconMarkSize
	testId?: string
}

const iconWellBySize = {
	card: { size: '2.4rem', radius: '10px' },
	starter: { size: '3.2rem', radius: '12px' },
	detail: { size: '3.6rem', radius: '14px' },
	app: { size: '5rem', radius: '20px' },
} as const

/**
 * Repo/package list mark: fitted icon when a URL exists, otherwise a
 * monogram from the repo or package leaf name.
 */
export function IdentityIconMark(props: IdentityIconMarkProps) {
	const { name, iconUrl, size, testId } = props
	const well = iconWellBySize[size]
	const isDetail = size === 'detail' || size === 'app'
	return (
		<span
			{...css(
				{
					'--position': 'relative',
					'--display': 'block',
					'--flex': 'none',
					'--box-sizing': 'border-box',
					'--width': well.size,
					'--height': well.size,
					'--border-radius': well.radius,
					'--overflow': 'hidden',
					'--background-color': iconUrl ? 'transparent' : colors.surface,
				},
				iconUrl
					? {
							'--before_content': '""',
							'--before_position': 'absolute',
							'--before_inset': '1px',
							'--before_border-radius': `calc(${well.radius} - 1px)`,
							'--before_background-color': colors.logoWell,
						}
					: {},
				{
					'--after_content': '""',
					'--after_position': 'absolute',
					'--after_inset': '0',
					'--after_border-radius': well.radius,
					'--after_box-shadow': `inset 0 0 0 1px color-mix(in srgb, ${colors.text} 10%, transparent), inset 0 1px 0 rgb(255 255 255 / 8%)`,
					'--after_pointer-events': 'none',
				},
			)}
			data-testid={testId ?? `identity-icon-mark-${size}`}
		>
			{iconUrl ? (
				<img
					src={publicAsset(iconUrl)}
					alt=""
					aria-hidden="true"
					width={isDetail ? 88 : 56}
					height={isDetail ? 88 : 56}
					loading={size === 'detail' ? 'eager' : 'lazy'}
					{...css({
						'--position': 'relative',
						'--display': 'block',
						'--width': '100%',
						'--height': '100%',
						'--object-fit': 'contain',
					})}
				/>
			) : (
				<span
					{...css({
						'--display': 'grid',
						'--place-items': 'center',
						'--width': '100%',
						'--height': '100%',
						'--color': colors.text,
						'--font-weight': 700,
						'--font-size': isDetail ? '1.35rem' : '1rem',
						'--line-height': 1,
					})}
					aria-hidden="true"
				>
					{identityIconMonogramLetter(name)}
				</span>
			)}
		</span>
	)
}
