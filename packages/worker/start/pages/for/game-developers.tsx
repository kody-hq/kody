/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
import { publicAsset } from '../../public-assets.ts'
import { Button } from '../../components/button.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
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
	accent: ['oklch(0.46 0.16 12)', 'oklch(0.82 0.11 25)'],
	paper: ['oklch(0.975 0.014 215)', 'oklch(0.2 0.032 245)'],
	panel: ['oklch(0.935 0.03 205)', 'oklch(0.25 0.038 235)'],
}

/** Pixel art. Each character is one pixel, keyed into `ink`; `.` is empty. */
const ink: Record<string, string> = {
	k: 'oklch(0.25 0.04 280)',
	r: 'oklch(0.58 0.19 22)',
	h: 'oklch(0.76 0.13 28)',
	s: 'oklch(0.44 0.15 18)',
	d: 'oklch(0.19 0.03 280)',
	w: 'oklch(0.97 0.012 90)',
	b: 'oklch(0.86 0.1 88)',
	y: 'oklch(0.72 0.11 68)',
	p: 'oklch(0.72 0.14 25)',
	g: 'oklch(0.72 0.15 140)',
	t: 'oklch(0.48 0.06 55)',
	u: 'oklch(0.36 0.05 50)',
	o: 'oklch(0.84 0.15 82)',
	n: 'oklch(0.52 0.13 305)',
	m: 'oklch(0.7 0.12 305)',
	a: 'oklch(0.62 0.05 240)',
	c: 'oklch(0.8 0.04 230)',
}

function sprite(...rows: ReadonlyArray<string>) {
	const paths: Record<string, string> = {}
	rows.forEach((row, y) => {
		for (const run of row.matchAll(/([a-z])\1*/g)) {
			const key = run[0].charAt(0)
			paths[key] =
				`${paths[key] ?? ''}M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`
		}
	})
	return Object.entries(paths)
}

/** The hero of the made-up game: a snail whose shell is a postbox. */
const snail = sprite(
	'...kkkkkkkkkk',
	'..krrrrrrrrrrk',
	'.krhhrrrrrrrrrk..kkk..kkk',
	'.krhrrrrrrrrrrk..kwk..kwk',
	'.krrkkkkkkkkrrk..kkk..kkk',
	'.krrkddddddkrrk...b....b',
	'.krrkkkkkkkkrrk...b....b',
	'.krrrrrrrrrrrrk..kbkkkkbk',
	'.krrrwwwwwwrrrk.kbbbbbbbbk',
	'.krrrwwppwwrrrk.kbbbbbbbbk',
	'.krrrwwwwwwrrrk.kbbbbbppbk',
	'.krrrrrrrrrrrrk.kbbbbbbbbk',
	'.kssssssssssssk.kbbbbbkkk',
	'..kkkkkkkkkkkkkkkbbbbbk',
	'.kbbbbbbbbbbbbbbbbbbbbk',
	'kbbbbbbbbbbbbbbbbbbbbk',
	'kyyyyyyyyyyyyyyyyyyyk',
	'.kkkkkkkkkkkkkkkkkkk',
)
const beetle = sprite(
	'.k..........k',
	'..k........k',
	'...kkkkkkkk',
	'..kmmnkknnnk',
	'.kmmnnkknnnnk',
	'.kmnnnkknnnnk',
	'kknnnnkknnnnkk',
	'.kkkkkkkkkkkk',
	'.kwwkkkkkkwwk',
	'.kwdkkkkkkdwk',
	'..kkkkkkkkkk',
	'.k..k....k..k',
)
const letter = sprite(
	'kkkkkkkkk',
	'kwkwwwkwk',
	'kwwkwkwwk',
	'kwwwrwwwk',
	'kwwwwwwwk',
	'kkkkkkkkk',
)
const postOffice = sprite(
	'...................kkkkkkkkk',
	'...................krrrrrrk',
	'...................krrhrrk',
	'...................krrrrrrk',
	'...................kkkkkkkkk',
	'...................k',
	'.........kkkkkkkkkkkkkkkkkk',
	'........krrrrrrrrrrrrrrrrrrk',
	'.......krhhhhhhhhhhhhhhhhhrrk',
	'......krrrrrrrrrrrrrrrrrrrrrrk',
	'.....krhhhhhhhhhhhhhhhhhhhhhrrk',
	'....krrrrrrrrrrrrrrrrrrrrrrrrrrk',
	'...ksssssssssssssssssssssssssssk',
	'....kkkkkkkkkkkkkkkkkkkkkkkkkkk',
	'.....kwwwwwwwwwwwwwwwwwwwwwwwk',
	'.....kwwwwwwwkkkkkkkkkwwwwwwwk',
	'.....kwwwwwwwkwkwwwkwkwwwwwwwk',
	'.....kwwwwwwwkwwkwkwwkwwwwwwwk',
	'.....kwwwwwwwkwwwrwwwkwwwwwwwk',
	'.....kwwwwwwwkkkkkkkkkwwwwwwwk',
	'.....kwwwwwwwwwwwwwwwwwwwwwwwk',
	'.....kwwkkkkkkwwwwwkkkkkkkkwwk',
	'.....kwwkoookokwwwwkttttttkwwk',
	'.....kwwkoookokwwwwkttttttkwwk',
	'.....kwwkkkkkkkwwwwkttttttkwwk',
	'.....kwwkoookokwwwwkttttotkwwk',
	'.....kwwkoookokwwwwkttttttkwwk',
	'.....kwwkkkkkkkwwwwkttttttkwwk',
	'.....kwwwwwwwwwwwwwkttttttkwwk',
	'.....kccccccccccccckttttttkcck',
	'.....kkkkkkkkkkkkkkkkkkkkkkkkk',
)
const goodBlock = sprite(
	'kkkkkkkkkkkkkkkk',
	'kccccccccccccaak',
	'kcaaaaaaaaaaaadk',
	'kcakkkkkkkkkkadk',
	'kcakooooooookadk',
	'kcakowwoooookadk',
	'kcakowooooookadk',
	'kcakooooooookadk',
	'kcakooooooookadk',
	'kcakooooooookadk',
	'kcakooooooyokadk',
	'kcakoooooyyokadk',
	'kcakkkkkkkkkkadk',
	'kcaaaaaaaaaaaadk',
	'kaddddddddddddak',
	'kkkkkkkkkkkkkkkk',
)
const badBlock = sprite(
	'kkkkkkk..kkkkkkk',
	'kccccck...kccaak',
	'kcaaaakk.kaaaadk',
	'kcakkkkkkkkkkadk',
	'kcakddkddddkkadk',
	'kcakdddkddkdkadk',
	'kcakddddkkddkadk',
	'kaakdddkddddkkkk',
	'kkkkddkdddddk...',
	'...kdddkddddkkkk',
	'kkkkddddkdddkadk',
	'kcakdddddkddkadk',
	'kcakkkkkkkkkkadk',
	'kcaaaaakkaaaaadk',
	'kadddddk.kdddddk',
	'kkkkkkkk.kkkkkkk',
)

type Pixels = ReturnType<typeof sprite>

function Pix(props: { art: Pixels; x?: number; y?: number }) {
	return (
		<g transform={`translate(${props.x ?? 0} ${props.y ?? 0})`}>
			{props.art.map(([key, d]) => (
				<path key={key} d={d} fill={ink[key]} />
			))}
		</g>
	)
}

/** A stepped disc, for the sun by day and the moon by night. */
function disc(cx: number, cy: number, r: number) {
	return Array.from({ length: r * 2 }, (_, i) => {
		const dy = i - r + 0.5
		const half = Math.round(Math.sqrt(r * r - dy * dy))
		return `M${cx - half} ${cy - r + i}h${half * 2}v1h-${half * 2}z`
	}).join('')
}

/** Rolling hills in two-pixel steps. */
function hills(width: number, base: number, height: number, seed: number) {
	return Array.from({ length: Math.ceil(width / 4) }, (_, i) => {
		const lift = Math.round(
			(Math.sin(i / 5.3 + seed) + Math.sin(i / 2.9 + seed * 2) * 0.45 + 1.4) *
				height *
				0.35,
		)
		return `M${i * 4} ${base - lift * 2}h4V${base}h-4z`
	}).join('')
}

const grassPath = (x: number, y: number, w: number) =>
	`M${x} ${y}h${w}v3h-${w}z` +
	Array.from({ length: Math.floor(w / 6) }, (_, i) =>
		i % 3 === 1
			? `M${x + i * 6} ${y + 3}h3v2h-3z`
			: `M${x + i * 6 + 1} ${y + 3}h3v1h-3z`,
	).join('')

function Ground(props: {
	x: number
	y: number
	w: number
	h: number
	label?: string
}) {
	const { x, y, w, h } = props
	return (
		<g>
			<rect x={x} y={y} width={w} height={h} fill="oklch(.3 .054 313)" />
			<path d={`M${x} ${y + 2}h${w}v3h-${w}z`} fill="oklch(.23 .045 293)" />
			{h > 16 ? (
				<path
					d={Array.from({ length: Math.floor(w / 7) }, (_, i) => {
						const left = x + i * 7
						return `M${left} ${y + 14 + (i % 3)}h4v1h-4zM${left + 3} ${y + 20 - (i % 2)}h2v2h-2z`
					}).join('')}
					fill="oklch(.39 .063 304)"
				/>
			) : null}
			<path
				d={`M${x + 5} ${y + h - 3}h4v1h-4zM${x + w - 9} ${y + 7}h3v1h-3zM${x + w - 12} ${y + h - 2}h5v1h-5z`}
				fill="oklch(.43 .067 312)"
			/>
			<path d={grassPath(x, y, w)} className="grass" />
			<rect x={x} y={y} width={w} height="1" className="blade" />
			{props.label ? (
				<text x={x + w / 2} y={y + 10.4} className="label">
					{props.label}
				</text>
			) : null}
		</g>
	)
}

const letters = [
	[86, 41, '1.65s'],
	[98, 33, '1.78s'],
	[162, 34, '2.56s'],
	[176, 42, '2.67s'],
] as const

/** The hero level: every platform is a chore between you and launch. */
function Level() {
	const [take, setTake] = useState(0)
	return (
		// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard
		<div css={levelScrollCss} tabIndex={0} role="group" aria-label="Level map">
			<svg
				key={take}
				viewBox="0 0 288 116"
				role="img"
				aria-label="A pixel-art level. A snail with a postbox for a shell crosses platforms named Friday’s build, 41 playtest notes and Store page in 5 languages, passes a beetle sitting on a crash log, and reaches a small post office marked Launch week."
				css={levelCss}
			>
				<image
					href={publicAsset('/images/for/game-developers.webp')}
					width="288"
					height="116"
				/>
				<g css={glimmerCss}>
					<path
						d="M69 14h3v1h-3zM70 13h1v3h-1zM182 22h3v1h-3zM183 21h1v3h-1zM231 12h3v1h-3zM232 11h1v3h-1z"
						fill={ink.w}
					/>
				</g>
				<path
					d="M14 84h1v8h-1zM17 80h1v12h-1zM16 76h3v5h-3zM11 87h1v5h-1zM180 83h1v9h-1zM179 79h3v5h-3zM184 86h1v6h-1z"
					className="reed"
				/>
				<Ground x={0} y={92} w={70} h={24} label="Your game" />
				<Ground x={104} y={92} w={86} h={24} label="Crash in the drain room" />
				<Ground x={222} y={92} w={66} h={24} label="Launch week" />
				<Ground x={34} y={64} w={52} h={14} label="Friday’s build" />
				<Ground x={94} y={49} w={62} h={14} label="41 playtest notes" />
				<Ground x={162} y={61} w={64} h={14} label="Store page, 5 languages" />
				<Pix art={beetle} x={141} y={80} />
				<Pix art={postOffice} x={252} y={61} />
				{letters.map(([x, y, delay]) => (
					<g key={x} css={letterCss} style={{ animationDelay: delay }}>
						<Pix art={letter} x={x} y={y} />
					</g>
				))}
				<g css={runnerCss}>
					<Pix art={snail} />
				</g>
			</svg>
			<div
				css={{
					position: 'absolute',
					right: spacing.lg,
					'& button': {
						background: 'rgb(8 14 22 / .74)',
						backdropFilter: 'blur(12px)',
						color: '#fff',
						borderColor: '#ffffff63',
						'&:hover': { background: '#26333f', color: '#fff' },
					},
					top: spacing.lg,
					'@media (max-width: 920px), (prefers-reduced-motion:reduce)': {
						display: 'none',
					},
				}}
			>
				<Button size="sm" variant="secondary" onClick={() => setTake(take + 1)}>
					Replay level
				</Button>
			</div>
		</div>
	)
}

/** The drain room as testers saw it. One character is one eight-pixel tile. */
const room = [
	'########################',
	'#......................#',
	'#......................#',
	'#......................#',
	'#..........####........#',
	'#..........#...........#',
	'####.......#.......#####',
	'#..........#...........#',
	'#..........#...........#',
	'#......#####...........#',
	'#..............====....#',
	'########....####..######',
	'########....####..######',
	'########################',
]
const tiles = room.flatMap((row, y) =>
	[...row].flatMap((tile, x) => (tile === '.' ? [] : [{ tile, x, y }])),
)
const stuck = {
	a: [
		[58, 9],
		[64, 8],
		[70, 10],
		[76, 8],
		[82, 9],
		[88, 8],
		[67, 15],
		[79, 14],
		[73, 17],
	],
	b: [
		[13, 60],
		[20, 64],
		[28, 58],
		[34, 65],
		[16, 71],
		[25, 72],
		[37, 74],
		[43, 63],
		[31, 80],
		[13, 81],
		[22, 82],
		[42, 82],
		[48, 74],
		[50, 82],
	],
	c: [
		[130, 86],
		[137, 90],
		[133, 95],
	],
} as const
const flags = [
	['A', 97, 10],
	['B', 40, 44],
	['C', 152, 90],
] as const

function DrainRoom() {
	return (
		<svg
			viewBox="0 0 192 112"
			role="img"
			aria-label="Map of the drain room with a mark where each tester got stuck: nine at A on the ceiling, fourteen at B near the lever, and three at C under the grate."
			css={roomCss}
		>
			<rect width="192" height="112" fill="oklch(0.33 0.045 235)" />
			<path
				d="M16 16h16v1H16zM120 24h20v1h-20zM48 56h12v1H48zM152 64h16v1h-16zM112 72h14v1h-14z"
				fill="oklch(0.42 0.045 235)"
			/>
			{tiles.map(({ tile, x, y }) =>
				tile === '#' ? (
					<g key={`${x}-${y}`} transform={`translate(${x * 8} ${y * 8})`}>
						<rect width="8" height="8" fill="oklch(0.55 0.05 220)" />
						<path d="M0 7h8v1H0zM7 0h1v8H7z" fill="oklch(0.43 0.05 230)" />
						<path d="M0 0h7v1H0z" fill="oklch(0.67 0.05 210)" />
					</g>
				) : (
					<path
						key={`${x}-${y}`}
						transform={`translate(${x * 8} ${y * 8})`}
						d="M0 0h8v2H0zM1 2h1v3H1zM5 2h1v3H5z"
						fill="oklch(0.78 0.05 210)"
					/>
				),
			)}
			<path d="M64 92h32v12H64z" fill="oklch(0.62 0.1 200)" />
			<path d="M128 94h16v10h-16z" fill="oklch(0.62 0.1 200)" />
			<path d="M66 92h8v1h-8zM82 94h7v1h-7z" fill="oklch(0.85 0.07 200)" />
			{/* Bounce pad, and the lever nobody notices. */}
			<path d="M72 67h14v2H72z" fill={ink.g} />
			<path d="M74 69h2v3h-2zM82 69h2v3h-2z" fill={ink.k} />
			<path d="M97 42h2v6h-2zM99 39h2v3h-2z" fill={ink.y} />
			<rect x="97" y="46" width="6" height="2" fill={ink.t} />
			{Object.entries(stuck).flatMap(([group, spots]) =>
				spots.map(([x, y]) => (
					<path
						key={`${group}-${x}-${y}`}
						transform={`translate(${x} ${y})`}
						d="M0 0h1v1h1v1h1v-1h1v-1h1v1h-1v1h-1v1h1v1h1v1h-1v-1h-1v-1h-1v1h-1v1h-1v-1h1v-1h1v-1h-1v-1h-1z"
						fill={ink.o}
					/>
				)),
			)}
			{flags.map(([name, x, y]) => (
				<g key={name} transform={`translate(${x} ${y})`}>
					<rect width="12" height="12" fill={ink.w} />
					<text x="6" y="9.2" css={flagTextCss}>
						{name}
					</text>
				</g>
			))}
			<g transform="translate(10 30)">
				<Pix art={snail} />
			</g>
		</svg>
	)
}

const findings = [
	{
		flag: 'A',
		title: 'The snail sticks to the ceiling',
		quotes: '“softlock??” “he lives up there now” “snail on roof lol”',
		body: 'Nine people, one bug. Hold left while leaving the bounce pad above 120 fps. The steps are written up, with the clip that shows it best.',
	},
	{
		flag: 'B',
		title: 'Nobody sees the lever',
		quotes: '“is the demo over?” “great game, short though”',
		body: 'Fourteen testers stopped here and nothing was broken. It goes on your design list, so it doesn’t get buried under bugs.',
	},
	{
		flag: 'C',
		title: 'The parcel falls through the grate',
		quotes: '“lost my package :(”',
		body: 'You fixed this in build 214. The three who hit it get a reply saying so, and an invitation to try again.',
	},
] as const

const builds = [
	{ id: '209', note: 'Marsh music added', ok: true },
	{ id: '210', note: 'New bounce pads', ok: true },
	{ id: '211', note: 'Testers stay on this one', ok: true },
	{ id: '212', note: 'Linux export fails here', ok: false },
	{ id: '213', note: 'New music, same failure', ok: false },
	{ id: '214', note: 'Fixed and exported', ok: true },
] as const

const languages = [
	{
		code: 'en',
		name: 'English',
		title: ['Slow', 'Post'],
		note: 'The small capsule drops the snail so the logo can fill the frame. At 120 pixels wide, nobody can see a snail.',
	},
	{
		code: 'de',
		name: 'Deutsch',
		title: ['Schnecken', 'post'],
		note: '“Paket abgeben” ran out of the deliver button. Your translator gets a screenshot and a limit of ten letters.',
	},
	{
		code: 'fr',
		name: 'Français',
		title: ['Poste', 'Escargot'],
		note: 'French puts a space before “?” and “!”. Two dialogue boxes wrapped because of it, and both are flagged.',
	},
	{
		code: 'ja',
		name: '日本語',
		title: ['かたつむり', '郵便'],
		note: 'Your pixel font has no 郵. You hear about it now, before a tester sends a photo of an empty square.',
	},
	{
		code: 'pt-BR',
		name: 'Português',
		title: ['Correio', 'Caracol'],
		note: 'Your Brazilian translator chose “caracol” over “lesma”. The glossary remembers, all the way through chapter six.',
	},
] as const
type Language = (typeof languages)[number]

const capsules = [
	{ name: 'Main', px: '1232 × 706', w: 154, h: 88 },
	{ name: 'Vertical', px: '748 × 896', w: 75, h: 90 },
	{ name: 'Header', px: '920 × 430', w: 115, h: 54 },
	{ name: 'Small', px: '462 × 174', w: 77, h: 29 },
] as const

function Capsule(props: {
	capsule: (typeof capsules)[number]
	language: Language
}) {
	const { capsule, language } = props
	const { w, h } = capsule
	const small = capsule.name === 'Small'
	const tall = capsule.name === 'Vertical'
	const lines = small
		? [
				language.title.join(
					language.code === 'ja' || language.code === 'de' ? '' : ' ',
				),
			]
		: language.title
	const em = language.code === 'ja' ? 1.02 : 0.6
	const longest = Math.max(...lines.map((line) => line.length))
	const room = small ? w - 8 : tall ? w - 10 : w * 0.56
	const size = Math.min(
		room / (longest * em),
		h * (small ? 0.62 : tall ? 0.17 : 0.3),
	)
	const top = small ? h / 2 + size * 0.35 : tall ? h * 0.17 : h * 0.3
	const scale = tall ? 2 : capsule.name === 'Main' ? 2 : 1
	const ground = h - (small ? 0 : Math.round(h * 0.14))
	return (
		<figure css={capsuleCss} style={{ flexGrow: w / h }}>
			<svg
				viewBox={`0 0 ${w} ${h}`}
				role="img"
				aria-label={`${capsule.name} capsule titled ${language.title.join(' ')}`}
			>
				<rect width={w} height={h} fill="oklch(0.43 0.09 250)" />
				<rect
					y={Math.round(h * 0.45)}
					width={w}
					height={h}
					fill="oklch(0.52 0.1 245)"
				/>
				{small ? null : (
					<>
						{tall ? null : (
							<path
								d={disc(
									w - Math.round(h * 0.24),
									Math.round(h * 0.26),
									Math.round(h * 0.13),
								)}
								fill="oklch(0.93 0.08 95)"
							/>
						)}
						<path d={hills(w, h, 14, 2)} fill="oklch(0.4 0.08 215)" />
						<rect y={ground} width={w} height={h} fill={ink.u} />
						<path d={grassPath(0, ground, w)} fill={ink.g} />
						<g
							transform={`translate(${tall ? Math.round((w - 26 * scale) / 2) : w - 26 * scale - 5} ${ground - 18 * scale}) scale(${scale})`}
						>
							<Pix art={snail} />
						</g>
					</>
				)}
				<text
					lang={language.code}
					css={capsuleTextCss}
					style={{
						fontSize: `${size.toFixed(2)}px`,
						strokeWidth: size * 0.16,
						textAnchor: small || tall ? 'middle' : 'start',
					}}
				>
					{lines.map((line, i) => (
						<tspan
							key={line}
							x={small || tall ? w / 2 : 6}
							y={(top + (i + (small ? 0 : 0.35)) * size * 0.98).toFixed(2)}
						>
							{line}
						</tspan>
					))}
				</text>
			</svg>
			<figcaption>
				{capsule.name}, {capsule.px}
			</figcaption>
		</figure>
	)
}

const patch = [
	{
		from: 'Steam review, 0.6 hours played',
		said: '“Can’t rebind jump. I’m left-handed. Refunding.”',
		note: 'Every action can be rebound, jump included.',
	},
	{
		from: 'Three forum threads, same afternoon',
		said: '“Played on the train, got home, my save is from Tuesday.”',
		note: 'Fixed offline Steam Deck saves being replaced by an older cloud save.',
	},
	{
		from: 'Steam review, Simplified Chinese',
		said: '“第三章的翻译很奇怪”',
		note: 'Rewrote 14 strange lines in the Simplified Chinese version of chapter three.',
	},
	{
		from: 'Clip in #speedrunning',
		said: '“you can skip the ENTIRE marsh with one parcel”',
		note: 'We know about the parcel skip in the marsh. It stays.',
	},
] as const

export function Page() {
	const [code, setCode] = useState<Language['code']>('en')
	const language =
		languages.find((entry) => entry.code === code) ?? languages[0]
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="game-developers"
				layout="panorama"
				action="Build a playtest map"
				lead="“Put every Discord clip on the map where it happened.” Your AI agent can build that with Kody. Next playtest, ask it to hide anything fixed in Friday’s build."
				visual={<Level />}
			/>

			<ForSection
				tone="panel"
				title="One snail stuck to the ceiling"
				lead="Say your game is Slow Post, about a snail who delivers the mail. Testers tell you how it felt, and you need the room, the build and the steps. Your software sorts the channel as messages land and draws you the map."
			>
				<div css={roomLayoutCss}>
					<DrainRoom />
					<ul css={findingsCss}>
						{findings.map((finding) => (
							<li key={finding.flag}>
								<b aria-hidden="true">{finding.flag}</b>
								<div>
									<h3>{finding.title}</h3>
									<p css={quotesCss}>{finding.quotes}</p>
									<p>{finding.body}</p>
								</div>
							</li>
						))}
					</ul>
					<p css={asideCss}>
						The other fifteen were typos, kind words and one very long message
						about snail anatomy. Those are filed too. You’ll want the kind words
						in launch week.
					</p>
				</div>
			</ForSection>

			<section css={underCss}>
				<svg aria-hidden="true" css={turfCss} shapeRendering="crispEdges">
					<pattern
						id="slow-post-turf"
						width="72"
						height="24"
						patternUnits="userSpaceOnUse"
					>
						<path
							d="M0 0h72v12H0zM4 12h12v4H4zM24 12h12v8H24zM44 12h12v4H44zM60 12h8v4h-8z"
							fill="oklch(0.6 0.14 145)"
						/>
						<path d="M0 0h72v4H0z" fill="oklch(0.76 0.15 138)" />
					</pattern>
					<rect width="100%" height="24" fill="url(#slow-post-turf)" />
				</svg>
				<div css={[wrapCss, underInnerCss]}>
					<div css={underHeadCss}>
						<h2>Friday, 5:40 p.m. The export fails.</h2>
						<p>
							It runs fine on your machine. Forty people were promised a build
							tonight, and the log is 2,300 lines long.
						</p>
					</div>
					<ol css={buildsCss}>
						{builds.map((build) => (
							<li key={build.id}>
								<svg
									viewBox="0 0 16 16"
									aria-hidden="true"
									shapeRendering="crispEdges"
								>
									<Pix art={build.ok ? goodBlock : badBlock} />
								</svg>
								<div>
									<h3>Build {build.id}</h3>
									<p>{build.note}</p>
								</div>
							</li>
						))}
					</ol>
					<div css={diagnosisCss}>
						<div>
							<h3>What your agent’s build watcher found</h3>
							<p css={diffCss}>
								<span>art/drain_tiles.png</span>
								<span>art/Drain_Tiles.png</span>
							</p>
						</div>
						<div css={diagnosisCopyCss}>
							<p>
								Someone renamed a file in 212 and only changed the capitals.
								Windows shrugs at that. Linux can’t find the art, so the export
								dies.
							</p>
							<p>
								The rename is put right, 214 is exported and uploaded, and your
								testers never left 211 in the meantime. The beta branch moves
								when you say so. So does anything players can see.
							</p>
						</div>
					</div>
				</div>
			</section>

			<ForSection
				title="Four capsules, five languages, and the title won’t fit"
				lead="Change the logo once and there are twenty images to export before you touch the dialogue. Pick a language and watch the set redraw."
			>
				<div css={storeCss}>
					<div css={capsulesCss}>
						{[capsules.slice(0, 2), capsules.slice(2)].map((row) => (
							<div key={row[0]?.name} css={capsuleRowCss}>
								{row.map((capsule) => (
									<Capsule
										key={capsule.name}
										capsule={capsule}
										language={language}
									/>
								))}
							</div>
						))}
					</div>
					<ul css={languagesCss}>
						{languages.map((entry) => (
							<li key={entry.code}>
								<Button
									size="sm"
									variant={entry.code === code ? 'primary' : 'secondary'}
									aria-pressed={entry.code === code}
									onClick={() => setCode(entry.code)}
								>
									<span lang={entry.code}>{entry.name}</span>
								</Button>
								<p>{entry.note}</p>
							</li>
						))}
					</ul>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Launch week, read for you and turned into patch 1.0.3"
				lead="Reviews, forum threads and Discord clips all describe the same handful of problems. You get one list in the morning, with the patch notes already drafted beside it."
			>
				<div>
					<div css={patchHeadCss} aria-hidden="true">
						<span>What players said</span>
						<span>What the notes say</span>
					</div>
					<ul css={patchCss}>
						{patch.map((line) => (
							<li key={line.note}>
								<div>
									<p css={quotesCss}>{line.said}</p>
									<p css={fromCss}>{line.from}</p>
								</div>
								<h3>{line.note}</h3>
							</li>
						))}
					</ul>
				</div>
				<div css={launchCss}>
					<svg
						viewBox="0 0 64 32"
						aria-hidden="true"
						shapeRendering="crispEdges"
					>
						<Pix art={postOffice} x={30} y={1} />
						<Pix art={snail} x={2} y={14} />
					</svg>
					<p>
						When the patch goes live, there’s a reply waiting for the
						left-handed player, in your voice, saying jump can move now. Read
						it, change a word, post it. Then go and look at the snail for a
						while.
					</p>
				</div>
			</ForSection>

			<ForSection
				title="A two-person studio shouldn’t need four dashboards"
				lead="Each of these does a real job. Each also wants its own login, its own seats and its own idea of how a game gets made. Yours can know what the drain room is."
			>
				<ForLedger
					rows={[
						{
							name: 'Codecks',
							price: 'Plus: €6 per user / month, billed yearly',
							job: 'Task cards for game teams, with player reports from Discord',
							instead:
								'A board sorted by room, chapter and build, filled in from the channel your testers already post in.',
						},
						{
							name: 'BugSplat',
							price: 'Starter: $24/mo, $290 billed yearly, 5 user logins',
							job: 'Collecting and grouping crash reports',
							instead:
								'Crashes grouped by cause, matched to the commit that started them and to the testers who hit them.',
						},
						{
							name: 'Gridly',
							price:
								'TMS Basic: from €50/month, 1 seat included, additional seats €29/month',
							job: 'Managing game text and translations',
							instead:
								'Your string sheet, with a screenshot of every line in the game and a warning when one won’t fit.',
						},
						{
							name: 'IMPRESS Coverage Bot',
							price: 'From $24/mo',
							job: 'Finding streams, videos and articles about your game',
							instead:
								'A Discord ping when somebody goes live with your game, and a note when three streamers quit in the same room.',
						},
					]}
					keep={[
						'Unity',
						'Unreal',
						'Godot',
						'Steam',
						'itch.io',
						'Discord',
						'GitHub',
					]}
					keepNote="Your engine, your repo, your store pages and your community stay exactly where they are. So does your translator, who finally gets context with the strings."
					sources={[
						{ label: 'Codecks', href: 'https://www.codecks.io/pricing/' },
						{ label: 'BugSplat', href: 'https://www.bugsplat.com/pricing/' },
						{ label: 'Gridly', href: 'https://www.gridly.com/pricing/' },
						{ label: 'IMPRESS', href: 'https://impress.games/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="game-developers"
				title="Start with one playtest channel"
				growth="Ask your agent to follow each fix through the next build. It can draft patch notes and put the right clip back in front of the tester on Discord."
				prompt="Make a bug map from the last two weeks of #playtest. Group duplicate reports by room and build. Link the clips and keep “I got lost” separate from bugs."
				requirements="Ask for the Discord server, channel, reporting window, build list and room map. Capture build, room, platform, observed behavior, steps and a link to the original clip with timestamp. Keep reports with missing context visible. Group only matching symptoms, preserving every source."
				testCase="Try two clips of one bug, a different bug in the same room and a navigation complaint. Show two bugs and one design note. A newer build alone is not evidence that a bug is fixed."
			/>
		</ForPage>
	)
}

const levelScrollCss: CSSObject = {
	overflowX: 'auto',
	position: 'relative',
	// On phones the level runs off the right edge and scrolls sideways.
	'@media (max-width: 860px)': {
		scrollbarWidth: 'none',
	},
}
const levelCss: CSSObject = {
	display: 'block',
	width: '100%',
	minWidth: '920px',
	height: 'auto',
	shapeRendering: 'crispEdges',
	background: 'oklch(.3 .11 265)',
	'& .reed': { fill: 'light-dark(oklch(0.45 0.09 150), oklch(0.5 0.08 160))' },
	'& .grass': { fill: 'oklch(.5 .092 186)' },
	'& .blade': {
		fill: 'oklch(.8 .115 160)',
	},
	'& .label': {
		fill: 'oklch(0.97 0.02 90)',
		fontFamily: typography.fontFamily,
		fontSize: '5px',
		fontWeight: 650,
		textAnchor: 'middle',
	},
}
// Ground, build, notes, store page, launch. Hops rise fast and land flat.
const run = keyframes({
	'0%, 6%': { transform: 'translate(4px, 74px)' },
	'14%': { transform: 'translate(26px, 36px)' },
	'20%, 28%': { transform: 'translate(46px, 46px)' },
	'36%': { transform: 'translate(84px, 18px)' },
	'42%, 50%': { transform: 'translate(114px, 31px)' },
	'58%': { transform: 'translate(152px, 20px)' },
	'64%, 74%': { transform: 'translate(190px, 43px)' },
	'84%': { transform: 'translate(227px, 32px)' },
	'92%': { transform: 'translate(227px, 74px)' },
})
// The mail pops up in pairs as the snail clears each gap.
const pickup = keyframes({
	'45%': { transform: 'translateY(-9px)' },
	'75%': { transform: 'translateY(-7px)' },
})
const letterCss: CSSObject = {
	'@media (min-width: 861px)': {
		animation: `${pickup} .5s steps(4) backwards`,
	},
}
const glimmer = keyframes({
	'0%, 100%': { opacity: 0.2 },
	'45%': { opacity: 1 },
})
const glimmerCss: CSSObject = {
	opacity: 0.2,
	animation: `${glimmer} 2.1s steps(5) 2`,
}
const runnerCss: CSSObject = {
	transform: 'translate(227px, 74px)',
	animation: `${run} 3.8s .4s linear backwards`,
	'@media (max-width: 860px)': {
		transform: 'translate(46px, 46px)',
		animation: 'none',
	},
}

const roomLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
	gap: `${spacing.lg} clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	gridTemplateRows: 'auto 1fr',
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const roomCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	shapeRendering: 'crispEdges',
}
const flagTextCss: CSSObject = {
	fill: 'oklch(0.25 0.04 280)',
	fontFamily: typography.fontFamily,
	fontSize: '9px',
	fontWeight: 750,
	textAnchor: 'middle',
}
const findingsCss: CSSObject = {
	gridRow: 'span 2',
	display: 'grid',
	gap: spacing.xl,
	'& li': {
		display: 'grid',
		gridTemplateColumns: '2rem minmax(0, 1fr)',
		gap: spacing.md,
	},
	'& li > div': { display: 'grid', gap: spacing.xs },
	'& b': {
		display: 'grid',
		placeItems: 'center',
		width: '2rem',
		height: '2rem',
		background: 'oklch(0.33 0.045 235)',
		color: 'oklch(0.97 0.012 90)',
	},
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.3 },
}
const quotesCss: CSSObject = { color: 'var(--for-accent)', fontWeight: 550 }
const asideCss: CSSObject = { maxWidth: '40rem', color: colors.textMuted }

const soilText = 'oklch(0.96 0.015 80)'
const soilMuted = 'oklch(0.84 0.03 75)'
const underCss: CSSObject = {
	background: 'oklch(0.27 0.035 50)',
	color: soilText,
}
const turfCss: CSSObject = { display: 'block', width: '100%', height: 24 }
const underInnerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	paddingBlock: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 2))`,
}
const underHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)',
	gap: `${spacing.md} ${spacing['2xl']}`,
	alignItems: 'end',
	'& h2': {
		fontSize: 'clamp(2rem, 4.6vw, 3.6rem)',
		fontWeight: 700,
		lineHeight: 1.04,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.12rem', color: soilMuted },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const buildsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
	gap: spacing.lg,
	'& li': { display: 'grid', alignContent: 'start', gap: spacing.md },
	'& svg': { display: 'block', width: '100%', maxWidth: 128 },
	'& h3': { fontSize: '1.1rem', fontWeight: 650 },
	'& p': { fontSize: '.95rem', lineHeight: 1.4, color: soilMuted },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.md,
		'& li': {
			gridTemplateColumns: '64px minmax(0, 1fr)',
			alignItems: 'center',
		},
	},
}
const diagnosisCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	'& h3': { fontSize: '1.2rem', fontWeight: 650 },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const diffCss: CSSObject = {
	display: 'grid',
	marginTop: spacing.md,
	fontFamily: typography.fontFamilyMono,
	fontSize: '1rem',
	'& span:first-of-type::before': { content: '"was  "', whiteSpace: 'pre' },
	'& span:last-of-type::before': { content: '"now  "', whiteSpace: 'pre' },
	'& span:last-of-type': { color: 'oklch(0.84 0.15 82)' },
}
const diagnosisCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	fontSize: '1.08rem',
}

const storeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	alignItems: 'start',
	'@media (max-width: 940px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const capsulesCss: CSSObject = { display: 'grid', gap: spacing.lg }
const capsuleRowCss: CSSObject = {
	display: 'flex',
	alignItems: 'end',
	gap: spacing.md,
}
const capsuleCss: CSSObject = {
	flexBasis: 0,
	minWidth: 0,
	'& svg': {
		display: 'block',
		width: '100%',
		height: 'auto',
		shapeRendering: 'crispEdges',
	},
	'& figcaption': {
		marginTop: spacing.xs,
		fontSize: '.85rem',
		lineHeight: 1.4,
		color: colors.textMuted,
	},
}
const capsuleTextCss: CSSObject = {
	fill: 'oklch(0.97 0.03 95)',
	stroke: 'oklch(0.25 0.06 265)',
	paintOrder: 'stroke',
	strokeLinejoin: 'round',
	fontFamily: 'var(--font-display)',
	fontWeight: 800,
	letterSpacing: '-0.02em',
}
const languagesCss: CSSObject = {
	display: 'grid',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '7rem minmax(0, 1fr)',
		alignItems: 'start',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
	},
	'& li:first-of-type': { paddingTop: 0 },
	'& li:last-of-type': { borderBottom: 0 },
	'& p': { fontSize: '.98rem', lineHeight: 1.5 },
}

const patchColumns: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)',
	gap: `${spacing.sm} ${spacing['2xl']}`,
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const patchHeadCss: CSSObject = {
	...patchColumns,
	paddingBottom: spacing.sm,
	color: colors.textMuted,
	'@media (max-width: 760px)': { display: 'none' },
}
const patchCss: CSSObject = {
	'& li': {
		...patchColumns,
		alignItems: 'baseline',
		paddingBlock: spacing.lg,
		borderTop: '1px solid var(--for-line)',
	},
	'& h3': {
		fontSize: 'clamp(1.25rem, 2.2vw, 1.6rem)',
		fontWeight: 650,
		lineHeight: 1.25,
	},
}
const fromCss: CSSObject = { fontSize: '.92rem', color: colors.textMuted }
const launchCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 20rem) minmax(0, 1fr)',
	gap: spacing['2xl'],
	alignItems: 'end',
	'& svg': { display: 'block', width: '100%', height: 'auto' },
	'& p': { fontSize: '1.15rem', maxWidth: '34rem' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.lg,
	},
}
