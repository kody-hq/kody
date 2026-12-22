/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type ReactNode } from 'react'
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
	accent: ['oklch(0.43 0.12 252)', 'oklch(0.83 0.12 82)'],
	paper: ['oklch(0.975 0.006 240)', 'oklch(0.185 0.03 258)'],
	panel: ['oklch(0.935 0.014 245)', 'oklch(0.235 0.036 258)'],
}

/* ---------- The building, cut in half ---------- */

const floorHeight = 128
const roofLine = 92
const floorTop = (index: number) => roofLine + index * floorHeight

/** Feet at the origin, so people stand on whatever they are placed on. */
function Person(props: {
	x: number
	y: number
	shirt: string
	flip?: boolean
}) {
	return (
		<g
			transform={`translate(${props.x} ${props.y}) scale(${props.flip ? -1 : 1} 1)`}
		>
			<path d="M-6 0V-26H7V0H2V-20H-1V0Z" className="trouser" />
			<path d="M-8-24V-41Q-8-49 0-49T8-41V-24Z" fill={props.shirt} />
			<path d="M4-43 19-34" stroke={props.shirt} className="arm" />
			<circle cy="-57" r="7" className="skin" />
			<path d="M-7-57A7 7 0 0 1 6-61Q1-59-3-59L-5-53Z" className="hair" />
		</g>
	)
}

const bookColors = ['#b9483a', '#2f5d8c', '#d9a441', '#3e7a66', '#7a4d6e']

function LegalFloor() {
	return (
		<>
			{[0, 1, 2].map((shelf) => (
				<g key={shelf}>
					{Array.from({ length: 9 }, (_, i) => (
						<rect
							key={i}
							x={254 + i * 8}
							y={22 + shelf * 32 + ((i * 5 + shelf * 3) % 4) * 2}
							width="6.5"
							height={24 - ((i * 5 + shelf * 3) % 4) * 2}
							fill={bookColors[(i * 2 + shelf) % 5]}
						/>
					))}
					<rect
						x="250"
						y={46 + shelf * 32}
						width="78"
						height="4"
						className="wood"
					/>
				</g>
			))}
			<rect x="248" y="14" width="4" height="104" className="wood" />
			<rect x="326" y="14" width="4" height="104" className="wood" />
			{/* One contract, too long for the desk */}
			<rect x="96" y="76" width="122" height="6" className="wood" />
			<path d="M202 82V118M112 82V118" className="leg" />
			<path d="M128 73H190V76H128Z" className="page" />
			<path
				d="M96 73H130V76H96V108Q96 115 88 115H50V111H86Q91 111 91 106V78Q91 73 96 73Z"
				className="page"
			/>
			<path d="M54 113H62M66 113H80" className="redline" />
			<path d="M93.500 82V88M93.500 92V104" className="redline" />
			<path d="M200 76V58L188 50" className="lamp" />
			<path d="M180 54 190 44 196 52Z" className="gold" />
			<Person x={232} y={118} shirt="#2f5d8c" flip />
		</>
	)
}

const containers = [
	[196, 92, '#b9483a'],
	[264, 92, '#2f7a78'],
	[196, 66, '#d9a441'],
	[264, 66, '#2f5d8c'],
	[264, 40, '#b9483a'],
] as const

function SupplyFloor() {
	return (
		<>
			{/* Route map on the wall */}
			<rect x="46" y="40" width="104" height="52" rx="2" className="map" />
			<path d="M46 40H66Q76 50 64 60T58 92H46Z" className="land" />
			<path d="M150 40H128Q118 52 130 62T134 92H150Z" className="land" />
			<path d="M66 72Q96 40 126 66" className="route" />
			<circle cx="66" cy="72" r="3.500" className="pin" />
			<circle cx="126" cy="66" r="3.500" className="pin" />
			<path d="M88 58H104L101 64H91ZM94 58V53H99V58Z" className="ship" />
			{containers.map(([x, y, fill]) => (
				<g key={`${x}-${y}`}>
					<rect x={x} y={y} width="65" height="25" rx="1" fill={fill} />
					<path
						d={`M${x + 9} ${y + 4}V${y + 21}M${x + 18} ${y + 4}V${y + 21}M${x + 27} ${y + 4}V${y + 21}M${x + 36} ${y + 4}V${y + 21}M${x + 45} ${y + 4}V${y + 21}M${x + 55} ${y + 4}V${y + 21}`}
						className="rib"
					/>
				</g>
			))}
			<Person x={168} y={118} shirt="#d0682f" />
			<rect x="184" y="78" width="4" height="15" rx="1" className="dark" />
		</>
	)
}

function PeopleFloor() {
	return (
		<>
			{/* Badges waiting on their hooks */}
			<path d="M52 48H116" className="rail" />
			{[62, 84, 106].map((x, i) => (
				<g key={x}>
					<path d={`M${x} 48V58`} className="rail" />
					<rect
						x={x - 7}
						y="58"
						width="14"
						height="19"
						rx="2"
						className="page"
					/>
					<circle cx={x} cy="65" r="3" fill={bookColors[i]} />
					<path d={`M${x - 4} 72H${x + 4}`} className="rail" />
				</g>
			))}
			<Person x={142} y={118} shirt="#3e7a66" />
			<Person x={184} y={118} shirt="#b9483a" flip />
			{/* Day-one desk */}
			<rect x="214" y="80" width="112" height="6" className="wood" />
			<path d="M222 86V118M318 86V118" className="leg" />
			<path d="M230 80H264L260 58H226Z" className="dark" />
			<path d="M232 61H256L258.500 76H234Z" className="screen" />
			<path d="M280 80V64H308V80Z" className="gold" />
			<path d="M294 64V80M280 70H308" className="ribbon" />
			<path d="M294 64Q284 52 286 62T294 64 302 62 294 64" className="ribbon" />
			<path d="M52 118 55 100H73L76 118Z" fill="#b9693a" />
			<path
				d="M64 100Q46 96 50 82 64 86 64 100 66 80 80 82 82 96 64 100Z"
				className="leaf"
			/>
		</>
	)
}

function FieldFloor() {
	return (
		<>
			<rect x="38" y="36" width="96" height="82" className="door" />
			<path d="M38 48H134M38 60H134M38 72H134" className="slat" />
			<rect x="38" y="74" width="96" height="44" className="outside" />
			{/* Van, loaded */}
			<path d="M170 48H300" className="ladder" />
			<path
				d="M170 42H300M184 42V48M202 42V48M220 42V48M238 42V48M256 42V48M274 42V48M290 42V48"
				className="ladder"
			/>
			<path d="M190 48V56M272 48V56" className="ladder" />
			<path
				d="M154 106V84L172 80 184 58Q186 55 190 55H314Q320 55 320 61V106Z"
				className="van"
			/>
			<path d="M178 80 189 62H210V80Z" className="screen" />
			<path d="M154 92H320" className="stripe" />
			<circle cx="186" cy="106" r="12" className="tire" />
			<circle cx="186" cy="106" r="5" className="hub" />
			<circle cx="288" cy="106" r="12" className="tire" />
			<circle cx="288" cy="106" r="5" className="hub" />
			<path d="M154 88H160V94H154Z" className="gold" />
			<Person x={112} y={118} shirt="#d9a441" />
			<path d="M124 106H146V118H124ZM130 106V101H140V106" className="toolbox" />
		</>
	)
}

const towerFloors: ReadonlyArray<{
	name: string
	core: string
	room: ReactNode
}> = [
	{ name: 'Legal', core: 'Access', room: <LegalFloor /> },
	{ name: 'Supply chain', core: 'Credentials', room: <SupplyFloor /> },
	{ name: 'HR', core: 'Approvals', room: <PeopleFloor /> },
	{ name: 'Field service', core: 'Activity', room: <FieldFloor /> },
]

const foundations = [
	['SAP', 28, 60],
	['Workday', 96, 102],
	['Salesforce', 206, 124],
	['Okta', 430, 98],
] as const

function Tower() {
	const ground = floorTop(4)
	return (
		<svg
			viewBox="0 0 560 724"
			role="img"
			aria-label="An office tower cut open. Legal, supply chain, HR and field service each have their own floor. One shaft carries access, credentials, approvals and activity through all of them, down to SAP, Workday, Salesforce and Okta in the foundations."
			css={towerCss}
		>
			{/* Roof plant and lift motor room */}
			<path d="M330 88V44H430V88Z" className="mass" />
			<path d="M340 88V54H420V88Z" className="shaft" />
			<circle cx="395" cy="70" r="11" className="wheel" />
			<path d="M60 88V62H128V88ZM70 70H118M70 78H118" className="plant" />
			<path d="M170 88V50M170 50 158 88M170 50 182 88" className="mast" />
			<circle cx="170" cy="46" r="4" className="gold" />
			<path d="M0 612H560V724H0Z" className="earth" />
			<rect x="16" y="84" width="528" height="532" className="mass" />
			{towerFloors.map((floor, index) => (
				<g key={floor.name} transform={`translate(0 ${floorTop(index)})`}>
					<rect
						x="26"
						width="306"
						height="118"
						className={`room room${index}`}
					/>
					{floor.room}
					<text x="38" y="26" className="name">
						{floor.name}
					</text>
					{/* Stairs, one flight per floor */}
					<rect x="428" width="106" height="118" className="stairwell" />
					<rect x="518" y="14" width="16" height="74" className="screen" />
					<path
						d="M436 118V108H446V98H456V88H466V78H476V68H486V58H496V48H506V38H516"
						className="stairs"
					/>
					<path d="M440 82 512 10" className="handrail" />
				</g>
			))}
			{/* Foundations: the systems that stay */}
			<rect x="16" y="612" width="528" height="96" className="mass" />
			{foundations.map(([name, x, width]) => (
				<g key={name}>
					<rect
						x={x}
						y="634"
						width={width}
						height="54"
						rx="4"
						className="tank"
					/>
					<text x={x + width / 2} y="668" className="tankName">
						{name}
					</text>
				</g>
			))}
			{/* The core, top to bottom */}
			<rect x="340" y={roofLine} width="80" height="606" className="shaft" />
			<path d="M395 81V690" className="cable" />
			{towerFloors.map((floor, index) => (
				<text
					key={floor.core}
					transform={`translate(361 ${floorTop(index) + 59}) rotate(-90)`}
					className="coreName"
				>
					{floor.core}
				</text>
			))}
			<g css={carCss}>
				<rect
					x="374"
					y={roofLine + 34}
					width="42"
					height="84"
					rx="2"
					className="car"
				/>
				<circle cx="395" cy={roofLine + 62} r="9" className="key" />
				<path
					d={`M395 ${roofLine + 71}V${roofLine + 98}M395 ${roofLine + 88}H403M395 ${roofLine + 96}H405`}
					className="key"
				/>
			</g>
			<path
				d={`M0 ${ground + 8}H16M544 ${ground + 8}H560`}
				className="groundLine"
			/>
		</svg>
	)
}

/* ---------- Pick a floor ---------- */

const clauseCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	padding: spacing.lg,
	background: colors.surface,
	fontSize: '.95rem',
	'& .clause': { fontSize: '1.2rem', lineHeight: 1.5 },
	'& del': { color: 'light-dark(oklch(0.5 0.18 27), oklch(0.77 0.13 27))' },
	'& ins': {
		color: 'light-dark(oklch(0.45 0.1 155), oklch(0.82 0.12 155))',
		textUnderlineOffset: '.2em',
	},
}
const boxesCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	'& li': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'space-between',
		gap: `0 ${spacing.lg}`,
		padding: `${spacing.md} ${spacing.lg}`,
		// Corrugated steel, seen from the side.
		background:
			'repeating-linear-gradient(90deg, transparent 0 14px, rgb(0 0 0 / .09) 14px 17px) oklch(0.4 0.07 215)',
		color: 'white',
	},
	'& .late': { backgroundColor: 'oklch(0.47 0.15 30)' },
}
const dayOneCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 17rem), 1fr))',
	gap: `${spacing.md} ${spacing.xl}`,
	'& li': { position: 'relative', paddingLeft: spacing.xl },
	'& li::before': {
		content: '""',
		position: 'absolute',
		left: 0,
		top: '.3rem',
		width: '1.05rem',
		height: '1.05rem',
		boxSizing: 'border-box',
		border: '2px solid var(--for-accent)',
		borderRadius: '50%',
	},
	'& .done::before': { background: 'var(--for-accent)' },
}
const briefCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	maxWidth: '30rem',
	padding: `${spacing.md} ${spacing.lg}`,
	borderRadius: '1.2rem 1.2rem 1.2rem .3rem',
	background: colors.surface,
}

const floors = {
	legal: {
		label: 'Legal',
		tool: 'Contract desk',
		title: 'Sales stops asking where the contract is',
		body: 'Requests still arrive by email, because sales will always email. Standard NDAs go straight back on your paper. Anything with a changed clause lands with the right lawyer, next to the fallback your playbook already allows.',
		artifact: (
			<div css={clauseCss}>
				<p>Hallam Freight, master services agreement, clause 11.2</p>
				<p className="clause">
					Supplier’s total liability shall <del>be unlimited</del>{' '}
					<ins>not exceed the fees paid in the prior twelve months</ins>.
				</p>
				<p>Second fallback in the playbook. Waiting on Adaeze since 9:40.</p>
			</div>
		),
		core: [
			['Access', 'Deal teams see the status. Only Legal reads the draft.'],
			[
				'Credentials',
				'The tool files signed copies. Nobody holds its password.',
			],
			['Approvals', 'Uncapped liability goes to the general counsel.'],
			['Activity', 'Every version, with who accepted which redline.'],
		],
	},
	supply: {
		label: 'Supply chain',
		tool: 'Free-day watch',
		title: 'The box moves before the port starts charging',
		body: 'Arrival notices come in from six forwarders in six formats. Now the last free day is read off each one, matched to the purchase order in SAP, and the planner hears about the container that has no truck yet.',
		artifact: (
			<ul css={boxesCss}>
				<li>
					<span>Savannah, brake housings</span>
					<b>Truck booked Tue, free until Thu</b>
				</li>
				<li className="late">
					<span>Long Beach, harness clips</span>
					<b>No truck, free until tomorrow</b>
				</li>
				<li>
					<span>Rotterdam, castings</span>
					<b>Customs hold, evidence saved daily</b>
				</li>
			</ul>
		),
		core: [
			['Access', 'Planners see their own lanes and plants.'],
			['Credentials', 'Reads purchase orders in SAP. Can’t change one.'],
			['Approvals', 'Expedited freight over $5,000 needs the plant manager.'],
			['Activity', 'The day-by-day record you’ll want when a fee is wrong.'],
		],
	},
	hr: {
		label: 'HR',
		tool: 'Day-one list',
		title: 'Omar starts Monday, and he has a badge',
		body: 'A signed offer in Workday sets off the work that used to be nine emails to four departments. Each group gets its piece where it already works, and the hiring manager gets one note on Friday.',
		artifact: (
			<ul css={dayOneCss}>
				<li className="done">Laptop, at the Austin front desk</li>
				<li className="done">Badge printed, photo from his recruiter</li>
				<li className="done">Payroll forms back in Workday</li>
				<li>Forklift certificate, asked again this morning</li>
			</ul>
		),
		core: [
			['Access', 'Managers see their hires. Pay stays with HR.'],
			[
				'Credentials',
				'Workday access belongs to the tool, scoped to new starts.',
			],
			['Approvals', 'A person in HR signs off before any system access opens.'],
			['Activity', 'Who opened a personnel record, and when.'],
		],
	},
	field: {
		label: 'Field service',
		tool: 'Van briefing',
		title: 'The tech knows the gate code before the gate',
		body: 'Tomorrow’s jobs arrive as one text per stop: the last three visits, the site contact who picks up, and whether the part is on the van. Notes spoken in the parking lot go back on the service record.',
		artifact: (
			<div css={briefCss}>
				<p>
					<strong>7:30, Dunmore cold storage, dock 4</strong>
				</p>
				<p>
					Compressor 2 again. Same alarm in May and August, and both times we
					replaced the sensor. Bring the wiring harness, it’s on van 12.
				</p>
				<p>Gate 4471. Ask for Lou, she’s in from 7.</p>
			</div>
		),
		core: [
			['Access', 'Techs get their own stops, on the day they’re due.'],
			['Credentials', 'The customer record is reached through the tool only.'],
			[
				'Approvals',
				'Free warranty labor past four hours asks the region lead.',
			],
			[
				'Activity',
				'Which tech closed the job and what they told the customer.',
			],
		],
	},
} as const
type Floor = keyof typeof floors
const floorKeys = Object.keys(floors) as Array<Floor>

function FloorPicker() {
	const [floor, setFloor] = useState<Floor>('legal')
	const current = floors[floor]
	return (
		<div css={pickerCss}>
			<div role="group" aria-label="Choose a floor" css={liftCss}>
				<span
					aria-hidden
					css={liftCarCss}
					style={{
						transform: `translateY(${floorKeys.indexOf(floor) * 100}%)`,
					}}
				/>
				{floorKeys.map((key) => (
					<div key={key} css={stopCss}>
						<Button
							size="sm"
							variant={key === floor ? 'primary' : 'secondary'}
							aria-pressed={key === floor}
							onClick={() => setFloor(key)}
						>
							{floors[key].label}
						</Button>
						<span>{floors[key].tool}</span>
					</div>
				))}
			</div>
			<div aria-live="polite" css={floorDetailCss}>
				<div css={floorCopyCss}>
					<h3>{current.title}</h3>
					<p>{current.body}</p>
				</div>
				{current.artifact}
				<dl css={coreListCss}>
					{current.core.map(([term, rule]) => (
						<div key={term}>
							<dt>{term}</dt>
							<dd>{rule}</dd>
						</div>
					))}
				</dl>
			</div>
		</div>
	)
}

/* ---------- One request, two histories ---------- */

const ticket = [
	['Mar 4', 'Submitted. Returns team needs a way to log damaged pallets.'],
	['Mar 21', 'Sent back. Please attach a business case and a cost center.'],
	['May 9', 'Scored 14 of 25 at the intake meeting. Below the line.'],
	['Aug 30', 'Moved to next year’s planning cycle.'],
] as const

const phases = [
	['Requirements workshops', 1, 4],
	['Vendor selection and legal', 3, 8],
	['Configuration', 7, 13],
	['Integrations', 9, 16],
	['Training and go-live', 15, 19],
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="enterprise"
				action="Start with one department"
				lead="Legal, HR, supply chain and field service all have a tool they’ve wanted for years. With Kody they describe it to their agent and use it that day. IT decides who gets in, what each tool can touch, and which steps wait for a signature."
				visual={<Tower />}
			/>

			<ForSection
				title="What the business did while the ticket was open"
				lead="It’s forty lines of logic for eleven people. Nobody can justify a project for it, so it waits, and the work finds its own way around you."
			>
				<div css={historiesCss}>
					<div css={ticketCss}>
						<h3>In the IT queue</h3>
						<ol>
							{ticket.map(([date, note]) => (
								<li key={date}>
									<span>{date}</span>
									<p>{note}</p>
								</li>
							))}
						</ol>
						<p aria-hidden css={stampCss}>
							Deferred
						</p>
					</div>
					<div css={sheetCss}>
						<h3>On the shared drive</h3>
						<p className="file">
							Returns_tracker_FINAL_v7 (Margit’s copy).xlsx
						</p>
						<dl>
							<div>
								<dt>Opened by</dt>
								<dd>Three warehouses, two carriers and a temp</dd>
							</div>
							<div>
								<dt>Password</dt>
								<dd>On a sticky note in the Reno office</dd>
							</div>
							<div>
								<dt>The macro</dt>
								<dd>Only Margit understands it</dd>
							</div>
							<div>
								<dt>Margit</dt>
								<dd>Left in August</dd>
							</div>
						</dl>
					</div>
				</div>
				<p css={asideCss}>
					With Kody, the returns team describes the same sheet on March 4 and
					has a real tool on March 4. It belongs to the company, it’s listed
					with everything else they’ve built, and it’s still there after
					Margit’s goodbye lunch.
				</p>
			</ForSection>

			<ForSection
				tone="panel"
				title="Take the elevator. The rules ride along."
				lead="Each department’s tool looks nothing like the next one’s. The four controls beside it are the same four on every floor, and IT holds them."
			>
				<FloorPicker />
			</ForSection>

			<ForSection
				title="The rollout takes eighteen months. The reorg comes in month six."
				lead="You’ve seen this plan. It has a steering committee, a color-coded status and a go-live that lands in somebody’s quarter close."
			>
				<div css={rolloutCss}>
					<ol css={planCss}>
						{phases.map(([name, start, end]) => (
							<li key={name}>
								<p>{name}</p>
								<div>
									<span style={{ gridColumn: `${start} / ${end}` }} />
								</div>
							</li>
						))}
						<li className="reorg">
							<p>The reorg</p>
							<div>
								<span style={{ gridColumn: '6 / 7' }} />
							</div>
						</li>
						<li className="ours">
							<p>Described to your agent on a Tuesday</p>
							<div>
								<span style={{ gridColumn: '1 / 2' }} />
							</div>
						</li>
					</ol>
					<div css={changesCss}>
						<h3>Then the business changes, as it does</h3>
						<p>
							A reorganization used to mean a change request, a statement of
							work and a slot in the next release. Now the person who owns the
							process says what’s different.
						</p>
						<ul>
							<li>
								“EMEA is two regions from January. Split the approvals between
								Ines and Tobias, and leave last year’s records alone.”
							</li>
							<li>
								“We bought a company that numbers its parts differently. Accept
								both until the migration is done.”
							</li>
						</ul>
					</div>
				</div>
			</ForSection>

			<section css={policyBandCss}>
				<div css={[wrapCss, policyCss]}>
					<div css={policyCopyCss}>
						<h2>Security writes the policy one time</h2>
						<p>
							Today every new vendor brings its own admin console, its own idea
							of a role and another questionnaire. On Kody, your rules sit under
							every tool a department builds, including the one that Procurement
							starts this afternoon.
						</p>
					</div>
					<ul css={rulesCss}>
						<li>
							When someone leaves the company, their access leaves with them.
						</li>
						<li>Tools use credentials. People and agents never see them.</li>
						<li>
							Payments, contracts and customer email wait for a named person.
						</li>
						<li>A tool for one plant can’t read another plant’s data.</li>
					</ul>
					<div css={auditCss}>
						<h3>“Who touched the vendor bank details in October?”</h3>
						<p>
							The question comes from internal audit at 4:50 on a Friday. You
							ask your agent, and it answers from the activity record.
						</p>
						<ol>
							<li>
								<b>Oct 9</b>
								<span>
									Supplier desk proposed a new account for Hallam Freight
								</span>
							</li>
							<li>
								<b>Oct 9</b>
								<span>Held. Bank changes need Treasury</span>
							</li>
							<li>
								<b>Oct 10</b>
								<span>
									Mei Tan in Treasury called the supplier and approved
								</span>
							</li>
						</ol>
					</div>
				</div>
			</section>

			<ForSection
				title="Seats you license so departments can build around the ERP"
				lead="These tools earn their place by filling the gaps between your big systems. A department that can describe its gap can own the thing that fills it."
			>
				<ForLedger
					rows={[
						{
							name: 'Ironclad',
							job: 'Contract intake, review and signature workflows',
							instead:
								'A contract desk that starts from sales’ emails and knows your playbook, fallbacks and signing limits.',
						},
						{
							name: 'Microsoft Power Apps Premium',
							price: '$20.00 user/month, paid yearly',
							job: 'Departmental apps on top of company data',
							instead:
								'The app, described by the plant supervisor who needs it and changed by her on the next shift.',
						},
						{
							name: 'Retool Business',
							price:
								'$50/mo per builder and $15/mo per internal user, billed annually',
							job: 'Internal admin panels and approval screens',
							instead:
								'A small screen when one helps. An email with approve and decline when it doesn’t.',
						},
						{
							name: 'Airtable Business',
							price: '$45/user/month when billed annually',
							job: 'The trackers that outgrew a spreadsheet',
							instead:
								'Trackers that chase their own updates, for everyone on the program, with IT’s rules already on.',
						},
					]}
					keep={[
						'SAP',
						'Workday',
						'Salesforce',
						'ServiceNow',
						'Microsoft 365',
						'Okta',
					]}
					keepNote="The foundations stay poured. Orders, people, customers and identity live where they live now, and each department’s tools read and write through the access you grant."
					sources={[
						{ label: 'Ironclad', href: 'https://ironcladapp.com/pricing/' },
						{
							label: 'Microsoft Power Apps',
							href: 'https://www.microsoft.com/en-us/power-platform/products/power-apps/pricing',
						},
						{ label: 'Retool', href: 'https://retool.com/pricing' },
						{ label: 'Airtable', href: 'https://airtable.com/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="enterprise"
				title="Give one department its floor this week"
				prompt="I run business systems at a manufacturer with SAP, Workday and Microsoft 365. Our returns team logs damaged pallets in a shared spreadsheet with a macro nobody understands. Ask me for the sheet, build the team a replacement they can use from email, and give it read-only access to SAP orders. Credits over $5,000 wait for the plant manager. Show me who can see what before anyone uses it."
			/>
		</ForPage>
	)
}

/* ---------- Styles ---------- */

const ride = keyframes({
	'0%, 8%': { transform: `translateY(${floorHeight * 3}px)` },
	'26%, 36%': { transform: `translateY(${floorHeight * 2}px)` },
	'54%, 64%': { transform: `translateY(${floorHeight}px)` },
	'88%, 100%': { transform: 'translateY(0)' },
})
const carCss: CSSObject = {
	animation: `${ride} 7s cubic-bezier(.5, 0, .3, 1) .4s backwards`,
}
const towerCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '38rem',
	height: 'auto',
	marginInline: 'auto',
	'& text': { fontFamily: 'var(--font-display)', fontWeight: 650 },
	'& .mass': { fill: 'light-dark(oklch(0.3 0.045 255), oklch(0.44 0.05 255))' },
	'& .earth': {
		fill: 'light-dark(oklch(0.86 0.02 245), oklch(0.27 0.035 255))',
	},
	'& .groundLine': {
		stroke: 'light-dark(oklch(0.3 0.045 255), oklch(0.44 0.05 255))',
		strokeWidth: 8,
	},
	'& .room': { fill: 'oklch(0.95 0.025 85)' },
	'& .room1': { fill: 'oklch(0.92 0.03 225)' },
	'& .room2': { fill: 'oklch(0.94 0.03 60)' },
	'& .room3': { fill: 'oklch(0.89 0.015 250)' },
	'& .name': { fill: 'oklch(0.26 0.045 255)', fontSize: 23 },
	'& .stairwell': { fill: 'oklch(0.86 0.012 245)' },
	'& .stairs': { fill: 'none', stroke: 'oklch(0.45 0.04 255)', strokeWidth: 4 },
	'& .handrail': { stroke: 'oklch(0.6 0.03 255)', strokeWidth: 2 },
	'& .shaft': { fill: 'oklch(0.82 0.155 80)' },
	'& .cable': { stroke: 'oklch(0.42 0.07 70)', strokeWidth: 2 },
	'& .wheel': { fill: 'none', stroke: 'oklch(0.36 0.06 70)', strokeWidth: 4 },
	'& .coreName': {
		fill: 'oklch(0.26 0.05 60)',
		fontSize: 21,
		textAnchor: 'middle',
	},
	'& .car': { fill: 'oklch(0.28 0.045 255)' },
	'& .key': {
		fill: 'none',
		stroke: 'oklch(0.87 0.14 85)',
		strokeWidth: 4,
		strokeLinecap: 'round',
	},
	'& .plant': {
		fill: 'oklch(0.72 0.02 250)',
		stroke: 'oklch(0.45 0.04 255)',
		strokeWidth: 2.5,
	},
	'& .mast': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.45 0.04 255), oklch(0.7 0.03 255))',
		strokeWidth: 2.5,
	},
	'& .tank': { fill: 'oklch(0.78 0.03 245)' },
	'& .tankName': {
		fill: 'oklch(0.24 0.045 255)',
		fontSize: 21,
		textAnchor: 'middle',
	},
	'& .trouser': { fill: 'oklch(0.32 0.03 260)' },
	'& .arm': { strokeWidth: 6, strokeLinecap: 'round' },
	'& .skin': { fill: 'oklch(0.72 0.075 55)' },
	'& .hair': { fill: 'oklch(0.28 0.03 40)' },
	'& .wood': { fill: 'oklch(0.52 0.07 55)' },
	'& .leg': { stroke: 'oklch(0.44 0.06 55)', strokeWidth: 4 },
	'& .page': { fill: 'white', stroke: 'oklch(0.55 0.03 255)', strokeWidth: 1 },
	'& .redline': { stroke: 'oklch(0.56 0.2 27)', strokeWidth: 2 },
	'& .lamp': { fill: 'none', stroke: 'oklch(0.35 0.03 255)', strokeWidth: 3 },
	'& .gold': { fill: 'oklch(0.79 0.15 78)' },
	'& .map': { fill: 'oklch(0.8 0.055 230)' },
	'& .land': { fill: 'oklch(0.83 0.07 130)' },
	'& .route': {
		fill: 'none',
		stroke: 'oklch(0.32 0.06 255)',
		strokeWidth: 2,
		strokeDasharray: '4 4',
	},
	'& .pin': { fill: 'oklch(0.56 0.2 27)' },
	'& .ship': { fill: 'oklch(0.3 0.05 255)' },
	'& .rib': { stroke: 'rgb(0 0 0 / .22)', strokeWidth: 2 },
	'& .dark': { fill: 'oklch(0.3 0.03 255)' },
	'& .screen': { fill: 'oklch(0.85 0.06 225)' },
	'& .rail': { stroke: 'oklch(0.5 0.03 255)', strokeWidth: 2 },
	'& .ribbon': { fill: 'none', stroke: 'oklch(0.5 0.16 27)', strokeWidth: 2.5 },
	'& .leaf': { fill: 'oklch(0.55 0.11 150)' },
	'& .door': { fill: 'oklch(0.75 0.02 250)' },
	'& .slat': { stroke: 'oklch(0.58 0.02 250)', strokeWidth: 2 },
	'& .outside': { fill: 'oklch(0.9 0.06 220)' },
	'& .ladder': { stroke: 'oklch(0.55 0.13 60)', strokeWidth: 2.5 },
	'& .van': { fill: 'white', stroke: 'oklch(0.4 0.04 255)', strokeWidth: 2 },
	'& .stripe': { stroke: 'oklch(0.55 0.13 252)', strokeWidth: 5 },
	'& .tire': { fill: 'oklch(0.28 0.02 255)' },
	'& .hub': { fill: 'oklch(0.75 0.01 250)' },
	'& .toolbox': {
		fill: 'oklch(0.56 0.18 27)',
		stroke: 'oklch(0.4 0.13 27)',
		strokeWidth: 2,
	},
}

const twoColumns = '@media (max-width: 860px)'
const historiesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	'& h3': { fontSize: '1.4rem', fontWeight: 650 },
	[twoColumns]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const ticketCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gap: spacing.md,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4.5rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
	},
	'& li > span': { fontWeight: 650, color: 'var(--for-accent)' },
}
const stampCss: CSSObject = {
	justifySelf: 'end',
	padding: `${spacing.xs} ${spacing.lg}`,
	border: '4px solid currentColor',
	borderRadius: '.4rem',
	transform: 'rotate(-6deg)',
	fontFamily: 'var(--font-display)',
	fontSize: '1.9rem',
	fontWeight: 750,
	lineHeight: 1.2,
	color: 'light-dark(oklch(0.52 0.18 27), oklch(0.75 0.14 27))',
}
const sheetCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& .file': {
		padding: `${spacing.sm} ${spacing.md}`,
		background: 'oklch(0.43 0.09 155)',
		color: 'white',
		fontWeight: 600,
		overflowWrap: 'anywhere',
	},
	'& dl': { border: '1px solid var(--for-line)' },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '8rem minmax(0, 1fr)',
		'& + div': { borderTop: '1px solid var(--for-line)' },
	},
	'& dt, & dd': { padding: `${spacing.sm} ${spacing.md}` },
	'& dt': {
		borderRight: '1px solid var(--for-line)',
		color: colors.textMuted,
	},
}
const asideCss: CSSObject = {
	maxWidth: '46rem',
	fontSize: 'clamp(1.15rem, 1.8vw, 1.35rem)',
	lineHeight: 1.5,
}

const pickerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 20rem) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	[twoColumns]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const stopHeight = '5.5rem'
const liftCss: CSSObject = {
	position: 'relative',
	paddingLeft: `calc(${spacing['2xl']} + ${spacing.sm})`,
	background:
		'linear-gradient(oklch(0.82 0.155 80), oklch(0.82 0.155 80)) 0 0 / 2.5rem 100% no-repeat',
	[twoColumns]: { '--stop': '4rem' },
}
const liftCarCss: CSSObject = {
	position: 'absolute',
	left: 0,
	top: 0,
	width: '2.5rem',
	height: `var(--stop, ${stopHeight})`,
	border: '.35rem solid oklch(0.82 0.155 80)',
	boxSizing: 'border-box',
	background:
		'linear-gradient(90deg, transparent 47%, oklch(0.82 0.155 80) 47% 53%, transparent 53%) oklch(0.28 0.045 255)',
	transition: 'transform .55s cubic-bezier(.4, 0, .2, 1)',
}
const stopCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	height: `var(--stop, ${stopHeight})`,
	'& + &': { borderTop: '1px solid var(--for-line)' },
	'& > span': { fontSize: '.95rem', color: colors.textMuted },
}
const floorDetailCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	alignContent: 'start',
	'@media (min-width: 861px)': { minHeight: '38rem' },
}
const floorCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	maxWidth: '40rem',
	'& h3': { fontSize: 'clamp(1.5rem, 2.6vw, 2rem)', lineHeight: 1.12 },
	'& p': { color: colors.textMuted },
}
const coreListCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: `${spacing.lg} ${spacing.xl}`,
	paddingTop: spacing.lg,
	borderTop: '6px solid oklch(0.82 0.155 80)',
	'& dt': { fontWeight: 680 },
	'& dd': { color: colors.textMuted },
	'@media (max-width: 560px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const rolloutCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} * 1.5))`,
}
const planCss: CSSObject = {
	display: 'grid',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '13rem minmax(0, 1fr)',
		alignItems: 'center',
		columnGap: spacing.lg,
		'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& p': { fontSize: '.98rem', lineHeight: 1.3, color: colors.textMuted },
	// Eighteen months, one faint rule each.
	'& div': {
		display: 'grid',
		gridTemplateColumns: 'repeat(18, minmax(0, 1fr))',
		paddingBlock: spacing.sm,
		background:
			'repeating-linear-gradient(90deg, var(--for-line) 0 1px, transparent 1px calc(100% / 18))',
		borderRight: '1px solid var(--for-line)',
	},
	'& span': {
		height: '1.75rem',
		background: 'light-dark(oklch(0.7 0.04 250), oklch(0.5 0.05 255))',
	},
	'& .reorg span': {
		background: 'light-dark(oklch(0.56 0.19 27), oklch(0.68 0.16 27))',
	},
	// One day, drawn to roughly the same scale.
	'& .ours span': { width: '6px', background: 'oklch(0.75 0.16 75)' },
	'& .ours p, & .reorg p': { fontWeight: 650, color: colors.text },
}
const changesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)',
	gap: `${spacing.md} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'& h3': { fontSize: '1.7rem', lineHeight: 1.15 },
	'& > p': { gridColumn: 1, color: colors.textMuted },
	'& ul': {
		gridColumn: 2,
		gridRow: '1 / span 2',
		display: 'grid',
		gap: spacing.lg,
		fontSize: '1.2rem',
		lineHeight: 1.45,
		color: 'var(--for-accent)',
	},
	[twoColumns]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > p, & ul': { gridColumn: 1, gridRow: 'auto' },
	},
}

const policyBandCss: CSSObject = {
	background: 'oklch(0.29 0.055 256)',
	color: 'oklch(0.97 0.006 240)',
}
const policyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'& h2, & h3': { color: 'inherit' },
	[twoColumns]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const policyCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', color: 'oklch(0.87 0.02 245)' },
}
const rulesCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: '1.2rem',
	fontWeight: 600,
	lineHeight: 1.35,
	color: 'oklch(0.87 0.13 85)',
	'& li': { paddingBlock: spacing.md },
	'& li + li': { borderTop: '1px solid oklch(0.97 0.006 240 / .22)' },
}
const auditCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)',
	gap: `${spacing.md} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	background: 'oklch(0.975 0.006 240)',
	color: 'oklch(0.25 0.04 256)',
	'& h3': { fontSize: '1.6rem', lineHeight: 1.18 },
	'& > p': { gridColumn: 1 },
	'& ol': { gridColumn: 2, gridRow: '1 / span 2' },
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4rem minmax(0, 1fr)',
		paddingBlock: spacing.md,
	},
	'& li + li': { borderTop: '1px solid oklch(0.25 0.04 256 / .2)' },
	[twoColumns]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > p, & ol': { gridColumn: 1, gridRow: 'auto' },
	},
}
