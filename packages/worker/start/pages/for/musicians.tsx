/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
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
	accent: ['oklch(0.43 0.17 268)', 'oklch(0.85 0.15 88)'],
	paper: ['oklch(0.98 0.006 260)', 'oklch(0.19 0.028 272)'],
	panel: ['oklch(0.925 0.085 92)', 'oklch(0.255 0.042 272)'],
}

/** Three screen-print inks and the stock they land on. Same in both themes. */
const ink = {
	night: 'oklch(0.25 0.07 272)',
	gold: 'oklch(0.84 0.16 86)',
	pink: 'oklch(0.64 0.22 14)',
	bone: 'oklch(0.96 0.03 95)',
}

const dates = [
	['Thu 1', 'Thunder Bay', true],
	['Fri 2', 'Duluth', true],
	['Sat 3', 'Eau Claire', false],
	['Sun 4', 'Madison', false],
] as const

const geese = [
	[352, 362, 1],
	[262, 344, 0.8],
	[276, 410, 0.74],
	[176, 330, 0.62],
	[200, 446, 0.58],
] as const

const pines = [
	[22, 96],
	[66, 70],
	[104, 84],
	[146, 52],
	[446, 48],
	[486, 80],
	[532, 66],
	[574, 100],
] as const

/** A tour poster: the highway is a guitar neck, the sun is a record. */
function TourPoster() {
	return (
		<svg
			viewBox="0 0 600 900"
			role="img"
			aria-label="Screen-printed tour poster for a made-up band called Heavy Geese. Geese cross a record-shaped sun while a van drives up a highway shaped like a guitar neck. Thunder Bay and Duluth are stamped paid; Eau Claire and Madison are still to come."
			css={posterCss}
		>
			<rect width="600" height="900" fill={ink.gold} />
			<circle cx="300" cy="420" r="196" fill={ink.pink} />
			{[178, 163, 148, 133, 118, 103].map((r) => (
				<circle
					key={r}
					cx="300"
					cy="420"
					r={r}
					fill="none"
					stroke={ink.night}
					strokeOpacity=".5"
					strokeWidth="2"
				/>
			))}
			<text x="26" y="150" textLength="548" lengthAdjust="spacingAndGlyphs">
				HEAVY
			</text>
			<text x="26" y="284" textLength="548" lengthAdjust="spacingAndGlyphs">
				GEESE
			</text>
			{geese.map(([x, y, scale]) => (
				<g
					key={x}
					transform={`translate(${x} ${y}) scale(${scale})`}
					fill={ink.night}
				>
					<path d="M112 14 96 9C91 5 84 7 82 13 76 22 66 27 54 29 40 29 24 34 6 33L-6 39 8 43C28 52 54 50 68 41 80 34 88 25 94 18Z" />
					<path d="M64 33C60 14 44-8 14-22 18-8 22 0 24 6L16 5C22 14 26 24 36 36Z" />
					<path d="M70 33C78 16 78-4 66-26 60-14 54-4 52 6Z" />
				</g>
			))}
			<path
				d="M0 498C70 476 130 486 200 504 260 512 340 512 400 502 470 482 530 478 600 496V730H0Z"
				fill={ink.night}
			/>
			{pines.map(([x, h]) => (
				<path
					key={x}
					transform={`translate(${x} 512)`}
					d={`M0 ${-h}L${h * 0.2} ${-h * 0.62}H${h * 0.1}L${h * 0.28} ${-h * 0.3}H${h * 0.14}L${h * 0.36} 0H${-h * 0.36}L${-h * 0.14} ${-h * 0.3}H${-h * 0.28}L${-h * 0.1} ${-h * 0.62}H${-h * 0.2}Z`}
					fill={ink.night}
				/>
			))}
			<path d="M284 506H316L560 730H40Z" fill={ink.pink} />
			{[512, 522, 537, 559, 592, 644, 716].map((y, i) => {
				const half = 16 + ((y - 506) / 224) * 244
				return (
					<path
						key={y}
						d={`M${300 - half} ${y}H${300 + half}`}
						stroke={ink.gold}
						strokeWidth={1.5 + i * 1.1}
					/>
				)
			})}

			<ellipse cx="214" cy="680" rx="25" ry="12" fill={ink.bone} />
			<ellipse cx="386" cy="680" rx="25" ry="12" fill={ink.bone} />
			{[-1, -0.6, -0.2, 0.2, 0.6, 1].map((lane, i) => (
				<path
					key={lane}
					d={`M${300 + lane * 13} 506L${300 + lane * 222} 730`}
					stroke={ink.bone}
					strokeWidth={4.6 - i * 0.6}
				/>
			))}
			{/* The van, from behind, with the gear on the roof. */}
			<g transform="translate(300 545) scale(.8)">
				<ellipse cx="0" cy="98" rx="66" ry="9" fill={ink.night} />
				<path d="M-46 82h20v18h-20zM26 82h20v18H26z" fill={ink.night} />
				<path d="M-42-22h40v22h-40z" fill={ink.gold} />
				<path d="M-42-11h40M-22-22v22" stroke={ink.night} strokeWidth="3" />
				<circle
					cx="22"
					cy="-16"
					r="17"
					fill={ink.bone}
					stroke={ink.night}
					strokeWidth="5"
				/>
				<path
					d="M-42 0H42C50 0 54 6 55 16L58 86H-58L-55 16C-54 6-50 0-42 0Z"
					fill={ink.bone}
					stroke={ink.night}
					strokeWidth="5"
				/>
				<path d="M-42 13h38v26h-41zM4 13h38l3 26H4z" fill={ink.night} />
				<path d="M0 2V84" stroke={ink.night} strokeWidth="4" />
				<path d="M-53 50h11v20h-12zM42 50h11l1 20H42z" fill={ink.pink} />
				<path d="M-22 58h44v16h-44z" fill={ink.gold} />
				<path d="M-62 80H62v9H-62z" fill={ink.night} />
			</g>
			<rect y="726" width="600" height="174" fill={ink.night} />
			{dates.map(([day, town, paid], i) => (
				<g key={town} transform={`translate(0 ${764 + i * 36})`}>
					<text x="28" className="date" fill={ink.gold}>
						{day}
					</text>
					<text x="122" className="date" fill={ink.bone}>
						{town}
					</text>
					{paid ? (
						<g transform={`rotate(${i ? -3 : 2} 512 -8)`}>
							<g
								css={stampCss}
								style={{ animationDelay: `${0.5 + i * 0.35}s` }}
							>
								<rect
									x="462"
									y="-26"
									width="104"
									height="32"
									rx="4"
									fill={ink.gold}
								/>
								<text
									x="514"
									y="-1"
									style={{ textAnchor: 'middle' }}
									className="paid"
								>
									Paid up
								</text>
							</g>
						</g>
					) : (
						<text
							x="566"
							style={{ textAnchor: 'end' }}
							className="date"
							fill={ink.bone}
						>
							{i === 2 ? 'Tomorrow' : 'Advanced'}
						</text>
					)}
				</g>
			))}
		</svg>
	)
}

const deal = { guarantee: 600, share: 0.8, ticket: 15, costs: 850, cap: 220 }
const dollars = (amount: number) =>
	`$${String(Math.round(amount)).replace(/\B(?=(\d{3})+$)/g, ',')}`
const plotX = (heads: number) => 66 + (heads / deal.cap) * 524
const plotY = (amount: number) => 312 - (amount / 2000) * 280
const shareAt = (heads: number) =>
	deal.share * Math.max(0, heads * deal.ticket - deal.costs)
const splitPoint = 107

/** A versus deal pays whichever is bigger. Drag the clicker to see which. */
function VersusDeal() {
	const [heads, setHeads] = useState(141)
	const gross = heads * deal.ticket
	const net = Math.max(0, gross - deal.costs)
	const share = shareAt(heads)
	const pay = Math.max(deal.guarantee, share)
	return (
		<div css={dealCss}>
			<div css={dealMathCss}>
				<p css={clickerCss} aria-hidden="true">
					{String(heads)
						.padStart(3, '0')
						.split('')
						.map((digit, i) => (
							<span key={i}>{digit}</span>
						))}
				</p>
				<label css={sliderCss}>
					Paid heads through the door
					<input
						type="range"
						min={0}
						max={deal.cap}
						value={heads}
						onChange={(event) => setHeads(Number(event.currentTarget.value))}
					/>
				</label>
				<dl css={sumCss}>
					<div>
						<dt>{heads} paid at $15</dt>
						<dd>{dollars(gross)}</dd>
					</div>
					<div>
						<dt>Show costs, capped in the memo</dt>
						<dd>−$850</dd>
					</div>
					<div>
						<dt>80% of what’s left ({dollars(net)})</dt>
						<dd>{dollars(share)}</dd>
					</div>
					<div className="pay">
						<dt>
							{share > deal.guarantee
								? 'The door wins. You’re owed'
								: 'Guarantee wins. You’re owed'}
						</dt>
						<dd>{dollars(pay)}</dd>
					</div>
				</dl>
			</div>
			<div css={dealSideCss}>
				<svg
					viewBox="0 0 620 366"
					role="img"
					aria-label="What a $600 guarantee versus 80 percent of net pays. It stays flat at $600 until 107 paid heads, then climbs."
					css={plotCss}
				>
					{[0, 1000, 2000].map((amount) => (
						<g key={amount}>
							<path d={`M66 ${plotY(amount)}H590`} className="rule" />
							<text x="56" y={plotY(amount) + 8} style={{ textAnchor: 'end' }}>
								{amount ? `$${amount / 1000}k` : '$0'}
							</text>
						</g>
					))}
					<path
						d={`M66 ${plotY(600)}H${plotX(splitPoint)}V312H66Z`}
						className="flat"
					/>
					<path
						d={`M${plotX(splitPoint)} ${plotY(600)}L590 ${plotY(shareAt(220))}V312H${plotX(splitPoint)}Z`}
						className="climb"
					/>
					<path
						d={`M66 ${plotY(600)}H${plotX(splitPoint)}L590 ${plotY(shareAt(220))}`}
						className="line"
					/>
					<text x="78" y={plotY(600) - 14}>
						Guarantee
					</text>
					<text x="470" y="84" style={{ textAnchor: 'end' }}>
						80% of net
					</text>
					<path d={`M${plotX(heads)} ${plotY(pay)}V312`} className="drop" />
					<circle cx={plotX(heads)} cy={plotY(pay)} r="11" className="dot" />
					<text x="66" y="350">
						0
					</text>
					<text x={plotX(splitPoint)} y="350" style={{ textAnchor: 'middle' }}>
						107 heads
					</text>
					<text x="590" y="350" style={{ textAnchor: 'end' }}>
						Sold out
					</text>
				</svg>
				<div css={catchCss}>
					<h3>Catch the extra $120</h3>
					<p>
						The bar’s sheet says $970 in costs, because somebody added
						“hospitality.” You send a photo. The text back says the deal memo
						caps costs at $850, so on 141 heads it’s $1,012 and the envelope
						with $916 in it is $96 short.
					</p>
				</div>
			</div>
		</div>
	)
}

const setlist = [
	['Honk If You’re Lonely', 'drop D'],
	['Cold Feet, Warm Engine', ''],
	['Sister Canada', 'capo 2'],
	['Big Pond', 'cut'],
	['Wrong Way North', 'back to standard'],
	['Pillow Fight', 'Birk counts in'],
] as const

const tape = [
	['4:30', 'Load in from the alley. Ring twice, the kitchen has the key.'],
	['5:45', 'Soundcheck. House kit, bring your own snare and cymbals.'],
	['9:40', 'You’re on for 50, not 55. Hard curfew at 10:30.'],
	['After', 'Van lives behind the laundromat. The street gets towed at 2.'],
] as const

const shirts = [
	['S', 10, 8],
	['M', 20, 14],
	['L', 20, 9],
	['XL', 12, 9],
	['2X', 6, 5],
] as const

const writers = [
	['Juno', 40, 'Words and the tune'],
	['Wes', 25, 'The riff'],
	['Odalys', 20, 'The bridge, in a parking lot'],
	['Birk', 15, 'The beat that became the hook'],
] as const

const release = [
	[
		'6 weeks',
		'All four writers text back yes to the splits. Nothing uploads until they do.',
	],
	[
		'5 weeks',
		'Masters, artwork and credits go to your distributor, spelled the same everywhere.',
	],
	[
		'3 weeks',
		'The pre-save page goes up on your own site, and the emails it collects are yours.',
	],
	[
		'1 week',
		'Duluth hears about it first, because Duluth bought the most shirts.',
	],
	['Friday', 'It’s out. The song gets registered with those same splits.'],
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="musicians"
				action="Bring your next show"
				lead="Your clicker says 141, the bar’s sheet says 129, and the van leaves at nine. Kody gives your agent what it needs to build the software your band runs on, so deals, day sheets, merch and splits get handled while you’re coiling cables."
				visual={<TourPoster />}
			/>

			<ForSection
				tone="panel"
				title="The bar’s math and your math"
				lead="$600 versus 80% of net sounded simple in the email. Now it’s 1 a.m., the bartender wants to leave, and you’re doing percentages on the back of a setlist. Slide the door count and see what the deal pays."
			>
				<VersusDeal />
			</ForSection>

			<section css={floorCss}>
				<div css={[wrapCss, floorGridCss]}>
					<div css={floorCopyCss}>
						<h2>Load-in’s in the alley, and the drummer already knows</h2>
						<p>
							The advance email came back with nine answers in one paragraph.
							Your software pulls out the ones that matter, asks the venue about
							the ones it skipped, and texts each person their part. If the
							curfew moves, it suggests which song to drop.
						</p>
					</div>
					<div css={setlistCss}>
						<h3>Eau Claire</h3>
						<ol>
							{setlist.map(([song, note]) => (
								<li key={song}>
									{note === 'cut' ? <s>{song}</s> : <span>{song}</span>}
									{note ? (
										<small>{note === 'cut' ? 'cut for curfew' : note}</small>
									) : null}
								</li>
							))}
						</ol>
					</div>
					<ul css={tapeListCss}>
						{tape.map(([time, note]) => (
							<li key={time}>
								<strong>{time}</strong>
								<span>{note}</span>
							</li>
						))}
					</ul>
				</div>
			</section>

			<section css={[wrapCss, merchCss]}>
				<div
					css={stacksCss}
					role="img"
					aria-label="Shirts left after Duluth, by size: 8 small, 14 medium, 9 large, 9 extra large, 5 double extra large"
				>
					{shirts.map(([size, packed, left]) => (
						<div key={size}>
							{Array.from({ length: packed }, (_, i) => (
								<span
									key={i}
									className={i < packed - left ? 'sold' : undefined}
								/>
							))}
							<b>{size}</b>
							<small>{left} left</small>
						</div>
					))}
				</div>
				<div css={merchCopyCss}>
					<h2>Count the shirts before you count the cash</h2>
					<p>
						Whoever’s on the merch table texts what’s in the tote after the last
						encore. Twenty-three shirts gone at $25 is $575. The house takes
						20%, so $115 stays in Duluth and $460 gets in the van.
					</p>
					<p>
						It also notices the larges. Eleven went tonight and nine are left,
						so a reorder is drafted to your printer with the Madison club’s
						address on it, waiting for you to say go.
					</p>
				</div>
			</section>

			<ForSection
				tone="panel"
				title="Ask who wrote the bridge while everyone remembers"
				lead="Nobody wants to bring up percentages at a good session. So the question shows up by text the next morning, to each writer separately, and the song waits until the answers add up to 100."
			>
				<div css={songCss}>
					<ul css={deskCss} aria-label="Songwriting splits for Wrong Way North">
						{writers.map(([name, share, part]) => (
							<li key={name}>
								<div
									css={faderCss}
									style={{ '--level': `${share * 2}%` } as CSSProperties}
									aria-hidden="true"
								>
									<i />
								</div>
								<strong>{share}%</strong>
								<b>{name}</b>
								<span>{part}</span>
							</li>
						))}
					</ul>
					<div css={releaseCss}>
						<h3>“Wrong Way North,” counted back from release day</h3>
						<dl>
							{release.map(([when, what]) => (
								<div key={when}>
									<dt>{when}</dt>
									<dd>{what}</dd>
								</div>
							))}
						</dl>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="What comes out of the gig money every month"
				lead="Setlists in one app, routing in another, pre-saves in a third. Yours can fit four people, a van and a drummer who only reads texts."
			>
				<ForLedger
					rows={[
						{
							name: 'Master Tour',
							price:
								'Professional: $64.99/month paid annually, single user license',
							job: 'Itineraries, day sheets, guest lists, crew travel',
							instead:
								'Day sheets written from the venue’s own emails and texted to whoever needs each line.',
						},
						{
							name: 'BandHelper',
							price: 'Pro: $8/month for 2 to 5 users',
							job: 'Setlists, gig calendar, stage plots, band finances',
							instead:
								'Setlists that know the curfew, the tunings and what you played here last time.',
						},
						{
							name: 'Feature.fm',
							price: 'Artist: $19/month',
							job: 'Pre-save pages, smart links, fan emails',
							instead:
								'Release pages on your own site, feeding a fan list you can sort by town.',
						},
						{
							name: 'DISCO',
							price: 'Artist: from $10.80/month billed annually, two seats',
							job: 'Sending tracks to supervisors, labels and press',
							instead:
								'Private listening links with the right mix, the lyrics and the splits already attached.',
						},
					]}
					keep={[
						'Your distributor',
						'Your PRO',
						'Bandcamp',
						'Square',
						'Google Calendar',
						'The band group text',
					]}
					keepNote="Songs still go out through your distributor, royalties still come through your PRO, and cards still run on the same reader. Kody carries the details between them so you type a song title once."
					sources={[
						{
							label: 'Master Tour',
							href: 'https://www.eventric.com/pricing-plans-tour-management-software/',
						},
						{
							label: 'BandHelper',
							href: 'https://www.bandhelper.com/main/pricing.html',
						},
						{ label: 'Feature.fm', href: 'https://www.feature.fm/pricing' },
						{ label: 'DISCO', href: 'https://www.disco.ac/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="musicians"
				title="Forward the deal memo before you load the van"
				prompt="I’m in a four-piece band and we book our own shows. Read the deal memo and advance email for our next gig in my Gmail. Make a day sheet with load-in, soundcheck, set time and curfew, and list anything the venue hasn’t answered. After the show I’ll text you the paid count and a photo of their settlement sheet. Tell me what we’re owed and point out any cost that isn’t in the memo."
			/>
		</ForPage>
	)
}

const stamp = keyframes({ from: { opacity: 0, scale: '1.7' } })
const stampCss: CSSObject = {
	transformBox: 'fill-box',
	transformOrigin: 'center',
	animation: `${stamp} .28s cubic-bezier(.3, 0, .2, 1) backwards`,
}
const posterCss: CSSObject = {
	display: 'block',
	width: '100%',
	maxWidth: '31rem',
	height: 'auto',
	marginInline: 'auto',
	rotate: '1.2deg',
	boxShadow: '0 2px 3px rgb(0 0 0 / .2), 0 26px 44px -24px rgb(0 0 0 / .55)',
	fontFamily: 'var(--font-display)',
	fontWeight: 800,
	fontSize: 178,
	fill: ink.night,
	'& .date': { fontSize: 26, fontWeight: 650 },
	'& .paid': { fontSize: 24, fontWeight: 750, fill: ink.night },
	'@media (max-width: 900px)': { rotate: 'none' },
}

const dealCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.35fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing.xl} * 2.5))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const dealMathCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
}
const dealSideCss: CSSObject = { display: 'grid', gap: spacing.xl }
const clickerCss: CSSObject = {
	display: 'flex',
	gap: spacing.xs,
	justifySelf: 'start',
	padding: spacing.sm,
	borderRadius: '.75rem',
	background: 'oklch(0.72 0.012 270)',
	'& span': {
		width: '3.6rem',
		paddingBlock: spacing.xs,
		textAlign: 'center',
		fontFamily: 'var(--font-display)',
		fontSize: '4rem',
		fontWeight: 700,
		lineHeight: 1.1,
		fontVariantNumeric: 'tabular-nums',
		// The seam where a tally wheel rolls over.
		background: `linear-gradient(transparent 49%, rgb(255 255 255 / .16) 49% 51%, transparent 51%), ${ink.night}`,
		color: ink.bone,
	},
}
const sliderCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	fontWeight: 600,
	'& input': {
		width: '100%',
		margin: 0,
		minHeight: '1.75rem',
		accentColor: 'var(--for-accent)',
		cursor: 'ew-resize',
	},
}
const sumCss: CSSObject = {
	fontVariantNumeric: 'tabular-nums',
	'& > div': {
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'baseline',
		gap: spacing.md,
		paddingBlock: spacing.sm,
		borderBottom: '1px solid var(--for-line)',
	},
	'& .pay': {
		borderBottom: 0,
		paddingTop: spacing.md,
		fontWeight: 650,
		'& dd': {
			fontFamily: 'var(--font-display)',
			fontSize: '2.6rem',
			lineHeight: 1,
			color: 'var(--for-accent)',
		},
	},
}
const plotCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& text': { fill: colors.text, fontSize: 23, fontWeight: 550 },
	'& .rule': { stroke: 'var(--for-line)', strokeWidth: 2 },
	'& .flat': { fill: ink.pink, opacity: 0.22 },
	'& .climb': { fill: ink.pink, opacity: 0.6 },
	'& .line': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 6,
		strokeLinejoin: 'round',
	},
	'& .drop': {
		stroke: colors.text,
		strokeWidth: 2.5,
		strokeDasharray: '3 6',
	},
	'& .dot': {
		fill: colors.text,
		stroke: 'var(--for-panel)',
		strokeWidth: 4,
	},
}
const catchCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	maxWidth: '36rem',
	'& h3': { fontSize: '1.35rem', fontWeight: 650 },
}

const floorCss: CSSObject = {
	background: `repeating-linear-gradient(90deg, transparent 0 116px, oklch(0.13 0.02 272) 116px 119px), oklch(0.22 0.022 272)`,
	color: ink.bone,
}
const floorGridCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
	gridTemplateRows: 'auto 1fr',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 6vw, calc(${spacing.xl} * 2.5))`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const bandTitle: CSSObject = {
	fontSize: 'clamp(2rem, 4vw, 3.1rem)',
	fontWeight: 700,
	lineHeight: 1.06,
	letterSpacing: '-0.03em',
}
const floorCopyCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	'& h2': bandTitle,
	'& p': {
		maxWidth: '36rem',
		fontSize: '1.12rem',
		color: 'oklch(0.86 0.02 95)',
	},
}
const setlistCss: CSSObject = {
	position: 'relative',
	gridRow: '1 / span 2',
	gridColumn: 2,
	alignSelf: 'center',
	padding: `calc(${spacing.xl} * 1.5) ${spacing.xl} ${spacing.xl}`,
	rotate: '2.5deg',
	background: ink.bone,
	color: ink.night,
	// Gaffer tape over the top corners.
	'&::before, &::after': {
		content: '""',
		position: 'absolute',
		top: '-.8rem',
		width: '6.5rem',
		height: '2rem',
		background: ink.pink,
	},
	'&::before': { left: '-2rem', rotate: '-24deg' },
	'&::after': { right: '-2rem', rotate: '20deg' },
	'& h3': { fontSize: '1.1rem', fontWeight: 600, marginBottom: spacing.md },
	'& ol': { display: 'grid', gap: spacing.md },
	'& li': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.45rem, 2.4vw, 1.9rem)',
		fontWeight: 750,
		lineHeight: 1.1,
		letterSpacing: '-0.02em',
	},
	'& s': { textDecorationThickness: '.16em', opacity: 0.62 },
	'& small': {
		display: 'block',
		marginTop: spacing.xs,
		fontSize: '.95rem',
		fontWeight: 600,
		letterSpacing: 0,
		color: 'oklch(0.5 0.19 14)',
	},
	'@media (max-width: 860px)': {
		gridRow: 'auto',
		gridColumn: 'auto',
		rotate: '1deg',
		padding: `calc(${spacing.xl} * 1.5) ${spacing.lg} ${spacing.xl}`,
		'&::before': { left: '-.75rem', rotate: '-14deg' },
		'&::after': { right: '-.75rem', rotate: '12deg' },
	},
}
const tapeListCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	justifyItems: 'start',
	'& li': {
		display: 'grid',
		gridTemplateColumns: '4rem minmax(0, 1fr)',
		alignItems: 'baseline',
		gap: spacing.md,
		width: 'min(100%, 36rem)',
		boxSizing: 'border-box',
		padding: `${spacing.sm} ${spacing.lg}`,
		background: ink.gold,
		color: ink.night,
		fontWeight: 550,
		lineHeight: 1.35,
		// Torn by hand, never cut.
		clipPath:
			'polygon(0 0, 100% 0, 99% 18%, 100% 34%, 98.8% 52%, 100% 70%, 99.2% 86%, 100% 100%, .8% 100%, 0 82%, 1.1% 64%, .2% 46%, 1% 28%)',
	},
	'& li:nth-of-type(1)': { rotate: '-1deg' },
	'& li:nth-of-type(2)': { rotate: '.6deg' },
	'& li:nth-of-type(4)': { rotate: '-.7deg' },
	'& strong': { fontFamily: 'var(--font-display)', fontSize: '1.35rem' },
}

const merchCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	alignItems: 'end',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing.xl} * 2.5))`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > :first-of-type': { order: 1 },
	},
}
const merchCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h2': bandTitle,
	'& p': { fontSize: '1.08rem', color: colors.textMuted },
}
const stacksCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
	gap: `clamp(${spacing.sm}, 1.6vw, ${spacing.lg})`,
	alignItems: 'end',
	'& > div': { display: 'grid', gap: 2, textAlign: 'center' },
	// Each bar is one folded shirt, fold side out.
	'& span': {
		height: 13,
		boxSizing: 'border-box',
		borderRadius: '7px 2px 2px 7px',
		background: `linear-gradient(transparent 45%, rgb(0 0 0 / .22) 45% 58%, transparent 58%), ${ink.pink}`,
	},
	'& > div:nth-of-type(even) span': {
		borderRadius: '2px 7px 7px 2px',
		background: `linear-gradient(transparent 45%, rgb(0 0 0 / .22) 45% 58%, transparent 58%), ${ink.gold}`,
	},
	'& > div span.sold': {
		background: 'none',
		border: `1px dashed color-mix(in oklab, ${colors.text} 42%, transparent)`,
	},
	'& b': {
		marginTop: spacing.sm,
		paddingTop: spacing.sm,
		borderTop: `4px solid ${colors.text}`,
		fontFamily: 'var(--font-display)',
		fontSize: '1.5rem',
		lineHeight: 1.1,
	},
	'& small': { fontSize: '.9rem', color: colors.textMuted },
}

const songCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing['2xl']} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const deskCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	borderRadius: '.5rem',
	background: ink.night,
	color: ink.bone,
	'& li': {
		display: 'grid',
		alignContent: 'start',
		justifyItems: 'center',
		gap: spacing.xs,
		padding: `${spacing.lg} ${spacing.sm}`,
		textAlign: 'center',
	},
	'& li + li': { borderLeft: '1px solid oklch(0.42 0.05 272)' },
	'& strong': {
		marginTop: spacing.md,
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.5rem, 3vw, 2.2rem)',
		lineHeight: 1.1,
		color: ink.gold,
	},
	// Console tape with the channel name in marker.
	'& b': {
		width: '100%',
		boxSizing: 'border-box',
		background: ink.bone,
		color: ink.night,
		rotate: '-1deg',
	},
	'& li > span': {
		marginTop: spacing.xs,
		fontSize: '.88rem',
		lineHeight: 1.35,
	},
}
const faderCss: CSSObject = {
	position: 'relative',
	width: '100%',
	maxWidth: '5.5rem',
	height: '15rem',
	background: `linear-gradient(oklch(0.12 0.03 272), oklch(0.12 0.03 272)) center / 6px 100% no-repeat, repeating-linear-gradient(oklch(0.55 0.04 272) 0 1px, transparent 1px 1.5rem) center / 60% 100% no-repeat`,
	'& i': {
		position: 'absolute',
		left: 'calc(50% - 1.3rem)',
		bottom: 'calc(var(--level) - var(--level) / 6)',
		width: '2.6rem',
		height: '2.5rem',
		borderRadius: 5,
		background: `linear-gradient(${ink.pink} 0 44%, ${ink.bone} 44% 56%, ${ink.pink} 56%)`,
		boxShadow: '0 5px 8px rgb(0 0 0 / .5)',
	},
}
const releaseCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '5rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
	},
	'& dt': { fontWeight: 700, color: 'var(--for-accent)' },
}
