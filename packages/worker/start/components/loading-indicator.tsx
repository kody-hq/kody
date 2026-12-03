import {
	kodyMarkViewBox,
	kodyMarkPathTransform,
	kodyMarkOutlinedOuterPathD,
	kodyMarkOutlinedLeftEyePathD,
	kodyMarkOutlinedRightEyePathD,
	kodyMarkOutlinedNosePathD,
} from '../brand/kody-mark-path.ts'

export function LoadingIndicator({
	label = 'Loading',
	inline = false,
	overlay = false,
}: {
	label?: string
	inline?: boolean
	overlay?: boolean
}) {
	const compact = inline || overlay
	return (
		<span
			role="status"
			aria-label={label}
			className={
				overlay
					? 'kody-loading kody-loading-inline kody-loading-overlay'
					: inline
						? 'kody-loading kody-loading-inline'
						: 'kody-loading'
			}
		>
			{compact ? (
				<span className="kody-loading-ring" aria-hidden="true" />
			) : (
				<svg
					aria-hidden="true"
					viewBox={kodyMarkViewBox}
					className="kody-loading-mark"
				>
					<g
						transform={kodyMarkPathTransform}
						fill="none"
						stroke="currentColor"
						strokeWidth="18"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						{[
							kodyMarkOutlinedOuterPathD,
							kodyMarkOutlinedLeftEyePathD,
							kodyMarkOutlinedRightEyePathD,
							kodyMarkOutlinedNosePathD,
						].map((d, index) => (
							<path key={index} d={d} pathLength="1" />
						))}
					</g>
				</svg>
			)}
		</span>
	)
}
