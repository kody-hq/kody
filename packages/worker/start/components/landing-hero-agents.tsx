import { publicAsset } from '../public-assets.ts'
import { hubImage } from '#universal/landing-images.ts'
import { docHref } from '#universal/docs-nav.ts'
import { routes } from '#universal/routes.ts'
import { SiteLink } from './site-link.tsx'

// The hit targets use percentages. Cable paths follow the hub render at 780 × 670.
const connectors = [
	{
		label: 'Claude Code',
		x: 31.4,
		y: 24,
		wire: 'M415 189 C419 185 423 181 426 177 C436 161 441 160 434 149 C427 136 415 132 387 119 C368 110 354 99 329 97 C315 95 307 98 297 104 C292 107 291 110 287 115',
		href: routes.withAgent.href({ agent: 'claude-code' }),
	},
	{
		label: 'Cursor',
		x: 77.8,
		y: 32,
		wire: 'M536 320 C543 323 546 324 553 327 C578 337 587 346 610 347 C642 349 665 345 689 327 C703 316 712 306 711 288 C710 275 702 267 691 257 C686 253 681 253 675 250',
		href: routes.withAgent.href({ agent: 'cursor' }),
	},
	{
		label: 'ChatGPT',
		x: 22.2,
		y: 66,
		wire: 'M242 277 C235 274 232 269 225 269 C199 269 189 281 165 297 C133 317 116 333 93 356 C78 371 65 376 66 391 C67 402 78 406 90 415 C95 418 100 419 106 422',
		href: routes.withAgent.href({ agent: 'chatgpt' }),
	},
	{
		label: 'GitHub',
		x: 71.7,
		y: 70,
		wire: 'M365 405 C361 409 357 410 354 417 C345 444 343 467 352 495 C363 528 375 546 407 561 C428 571 446 572 470 564 C489 558 495 546 508 534 C512 530 513 528 517 523',
		href: docHref('github'),
	},
]

export function LandingHeroAgents() {
	return (
		<nav className="landing-hub" aria-label="Connection guides">
			<img
				src={publicAsset(hubImage)}
				width={1560}
				height={1342}
				alt="A Kody hub wired to Claude Code, Cursor, ChatGPT and GitHub"
				fetchPriority="high"
			/>
			<svg className="landing-signals" viewBox="0 0 780 670" aria-hidden="true">
				{connectors.map(({ label, wire }, index) => (
					<path
						key={label}
						d={wire}
						pathLength={100}
						style={{ animationDelay: `${index * 1.6}s` }}
					/>
				))}
			</svg>
			{connectors.map(({ label, x, y, href }) => (
				<SiteLink
					key={label}
					href={href}
					aria-label={`Connect ${label} to Kody`}
					style={{ left: `${x}%`, top: `${y}%` }}
				>
					<span>{label} ↗</span>
				</SiteLink>
			))}
		</nav>
	)
}
