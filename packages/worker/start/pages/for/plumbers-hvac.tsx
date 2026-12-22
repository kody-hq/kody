/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { CSSProperties, ReactNode } from 'react'
import { Checkbox } from '../../components/choice-controls.tsx'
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
	accent: ['oklch(0.45 0.095 235)', 'oklch(0.83 0.085 215)'],
	paper: ['oklch(0.978 0.006 220)', 'oklch(0.2 0.022 240)'],
	panel: ['oklch(0.932 0.018 215)', 'oklch(0.252 0.03 240)'],
}

const copper = 'oklch(0.66 0.115 50)'
const copperDark = 'oklch(0.43 0.085 45)'
const copperLight = 'oklch(0.82 0.085 62)'
const water = 'oklch(0.8 0.12 215)'
/** The customer’s call, lit up inside the pipe. */
const signal = 'oklch(0.94 0.13 98)'
const handleRed = 'oklch(0.58 0.2 27)'

/* Hero: one call, plumbed through the caller's house and out to the curb. */

const callRoute = 'M206 340H222V446H392V548H500V462H630V524'
/** Copper elbows, one per bend in the route. */
const elbows =
	'M208 340H222V356M222 430V446H238M376 446H392V462M392 532V548H408M484 548H500V532M500 478V462H516M614 462H630V478'

function HangTag(props: {
	x: number
	y: number
	width: number
	lines: ReadonlyArray<string>
	delay: number
	children?: ReactNode
}) {
	const height = props.lines.length * 28 + 16
	return (
		<g css={tagInCss} style={{ animationDelay: `${props.delay}s` }}>
			{props.children}
			<rect
				x={props.x}
				y={props.y}
				width={props.width}
				height={height}
				rx="5"
				className="tag"
			/>
			{props.lines.map((line, i) => (
				<text
					key={line}
					x={props.x + props.width / 2}
					y={props.y + 30 + i * 28}
					className={i === 0 ? 'tagLead' : 'tagText'}
				>
					{line}
				</text>
			))}
		</g>
	)
}

function HouseCutaway() {
	return (
		<svg
			viewBox="0 0 680 640"
			role="img"
			aria-label="A house at night, cut open to show its pipes and ducts. A woman in the kitchen calls at 2:07 a.m. about a flooding basement. A copper pipe carries her call to the main shutoff, out under the lawn to Boone’s van rolling at 2:21, and on to a water meter at the curb marked paid, $2,380."
			css={houseCss}
		>
			<rect width="680" height="640" rx="14" className="night" />
			<circle cx="600" cy="92" r="30" className="moon" />
			<path
				d="M508 60h3M556 150h3M642 178h3M36 58h3M112 34h3M470 128h3M20 214h3M432 44h3"
				className="stars"
			/>
			<path
				d="M0 420H680V626Q680 640 666 640H14Q0 640 0 626Z"
				className="soil"
			/>
			<path
				d="M20 500h16M34 566h12M22 616h14M470 612h14M656 500h10M560 512h12M640 616h12M530 498h9"
				className="stones"
			/>
			<path d="M0 420H680" className="turf" />
			<path d="M448 420H680" className="drive" />

			{/* Shell */}
			<path d="M76 140V104H92V130" className="pvcCap" />
			<path d="M22 176 243 36 464 176Z" className="roof" />
			<path d="M74 168 243 60 412 168Z" className="attic" />
			<rect x="50" y="168" width="386" height="424" className="wall" />
			<rect x="62" y="178" width="362" height="112" className="upstairs" />
			<rect x="62" y="300" width="362" height="118" className="kitchen" />
			<rect x="62" y="430" width="362" height="152" className="basement" />
			<path d="M238 178V290" className="partition" />

			{/* Attic air handler and duct runs */}
			<path d="M108 158H378" className="joist" />
			<path d="M206 134H142V178M280 134H346V178" className="ductEdge" />
			<path d="M206 134H142V178M280 134H346V178" className="duct" />
			<path
				d="M194 125v18M180 125v18M166 125v18M133 152h18M133 164h18M292 125v18M306 125v18M320 125v18M337 152h18M337 164h18"
				className="ductRib"
			/>
			<rect x="204" y="106" width="78" height="50" rx="3" className="steel" />
			<path
				d="M218 118h28M218 126h28M218 134h28M218 142h28"
				className="louver"
			/>
			<circle cx="264" cy="131" r="9" className="louver" />

			{/* Bedroom, bathroom */}
			<path d="M102 236V288M102 262H222V288" className="bedFrame" />
			<path d="M106 262V246Q160 232 218 250V268H106Z" className="blanket" />
			<rect x="108" y="238" width="30" height="13" rx="6" className="pillow" />
			<path
				d="M330 246H414V262Q414 282 396 282H350Q330 282 330 262Z"
				className="porcelain"
			/>
			<path d="M408 246V200H388V208" className="chrome" />
			<path d="M380 210H396" className="chrome" />
			<path d="M272 232H292V258H272Z" className="porcelain" />
			<path
				d="M270 258H306Q304 274 292 276V288H276V274Z"
				className="porcelain"
			/>

			{/* Hot, cold and drain lines */}
			<path d="M84 130V566H0" className="pvc" />
			<path d="M84 284H352" className="pvcThin" />
			<path d="M134 462V438H110V366" className="hot" />
			<path d="M158 462V446H122V366" className="cold" />

			{/* Kitchen */}
			<path d="M96 370H156V418H96Z" className="cabinet" />
			<path d="M92 364H160V371H92Z" className="counter" />
			<path d="M126 371V418M116 392v8M136 392v8" className="cabinetLine" />
			<path d="M116 364V346Q116 338 124 338T132 346V350" className="chrome" />
			<path d="M96 306H156V332H96Z" className="cabinet" />
			<path d="M126 306V332" className="cabinetLine" />

			{/* Caller, in a bathrobe */}
			<path d="M176 402V416H186M194 402V416H204" className="leg" />
			<path
				d="M172 358Q174 346 187 346T202 358L207 404H167Z"
				className="robe"
			/>
			<path d="M180 348 187 362 194 348" className="lapel" />
			<path d="M170 379H204" className="sash" />
			<circle cx="187" cy="332" r="12" className="skin" />
			<path
				d="M174 336Q170 316 187 316T200 328Q190 330 184 325 180 332 180 342Z"
				className="hair"
			/>
			<path d="M197 356Q216 360 203 339" className="sleeve" />
			<rect x="198" y="325" width="7" height="17" rx="2" className="phone" />

			{/* The water heater that let go */}
			<path
				d="M118 580V470Q118 460 128 460H164Q174 460 174 470V580Z"
				className="tank"
			/>
			<path d="M118 484H174M118 556H174" className="tankBand" />
			<rect x="136" y="560" width="20" height="12" rx="2" className="burner" />
			<path d="M173 530Q186 538 184 556T190 578" className="leak" />
			<path
				d="M96 582Q104 573 128 575T186 572 246 575 300 572 344 582Z"
				className="puddle"
			/>

			{/* The call itself */}
			<path d={callRoute} className="pipeEdge" />
			<path d={callRoute} className="pipe" />
			<path d={elbows} className="elbow" />
			<path d={callRoute} pathLength="1" className="flow" css={flowCss} />

			{/* Main shutoff, handle across the pipe */}
			<rect x="380" y="488" width="24" height="24" rx="4" className="brass" />
			<path d="M366 500H418" className="lever" />
			<circle cx="392" cy="500" r="5" className="bolt" />

			{/* Van */}
			<path d="M480 396 448 412V420H480Z" className="beam" />
			<path d="M536 322H650M548 322V332M636 322V332" className="rack" />
			<rect x="542" y="308" width="102" height="10" rx="5" className="tube" />
			<path
				d="M478 408V380Q479 370 491 367L514 340Q519 332 530 332H648Q656 332 656 340V408Z"
				className="van"
			/>
			<path d="M500 366 518 345Q521 341 527 341H540V366Z" className="glass" />
			<path d="M548 338V404M548 386H656" className="vanLine" />
			<path d="M568 372V356H594V348H626V364" className="vanMark" />
			<path d="M478 384H486V392H478Z" className="lamp" />
			<circle cx="512" cy="408" r="16" className="tire" />
			<circle cx="512" cy="408" r="6" className="hub" />
			<circle cx="624" cy="408" r="16" className="tire" />
			<circle cx="624" cy="408" r="6" className="hub" />

			{/* Curb meter */}
			<circle cx="630" cy="560" r="38" className="brass" />
			<circle cx="630" cy="560" r="29" className="dial" />
			<path
				d="M630 535v7M630 578v7M605 560h7M648 560h7M612 542l5 5M648 542l-5 5"
				className="tick"
			/>
			<path
				d="M617 561 627 571 645 549"
				className="check"
				css={tagInCss}
				style={{ animationDelay: '3.1s' }}
			/>

			<HangTag
				x={236}
				y={312}
				width={182}
				delay={0.2}
				lines={['2:07 a.m.', '“It’s flooding.”']}
			/>
			<HangTag
				x={222}
				y={478}
				width={138}
				delay={1.3}
				lines={['Water’s off']}
			/>
			<HangTag
				x={460}
				y={222}
				width={206}
				delay={2.4}
				lines={['Boone’s on call', 'Rolling at 2:21']}
			/>
			<HangTag
				x={436}
				y={580}
				width={150}
				delay={3.2}
				lines={['Paid $2,380']}
			/>
		</svg>
	)
}

/* Triage: each kind of call is a quarter-turn valve the reader can throw. */

const calls = [
	{
		call: 'The water heater let go and the basement’s filling',
		open: true,
		wake: 'She gets a photo of what a main shutoff looks like and closes hers. Boone gets the address, the tank size and where to park.',
		hold: 'She still gets help finding the shutoff. A tech is booked for 7:30, and there’s a wet vac on the list.',
	},
	{
		call: 'No heat, nineteen degrees out, new baby in the house',
		open: true,
		wake: 'The furnace’s age and last visit are pulled from your history, so Boone knows to check the igniter before he’s out of bed.',
		hold: 'First stop of the morning. They get a time tonight, plus a note about thermostat batteries and the furnace switch.',
	},
	{
		call: 'Sewage is coming up in the downstairs tub',
		open: true,
		wake: 'They’re told to stop running water anywhere in the house. The job says to bring the big drain machine, so nobody drives out twice.',
		hold: 'They’re told to stop running water, and the drain crew’s first slot is theirs.',
	},
	{
		call: 'The AC quit, it’s 78 outside, and they’re on your plan',
		open: false,
		wake: 'Plan customers go first, so Boone gets the call with the unit’s refrigerant type and the filter size.',
		hold: 'Booked for 8:00, at the front of the line because they pay for the plan. They hear that tonight.',
	},
	{
		call: 'The kitchen faucet drips and it’s keeping him up',
		open: false,
		wake: 'He hears your after-hours rate first. If he says yes to it, Boone gets the call.',
		hold: 'He’s shown the stop under the sink and booked for Thursday, nine to eleven. Boone never hears about it.',
	},
] as const

function QuarterTurn(props: { call: string; open: boolean }) {
	return (
		<label css={valveCss}>
			<Checkbox
				defaultChecked={props.open}
				aria-label={`Wake the on-call tech: ${props.call}`}
			/>
			<svg viewBox="0 0 200 92" aria-hidden="true">
				<path d="M0 54H200" stroke={copperDark} strokeWidth="20" />
				<path d="M0 54H200" stroke={copper} strokeWidth="15" />
				<path d="M0 50H200" stroke={copperLight} strokeWidth="3" />
				<path d="M128 54H200" stroke={signal} strokeWidth="7" className="run" />
				<path
					d="M66 40H82V34H118V40H134V68H118V74H82V68H66Z"
					fill="oklch(0.78 0.1 88)"
					stroke="oklch(0.48 0.075 75)"
					strokeWidth="2"
				/>
				<g className="handle">
					<path
						d="M100 47H158Q165 47 165 54T158 61H100Z"
						fill={handleRed}
						stroke="oklch(0.38 0.14 27)"
						strokeWidth="2"
					/>
					<circle cx="100" cy="54" r="10" fill={handleRed} />
					<circle cx="100" cy="54" r="5" fill="oklch(0.9 0.01 240)" />
				</g>
			</svg>
		</label>
	)
}

/* Options: three ways out of the same leaking tank. */

const options = [
	{
		name: 'Same again',
		price: '$1,940',
		body: 'A new 50-gallon gas tank where the old one sat. New flex lines, old tank hauled off.',
		art: (
			<>
				<path d="M52 24V46M88 24V46" className="line" />
				<path d="M70 8V46" className="flue" />
				<path
					d="M34 184V58Q34 46 46 46H94Q106 46 106 58V184Z"
					className="body"
				/>
				<path d="M34 72H106M34 158H106" className="band" />
				<rect x="58" y="164" width="24" height="12" rx="2" className="dark" />
			</>
		),
	},
	{
		name: 'Done right',
		price: '$2,380',
		body: 'The same tank with an expansion tank, a drain pan and a ball valve that will actually turn next time.',
		picked: true,
		art: (
			<>
				<path d="M52 24V46M88 24V46M88 30H126V44" className="line" />
				<path d="M70 8V46" className="flue" />
				<rect x="114" y="44" width="24" height="42" rx="10" className="blue" />
				<path
					d="M34 180V58Q34 46 46 46H94Q106 46 106 58V180Z"
					className="body"
				/>
				<path d="M34 72H106M34 154H106" className="band" />
				<rect x="58" y="160" width="24" height="12" rx="2" className="dark" />
				<path d="M22 172H118V184H22Z" className="pan" />
				<path d="M42 32H62" className="red" />
			</>
		),
	},
	{
		name: 'Off the floor',
		price: '$4,850',
		body: 'A tankless unit on the wall, a bigger gas line to feed it, and the corner of the basement back.',
		art: (
			<>
				<path d="M96 34V8" className="flue" />
				<rect x="38" y="34" width="68" height="94" rx="6" className="body" />
				<path d="M50 48H94" className="band" />
				<rect x="56" y="62" width="32" height="16" rx="2" className="dark" />
				<path d="M54 128V150H20M72 128V166H20M90 128V184" className="line" />
				<path d="M48 142H60M66 158H78M84 156H96" className="red" />
			</>
		),
	},
] as const

/* Truck stock: tonight's count against tomorrow's calls. */

const bins = [
	{ part: 'Dual run capacitors, 45/5', have: 1, want: 4 },
	{ part: '30-amp contactors', have: 3, want: 3 },
	{ part: 'Flame sensors', have: 0, want: 3 },
	{ part: 'Hot surface igniters', have: 2, want: 2 },
	{ part: 'Toilet fill valves', have: 4, want: 4 },
	{ part: 'Wax rings', have: 5, want: 6 },
	{ part: '¾" ball valves', have: 1, want: 5 },
	{ part: 'Condensate pumps', have: 1, want: 1 },
] as const

const tomorrow = [
	[
		'8:00',
		'Furnace lights, then drops out',
		'Flame sensor. Rennick’s van has none.',
	],
	[
		'10:30',
		'Condenser hums, fan won’t start',
		'Capacitor. One left, and it’s the right one.',
	],
	['1:00', 'Main shutoff frozen open', '¾" ball valve. Last one.'],
] as const

/* Tune-ups fill the weeks breakdowns leave empty. */

const weeks: ReadonlyArray<readonly [tuneups: number, breakdowns: number]> = [
	[12, 5],
	[16, 4],
	[20, 4],
	[22, 3],
	[22, 4],
	[21, 5],
	[21, 5],
	[19, 7],
	[17, 9],
	[15, 11],
	[12, 14],
	[9, 17],
	[4, 22],
	[2, 24],
	[0, 26],
	[0, 26],
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="plumbers-hvac"
				action="Route your next call"
				lead="Tell your agent which calls are worth getting out of bed for. Kody runs the software it builds, so a real emergency reaches the right truck, the drip waits for Thursday, and the paperwork closes itself out behind you."
				visual={<HouseCutaway />}
			/>

			<ForSection
				title="You decide what wakes Boone up"
				lead="Everybody who calls at night says it’s an emergency. You know better, and your rules can too. Turn a handle in line with the pipe and that call goes through. Turn it across and it holds until morning."
			>
				<div>
					<ul css={manifoldCss}>
						{calls.map((item) => (
							<li key={item.call} css={branchCss}>
								<h3>{item.call}</h3>
								<QuarterTurn call={item.call} open={item.open} />
								<div css={outcomeCss}>
									<p className="wake">
										<strong>Boone’s phone rings.</strong> {item.wake}
									</p>
									<p className="hold">
										<strong>Holds till morning.</strong> {item.hold}
									</p>
								</div>
							</li>
						))}
					</ul>
					<p css={gasCss}>
						A gas smell doesn’t get a handle. They’re told to get out and call
						the gas company from outside, and then your phone rings.
					</p>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Good, better, best, from what you said at the tank"
			>
				<div css={quoteLayoutCss}>
					<div css={dictationCss}>
						<p className="said">
							“Fifty-gallon gas, fourteen years old, rusted through at the
							bottom seam. Flue’s fine. No expansion tank and there’s a check
							valve at the meter. Shutoff’s a gate valve and it’s junk.”
						</p>
						<p>
							That’s Boone, talking with a flashlight in one hand. By the time
							he’s up the basement stairs there are three prices on her phone,
							built from your price book and what your supply house charged last
							week.
						</p>
						<p>
							She taps the middle one, signs, and pays the deposit. Nobody
							priced a repair, because you told it once that a tank leaking at
							the seam doesn’t get one.
						</p>
					</div>
					<ul css={optionsCss}>
						{options.map((option) => (
							<li key={option.name}>
								<svg
									viewBox="0 0 140 185"
									preserveAspectRatio="xMidYMax meet"
									aria-hidden="true"
								>
									{option.art}
								</svg>
								<div>
									<h3>{option.name}</h3>
									<p className="price">{option.price}</p>
									<p>{option.body}</p>
									{'picked' in option ? (
										<p className="picked">She picked this one</p>
									) : null}
								</div>
							</li>
						))}
					</ul>
				</div>
			</ForSection>

			<ForSection
				title="The van gets checked against tomorrow, tonight"
				lead="Techs say what they used when they close a job. That’s the whole inventory system. The count gets compared with what tomorrow’s calls sound like, and the short list goes to the counter before it opens."
			>
				<div css={vanLayoutCss}>
					<div css={rackCss}>
						<h3>Rennick’s van, 6:15 p.m.</h3>
						<ul>
							{bins.map((bin) => {
								const short = bin.have * 2 < bin.want
								return (
									<li key={bin.part} className={short ? 'short' : undefined}>
										<span>{bin.part}</span>
										<b>
											{bin.have} of {bin.want}
										</b>
									</li>
								)
							})}
						</ul>
					</div>
					<div css={jobsCss}>
						<h3>What he’s walking into</h3>
						<ol>
							{tomorrow.map(([time, job, part]) => (
								<li key={time}>
									<b>{time}</b>
									<p>
										<strong>{job}</strong>
										{part}
									</p>
								</li>
							))}
						</ol>
						<p css={counterCss}>
							<strong>Sent to the supply house</strong>3 flame sensors, 3
							capacitors 45/5, 4 ball valves ¾". Will call at 6:45, on the shop
							account. It’s on his way to the furnace.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Sell April before the first 90-degree day"
				lead="You know what June looks like. Plan customers need to be renewed and on the board while the phones are still quiet."
			>
				<figure css={seasonCss}>
					<div
						role="img"
						aria-label="Sixteen weeks from March through June for a shop that runs 26 calls a week. Tune-ups fill March, April and early May, then taper to zero as breakdown calls climb to 26 a week after the first 90-degree day in June."
						css={chartCss}
					>
						{weeks.map(([tune, broke], i) => (
							<div
								key={i}
								className={i === 12 ? 'week hot' : 'week'}
								style={
									{
										'--tune': `${tune}`,
										'--broke': `${broke}`,
									} as CSSProperties
								}
							>
								<i className="tune" />
								<i className="broke" />
							</div>
						))}
						<span className="note">First 90° day</span>
					</div>
					<div css={monthsCss} aria-hidden="true">
						<span>March</span>
						<span>April</span>
						<span>May</span>
						<span>June</span>
					</div>
					<figcaption css={keyCss}>
						<span>
							<i className="tune" /> Tune-ups for plan customers
						</span>
						<span>
							<i className="broke" /> Breakdown calls
						</span>
						<span>
							An example shop with three techs and room for 26 calls a week
						</span>
					</figcaption>
				</figure>
				<div css={renewalCss}>
					<blockquote>
						“Hi Mrs. Abernathy, your plan renews March 12. Want the same Tuesday
						morning as last spring? Delphine wrote down that your condenser’s
						getting loud, so she’ll bring her gauges and look at the fan motor.”
					</blockquote>
					<div>
						<h3>Every renewal comes with a reason</h3>
						<p>
							The note your tech left last year goes into this year’s message.
							Customers who say yes get a slot near the other tune-ups on their
							side of town.
						</p>
						<p>
							The ones with a card that expired, or a system old enough to
							discuss, land on a short list for you to call yourself.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Billed by the truck, the user and the phone call"
				lead="That’s how the software for your trade gets priced, so hiring a tech or having a cold snap raises the bill. Describe how your shop runs and own what gets built from it."
			>
				<ForLedger
					rows={[
						{
							name: 'ServiceTitan',
							job: 'Dispatch board, price book, memberships, reporting for bigger shops',
							instead:
								'A board that already knows who’s on call, who can braze and who lives closest. Your techs work from a text.',
						},
						{
							name: 'Housecall Pro',
							price: 'Essentials: $149/mo billed annually, 5 users included',
							job: 'Scheduling, estimates, invoices, customer texts',
							instead:
								'Booking, reminders and invoices that follow your trip charge, your windows and your warranty rules.',
						},
						{
							name: 'Smith.ai receptionists',
							price: 'Starter: $300/month for 30 calls, then $11.50 per call',
							job: 'Someone to pick up when you can’t',
							instead:
								'Calls sorted by your rules, with the customer’s equipment and last visit already in hand.',
						},
						{
							name: 'Profit Rhino',
							job: 'A flat-rate price book for HVAC and plumbing',
							instead:
								'Your own book, repriced when the supply house raises copper, and options written from what the tech saw.',
						},
						{
							name: 'Ply',
							price:
								'Priced by number of stock locations, trucks plus warehouses',
							job: 'Truck and warehouse stock, purchase orders',
							instead:
								'A count that keeps itself from closed jobs and a counter order that’s waiting when the doors open.',
						},
					]}
					keep={[
						'QuickBooks',
						'Stripe',
						'Google Calendar',
						'Your phone number',
						'Your supply house account',
						'Your financing lender',
					]}
					keepNote="Money still lands in the same bank account and the books still close in QuickBooks. The number on the side of the van is the one people call."
					sources={[
						{
							label: 'Housecall Pro',
							href: 'https://www.housecallpro.com/pricing/',
						},
						{
							label: 'Smith.ai',
							href: 'https://smith.ai/pricing/receptionists',
						},
						{ label: 'Ply', href: 'https://www.getply.com/pricing/' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="plumbers-hvac"
				title="Set your on-call rules before the next cold snap"
				prompt="I run a plumbing and HVAC shop with three vans. Build me an after-hours intake that asks callers what’s leaking, what’s out and who’s in the house, then sorts it by my rules. No heat below freezing, active flooding and sewage backups go to whoever’s on call. Everything else gets the first open window on our Google Calendar and a text saying so. Start by asking me about ten calls we’ve had and what I’d have done with each one."
			/>
		</ForPage>
	)
}

const fill = keyframes({ from: { strokeDashoffset: 1 } })
const flowCss: CSSObject = {
	animation: `${fill} 3.2s cubic-bezier(.45, .05, .55, .95) .3s backwards`,
}
const appear = keyframes({
	from: { opacity: 0, transform: 'translateY(8px)' },
})
const tagInCss: CSSObject = {
	animation: `${appear} .45s ease-out backwards`,
}
const houseCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& :where(path)': { fill: 'none', strokeLinejoin: 'round' },
	'& .night': { fill: 'oklch(0.29 0.055 250)' },
	'& .moon': { fill: 'oklch(0.93 0.04 95)' },
	'& .stars': {
		stroke: 'oklch(0.85 0.03 240)',
		strokeWidth: 3,
		strokeLinecap: 'round',
	},
	'& .soil': { fill: 'oklch(0.37 0.03 65)' },
	'& .stones': {
		stroke: 'oklch(0.46 0.03 65)',
		strokeWidth: 6,
		strokeLinecap: 'round',
	},
	'& .turf': { stroke: 'oklch(0.5 0.08 150)', strokeWidth: 7 },
	'& .drive': { stroke: 'oklch(0.62 0.01 240)', strokeWidth: 7 },
	'& .roof': { fill: 'oklch(0.42 0.035 255)' },
	'& .attic': { fill: 'oklch(0.56 0.045 70)' },
	'& .wall': { fill: 'oklch(0.86 0.015 80)' },
	'& .upstairs': { fill: 'oklch(0.44 0.05 250)' },
	'& .kitchen': { fill: 'oklch(0.87 0.075 85)' },
	'& .basement': { fill: 'oklch(0.55 0.03 230)' },
	'& .partition': { stroke: 'oklch(0.86 0.015 80)', strokeWidth: 8 },
	'& .joist': { stroke: 'oklch(0.44 0.04 65)', strokeWidth: 4 },
	'& .ductEdge': { stroke: 'oklch(0.45 0.015 240)', strokeWidth: 24 },
	'& .duct': { stroke: 'oklch(0.8 0.012 240)', strokeWidth: 19 },
	'& .ductRib': { stroke: 'oklch(0.62 0.015 240)', strokeWidth: 2 },
	'& .steel': {
		fill: 'oklch(0.74 0.015 240)',
		stroke: 'oklch(0.45 0.015 240)',
		strokeWidth: 2.5,
	},
	'& .louver': {
		fill: 'none',
		stroke: 'oklch(0.48 0.015 240)',
		strokeWidth: 2.5,
	},
	'& .bedFrame': { stroke: 'oklch(0.66 0.06 60)', strokeWidth: 6 },
	'& .blanket': { fill: 'oklch(0.6 0.08 245)' },
	'& .pillow': { fill: 'oklch(0.86 0.015 240)' },
	'& .porcelain': { fill: 'oklch(0.9 0.01 230)' },
	'& .chrome': {
		stroke: 'oklch(0.72 0.015 240)',
		strokeWidth: 4,
		strokeLinecap: 'round',
	},
	'& .pvc': { stroke: 'oklch(0.95 0.005 240)', strokeWidth: 12 },
	'& .pvcCap': { fill: 'oklch(0.95 0.005 240)' },
	'& .pvcThin': { stroke: 'oklch(0.95 0.005 240)', strokeWidth: 7 },
	'& .hot': { stroke: 'oklch(0.58 0.2 27)', strokeWidth: 6 },
	'& .cold': { stroke: 'oklch(0.5 0.15 255)', strokeWidth: 6 },
	'& .cabinet': { fill: 'oklch(0.52 0.06 200)' },
	'& .cabinetLine': { stroke: 'oklch(0.38 0.05 200)', strokeWidth: 2.5 },
	'& .counter': { fill: 'oklch(0.96 0.01 80)' },
	'& .leg': { stroke: 'oklch(0.62 0.075 50)', strokeWidth: 7 },
	'& .robe': { fill: 'oklch(0.56 0.13 15)' },
	'& .lapel': { stroke: 'oklch(0.88 0.04 40)', strokeWidth: 3 },
	'& .sash': { stroke: 'oklch(0.42 0.11 15)', strokeWidth: 5 },
	'& .sleeve': {
		stroke: 'oklch(0.49 0.12 15)',
		strokeWidth: 9,
		strokeLinecap: 'round',
	},
	'& .skin': { fill: 'oklch(0.7 0.08 55)' },
	'& .hair': { fill: 'oklch(0.3 0.03 50)' },
	'& .phone': { fill: 'oklch(0.22 0.02 250)' },
	'& .tank': {
		fill: 'oklch(0.9 0.01 90)',
		stroke: 'oklch(0.4 0.02 240)',
		strokeWidth: 2.5,
	},
	'& .tankBand': { stroke: 'oklch(0.72 0.015 240)', strokeWidth: 2.5 },
	'& .burner': { fill: 'oklch(0.32 0.02 250)' },
	'& .leak': { stroke: water, strokeWidth: 6, strokeLinecap: 'round' },
	'& .puddle': { fill: water },
	'& .pipeEdge': { stroke: copperDark, strokeWidth: 18 },
	'& .pipe': { stroke: copper, strokeWidth: 13 },
	'& .elbow': { stroke: copperLight, strokeWidth: 19 },
	'& .flow': {
		stroke: signal,
		strokeWidth: 6,
		strokeDasharray: 1,
		strokeLinecap: 'butt',
	},
	'& .brass': {
		fill: 'oklch(0.76 0.105 88)',
		stroke: 'oklch(0.45 0.075 75)',
		strokeWidth: 2.5,
	},
	'& .lever': { stroke: handleRed, strokeWidth: 11, strokeLinecap: 'round' },
	'& .bolt': { fill: 'oklch(0.92 0.01 240)' },
	'& .beam': { fill: 'oklch(0.93 0.1 95 / .55)' },
	'& .rack': { stroke: 'oklch(0.75 0.015 240)', strokeWidth: 4 },
	'& .tube': { fill: 'oklch(0.93 0.008 240)' },
	'& .van': { fill: 'oklch(0.95 0.008 230)' },
	'& .glass': { fill: 'oklch(0.42 0.05 240)' },
	'& .vanLine': { stroke: 'oklch(0.76 0.015 240)', strokeWidth: 2.5 },
	'& .vanMark': { stroke: copper, strokeWidth: 7 },
	'& .lamp': { fill: 'oklch(0.9 0.14 92)' },
	'& .tire': { fill: 'oklch(0.2 0.012 250)' },
	'& .hub': { fill: 'oklch(0.78 0.01 240)' },
	'& .dial': { fill: 'oklch(0.98 0.005 230)' },
	'& .tick': { stroke: 'oklch(0.45 0.02 240)', strokeWidth: 2.5 },
	'& .check': {
		stroke: 'oklch(0.52 0.14 150)',
		strokeWidth: 7,
		strokeLinecap: 'round',
	},
	'& .tag': {
		fill: 'oklch(0.985 0.006 230)',
		stroke: 'oklch(0.25 0.03 250)',
		strokeWidth: 2,
	},
	'& text': {
		textAnchor: 'middle',
		fontSize: 21,
		fill: 'oklch(0.25 0.03 250)',
		'@media (max-width: 560px)': { fontSize: 25 },
	},
	'& .tagLead': { fontWeight: 700 },
}

const manifoldCss: CSSObject = { display: 'grid' }
const branchCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) 12.5rem minmax(0, 1.25fr)',
	columnGap: spacing.lg,
	alignItems: 'center',
	paddingBlock: spacing.sm,
	'& h3': {
		fontSize: '1.2rem',
		fontWeight: 620,
		lineHeight: 1.3,
		textAlign: 'right',
	},
	'& .wake, &:has(input:checked) .hold': { display: 'none' },
	'&:has(input:checked) .wake': { display: 'block' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: '7rem minmax(0, 1fr)',
		columnGap: spacing.md,
		rowGap: spacing.sm,
		paddingBlock: spacing.md,
		'& h3': { textAlign: 'left', gridColumn: 2, gridRow: 1 },
		'& label': { gridColumn: 1, gridRow: 1 },
	},
}
const valveCss: CSSObject = {
	position: 'relative',
	display: 'block',
	cursor: 'pointer',
	borderRadius: 8,
	'& input': {
		position: 'absolute',
		inset: 0,
		width: '100%',
		height: '100%',
		margin: 0,
		opacity: 0,
		cursor: 'pointer',
	},
	'&:has(input:focus-visible)': {
		outline: '3px solid var(--for-accent)',
		outlineOffset: 3,
	},
	'& svg': { display: 'block', width: '100%', overflow: 'visible' },
	'& .handle': {
		transformOrigin: '100px 54px',
		transform: 'rotate(-90deg)',
		transition: 'transform .3s cubic-bezier(.3, 0, .2, 1)',
	},
	'& .run': { opacity: 0, transition: 'opacity .25s ease' },
	'& input:checked + svg .handle': { transform: 'none' },
	'& input:checked + svg .run': { opacity: 1 },
}
const outcomeCss: CSSObject = {
	minHeight: '6.5rem',
	display: 'grid',
	alignItems: 'center',
	color: colors.textMuted,
	'& strong': { color: colors.text },
	'@media (max-width: 760px)': { gridColumn: '1 / -1', minHeight: 0 },
}
const gasCss: CSSObject = {
	maxWidth: '40rem',
	marginTop: spacing.xl,
	fontSize: '1.12rem',
	fontWeight: 600,
}

const quoteLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .8fr) minmax(0, 1.4fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'@media (max-width: 960px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const dictationCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	color: colors.textMuted,
	'& .said': {
		fontSize: '1.3rem',
		lineHeight: 1.45,
		color: 'var(--for-accent)',
	},
}
const optionsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	'& li': { display: 'grid', alignContent: 'start' },
	'& svg': {
		boxSizing: 'border-box',
		display: 'block',
		width: '100%',
		height: '15rem',
		paddingTop: spacing.sm,
		// One basement floor runs under all three heaters.
		borderBottom: '6px solid oklch(0.62 0.015 240)',
	},
	'& :where(svg path)': { fill: 'none' },
	'& .body': {
		fill: 'oklch(0.93 0.008 90)',
		stroke: 'oklch(0.42 0.02 240)',
		strokeWidth: 2.5,
	},
	'& .band': { stroke: 'oklch(0.72 0.015 240)', strokeWidth: 2.5 },
	'& .dark': { fill: 'oklch(0.32 0.02 250)' },
	'& .blue': {
		fill: 'oklch(0.55 0.13 250)',
		stroke: 'oklch(0.38 0.09 250)',
		strokeWidth: 2,
	},
	'& .pan': { fill: 'oklch(0.7 0.015 240)' },
	'& .flue': { stroke: 'oklch(0.68 0.012 240)', strokeWidth: 13 },
	'& .line': { stroke: copper, strokeWidth: 6, strokeLinejoin: 'round' },
	'& .red': { stroke: handleRed, strokeWidth: 6, strokeLinecap: 'round' },
	'& li > div': {
		display: 'grid',
		alignContent: 'start',
		gap: spacing.xs,
		padding: `${spacing.lg} ${spacing.md} 0`,
	},
	'& h3': { fontSize: '1.2rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { fontSize: '.96rem' },
	'& .price': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.9rem',
		fontWeight: 700,
		lineHeight: 1.15,
		fontVariantNumeric: 'tabular-nums',
	},
	'& .picked': { fontWeight: 650, color: 'var(--for-accent)' },
	'@media (max-width: 640px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.xl,
		'& li': { gridTemplateColumns: '7rem minmax(0, 1fr)' },
		'& svg': { height: '10rem' },
		'& li > div': { paddingTop: 0 },
	},
}

const vanLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.3 },
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const rackCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& ul': {
		display: 'grid',
		gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
		borderInline: '8px solid oklch(0.58 0.015 240)',
		background: 'oklch(0.33 0.025 245)',
		'@media (max-width: 560px)': {
			gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		},
	},
	// Hopper-front bins sitting on steel shelves.
	'& li': {
		position: 'relative',
		boxSizing: 'border-box',
		display: 'grid',
		alignContent: 'space-between',
		gap: spacing.sm,
		minHeight: '8.5rem',
		marginTop: spacing.lg,
		padding: `${spacing.lg} ${spacing.md} ${spacing.md}`,
		borderBottom: '8px solid oklch(0.58 0.015 240)',
		background: 'oklch(0.85 0.145 88)',
		clipPath:
			'polygon(5px 0, calc(100% - 5px) 0, calc(100% - 5px) 1rem, calc(100% - 5px) calc(100% - 8px), 100% calc(100% - 8px), 100% 100%, 0 100%, 0 calc(100% - 8px), 5px calc(100% - 8px))',
		color: 'oklch(0.24 0.03 80)',
		fontSize: '.9rem',
		lineHeight: 1.3,
		boxShadow: 'inset 0 10px 0 oklch(0.74 0.135 82)',
	},
	'& li b': { fontSize: '1.1rem', fontVariantNumeric: 'tabular-nums' },
	'& .short': {
		background: 'oklch(0.52 0.18 27)',
		boxShadow: 'inset 0 10px 0 oklch(0.43 0.155 27)',
		color: 'oklch(0.99 0.005 30)',
	},
}
const jobsCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& ol': { borderTop: '1px solid var(--for-line)' },
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
	},
	'& li b': {
		color: 'var(--for-accent)',
		fontVariantNumeric: 'tabular-nums',
	},
	'& li p': { color: colors.textMuted },
	'& strong': { display: 'block', color: colors.text },
}
const counterCss: CSSObject = {
	marginTop: spacing.sm,
	color: colors.textMuted,
}

const seasonCss: CSSObject = { display: 'grid', gap: spacing.sm }
const chartCss: CSSObject = {
	'--tuneFill': 'light-dark(oklch(0.62 0.1 225), oklch(0.72 0.1 220))',
	'--brokeFill': 'light-dark(oklch(0.62 0.18 35), oklch(0.7 0.16 40))',
	position: 'relative',
	display: 'grid',
	gridTemplateColumns: 'repeat(16, minmax(0, 1fr))',
	gap: `clamp(${spacing.xs}, .8vw, ${spacing.sm})`,
	alignItems: 'end',
	height: '19rem',
	borderBottom: '2px solid var(--color-text)',
	'& .week': {
		position: 'relative',
		display: 'grid',
		alignContent: 'end',
		height: '100%',
	},
	'& .week i': { display: 'block' },
	'& .week .tune': {
		height: 'calc(var(--tune) * .6rem)',
		background: 'var(--tuneFill)',
	},
	'& .week .broke': {
		height: 'calc(var(--broke) * .6rem)',
		background: 'var(--brokeFill)',
		borderTop: '3px solid var(--for-panel)',
	},
	'& .note': {
		position: 'absolute',
		top: 0,
		right: '25%',
		paddingRight: spacing.sm,
		fontWeight: 650,
	},
	'& .hot::before': {
		content: '""',
		position: 'absolute',
		top: 0,
		left: `calc(clamp(${spacing.xs}, .8vw, ${spacing.sm}) / -2 - 1px)`,
		height: '100%',
		borderLeft: '2px dashed var(--color-text)',
	},
}
const monthsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	fontWeight: 600,
}
const keyCss: CSSObject = {
	'--tuneFill': 'light-dark(oklch(0.62 0.1 225), oklch(0.72 0.1 220))',
	'--brokeFill': 'light-dark(oklch(0.62 0.18 35), oklch(0.7 0.16 40))',
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	fontSize: '.95rem',
	color: colors.textMuted,
	'& i': {
		display: 'inline-block',
		width: '.8rem',
		height: '.8rem',
		marginRight: spacing.xs,
	},
	'& .tune': { background: 'var(--tuneFill)' },
	'& .broke': { background: 'var(--brokeFill)' },
}
const renewalCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	'& blockquote': {
		fontSize: 'clamp(1.2rem, 2vw, 1.45rem)',
		lineHeight: 1.45,
	},
	'& > div': { display: 'grid', gap: spacing.sm },
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { color: colors.textMuted },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
