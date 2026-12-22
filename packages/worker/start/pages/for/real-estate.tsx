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
	accent: ['oklch(0.46 0.11 62)', 'oklch(0.86 0.13 88)'],
	paper: ['oklch(0.976 0.012 172)', 'oklch(0.205 0.026 190)'],
	panel: ['oklch(0.93 0.03 172)', 'oklch(0.25 0.034 190)'],
}

const trim = 'oklch(0.96 0.01 95)'
const ink = 'oklch(0.27 0.03 200)'
const coat = 'oklch(0.7 0.12 65)'
const ear = 'oklch(0.5 0.1 50)'

/** Daylight glass by day, lamps on in dark mode. */
function Pane(props: { x: number; y: number; w: number; h: number }) {
	const { x, y, w, h } = props
	return (
		<g>
			<rect x={x + 3} y={y + 4} width={w} height={h} fill={ink} opacity=".2" />
			<rect x={x} y={y} width={w} height={h} fill={trim} />
			<rect
				x={x + 3}
				y={y + 3}
				width={w - 6}
				height={h - 6}
				className="glass"
			/>
			<path
				d={`M${x + 3} ${y + 3}h${w - 6}L${x + 3} ${y + h - 7}Z`}
				fill="white"
				opacity=".18"
			/>
			<path
				d={`M${x + w / 2} ${y}V${y + h}M${x} ${y + h / 2}H${x + w}`}
				stroke={trim}
				strokeWidth="2.5"
			/>
		</g>
	)
}

function Door(props: { x: number; y: number; h: number; fill: string }) {
	return (
		<g>
			<rect
				x={props.x - 3}
				y={props.y - 3}
				width="32"
				height={props.h + 3}
				fill={trim}
			/>
			<rect
				x={props.x}
				y={props.y}
				width="26"
				height={props.h}
				fill={props.fill}
			/>
			<circle
				cx={props.x + 21}
				cy={props.y + props.h * 0.55}
				r="2"
				fill={trim}
			/>
		</g>
	)
}

const wag = keyframes({
	from: { transform: 'rotate(-20deg)' },
	to: { transform: 'rotate(20deg)' },
})
function Dog() {
	return (
		<g>
			<path
				d="M11 40C2 40-3 33-1 25"
				css={{
					transformOrigin: '11px 40px',
					animation: `${wag} .22s ease-in-out .8s 10 alternate`,
				}}
				fill="none"
				stroke={coat}
				strokeWidth="5"
				strokeLinecap="round"
			/>
			<path d="M8 44C3 30 9 17 18 13L29 14C31 24 31 34 31 44Z" fill={coat} />
			<path d="M25 24V44H33V41C33 39 31 39 31 38L31 24Z" fill={coat} />
			<ellipse cx="26" cy="8" rx="9.5" ry="8.5" fill={coat} />
			<rect x="29" y="6" width="14" height="8" rx="4" fill={coat} />
			<circle cx="42" cy="8" r="2.4" fill={ink} />
			<circle cx="30" cy="5.5" r="1.5" fill={ink} />
			<path d="M19 1C11 4 12 15 17 18C23 16 24 7 23 2Z" fill={ear} />
			<path
				d="M18 18.5C22 21 27 21 30 18.5"
				fill="none"
				stroke="oklch(0.55 0.17 25)"
				strokeWidth="3"
			/>
		</g>
	)
}

function StudioHouse() {
	return (
		<>
			<path d="M22 96 128 34 178 84V220H22Z" fill="oklch(0.46 0.055 205)" />
			<path d="M12 104 128 34 190 96" className="eave" />
			<path d="M128 34V8M116 16H140" stroke="var(--vane)" strokeWidth="2.5" />
			<text x="146" y="21" className="north">
				N
			</text>
			<rect x="46" y="98" width="84" height="84" fill={trim} />
			<rect x="50" y="102" width="76" height="76" className="glass" />
			<path d="M75.3 98V182M100.6 98V182M46 126H130" className="mullion" />
			<path
				d="M70 178 88 118 106 178M88 118V178"
				fill="none"
				stroke="oklch(0.42 0.06 55)"
				strokeWidth="3.5"
			/>
			<rect x="68" y="122" width="40" height="32" fill={trim} />
			<path
				d="M68 146C78 134 88 148 108 134V154H68Z"
				fill="oklch(0.62 0.11 150)"
			/>
			<circle cx="97" cy="130" r="4" fill="oklch(0.75 0.15 65)" />
			<Door x={143} y={164} h={56} fill="oklch(0.8 0.13 85)" />
		</>
	)
}

function CarpetHouse() {
	return (
		<>
			<rect x="142" y="70" width="18" height="44" fill="oklch(0.42 0.06 35)" />
			<path d="M24 134H176V220H24Z" fill="oklch(0.62 0.125 38)" />
			<path d="M8 138 100 76 192 138Z" fill="oklch(0.36 0.035 200)" />
			<path d="M50 138 100 104 150 138Z" fill={trim} />
			<circle cx="100" cy="126" r="7" className="glass" />
			<Pane x={36} y={150} w={34} h={40} />
			<Pane x={130} y={150} w={34} h={40} />
			<Door x={87} y={156} h={64} fill="oklch(0.36 0.06 200)" />
			<path d="M22 138H30V220H22ZM170 138H178V220H170Z" fill={trim} />
			<g transform="translate(22 199)">
				<rect
					y="0"
					width="66"
					height="21"
					rx="10"
					fill="oklch(0.66 0.09 350)"
				/>
				<path
					d="M22 0V21M46 0V21"
					stroke="oklch(0.42 0.08 350)"
					strokeWidth="3"
				/>
				<circle cx="62" cy="10.5" r="10.5" fill="oklch(0.78 0.06 350)" />
				<path
					d="M62 10.5a2 2 0 0 1 3 2a5 5 0 0 1-8-2a6.5 6.5 0 0 1 12-1"
					fill="none"
					stroke="oklch(0.42 0.08 350)"
					strokeWidth="1.8"
				/>
			</g>
		</>
	)
}

function BiscuitHouse() {
	return (
		<>
			<path d="M34 112H166V220H34Z" fill="oklch(0.93 0.018 95)" />
			<path
				d="M34 126H166M34 140H166M34 154H166M34 168H166M34 182H166M34 196H166"
				stroke="oklch(0.84 0.02 95)"
				strokeWidth="1.5"
			/>
			<path d="M22 114 54 58H146L178 114Z" fill="oklch(0.44 0.08 155)" />
			<path d="M80 104V82L100 64 120 82V104Z" fill={trim} />
			<rect x="90" y="82" width="20" height="18" className="glass" />
			<Pane x={46} y={132} w={32} h={40} />
			<Pane x={122} y={132} w={32} h={40} />
			<Door x={87} y={150} h={70} fill="oklch(0.55 0.15 25)" />
			<g fill={trim} stroke="oklch(0.74 0.02 160)" strokeWidth="1">
				<path d="M4 196H78V201H4ZM122 196H196V201H122ZM4 210H78V215H4ZM122 210H196V215H122Z" />
				{[6, 20, 34, 48, 62, 124, 138, 152, 166, 180].map((x) => (
					<path key={x} d={`M${x} 220V190L${x + 5} 184 ${x + 10} 190V220Z`} />
				))}
			</g>
			<g transform="translate(108 177)">
				<Dog />
			</g>
		</>
	)
}

function PianoHouse() {
	return (
		<>
			<path d="M58 40H176V220H58Z" fill="oklch(0.5 0.1 28)" />
			<path d="M50 28H184V42H50Z" fill={trim} />
			<path
				d="M62 42V50M78 42V50M94 42V50M110 42V50M126 42V50M142 42V50M158 42V50M172 42V50"
				stroke={trim}
				strokeWidth="5"
			/>
			<Pane x={72} y={60} w={26} h={42} />
			<Pane x={106} y={60} w={26} h={42} />
			<Pane x={140} y={60} w={26} h={42} />
			<Pane x={72} y={118} w={26} h={42} />
			<Pane x={106} y={118} w={26} h={42} />
			<Door x={139} y={116} h={58} fill="oklch(0.33 0.06 260)" />
			<path
				d="M176 174H128V183H118V192H108V201H98V210H88V220H176Z"
				fill="oklch(0.78 0.02 80)"
			/>
			<path
				d="M128 183H176M118 192H176M108 201H176M98 210H176"
				stroke="oklch(0.62 0.02 80)"
				strokeWidth="1.5"
			/>
			<g transform="translate(14 173)">
				<path d="M0 0H60V48H0Z" fill="oklch(0.33 0.05 50)" />
				<path d="M-3-4H63V2H-3Z" fill="oklch(0.42 0.06 50)" />
				<path d="M-2 20H62V30H-2Z" fill="oklch(0.42 0.06 50)" />
				<rect x="3" y="21" width="54" height="7" fill={trim} />
				<path
					d="M9 21V25M15 21V25M24 21V25M30 21V25M36 21V25M45 21V25M51 21V25"
					stroke={ink}
					strokeWidth="3"
				/>
				<path
					d="M26 43V47M34 43V47"
					stroke="oklch(0.8 0.12 85)"
					strokeWidth="3"
				/>
			</g>
		</>
	)
}

const dahlias = [
	[22, 190, 'oklch(0.62 0.19 10)'],
	[42, 198, 'oklch(0.72 0.16 50)'],
	[62, 188, 'oklch(0.55 0.17 345)'],
	[134, 190, 'oklch(0.72 0.16 50)'],
	[155, 198, 'oklch(0.62 0.19 10)'],
	[176, 188, 'oklch(0.9 0.05 350)'],
] as const

function DahliaHouse() {
	return (
		<>
			<rect x="42" y="66" width="18" height="50" fill="oklch(0.55 0.08 40)" />
			<path d="M28 126H172V220H28Z" fill="oklch(0.81 0.125 86)" />
			<path d="M14 130 66 74H134L186 130Z" fill="oklch(0.42 0.06 250)" />
			<Pane x={42} y={142} w={34} h={34} />
			<Pane x={124} y={142} w={34} h={34} />
			<path d="M84 220V166A16 16 0 0 1 116 166V220Z" fill={trim} />
			<path
				d="M88 220V167A12 12 0 0 1 112 167V220Z"
				fill="oklch(0.5 0.09 160)"
			/>
			<circle cx="107" cy="190" r="2" fill={trim} />
			<path
				d="M8 220C10 206 78 206 80 220ZM120 220C122 206 190 206 192 220Z"
				fill="oklch(0.42 0.08 150)"
			/>
			{dahlias.map(([x, y, fill]) => (
				<g key={x} transform={`translate(${x} ${y})`}>
					<path d="M0 4V26" stroke="oklch(0.42 0.08 150)" strokeWidth="3" />
					{[0, 45, 90, 135, 180, 225, 270, 315].map((turn) => (
						<ellipse
							key={turn}
							cy="-6"
							rx="3.4"
							ry="5"
							fill={fill}
							transform={`rotate(${turn})`}
						/>
					))}
					<circle r="4" fill="oklch(0.45 0.13 15)" />
				</g>
			))}
		</>
	)
}

function BeeHouse() {
	return (
		<>
			<path d="M10 220 84 44 158 220Z" fill="oklch(0.36 0.045 165)" />
			<path d="M32 220 84 92 136 220Z" fill="oklch(0.72 0.075 65)" />
			<path d="M64 154 84 106 104 154Z" className="glass" />
			<path d="M84 106V154" stroke={trim} strokeWidth="2.5" />
			<path d="M42 156H126" stroke="oklch(0.36 0.045 165)" strokeWidth="5" />
			<Door x={71} y={168} h={52} fill="oklch(0.62 0.13 40)" />
			<g transform="translate(144 154)">
				<path
					d="M6 56V66M40 56V66"
					stroke="oklch(0.42 0.06 50)"
					strokeWidth="5"
				/>
				<path d="M2 6H44V24H2Z" fill={trim} />
				<path d="M2 24H44V41H2Z" fill="oklch(0.82 0.1 88)" />
				<path d="M2 41H44V58H2Z" fill="oklch(0.78 0.07 185)" />
				<path d="M-2 0H48V8H-2Z" fill="oklch(0.6 0.03 220)" />
				<path
					d="M17 15H29M17 32H29M12 55H34"
					stroke="oklch(0.36 0.03 200)"
					strokeWidth="3"
				/>
			</g>
			{[
				[148, 132],
				[172, 120],
				[186, 144],
			].map(([x, y]) => (
				<g key={x} transform={`translate(${x} ${y})`}>
					<ellipse
						cx="-1"
						cy="-4"
						rx="3.5"
						ry="2.6"
						fill="oklch(0.86 0.03 220)"
					/>
					<ellipse rx="5" ry="3.2" fill="oklch(0.8 0.15 85)" />
					<path d="M-1-3V3M2-3V3" stroke={ink} strokeWidth="1.6" />
				</g>
			))}
		</>
	)
}

function Lot(props: { children: ReactNode; string?: boolean }) {
	return (
		<svg viewBox="0 0 200 250" aria-hidden css={lotCss}>
			<path
				d="M0 193Q36 180 75 185T200 193V220H0Z"
				fill="light-dark(#a2c99a,#324f46)"
			/>
			<path
				d="M0 208Q54 218 100 202T200 208V220H0Z"
				fill="light-dark(#7ca978,#284136)"
			/>
			<g css={{ filter: 'drop-shadow(5px 4px 0 rgb(13 46 39 / .14))' }}>
				{props.children}
			</g>
			<path d="M0 220H200V250H0Z" className="walk" />
			<path d="M0 220H200M66 220V250M133 220V250" className="seam" />
			{props.string ? (
				<g className="string">
					<circle cx="100" cy="235" r="4" />
					<path d="M100 239V250" />
				</g>
			) : null}
		</svg>
	)
}

const street = [
	{
		who: 'Wilhelmina',
		detail: 'Paints most days. The studio has to face north.',
		House: StudioHouse,
		drop: '1.4rem',
	},
	{
		who: 'Joss and Adaeze',
		detail: 'Hate carpet. They’ll rip up a staircase themselves.',
		House: CarpetHouse,
		drop: '3.2rem',
	},
	{
		who: 'Ned',
		detail: 'The dog is Biscuit. Four-foot fence, minimum.',
		House: BiscuitHouse,
		drop: '1.8rem',
	},
	{
		who: 'Ottoline',
		detail: 'Upright piano. Count the front steps before you book.',
		House: PianoHouse,
		drop: '3.6rem',
	},
	{
		who: 'Bashir',
		detail: 'Grows dahlias. Go back at four and check the sun.',
		House: DahliaHouse,
		drop: '1.4rem',
	},
	{
		who: 'Corrie',
		detail: 'Keeps bees. Read the HOA rules first.',
		House: BeeHouse,
		drop: '2.8rem',
	},
] as const

function Street() {
	return (
		<ul
			css={streetCss}
			aria-label="Six buyers and what you remember about each"
		>
			{street.map(({ who, detail, House, drop }, i) => (
				<li key={who}>
					<Lot string>
						<House />
					</Lot>
					<div
						css={hangCss}
						style={
							{
								'--drop': drop,
								'--delay': `${0.25 + i * 0.13}s`,
							} as CSSProperties
						}
					>
						<div css={tagCss}>
							<strong>{who}</strong>
							<p>{detail}</p>
						</div>
					</div>
				</li>
			))}
		</ul>
	)
}

const spoken = [
	{
		heard: 'roof’s 2019, she kept the receipt',
		where: 'Seller’s to-do list',
		result:
			'She gets one text asking for a photo of the receipt. It goes in the file with the permit number.',
		mark: 'oklch(0.88 0.1 88)',
	},
	{
		heard: 'there’s oak under the hall carpet',
		where: 'Stager and floor guy',
		result:
			'A refinishing quote is requested, with your question attached: can it be done before photos on the 11th?',
		mark: 'oklch(0.86 0.09 50)',
	},
	{
		heard: 'shoot the window seat before ten',
		where: 'Photographer’s shot list',
		result:
			'Window seat first, then kitchen, then the back porch once the sun gets around there.',
		mark: 'oklch(0.87 0.07 215)',
	},
	{
		heard: 'basement got damp once, back in 2021',
		where: 'Seller disclosure',
		result:
			'Noted as a question for her to answer in her own words. It stays on your list until she has.',
		mark: 'oklch(0.86 0.08 155)',
	},
] as const

const pins = [
	{
		x: 330,
		y: 112,
		count: 5,
		loved: false,
		title: 'The wall between kitchen and dining',
		body: 'Five agents brought it up without being asked. Two wanted to know if it’s load-bearing.',
	},
	{
		x: 66,
		y: 316,
		count: 6,
		loved: true,
		title: 'The window seat',
		body: 'Six buyers sat in it. One stayed there for most of the appointment.',
	},
	{
		x: 520,
		y: 244,
		count: 2,
		loved: false,
		title: 'The primary closet',
		body: 'Two mentions. Worth clearing out her winter coats before Saturday.',
	},
] as const

function FloorPlan() {
	return (
		<svg
			viewBox="14 12 532 376"
			role="img"
			aria-label="Floor plan of 1418 Alder. The wall between kitchen and dining has five mentions, the living room window seat six, the primary closet two."
			css={planCss}
		>
			<path d="M20 20H540V380H20Z" className="floor" />
			<path d="M330 20H540V200H330Z" className="tile" />
			<path
				d="M365 20V200M400 20V200M435 20V200M470 20V200M505 20V200M330 56H540M330 92H540M330 128H540M330 164H540"
				className="grout"
			/>
			<path d="M514 24H536V170H514ZM400 24H514V46H400Z" className="fixture" />
			<path d="M420 29H444V41H420ZM519 90H531V118H519Z" className="line" />
			<rect x="206" y="74" width="88" height="56" rx="6" className="fixture" />
			<path
				d="M216 58H238V68H216ZM262 58H284V68H262ZM216 136H238V146H216ZM262 136H284V146H262Z"
				className="fixture"
			/>
			<path d="M26 262H52V372H26Z" className="seat" />
			<path d="M242 332H322V372H242ZM242 332V320H322V332" className="fixture" />
			<path d="M392 270H456V372H392ZM392 346H456" className="fixture" />
			<path d="M400 350H420V368H400ZM428 350H448V368H428Z" className="line" />
			<path d="M36 30H64V130H36Z" className="fixture" />
			{/* Walls, with gaps where the doors are. */}
			<path
				d="M20 20H540V380H232M184 380H20V20M170 20V120M170 164V200M20 200H70M118 200H196M290 200H346M394 200H540M330 200V228M330 276V380M500 200V288M500 332V380"
				className="wall"
			/>
			<path d="M330 20V200" className="wall problem" />
			<path
				d="M184 380A48 48 0 0 1 232 332M70 200A48 48 0 0 0 118 248M346 200A48 48 0 0 0 394 248"
				className="swing"
			/>
			<path
				d="M20 262V372M216 20H284M60 20H130M430 20H490M540 60V140M390 380H458"
				className="window"
			/>
			<text x="112" y="86">
				Den
			</text>
			<text x="250" y="178">
				Dining
			</text>
			<text x="432" y="112">
				Kitchen
			</text>
			<text x="222" y="282">
				Living
			</text>
			<text x="420" y="258">
				Primary
			</text>
			{pins.map((pin) => (
				<g
					key={pin.title}
					transform={`translate(${pin.x} ${pin.y})`}
					className={pin.loved ? 'pin loved' : 'pin'}
				>
					<circle r={16 + pin.count * 1.5} />
					<text y="7.5">{pin.count}</text>
				</g>
			))}
		</svg>
	)
}

const deadlines = [
	{ id: 'earnest', name: 'Earnest money delivered' },
	{ id: 'inspection', name: 'Inspection objection' },
	{ id: 'appraisal', name: 'Appraisal' },
	{ id: 'loan', name: 'Loan commitment' },
	{ id: 'walk', name: 'Final walkthrough' },
	{ id: 'closing', name: 'Closing' },
] as const
type Deadline = (typeof deadlines)[number]['id']
type ContractDate = { day: number; date: string }

const signedDates: Record<Deadline, ContractDate> = {
	earnest: { day: 3, date: 'Fri, Mar 5' },
	inspection: { day: 10, date: 'Fri, Mar 12' },
	appraisal: { day: 17, date: 'Fri, Mar 19' },
	loan: { day: 21, date: 'Tue, Mar 23' },
	walk: { day: 29, date: 'Wed, Mar 31' },
	closing: { day: 30, date: 'Thu, Apr 1' },
}

type Turn = {
	label: string
	title: string
	body: string
	moved: Partial<Record<Deadline, ContractDate>>
}
const turns = {
	signed: {
		label: 'Contract signed',
		title: 'Signed at 9:20 at night, and the dates are already out',
		body: 'They’re read off the contract and waiting for your nod. Ned gets his in plain words. The lender and the title officer get the ones that are theirs to hit.',
		moved: {},
	},
	extended: {
		label: 'Inspection extended',
		title: 'The sewer scope can’t happen until Monday',
		body: 'You get the extension signed and one date moves. The other five hold, and the note to the lender says so, because somebody always assumes closing slid too.',
		moved: { inspection: { day: 14, date: 'Tue, Mar 16' } },
	},
	early: {
		label: 'Closing moved up',
		title: 'The seller’s movers can only come on the 25th',
		body: 'Closing and the walkthrough come forward a week. That leaves two days between loan commitment and the table, so you get a heads-up with a question for the lender already written.',
		moved: {
			walk: { day: 22, date: 'Wed, Mar 24' },
			closing: { day: 23, date: 'Thu, Mar 25' },
		},
	},
} as const satisfies Record<string, Turn>
type TurnId = keyof typeof turns

function ContractDates() {
	const [turnId, setTurnId] = useState<TurnId>('extended')
	const turn: Turn = turns[turnId]
	return (
		<div css={contractCss}>
			<div
				role="group"
				aria-label="What happened to the contract"
				css={turnsCss}
			>
				{(Object.keys(turns) as Array<TurnId>).map((id) => (
					<Button
						key={id}
						size="sm"
						variant={id === turnId ? 'primary' : 'secondary'}
						aria-pressed={id === turnId}
						onClick={() => setTurnId(id)}
					>
						{turns[id].label}
					</Button>
				))}
			</div>
			<div aria-live="polite" css={turnTextCss}>
				<h3>{turn.title}</h3>
				<p>{turn.body}</p>
			</div>
			<ul css={datesCss}>
				{deadlines.map(({ id, name }) => {
					const was = signedDates[id]
					const moved = turn.moved[id]
					const now = moved ?? was
					return (
						<li key={id} className={moved ? 'moved' : undefined}>
							<span className="name">{name}</span>
							<span className="date">
								{now.date}
								{moved ? <s>{was.date}</s> : null}
							</span>
							<span className="track" aria-hidden>
								{moved ? (
									<i style={{ left: `${(was.day / 31) * 100}%` }} />
								) : null}
								<b style={{ left: `${(now.day / 31) * 100}%` }} />
							</span>
						</li>
					)
				})}
			</ul>
		</div>
	)
}

const checkIns = [
	{
		when: 'Three weeks in',
		text: '“Did the fence people ever call you back? If not, I’ve got a better number. How’s Biscuit handling the stairs?”',
		from: 'From the note you left yourself at the second showing',
	},
	{
		when: 'First hard freeze',
		text: '“Going to 19 tonight. Your back spigot doesn’t have an indoor shutoff, so pull the hose off before bed.”',
		from: 'From page 14 of the inspection report',
	},
	{
		when: 'Year three',
		text: '“Two places on your street sold this spring. Here’s what they went for. Also, your water heater turns twelve in May, so start a jar.”',
		from: 'From the MLS, and the serial number the inspector wrote down',
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="real-estate"

				action="Build a buyer shortlist"
				lead="Tell your AI agent what each buyer cares about. It can build a search with Kody that checks every listing. Ned adopted Biscuit? “Flag yards without a four-foot fence.”"
				layout="cinema"
				backdrop={{
					src: '/images/for/real-estate.webp',
					alt: 'Biscuit at the gate of a white picket fence on moving day',
					position: '68% 52%',
				}}
			/>

			<ForSection
				tone="panel"
				title="Six buyers, six different reasons to skip a showing"
			>
				<Street />
			</ForSection>
			<ForSection
				title="Walk the house once, talking"
				lead="You already say everything a listing needs on the way from the front door to the basement. Say it to your phone and the prep packet gets built from it, sorted by who has to do something."
			>
				<div css={walkCss}>
					<blockquote css={spokenCss}>
						“Okay, 1418 Alder. The{' '}
						<mark style={markOf(0)}>{spoken[0].heard}</mark>. I pulled up a
						corner and <mark style={markOf(1)}>{spoken[1].heard}</mark>. Tell
						him to <mark style={markOf(2)}>{spoken[2].heard}</mark>, the light’s
						gone by eleven. And the{' '}
						<mark style={markOf(3)}>{spoken[3].heard}</mark>, so ask her about
						that. <s>Perfect for a young family.</s>”
					</blockquote>
					<dl css={packetCss}>
						{spoken.map((item) => (
							<div key={item.where}>
								<dt>
									<i aria-hidden style={{ background: item.mark }} />
									{item.where}
								</dt>
								<dd>{item.result}</dd>
							</div>
						))}
					</dl>
					<p css={remarksCss}>
						<strong>About that last line.</strong> It never reaches your MLS
						remarks. The draft talks about the house, never about who ought to
						live in it, and points out the phrase so you can see why it’s gone.
					</p>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="“Showed well, not for them” leaves out the wall"
				lead="After each showing, the buyer’s agent gets one short text with one real question about the house. It’s easy to answer from the car, so more of them do."
			>
				<div css={feedbackCss}>
					<FloorPlan />
					<div css={feedbackCopyCss}>
						<ul css={pinListCss}>
							{pins.map((pin) => (
								<li key={pin.title}>
									<h3>{pin.title}</h3>
									<p>{pin.body}</p>
								</li>
							))}
						</ul>
					</div>
					<p css={sellerCss}>
						<span>
							Sunday, when your seller would have called to ask, she hears from
							you first:
						</span>
						“Nine showings this week and people love the window seat. The
						kitchen wall is what they get stuck on. I’d like a contractor to
						price opening it, so we can hand buyers a number. Okay if I send one
						Tuesday?”
					</p>
				</div>
			</ForSection>

			<ForSection
				title="Six dates, and any one can cost Ned the house"
				lead="A lender goes quiet, an inspector reschedules, and you’re counting days on your fingers in a Costco parking lot. Here’s the same contract after a phone call changes it."
			>
				<ContractDates />
			</ForSection>

			<ForSection
				tone="panel"
				title="Year three, when they can’t quite recall your last name"
				lead="The calendar with your face on it was never going to do it. Ned hears from you when there’s something about his actual house worth saying, and you read each note before it goes."
			>
				<div css={afterCss}>
					<figure css={afterHouseCss}>
						<Lot>
							<BiscuitHouse />
						</Lot>
						<figcaption>
							Ned’s place. The fence did, in the end, get built.
						</figcaption>
					</figure>
					<ol css={checkInsCss}>
						{checkIns.map((note) => (
							<li key={note.when}>
								<h3>{note.when}</h3>
								<p>{note.text}</p>
								<small>{note.from}</small>
							</li>
						))}
					</ol>
				</div>
			</ForSection>

			<ForSection
				title="Your CRM knows his lead source. You know about the dahlias."
				lead="Real estate software is mostly built around leads and stages. Tell your agent how you look after people and you get software built around that, and it’s yours if you change brokerages."
			>
				<ForLedger
					rows={[
						{
							name: 'Follow Up Boss',
							price: 'Grow: $69 per user/month, billed monthly',
							job: 'Lead inbox, contact history, follow-up plans',
							instead:
								'Follow-up that starts from what the buyer said in your car, and drops the drip campaign the minute they’re under contract.',
						},
						{
							name: 'ShowingTime',
							price: '$25/month for agents',
							job: 'Showing requests, routes and feedback forms',
							instead:
								'One question per showing, about the thing buyers are stuck on, and a Sunday note your seller will read.',
						},
						{
							name: 'ListedKit',
							price: 'Solo: $99/month billed monthly, 10 active closings',
							job: 'Contract dates, tasks and closing checklists',
							instead:
								'Dates from the signed contract, a message to whoever is up next, and a warning when two of them get too close.',
						},
						{
							name: 'Highnote',
							price: 'Individual: $39/month billed monthly',
							job: 'Listing presentations and shareable packets',
							instead:
								'A listing page about this seller’s house, made from your walkthrough and your comps before you’ve driven home.',
						},
						{
							name: 'Homebot',
							price: 'Solo agent: $50/month plus a one-time $50 setup fee',
							job: 'Monthly home value emails to past clients',
							instead:
								'A note when something on their street or in their inspection report is worth a text from you.',
						},
					]}
					keep={[
						'Your MLS',
						'Lockboxes',
						'Your brokerage’s forms and e-signature',
						'Gmail and Google Calendar',
						'Your phone number',
					]}
					keepNote="Listings live in the MLS, contracts get signed where your broker wants them, and escrow stays with title. Kody works around all of it, and clients keep texting the number they already have."
					sources={[
						{
							label: 'Follow Up Boss',
							href: 'https://www.followupboss.com/pricing',
						},
						{ label: 'ShowingTime', href: 'https://showingtime.com/pricing' },
						{ label: 'ListedKit', href: 'https://listedkit.com/pricing' },
						{ label: 'Highnote', href: 'https://highnote.io/pricing' },
						{ label: 'Homebot', href: 'https://www.homebot.ai/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="real-estate"
				title="Start with one buyer"
				growth="Use those same notes all the way to closing. Ask your agent to draft the offer checklist, track dates and remind you about Biscuit when you write the anniversary card."
				prompt="Turn my showing notes into a checklist for this buyer. Compare it with new listings and flag anything we need to confirm with the listing agent before a visit."
				requirements="Confirm the buyer’s must-haves, preferences, budget, listing source and search area. Use property features only. For each criterion show a match, a conflict or an unknown, with the source and date. Keep private buyer notes out of any draft questions."
				testCase="Compare a confirmed four-foot fence, an unspecified fence and a listing without a yard. Show what passes, what fails and what needs confirmation. Don’t infer missing facts from photos or book showings."
			/>
		</ForPage>
	)
}

function markOf(index: 0 | 1 | 2 | 3): CSSProperties {
	return { background: spoken[index].mark }
}

const stackAt = '@media (max-width: 860px)'

const lotCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'--vane': 'light-dark(oklch(0.35 0.03 200), oklch(0.8 0.03 200))',
	'& .glass': {
		fill: 'light-dark(oklch(0.72 0.055 220), oklch(0.87 0.12 88))',
	},
	'& .mullion': { stroke: trim, strokeWidth: 2.5, fill: 'none' },
	'& .eave': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.32 0.04 210), oklch(0.62 0.05 205))',
		strokeWidth: 9,
	},
	'& .north': { fill: 'var(--vane)', fontSize: 15, fontWeight: 700 },
	'& .walk': {
		fill: 'light-dark(oklch(0.84 0.014 170), oklch(0.36 0.022 190))',
	},
	'& .seam': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.7 0.018 170), oklch(0.27 0.022 190))',
		strokeWidth: 2,
	},
	'& .string': { fill: 'none', stroke: 'var(--for-accent)', strokeWidth: 2 },
}
const streetCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
	'@media (max-width: 960px)': {
		gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
		rowGap: spacing.xl,
	},
	'@media (max-width: 560px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	},
}
const swing = keyframes({
	'0%': { transform: 'rotate(9deg)' },
	'35%': { transform: 'rotate(-6deg)' },
	'65%': { transform: 'rotate(3deg)' },
	'100%': { transform: 'rotate(0)' },
})
const hangCss: CSSObject = {
	transformOrigin: '50% 0',
	animation: `${swing} 1.9s ease-in-out var(--delay) backwards`,
	'@supports (animation-timeline: view())': {
		animationTimeline: 'view()',
		animationRange: 'entry 0% cover 58%',
		animationDelay: '0s',
	},
	paddingInline: spacing.xs,
	filter: 'drop-shadow(0 7px 4px rgb(34 30 12 / .10))',
	'&::before': {
		content: '""',
		display: 'block',
		width: 2,
		height: 'var(--drop)',
		marginInline: 'auto',
		background: 'var(--for-accent)',
	},
	'@media (max-width: 960px)': { '--drop': '1rem !important' },
}
const tagCss: CSSObject = {
	position: 'relative',
	maxWidth: '12rem',
	marginInline: 'auto',
	marginTop: `calc(${spacing.sm} * -1)`,
	padding: `${spacing.lg} ${spacing.md} ${spacing.md}`,
	clipPath: 'polygon(16% 0, 84% 0, 100% 1.4rem, 100% 100%, 0 100%, 0 1.4rem)',
	background: 'linear-gradient(112deg, #f8e6b9, #f2d58e 60%, #dfb968)',
	color: ink,
	fontSize: '.9rem',
	lineHeight: 1.4,
	'&::before': {
		content: '""',
		position: 'absolute',
		top: 7,
		left: 'calc(50% - 4px)',
		width: 8,
		height: 8,
		borderRadius: '50%',
		background: ink,
		boxShadow: '0 0 0 3px #b78d44, 0 0 0 4px #fff1cc',
	},
	'& strong': { display: 'block', fontSize: '1rem', lineHeight: 1.25 },
	'& p': { marginTop: spacing.xs },
	'@media (max-width: 560px)': { paddingInline: spacing.sm },
}

const walkCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
}
const spokenCss: CSSObject = {
	maxWidth: '62rem',
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(1.4rem, 2.9vw, 2.2rem)',
	fontWeight: 550,
	lineHeight: 1.5,
	letterSpacing: '-0.015em',
	'& mark': {
		color: ink,
		paddingInline: spacing.xs,
		boxDecorationBreak: 'clone',
		WebkitBoxDecorationBreak: 'clone',
	},
	'& s': { color: colors.textMuted, textDecorationThickness: 2 },
}
const packetCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	'& dt': {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.sm,
		fontSize: '1.15rem',
		fontWeight: 650,
	},
	'& dt i': { width: '1.5rem', height: '.8rem', flex: 'none' },
	'& dd': { marginTop: spacing.xs, color: colors.textMuted },
	'@media (max-width: 700px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const remarksCss: CSSObject = {
	maxWidth: '44rem',
	paddingTop: spacing.lg,
	borderTop: '1px solid var(--for-line)',
}

const planCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& .floor': { fill: 'var(--for-paper)' },
	'& .tile': {
		fill: 'light-dark(oklch(0.96 0.012 172), oklch(0.29 0.03 190))',
	},
	'& .grout': { stroke: 'var(--for-line)', strokeWidth: 1 },
	'& .fixture': {
		fill: 'var(--for-paper)',
		stroke: 'color-mix(in oklab, var(--color-text) 38%, transparent)',
		strokeWidth: 1.5,
	},
	'& .line': {
		fill: 'none',
		stroke: 'color-mix(in oklab, var(--color-text) 38%, transparent)',
		strokeWidth: 1.5,
	},
	'& .seat': { fill: 'oklch(0.78 0.1 165)' },
	'& .wall': {
		fill: 'none',
		stroke: colors.text,
		strokeWidth: 8,
		strokeLinecap: 'square',
	},
	'& .problem': { stroke: 'oklch(0.62 0.17 32)', strokeWidth: 12 },
	'& .swing': { fill: 'none', stroke: 'var(--for-line)', strokeWidth: 2 },
	'& .window': { stroke: 'oklch(0.8 0.07 220)', strokeWidth: 4 },
	'& text': {
		fill: colors.text,
		fontSize: 16,
		fontWeight: 600,
		textAnchor: 'middle',
		'@media (max-width: 860px)': { fontSize: 21 },
	},
	'& .pin circle': {
		fill: 'oklch(0.47 0.15 32)',
		stroke: trim,
		strokeWidth: 3,
	},
	'& .pin.loved circle': { fill: 'oklch(0.42 0.085 165)' },
	'& .pin text': { fill: 'white', fontWeight: 750, fontSize: 21 },
}
const feedbackCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	alignItems: 'center',
	[stackAt]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const feedbackCopyCss: CSSObject = { display: 'grid', gap: spacing.xl }
const pinListCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { marginTop: spacing.xs, color: colors.textMuted },
}
const sellerCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2.4fr)',
	gap: `${spacing.md} ${spacing.xl}`,
	paddingTop: spacing.xl,
	borderTop: '1px solid var(--for-line)',
	fontSize: 'clamp(1.15rem, 1.8vw, 1.35rem)',
	'& span': { fontSize: '1rem', color: colors.textMuted },
	[stackAt]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const contractCss: CSSObject = { display: 'grid', gap: spacing.xl }
const turnsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const datesCss: CSSObject = {
	display: 'grid',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '13rem 12rem minmax(0, 1fr)',
		alignItems: 'center',
		gap: `${spacing.xs} ${spacing.md}`,
		minHeight: '3.4rem',
		borderTop: '1px solid var(--for-line)',
	},
	'& .name': { fontWeight: 600 },
	'& .date': {
		fontVariantNumeric: 'tabular-nums',
		whiteSpace: 'nowrap',
		color: colors.textMuted,
	},
	'& .moved .date': { color: 'var(--for-accent)', fontWeight: 650 },
	'& s': {
		marginLeft: spacing.sm,
		fontSize: '.85rem',
		fontWeight: 400,
		color: colors.textMuted,
	},
	'& .track': {
		position: 'relative',
		height: '1.4rem',
		marginRight: spacing.md,
		background:
			'repeating-linear-gradient(90deg, var(--for-line) 0 1px, transparent 1px calc(100% / 31)) 0 50% / 100% .5rem no-repeat',
	},
	'& .track b, & .track i': {
		position: 'absolute',
		top: '50%',
		width: '1.15rem',
		height: '1.15rem',
		borderRadius: '50%',
		transform: 'translate(-50%, -50%)',
		boxSizing: 'border-box',
	},
	'& .track b': {
		background: colors.text,
		transition: 'left .55s cubic-bezier(.3, .9, .3, 1), background .3s',
	},
	'& .moved .track b': { background: 'var(--for-accent)' },
	'& .track i': { border: `2px dashed ${colors.textMuted}` },
	[stackAt]: {
		'& li': {
			gridTemplateColumns: 'minmax(0, 1fr) auto',
			paddingBlock: spacing.sm,
		},
		'& .track': { gridColumn: '1 / -1', marginInline: spacing.sm },
		'& .date': { display: 'grid', justifyItems: 'end' },
	},
}
const turnTextCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)',
	gap: `${spacing.sm} ${spacing['2xl']}`,
	minHeight: '5.5rem',
	alignItems: 'start',
	'& h3': { fontSize: '1.6rem', fontWeight: 650, lineHeight: 1.15 },
	[stackAt]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		alignContent: 'start',
		minHeight: '15rem',
	},
}

const afterCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	[stackAt]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const afterHouseCss: CSSObject = {
	maxWidth: '26rem',
	'& figcaption': { marginTop: spacing.md, color: colors.textMuted },
	[stackAt]: { maxWidth: '18rem' },
}
const checkInsCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& li': { display: 'grid', gap: spacing.xs },
	'& h3': { fontSize: '1rem', fontWeight: 650, color: 'var(--for-accent)' },
	'& p': { fontSize: 'clamp(1.12rem, 1.7vw, 1.28rem)', lineHeight: 1.45 },
	'& small': { fontSize: '.9rem', color: colors.textMuted },
}
