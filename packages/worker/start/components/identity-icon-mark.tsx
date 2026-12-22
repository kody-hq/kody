/** @jsxImportSource @emotion/react */
import { publicAsset } from '../public-assets.ts'
/** @jsxRuntime automatic */
import { identityIconMonogramLetter } from '#universal/identity-icon-leaf.ts'
import { colors } from '#universal/styles/tokens.ts'

type IdentityIconMarkSize = 'rail' | 'card' | 'starter' | 'detail' | 'app'

type IdentityIconMarkProps = {
	name: string
	iconUrl: string | null
	size: IdentityIconMarkSize
	testId?: string
}

const iconWellBySize = {
	rail: { size: '1.125rem', radius: '5px' },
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
			css={{
				position: 'relative',
				display: 'block',
				flex: 'none',
				boxSizing: 'border-box',
				width: well.size,
				height: well.size,
				borderRadius: well.radius,
				overflow: 'hidden',
				backgroundColor: iconUrl ? 'transparent' : colors.surface,
				...(iconUrl && {
					'&::before': {
						content: '""',
						position: 'absolute',
						inset: '1px',
						borderRadius: `calc(${well.radius} - 1px)`,
						backgroundColor: colors.logoWell,
					},
				}),
				'&::after': {
					content: '""',
					position: 'absolute',
					inset: 0,
					borderRadius: 'inherit',
					boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${colors.text} 10%, transparent), inset 0 1px 0 rgb(255 255 255 / 8%)`,
					pointerEvents: 'none',
				},
			}}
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
					css={{
						position: 'relative',
						display: 'block',
						width: '100%',
						height: '100%',
						objectFit: 'contain',
					}}
				/>
			) : (
				<span
					css={{
						display: 'grid',
						placeItems: 'center',
						width: '100%',
						height: '100%',
						color: colors.text,
						fontWeight: 700,
						fontSize:
							size === 'rail' ? '0.7rem' : isDetail ? '1.35rem' : '1rem',
						lineHeight: 1,
					}}
					aria-hidden="true"
				>
					{identityIconMonogramLetter(name)}
				</span>
			)}
		</span>
	)
}
