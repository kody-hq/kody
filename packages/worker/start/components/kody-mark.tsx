import { css } from '@tokenami/css'
import type { ComponentProps } from 'react'
import {
	kodyMarkAspectRatio,
	kodyMarkOutlinedLeftEyePathD,
	kodyMarkOutlinedNosePathD,
	kodyMarkOutlinedRightEyePathD,
	kodyMarkOutlinedRingPathD,
	kodyMarkPathD,
	kodyMarkPathTransform,
	kodyMarkViewBox,
} from '../brand/kody-mark-path.ts'

type KodyMarkVariant = 'auto' | 'solid' | 'outlined'

const markCss = css.compose({
	'--display': 'block',
	'--flex-shrink': 0,
	'--color': 'currentColor',
})

const [outlinedClass] = css.compose({
	'--display': 'inline',
	'--dark_display': 'none',
})()

const [solidClass] = css.compose({
	'--display': 'none',
	'--dark_display': 'inline',
})()

export type KodyMarkProps = Pick<
	ComponentProps<'svg'>,
	'className' | 'style'
> & {
	/** Rendered height in CSS pixels; width follows the natural aspect ratio. */
	size?: number
	/**
	 * `auto` (default): outlined line-art in light color scheme, solid fill in
	 * dark. `outlined` / `solid` force one treatment (for side-by-side previews).
	 */
	variant?: KodyMarkVariant
	/** Accessible name. Empty string keeps the mark decorative when a nearby label exists. */
	title?: string
}

/**
 * Inline Kody mark. Light mode uses the outlined filled-path treatment; dark
 * mode uses the solid fill. Both share the same viewBox and silhouette
 * footprint so theme swaps do not shift layout. Ink follows `currentColor`.
 */
export function KodyMark({
	size = 34,
	variant = 'auto',
	title = '',
	...props
}: KodyMarkProps) {
	const [className, style] = markCss(props)
	const width = Math.round(size * kodyMarkAspectRatio)
	const labelled = title.trim().length > 0
	const showOutlined = variant === 'outlined' || variant === 'auto'
	const showSolid = variant === 'solid' || variant === 'auto'

	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			viewBox={kodyMarkViewBox}
			width={width}
			height={size}
			className={className}
			style={style}
			role={labelled ? 'img' : undefined}
			aria-hidden={labelled ? undefined : true}
			aria-label={labelled ? title : undefined}
			focusable="false"
		>
			{labelled ? <title>{title}</title> : null}
			{showOutlined ? (
				<g className={variant === 'auto' ? outlinedClass : undefined}>
					<path
						fill="currentColor"
						fillRule="evenodd"
						transform={kodyMarkPathTransform}
						d={kodyMarkOutlinedRingPathD}
					/>
					<path
						fill="currentColor"
						transform={kodyMarkPathTransform}
						d={kodyMarkOutlinedLeftEyePathD}
					/>
					<path
						fill="currentColor"
						transform={kodyMarkPathTransform}
						d={kodyMarkOutlinedRightEyePathD}
					/>
					<path
						fill="currentColor"
						transform={kodyMarkPathTransform}
						d={kodyMarkOutlinedNosePathD}
					/>
				</g>
			) : null}
			{showSolid ? (
				<path
					className={variant === 'auto' ? solidClass : undefined}
					fill="currentColor"
					fillRule="evenodd"
					transform={kodyMarkPathTransform}
					d={kodyMarkPathD}
				/>
			) : null}
		</svg>
	)
}
