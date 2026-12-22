/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.42 0.09 158)', 'oklch(0.83 0.12 158)'],
	paper: ['oklch(0.988 0.003 100)', 'oklch(0.19 0.01 70)'],
	panel: ['oklch(0.905 0.038 76)', 'oklch(0.25 0.022 70)'],
}

/** Fixed inks: the shop's page is printed the same in both themes. */
const ink = 'oklch(0.27 0.03 158)'
const sheet = 'oklch(0.992 0.004 100)'
const enamel = {
	moss: 'oklch(0.53 0.09 152)',
	cream: 'oklch(0.93 0.035 92)',
	cobalt: 'oklch(0.45 0.14 262)',
	brick: 'oklch(0.55 0.15 32)',
} as const

/** The kettle the shop sells, in a 200 by 172 box. */
function Kettle(props: { color: string }) {
	return (
		<g>
			<path
				d="M56 76C46 6 154 6 144 76"
				fill="none"
				stroke="oklch(0.3 0.02 250)"
				strokeWidth="6"
			/>
			<path
				d="M78 28C90 21 110 21 122 28"
				fill="none"
				stroke="oklch(0.62 0.09 62)"
				strokeWidth="13"
				strokeLinecap="round"
			/>
			<path
				d="M46 128C24 114 24 88 8 72L23 61C38 74 46 82 62 88Z"
				fill={props.color}
			/>
			<path
				d="M7 73 24 60"
				stroke="oklch(0.3 0.02 250)"
				strokeWidth="6"
				strokeLinecap="round"
			/>
			<path
				d="M53 78C40 100 30 130 36 156Q38 165 48 165H152Q162 165 164 156C170 130 160 100 147 78Z"
				fill={props.color}
			/>
			<path
				d="M147 78C160 100 170 130 164 156Q162 165 152 165H118C142 144 146 108 132 78Z"
				fill="oklch(0.2 0.03 200 / .16)"
			/>
			<path d="M57 76C63 57 137 57 143 76Z" fill={props.color} />
			<path
				d="M51 78H149M44 164H156"
				stroke="oklch(0.3 0.02 250)"
				strokeWidth="6"
				strokeLinecap="round"
			/>
			<circle cx="100" cy="56" r="8" fill="oklch(0.3 0.02 250)" />
			<path
				d="M58 98C52 114 49 128 50 142"
				fill="none"
				stroke="oklch(1 0 0 / .55)"
				strokeWidth="7"
				strokeLinecap="round"
			/>
		</g>
	)
}

type AppId =
	| 'countdown'
	| 'wheel'
	| 'wishlist'
	| 'upsell'
	| 'reviews'
	| 'restock'
	| 'bundles'
	| 'tabs'
	| 'returns'
	| 'loyalty'
	| 'chat'

/** A label shaped like an app's widget: loud color, its own idea of type. */
function Tag(props: {
	at: readonly [x: number, y: number, w: number, h: number]
	fill: string
	color?: string
	round?: number
	children: string
}) {
	const [x, y, w, h] = props.at
	return (
		<>
			<rect
				x={x}
				y={y}
				width={w}
				height={h}
				rx={props.round ?? 3}
				fill={props.fill}
			/>
			<text
				x={x + w / 2}
				y={y + h / 2 + 4.5}

				fill={props.color ?? 'white'}
				style={{ textAnchor: 'middle', fontSize: '12.5px', fontWeight: 750 }}
			>
				{props.children}
			</text>
		</>
	)
}

const wheelColors = [
	'oklch(0.72 0.17 60)',
	'oklch(0.6 0.22 12)',
	'oklch(0.82 0.16 92)',
	'oklch(0.58 0.2 300)',
	'oklch(0.72 0.14 200)',
	'oklch(0.6 0.22 350)',
] as const
const wheelSlices = [
	'M0 0V-54A54 54 0 0 1 46.8 -27Z',
	'M0 0 46.8 -27A54 54 0 0 1 46.8 27Z',
	'M0 0 46.8 27A54 54 0 0 1 0 54Z',
	'M0 0V54A54 54 0 0 1 -46.8 27Z',
	'M0 0 -46.8 27A54 54 0 0 1 -46.8 -27Z',
	'M0 0 -46.8 -27A54 54 0 0 1 0 -54Z',
] as const

type StoreApp = {
	id: AppId
	name: string
	/** The rule the shop owner gives instead. */
	say: string
	/** What the app glues on, in page coordinates. */
	widget: ReactNode
	/** What the shop's own version leaves on the page. */
	own?: ReactNode
	/** Hero: how far the piece floats, and where on the page its line drops. */
	lift: number
	foot: readonly [x: number, y: number]
}

function OwnLine(props: { y: number; x?: number; children: string }) {
	return (
		<text x={props.x ?? 16} y={props.y} fill={ink} style={{ fontSize: '13px' }}>
			{props.children}
		</text>
	)
}

const heart =
	'M0 8C-13 -1 -8 -10 -2.5 -8Q0 -7 0 -4Q0 -7 2.5 -8C8 -10 13 -1 0 8Z'

const storeApps: ReadonlyArray<StoreApp> = [
	{
		id: 'countdown',
		name: 'Sale countdown',
		say: '“Only show a clock when a sale really ends. Regulars have watched the other one reset.”',
		widget: (
			<Tag at={[0, 0, 320, 26]} fill="oklch(0.55 0.21 27)" round={0}>
				HURRY! SALE ENDS IN 09:59
			</Tag>
		),
		own: (
			<text
				x="304"
				y="44"
				fill={ink}
				style={{ textAnchor: 'end', fontSize: '13px' }}
			>
				Order by 2, posted today
			</text>
		),
		lift: 366,
		foot: [160, 13],
	},
	{
		id: 'wheel',
		name: 'Spin-to-win pop-up',
		say: '“No wheel. Ask for their email on the thank-you page, once they like us.”',
		widget: (
			<>
				<g transform="translate(86 146)">
					<circle r="60" fill="white" />
					{wheelSlices.map((d, i) => (
						<path key={d} d={d} fill={wheelColors[i]} />
					))}
					<circle r="9" fill="white" />
				</g>
				<Tag
					at={[138, 128, 122, 36]}
					fill="oklch(0.87 0.17 95)"
					color="oklch(0.25 0.05 60)"
					round={18}
				>
					SPIN TO WIN!!
				</Tag>
			</>
		),
		lift: 312,
		foot: [86, 146],
	},
	{
		id: 'wishlist',
		name: 'Wishlist',
		say: '“Keep hearts on their account. Tell me which color gets saved and never bought.”',
		widget: (
			<g transform="translate(282 80)">
				<circle r="18" fill="oklch(0.62 0.24 355)" />
				<path d={heart} fill="white" />
			</g>
		),
		own: (
			<path
				d={heart}
				transform="translate(286 76) scale(.9)"
				fill="none"
				stroke={ink}
				strokeWidth="1.8"
			/>
		),
		lift: 300,
		foot: [282, 80],
	},
	{
		id: 'upsell',
		name: 'Cart upsell',
		say: '“Suggest descaler with a kettle. One thing, and never something they’ve already got.”',
		widget: (
			<Tag at={[158, 198, 162, 40]} fill="oklch(0.48 0.1 200)" round={8}>
				WAIT! ADD 4 MUGS?
			</Tag>
		),
		lift: 255,
		foot: [240, 218],
	},
	{
		id: 'reviews',
		name: 'Reviews',
		say: '“Ask ten days after it’s delivered, counting from the doorstep. If one comes in under four stars, tell me that day.”',
		widget: (
			<Tag
				at={[12, 266, 196, 26]}
				fill="oklch(0.85 0.17 88)"
				color="oklch(0.27 0.06 60)"
			>
				★★★★★ 212 REVIEWS
			</Tag>
		),
		own: <OwnLine y={280}>★ 4.8 from 212 kitchens</OwnLine>,
		lift: 263,
		foot: [40, 279],
	},
	{
		id: 'restock',
		name: 'Back in stock',
		say: '“When cobalt lands, write to whoever asked first, and only to as many people as I’ve got kettles.”',
		widget: (
			<Tag at={[128, 296, 184, 26]} fill="oklch(0.4 0.025 262)" round={0}>
				NOTIFY ME WHEN BACK
			</Tag>
		),
		own: (
			<OwnLine y={314} x={128}>
				Cobalt lands on March 3
			</OwnLine>
		),
		lift: 204,
		foot: [240, 309],
	},
	{
		id: 'bundles',
		name: 'Bundles',
		say: '“Any kettle with a trivet is $9 less. Count stock from the kettle shelf and the trivet shelf.”',
		widget: (
			<Tag at={[10, 376, 300, 30]} fill="oklch(0.56 0.165 42)">
				BUNDLE &amp; SAVE 12% TODAY
			</Tag>
		),
		own: <OwnLine y={396}>With the matching trivet, $9 less</OwnLine>,
		lift: 190,
		foot: [60, 391],
	},
	{
		id: 'tabs',
		name: 'Product tabs',
		say: '“Care and dimensions live on the product. I write them once and every color gets them.”',
		widget: (
			<Tag
				at={[10, 410, 196, 26]}
				fill="oklch(0.8 0.08 240)"
				color="oklch(0.27 0.08 255)"
				round={0}
			>
				DETAILS | CARE | FAQS
			</Tag>
		),
		own: <OwnLine y={418}>Works on induction. Wash by hand.</OwnLine>,
		lift: 150,
		foot: [36, 423],
	},
	{
		id: 'returns',
		name: 'Returns portal',
		say: '“Chipped in the post? Send a new one and let them keep it. Everything else gets thirty days.”',
		widget: (
			<Tag at={[212, 410, 98, 26]} fill="oklch(0.5 0.13 150)" round={13}>
				RETURNS
			</Tag>
		),
		own: <OwnLine y={440}>Thirty days to change your mind</OwnLine>,
		lift: 136,
		foot: [262, 423],
	},
	{
		id: 'loyalty',
		name: 'Loyalty points',
		say: '“Every fifth order ships free. No points, no tiers, nobody has to learn anything.”',
		widget: (
			<Tag at={[8, 446, 128, 36]} fill="oklch(0.5 0.23 300)" round={18}>
				★ REWARDS
			</Tag>
		),
		own: <OwnLine y={462}>Your fifth order ships free</OwnLine>,
		lift: 98,
		foot: [50, 464],
	},
	{
		id: 'chat',
		name: 'Help chat',
		say: '“Answer ‘where’s my order’ from the tracking. Anything about a gift comes to me.”',
		widget: (
			<g transform="translate(286 460)">
				<circle r="23" fill="oklch(0.56 0.2 262)" />
				<path
					d="M-11 -9H11V6H-1L-7 12V6H-11Z"
					fill="white"
					strokeLinejoin="round"
				/>
				<circle cx="16" cy="-17" r="8" fill="oklch(0.58 0.23 27)" />
			</g>
		),
		own: <OwnLine y={484}>Got a question? Ask Astrid.</OwnLine>,
		lift: 100,
		foot: [286, 460],
	},
]

/** The store's own product page, before anybody bolted anything to it. */
function ProductPage() {
	return (
		<>
			<rect
				width="320"
				height="496"
				fill={sheet}
				stroke="oklch(0.66 0.07 70)"
			/>
			<text
				x="16"
				y="45"
				fill={ink}
				style={{ fontSize: '15px', fontWeight: 750 }}
			>
				Skerry Enamel
			</text>
			<rect
				x="16"
				y="58"
				width="288"
				height="176"
				fill="oklch(0.92 0.032 150)"
			/>
			<ellipse
				cx="162"
				cy="217"
				rx="64"
				ry="6"
				fill="oklch(0.3 0.04 158 / .2)"
			/>
			<g transform="translate(74 66) scale(.88)">
				<Kettle color={enamel.moss} />
			</g>
			<text
				x="16"
				y="260"
				fill={ink}
				style={{ fontSize: '17px', fontWeight: 700 }}
			>
				Two-quart kettle, moss
			</text>
			<text
				x="304"
				y="260"

				fill={ink}
				style={{ textAnchor: 'end', fontSize: '17px', fontWeight: 700 }}
			>
				$64
			</text>
			{Object.values(enamel).map((color, i) => (
				<circle
					key={color}
					cx={26 + i * 27}
					cy="309"
					r="9"
					fill={color}
					stroke={ink}
					strokeWidth={i === 0 ? 2.5 : 0.75}
				/>
			))}
			<rect x="16" y="332" width="288" height="38" rx="4" fill={ink} />
			<text
				x="160"
				y="356"

				fill={sheet}
				style={{ textAnchor: 'middle', fontSize: '14px', fontWeight: 700 }}
			>
				Add to cart
			</text>
		</>
	)
}

/** Page coordinates to the hero's exploded drawing. */
const origin = [292, 372] as const
const tilt = { ax: 0.86, ay: 0.3, bx: -0.52, by: 0.44 } as const
function project([x, y]: readonly [number, number], lift = 0) {
	return [
		Math.round(origin[0] + x * tilt.ax + y * tilt.bx),
		Math.round(origin[1] + x * tilt.ay + y * tilt.by - lift),
	] as const
}
function plane(lift: number) {
	return `matrix(${tilt.ax} ${tilt.ay} ${tilt.bx} ${tilt.by} ${origin[0]} ${origin[1] - lift})`
}

function ExplodedPage() {
	const left = project([0, 496])
	const front = project([320, 496])
	const right = project([320, 0])
	return (
		<svg
			viewBox="22 0 566 750"
			role="img"
			aria-label="A kettle’s product page lying flat, with eleven app widgets lifted off it like an exploded parts drawing: a countdown, a spin-to-win wheel, wishlist, upsell, reviews, restock alerts, bundles, tabs, returns, loyalty and chat"
			css={explodedCss}
		>
			<g transform={plane(-25)} fill="black" opacity=".12">
				<rect width="320" height="496" />
			</g>
			<path
				d={`M${left.join(' ')} ${front.join(' ')} ${right.join(' ')}v16L${front[0]} ${front[1] + 16} ${left[0]} ${left[1] + 16}Z`}
				fill="oklch(0.66 0.07 70)"
			/>
			<path
				d={`M${front.join(' ')} ${right.join(' ')}v16L${front[0]} ${front[1] + 16}Z`}
				fill="oklch(0.56 0.065 68)"
			/>
			<g transform={plane(0)}>
				<ProductPage />
			</g>
			<g className="threads">
				{storeApps.map((app) => {
					const [x, y] = project(app.foot)
					return (
						<g key={app.id} className="drop">
							<path d={`M${x} ${y}V${y - app.lift}`} />
							<circle cx={x} cy={y} r="3" />
						</g>
					)
				})}
			</g>
			{storeApps.toReversed().map((app, i) => (
				<g
					key={app.id}
					css={liftCss}
					style={
						{
							'--lift': `${app.lift}px`,
							animationDelay: `${0.35 + (storeApps.length - i - 1) * 0.08}s`,
						} as CSSProperties
					}
				>
					<g className="pack">
						<g transform={plane(app.lift)}>{app.widget}</g>
					</g>
				</g>
			))}
		</svg>
	)
}

const total = storeApps.length

/** The product page standing on the shop's own parcel scale. */
function WeighedPage(props: { removed: ReadonlySet<AppId> }) {
	const count = total - props.removed.size
	return (
		<svg
			viewBox="0 0 360 628"
			role="img"
			aria-label={`The kettle’s product page on a parcel scale, weighed down by ${count} of ${total} apps`}
			css={weighedCss}
		>
			<path
				d="M78 522H282L306 622Q307 627 301 627H59Q53 627 54 622Z"
				fill="oklch(0.42 0.075 158)"
			/>
			<circle cx="180" cy="575" r="43" fill="oklch(0.98 0.006 100)" />
			{Array.from({ length: total + 1 }, (_, i) => (
				<path
					key={i}
					d="M180 537V545"
					stroke={ink}
					strokeWidth={i % 11 ? 1.6 : 3}
					transform={`rotate(${-125 + (i * 250) / total} 180 575)`}
				/>
			))}
			<g
				className="moves"
				style={{
					transform: `rotate(${-125 + (count * 250) / total}deg)`,
					transformOrigin: '180px 575px',
				}}
			>
				<path
					d="M180 583V543"
					stroke="oklch(0.55 0.21 27)"
					strokeWidth="3.5"
					strokeLinecap="round"
				/>
			</g>
			<circle cx="180" cy="575" r="5" fill={ink} />
			<g
				className="moves"
				style={{ transform: `translateY(${count * 1.2}px)` }}
			>
				<rect
					x="162"
					y="504"
					width="36"
					height="22"
					fill="oklch(0.6 0.01 200)"
				/>
				<rect
					x="4"
					y="496"
					width="352"
					height="12"
					rx="4"
					fill="oklch(0.72 0.01 200)"
				/>
				<g transform="translate(20 0)">
					<ProductPage />
					{storeApps.map((app) => {
						const gone = props.removed.has(app.id)
						return (
							<g key={app.id}>
								{app.own ? (
									<g className="own" data-on={gone}>
										{app.own}
									</g>
								) : null}
							</g>
						)
					})}
					{storeApps.map((app) => (
						<g
							key={app.id}
							className="widget"
							data-on={!props.removed.has(app.id)}
						>
							{app.widget}
						</g>
					))}
				</g>
			</g>
		</svg>
	)
}

const pile = [
	{
		from: 'Reviews app',
		subject: 'How are you loving your kettle?',
		tone: 'oklch(0.9 0.11 92)',
		turn: '-1.6deg',
		shift: '0%',
	},
	{
		from: 'Loyalty app',
		subject: 'You’ve earned 64 points!',
		tone: 'oklch(0.87 0.06 300)',
		turn: '1.2deg',
		shift: '14%',
	},
	{
		from: 'Upsell app',
		subject: 'Complete the set: mugs, 15% off',
		tone: 'oklch(0.88 0.06 200)',
		turn: '-0.8deg',
		shift: '4%',
	},
	{
		from: 'Restock app',
		subject: 'It’s back! The kettle you just bought',
		tone: 'oklch(0.88 0.09 50)',
		turn: '1.8deg',
		shift: '18%',
	},
	{
		from: 'Returns app',
		subject: 'Reminder: we haven’t received your parcel',
		tone: 'oklch(0.89 0.07 150)',
		turn: '-1.1deg',
		shift: '7%',
	},
] as const

const shelf = [
	{
		name: 'Moss',
		color: enamel.moss,
		count: 14,
		title: 'Fourteen left, six weeks to make more',
		body: 'You sell two a week and the factory needs six. The purchase order gets drafted while there’s still slack, in the format they like, and waits for your yes.',
	},
	{
		name: 'Cream',
		color: enamel.cream,
		count: 3,
		title: 'Three left, kept for exchanges',
		body: 'Somebody’s will arrive chipped, so you never sell the last three. The ad for cream stops spending at that point and the money moves to brick.',
	},
	{
		name: 'Cobalt',
		color: enamel.cobalt,
		count: 0,
		title: 'None left, 46 people asked',
		body: 'The next carton holds 24. The first 24 people on the list hear about it first, and each kettle is held for a day.',
	},
	{
		name: 'Brick',
		color: enamel.brick,
		count: 9,
		title: 'Nine, and they’ve sat since September',
		body: 'A pairing with the slow trivet shows up in your messages, priced above what both cost you to land. Reply yes and it’s on the page.',
	},
] as const

export function Page() {
	const [removed, setRemoved] = useState<ReadonlySet<AppId>>(
		() => new Set<AppId>(['countdown', 'wheel', 'wishlist']),
	)
	const count = total - removed.size
	const toggle = (id: AppId) =>
		setRemoved((current) => {
			const next = new Set(current)
			if (!next.delete(id)) next.add(id)
			return next
		})
	return (
		<ForPage palette={palette}>
			<ForHero
				layout="tableau"
				backdrop={{ src: '/images/for/online-stores.webp', alt: '' }}
				slug="online-stores"
				action="Build a restock button"
				lead="“Tell me when this kettle’s back in blue.” Your AI agent can build that button with Kody. You decide how it looks, who gets notified and what happens next. Keep Shopify for checkout."
				visual={<ExplodedPage />}
			/>

			<ForSection
				tone="panel"
				title="Put the product page on the parcel scale"
				lead="Take an app off and its job stays behind, done by your rule and set in your type. Your agent can also dig out the script tags left in the theme by apps you uninstalled last year."
			>
				<div css={peelCss}>
					<div css={scaleColumnCss}>
						<WeighedPage removed={removed} />
						<div css={scaleNoteCss}>
							<p aria-live="polite">
								{count === 0
									? 'No apps on the page. Nothing went missing.'
									: `${count} ${count === 1 ? 'app' : 'apps'} still on the page`}
							</p>
							<Button
								size="sm"
								onClick={() =>
									setRemoved(
										new Set(count ? storeApps.map((app) => app.id) : []),
									)
								}
							>
								{count ? 'Take them all off' : 'Put all eleven back'}
							</Button>
						</div>
					</div>
					<ul css={rulesCss}>
						{storeApps.map((app) => {
							const gone = removed.has(app.id)
							return (
								<li key={app.id} data-gone={gone}>
									<div>
										<h3>{app.name}</h3>
										<p>{app.say}</p>
									</div>
									<Button
										size="sm"
										variant="secondary"
										aria-label={`${gone ? 'Put back' : 'Take off'}: ${app.name}`}
										onClick={() => toggle(app.id)}
									>
										{gone ? 'Put back' : 'Take off'}
									</Button>
								</li>
							)
						})}
					</ul>
				</div>
			</ForSection>

			<ForSection
				title="“How are you loving it?” Her kettle came chipped."
				lead="Ingrid emailed you a photo on Tuesday. Your returns app heard about it. The other four carried on as if she were delighted."
			>
				<div css={mailCss}>
					<div css={mailSideCss}>
						<h3>Ingrid’s inbox, from five apps</h3>
						<ul css={pileCss}>
							{pile.map((mail) => (
								<li
									key={mail.from}
									style={{
										background: mail.tone,
										rotate: mail.turn,
										marginLeft: mail.shift,
									}}
								>
									<span>{mail.from}</span>
									<b>{mail.subject}</b>
								</li>
							))}
						</ul>
					</div>
					<div css={mailSideCss}>
						<h3>Ingrid’s inbox, from your shop</h3>
						<div css={replyCss}>
							<svg viewBox="0 0 200 172" aria-hidden="true">
								<Kettle color={enamel.moss} />
								<path
									d="M120 162 128 146 137 151 146 141 153 162Z"
									fill="oklch(0.36 0.02 250)"
								/>
							</svg>
							<p>
								Hi Ingrid, that chip’s on us. A new one went out this morning,
								moss again. Keep the old one, they make a good herb pot.
							</p>
							<p>Astrid, Skerry Enamel</p>
						</div>
						<p css={afterCss}>
							Her review request now counts from the second delivery. The
							replacement comes off the moss count in Shopify, and the photo is
							filed with the carrier claim. When a third kettle chips in the
							same box size, you hear about the box.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Every color on the shelf needs a different call"
				lead="You’ve been making these calls on Sunday nights from a stock export. Explain how you’d decide, once, and the shelf gets watched every day."
			>
				<ul css={shelvesCss}>
					{shelf.map((row) => (
						<li key={row.name}>
							<svg
								viewBox="0 0 616 72"
								role="img"
								aria-label={`${row.name}: ${row.count} on the shelf`}
							>
								{Array.from({ length: 14 }, (_, i) => (
									<g
										key={i}
										transform={`translate(${4 + i * 42.5} 10) scale(.31)`}
									>
										{i < row.count ? <Kettle color={row.color} /> : null}
									</g>
								))}
								<rect y="62" width="616" height="10" className="plank" />
							</svg>
							<div>
								<h3>{row.title}</h3>
								<p>{row.body}</p>
							</div>
						</li>
					))}
				</ul>
			</ForSection>

			<ForSection
				title="The part of the Shopify bill that isn’t Shopify"
				lead="These are good apps, built to suit any store that installs them. Several charge by orders or alerts, so your best month is also their best month."
			>
				<ForLedger
					rows={[
						{
							name: 'Loop Returns',
							price:
								'Returns: starting at $340 per month, up to 1,000 returns annually',
							job: 'Return portal, exchanges, store credit',
							instead:
								'Your return policy, applied by reading the message and the photo. Exchanges check the shelf before they’re promised.',
						},
						{
							name: 'Rebuy',
							price:
								'Cart & Merchandising: $89 per month at 1,000 monthly orders',
							job: 'Cart suggestions, bundles, upsells',
							instead:
								'The pairings you’d make at a market stall, drawn from what you have and what you paid for it.',
						},
						{
							name: 'Smile.io',
							price:
								'Standard: $79 per month, monthly billing, 1,000 monthly orders',
							job: 'Points, rewards, referrals',
							instead:
								'A thank-you your regulars understand without a page explaining it.',
						},
						{
							name: 'Amp Back in Stock',
							price: 'Starter: $19 per month, 500 notifications a month',
							job: 'Restock alerts and preorders',
							instead:
								'Alerts that know the carton size, so 46 people don’t race for 24 kettles.',
						},
						{
							name: 'Judge.me',
							price: 'Awesome: $15 per month',
							job: 'Review requests, photos, widgets',
							instead:
								'Requests that skip anyone with an open problem, and stars drawn in your own theme.',
						},
					]}
					keep={[
						'Shopify',
						'Shopify Payments',
						'Klaviyo',
						'Your carrier accounts',
						'Google Merchant Center',
						'QuickBooks or Xero',
					]}
					keepNote="Checkout, orders and stock counts stay in Shopify, and your email list stays on the sender it’s warmed up on. Your software reads from them and writes back to them."
					sources={[
						{ label: 'Loop Returns', href: 'https://loopreturns.com/pricing/' },
						{ label: 'Rebuy', href: 'https://rebuyengine.com/pricing' },
						{ label: 'Smile.io', href: 'https://smile.io/pricing' },
						{
							label: 'Amp Back in Stock',
							href: 'https://apps.shopify.com/back-in-stock',
						},
						{ label: 'Judge.me', href: 'https://apps.shopify.com/judgeme' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="online-stores"
				title="Start with one sold-out item"
				growth="Tell your agent what should happen after checkout. The same order history can guide reorders and stop a review request when a customer reports a chipped kettle."
				prompt="Make a restock form for this product that matches my theme. Save the color each shopper picked. Preview the alert with a test address before we go live."
				requirements="Confirm the Shopify store, theme copy, variant IDs, stock source, opt-in wording and notification policy. Save consent per email and variant. Watch for sellable stock changing from zero to positive. Include removal from the list and keep checkout untouched."
				testCase="Use a test address and restock the wrong color, then the right one twice. Show one preview for the requested color and none after unsubscribe. Keep all sends and live theme changes disabled."
			/>
		</ForPage>
	)
}

const settle = keyframes({
	from: { transform: 'translateY(var(--lift))' },
	'80%': { transform: 'translateY(-3px)' },
})
const appear = keyframes({ from: { opacity: 0 } })

const liftCss: CSSObject = {
	filter:
		'drop-shadow(0 3px 0 rgb(35 30 20 / .18)) drop-shadow(0 9px 5px rgb(30 18 10 / .10))',
	animation: `${settle} 1.1s cubic-bezier(.2, .9, .25, 1) backwards`,
}
const pack = keyframes({
	from: { transform: 'translateY(0)' },
	to: { transform: 'translateY(var(--lift))' },
})
const explodedCss: CSSObject = {
	viewTimelineName: '--shop',
	'@supports (animation-timeline: view())': {
		'& .pack': {
			animation: `${pack} linear both`,
			animationTimeline: '--shop',
			animationRange: 'exit 0% exit 58%',
		},
		'& .threads': {
			animation: `${appear} linear reverse both`,
			animationTimeline: '--shop',
			animationRange: 'exit 0% exit 30%',
		},
	},
	display: 'block',
	width: '100%',
	height: 'auto',
	fontFamily: 'var(--font-display)',
	background:
		'radial-gradient(ellipse 62% 45% at 51% 61%,rgb(255 236 206 / .16),transparent)',
	'& .drop': {
		animation: `${appear} .6s ease 1.5s backwards`,
		'& path': {
			stroke: '#ffe9bd',
			strokeWidth: 1.3,
			strokeDasharray: '2 5',
			strokeLinecap: 'round',
		},
		'& circle': { fill: 'oklch(0.6 0.02 80)' },
	},
}

const peelCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.15fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.75))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const scaleColumnCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'@media (min-width: 861px)': { position: 'sticky', top: '5rem' },
}
const weighedCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	// Keeps the page and its dial on screen together while the rules scroll.
	maxHeight: 'min(46rem, 78vh)',
	'@media (max-width: 860px)': { maxHeight: 'none' },
	fontFamily: 'var(--font-display)',
	'& .moves': { transition: 'transform .6s cubic-bezier(.3, 1.6, .5, 1)' },
	'& .widget': {
		transition: 'transform .55s ease, opacity .45s ease',
		transformBox: 'fill-box',
		transformOrigin: '0 100%',
	},
	'& .widget[data-on="false"]': {
		opacity: 0,
		transform: 'translate(30px, -46px) rotate(14deg)',
	},
	'& .own': { transition: 'opacity .4s ease .2s' },
	'& .own[data-on="false"]': { opacity: 0 },
}
const scaleNoteCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	justifyContent: 'center',
	gap: `${spacing.sm} ${spacing.lg}`,
	fontWeight: 600,
}
const rulesCss: CSSObject = {
	display: 'grid',
	'& > li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) auto',
		gap: spacing.lg,
		alignItems: 'center',
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
	},
	'& > li > div': { display: 'grid', gap: spacing.xs },
	'& h3': { fontSize: '1.1rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { color: colors.textMuted, lineHeight: 1.45 },
	'& [data-gone="true"] h3': {
		textDecoration: 'line-through',
		textDecorationThickness: '2px',
	},
	'& [data-gone="true"] p': { color: 'var(--for-accent)', fontWeight: 550 },
}

const mailCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 7vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const mailSideCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
}
const pileCss: CSSObject = {
	display: 'grid',
	'& li': {
		display: 'grid',
		width: '80%',
		boxSizing: 'border-box',
		padding: `${spacing.md} ${spacing.lg}`,
		color: 'oklch(0.25 0.03 80)',
		boxShadow: '0 2px 10px -3px rgb(0 0 0 / .35)',
		lineHeight: 1.4,
	},
	'& li + li': { marginTop: `calc(${spacing.xs} * -1)` },
	'& span': { fontSize: '.88rem' },
	'& b': { fontSize: '1.05rem', fontWeight: 650 },
}
const replyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) 7.5rem',
	gap: `${spacing.md} ${spacing.lg}`,
	fontSize: 'clamp(1.2rem, 2vw, 1.45rem)',
	lineHeight: 1.4,
	'& svg': { gridColumn: 2, gridRow: '1 / span 2', width: '100%' },
	'& p': { gridColumn: 1 },
	'& p + p': { fontSize: '1rem', color: 'var(--for-accent)', fontWeight: 600 },
	'@media (max-width: 480px)': {
		gridTemplateColumns: 'minmax(0, 1fr) 5rem',
	},
}
const afterCss: CSSObject = {
	paddingTop: spacing.lg,
	borderTop: '1px solid var(--for-line)',
	color: colors.textMuted,
}

const shelvesCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
		gap: `${spacing.md} clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
		alignItems: 'end',
	},
	'& svg': { display: 'block', width: '100%', height: 'auto' },
	'& .plank': { fill: 'oklch(0.55 0.075 62)' },
	'& li > div': { display: 'grid', gap: spacing.xs },
	'& h3': { fontSize: '1.2rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { color: colors.textMuted, lineHeight: 1.5 },
	'@media (max-width: 760px)': {
		'& li': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}
