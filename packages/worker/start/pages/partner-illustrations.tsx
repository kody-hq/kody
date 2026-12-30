/** @jsxImportSource @emotion/react */

/** The same folded plane flies through the page and appears on the stamp. */
export function PaperPlane() {
	return (
		<g>
			<path d="M123 21L207 2L172 70L156 39Z" fill="var(--accent)" />
			<path d="M156 39L207 2L149 34L143 58Z" fill="#bd4318" />
			<path d="M143 58L156 39L161 49Z" fill="#f68b54" />
		</g>
	)
}

export function QuoteToBooking() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 400 112"
			css={{ width: '100%', display: 'block' }}
			fill="none"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path
				d="M80 70C154 135 227 17 169 24C113 31 214 145 302 41"
				stroke="currentColor"
				strokeWidth="2.5"
				strokeDasharray="4 8"
			/>
			<g transform="rotate(-10 55 60)">
				<rect x="12" y="31" width="84" height="58" rx="6" fill="#ff783e" />
				<path d="M14 87L54 53L94 87" fill="#ff955a" />
				<path d="M12 38L53 73L96 38V35H12Z" fill="#c94a22" />
				<path
					d="M12 36Q12 31 18 31H90Q96 31 96 36L57 64Q54 66 51 64Z"
					fill="#ffb477"
				/>
			</g>
			<g transform="rotate(8 341 54)">
				<rect x="300" y="18" width="84" height="80" rx="10" fill="#87c7eb" />
				<rect x="300" y="15" width="84" height="77" rx="9" fill="#e2f4ff" />
				<path
					d="M300 38V24Q300 15 309 15H375Q384 15 384 24V38Z"
					fill="#53a9e0"
				/>
				<path d="M319 10V24M365 10V24" stroke="currentColor" strokeWidth="6" />
				<path d="M325 64L337 75L360 50" stroke="#137969" strokeWidth="8" />
			</g>
			<path
				d="M103 15L109 24M126 27L119 33M277 80L267 87M288 91L284 103"
				stroke="var(--accent)"
				strokeWidth="4"
			/>
		</svg>
	)
}

export function AirMailStamp() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 140 100"
			css={{
				position: 'absolute',
				right: '4%',
				top: -18,
				width: 'min(31%,140px)',
				pointerEvents: 'none',
			}}
			fill="none"
		>
			<g transform="rotate(12 88 48)">
				<rect
					x="56"
					y="10"
					width="66"
					height="76"
					fill="#fff7de"
					stroke="#94c9e7"
					strokeWidth="7"
					strokeDasharray="5 3"
				/>
				<rect x="61" y="15" width="56" height="66" fill="#bce6ff" />
				<g transform="translate(-8 24) scale(.58)">
					<PaperPlane />
				</g>
			</g>
			<g stroke="currentColor" opacity=".63" strokeWidth="1.8">
				<circle cx="45" cy="63" r="28" />
				<circle cx="45" cy="63" r="23" />
				{[54, 62, 70].map((y) => (
					<path key={y} d={`M3 ${y}q14 -7 28 0t28 0t28 0`} />
				))}
			</g>
		</svg>
	)
}

export function RollingHills() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 1200 210"
			preserveAspectRatio="none"
			css={{
				display: 'block',
				width: '100%',
				height: 'clamp(104px,17vw,320px)',
				'@media(max-width:650px)': { width: '190%', marginLeft: '-40%' },
			}}
		>
			<circle cx="825" cy="122" r="56" fill="#ffae66" />
			<path
				d="M0 90Q152 134 325 99T665 116T952 99T1200 86V210H0Z"
				fill="var(--hill-far)"
			/>
			<path
				d="M0 152Q212 74 445 145T821 145T1200 140V210H0Z"
				fill="var(--hill-mid)"
			/>
			<path
				d="M0 139Q207 95 476 177T973 152T1200 110V210H0Z"
				fill="var(--hill-near)"
			/>
			<g fill="var(--hill-near)">
				{[
					[83, 142, 1.2],
					[130, 143, 0.8],
					[300, 150, 1],
					[330, 151, 0.66],
					[891, 181, 0.75],
					[920, 173, 1.25],
					[1100, 132, 0.92],
				].map(([x, y, scale]) => (
					<path
						key={x}
						transform={`translate(${x} ${y}) scale(${scale})`}
						d="M-3 0V-11H-24L-11 -33H-19L-7 -54H-13L0 -80L13 -54H7L19 -33H11L24 -11H3V0Z"
					/>
				))}
			</g>
			<path
				d="M439 54q10 -3 17 6q2 -10 14 -13M487 27q8 0 12 6q4 -9 11 -9M500 69q8 -4 15 1q1 -9 10 -13"
				stroke="var(--ink)"
				strokeWidth="3"
				strokeLinecap="round"
				fill="none"
			/>
		</svg>
	)
}
