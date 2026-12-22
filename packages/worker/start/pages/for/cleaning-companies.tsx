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
	accent: ['oklch(0.43 0.085 220)', 'oklch(0.86 0.13 98)'],
	paper: ['oklch(0.982 0.006 215)', 'oklch(0.195 0.026 235)'],
	panel: ['oklch(0.945 0.062 100)', 'oklch(0.25 0.034 232)'],
}

/** Fixed illustration inks, the same in both themes. */
const night = 'oklch(0.27 0.045 238)'
const nightDeep = 'oklch(0.21 0.038 240)'
const wall = 'oklch(0.86 0.022 220)'
const lit = 'oklch(0.94 0.085 98)'
const brass = 'oklch(0.8 0.115 88)'
const ink = 'oklch(0.24 0.035 240)'
const caution = 'oklch(0.87 0.17 95)'
const pale = 'oklch(0.96 0.01 220)'

const swing = keyframes({
	'0%': { transform: 'rotate(0)' },
	'20%': { transform: 'rotate(9deg)' },
	'45%': { transform: 'rotate(-6deg)' },
	'70%': { transform: 'rotate(3deg)' },
	'100%': { transform: 'rotate(0)' },
})
const lightUp = keyframes({
	from: { fill: 'oklch(0.32 0.045 238)' },
	to: { fill: lit },
})
const openUp = keyframes({
	from: { stroke: 'oklch(0.32 0.045 238)' },
	to: { stroke: lit },
})
const appear = keyframes({
	from: { opacity: 0, transform: 'translateY(10px)' },
	to: { opacity: 1, transform: 'none' },
})

const planCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	fontFamily: 'inherit',
	'& text': { fontSize: 25, fontWeight: 600 },
	'& .room': { fill: lit, animation: `${lightUp} .5s ease-out backwards` },
	'& .walls': { fill: 'none', stroke: wall, strokeWidth: 9 },
	'& .gap': {
		stroke: lit,
		strokeWidth: 11,
		animation: `${openUp} .5s ease-out 1.4s backwards`,
	},
	'& .leaf': { fill: 'none', stroke: 'oklch(0.55 0.04 230)', strokeWidth: 2.5 },
	'& .furn': {
		fill: 'oklch(0.72 0.065 205)',
		stroke: 'oklch(0.4 0.05 225)',
		strokeWidth: 2.5,
		strokeLinejoin: 'round',
	},
	'& .soft': {
		fill: 'oklch(0.985 0.015 100)',
		stroke: 'oklch(0.4 0.05 225)',
		strokeWidth: 2.5,
	},
	'& .plant': { fill: 'oklch(0.55 0.11 150)' },
	'& .label': { fill: ink, textAnchor: 'middle' },
	'& .keys': {
		transformOrigin: '515px 0',
		animation: `${swing} 2.4s ease-in-out .5s backwards`,
	},
	'& .in': { animation: `${appear} .45s ease-out .2s backwards` },
	'& .out': { animation: `${appear} .45s ease-out .9s backwards` },
}

/** x, y, width, height, in the order Ivonne reaches them. */
const rooms = [
	[468, 502, 142, 178],
	[30, 442, 580, 60],
	[30, 272, 140, 170],
	[170, 272, 140, 170],
	[310, 272, 140, 170],
	[450, 272, 160, 170],
	[362, 502, 106, 178],
	[218, 502, 144, 178],
	[30, 502, 188, 178],
] as const

function HangingKey(props: { turn: number; cap: string; number?: string }) {
	return (
		<g
			transform={`translate(515 59) rotate(${props.turn}) scale(${props.number ? 1 : 0.8}) translate(0 29)`}
		>
			<path
				d="M-7 48H7V136L0 145-7 136V126H-15V114H-7V104H-13V92H-7Z"
				fill={brass}
				stroke={nightDeep}
				strokeWidth="2"
			/>
			<path
				d="M0-8C22-8 31 7 31 25S20 58 0 58-31 43-31 25-22-8 0-8Z"
				fill={props.cap}
				stroke={nightDeep}
				strokeWidth="2.5"
			/>
			<circle cy="3" r="5" fill={nightDeep} />
			<text y="42" className="label">
				{props.number}
			</text>
		</g>
	)
}

function DentalChair(props: { x: number }) {
	return (
		<g transform={`translate(${props.x} 296)`}>
			<path
				d="M36 10C52 2 62 18 48 30"
				fill="none"
				stroke={ink}
				strokeWidth="3"
			/>
			<circle cx="50" cy="32" r="8" className="soft" />
			<rect x="-15" y="0" width="30" height="86" rx="15" className="furn" />
			<rect x="-10" y="5" width="20" height="20" rx="9" className="soft" />
			<path d="M-24 34V62M24 34V62" stroke={ink} strokeWidth="5" />
			<circle cx="-38" cy="24" r="11" className="furn" />
		</g>
	)
}

function ClinicPlan() {
	return (
		<svg
			viewBox="0 0 640 706"
			role="img"
			aria-label="Femi texts at 6:02 that he is sick. By 6:09 Ivonne has the clinic, key 12 and the alarm code, and every room on the dental clinic’s floor plan is lit."
			css={planCss}
		>
			<rect width="640" height="706" rx="20" fill={night} />
			<g className="in">
				<path
					d="M42 28H352A16 16 0 0 1 368 44V94A16 16 0 0 1 352 110H46L26 124V44A16 16 0 0 1 42 28Z"
					fill="oklch(0.38 0.045 235)"
				/>
				<text x="46" y="62" fill={pale}>
					Up sick since 3. Can’t
				</text>
				<text x="46" y="94" fill={pale}>
					do the clinic, sorry
				</text>
			</g>
			<g className="out">
				<path
					d="M42 138H354A16 16 0 0 1 370 154V234L350 220H42A16 16 0 0 1 26 204V154A16 16 0 0 1 42 138Z"
					fill={caution}
				/>
				<text x="46" y="172" fill={ink}>
					Feel better, Femi. Ivonne
				</text>
				<text x="46" y="204" fill={ink}>
					has key 12 and is going
				</text>
			</g>
			<g className="keys">
				<path d="M515 0V26" stroke={wall} strokeWidth="5" />
				<HangingKey turn={-52} cap="oklch(0.75 0.1 215)" />
				<HangingKey turn={52} cap="oklch(0.78 0.1 35)" />
				<HangingKey turn={0} cap={caution} number="12" />
				<circle
					cx="515"
					cy="59"
					r="33"
					fill="none"
					stroke={wall}
					strokeWidth="6"
				/>
			</g>
			{rooms.map(([x, y, width, height], index) => (
				<rect
					key={`${x}-${y}`}
					className="room"
					x={x}
					y={y}
					width={width}
					height={height}
					style={{ animationDelay: `${1.4 + index * 0.22}s` }}
				/>
			))}
			<path
				className="walls"
				d="M30 272H610V680H30ZM30 442H610M30 502H610M170 272V442M310 272V442M450 272V442M218 502V680M362 502V680M468 502V680"
			/>
			<path
				className="gap"
				d="M118 442H158M258 442H298M398 442H438M470 442H510M150 502H196M238 502H278M392 502H432M484 502H524M560 680H598M66 680H126"
			/>
			<path
				className="leaf"
				d="M118 442V402A40 40 0 0 1 158 442M258 442V402A40 40 0 0 1 298 442M398 442V402A40 40 0 0 1 438 442M510 442V402A40 40 0 0 0 470 442M392 502V542A40 40 0 0 0 432 502M484 502V542A40 40 0 0 0 524 502"
			/>
			<DentalChair x={92} />
			<DentalChair x={232} />
			<DentalChair x={372} />
			<rect x="546" y="288" width="48" height="70" rx="6" className="furn" />
			<rect x="556" y="300" width="28" height="28" rx="4" className="soft" />
			<rect x="470" y="296" width="42" height="52" rx="10" className="soft" />
			<text className="label" x="68" y="428">
				1
			</text>
			<text className="label" x="208" y="428">
				2
			</text>
			<text className="label" x="348" y="428">
				3
			</text>
			<text className="label" x="556" y="428">
				X-ray
			</text>
			{[0, 1, 2].map((seat) => (
				<rect
					key={seat}
					x="42"
					y={530 + seat * 36}
					width="30"
					height="30"
					rx="7"
					className="furn"
				/>
			))}
			<circle cx="128" cy="572" r="27" className="soft" />
			<circle cx="190" cy="652" r="15" className="plant" />
			<text className="label" x="118" y="664">
				Waiting
			</text>
			<path d="M240 556H340V622H312V584H240Z" className="furn" />
			<circle cx="276" cy="608" r="13" className="soft" />
			<text className="label" x="290" y="664">
				Desk
			</text>
			<rect x="376" y="578" width="24" height="12" className="soft" />
			<ellipse cx="388" cy="606" rx="13" ry="17" className="soft" />
			<rect x="424" y="576" width="30" height="24" rx="7" className="soft" />
			<text className="label" x="415" y="664">
				WC
			</text>
			<path d="M596 516V622H572V540H540V516Z" className="furn" />
			<rect x="550" y="521" width="20" height="13" rx="4" className="soft" />
			<text className="label" x="524" y="664">
				Lab
			</text>
		</svg>
	)
}

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] as const
const roster = [
	{
		building: 'Pell Street Dental',
		when: 'before 8 a.m.',
		people: ['Femi', 'Femi', 'Femi', 'Femi', 'Femi'],
	},
	{
		building: '40 Alder Street',
		when: 'after 6 p.m.',
		people: ['Casimir', 'Casimir', 'Tove', 'Casimir', 'Tove'],
	},
	{
		building: 'Quarry Credit Union',
		when: 'after 5:30 p.m.',
		people: ['Ivonne', null, 'Ivonne', null, 'Ivonne'],
	},
] as const

const gaps = {
	femi: {
		button: 'Femi, Tuesday',
		row: 0,
		day: 1,
		cover: 'Ivonne',
		text: '“Up sick since 3. Can’t do the clinic, sorry.”',
		passed: [
			['Tove', 'has never held a key to Pell Street'],
			['Anselm', 'hasn’t been shown the alarm panel'],
		],
		yes: 'has key 12, knows the alarm and is at 26 hours this week. She said yes at 6:09.',
	},
	casimir: {
		button: 'Casimir, Thursday',
		row: 1,
		day: 3,
		cover: 'Tove',
		text: '“Car’s dead and I’m two towns over.”',
		passed: [
			['Femi', 'is at 38 hours, and this is a four-hour clean'],
			['Bronwyn', 'was asked not to come back by the third-floor tenant'],
		],
		yes: 'cleans Alder on Wednesdays, so she knows about the door that sticks. She said yes at 4:52.',
	},
	ivonne: {
		button: 'Ivonne, Friday',
		row: 2,
		day: 4,
		cover: 'Casimir',
		text: '“School called, my son has a fever.”',
		passed: [
			['Tove', 'is already at Alder Street that evening'],
			['Anselm', 'is still waiting on the credit union’s background check'],
		],
		yes: 'is cleared for the branch and free on Fridays. He said yes at 1:31, and the key is waiting in the lockbox.',
	},
} as const
type Gap = keyof typeof gaps

function Roster(props: { gap: Gap }) {
	const gap = gaps[props.gap]
	return (
		<div css={rosterCss}>
			{roster.map((site, row) => (
				<div key={site.building}>
					<h3>
						{site.building} <span>{site.when}</span>
					</h3>
					<ol>
						{days.map((day, index) => {
							const person = site.people[index]
							const open = row === gap.row && index === gap.day
							return (
								<li key={day} className={open ? 'open' : undefined}>
									<small>{day}</small>
									{open ? (
										<>
											<s>{person}</s>
											<b key={props.gap}>{gap.cover}</b>
										</>
									) : person ? (
										<span>{person}</span>
									) : (
										<span className="off">closed</span>
									)}
								</li>
							)
						})}
					</ol>
				</div>
			))}
		</div>
	)
}

const timerCss: CSSObject = {
	fontSize: 23,
	fontWeight: 700,
	textAnchor: 'middle',
}

/** One slice of the building. Slices share a floor line so they join up. */
function Slice(props: { back: string; floor: string; children: ReactNode }) {
	return (
		<svg viewBox="0 0 300 270" aria-hidden="true" css={sliceSvgCss}>
			<rect width="300" height="270" fill={props.back} />
			{props.children}
			<rect y="236" width="300" height="34" fill={props.floor} />
			<path d="M0 236H300" stroke={ink} strokeWidth="3" />
		</svg>
	)
}

const walkthrough = [
	{
		title: 'The back door sticks',
		body: 'Key 17 is the one with the green cap. Lift the handle while you turn it. If it isn’t back in the lockbox by midnight, you know whose bag it went home in.',
		art: (
			<Slice back="oklch(0.36 0.05 240)" floor="oklch(0.44 0.02 240)">
				<rect x="70" width="230" height="236" fill="oklch(0.5 0.075 38)" />
				<path
					d="M70 28H300M70 56H300M70 84H300M70 112H300M70 140H300M70 168H300M70 196H300M110 0V28M190 0V28M270 0V28M90 28V56M280 28V56M110 56V84M280 84V112M110 112V140M92 140V168M280 140V168M110 168V196M280 196V236M92 196V236"
					stroke="oklch(0.42 0.065 38)"
					strokeWidth="3"
				/>
				<path d="M150 54 118 236H262L230 54Z" fill={lit} opacity=".28" />
				<path d="M166 52a24 18 0 0 1 48 0Z" fill={caution} />
				<rect x="138" y="76" width="104" height="160" fill={ink} />
				<rect
					x="146"
					y="84"
					width="88"
					height="152"
					fill="oklch(0.62 0.045 225)"
				/>
				<rect
					x="158"
					y="98"
					width="64"
					height="40"
					fill="oklch(0.55 0.045 225)"
				/>
				<path
					d="M216 168H196"
					stroke={pale}
					strokeWidth="7"
					strokeLinecap="round"
				/>
				<circle cx="216" cy="184" r="4" fill={ink} />
				<rect x="258" y="152" width="26" height="34" rx="4" fill={ink} />
				<circle cx="271" cy="164" r="5" fill="oklch(0.7 0.14 150)" />
				<rect
					x="18"
					y="172"
					width="44"
					height="64"
					rx="4"
					fill="oklch(0.45 0.07 160)"
				/>
				<rect
					x="12"
					y="162"
					width="56"
					height="13"
					rx="4"
					fill="oklch(0.53 0.08 160)"
				/>
			</Slice>
		),
	},
	{
		title: 'You have 45 seconds',
		body: 'The panel is behind the coats, on the left. The code goes to whoever is on tonight, along with the number to call if it goes off anyway.',
		art: (
			<Slice back="oklch(0.78 0.05 205)" floor="oklch(0.52 0.04 225)">
				<path d="M0 226H300" stroke={pale} strokeWidth="14" />
				<path d="M22 62H166" stroke="oklch(0.45 0.05 60)" strokeWidth="9" />
				<path
					d="M38 66C20 82 22 150 16 188H72C70 150 70 82 54 66Z"
					fill="oklch(0.45 0.08 30)"
				/>
				<path
					d="M94 66C76 82 78 140 74 172H128C126 140 126 82 110 66Z"
					fill="oklch(0.38 0.06 245)"
				/>
				<path d="M46 80V188M102 80V172" stroke={ink} strokeWidth="2" />
				<rect x="180" y="60" width="86" height="116" rx="9" fill={pale} />
				<rect x="190" y="71" width="66" height="32" rx="4" fill={ink} />
				<text x="223" y="95" fill={caution} css={timerCss}>
					0:45
				</text>
				{[0, 1, 2, 3, 4, 5, 6, 7, 8].map((key) => (
					<rect
						key={key}
						x={192 + (key % 3) * 22}
						y={112 + Math.floor(key / 3) * 19}
						width="17"
						height="13"
						rx="3"
						fill="oklch(0.7 0.03 225)"
					/>
				))}
			</Slice>
		),
	},
	{
		title: 'No bleach on the marble',
		body: 'No vinegar either. It’s the neutral cleaner with the blue lid and a clean mop head. The tenant association paid to have this floor polished in May and they check it in daylight.',
		art: (
			<Slice back="oklch(0.9 0.02 90)" floor="oklch(0.95 0.008 220)">
				<rect y="20" width="300" height="172" fill="oklch(0.94 0.008 220)" />
				<path
					d="M0 60C40 70 48 110 96 104S160 40 214 62 270 120 300 108M30 192C52 160 100 172 124 140S196 126 218 192M150 20C158 44 194 44 202 20"
					fill="none"
					stroke="oklch(0.74 0.02 230)"
					strokeWidth="3"
				/>
				<path
					d="M100 20V192M200 20V192"
					stroke="oklch(0.8 0.015 230)"
					strokeWidth="2"
				/>
				<path
					d="M150 104 186 230H172L142 116Z"
					fill="oklch(0.7 0.14 88)"
					stroke={ink}
					strokeWidth="3"
					strokeLinejoin="round"
				/>
				<path
					d="M118 104H150L172 230H96Z"
					fill={caution}
					stroke={ink}
					strokeWidth="3"
					strokeLinejoin="round"
				/>
				<path
					d="M127 114H142"
					stroke={ink}
					strokeWidth="6"
					strokeLinecap="round"
				/>
				<path
					d="M134 136 156 178H112Z"
					fill="none"
					stroke={ink}
					strokeWidth="5"
					strokeLinejoin="round"
				/>
				<path
					d="M134 150V163M134 171V172"
					stroke={ink}
					strokeWidth="5"
					strokeLinecap="round"
				/>
				<path d="M112 194H157M110 208H160" stroke={ink} strokeWidth="5" />
				<path
					d="M264 34 232 184"
					stroke="oklch(0.62 0.09 65)"
					strokeWidth="7"
					strokeLinecap="round"
				/>
				<path d="M212 192H280L272 236H220Z" fill="oklch(0.6 0.11 230)" />
				<path
					d="M208 188H284"
					stroke={ink}
					strokeWidth="7"
					strokeLinecap="round"
				/>
				<path d="M20 236V150H56V236Z" fill="oklch(0.55 0.06 55)" />
				<path
					d="M38 150C12 134 16 108 22 100 30 118 34 126 38 138 40 110 46 96 56 88 62 110 56 134 38 150Z"
					fill="oklch(0.52 0.1 150)"
				/>
			</Slice>
		),
	},
	{
		title: 'One case of liners left',
		body: 'A photo of the shelf is the count. Liners and roll towels go on Saturday’s supply run for the three buildings on that side of town, and the mop heads you overbought in March stay off it.',
		art: (
			<Slice back="oklch(0.7 0.055 85)" floor="oklch(0.5 0.03 70)">
				<path d="M24 0V236M276 0V236" stroke={ink} strokeWidth="8" />
				<path
					d="M20 78H280M20 158H280"
					stroke="oklch(0.42 0.04 60)"
					strokeWidth="10"
				/>
				{[48, 88, 128].map((x) => (
					<g key={x}>
						<path
							d={`M${x} 34h12v12h8v28H${x - 8}V46h8Z`}
							fill="oklch(0.62 0.12 230)"
						/>
						<path d={`M${x - 4} 24h20v8H${x + 2}Z`} fill={pale} />
						<rect x={x - 8} y="54" width="28" height="12" fill={pale} />
					</g>
				))}
				{[182, 218, 254].map((x) => (
					<g key={x}>
						<circle
							cx={x}
							cy="55"
							r="17"
							fill={pale}
							stroke={ink}
							strokeWidth="2"
						/>
						<circle cx={x} cy="55" r="6" fill="oklch(0.6 0.06 65)" />
					</g>
				))}
				<rect
					x="42"
					y="106"
					width="76"
					height="47"
					fill="oklch(0.62 0.075 65)"
				/>
				<path
					d="M42 120H118M80 106V120"
					stroke="oklch(0.45 0.06 60)"
					strokeWidth="3"
				/>
				<rect
					x="132"
					y="106"
					width="62"
					height="47"
					fill="none"
					stroke={ink}
					strokeWidth="2.5"
					strokeDasharray="6 6"
				/>
				<rect
					x="204"
					y="106"
					width="62"
					height="47"
					fill="none"
					stroke={ink}
					strokeWidth="2.5"
					strokeDasharray="6 6"
				/>
				{[48, 96, 144].map((x) => (
					<g key={x}>
						<path
							d={`M${x + 8} 190H${x + 24}L${x + 36} 204V236H${x}V204Z`}
							fill={pale}
						/>
						<rect
							x={x + 8}
							y="180"
							width="16"
							height="11"
							rx="2"
							fill="oklch(0.55 0.13 240)"
						/>
						<rect
							x={x}
							y="212"
							width="36"
							height="13"
							fill="oklch(0.72 0.08 205)"
						/>
					</g>
				))}
				<path d="M212 236V190H258V236Z" fill="oklch(0.55 0.11 28)" />
			</Slice>
		),
	},
] as const

/** The same break room counter, before and after somebody's birthday. */
function BreakRoom(props: { party?: boolean }) {
	return (
		<svg
			viewBox="0 0 460 340"
			role="img"
			aria-label={
				props.party
					? 'The break room in the morning, with leftover cake, cups on the counter and an overflowing bin'
					: 'The break room at night, with a bare counter, a dry sink and a fresh bin liner'
			}
			css={sliceSvgCss}
		>
			<rect
				width="460"
				height="340"
				fill={props.party ? 'oklch(0.92 0.035 85)' : 'oklch(0.84 0.03 215)'}
			/>
			<path d="M0 0H284V92H0Z" fill="oklch(0.56 0.05 220)" />
			<path
				d="M94 0V92M189 0V92M284 0V92M0 92H284"
				stroke={ink}
				strokeWidth="3"
			/>
			<path d="M80 60V78M108 60V78M203 60V78" stroke={pale} strokeWidth="5" />
			<rect
				x="316"
				y="24"
				width="116"
				height="104"
				fill={props.party ? 'oklch(0.88 0.075 210)' : nightDeep}
				stroke={pale}
				strokeWidth="8"
			/>
			<path d="M374 24V128" stroke={pale} strokeWidth="5" />
			{props.party ? null : <circle cx="406" cy="54" r="10" fill={lit} />}
			<rect y="312" width="460" height="28" fill="oklch(0.6 0.03 225)" />
			<rect y="204" width="330" height="108" fill="oklch(0.63 0.05 220)" />
			<path d="M110 212V312M220 212V312" stroke={ink} strokeWidth="3" />
			<rect y="192" width="340" height="15" fill={pale} />
			<path d="M122 196H200V204H122Z" fill="oklch(0.55 0.02 230)" />
			<path
				d="M160 192V152C160 132 188 132 188 150"
				fill="none"
				stroke="oklch(0.48 0.02 230)"
				strokeWidth="8"
				strokeLinecap="round"
			/>
			<rect x="22" y="120" width="62" height="72" rx="6" fill={ink} />
			<rect
				x="32"
				y="144"
				width="42"
				height="36"
				rx="3"
				fill="oklch(0.72 0.04 215)"
			/>
			<path d="M362 224H434L424 312H372Z" fill="oklch(0.42 0.035 235)" />
			<path d="M358 218H438V230H358Z" fill={pale} />
			{props.party ? (
				<g>
					<path
						d="M352 222C352 190 370 196 374 180S404 172 408 186 442 190 442 222Z"
						fill="oklch(0.35 0.025 240)"
					/>
					<path
						d="M378 184 366 158 386 154 394 178Z"
						fill="oklch(0.9 0.06 20)"
					/>
					<path
						d="M414 192 424 166 442 178 430 200Z"
						fill={pale}
						stroke={ink}
						strokeWidth="2"
					/>
					<rect
						x="234"
						y="150"
						width="80"
						height="38"
						rx="5"
						fill="oklch(0.62 0.12 15)"
					/>
					<path
						d="M234 156C240 170 250 170 256 158 264 176 274 172 278 158 286 172 296 170 314 156V146H234Z"
						fill={pale}
					/>
					<path d="M252 146V128M272 146V128" stroke={caution} strokeWidth="5" />
					<path d="M226 190H322" stroke="oklch(0.7 0.02 230)" strokeWidth="6" />
					<path
						d="M98 162H120L117 192H101ZM206 166H226L223 192H209Z"
						fill="oklch(0.75 0.13 40)"
					/>
					<path d="M126 188 148 170 154 188Z" fill="oklch(0.75 0.13 40)" />
					<path
						d="M0 34C60 74 120 34 140 24S230 64 284 24"
						fill="none"
						stroke={ink}
						strokeWidth="2"
					/>
					<path
						d="M20 45 48 54 30 74ZM76 52 102 40 98 66ZM166 26 190 38 170 54ZM218 46 246 42 236 66Z"
						fill={caution}
					/>
					<circle cx="348" cy="306" r="9" fill="oklch(0.85 0.05 20)" />
				</g>
			) : (
				<g>
					<path
						d="M250 192V152H296V192Z"
						fill={pale}
						stroke="oklch(0.6 0.03 230)"
						strokeWidth="3"
					/>
					<path d="M264 170H282" stroke="oklch(0.6 0.03 230)" strokeWidth="4" />
					<path
						d="M364 230C378 240 420 240 432 230"
						stroke={pale}
						strokeWidth="7"
						fill="none"
					/>
				</g>
			)}
		</svg>
	)
}

export function Page() {
	const [gap, setGap] = useState<Gap>('femi')
	const current = gaps[gap]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="cleaning-companies"
				action="Get your next shift covered"
				lead="A dental clinic opens at eight and the person with the key is on the bathroom floor. Your agent builds software on Kody that knows who else has a key, who knows the alarm and who’s under 40 hours. It gets a yes before you’ve found your glasses."
				visual={<ClinicPlan />}
			/>

			<ForSection
				tone="panel"
				title="You can’t send just anyone into a locked building"
				lead="Half your crew might be free tonight. The list gets short once you count keys, alarm training and which client asked for whom. Pick a text and watch who gets the shift."
			>
				<div css={coverCss}>
					<Roster gap={gap} />
					<div css={coverCopyCss}>
						<div role="group" aria-label="Who can’t make it" css={choicesCss}>
							{(Object.keys(gaps) as Array<Gap>).map((key) => (
								<Button
									key={key}
									size="sm"
									variant={key === gap ? 'primary' : 'secondary'}
									aria-pressed={key === gap}
									onClick={() => setGap(key)}
								>
									{gaps[key].button}
								</Button>
							))}
						</div>
						<div aria-live="polite" css={reasonsCss}>
							<p className="text">{current.text}</p>
							<ul>
								{current.passed.map(([name, reason]) => (
									<li key={name}>
										<b>{name}</b> {reason}.
									</li>
								))}
								<li className="yes">
									<b>{current.cover}</b> {current.yes}
								</li>
							</ul>
						</div>
					</div>
				</div>
			</ForSection>

			<section css={buildingBandCss}>
				<div css={[wrapCss, buildingCss]}>
					<div css={buildingHeadCss}>
						<h2>Your best cleaner knows 40 Alder Street by heart</h2>
						<p>
							Then she takes a week off. Tell your agent what she knows, or
							forward the voice note she left you, and whoever covers gets each
							piece by text as they reach it. In Portuguese, if that’s what they
							read.
						</p>
					</div>
					<ol css={slicesCss}>
						{walkthrough.map((stop) => (
							<li key={stop.title}>
								{stop.art}
								<h3>{stop.title}</h3>
								<p>{stop.body}</p>
							</li>
						))}
					</ol>
				</div>
			</section>

			<ForSection title="“Nobody cleaned the break room last night”">
				<div css={photosCss}>
					<figure className="late">
						<BreakRoom />
						<figcaption>
							<b>Casimir’s photo, 9:42 p.m.</b> Taken on his way out, filed
							under the building, the room and the night.
						</figcaption>
					</figure>
					<figure className="early">
						<BreakRoom party />
						<figcaption>
							<b>The client’s photo, 7:50 a.m.</b> Attached to an email with
							your contract renewal in the subject line.
						</figcaption>
					</figure>
					<div css={answerCss}>
						<h3>Your reply is ready before you’ve sat down</h3>
						<blockquote>
							“Here’s the room when we locked up at 9:42. Looks like somebody
							had a good birthday after that! Tove is nearby and can reset it by
							noon for $45, or we’ll get it on tonight’s clean.”
						</blockquote>
						<p>
							You read it, you send it. If they pick noon, Tove gets the job and
							the $45 lands on this month’s invoice, next to the carpet
							extraction you promised for spring and the Saturday clean they
							asked for in the hallway.
						</p>
						<p>
							When the miss really was yours, you hear about that too, with the
							name of the room that keeps coming up.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Winning another building shouldn’t bump you up a plan"
				lead="Janitorial software counts your locations, your inspectors or your users. Software you own counts restrooms, square feet and keys, because those are what you price by and lose sleep over."
			>
				<ForLedger
					rows={[
						{
							name: 'Swept',
							price: 'Optimize: starts at $150/mo for up to 15 locations',
							job: 'Shift scheduling, clock-ins, crew messages',
							instead:
								'Cleaners text from the phone they already have. If nobody’s clocked in at the clinic by 6:15, someone with a key hears about it.',
						},
						{
							name: 'OrangeQC',
							price: 'Standard: $500/month, 10 inspectors included',
							job: 'Inspections, tickets, client reports',
							instead:
								'Walk the floor and say what you see. The streaky mirror goes to tonight’s cleaner, and the client’s monthly report writes itself up in their format.',
						},
						{
							name: 'CleanGuru',
							price: 'Guru: $129/mo, 10 users included',
							job: 'Walkthrough notes, workloading, bids',
							instead:
								'Bids priced from how long your own crews take on carpet, tile and restrooms, with the drive between buildings counted.',
						},
						{
							name: 'Janitorial Manager',
							price: 'Small Operations: $1,000/mo starting',
							job: 'Work orders, supplies, inspections, job costs',
							instead:
								'A Friday text that says which account ate its margin this week and whether it was hours, liners or a re-clean.',
						},
					]}
					keep={[
						'QuickBooks',
						'Your payroll service',
						'Google Calendar',
						'Your alarm company',
						'Your supply house',
					]}
					keepNote="Approved hours go to payroll, monthly contracts and extras go to QuickBooks, and the restock list goes to the supplier who already knows your account number."
					sources={[
						{ label: 'Swept', href: 'https://www.sweptworks.com/pricing' },
						{ label: 'OrangeQC', href: 'https://www.orangeqc.com/pricing' },
						{ label: 'CleanGuru', href: 'https://cleanguru.com/pricing/' },
						{
							label: 'Janitorial Manager',
							href: 'https://janitorialmanager.com/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="cleaning-companies"
				title="Be ready for the next 6 a.m. text"
				prompt="I run a commercial cleaning company with 14 cleaners and 11 buildings. The schedule is in Google Calendar and the key list is in a spreadsheet. When someone texts that they can’t make a shift, find who’s free, has the key, knows the alarm and stays under 40 hours. Show me your first pick and the text you’d send them. Start with this week’s schedule and tell me which buildings only one person can open."
			/>
		</ForPage>
	)
}

const rosterCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h3': { fontSize: '1.15rem', fontWeight: 650 },
	'& h3 span': {
		fontSize: '.95rem',
		fontWeight: 400,
		color: colors.textMuted,
	},
	'& ol': {
		display: 'grid',
		gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
		marginTop: spacing.sm,
		border: '2px solid var(--color-text)',
		background: 'var(--for-paper)',
	},
	'& li': {
		display: 'grid',
		alignContent: 'start',
		minHeight: '5.4rem',
		boxSizing: 'border-box',
		padding: spacing.sm,
		fontSize: 'clamp(.82rem, 1.5vw, 1rem)',
		lineHeight: 1.45,
		fontWeight: 600,
	},
	'& li + li': { borderLeft: '1px solid var(--for-line)' },
	'& small': {
		fontSize: '.82rem',
		fontWeight: 400,
		color: colors.textMuted,
	},
	'& .off': { fontWeight: 400, color: colors.textMuted },
	'& .open': { background: caution, color: ink },
	'& .open small': { color: ink },
	'& s': { fontWeight: 400 },
	'& .open b': { animation: `${appear} .5s ease-out .15s backwards` },
	'@media (max-width: 480px)': {
		'& li': { paddingInline: spacing.xs },
	},
}
const coverCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const coverCopyCss: CSSObject = { display: 'grid', gap: spacing.lg }
const choicesCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}
const reasonsCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	minHeight: '20rem',
	'& .text': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.5rem',
		fontWeight: 600,
		lineHeight: 1.25,
	},
	'& ul': { display: 'grid', gap: spacing.md },
	'& li': { color: colors.textMuted },
	'& li b': { color: colors.text },
	'& .yes': { fontSize: '1.15rem', color: colors.text },
	'& .yes b': { color: 'var(--for-accent)' },
	'@media (max-width: 900px)': { minHeight: '17rem' },
}

const sliceSvgCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
}
const buildingBandCss: CSSObject = { background: nightDeep, color: pale }
const buildingCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing['2xl'],
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
}
const buildingHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	alignItems: 'end',
	'& h2': {
		fontSize: 'clamp(2rem, 4vw, 3.1rem)',
		fontWeight: 700,
		lineHeight: 1.06,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', color: 'oklch(0.86 0.02 220)' },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const slicesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	borderTop: `10px solid ${wall}`,
	'& h3': {
		marginTop: spacing.lg,
		paddingRight: spacing.lg,
		fontSize: '1.3rem',
		fontWeight: 650,
		lineHeight: 1.2,
		color: caution,
	},
	'& p': {
		marginTop: spacing.sm,
		paddingRight: spacing.lg,
		color: 'oklch(0.88 0.018 220)',
	},
	'& li + li > svg': { boxShadow: `-5px 0 0 ${wall}` },
	'@media (max-width: 960px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		rowGap: spacing.xl,
	},
	'@media (max-width: 560px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& li + li > svg': { boxShadow: 'none' },
	},
}

const photosCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	gap: `${spacing.xl} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'& figcaption': { marginTop: spacing.md, color: colors.textMuted },
	'& figcaption b': { color: colors.text },
	'& .early': { gridRow: 2, width: '82%', justifySelf: 'end' },
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& .early': { gridRow: 'auto', width: '100%' },
	},
}
const answerCss: CSSObject = {
	gridColumn: 2,
	gridRow: '1 / span 2',
	alignSelf: 'center',
	display: 'grid',
	gap: spacing.lg,
	'& h3': { fontSize: '1.7rem', fontWeight: 650, lineHeight: 1.15 },
	'& blockquote': {
		fontSize: 'clamp(1.2rem, 2vw, 1.4rem)',
		lineHeight: 1.45,
		color: 'var(--for-accent)',
	},
	'& p': { color: colors.textMuted },
	'@media (max-width: 860px)': { gridColumn: 'auto', gridRow: 'auto' },
}
