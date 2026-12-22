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
	accent: ['oklch(0.42 0.09 242)', 'oklch(0.85 0.12 80)'],
	paper: ['oklch(0.98 0.007 235)', 'oklch(0.195 0.026 255)'],
	panel: ['oklch(0.935 0.02 232)', 'oklch(0.245 0.034 255)'],
}

/** Everything lit from inside a shop shares these two colors. */
const lamp = 'oklch(0.86 0.13 82)'
const ink = 'oklch(0.27 0.035 50)'

type Shop = {
	key: string
	/** Painted on the fascia. */
	sign: string
	trade: string
	rule: string
	wall: string
	paint: string
	upper: ReactNode
	goods: ReactNode
	awning?: readonly [string, string]
	/** Door on the left. */
	flip?: boolean
	reply: string
	quietly: ReadonlyArray<string>
}

/** An upstairs window; some neighbors are home. */
function Sash(props: {
	x: number
	y: number
	w?: number
	h?: number
	lit?: boolean
}) {
	const { x, y, w = 30, h = 46 } = props
	return (
		<g>
			<rect
				x={x - 4}
				y={y + h}
				width={w + 8}
				height="5"
				fill="oklch(0.8 0.02 80)"
			/>
			<rect x={x} y={y} width={w} height={h} fill="oklch(0.3 0.04 255)" />
			{props.lit ? (
				<rect
					x={x}
					y={y}
					width={w}
					height={h}
					fill={lamp}
					className="glow"
					opacity=".9"
				/>
			) : null}
			<path
				d={`M${x} ${y + h / 2}h${w}M${x + w / 2} ${y}v${h}`}
				stroke="oklch(0.8 0.02 80)"
				strokeWidth="2.5"
			/>
			<rect
				x={x}
				y={y}
				width={w}
				height={h}
				fill="none"
				stroke="oklch(0.8 0.02 80)"
				strokeWidth="3"
			/>
		</g>
	)
}

function Loaf(props: { x: number; y: number; dark?: boolean }) {
	return (
		<g transform={`translate(${props.x} ${props.y})`}>
			<path
				d="M0 0C-3-17 6-21 14-21S31-17 28 0Z"
				fill={props.dark ? 'oklch(0.4 0.07 50)' : 'oklch(0.58 0.11 58)'}
			/>
			<path
				d="M7-6 11-15M14-6 18-15M21-6 24-13"
				stroke="oklch(0.86 0.07 78)"
				strokeWidth="2"
				strokeLinecap="round"
			/>
		</g>
	)
}

function Boot(props: { x: number; y: number; color: string }) {
	return (
		<g transform={`translate(${props.x} ${props.y})`}>
			<path
				d="M2-30H15V-15C17-11 28-12 29-4H2Z"
				fill={props.color}
				strokeLinejoin="round"
			/>
			<path d="M1-4H30V0H12L11-1.5V0H1Z" fill={ink} />
			<path
				d="M12-25H16M12-20H16M13-15H18"
				stroke="oklch(0.9 0.04 80)"
				strokeWidth="1.6"
			/>
		</g>
	)
}

const flowerColors = [
	'oklch(0.62 0.17 15)',
	'oklch(0.96 0.03 90)',
	'oklch(0.55 0.13 300)',
] as const

const shops: ReadonlyArray<Shop> = [
	{
		key: 'framer',
		sign: 'Pell Framing',
		trade: 'The framer',
		rule: 'No prices over the phone. Bring it in.',
		wall: 'oklch(0.44 0.07 38)',
		paint: 'oklch(0.33 0.05 160)',
		upper: (
			<>
				<path d="M0 62H200V184H0Z" fill="oklch(0.44 0.07 38)" />
				<path d="M0 54H200V66H0Z" fill="oklch(0.76 0.03 75)" />
				<path
					d="M10 66v7M30 66v7M50 66v7M70 66v7M90 66v7M110 66v7M130 66v7M150 66v7M170 66v7M190 66v7"
					stroke="oklch(0.76 0.03 75)"
					strokeWidth="6"
				/>
				<Sash x={34} y={102} />
				<Sash x={85} y={102} lit />
				<Sash x={136} y={102} />
			</>
		),
		goods: (
			<g fill="none">
				<path d="M42 222V230M88 222V234M120 222V240" stroke={ink} />
				<rect
					x="22"
					y="231"
					width="40"
					height="52"
					fill="oklch(0.93 0.02 90)"
					stroke="oklch(0.36 0.07 45)"
					strokeWidth="6"
				/>
				<path
					d="M29 271 40 255 48 264 55 257V275H29Z"
					fill="oklch(0.5 0.08 200)"
				/>
				<rect
					x="75"
					y="236"
					width="26"
					height="26"
					fill="oklch(0.72 0.11 30)"
					stroke={ink}
					strokeWidth="4"
				/>
				<circle cx="120" cy="254" r="11" fill="oklch(0.92 0.02 220)" />
				<circle
					cx="120"
					cy="254"
					r="12"
					stroke="oklch(0.5 0.1 70)"
					strokeWidth="4"
				/>
				<rect
					x="78"
					y="277"
					width="50"
					height="37"
					stroke="oklch(0.42 0.08 60)"
					strokeWidth="5"
				/>
				<rect x="86" y="285" width="34" height="21" stroke={ink} />
				<path d="M24 316V296H66M66 296V316M24 303H66" stroke={ink} />
			</g>
		),
		reply:
			'We’d love to see it. We only price with the piece on the table, because the glass and the mat change everything. Thursday after two is quiet. Shall I keep you fifteen minutes?',
		quietly: [
			'No number was given, because you never give one',
			'Checked the molding on the shelf before saying anything about Saturday',
			'Thursday at 2:15 is penciled into your calendar',
		],
	},
	{
		key: 'baker',
		sign: 'Tully’s Bread',
		trade: 'The baker',
		rule: 'One rye stays behind the counter for Mr. Okafor until noon.',
		wall: 'oklch(0.74 0.05 75)',
		paint: 'oklch(0.4 0.1 25)',
		awning: ['oklch(0.93 0.02 80)', 'oklch(0.55 0.14 28)'],
		flip: true,
		upper: (
			<>
				<path d="M148 28H170V74H148Z" fill="oklch(0.42 0.06 35)" />
				<path d="M0 184V104L100 38 200 104V184Z" fill="oklch(0.74 0.05 75)" />
				<path
					d="M-4 108 100 39 204 108"
					fill="none"
					stroke="oklch(0.34 0.03 255)"
					strokeWidth="9"
				/>
				<circle
					cx="100"
					cy="82"
					r="11"
					fill="oklch(0.3 0.04 255)"
					stroke="oklch(0.9 0.02 80)"
					strokeWidth="3"
				/>
				<Sash x={50} y={117} lit />
				<Sash x={120} y={117} />
			</>
		),
		goods: (
			<g>
				<path d="M12 270H136M12 308H136" stroke={ink} strokeWidth="4" />
				<Loaf x={20} y={268} />
				<Loaf x={56} y={268} />
				<Loaf x={92} y={268} />
				<Loaf x={20} y={306} />
				<Loaf x={98} y={306} dark />
				<path d="M58 306V288H82V306Z" fill="oklch(0.94 0.03 85)" />
				<path d="M58 288 62 284H78L82 288" fill="oklch(0.84 0.05 80)" />
				<path d="M112 287V278" stroke={ink} strokeWidth="1.5" />
				<path d="M103 266H123V280H103Z" fill="oklch(0.97 0.01 90)" />
				<path d="M106 271H120M106 275H115" stroke={ink} strokeWidth="1.5" />
			</g>
		),
		reply:
			'$7 a loaf, and Saturday’s fine as long as you tell me by Thursday at eight. I mix on Friday, and once it’s mixed it’s mixed.',
		quietly: [
			'Two loaves went onto Friday’s mix sheet',
			'Mr. Okafor’s rye still isn’t for sale',
			'No deposit asked for, because you’ve never wanted one for bread',
		],
	},
	{
		key: 'cobbler',
		sign: 'Heel & Welt',
		trade: 'The cobbler',
		rule: 'If we can’t save them, you don’t pay for the bad news.',
		wall: 'oklch(0.5 0.03 235)',
		paint: 'oklch(0.3 0.04 250)',
		upper: (
			<>
				<path
					d="M136 28A17 17 0 1 0 154 46A14 14 0 0 1 136 28Z"
					fill="oklch(0.95 0.03 90)"
				/>
				<path d="M0 118H200V184H0Z" fill="oklch(0.5 0.03 235)" />
				<path d="M0 112H200V122H0Z" fill="oklch(0.36 0.03 245)" />
				<Sash x={28} y={134} w={44} h={34} lit />
				<path
					d="M150 132V126M190 126H146"
					stroke={ink}
					strokeWidth="3"
					fill="none"
				/>
				<path
					d="M154 129H171V149C174 155 190 153 191 164H154Z"
					fill="oklch(0.78 0.11 75)"
				/>
				<path d="M153 164H192V170H168L166 167V170H153Z" fill={ink} />
			</>
		),
		goods: (
			<g>
				<path d="M12 264H136M12 308H136" stroke={ink} strokeWidth="4" />
				<Boot x={18} y={262} color="oklch(0.42 0.09 40)" />
				<Boot x={56} y={262} color="oklch(0.34 0.03 250)" />
				<Boot x={96} y={262} color="oklch(0.55 0.11 55)" />
				<Boot x={30} y={306} color="oklch(0.5 0.13 25)" />
				<Boot x={82} y={306} color="oklch(0.44 0.07 140)" />
			</g>
		),
		reply:
			'New heels are $28. Saturday’s full and Tuesday isn’t. If they’re for a wedding or an interview, say so and I’ll stay late.',
		quietly: [
			'Counted the pairs already promised for Saturday',
			'“Wedding” or “interview” in the answer rings your phone',
			'A photo of the soles is attached to the ticket',
		],
	},
	{
		key: 'bikes',
		sign: 'Spoke Lane',
		trade: 'The bike shop',
		rule: 'Kids’ bikes go to the front of the line.',
		wall: 'oklch(0.62 0.07 45)',
		paint: 'oklch(0.42 0.09 235)',
		upper: (
			<>
				<path d="M8 88 24 32H176L192 88Z" fill="oklch(0.36 0.03 255)" />
				<path d="M0 86H200V184H0Z" fill="oklch(0.62 0.07 45)" />
				<path d="M0 82H200V91H0Z" fill="oklch(0.82 0.03 75)" />
				<path d="M44 76V54L57 44 70 54V76Z" fill="oklch(0.82 0.03 75)" />
				<path d="M50 76V57H64V76Z" fill={lamp} className="glow" />
				<path d="M130 76V54L143 44 156 54V76Z" fill="oklch(0.82 0.03 75)" />
				<path d="M136 76V57H150V76Z" fill="oklch(0.3 0.04 255)" />
				<Sash x={26} y={108} w={26} />
				<Sash x={87} y={108} w={26} />
				<Sash x={148} y={108} w={26} lit />
			</>
		),
		goods: (
			<g fill="none" stroke={ink} strokeWidth="3" strokeLinecap="round">
				<circle cx="44" cy="286" r="22" />
				<circle cx="104" cy="286" r="22" />
				<path
					d="M44 264V308M22 286H66M28 270 60 302M60 270 28 302M104 264V308M82 286H126M88 270 120 302M120 270 88 302"
					strokeWidth=".8"
				/>
				<path
					d="M44 286 58 252 72 286ZM58 252H94L72 286M91 244 104 286"
					stroke="oklch(0.5 0.16 28)"
					strokeWidth="4.5"
					strokeLinejoin="round"
				/>
				<path d="M58 252 55 244M48 243H63M91 244 98 239M98 239H106" />
				<circle cx="72" cy="286" r="5" fill={ink} />
			</g>
		),
		reply:
			'A tune-up is $65. If it’s a kid’s bike, yes, it’ll be ready Friday after school. If it’s yours, the first free stand is Tuesday.',
		quietly: [
			'Asked whose bike it is before offering a day',
			'Moved one grown-up’s tune-up to make room, and that grown-up already said fine',
			'Brake pads for a 20-inch wheel are on your next order',
		],
	},
	{
		key: 'upholsterer',
		sign: 'Marsh & Webb',
		trade: 'The upholsterer',
		rule: 'Bring your own fabric. Bring one yard more than you think.',
		wall: 'oklch(0.42 0.05 165)',
		paint: 'oklch(0.72 0.1 78)',
		flip: true,
		upper: (
			<>
				<path
					d="M0 92H36V74H70V56H130V74H164V92H200V184H0Z"
					fill="oklch(0.42 0.05 165)"
				/>
				<path
					d="M0 92H36V74H70V56H130V74H164V92H200"
					fill="none"
					stroke="oklch(0.8 0.04 85)"
					strokeWidth="6"
				/>
				<Sash x={38} y={112} lit />
				<Sash x={132} y={112} lit />
				<rect x="86" y="78" width="28" height="28" fill="oklch(0.8 0.04 85)" />
				<path d="M93 92 100 85 107 92 100 99Z" fill="oklch(0.42 0.05 165)" />
			</>
		),
		goods: (
			<g>
				<path
					d="M42 298V256C42 238 104 238 104 256V298Z"
					fill="oklch(0.5 0.13 22)"
				/>
				<path
					d="M30 304V278C30 266 48 266 48 278V286H98V278C98 266 116 266 116 278V304Z"
					fill="oklch(0.6 0.14 25)"
				/>
				<path
					d="M48 286C60 281 86 281 98 286V294H48Z"
					fill="oklch(0.68 0.13 28)"
				/>
				<path d="M36 304V314M110 304V314" stroke={ink} strokeWidth="5" />
				<g fill={ink}>
					<circle cx="60" cy="258" r="2" />
					<circle cx="73" cy="258" r="2" />
					<circle cx="86" cy="258" r="2" />
					<circle cx="66" cy="269" r="2" />
					<circle cx="80" cy="269" r="2" />
				</g>
				<path d="M18 314V238H26V314Z" fill="oklch(0.46 0.09 235)" />
				<path d="M122 314V230H131V314Z" fill="oklch(0.5 0.09 145)" />
			</g>
		),
		reply:
			'I won’t make Saturday, and I’d rather say so now. Dining seats are about $90 each and I’m three weeks out. Send me a photo of the underside and I’ll firm that up.',
		quietly: [
			'Counted the jobs on your bench to get to three weeks',
			'Worked out the yardage and added your spare yard',
			'The photo lands next to the quote when it comes',
		],
	},
	{
		key: 'florist',
		sign: 'Fern & Daughter',
		trade: 'The florist',
		rule: 'You pick the colors. We pick the flowers.',
		wall: 'oklch(0.82 0.03 85)',
		paint: 'oklch(0.36 0.06 150)',
		awning: ['oklch(0.92 0.02 110)', 'oklch(0.48 0.09 150)'],
		upper: (
			<>
				<path d="M0 108 22 58H178L200 108Z" fill="oklch(0.42 0.05 30)" />
				<path d="M0 106H200V184H0Z" fill="oklch(0.82 0.03 85)" />
				<path d="M78 106V74L100 56 122 74V106Z" fill="oklch(0.9 0.02 85)" />
				<path d="M90 100V78H110V100Z" fill={lamp} className="glow" />
				<Sash x={38} y={124} h={40} />
				<Sash x={130} y={124} h={40} lit />
				<g fill="oklch(0.45 0.09 145)">
					<path d="M0 184V112C10 118 7 130 14 138S10 158 18 166 16 180 22 184Z" />
					<circle cx="13" cy="128" r="6" />
					<circle cx="18" cy="152" r="6" />
					<circle cx="22" cy="172" r="6" />
				</g>
			</>
		),
		goods: (
			<g>
				{[30, 74, 118].map((x, i) => (
					<g key={x} transform={`translate(${x} ${i === 1 ? 312 : 314})`}>
						<path
							d="M-2-24-9-50M0-24V-58M2-24 9-48M0-24-4-44"
							stroke="oklch(0.42 0.09 145)"
							strokeWidth="2.5"
						/>
						<g fill={flowerColors[i]} stroke="oklch(0.27 0.035 50 / .3)">
							<circle cx="-10" cy="-52" r="7" />
							<circle cx="1" cy="-61" r="7.5" />
							<circle cx="10" cy="-49" r="7" />
							<circle cx="-2" cy="-44" r="6" />
						</g>
						<path d="M-13-28H13L9 0H-9Z" fill="oklch(0.5 0.03 235)" />
						<path d="M-13-28H13V-24H-12Z" fill="oklch(0.68 0.03 235)" />
					</g>
				))}
			</g>
		),
		reply:
			'From $55, and yes. Tell me the colors and who it’s for. I choose the stems on Saturday morning from whatever came in looking best.',
		quietly: [
			'Nobody was promised peonies',
			'The colors and the name are on Saturday’s sheet by the sink',
			'If the card says sorry for your loss, it skips the birthday reminders',
		],
	},
]

function Shopfront(props: { shop: Shop; label?: string }) {
	const { shop } = props
	const flip = shop.flip ? 'translate(200 0) scale(-1 1)' : undefined
	return (
		<svg
			viewBox="0 0 200 340"
			css={shopfrontCss}
			{...(props.label
				? { role: 'img', 'aria-label': props.label }
				: { 'aria-hidden': true })}
		>
			<g fill="oklch(0.95 0.03 90)">
				<circle cx="26" cy="22" r="1.5" />
				<circle cx="92" cy="14" r="1.1" />
				<circle cx="178" cy="26" r="1.3" />
			</g>
			{shop.upper}
			<rect y="184" width="200" height="156" fill={shop.paint} />
			<g transform={flip}>
				<rect
					x="12"
					y="222"
					width="124"
					height="94"
					fill="oklch(0.3 0.04 255)"
				/>
				<rect
					x="150"
					y="222"
					width="38"
					height="118"
					fill="oklch(0 0 0 / .22)"
				/>
				<rect
					x="156"
					y="230"
					width="26"
					height="66"
					fill="oklch(0.3 0.04 255)"
				/>
				<g className="glow">
					<rect x="12" y="222" width="124" height="94" fill={lamp} />
					<path
						d="M74 222 122 316H26Z"
						fill="oklch(0.95 0.08 90)"
						opacity=".55"
					/>
					<rect x="156" y="230" width="26" height="66" fill={lamp} />
				</g>
				{shop.goods}
				<rect
					x="12"
					y="222"
					width="124"
					height="94"
					fill="none"
					stroke="oklch(0 0 0 / .35)"
					strokeWidth="3"
				/>
				<circle cx="154" cy="306" r="2.5" fill="oklch(0.82 0.1 82)" />
				<path
					d="M163 247H175V256H163ZM163 247 169 241 175 247"
					fill="oklch(0.97 0.01 90)"
					stroke={ink}
				/>
			</g>
			{shop.awning ? (
				<g>
					{Array.from({ length: 10 }, (_, i) => (
						<path
							key={i}
							d={`M${i * 20} 211H${i * 20 + 20}V226A10 7 0 0 1 ${i * 20} 226Z`}
							fill={shop.awning?.[i % 2]}
						/>
					))}
				</g>
			) : null}
			<rect
				y="184"
				width="200"
				height="28"
				fill={shop.paint}
				stroke="oklch(0 0 0 / .25)"
			/>
			<text
				x="100"
				y="204.5"
				css={signTextCss}
				fill={shop.key === 'upholsterer' ? ink : 'oklch(0.96 0.03 88)'}
			>
				{shop.sign}
			</text>
			<path d="M0 337H200V340H0Z" fill="oklch(0 0 0 / .35)" />
		</svg>
	)
}

function Street() {
	return (
		<ul css={streetCss}>
			{shops.map((shop, i) => (
				<li key={shop.key} style={{ '--i': String(i) } as CSSProperties}>
					<Shopfront shop={shop} />
					<div css={pavementCss}>
						<h2>{shop.trade}</h2>
						<p>{shop.rule}</p>
					</div>
				</li>
			))}
		</ul>
	)
}

/** “The bike shop” reads as “Bike shop” on a button. */
function shortTrade(trade: string) {
	return trade.charAt(4).toUpperCase() + trade.slice(5)
}

/** Rules, drawn on whatever they are written on today. */
const rules = [
	{
		kind: 'tape',
		where: 'Masking tape, on the register',
		text: 'OKAFOR PAYS END OF MONTH',
		title: 'A tab for exactly one person',
		body: 'His purchases gather on a single QuickBooks invoice that goes out on the last working day. Everyone else pays today, and the new kid doesn’t have to know why.',
	},
	{
		kind: 'chalk',
		where: 'Chalkboard, by the door',
		text: 'No rush jobs in December. Funerals, always.',
		title: 'A no that knows its exception',
		body: 'December requests get a January date and a kind reply. If a message mentions a funeral, it skips the reply and your phone rings.',
	},
	{
		kind: 'sticky',
		where: 'Sticky note, on the order book',
		text: 'School says 30.\nMeans 40.\nAsk Maureen.',
		title: 'Maureen’s memory, on Maureen’s day off',
		body: 'School orders get made for forty. The invoice says how many they took.',
	},
	{
		kind: 'tag',
		where: 'Repair tag, in ballpoint',
		text: 'DON’T TEXT\nMrs. Lund. CALL HER.',
		title: 'A reminder with manners',
		body: 'She turns up on your morning call list with what’s ready and what she owes. Everybody else gets a text.',
	},
	{
		kind: 'door',
		where: 'Hanging sign, front door',
		text: 'Closed Tuesdays',
		small: 'except market week',
		title: 'Opening hours that read the town calendar',
		body: 'Your Google listing, your voicemail and the staff schedule all change for market week, and nobody drives over to a locked door.',
	},
	{
		kind: 'card',
		where: 'Index card, taped to the monitor',
		text: 'Over $400? Marguerite looks at it first.',
		title: 'A second pair of eyes, by text',
		body: 'Staff send Marguerite the photo and the price. She answers yes or no from wherever she is, and the quote goes out with her changes in it.',
	},
] as const

const changes = [
	{
		say: '“Close at two on Christmas Eve.”',
		did: 'Google and the voicemail say two. Three late pickups were offered the 23rd.',
	},
	{
		say: '“Okafor’s daughter is on his tab now.”',
		did: 'Same invoice, both names, starting with today’s rye.',
	},
	{
		say: '“Stop letting people book the last half hour.”',
		did: 'The last appointment is now 4:30. The two already booked at five keep theirs.',
	},
] as const

export function Page() {
	const [open, setOpen] = useState(0)
	const shop = shops[open] ?? shops[0]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="small-business"
				layout="stack"
				action="Start with your oddest rule"
				lead="You have rules no software company would think to ask about, and your regulars come back because of them. Tell your agent how your place works. Kody runs the quoting, booking, reminders and reordering by your rules, behind the counter and out of your way."
				visual={<Street />}
			/>

			<ForSection
				title="Every odd rule has a story behind it"
				lead="Somebody got burned once, or somebody was kind once, and it stuck. The apps you rent have no box for it, so it ended up on a scrap of paper. Say it out loud and it becomes software."
			>
				<ul css={rulesCss}>
					{rules.map((rule) => (
						<li key={rule.kind} className={rule.kind}>
							<figure css={scrapWrapCss}>
								<blockquote css={[scrapCss, scrapKinds[rule.kind]]}>
									{rule.text}
									{'small' in rule ? <small>{rule.small}</small> : null}
								</blockquote>
								<figcaption>{rule.where}</figcaption>
							</figure>
							<div css={ruleCopyCss}>
								<h3>{rule.title}</h3>
								<p>{rule.body}</p>
							</div>
						</li>
					))}
				</ul>
			</ForSection>

			<ForSection
				tone="panel"
				title="Six shops, one question, six right answers"
				lead="Every one of them gets this message on a Wednesday. A form would send the same auto-reply from all six doors. Knock on one and see what its own rules say."
			>
				<div css={questionCss}>
					<div css={cornerCss}>
						<Shopfront
							key={shop?.key}
							shop={shop as Shop}
							label={`${shop?.sign}, lit up at dusk`}
						/>
					</div>
					<div css={answerCss}>
						<p css={askedCss}>
							“Hi! How much would it be, and could you do it by Saturday?”
						</p>
						<div role="group" aria-label="Choose a shop" css={doorsCss}>
							{shops.map((option, i) => (
								<Button
									key={option.key}
									size="sm"
									variant={i === open ? 'primary' : 'secondary'}
									aria-pressed={i === open}
									onClick={() => setOpen(i)}
								>
									{shortTrade(option.trade)}
								</Button>
							))}
						</div>
						<div aria-live="polite" css={replyCss}>
							<h3>{shop?.sign} writes back</h3>
							<p className="reply">{shop?.reply}</p>
							<h4>And behind the counter</h4>
							<ul>
								{shop?.quietly.map((line) => (
									<li key={line}>{line}</li>
								))}
							</ul>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="When you flip the sign, there’s one slip to read"
				lead="No login and no dashboard to keep up with. The day arrives as a text, or prints at the register if you like paper, and it only asks about the things that need you."
			>
				<div css={closingCss}>
					<div css={slipShadowCss}>
						<div css={slipCss}>
							<p className="head">Thursday, closed 5:32</p>
							<dl>
								<div>
									<dt>Quotes sent, from your photos</dt>
									<dd>4</dd>
								</div>
								<div>
									<dt>Marguerite said no to</dt>
									<dd>1</dd>
								</div>
								<div>
									<dt>Promised for Saturday</dt>
									<dd>9</dd>
								</div>
								<div>
									<dt>School order, made 40</dt>
									<dd>took 38</dd>
								</div>
								<div>
									<dt>Mrs. Lund, called at 10</dt>
									<dd>coming Fri</dd>
								</div>
								<div>
									<dt>Paper bags, reordered</dt>
									<dd>2 boxes</dd>
								</div>
							</dl>
							<p className="needs">
								<strong>Needs you</strong>
								Ada wants the 14th. That’s your sister’s wedding. Offer her the
								16th?
							</p>
						</div>
					</div>
					<div css={changesCss}>
						<h3>Rules change. Reply to the slip.</h3>
						<p>
							You don’t file a feature request or go hunting through settings.
							You say it the way you’d say it to whoever’s opening tomorrow.
						</p>
						<ul>
							{changes.map((change) => (
								<li key={change.say}>
									<p className="say">{change.say}</p>
									<p>{change.did}</p>
								</li>
							))}
						</ul>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Four subscriptions, and not one has met Mr. Okafor"
				lead="Each of these was built to suit every shop on every street. You pay monthly, then keep the scraps of paper anyway for the parts that are yours."
			>
				<ForLedger
					rows={[
						{
							name: 'Acuity Scheduling',
							price: 'Standard: $34/month, paid monthly',
							job: 'Booking page, reminders, deposits',
							instead:
								'Booking that keeps the slow hour for walk-ins, asks a first-timer two questions and waves your regulars through.',
						},
						{
							name: 'Homebase',
							price: 'Essentials: $30 per location per month, paid monthly',
							job: 'Staff schedules, shift swaps, time tracking',
							instead:
								'A schedule that knows who can open alone, who can’t work beside whom, and that market week needs a third pair of hands.',
						},
						{
							name: 'Jotform',
							price: 'Bronze: $39/month, 25 active forms',
							job: 'Order forms, inquiry forms, signatures',
							instead:
								'Customers send a photo or a sentence. What’s missing gets asked for, and the order lands in the sheet you already use.',
						},
						{
							name: 'Zapier',
							price: 'Team: from $69/month, billed annually, 2,000 tasks',
							job: 'Passing details from one app to the next',
							instead:
								'Your rules talk straight to your register, books and calendar, exceptions included.',
						},
					]}
					keep={[
						'QuickBooks',
						'Square or Stripe',
						'Google Business Profile',
						'Gmail and Calendar',
						'Your payroll',
						'The shop phone number',
					]}
					keepNote="The register still takes the money and your bookkeeper still opens the same books. Kody works through the accounts you have, and what gets built on top belongs to you."
					sources={[
						{
							label: 'Acuity Scheduling',
							href: 'https://acuityscheduling.com/pricing',
						},
						{
							label: 'Homebase',
							href: 'https://www.joinhomebase.com/pricing',
						},
						{ label: 'Jotform', href: 'https://www.jotform.com/pricing/' },
						{ label: 'Zapier', href: 'https://zapier.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="small-business"
				title="Start with the rule you’re tired of explaining"
				prompt="I run a small shop with two part-timers. We use Square, QuickBooks, Gmail and a paper order book. Interview me about the rules we never wrote down: who gets a tab, what we won’t quote without seeing, who has to be phoned. Then take the inquiries sitting in my Gmail this week and draft a reply to each one the way I’d answer it, for me to check."
			/>
		</ForPage>
	)
}

const lightUp = keyframes({ from: { opacity: 0 } })
const shopfrontCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	background:
		'linear-gradient(oklch(0.38 0.08 262), oklch(0.56 0.075 245) 20%, oklch(0.8 0.085 62) 40%)',
	'& .glow': {
		animation: `${lightUp} .5s ease-out backwards`,
		animationDelay: 'calc(var(--i, 0) * .38s + .3s)',
	},
}
const signTextCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: 18,
	textAnchor: 'middle',
	fontWeight: 650,
}
const streetCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
	overflow: 'hidden',
	borderRadius: '.75rem',
	background: 'oklch(0.27 0.03 258)',
	'& > li': { display: 'grid', gridTemplateRows: 'auto 1fr' },
	// Narrow screens turn the corner instead of shrinking the shops.
	'@media (max-width: 1000px)': {
		gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	},
	'@media (max-width: 600px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
}
const pavementCss: CSSObject = {
	// Covers the hairline a fractional-height drawing can leave.
	marginTop: '-1px',
	display: 'grid',
	alignContent: 'start',
	gap: spacing.xs,
	padding: `${spacing.md} ${spacing.md} ${spacing.lg}`,
	// Window light falling across the pavement.
	background:
		'radial-gradient(75% 60% at 42% 0, oklch(0.46 0.07 75), transparent)',
	color: 'oklch(0.96 0.02 85)',
	lineHeight: 1.4,
	'& h2': {
		fontSize: '.95rem',
		fontWeight: 600,
		color: 'oklch(0.9 0.09 85)',
	},
	'& p': { fontSize: '1rem' },
}

const rulesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
	gap: `calc(${spacing['2xl']} * 1.4) ${spacing.xl}`,
	'& > li': {
		display: 'grid',
		gridTemplateRows: '1fr auto',
		alignContent: 'end',
		gap: spacing.lg,
		gridColumn: 'span 4',
	},
	'@media (min-width: 961px)': {
		'& > .tape': { gridColumn: 'span 5' },
		'& > .sticky': { gridColumn: 'span 3' },
	},
	'@media (max-width: 960px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		'& > li': { gridColumn: 'span 1' },
	},
	'@media (max-width: 620px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
	},
}
const scrapWrapCss: CSSObject = {
	display: 'grid',
	alignContent: 'end',
	justifyItems: 'start',
	gap: spacing.md,
	'& figcaption': { fontSize: '.95rem', color: colors.textMuted },
}
const scrapCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontWeight: 600,
	lineHeight: 1.2,
	color: ink,
	textWrap: 'balance',
	whiteSpace: 'pre-line',
	boxShadow: '0 1px 2px rgb(0 0 0 / .14), 0 10px 20px -12px rgb(0 0 0 / .4)',
	'& small': { display: 'block', fontSize: '1rem', fontWeight: 500 },
}
const scrapKinds: Record<(typeof rules)[number]['kind'], CSSObject> = {
	tape: {
		padding: `${spacing.md} ${spacing.xl}`,
		background: 'oklch(0.88 0.06 88)',
		fontSize: 'clamp(1.3rem, 2.2vw, 1.6rem)',
		rotate: '-1.6deg',
		boxShadow: 'none',
		// Torn, not cut.
		clipPath:
			'polygon(0 8%, 1.4% 22%, .3% 38%, 1.6% 55%, .2% 72%, 1.3% 100%, 98.8% 100%, 100% 84%, 98.6% 66%, 99.8% 48%, 98.5% 30%, 99.6% 0, 1% 0)',
	},
	chalk: {
		padding: `${spacing.xl} ${spacing.lg}`,
		background: 'oklch(0.29 0.02 170)',
		border: '9px solid oklch(0.58 0.08 62)',
		color: 'oklch(0.96 0.01 100)',
		fontSize: '1.5rem',
		fontWeight: 500,
		textAlign: 'center',
	},
	sticky: {
		display: 'grid',
		alignContent: 'center',
		width: '13rem',
		maxWidth: '100%',
		aspectRatio: '1',
		boxSizing: 'border-box',
		padding: spacing.lg,
		background: 'oklch(0.91 0.13 100)',
		fontSize: '1.3rem',
		rotate: '2deg',
		borderBottomRightRadius: '2.5rem 1rem',
	},
	tag: {
		position: 'relative',
		padding: `${spacing.xl} ${spacing.lg} ${spacing.xl} calc(${spacing['2xl']} * 1.3)`,
		background: 'oklch(0.85 0.075 65)',
		fontSize: '1.4rem',
		clipPath: 'polygon(1.8rem 0, 100% 0, 100% 100%, 1.8rem 100%, 0 72%, 0 28%)',
		'&::before': {
			content: '""',
			position: 'absolute',
			left: '1rem',
			top: 'calc(50% - .55rem)',
			width: '.7rem',
			height: '.7rem',
			borderRadius: '50%',
			border: '.22rem solid oklch(0.6 0.12 35)',
			background: 'var(--for-paper)',
		},
	},
	door: {
		position: 'relative',
		marginTop: spacing['2xl'],
		padding: `${spacing.lg} ${spacing.xl}`,
		borderRadius: '.5rem',
		background: 'oklch(0.42 0.12 25)',
		color: 'oklch(0.97 0.02 85)',
		fontSize: '1.9rem',
		textAlign: 'center',
		outline: '2px solid oklch(0.97 0.02 85 / .75)',
		outlineOffset: '-8px',
		// The cord it hangs from.
		'&::before': {
			content: '""',
			position: 'absolute',
			left: '22%',
			right: '22%',
			bottom: '100%',
			height: spacing['2xl'],
			background: 'var(--color-text-muted)',
			clipPath:
				'polygon(0 100%, 50% 0, 100% 100%, calc(100% - 3px) 100%, 50% 4px, 3px 100%)',
		},
	},
	card: {
		padding: `${spacing.xl} ${spacing.lg} ${spacing.lg}`,
		background:
			'linear-gradient(transparent 1.6rem, oklch(0.62 0.15 25) 1.6rem calc(1.6rem + 1.5px), transparent calc(1.6rem + 1.5px)), oklch(0.975 0.008 95)',
		fontSize: '1.4rem',
		rotate: '-1deg',
	},
}
const ruleCopyCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.sm,
	maxWidth: '28rem',
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
}

const questionCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 20rem) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 1.6))`,
	alignItems: 'start',
	'@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const cornerCss: CSSObject = {
	overflow: 'hidden',
	borderRadius: '.75rem',
	'@media (max-width: 820px)': { maxWidth: '13rem' },
}
const answerCss: CSSObject = { display: 'grid', gap: spacing.lg }
const askedCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.35rem, 2.6vw, 1.9rem)',
	fontWeight: 600,
	lineHeight: 1.25,
	color: 'var(--for-accent)',
}
const doorsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const replyCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	maxWidth: '40rem',
	// Room for the longest answer, so the page holds still.
	minHeight: '20rem',
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
	'& .reply': { fontSize: '1.2rem', lineHeight: 1.5 },
	'& h4': {
		paddingTop: spacing.md,
		borderTop: '1px solid var(--for-line)',
		fontSize: '1rem',
		fontWeight: 650,
	},
	'& ul': { display: 'grid', gap: spacing.sm, color: colors.textMuted },
}

const closingCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 24rem) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 8vw, calc(${spacing['2xl']} * 2.2))`,
	alignItems: 'center',
	'@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const slipShadowCss: CSSObject = {
	filter: 'drop-shadow(0 14px 16px rgb(0 0 0 / .22))',
}
const slipCss: CSSObject = {
	padding: `${spacing.xl} ${spacing.lg} calc(${spacing.xl} + ${spacing.sm})`,
	background: 'oklch(0.985 0.006 95)',
	color: 'oklch(0.28 0.02 260)',
	fontSize: '.98rem',
	// Torn off against the printer's teeth.
	mask: 'conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% / 14px 100%',
	'& .head': {
		paddingBottom: spacing.md,
		borderBottom: '2px dashed oklch(0.28 0.02 260 / .35)',
		fontFamily: 'var(--font-display)',
		fontSize: '1.3rem',
		fontWeight: 650,
	},
	'& dl': { paddingBlock: spacing.md },
	'& dl > div': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.xs,
	},
	'& dd': {
		fontWeight: 650,
		whiteSpace: 'nowrap',
		fontVariantNumeric: 'tabular-nums',
	},
	'& .needs': {
		paddingTop: spacing.md,
		borderTop: '2px dashed oklch(0.28 0.02 260 / .35)',
	},
	'& strong': { display: 'block', color: 'oklch(0.45 0.14 28)' },
}
const changesCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.6rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted, maxWidth: '36rem' },
	'& ul': { display: 'grid', gap: spacing.lg, paddingTop: spacing.md },
	'& .say': {
		fontSize: '1.2rem',
		fontWeight: 600,
		color: 'var(--for-accent)',
	},
}
