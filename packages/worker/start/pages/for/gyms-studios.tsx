/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
import { Button } from '../../components/button.tsx'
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
	accent: ['oklch(0.48 0.17 8)', 'oklch(0.8 0.13 5)'],
	paper: ['oklch(0.977 0.008 215)', 'oklch(0.195 0.022 225)'],
	panel: ['oklch(0.93 0.022 215)', 'oklch(0.245 0.03 225)'],
}

/** People on their backs, seen from the ceiling. Origin is the mat's center. */
const poses = {
	rest: {
		legs: 'M-7 8L-12 56M7 8L12 56',
		feet: 'M-12 56L-15 63M12 56L15 63',
		arms: 'M-15 -29Q-28 -10 -29 14M15 -29Q28 -10 29 14',
	},
	cactus: {
		legs: 'M-7 8L-8 56M7 8L14 54',
		feet: 'M-8 56L-9 63M14 54L18 61',
		arms: 'M-15 -29L-34 -31L-31 -54M15 -29L34 -31L31 -54',
	},
	butterfly: {
		legs: 'M-7 10L-31 28L-6 45M7 10L31 28L6 45',
		feet: 'M-6 45L-2 50M6 45L2 50',
		arms: 'M-15 -28L-27 -9L-7 0M15 -28L27 -9L7 0',
	},
	twist: {
		legs: 'M-5 11L23 25L5 47M6 7L32 15L18 40',
		feet: 'M5 47L0 52M18 40L13 46',
		arms: 'M-15 -29L-39 -31M15 -29L39 -31',
	},
} as const

const skins = {
	deep: 'oklch(0.42 0.06 48)',
	brown: 'oklch(0.58 0.08 55)',
	tan: 'oklch(0.74 0.075 62)',
	fair: 'oklch(0.86 0.045 60)',
} as const
const hairs = {
	black: 'oklch(0.22 0.015 40)',
	brown: 'oklch(0.36 0.05 45)',
	red: 'oklch(0.55 0.12 45)',
	gray: 'oklch(0.75 0.01 250)',
} as const
const mats = {
	teal: 'oklch(0.52 0.085 205)',
	plum: 'oklch(0.42 0.09 345)',
	navy: 'oklch(0.36 0.06 255)',
	moss: 'oklch(0.56 0.075 135)',
} as const

type Person = {
	pose: keyof typeof poses
	skin: keyof typeof skins
	hair: keyof typeof hairs
	mat: keyof typeof mats
	shirt: string
	pants: string
	bun?: boolean
}

function Lying({ person }: { person: Person }) {
	const pose = poses[person.pose]
	const skin = skins[person.skin]
	const hair = hairs[person.hair]
	return (
		<g strokeLinecap="round" strokeLinejoin="round" fill="none">
			<path d={pose.feet} stroke={skin} strokeWidth="8" />
			<path d={pose.legs} stroke={person.pants} strokeWidth="13" />
			<path
				d="M-16 -35Q0 -40 16 -35Q19 -31 14 -14Q12 0 14 12Q0 17 -14 12Q-12 0 -14 -14Q-19 -31 -16 -35Z"
				fill={person.shirt}
			/>
			<path d={pose.arms} stroke={skin} strokeWidth="7.5" />
			<path d="M0 -44V-35" stroke={skin} strokeWidth="8" />
			{person.bun ? <circle cy="-69" r="6" fill={hair} /> : null}
			<circle cy="-53" r="12.5" fill={hair} />
			<ellipse cy="-49.5" rx="8.6" ry="9.2" fill={skin} />
		</g>
	)
}

const white = 'oklch(0.95 0.01 230)'
const ink = 'oklch(0.27 0.03 255)'
const berry = 'oklch(0.6 0.17 8)'
const mustard = 'oklch(0.79 0.13 82)'
const sky = 'oklch(0.77 0.07 225)'

/** Three rows of four, front to back. The back left spot is Ingrid's. */
const room: ReadonlyArray<Person> = [
	{
		pose: 'rest',
		skin: 'tan',
		hair: 'black',
		mat: 'navy',
		shirt: mustard,
		pants: sky,
		bun: true,
	},
	{
		pose: 'butterfly',
		skin: 'fair',
		hair: 'red',
		mat: 'teal',
		shirt: white,
		pants: ink,
	},
	{
		pose: 'cactus',
		skin: 'deep',
		hair: 'black',
		mat: 'plum',
		shirt: sky,
		pants: white,
	},
	{
		pose: 'rest',
		skin: 'fair',
		hair: 'gray',
		mat: 'moss',
		shirt: ink,
		pants: ink,
	},
	{
		pose: 'twist',
		skin: 'brown',
		hair: 'black',
		mat: 'teal',
		shirt: berry,
		pants: ink,
		bun: true,
	},
	{
		pose: 'rest',
		skin: 'deep',
		hair: 'black',
		mat: 'moss',
		shirt: white,
		pants: berry,
	},
	{
		pose: 'cactus',
		skin: 'tan',
		hair: 'brown',
		mat: 'navy',
		shirt: berry,
		pants: sky,
		bun: true,
	},
	{
		pose: 'butterfly',
		skin: 'brown',
		hair: 'black',
		mat: 'plum',
		shirt: mustard,
		pants: sky,
	},
	{
		pose: 'rest',
		skin: 'fair',
		hair: 'brown',
		mat: 'plum',
		shirt: sky,
		pants: ink,
		bun: true,
	},
	{
		pose: 'cactus',
		skin: 'brown',
		hair: 'gray',
		mat: 'navy',
		shirt: white,
		pants: mustard,
	},
	{
		pose: 'twist',
		skin: 'fair',
		hair: 'red',
		mat: 'teal',
		shirt: ink,
		pants: mustard,
	},
	{
		pose: 'rest',
		skin: 'deep',
		hair: 'black',
		mat: 'moss',
		shirt: berry,
		pants: ink,
		bun: true,
	},
]
const ingridIndex = 8

function matCenter(index: number) {
	return { x: 144 + (index % 4) * 120, y: 236 + Math.floor(index / 4) * 172 }
}

const planks = Array.from({ length: 16 }, (_, i) => i)

function StudioRoom() {
	const spot = matCenter(ingridIndex)
	return (
		<figure css={roomFigureCss}>
			<svg
				viewBox="0 0 640 684"
				role="img"
				aria-label="A studio floor seen from the ceiling. Eleven people lie on their mats around the room. The spot at the back left, next to the fan, is empty and marked as Ingrid’s."
				css={roomCss}
			>
				<rect width="640" height="684" rx="10" fill="oklch(0.3 0.03 235)" />
				<rect
					x="12"
					y="12"
					width="616"
					height="660"
					fill="oklch(0.85 0.05 78)"
				/>
				{planks.map((i) => (
					<g key={i}>
						<rect
							x={12 + i * 38.5}
							y="12"
							width="38.5"
							height="660"
							fill={
								i % 3 === 0
									? 'oklch(0.83 0.055 76)'
									: i % 3 === 1
										? 'oklch(0.87 0.046 80)'
										: 'oklch(0.85 0.05 78)'
							}
						/>
						<path
							d={`M${12 + i * 38.5} ${80 + ((i * 173) % 260)}h38.5M${12 + i * 38.5} ${390 + ((i * 97) % 240)}h38.5`}
							stroke="oklch(0.72 0.055 72)"
							strokeWidth="1.2"
						/>
					</g>
				))}
				{/* Mirror wall */}
				<rect
					x="70"
					y="12"
					width="500"
					height="11"
					fill="oklch(0.9 0.03 220)"
				/>
				<path
					d="M195 12v11M320 12v11M445 12v11"
					stroke="oklch(0.55 0.04 230)"
					strokeWidth="2"
				/>
				{/* The teacher, seated and facing the room */}
				<rect
					x="250"
					y="44"
					width="140"
					height="78"
					rx="5"
					fill="oklch(0.62 0.13 8)"
				/>
				<g fill="none" strokeLinecap="round" strokeLinejoin="round">
					<path
						d="M308 84L284 100L322 108M332 84L356 100L318 110"
						stroke={ink}
						strokeWidth="15"
					/>
					<rect x="294" y="66" width="52" height="25" rx="12.5" fill={white} />
					<path
						d="M299 80L285 97M341 80L355 97"
						stroke={skins.brown}
						strokeWidth="8"
					/>
					<circle cx="320" cy="75" r="13.5" fill={hairs.black} />
					<circle cx="320" cy="64" r="6.5" fill={hairs.black} />
				</g>
				{/* Speaker, blocks and bolsters */}
				<rect x="34" y="34" width="44" height="34" rx="4" fill={ink} />
				<circle cx="56" cy="51" r="10" fill="oklch(0.45 0.03 255)" />
				<g>
					<rect
						x="592"
						y="180"
						width="36"
						height="300"
						fill="oklch(0.6 0.06 62)"
					/>
					{[0, 1, 2, 3, 4, 5, 6].map((i) => (
						<rect
							key={i}
							x="598"
							y={188 + i * 41}
							width="25"
							height="33"
							rx={i > 4 ? 12 : 2}
							fill={[sky, sky, berry, sky, berry, mustard, mustard][i]}
						/>
					))}
				</g>
				{/* Door, with everyone's shoes */}
				<rect
					x="540"
					y="670"
					width="76"
					height="14"
					fill="oklch(0.85 0.05 78)"
				/>
				<g fill={ink}>
					<ellipse cx="604" cy="600" rx="5" ry="11" />
					<ellipse cx="617" cy="600" rx="5" ry="11" />
					<ellipse cx="605" cy="628" rx="5" ry="11" fill={berry} />
					<ellipse cx="618" cy="630" rx="5" ry="11" fill={berry} />
				</g>
				{room.map((person, index) => {
					const { x, y } = matCenter(index)
					const isIngrid = index === ingridIndex
					return (
						<g key={index} css={isIngrid ? leavingCss : undefined}>
							<rect
								x={x - 45}
								y={y - 77}
								width="96"
								height="160"
								rx="4"
								fill="oklch(0.4 0.05 60 / .28)"
							/>
							<rect
								x={x - 48}
								y={y - 80}
								width="96"
								height="160"
								rx="4"
								fill={mats[person.mat]}
							/>
							<g transform={`translate(${x} ${y + 4})`}>
								<Lying person={person} />
							</g>
						</g>
					)
				})}
				<g transform={`translate(${spot.x} ${spot.y})`}>
					<rect
						x="-48"
						y="-80"
						width="96"
						height="160"
						rx="4"
						fill="oklch(0.93 0.035 82 / .8)"
						stroke="oklch(0.48 0.17 8)"
						strokeWidth="3"
						strokeDasharray="9 7"
					/>
					<g css={arrivingCss}>
						<text css={spotTextCss} y="8">
							Ingrid
						</text>
					</g>
				</g>
				{/* The fan she likes */}
				<g transform="translate(52 616)">
					<circle
						r="29"
						fill="oklch(0.95 0.008 230)"
						stroke={ink}
						strokeWidth="4"
					/>
					<g css={fanCss} fill="oklch(0.62 0.05 230)">
						{[0, 120, 240].map((turn) => (
							<path
								key={turn}
								transform={`rotate(${turn})`}
								d="M0 0C-12 -6 -13 -20 -2 -23C8 -23 9 -10 0 0Z"
							/>
						))}
					</g>
					<circle r="5" fill={ink} />
				</g>
			</svg>
			<figcaption css={roomCaptionCss}>
				<p>
					Wednesday flow, 6 p.m. Back left, by the fan. She missed Monday too,
					so on Thursday morning Odalys gets a nudge and a draft:
				</p>
				<p className="note">
					“Your fan has been blowing on nobody. Everything okay?”
				</p>
			</figcaption>
		</figure>
	)
}

/** Eight weeks of check-ins. Day 0 is a Monday. */
const members = [
	{
		name: 'Ingrid',
		who: 'Mondays and Wednesdays, two years running',
		came: [0, 2, 7, 9, 14, 16, 21, 23],
		missed: [28, 30],
		missedLater: [35, 37],
		back: [35, 37, 42, 44, 49, 51],
		own: {
			flags: [31],
			note: 'Two misses is loud, for her. Odalys texts on day eight, and it was only a work deadline.',
		},
		flat: {
			flags: [37],
			note: 'Nobody hears about it until day 14, and four of her classes have gone by.',
		},
	},
	{
		name: 'Yusra',
		who: 'New member, keen first week',
		came: [0, 2, 4, 8, 11, 15],
		missed: [18],
		missedLater: [22, 25, 29],
		back: [22, 25, 29, 32, 36, 39, 43, 46, 50, 53],
		own: {
			flags: [20],
			note: 'Three classes, then two, then one. That slope is the warning, and her coach hears about it in week three.',
		},
		flat: {
			flags: [29],
			note: 'She counts as active right through the fade. The alert lands in week five.',
		},
	},
	{
		name: 'Desmond',
		who: 'Flies for work, comes in bursts',
		came: [1, 2, 3, 4, 5, 21, 22, 23, 24, 26],
		missed: [],
		missedLater: [],
		back: [43, 44, 45, 46],
		own: {
			flags: [],
			note: 'Sixteen days away is an ordinary month for him. He gets left in peace.',
		},
		flat: {
			flags: [19, 40],
			note: 'Two “we miss you” emails while he’s in an airport. He stops opening them.',
		},
	},
	{
		name: 'Marisol',
		who: 'Sunday stretch, once a week',
		came: [6, 13, 20, 27, 34, 41],
		missed: [],
		missedLater: [],
		back: [48, 55],
		own: {
			flags: [],
			note: 'One class a week looks thin on a report. She hasn’t skipped a Sunday since spring.',
		},
		flat: {
			flags: [],
			note: 'No alert, and no hint that she’s one of your steadiest people.',
		},
	},
] as const
type Rule = 'own' | 'flat'

function Rhythm(props: { member: (typeof members)[number]; rule: Rule }) {
	const { member, rule } = props
	const at = (day: number) => Math.floor(day / 7) * 70 + 9 + (day % 7) * 8.7
	const fading = rule === 'flat' && member.missed.length > 0
	const came = fading ? member.came : [...member.came, ...member.back]
	const missed = fading
		? [...member.missed, ...member.missedLater]
		: member.missed
	return (
		<svg viewBox="0 0 560 52" aria-hidden="true" css={rhythmCss}>
			{[0, 1, 2, 3, 4, 5, 6, 7].map((week) => (
				<rect
					key={week}
					x={week * 70 + 1.5}
					y="0"
					width="67"
					height="52"
					rx="3"
					className="week"
				/>
			))}
			{missed.map((day) => (
				<circle key={day} cx={at(day)} cy="26" r="4" className="missed" />
			))}
			{came.map((day) => (
				<circle key={day} cx={at(day)} cy="26" r="5.2" className="came" />
			))}
			{member[rule].flags.map((day) => (
				<path key={day} d={`M${at(day) + 9} 3V49`} className="flag" />
			))}
		</svg>
	)
}

/** Bikes from above in two arcs around the instructor. `null` is the open one. */
const jerseys = [
	sky,
	berry,
	white,
	mustard,
	sky,
	white,
	null,
	berry,
	mustard,
	white,
	sky,
] as const
const bikes = jerseys.map((jersey, index) => {
	const front = index < 5
	const angle = front ? -52 + index * 26 : -60 + (index - 5) * 24
	const hair = (['black', 'red', 'brown', 'gray'] as const)[index % 4]
	return { jersey, hair, angle, radius: front ? 158 : 262, number: index + 1 }
})

function BikeRoom() {
	return (
		<svg
			viewBox="0 0 560 384"
			role="img"
			aria-label="A dark cycling studio from above: eleven bikes in two arcs around the instructor, ten taken, with bike 7 open and lit"
			css={bikeRoomCss}
		>
			<g transform="translate(280 62)">
				<ellipse rx="66" ry="34" fill="oklch(0.33 0.05 255)" />
				<Bike jersey={mustard} />
			</g>
			{bikes.map((bike) => (
				<g
					key={bike.number}
					transform={`translate(280 62) rotate(${-bike.angle}) translate(0 ${bike.radius}) rotate(180)`}
				>
					{bike.jersey === null ? (
						<ellipse
							rx="42"
							ry="50"
							cy="4"
							fill="oklch(0.82 0.13 80 / .28)"
							css={glowCss}
						/>
					) : null}
					<Bike jersey={bike.jersey} hair={bike.hair} />
				</g>
			))}
			<text x="126" y="354" css={bikeTextCss}>
				Bike 7
			</text>
		</svg>
	)
}

function Bike({
	jersey,
	hair = 'black',
}: {
	jersey: string | null
	hair?: keyof typeof hairs
}) {
	const open = jersey === null
	return (
		<g strokeLinecap="round" fill="none" transform="scale(1 -1)">
			<path
				d="M0 -30V30M-12 32H12M-15 -22H15"
				stroke={open ? 'oklch(0.87 0.12 82)' : 'oklch(0.55 0.03 250)'}
				strokeWidth="6"
			/>
			<ellipse
				cy="19"
				rx="6"
				ry="10"
				fill={open ? 'oklch(0.87 0.12 82)' : 'oklch(0.55 0.03 250)'}
			/>
			{open ? null : (
				<>
					<path
						d="M-13 6L-14 -20M13 6L14 -20"
						stroke={skins.tan}
						strokeWidth="7"
					/>
					<rect x="-18" y="-3" width="36" height="25" rx="12" fill={jersey} />
					<circle cy="-1" r="9.5" fill={hairs[hair]} />
				</>
			)}
		</g>
	)
}

const queue = [
	{
		name: 'Philippa',
		rule: 'Never before 5:30.',
		outcome: 'Left asleep. She keeps first place for Friday.',
	},
	{
		name: 'Anselm',
		rule: 'Forty minutes out, needs an hour.',
		outcome: 'Skipped, because he can’t make it and would feel bad saying no.',
	},
	{
		name: 'Noor',
		rule: 'Up with the baby. Text whenever.',
		outcome: 'Asked at 5:09. “YES.” Bike 7 is hers at 5:10.',
	},
] as const

const board = [
	{
		day: 'Wed',
		classes: [
			['9:15', 'Barre', 'Teun'],
			['noon', 'Mat', 'Bram'],
			['6:00', 'Flow', 'Odalys'],
		],
	},
	{
		day: 'Thu',
		classes: [
			['9:15', 'Reformer', 'Renske', 'Odalys'],
			['noon', 'Mat', 'Teun'],
			['6:00', 'Reformer', 'Bram'],
		],
	},
	{
		day: 'Fri',
		classes: [
			['9:15', 'Barre', 'Teun'],
			['noon', 'Reformer', 'Renske'],
			['5:30', 'Slow flow', 'Odalys'],
		],
	},
] as const

const stamps = Array.from({ length: 16 }, (_, i) => i)

export function Page() {
	const [rule, setRule] = useState<Rule>('own')
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="gyms-studios"
				action="Find your empty spots"
				lead="You know whose spot that is. You just can’t watch forty classes a week. Tell your agent how your studio works, and Kody runs the software that keeps count, fills the bikes, covers the sick days and tells the right coach when a regular goes quiet."
				visual={<StudioRoom />}
			/>

			<ForSection
				tone="panel"
				title="Ten days gone means something different for everyone"
				lead="Most at-risk lists pick a number of days and apply it to the whole membership. You’d never do that. You know who comes twice a week and who vanishes whenever work puts him on a plane."
			>
				<div css={rhythmsCss}>
					<div css={ruleBarCss}>
						<div role="group" aria-label="When to flag a member">
							<Button
								size="sm"
								variant={rule === 'own' ? 'primary' : 'secondary'}
								aria-pressed={rule === 'own'}
								onClick={() => setRule('own')}
							>
								Each person’s own rhythm
							</Button>
							<Button
								size="sm"
								variant={rule === 'flat' ? 'primary' : 'secondary'}
								aria-pressed={rule === 'flat'}
								onClick={() => setRule('flat')}
							>
								14 days for everybody
							</Button>
						</div>
						<ul css={legendCss}>
							<li>
								<i className="came" /> Came to class
							</li>
							<li>
								<i className="missed" /> Usual day, missed
							</li>
							<li>
								<i className="flag" /> Someone gets told
							</li>
						</ul>
					</div>
					<p css={weeksCss}>
						<span>Week 1</span>
						<span>Week 8</span>
					</p>
					<ul aria-live="polite">
						{members.map((member) => (
							<li key={member.name} css={memberCss}>
								<div className="who">
									<h3>{member.name}</h3>
									<p>{member.who}</p>
								</div>
								<Rhythm member={member} rule={rule} />
								<p className="say">{member[rule].note}</p>
							</li>
						))}
					</ul>
				</div>
			</ForSection>

			<section css={nightCss}>
				<div css={[wrapCss, nightInnerCss]}>
					<div css={nightHeadCss}>
						<h2>Your 6 a.m. waitlist is asleep</h2>
						<p>
							Gus cancels at 5:08 with a sick kid. Blast the whole waitlist and
							you wake three people for one bike. So the software asks them the
							way you would, one at a time, by what each of them told you.
						</p>
					</div>
					<BikeRoom />
					<ol css={queueCss}>
						{queue.map((person) => (
							<li key={person.name}>
								<h3>{person.name}</h3>
								<p className="rule">{person.rule}</p>
								<p>{person.outcome}</p>
							</li>
						))}
					</ol>
					<p css={gusCss}>
						Gus is inside the late-cancel window. It’s his first in a year, and
						you always let the first one go, so nobody charges him $15 for a
						feverish four-year-old. The third one in a month still pays.
					</p>
				</div>
			</section>

			<ForSection title="Renske has a fever, and eleven people have reformer at 9:15">
				<div css={subCss}>
					<div css={boardCss}>
						{board.map((column) => (
							<div key={column.day}>
								<h3>{column.day}</h3>
								<ul>
									{column.classes.map(([time, name, teacher, sub]) => (
										<li key={time}>
											<span className="time">{time}</span>
											<span>{name}</span>
											{sub ? (
												<>
													<s>{teacher}</s>
													<strong>{sub}</strong>
												</>
											) : (
												<span>{teacher}</span>
											)}
										</li>
									))}
								</ul>
							</div>
						))}
					</div>
					<div css={subCopyCss}>
						<p className="lede">
							She texts “can’t do it, so sorry” at 6:40. The group chat of
							fourteen teachers never lights up.
						</p>
						<p>
							Two other people can teach reformer. Bram has the evening one, and
							you don’t like giving anyone a split day. Odalys knows the springs
							and lives ten minutes away, so she’s asked first. When she says
							yes, the schedule changes and the eleven hear who’s teaching
							before they’ve left the house.
						</p>
					</div>
					<div css={payCss}>
						<div className="intro">
							<h3>Then payday remembers it</h3>
							<p>
								Base rate, heads over six, a little extra for covering. Your pay
								rules are strange because you made them fair, and the total
								reaches payroll already worked out.
							</p>
						</div>
						<dl>
							<div>
								<dt>Reformer, Thursday 9:15</dt>
								<dd>$38</dd>
							</div>
							<div>
								<dt>11 came, $3 a head after six</dt>
								<dd>$15</dd>
							</div>
							<div>
								<dt>Covered on the day</dt>
								<dd>$12</dd>
							</div>
							<div className="total">
								<dt>Odalys</dt>
								<dd>$65</dd>
							</div>
						</dl>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="January has house rules, and members will argue them"
			>
				<div css={januaryCss}>
					<div css={posterCss}>
						<p className="name">Cold Feet Challenge</p>
						<p>16 classes by January 31</p>
						<div css={stampsCss} aria-hidden="true">
							{stamps.map((i) => (
								<svg key={i} viewBox="0 0 60 60">
									<circle cx="30" cy="30" r="27" className="slot" />
									{i < 11 ? (
										<path
											d="M30 30a4 4 0 0 1 8 0a8 8 0 0 1-16 0a12 12 0 0 1 24 0a16 16 0 0 1-32 0a20 20 0 0 1 40 0q0 9-5 15"
											className="roll"
											transform={`rotate(${(i * 67) % 360} 30 30) translate(3 3) scale(.88)`}
										/>
									) : null}
								</svg>
							))}
						</div>
						<ul>
							<li>Bring a friend, count it twice.</li>
							<li>Noon classes are worth two until they fill.</li>
							<li>Kid home sick? Your clock stops.</li>
						</ul>
					</div>
					<div css={januaryCopyCss}>
						<div>
							<h3>Write the poster. The scoring follows it.</h3>
							<p>
								Check-ins fill the board by themselves, so nobody re-counts
								stickers on the 30th. When someone asks whether Saturday’s
								double session counts as two, you answer once in a text and
								everyone’s total is right.
							</p>
							<p>
								In February the board comes down. The people who only came for
								the challenge get asked which class they’d keep.
							</p>
						</div>
						<div>
							<h3>The trial ends with a teacher</h3>
							<p>
								Someone on a two-week pass takes a third class on Tuesday. Bram
								gets two lines before he starts: she’s been to mat twice, both
								at noon, and she hasn’t tried the reformer. He says hello by
								name and points at Thursday.
							</p>
							<p>
								The membership offer goes out that evening, from him, with the
								noon classes she can actually get to.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Billed by the location, the month and the challenge entrant"
				lead="Studio platforms sell you the bookings, then the texts, the app and the automations in the next plan up. Describe your floor once and the software is yours, odd rules and all."
			>
				<ForLedger
					rows={[
						{
							name: 'Mindbody',
							price: 'Starter: starting at $79 USD/month per location',
							job: 'Class schedule, booking, memberships',
							instead:
								'A timetable and waitlist that know who’s a morning person and which cancellations you forgive.',
						},
						{
							name: 'PushPress Grow',
							price: '$329/month',
							job: 'Trial leads, automated email and SMS, website',
							instead:
								'A nudge to the coach who taught her, with a draft in your studio’s voice.',
						},
						{
							name: 'WellnessLiving BusinessPro',
							price: '$349/mo paid monthly, before promotions',
							job: 'Booking, staff, rewards and a branded client app',
							instead:
								'Sub requests by text, and pay worked out from the heads that were really in the room.',
						},
						{
							name: 'ChallengeRunner',
							price: 'Core: $15/week for 1 to 50 participants',
							job: 'Challenge sign-ups, points and leaderboards',
							instead:
								'Your January rules, scored from the check-ins you already take.',
						},
					]}
					keep={[
						'Stripe',
						'QuickBooks',
						'Payroll',
						'Google Calendar',
						'Your door system',
						'Your studio’s phone number',
					]}
					keepNote="Dues still run through your card processor and teachers still get paid by payroll. Kody works through both, so no member has to re-enter a card in the middle of January."
					sources={[
						{
							label: 'Mindbody',
							href: 'https://www.mindbodyonline.com/business/pricing',
						},
						{ label: 'PushPress', href: 'https://www.pushpress.com/pricing' },
						{
							label: 'WellnessLiving',
							href: 'https://www.wellnessliving.com/pricing/',
						},
						{
							label: 'ChallengeRunner',
							href: 'https://challengerunner.com/pricing',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="gyms-studios"
				title="Find the empty mats before Monday’s first class"
				prompt="I run a small fitness studio with about 180 members and fourteen teachers. I’ll give you a check-in export. Work out each person’s normal rhythm and show me who has broken theirs, newest members first. For each one, tell me which teacher knows them best and draft a two-line text from that teacher. Leave out anyone who always comes in bursts. Do it again every Thursday morning."
			/>
		</ForPage>
	)
}

const leave = keyframes({
	'0%, 45%': { opacity: 1 },
	'100%': { opacity: 0 },
})
const appear = keyframes({ '0%, 80%': { opacity: 0 }, '100%': { opacity: 1 } })
const spin = keyframes({ to: { transform: 'rotate(1080deg)' } })
const glow = keyframes({ from: { opacity: 0 } })

const leavingCss: CSSObject = {
	opacity: 0,
	animation: `${leave} 2.6s ease-in-out backwards`,
}
const arrivingCss: CSSObject = {
	animation: `${appear} 3s ease-out backwards`,
}
const fanCss: CSSObject = { animation: `${spin} 5s ease-out` }
const spotTextCss: CSSObject = {
	fill: 'oklch(0.42 0.16 8)',
	fontFamily: 'var(--font-display)',
	fontSize: 25,
	fontWeight: 700,
	textAnchor: 'middle',
}
const roomFigureCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	maxWidth: '38rem',
	marginInline: 'auto',
	width: '100%',
}
const roomCss: CSSObject = { display: 'block', width: '100%', height: 'auto' }
const roomCaptionCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	color: colors.textMuted,
	'& .note': {
		fontSize: '1.15rem',
		fontWeight: 600,
		color: 'var(--for-accent)',
	},
}

const rhythmsCss: CSSObject = { display: 'grid', gap: spacing.md }
const ruleBarCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.lg,
	'& > div': { display: 'flex', flexWrap: 'wrap', gap: spacing.sm },
}
const legendCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	fontSize: '.92rem',
	color: colors.textMuted,
	'& li': { display: 'flex', alignItems: 'center', gap: spacing.sm },
	'& i': {
		width: 11,
		height: 11,
		borderRadius: '50%',
		boxSizing: 'border-box',
	},
	'& .came': { background: colors.text },
	'& .missed': { border: `2px solid ${colors.textMuted}` },
	'& .flag': {
		width: 4,
		height: 20,
		borderRadius: 2,
		background: 'var(--for-accent)',
	},
}
const memberGrid = 'minmax(0, .8fr) minmax(0, 2fr) minmax(0, 1.25fr)'
const weeksCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	fontSize: '.88rem',
	color: colors.textMuted,
	// Lines up with the middle column below.
	marginLeft: `calc((100% - ${spacing.xl} * 2) * .8 / 4.05 + ${spacing.xl})`,
	marginRight: `calc((100% - ${spacing.xl} * 2) * 1.25 / 4.05 + ${spacing.xl})`,
	'@media (max-width: 860px)': { marginInline: 0 },
}
const memberCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: memberGrid,
	gap: `${spacing.sm} ${spacing.xl}`,
	alignItems: 'center',
	paddingBlock: spacing.lg,
	borderTop: '1px solid var(--for-line)',
	'& h3': { fontSize: '1.35rem', fontWeight: 650, lineHeight: 1.3 },
	'& .who p': { fontSize: '.95rem', color: colors.textMuted, lineHeight: 1.4 },
	'& .say': { display: 'grid', alignContent: 'center', lineHeight: 1.45 },
	'@media (min-width: 861px)': { '& .say': { minHeight: '4.4em' } },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const rhythmCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'& .week': { fill: 'var(--for-paper)' },
	'& .came': { fill: colors.text },
	'& .missed': { fill: 'none', stroke: colors.textMuted, strokeWidth: 1.8 },
	'& .flag': {
		stroke: 'var(--for-accent)',
		strokeWidth: 5,
		strokeLinecap: 'round',
	},
}

const nightMuted = 'oklch(0.82 0.025 240)'
const nightCss: CSSObject = {
	background: 'oklch(0.23 0.045 258)',
	color: 'oklch(0.96 0.008 240)',
}
const nightInnerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const nightHeadCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h2': {
		fontSize: 'clamp(2.2rem, 5vw, 3.8rem)',
		fontWeight: 700,
		lineHeight: 1.02,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', color: nightMuted, maxWidth: '34rem' },
}
const bikeRoomCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
}
const bikeTextCss: CSSObject = {
	fill: 'oklch(0.87 0.12 82)',
	fontFamily: 'var(--font-display)',
	fontSize: 24,
	fontWeight: 700,
	textAnchor: 'middle',
}
const glowCss: CSSObject = { animation: `${glow} 1.6s ease-out .4s backwards` }
const queueCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'grid',
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, .7fr) minmax(0, 1.2fr) minmax(0, 2fr)',
		gap: `${spacing.xs} ${spacing.xl}`,
		alignItems: 'baseline',
		paddingBlock: spacing.md,
		borderTop: '1px solid oklch(0.45 0.045 255)',
		color: nightMuted,
	},
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& li:last-of-type, & li:last-of-type .rule': {
		color: 'oklch(0.89 0.11 84)',
	},
	'& .rule': { color: 'oklch(0.96 0.008 240)' },
	'@media (max-width: 700px)': {
		'& li': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
}
const gusCss: CSSObject = {
	gridColumn: '1 / -1',
	maxWidth: '44rem',
	color: nightMuted,
}

const boardInk = 'oklch(0.32 0.08 262)'
const subCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const boardCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	padding: `clamp(${spacing.sm}, 2vw, ${spacing.lg})`,
	border: '9px solid oklch(0.74 0.012 240)',
	borderRadius: 8,
	background: 'oklch(0.985 0.003 230)',
	color: boardInk,
	'& > div + div': { borderLeft: '2px solid oklch(0.8 0.03 262)' },
	'& h3': {
		paddingInline: spacing.sm,
		fontSize: 'clamp(1.2rem, 2.4vw, 1.7rem)',
		fontWeight: 700,
	},
	'& li': {
		display: 'grid',
		alignContent: 'start',
		minHeight: '7.7rem',
		padding: spacing.sm,
		fontSize: 'clamp(.86rem, 1.5vw, 1.05rem)',
		lineHeight: 1.35,
	},
	'& .time': { fontWeight: 700 },
	'& s': { color: 'oklch(0.5 0.03 262)' },
	'& strong': {
		fontSize: '1.2em',
		color: 'oklch(0.5 0.19 8)',
		transform: 'rotate(-3deg)',
		transformOrigin: 'left',
	},
}
const subCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	color: colors.textMuted,
	'& .lede': { fontSize: '1.3rem', lineHeight: 1.4, color: colors.text },
}
const payCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
	gap: `${spacing.lg} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	paddingTop: spacing.xl,
	borderTop: '1px solid var(--for-line)',
	'& .intro': { display: 'grid', gap: spacing.sm, alignContent: 'start' },
	'& .intro p': { color: colors.textMuted },
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& dl > div': {
		display: 'flex',
		justifyContent: 'space-between',
		gap: spacing.md,
		paddingBlock: spacing.xs,
	},
	'& dd': { fontVariantNumeric: 'tabular-nums' },
	'& .total': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.7rem',
		fontWeight: 700,
		color: 'var(--for-accent)',
	},
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const januaryCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const posterCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	maxWidth: '27rem',
	padding: `clamp(${spacing.lg}, 4vw, ${spacing.xl})`,
	background: 'oklch(0.46 0.16 8)',
	color: 'oklch(0.98 0.01 20)',
	transform: 'rotate(-1.5deg)',
	fontWeight: 550,
	boxShadow: '0 18px 30px -22px rgb(0 0 0 / .6)',
	'& .name': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(2.6rem, 5vw, 3.6rem)',
		fontWeight: 750,
		lineHeight: 0.95,
		letterSpacing: '-0.03em',
	},
	'& li': { paddingBlock: spacing.xs },
}
const stampsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	gap: spacing.sm,
	'& svg': { display: 'block', width: '100%' },
	'& .slot': { fill: 'oklch(0.39 0.14 8)' },
	'& .roll': {
		fill: 'none',
		stroke: 'oklch(0.86 0.12 84)',
		strokeWidth: 3.2,
		strokeLinecap: 'round',
	},
}
const januaryCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing['2xl'],
	'& > div': { display: 'grid', gap: spacing.sm },
	'& h3': { fontSize: '1.6rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
}
