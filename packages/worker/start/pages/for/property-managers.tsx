/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { ReactNode } from 'react'
import { Radio } from '../../components/choice-controls.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	wrapCss,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.43 0.085 220)', 'oklch(0.82 0.09 210)'],
	paper: ['oklch(0.98 0.006 225)', 'oklch(0.185 0.022 250)'],
	panel: ['oklch(0.945 0.014 220)', 'oklch(0.235 0.028 248)'],
}

/** Night scene and hallway colors stay fixed so the drawings read in any theme. */
const ink = {
	sky: 'oklch(0.27 0.06 262)',
	skyLow: 'oklch(0.37 0.07 255)',
	brick: 'oklch(0.44 0.075 32)',
	brickLine: 'oklch(0.37 0.065 32)',
	slab: 'oklch(0.68 0.02 70)',
	room: 'oklch(0.33 0.045 258)',
	roomAlt: 'oklch(0.36 0.04 245)',
	shape: 'oklch(0.45 0.045 255)',
	shapeLight: 'oklch(0.56 0.045 250)',
	lit: 'oklch(0.89 0.09 88)',
	litDeep: 'oklch(0.79 0.1 80)',
	wood: 'oklch(0.55 0.08 60)',
	woodDark: 'oklch(0.4 0.06 55)',
	cream: 'oklch(0.95 0.025 90)',
	water: 'oklch(0.7 0.12 230)',
	copper: 'oklch(0.76 0.13 58)',
	dark: 'oklch(0.23 0.03 260)',
	skin: 'oklch(0.64 0.08 52)',
	coral: 'oklch(0.63 0.15 30)',
}

const drip = keyframes({
	'0%': { transform: 'translateY(0)', opacity: 1 },
	'70%': { transform: 'translateY(22px)', opacity: 1 },
	'100%': { transform: 'translateY(22px)', opacity: 0 },
})
const fill = keyframes({ from: { strokeDashoffset: 1 } })
const dripCss: CSSObject = {
	animation: `${drip} 1.5s ease-in 3 backwards`,
}
const pipeCss: CSSObject = {
	fill: 'none',
	stroke: ink.copper,
	strokeWidth: 6,
	strokeLinejoin: 'round',
	strokeLinecap: 'round',
	strokeDasharray: 1,
	animation: `${fill} 1.6s cubic-bezier(.4, 0, .2, 1) backwards`,
}
const pipeBackCss: CSSObject = {
	fill: 'none',
	stroke: ink.dark,
	strokeWidth: 11,
	strokeLinejoin: 'round',
	strokeLinecap: 'round',
}
const sceneCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	borderRadius: '.75rem',
	'& text': {
		fontFamily: 'var(--font-display)',
		fontWeight: 650,
		fontSize: 19,
		'@media (max-width: 600px)': { fontSize: 26 },
	},
}

function Room(props: {
	col: 0 | 1 | 2
	floor: 1 | 2 | 3 | 4
	wall?: string
	children: ReactNode
}) {
	return (
		<g
			transform={`translate(${162 + props.col * 153} ${72 + (4 - props.floor) * 113})`}
		>
			<rect width="146" height="104" fill={props.wall ?? ink.room} />
			{props.children}
		</g>
	)
}

/** Someone asleep, seen from the side. */
function Bed(props: { x: number; blanket: string }) {
	return (
		<g transform={`translate(${props.x} 0)`}>
			<path d="M0 62h5v42H0zM88 82h5v22h-5z" fill={ink.dark} />
			<rect x="5" y="86" width="83" height="10" fill={ink.shapeLight} />
			<rect x="8" y="77" width="24" height="10" rx="5" fill={ink.cream} />
			<circle cx="24" cy="75" r="7" fill={ink.dark} />
			<path
				d="M29 87c3-17 17-18 26-14 9 3 14 0 21 3 8 3 12 6 12 11v5H29z"
				fill={props.blanket}
			/>
		</g>
	)
}

function NightWindow(props: { x: number; y: number }) {
	return (
		<g transform={`translate(${props.x} ${props.y})`}>
			<rect width="34" height="38" fill={ink.skyLow} />
			<path
				d="M17 0v38M0 19h34"
				stroke={ink.shapeLight}
				strokeWidth="2.5"
				fill="none"
			/>
			<rect
				width="34"
				height="38"
				fill="none"
				stroke={ink.shapeLight}
				strokeWidth="3"
			/>
		</g>
	)
}

/** Eleven at night: one lit kitchen, and copper lines to everyone involved. */
function Building() {
	return (
		<svg
			viewBox="0 0 640 620"
			role="img"
			aria-label="An apartment building cut open at night. Water is leaking under the sink in unit 3B. Copper pipes run from that kitchen to the plumber’s van, the owner’s house and the ledger in the office, while the neighbors sleep."
			css={sceneCss}
		>
			<rect width="640" height="620" fill={ink.sky} />
			<circle cx="72" cy="78" r="25" fill={ink.cream} />
			<circle cx="83" cy="70" r="22" fill={ink.sky} />
			<path
				d="M32 168h3M122 34h3M120 142h3M612 26h3M136 236h2"
				stroke={ink.cream}
				strokeWidth="3"
				strokeLinecap="round"
			/>
			<path
				d="M0 356C38 332 92 330 160 356V540H0Z"
				fill="oklch(0.32 0.05 235)"
			/>

			{/* Owner's house on the hill */}
			<path
				d="M34 292h64v52H34z"
				fill={ink.shape}
				stroke={ink.dark}
				strokeWidth="2"
			/>
			<path d="M26 294 66 260l40 34z" fill={ink.dark} />
			<path d="M44 304h15v15H44z" fill={ink.skyLow} />
			<path d="M72 310h14v34H72z" fill={ink.woodDark} />
			<text x="28" y="246" fill={ink.cream}>
				Owner
			</text>

			{/* Shell */}
			<path d="M146 58h480v480H146z" fill={ink.brick} />
			<path
				d="M146 58h480M150 172h8M150 188h8M150 280h8M150 296h8M150 404h8M150 420h8M618 120h6M618 136h6M618 250h6M618 266h6M618 370h6M618 480h6"
				stroke={ink.brickLine}
				strokeWidth="4"
			/>
			<path d="M138 48h496v14H138z" fill={ink.slab} />
			<path d="M540 20h26v28h-26zM535 14h36v8h-36z" fill={ink.brickLine} />
			{[1, 2, 3].map((n) => (
				<rect
					key={n}
					x="154"
					y={63 + n * 113}
					width="466"
					height="9"
					fill={ink.slab}
				/>
			))}

			<Room col={0} floor={4}>
				<NightWindow x={96} y={18} />
				<Bed x={18} blanket={ink.shapeLight} />
			</Room>
			<Room col={1} floor={4} wall="oklch(0.42 0.06 235)">
				<path d="M4 104 24 50 104 26v78z" fill="oklch(0.52 0.07 225)" />
				<path d="M8 84h28v20H8z" fill={ink.dark} />
				<path d="M10 52h5v31h-5z" fill="oklch(0.86 0.06 215)" />
				<circle cx="96" cy="62" r="8" fill={ink.dark} />
				<circle cx="118" cy="65" r="7.5" fill={ink.dark} />
				<path
					d="M82 104V78q0-7 7-7h38q7 0 7 7v26zM76 88h64v16H76z"
					fill={ink.shape}
				/>
			</Room>
			<Room col={2} floor={4} wall={ink.roomAlt}>
				<path
					d="M18 16h58v42q-8 5-14 0t-15 2-15-4-14 2z"
					fill={ink.shapeLight}
				/>
				<path
					d="m92 104 16-76h6l16 76M97 84h29M101 66h21M104 48h14"
					stroke={ink.litDeep}
					strokeWidth="4"
					fill="none"
				/>
				<path d="M44 88h22l-3 16H47z" fill={ink.cream} />
				<path d="M44 88q11-13 22 0" stroke={ink.cream} fill="none" />
			</Room>

			<Room col={0} floor={3}>
				<NightWindow x={18} y={24} />
				<path
					d="M27 62V51q-6-7-3-14l5 4h6l5-4q3 7-2 13 7 5 5 12z"
					fill={ink.dark}
				/>
				<path d="M14 62h42v5H14z" fill={ink.shapeLight} />
				<path
					d="M82 104V66q0-8 8-8h24q8 0 8 8v38zM76 80h12v24H76zM116 80h12v24h-12z"
					fill={ink.shape}
				/>
			</Room>
			<Kitchen />
			<Room col={2} floor={3}>
				<path
					d="M72 12v16M52 34q20-12 40 0M52 34v9M72 28v14M92 34v9"
					stroke={ink.shapeLight}
					strokeWidth="2.5"
					fill="none"
				/>
				<path
					d="M50 46h6M69 45h6M89 46h6"
					stroke={ink.litDeep}
					strokeWidth="6"
					strokeLinecap="round"
				/>
				<path
					d="M36 66v38M108 66v38M36 70h72M36 94h72M48 70v24M60 70v24M72 70v24M84 70v24M96 70v24"
					stroke={ink.shapeLight}
					strokeWidth="3.5"
					fill="none"
				/>
			</Room>

			<Room col={0} floor={2} wall={ink.roomAlt}>
				<path d="M58 104 78 44h22l20 60z" fill={ink.litDeep} opacity=".28" />
				<path d="M78 44h22l-5-17H83z" fill={ink.lit} />
				<path d="M89 44v60M80 103h18" stroke={ink.dark} strokeWidth="3" />
				<path
					d="M22 104V62q0-8 8-8h12q8 0 8 8v18h22v24z"
					fill="oklch(0.5 0.09 155)"
				/>
				<circle cx="50" cy="52" r="8" fill={ink.skin} />
				<path
					d="M44 62h13l8 18h12v20h-7V88H48z"
					fill={ink.coral}
					stroke={ink.coral}
					strokeWidth="3"
					strokeLinejoin="round"
				/>
				<path d="m62 66 11-5v13l-11 4z" fill={ink.cream} />
			</Room>
			<Room col={1} floor={2}>
				<NightWindow x={14} y={16} />
				<Bed x={40} blanket="oklch(0.5 0.08 165)" />
			</Room>
			<Room col={2} floor={2} wall={ink.roomAlt}>
				<g fill="none" stroke={ink.shapeLight} strokeWidth="3.5">
					<circle cx="40" cy="44" r="17" />
					<circle cx="92" cy="44" r="17" />
					<path d="m40 44 14-22h26l12 22M54 22l12 22 14-22M40 44h26M50 16h9M80 22l-3-8h9" />
				</g>
				<path d="M20 78h38v26H20zM62 84h30v20H62z" fill={ink.wood} />
				<path d="M36 78h6v26h-6zM74 84h6v20h-6z" fill={ink.litDeep} />
			</Room>

			<Room col={0} floor={1}>
				{[16, 72].map((x) => (
					<g key={x} transform={`translate(${x} 48)`}>
						<rect width="50" height="56" rx="3" fill={ink.shapeLight} />
						<circle
							cx="25"
							cy="32"
							r="15"
							fill={ink.dark}
							stroke={ink.cream}
							strokeWidth="3"
						/>
						<path d="M6 8h16M38 8h6" stroke={ink.cream} strokeWidth="3" />
					</g>
				))}
				<path d="M20 24h100" stroke={ink.shapeLight} strokeWidth="3" />
			</Room>
			<Room col={1} floor={1} wall="oklch(0.62 0.07 80)">
				<path
					d="M20 28h46v76H20z"
					fill={ink.sky}
					stroke={ink.woodDark}
					strokeWidth="5"
				/>
				<path
					d="M43 28v76M38 64v12M48 64v12"
					stroke={ink.woodDark}
					strokeWidth="4"
				/>
				<path d="M84 32h48v44H84z" fill={ink.slab} />
				<path
					d="M84 47h48M84 62h48M96 32v44M108 32v44M120 32v44"
					stroke={ink.woodDark}
					strokeWidth="2"
				/>
			</Room>
			<Room col={2} floor={1} wall="oklch(0.5 0.06 235)">
				<text x="12" y="28" fill={ink.cream}>
					Ledger
				</text>
				<path
					d="M10 74h126v7H10zM18 81h6v23h-6zM122 81h6v23h-6z"
					fill={ink.woodDark}
				/>
				<path
					d="M74 71q-15-8-30-2V47q15-5 30 3 15-8 30-3v22q-15-6-30 2z"
					fill={ink.cream}
					stroke={ink.woodDark}
					strokeWidth="2"
				/>
				<path
					d="M74 50v21M50 54q9-2 18 2M50 61q9-2 18 2M80 56q9-4 18-2M80 63q9-4 18-2"
					stroke={ink.woodDark}
					strokeWidth="2"
					fill="none"
				/>
			</Room>

			{/* Street and van */}
			<path d="M0 538h640v82H0z" fill={ink.dark} />
			<path d="M0 538h640v9H0z" fill={ink.slab} />
			<path
				d="M250 592h40M330 592h40M410 592h40M490 592h40M570 592h40"
				stroke={ink.shapeLight}
				strokeWidth="4"
			/>
			<path d="m186 566 104 14v18l-104-8z" fill={ink.lit} opacity=".3" />
			<path
				d="M22 592V522q0-8 8-8h94q6 0 10 5l24 28 26 8q8 3 8 11v26z"
				fill={ink.cream}
			/>
			<path d="M118 526h7l19 22h-26z" fill={ink.skyLow} />
			<path d="M182 562h9v11h-9z" fill={ink.lit} />
			<path d="M22 578h170v14H22z" fill={ink.coral} />
			<circle
				cx="58"
				cy="594"
				r="15"
				fill={ink.dark}
				stroke={ink.slab}
				strokeWidth="5"
			/>
			<circle
				cx="154"
				cy="594"
				r="15"
				fill={ink.dark}
				stroke={ink.slab}
				strokeWidth="5"
			/>
			<text x="30" y="571" fill={ink.dark}>
				Plumber
			</text>

			{/* The lines */}
			{[
				'M400 292V293H311V293H124V326H100',
				'M400 292V293H311V500H70V512',
				'M400 292V293H461V452H542V452H542V466',
			].map((d, i) => (
				<g key={d}>
					<path d={d} css={pipeBackCss} />
					<path
						d={d}
						pathLength={1}
						css={pipeCss}
						style={{ animationDelay: `${0.5 + i * 0.35}s` }}
					/>
				</g>
			))}
		</svg>
	)
}

function Kitchen() {
	return (
		<Room col={1} floor={3} wall={ink.lit}>
			<path
				d="M70 8h68v26H70zM104 8v26"
				fill={ink.litDeep}
				stroke={ink.wood}
				strokeWidth="2"
			/>
			<path
				d="M58 58h84v7H58z"
				fill={ink.cream}
				stroke={ink.wood}
				strokeWidth="1.5"
			/>
			<path d="M64 65h74v35H64z" fill={ink.woodDark} />
			<path d="M118 65h20v35h-20z" fill={ink.wood} />
			<path d="m64 65-12 5v34l12-4z" fill={ink.wood} />
			<path
				d="M92 58V45q0-8 8-8t8 8v3"
				fill="none"
				stroke={ink.shape}
				strokeWidth="4.5"
				strokeLinecap="round"
			/>
			<path
				d="M90 65v9q0 7 7 7t7-7h9"
				fill="none"
				stroke={ink.slab}
				strokeWidth="5"
			/>
			<path d="M52 101q22-6 52-3 17 1 17 6H40q2-3 12-3z" fill={ink.water} />
			<path d="M97 80q-5 7 0 8 5-1 0-8z" fill={ink.water} css={dripCss} />
			{/* Juno, taking the photo */}
			<path d="M22 72h7l1 32h-8zM32 72h7l1 32h-8z" fill={ink.dark} />
			<path d="M20 47q0-8 8-8h6q8 0 8 8v28H20z" fill={ink.coral} />
			<path
				d="M36 47 48 56l8-8"
				fill="none"
				stroke={ink.coral}
				strokeWidth="6"
				strokeLinejoin="round"
				strokeLinecap="round"
			/>
			<circle cx="32" cy="29" r="9" fill={ink.skin} />
			<path d="M22 34q-3-16 10-16 9 0 9 8-7-1-10-4-1 8-4 13z" fill={ink.dark} />
			<rect
				x="54"
				y="37"
				width="7"
				height="13"
				rx="1.5"
				fill={ink.dark}
				transform="rotate(12 57 43)"
			/>
		</Room>
	)
}

const heroVisualCss: CSSObject = { display: 'grid', gap: spacing.lg }
const crewCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.md} ${spacing.xl}`,
	fontSize: '.98rem',
	lineHeight: 1.5,
	'& dt': { fontWeight: 650, color: 'var(--for-accent)' },
	'@media (max-width: 480px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const heroVisual = (
	<div css={heroVisualCss}>
		<Building />
		<dl css={crewCss}>
			<div>
				<dt>Juno, 3B</dt>
				<dd>
					Texts a photo. Gets one back, with the shutoff valve circled. 2B
					downstairs sleeps through it, dry.
				</dd>
			</div>
			<div>
				<dt>Radu, the plumber</dt>
				<dd>
					Gets the photo, the gate code and the part he’ll need before he starts
					the van.
				</dd>
			</div>
			<div>
				<dt>Mr. Varga, the owner</dt>
				<dd>
					The fix is $285, under the $400 he lets you spend without a call. He
					reads about it over coffee.
				</dd>
			</div>
			<div>
				<dt>The ledger</dt>
				<dd>
					Radu’s bill is on 3B in AppFolio, coded to plumbing, with the before
					and after photos.
				</dd>
			</div>
		</dl>
	</div>
)

/* ---------------------------------------------------------------- hallway */

const doors = [
	{
		id: '2a',
		unit: '2A',
		topic: 'Renewal',
		title: 'Ines’s lease is up March 31',
		say: '“Start renewals at 90 days. Show me anyone I’d hate to lose before the number goes out.”',
		result:
			'You see Ines on the short list: four years in, never late, once shoveled the steps herself. You pick $1,595, up $45. The offer goes out with her new lease attached, and if she’s quiet for a week she gets a nudge from your number.',
	},
	{
		id: '1b',
		unit: '1B',
		topic: 'Inspection',
		title: 'You walk it and talk',
		say: '“Tub’s chipped by the drain. Filter’s a 16 by 25 by 1 and it’s filthy. Smoke alarm’s chirping.”',
		result:
			'Each photo is filed by room beside the one from move-in day, so you can see the chip was there in 2023. The alarm battery is on tomorrow’s list, and the filter size is saved, so nobody has to drive over to read it again.',
	},
	{
		id: '3c',
		unit: '3C',
		topic: 'Late rent',
		title: 'Bram is always four days late',
		say: '“Leave Bram alone until the 5th, his check lands on the 4th. Anybody who’s never been late before, I want to call myself.”',
		result:
			'Bram pays on the 4th and never gets the canned warning. The name on your list is 1D, on time for 31 months and silent this one. You call, because that’s the call worth making.',
	},
	{
		id: '4d',
		unit: '4D',
		topic: 'Showings',
		title: '“Hi, is this still available?”',
		say: '“Tours Tuesday after five or Saturday morning, back to back, so I only drive over once.”',
		result:
			'Nine people asked. Nine got an answer, and six took a time. Each one confirms that morning or the slot goes to someone else, so you aren’t standing in an empty kitchen waiting for a no-show.',
	},
	{
		id: '3b',
		unit: '3B',
		topic: 'After the leak',
		title: 'Three days later, somebody checks',
		say: '“After any water, ask for a photo of the cabinet floor on day three. Look at the ceiling below it too.”',
		result:
			'Juno’s cabinet is dry, and so is the ceiling in 2B. The new valve is on the unit’s history with its date and part number, ready for the next plumber who asks what’s behind that door.',
	},
] as const
type DoorId = (typeof doors)[number]['id']

const doorDetails: Record<DoorId, ReactNode> = {
	'2a': (
		<g>
			<circle
				cx="72"
				cy="82"
				r="19"
				fill="none"
				stroke="oklch(0.5 0.1 150)"
				strokeWidth="10"
				strokeDasharray="7 2"
			/>
			<path d="m72 101-11 17 11-6 11 6z" fill={ink.coral} />
		</g>
	),
	'1b': (
		<g>
			<path d="M50 60h44v58H50z" fill={ink.cream} />
			<path d="M62 54h20v10H62z" fill={ink.dark} />
			<path
				d="m56 76 4 4 6-8M56 91l4 4 6-8M56 106l4 4 6-8M72 77h16M72 92h16M72 107h11"
				stroke={ink.dark}
				strokeWidth="2.5"
				fill="none"
			/>
		</g>
	),
	'3c': (
		<g transform="rotate(-7 105 140)">
			<path d="M84 118h42v29H84z" fill={ink.cream} />
			<path
				d="m84 118 21 17 21-17"
				stroke={ink.wood}
				strokeWidth="2"
				fill="none"
			/>
		</g>
	),
	'4d': (
		<g>
			<path d="M46 60h52v42H46z" fill={ink.cream} />
			<path
				d="M56 74h32M56 88h22"
				stroke={ink.coral}
				strokeWidth="6"
				strokeLinecap="round"
			/>
			<path
				d="M109 158v-9q0-7 7-7t7 7v9"
				stroke={ink.slab}
				strokeWidth="4"
				fill="none"
			/>
			<rect x="104" y="157" width="24" height="29" rx="3" fill={ink.dark} />
			<path
				d="M110 165h2M116 165h2M122 165h1M110 173h2M116 173h2M122 173h1"
				stroke={ink.cream}
				strokeWidth="3"
			/>
		</g>
	),
	'3b': (
		<g>
			<path d="M36 232h72v18H36z" fill="oklch(0.78 0.07 215)" />
			<path
				d="M48 232v18M60 232v18M84 232v18M96 232v18"
				stroke={ink.cream}
				strokeWidth="3"
			/>
		</g>
	),
}

function Door(props: { id: DoorId }) {
	return (
		<svg viewBox="0 0 144 268" aria-hidden="true">
			<path d="M4 4h136v264H4z" fill="oklch(0.9 0.02 90)" />
			<path d="M14 14h116v254H14z" fill={ink.lit} />
			<path d="M14 220h116v48H14z" fill={ink.wood} />
			<path d="M74 50h40v50H74z" fill={ink.skyLow} />
			<path d="M94 50v50M74 75h40" stroke={ink.cream} strokeWidth="4" />
			<path
				d="M80 210v-34q0-12 12-12h14q12 0 12 12v34zM70 196q0-7 7-7t7 7v8h30v-8q0-7 7-7t7 7v30H70z"
				fill="oklch(0.55 0.09 190)"
			/>
			<g className="leaf">
				<path d="M14 14h116v254H14z" fill="oklch(0.46 0.1 28)" />
				<path
					d="M30 34h84v96H30zM30 164h84v84H30z"
					fill="none"
					stroke="oklch(0.38 0.085 28)"
					strokeWidth="5"
				/>
				<circle cx="116" cy="150" r="6" fill={ink.litDeep} />
				{doorDetails[props.id]}
			</g>
		</svg>
	)
}

function Hallway() {
	return (
		<section css={hallCss}>
			<div css={[wrapCss, hallHeadCss]}>
				<h2>Knock on any door</h2>
				<p>
					You count your business in doors because every one behaves
					differently. Say how you’d handle each, in the words you’d use with a
					new assistant, and that’s how it gets handled.
				</p>
			</div>
			<fieldset css={doorsFieldCss}>
				<legend css={hiddenCss}>Choose a unit</legend>
				<div css={[wrapCss, doorsCss]}>
					{doors.map((door, index) => (
						<label key={door.id}>
							<Radio
								name="unit"
								id={`unit-${door.id}`}
								defaultChecked={index === 0}
								css={hiddenCss}
							/>
							<span className="unit">
								{door.unit}
								<span>{door.topic}</span>
							</span>
							<Door id={door.id} />
						</label>
					))}
				</div>
			</fieldset>
			<div css={floorCss}>
				<div css={wrapCss}>
					{doors.map((door) => (
						<div key={door.id} className={`story story-${door.id}`}>
							<div>
								<h3>{door.title}</h3>
								<p className="say">{door.say}</p>
							</div>
							<p>{door.result}</p>
						</div>
					))}
				</div>
			</div>
		</section>
	)
}

const hiddenCss: CSSObject = {
	position: 'absolute',
	width: 1,
	height: 1,
	padding: 0,
	overflow: 'hidden',
	clipPath: 'inset(50%)',
	whiteSpace: 'nowrap',
}
const hallText = 'oklch(0.97 0.012 200)'
const hallCss: CSSObject = {
	background: 'oklch(0.36 0.055 205)',
	color: hallText,
	paddingTop: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'& .story': { display: 'none' },
	...Object.fromEntries(
		doors.flatMap(({ id }) => [
			[`&:has(#unit-${id}:checked) .story-${id}`, { display: 'grid' }],
		]),
	),
}
const hallHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)',
	gap: `${spacing.md} ${spacing['2xl']}`,
	alignItems: 'end',
	'& h2': {
		fontSize: 'clamp(2.2rem, 5vw, 3.8rem)',
		fontWeight: 700,
		lineHeight: 1,
		letterSpacing: '-0.035em',
	},
	'& p': { fontSize: '1.12rem' },
	'@media (max-width: 800px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const doorsFieldCss: CSSObject = {
	position: 'relative',
	minWidth: 0,
	margin: 0,
	padding: 0,
	border: 0,
	marginTop: spacing['2xl'],
	// Wainscot along the hallway, behind the doors.
	background:
		'linear-gradient(transparent 58%, oklch(0.62 0.045 205) 58%, oklch(0.62 0.045 205) 59.5%, oklch(0.31 0.05 205) 59.5%)',
}
const doorsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
	gap: `clamp(${spacing.sm}, 5vw, calc(${spacing['2xl']} * 1.4))`,
	'& label': {
		position: 'relative',
		display: 'grid',
		gap: spacing.sm,
		cursor: 'pointer',
	},
	'& svg': { display: 'block', width: '100%', height: 'auto' },
	'& .unit': {
		display: 'grid',
		justifyItems: 'center',
		fontFamily: 'var(--font-display)',
		fontWeight: 700,
		fontSize: '1.3rem',
		lineHeight: 1.3,
		textAlign: 'center',
		'& span': {
			fontFamily: 'inherit',
			fontSize: '1rem',
			fontWeight: 550,
			'@media (max-width: 700px)': { display: 'none' },
		},
	},
	'& .leaf': {
		transformOrigin: '14px 141px',
		transition: 'transform .45s cubic-bezier(.3, 0, .1, 1)',
	},
	'& label:hover .leaf': { transform: 'scaleX(.92) skewY(1deg)' },
	'& input:checked ~ svg .leaf': { transform: 'scaleX(.34) skewY(9deg)' },
	'& input:checked ~ .unit': {
		textDecoration: 'underline',
		textDecorationThickness: 3,
		textUnderlineOffset: '.25em',
	},
	'& input:focus-visible ~ svg': {
		outline: `3px solid ${hallText}`,
		outlineOffset: 4,
	},
}
const floorCss: CSSObject = {
	background: 'oklch(0.27 0.045 215)',
	borderTop: '10px solid oklch(0.62 0.045 205)',
	paddingBlock: `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} * 1.3))`,
	'& .story': {
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
		gap: `${spacing.md} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
		alignItems: 'start',
		alignContent: 'start',
		minHeight: '10.5rem',
		fontSize: '1.1rem',
		'& > div': { display: 'grid', gap: spacing.md },
		'& h3': { fontSize: '1.8rem', fontWeight: 650, lineHeight: 1.15 },
		'& .say': { color: 'oklch(0.89 0.09 88)' },
		'@media (max-width: 800px)': {
			gridTemplateColumns: 'minmax(0, 1fr)',
			minHeight: '25.5rem',
		},
	},
}

/* ------------------------------------------------------------------- turn */

const oldWall = 'oklch(0.82 0.035 85)'
const newWall = 'oklch(0.95 0.018 95)'
const oldCarpet = 'oklch(0.56 0.035 75)'
const newCarpet = 'oklch(0.68 0.03 230)'

const turn: ReadonlyArray<{
	day: string
	title: string
	body: string
	wall: string
	carpet: string
	art: ReactNode
}> = [
	{
		day: 'Mon',
		title: 'Keys back',
		body: 'You film the walk-through. Nine nail holes, a closet door off its track, one couch nobody mentioned.',
		wall: oldWall,
		carpet: oldCarpet,
		art: (
			<g>
				<path
					d="M40 50h2M92 38h2M140 62h2M158 44h2M66 74h2"
					stroke={ink.woodDark}
					strokeWidth="5"
					strokeLinecap="round"
				/>
				<path
					d="M112 92q22-9 40 2M26 108q12 7 26 0"
					stroke="oklch(0.66 0.04 70)"
					strokeWidth="5"
					fill="none"
				/>
				<path
					d="M20 214v-56q0-12 12-12h112q12 0 12 12v56z"
					fill="oklch(0.55 0.09 120)"
				/>
				<path
					d="M10 178q0-8 9-8t9 8v16h120v-16q0-8 9-8t9 8v40H10z"
					fill="oklch(0.47 0.085 120)"
				/>
			</g>
		),
	},
	{
		day: 'Tue',
		title: 'Fix',
		body: 'Hauler at eight, handyman at ten. The closet roller is already on his seat, because it was ordered off the move-out notice.',
		wall: oldWall,
		carpet: oldCarpet,
		art: (
			<g>
				<path
					d="M36 46h16v11H36zM86 34h15v11H86zM134 58h18v11h-18zM60 72h14v10H60z"
					fill={ink.cream}
				/>
				<path d="M56 178h88v36H56z" fill={ink.coral} />
				<path
					d="M80 178v-14h40v14M56 192h88"
					stroke={ink.dark}
					strokeWidth="6"
					fill="none"
				/>
				<path d="M93 186h14v12H93z" fill={ink.litDeep} />
			</g>
		),
	},
	{
		day: 'Wed',
		title: 'Paint',
		body: 'Same white, same eggshell as every unit you run. The painter sends a photo of each wall as he finishes it.',
		wall: oldWall,
		carpet: oldCarpet,
		art: (
			<g>
				<path
					d="M0 0h126v118q-10 9-20 0t-22 7-20-5-20 6-22-6-22 3z"
					fill={newWall}
				/>
				<path
					d="M166 76h12v34h-34v24"
					fill="none"
					stroke={ink.dark}
					strokeWidth="4"
				/>
				<path
					d="M118 66h48v20h-48z"
					fill={ink.cream}
					stroke={ink.dark}
					strokeWidth="4"
				/>
				<path
					d="M144 132v52"
					stroke={ink.wood}
					strokeWidth="9"
					strokeLinecap="round"
				/>
				<path d="M0 206q50-12 100 0t100-2v36H0z" fill={ink.cream} />
			</g>
		),
	},
	{
		day: 'Thu',
		title: 'Carpet',
		body: 'Yesterday’s last photo still had a drop cloth in it. Your agent asked, the cloth came up, and the installer got his go-ahead.',
		wall: newWall,
		carpet: 'oklch(0.73 0.05 75)',
		art: (
			<g>
				<path d="M0 192h112v48H0z" fill={newCarpet} />
				<path d="M112 160h70v66h-70z" fill="oklch(0.62 0.03 230)" />
				<ellipse cx="112" cy="193" rx="16" ry="33" fill={newCarpet} />
				<path
					d="M112 172q9 6 7 22t-12 12-4-19 8 5"
					fill="none"
					stroke="oklch(0.45 0.035 230)"
					strokeWidth="3"
				/>
			</g>
		),
	},
	{
		day: 'Fri',
		title: 'Clean',
		body: 'The cleaner’s text says the locks are changed and the water’s on. She doesn’t find out about either one at the door.',
		wall: newWall,
		carpet: newCarpet,
		art: (
			<g>
				<path
					d="m18 240 18-48M58 240l12-48M98 240l6-48M138 240v-48M180 240l-8-48"
					stroke="oklch(0.75 0.03 230)"
					strokeWidth="15"
				/>
				<path
					d="M160 76h-12v20l-8 100"
					fill="none"
					stroke={ink.dark}
					strokeWidth="6"
					strokeLinejoin="round"
					strokeLinecap="round"
				/>
				<path
					d="M136 122q0-8 8-8h6q8 0 7 8l-6 76h-20z"
					fill="oklch(0.55 0.09 190)"
				/>
				<path d="M112 200q0-8 8-8h34q8 0 8 8v16h-50z" fill={ink.dark} />
				<path d="M118 206h38" stroke={ink.litDeep} strokeWidth="4" />
				<path d="M40 176h42l-6 40H46z" fill={ink.coral} />
				<path
					d="M40 176q21-34 42 0"
					fill="none"
					stroke={ink.dark}
					strokeWidth="3"
				/>
				<path
					d="M46 176q-2-10 8-9 6-9 14 0 11-2 9 9z"
					fill="white"
					stroke="oklch(0.85 0.03 230)"
				/>
			</g>
		),
	},
	{
		day: 'Sat',
		title: 'Tours',
		body: 'New photos replaced the old listing on Friday night. First group’s at nine, and you have one set of keys to bring.',
		wall: newWall,
		carpet: newCarpet,
		art: (
			<g>
				<path d="M52 32h100v104H52z" fill="oklch(0.86 0.07 225)" />
				<path d="M52 112q24-24 50-7t50-9v40H52z" fill="oklch(0.65 0.1 145)" />
				<circle cx="128" cy="56" r="11" fill={ink.lit} />
				<path
					d="M52 32h100v104H52zM102 32v104"
					fill="none"
					stroke="oklch(0.78 0.02 90)"
					strokeWidth="6"
				/>
				<path d="m52 240 26-48h84l34 48z" fill="oklch(0.83 0.05 95)" />
			</g>
		),
	},
]

const turnCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
	rowGap: spacing.xl,
	'& li': { display: 'grid', alignContent: 'start', gap: spacing.md },
	// The extra pixel hides seams between neighboring slices of wall.
	'& svg': { display: 'block', width: 'calc(100% + 1px)', height: 'auto' },
	'& li > div': {
		display: 'grid',
		gap: spacing.xs,
		paddingRight: spacing.lg,
	},
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& h3 span': { color: 'var(--for-accent)' },
	'& p': { fontSize: '.98rem', color: colors.textMuted },
	'@media (max-width: 1000px)': {
		gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	},
	'@media (max-width: 640px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		rowGap: 0,
		'& li': {
			gridTemplateColumns: '7.5rem minmax(0, 1fr)',
			alignItems: 'center',
		},
		'& li > div': { paddingRight: 0, paddingBlock: spacing.md },
		'& svg': { height: '100%', minHeight: '9rem', objectFit: 'cover' },
	},
}

function Turn() {
	return (
		<ol css={turnCss}>
			{turn.map((step) => (
				<li key={step.day}>
					<svg
						viewBox="0 0 200 240"
						preserveAspectRatio="xMidYMid slice"
						aria-hidden="true"
					>
						<rect width="200" height="240" fill={step.wall} />
						<rect y="192" width="200" height="48" fill={step.carpet} />
						<rect y="182" width="200" height="10" fill={ink.cream} />
						<path d="M0 182h200" stroke="oklch(0.78 0.02 90)" />
						{step.art}
					</svg>
					<div>
						<h3>
							<span>{step.day}</span> {step.title}
						</h3>
						<p>{step.body}</p>
					</div>
				</li>
			))}
		</ol>
	)
}

/* -------------------------------------------------------------- statement */

const lines = [
	{
		amount: '$3,200',
		label: 'Rent, 2A and 3B',
		note: 'Both paid in full. 3B came in on the 3rd because the 1st was a Sunday.',
	},
	{
		amount: '− $256',
		label: 'Management, 8%',
		note: 'Same rate as always. It’s $3.60 more than last month because 2A’s new rent started.',
	},
	{
		amount: '− $285',
		label: 'Shutoff valve, 3B',
		note: 'It leaked at eleven at night. The one in 2A is just as old, so Radu can swap it in May for $140 if you’d like.',
	},
]

const sumCss: CSSObject = {
	display: 'grid',
	'& > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 17rem) minmax(0, 13rem) minmax(0, 1fr)',
		gap: `${spacing.xs} ${spacing.xl}`,
		alignItems: 'baseline',
		paddingBlock: spacing.md,
		'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': {
		fontWeight: 650,
		fontSize: '1.1rem',
		'@media (min-width: 861px)': { gridColumn: 2, gridRow: 1 },
	},
	'& .amount': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(2.4rem, 5vw, 3.6rem)',
		fontWeight: 650,
		lineHeight: 1.05,
		letterSpacing: '-0.03em',
		fontVariantNumeric: 'tabular-nums',
		whiteSpace: 'nowrap',
		'@media (min-width: 861px)': {
			gridColumn: 1,
			gridRow: 1,
			textAlign: 'right',
		},
	},
	'& .note': { maxWidth: '34rem', color: colors.textMuted },
	'& .total': {
		marginTop: spacing.sm,
		paddingTop: spacing.lg,
		borderTop: `3px solid ${colors.text}`,
		'& .amount': { color: 'var(--for-accent)' },
	},
}
const ownersCss: CSSObject = {
	maxWidth: '50rem',
	fontSize: '1.12rem',
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="property-managers"
				action="Hand off your after-hours calls"
				lead="You already know what you’d do about water under a sink at 11 p.m. Get the valve shut, send Radu, stay under the owner’s limit. Tell your agent once. It builds the software, and Kody runs it for every door you manage."
				visual={heroVisual}
			/>

			<Hallway />

			<ForSection
				title="“Painter’s done” doesn’t mean 4D is ready for the cleaner"
				lead="At $1,650 a month, every empty day in 4D is $55 of somebody’s rent. The days go missing between trades, when one has finished and the next hasn’t heard. So the handoffs run themselves, off photos of the actual room."
			>
				<Turn />
			</ForSection>

			<ForSection
				tone="panel"
				title="A statement Mr. Varga won’t call you about"
				lead="Owners don’t mind the numbers. They mind a number that moved with nobody saying why. Your software was there when it moved, so it writes the sentence."
			>
				<dl css={sumCss}>
					{lines.map((line) => (
						<div key={line.label}>
							<dt>{line.label}</dt>
							<dd className="amount">{line.amount}</dd>
							<dd className="note">{line.note}</dd>
						</div>
					))}
					<div className="total">
						<dt>In your bank on the 10th</dt>
						<dd className="amount">$2,659</dd>
						<dd className="note">
							Two plumbing repairs this year, against five last year.
						</dd>
					</div>
				</dl>
				<p css={ownersCss}>
					Mr. Varga gets this by email. The Achterberg sisters each want their
					own copy with every receipt. Cosmin lives in Lisbon and only wants a
					text with the last line. You mentioned it once, and month end still
					starts with you reading them all before any go out.
				</p>
			</ForSection>

			<ForSection
				title="You’re paying by the door before anyone’s fixed a faucet"
				lead="Maintenance has one app, leasing has another, and inspections have a third. Each adds its own charge as you take on units. Describe how your office runs and own the software that does it."
			>
				<ForLedger
					rows={[
						{
							name: 'Property Meld',
							price: 'Ops: $2.00 per unit/mo, $300/month minimum',
							job: 'Maintenance requests, vendor scheduling, tenant updates',
							instead:
								'Tenants text a photo to the number they already have. Your vendors get the job in the order you’d call them, and the next one is asked if the first doesn’t pick up.',
						},
						{
							name: 'LeadSimple',
							price: 'One: $199/month with 50 doors, then $2.49 per door',
							job: 'Checklists for renewals, move-outs and new owners',
							instead:
								'Your move-out process, told the way you’d tell a new hire. It does the steps it can and brings you the ones that need a person.',
						},
						{
							name: 'Tenant Turner',
							price:
								'Pro: annual plans starting at $1.17 per unit, or $42.50 per listing',
							job: 'Answering rental inquiries and booking showings',
							instead:
								'Every “still available?” gets a reply and a time that suits your drive, whether you have one vacancy or eleven.',
						},
						{
							name: 'RentCheck',
							job: 'Photo inspections at move-in, move-out and in between',
							instead:
								'Walk and talk. The report writes itself in your room order, with the move-in photo beside today’s.',
						},
					]}
					keep={[
						'AppFolio or Buildium',
						'QuickBooks',
						'Your trust account',
						'Your office number',
					]}
					keepNote="Leases, tenant ledgers and owner money stay in the system your bookkeeper reconciles. Kody works through it, so tenants pay where they always have and call the number on the fridge."
					sources={[
						{
							label: 'Property Meld',
							href: 'https://propertymeld.com/pricing/',
						},
						{ label: 'LeadSimple', href: 'https://www.leadsimple.com/pricing' },
						{
							label: 'Tenant Turner',
							href: 'https://tenantturner.com/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="property-managers"
				title="Decide what counts as an emergency, once"
				prompt="I manage rental units and keep everything in AppFolio. Help me set up after-hours maintenance. When a tenant texts, ask for a photo and work out if it can wait until morning. Running water, no heat and a door that won’t lock can’t. For those, help them find the shutoff, message my vendors in my order until one says yes, and stay under each owner’s spending limit. Start by asking me for my vendor list and those limits, then show me how you’d handle a leak."
			/>
		</ForPage>
	)
}
