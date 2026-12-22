/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { ReactNode } from 'react'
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
	accent: ['oklch(0.48 0.12 58)', 'oklch(0.83 0.14 72)'],
	paper: ['oklch(0.97 0.004 230)', 'oklch(0.2 0.008 250)'],
	panel: ['oklch(0.925 0.007 230)', 'oklch(0.25 0.01 250)'],
}

/** Edit-suite colors. The editor stays dark in both themes. */
const suite = {
	bench: 'oklch(0.155 0.009 250)',
	track: 'oklch(0.235 0.012 250)',
	clip: 'oklch(0.38 0.035 225)',
	wave: 'oklch(0.56 0.05 215)',
	text: 'oklch(0.94 0.005 230)',
	dim: 'oklch(0.75 0.015 230)',
	ink: 'oklch(0.21 0.02 250)',
	amber: 'oklch(0.82 0.15 72)',
	coral: 'oklch(0.72 0.17 32)',
	bone: 'oklch(0.94 0.012 90)',
	mint: 'oklch(0.85 0.09 175)',
}

/** One bar per sample, shaped like speech: phrases with gaps between them. */
function wavePath(samples: number, height: number, seed = 0) {
	const mid = height / 2
	return Array.from({ length: samples }, (_, i) => {
		const t = i + seed
		const phrase = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.083))
		const grain = Math.abs(Math.sin(t * 1.7) * 0.6 + Math.sin(t * 0.61) * 0.4)
		const half = Math.max(1, mid * 0.94 * phrase * (0.25 + 0.75 * grain))
		return `M${i * 4 + 2} ${(mid - half).toFixed(1)}V${(mid + half).toFixed(1)}`
	}).join('')
}

/** Drawn frames from one episode of a show about old boats. */
function Frame(props: {
	shot: 'hull' | 'shipwright' | 'host' | 'welder' | 'paint'
	children?: ReactNode
}) {
	return (
		<svg
			viewBox="0 0 160 90"
			preserveAspectRatio="xMidYMid slice"
			aria-hidden
			css={frameCss}
		>
			{shots[props.shot]}
			{props.children}
		</svg>
	)
}

const mic = (
	<g>
		<path
			d="M160 78 126 62"
			stroke="oklch(0.2 0.01 250)"
			strokeWidth="3"
			fill="none"
		/>
		<rect
			x="105"
			y="50"
			width="25"
			height="12"
			rx="5"
			transform="rotate(24 117 56)"
			fill="oklch(0.26 0.01 250)"
		/>
		<path
			d="M107 48 104 58"
			stroke="oklch(0.6 0.01 250)"
			strokeWidth="1.5"
			fill="none"
		/>
	</g>
)

const shots = {
	hull: (
		<>
			<rect width="160" height="90" fill="oklch(0.77 0.055 225)" />
			<path d="M0 20 34 6 68 20V72H0Z" fill="oklch(0.55 0.05 235)" />
			<path d="M8 28H56V72H8Z" fill="oklch(0.33 0.035 240)" />
			<rect y="70" width="160" height="20" fill="oklch(0.62 0.025 80)" />
			<path
				d="M42 36H146L134 66Q130 71 122 71H72Q58 70 42 36Z"
				fill="oklch(0.55 0.15 32)"
			/>
			<path d="M42 36H146L143.5 43H45.5Z" fill="oklch(0.93 0.02 85)" />
			<path
				d="M50 52H140M58 61H136"
				stroke="oklch(0.43 0.12 32)"
				strokeWidth="1.2"
				fill="none"
			/>
			<path d="M78 20H126V36H74Z" fill="oklch(0.95 0.015 85)" />
			<path
				d="M82 24H91V31H80.500ZM95 24H105V31H95ZM109 24H119V31H109Z"
				fill="oklch(0.35 0.04 235)"
			/>
			<path d="M100 8H110V20H98Z" fill="oklch(0.55 0.15 32)" />
			<path
				d="M66 64 58 82M96 71V82M126 69 134 82M52 82H64M90 82H102M128 82H140"
				stroke="oklch(0.36 0.04 65)"
				strokeWidth="3.5"
				fill="none"
			/>
		</>
	),
	shipwright: (
		<>
			<rect width="160" height="90" fill="oklch(0.6 0.075 60)" />
			<path
				d="M0 18H160M0 40H160M0 62H160"
				stroke="oklch(0.5 0.07 55)"
				strokeWidth="1.5"
			/>
			<path
				d="M34 90C36 70 52 64 68 62H86C104 64 118 72 120 90Z"
				fill="oklch(0.43 0.07 240)"
			/>
			<path d="M68 50H86V64Q77 72 68 64Z" fill="oklch(0.68 0.07 52)" />
			<path d="M59 34Q59 60 77 60T95 34V26H59Z" fill="oklch(0.77 0.075 55)" />
			<path
				d="M58 42Q52 58 60 66 66 58 62 34ZM96 42Q102 58 94 66 88 58 92 34Z"
				fill="oklch(0.78 0.02 80)"
			/>
			<path
				d="M56 32Q54 10 77 9T98 32Q77 26 56 32Z"
				fill="oklch(0.78 0.14 75)"
			/>
			<path d="M55 29Q77 22 99 29V35Q77 28 55 35Z" fill="oklch(0.68 0.14 68)" />
			<path
				d="M67 41H71M82 41H86M71 51Q77 55 83 51"
				stroke="oklch(0.3 0.04 40)"
				strokeWidth="2"
				strokeLinecap="round"
				fill="none"
			/>
			{mic}
		</>
	),
	host: (
		<>
			<rect width="160" height="90" fill="oklch(0.42 0.05 205)" />
			<rect x="10" y="12" width="34" height="24" fill="oklch(0.55 0.05 205)" />
			<path d="M14 32 24 20 31 28 35 24 40 32Z" fill="oklch(0.74 0.05 200)" />
			<path
				d="M34 90C36 70 52 65 68 62H86C104 65 118 72 120 90Z"
				fill="oklch(0.72 0.11 35)"
			/>
			<path d="M69 50H86V63Q77 70 69 63Z" fill="oklch(0.45 0.06 45)" />
			<path
				d="M60 30Q60 59 77 59T94 30Q94 16 77 16T60 30Z"
				fill="oklch(0.53 0.07 48)"
			/>
			<path
				d="M58 32Q56 10 77 10T96 32Q92 22 77 22T58 32Z"
				fill="oklch(0.23 0.02 40)"
			/>
			<path
				d="M57 36Q54 7 77 7T97 36"
				stroke="oklch(0.88 0.01 90)"
				strokeWidth="3"
				fill="none"
			/>
			<rect
				x="52"
				y="32"
				width="9"
				height="16"
				rx="4"
				fill="oklch(0.88 0.01 90)"
			/>
			<rect
				x="93"
				y="32"
				width="9"
				height="16"
				rx="4"
				fill="oklch(0.88 0.01 90)"
			/>
			<path
				d="M67 37H71M82 37H86M71 48Q77 52 83 48"
				stroke="oklch(0.22 0.03 40)"
				strokeWidth="2"
				strokeLinecap="round"
				fill="none"
			/>
			{mic}
		</>
	),
	welder: (
		<>
			<rect width="160" height="90" fill="oklch(0.34 0.04 265)" />
			<path d="M0 74H160V90H0Z" fill="oklch(0.27 0.03 265)" />
			<path
				d="M26 90C30 68 48 62 62 60H84C102 63 112 74 114 90Z"
				fill="oklch(0.6 0.07 95)"
			/>
			<path
				d="M50 14Q73 4 96 14V46Q90 62 73 64 56 62 50 46Z"
				fill="oklch(0.24 0.012 260)"
			/>
			<rect
				x="57"
				y="26"
				width="32"
				height="13"
				rx="2"
				fill="oklch(0.72 0.12 155)"
			/>
			<path
				d="M130 74 142 52M130 74 154 62M130 74 124 50M130 74 156 76"
				stroke="oklch(0.9 0.13 88)"
				strokeWidth="2"
				strokeLinecap="round"
			/>
			<circle cx="130" cy="74" r="5" fill="oklch(0.98 0.04 95)" />
		</>
	),
	paint: (
		<>
			<rect width="160" height="90" fill="oklch(0.55 0.15 32)" />
			<path
				d="M0 22H160M0 46H160M0 70H160"
				stroke="oklch(0.42 0.12 32)"
				strokeWidth="2"
			/>
			<path
				d="M0 0H52L46 12 58 20 50 34 34 30 26 44 10 38 0 48ZM160 90H96L104 76 92 66 110 56 122 62 134 44 148 50 160 36Z"
				fill="oklch(0.93 0.02 85)"
			/>
			<path
				d="M58 20 50 34 64 30ZM34 30 26 44 40 40ZM92 66 110 56 98 52ZM122 62 134 44 120 48Z"
				fill="oklch(0.8 0.03 80)"
			/>
		</>
	),
} as const

/** `at` and `span` are percentages of a 52-minute cut. */
const lifts = [
	{
		key: 'read',
		at: 12.6,
		span: 2.4,
		card: [0, 23],
		color: suite.amber,
	},
	{
		key: 'clip',
		at: 35.6,
		span: 2,
		card: [26.5, 40.5],
		color: suite.coral,
	},
	{
		key: 'notes',
		at: 59.6,
		span: 1.6,
		card: [44, 72],
		color: suite.bone,
	},
	{
		key: 'guest',
		at: 96.4,
		span: 3.6,
		card: [75.5, 100],
		color: suite.mint,
	},
] as const

const cuts = [
	{ width: 5, shot: 'paint', name: 'Cold open' },
	{ width: 7.6, shot: 'host', name: 'Intro' },
	{ width: 2.4, lift: 0 },
	{ width: 20.6, shot: 'shipwright', name: 'Elspeth, wide' },
	{ width: 2, lift: 1 },
	{ width: 11, shot: 'hull', name: 'Shed b-roll' },
	{ width: 11, shot: 'host', name: 'Two-shot' },
	{ width: 1.6, lift: 2 },
	{ width: 22.8, shot: 'shipwright', name: 'Elspeth, tight' },
	{ width: 12.4, shot: 'hull', name: 'Launch day' },
	{ width: 3.6, lift: 3 },
] as const

const waves = wavePath(260, 60)

function sweepDelay(at: number) {
	return { animationDelay: `${(0.3 + at * 0.03).toFixed(2)}s` }
}

function CutTimeline() {
	return (
		<figure css={benchCss}>
			<div css={benchBarCss}>
				<span>Dry Dock 88, “The ferry nobody wanted”</span>
				<span>Stopped at 52:00</span>
			</div>
			<div css={tracksCss} aria-hidden>
				<div css={rulerCss}>
					{['00:00', '13:00', '26:00', '39:00'].map((mark) => (
						<span key={mark}>{mark}</span>
					))}
				</div>
				<div css={videoTrackCss}>
					{cuts.map((cut, index) => (
						<div
							key={index}
							css={cutCss}
							style={{
								width: `${cut.width}%`,
								background: 'lift' in cut ? lifts[cut.lift].color : suite.clip,
							}}
						>
							{'shot' in cut ? (
								<>
									<div css={cutThumbCss}>
										<Frame shot={cut.shot} />
									</div>
									<span>{cut.name}</span>
								</>
							) : null}
						</div>
					))}
				</div>
				<div css={audioTrackCss}>
					<svg viewBox="0 0 1040 60" preserveAspectRatio="none">
						<path d={waves} stroke={suite.wave} strokeWidth="2" />
						{lifts.map((lift) => (
							<svg
								key={lift.key}
								x={lift.at * 10.4}
								width={lift.span * 10.4}
								height="60"
								viewBox={`${lift.at * 10.4} 0 ${lift.span * 10.4} 60`}
							>
								<rect width="1040" height="60" fill={suite.track} />
								<path d={waves} stroke={lift.color} strokeWidth="2.6" />
							</svg>
						))}
					</svg>
				</div>
				<div css={playheadCss} />
			</div>
			<div css={beamsCss} aria-hidden>
				{lifts.map(({ key, at, span, card, color }) => (
					<div
						key={key}
						style={{
							...sweepDelay(at),
							background: color,
							clipPath: `polygon(${at}% 0, ${at + span}% 0, ${card[1]}% 100%, ${card[0]}% 100%)`,
						}}
					/>
				))}
			</div>
			<ul css={liftedCss}>
				<li css={slipCss} style={sweepDelay(lifts[0].at)}>
					<b>06:41</b>
					<h2>Sponsor read, checked</h2>
					<p>62 seconds, before the ten-minute mark, link first.</p>
					<p>One wrong code, caught.</p>
				</li>
				<li css={verticalCss} style={sweepDelay(lifts[1].at)}>
					<svg
						viewBox="46 3 62 72"
						preserveAspectRatio="xMidYMid slice"
						aria-hidden
					>
						{shots.shipwright}
					</svg>
					<div>
						<b>18:40</b>
						<h2>“That hull was mostly paint.”</h2>
					</div>
				</li>
				<li css={notesCss} style={sweepDelay(lifts[2].at)}>
					<b>31:05</b>
					<h2>Show notes, with the book she couldn’t name</h2>
					<dl>
						<div>
							<dt>18:22</dt>
							<dd>What a dollar buys you</dd>
						</div>
						<div>
							<dt>31:05</dt>
							<dd>Chapelle, “Boatbuilding,” linked</dd>
						</div>
						<div>
							<dt>44:50</dt>
							<dd>She floats, sort of</dd>
						</div>
					</dl>
				</li>
				<li css={thanksCss} style={sweepDelay(lifts[3].at)}>
					<b>50:12</b>
					<h2>A note to Elspeth</h2>
					<p>
						“It’s out Thursday. Here are your two clips, already sized, and the
						link you asked me to plug.”
					</p>
				</li>
			</ul>
		</figure>
	)
}

const readClips = [
	{
		code: '06:41',
		said: '“Dry Dock is paid for this week by Pallas Rope.”',
		term: 'Say it’s sponsored, out loud',
		note: 'First sentence. Fine.',
	},
	{
		code: '06:49',
		said: '“I re-rigged the dinghy with their three-strand in April.”',
		term: 'Your own story, no script',
		note: 'You wandered a bit. It’s good.',
	},
	{
		code: '07:08',
		said: '“It splices clean, even when your hands are cold.”',
		term: 'Mention splicing',
		note: 'They’ll like that line.',
	},
	{
		code: '07:31',
		said: '“Use code DRYDOCK15 at checkout.”',
		term: 'The code is DOCK15',
		note: 'You said last year’s. A nine-word pickup is on your phone.',
		wrong: true,
	},
	{
		code: '07:38',
		said: '“It’s the first link below.”',
		term: 'Link above the fold',
		note: 'Line one of the description.',
	},
] as const

const guests = [
	{
		episode: '88',
		name: 'Elspeth Rourke',
		role: 'Shipwright',
		shot: 'shipwright',
		status: 'Recorded',
		detail: 'Release signed before the call. Her name is said “Roark.”',
	},
	{
		episode: '89',
		name: 'Haruki Ostrander',
		role: 'Barge welder',
		shot: 'welder',
		status: 'Thursday, 2:00 for you, 9:00 for him',
		detail:
			'He has a mic now, because he answered “laptop” when he was asked what he’d record on.',
	},
	{
		episode: '90',
		name: 'Cosima Vaz',
		role: 'Harbor pilot',
		shot: null,
		status: 'Booked, no headshot',
		detail:
			'Asked Tuesday. Asked again this morning with a link that takes one from her phone.',
	},
] as const

const comments = [
	{
		who: '@fourstrokefran',
		said: 'How long do you steam a one-inch plank before it’ll bend?',
		answer: 'Episode 23, 14:10',
		reply:
			'Reply drafted: “About an hour an inch, then move fast. There’s a demo in episode 23 at 14:10.”',
		column: [0, 30],
		episode: 23,
	},
	{
		who: '@tidy_bilge',
		said: 'did the lighthouse tender ever actually float',
		answer: 'Episode 41, 47:55',
		reply:
			'Reply drafted: “She did, eventually. The launch is the last four minutes of 41.”',
		column: [35, 65],
		episode: 41,
	},
	{
		who: '@norrland.k',
		said: 'My grandfather drew this ferry. I still have the plans.',
		answer: 'That’s episode 91',
		reply:
			'No canned reply for this one. It’s at the top of your phone with an invitation ready to edit.',
		column: [70, 100],
		episode: 91,
	},
] as const

const shelfLength = 91

const thumbText: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontWeight: 800,
	letterSpacing: '-0.04em',
}
const thumbs = {
	a: (
		<Frame shot="hull">
			<path d="M0 0H63V37H0Z" fill="oklch(0.2 0.02 250)" />
			<text x="6" y="16" fontSize="15.5" fill="white" css={thumbText}>
				SOLD
			</text>
			<text x="6" y="31" fontSize="15.5" fill="white" css={thumbText}>
				FOR $1
			</text>
		</Frame>
	),
	b: (
		<Frame shot="shipwright">
			<text x="106" y="24" fontSize="19" fill="white" css={thumbText}>
				WHY?
			</text>
		</Frame>
	),
	c: (
		<Frame shot="paint">
			<text x="67" y="33" fontSize="17" fill="white" css={thumbText}>
				98%
			</text>
			<text x="67" y="48" fontSize="17" fill="white" css={thumbText}>
				PAINT
			</text>
		</Frame>
	),
}

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="youtubers-podcasters"
				layout="stack"
				action="Start with your last episode"
				lead="Your agent builds the software behind your show and Kody runs it. It finds the minute worth clipping, checks the ad read against the brief, writes chapters that match the cut, and thanks your guest before you’ve wound up the cables."
				visual={<CutTimeline />}
			/>

			<ForSection
				title="The sponsor bought 62 seconds and five promises"
				lead="The brief is in an email from three weeks ago. Your read gets checked against it while there’s still time to fix a line, because a wrong code found after publishing means a make-good."
			>
				<div css={readCss}>
					<ol css={readClipsCss}>
						{readClips.map((clip, index) => (
							<li key={clip.code}>
								<div css={[phraseCss, 'wrong' in clip && phraseWrongCss]}>
									<span>{clip.code}</span>
									<p>{clip.said}</p>
									<svg
										viewBox="0 0 200 34"
										preserveAspectRatio="none"
										aria-hidden
									>
										<path
											d={wavePath(50, 34, index * 31 + 7)}
											stroke="currentColor"
											strokeWidth="2"
										/>
									</svg>
								</div>
								<div css={termCss}>
									<h3>{clip.term}</h3>
									<p>{clip.note}</p>
								</div>
							</li>
						))}
					</ol>
					<div css={afterReadCss}>
						<p>
							Pallas Rope gets a link that opens at 06:41, so they approve a
							minute and leave the other fifty-one alone.
						</p>
						<p>
							On day 30 they get views, how many people sat through the read,
							and clicks. The invoice goes out from QuickBooks with that email.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Guests who turn up with a mic, a bio and the right time zone"
				lead="One link from you starts it. Your software asks for the release, the headshot, how to say their name and what they’re recording on, then keeps asking so you don’t have to be that person."
			>
				<ul css={binCss}>
					{guests.map((guest) => (
						<li key={guest.episode}>
							<div css={binFrameCss}>
								{guest.shot ? (
									<Frame shot={guest.shot} />
								) : (
									<p css={offlineCss}>Media offline</p>
								)}
								<b>{guest.episode}</b>
							</div>
							<div css={binTextCss}>
								<h3>{guest.name}</h3>
								<p>{guest.role}</p>
								<p css={binStatusCss}>{guest.status}</p>
								<p>{guest.detail}</p>
							</div>
						</li>
					))}
				</ul>
			</ForSection>

			<ForSection title="A thumbnail has to work at the size of a stamp">
				<div css={thumbsCss}>
					<div css={thumbBigCss}>{thumbs.a}</div>
					<div css={thumbPairCss}>
						<div>{thumbs.b}</div>
						<div>{thumbs.c}</div>
					</div>
					<div css={thumbCopyCss}>
						<div css={stampsCss} aria-hidden>
							<div>{thumbs.a}</div>
							<div>{thumbs.b}</div>
							<div>{thumbs.c}</div>
						</div>
						<div>
							<h3>Three ideas, so the test can tell you something</h3>
							<p>
								Swapping a red arrow for a yellow one teaches you nothing. Ask
								for the object, the face and the strange fact, each built from
								your own frames, and look at them this small before you commit.
							</p>
						</div>
						<div>
							<h3>YouTube picks the winner. You keep the lesson.</h3>
							<p>
								Every result goes into your own notes next to the title and the
								topic. By the next upload your agent knows your boats beat your
								face, and it’s polite about it.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Your back catalog can answer the comments"
				lead="Under every upload there’s a pile of “first” and fire emojis with a few real questions in it. You’ve probably answered them already, somewhere in ninety hours of tape."
			>
				<div>
					<ul css={commentsCss}>
						{comments.map((comment) => (
							<li key={comment.who}>
								<p css={whoCss}>{comment.who}</p>
								<p css={commentCss}>{comment.said}</p>
								<h3>{comment.answer}</h3>
								<p>{comment.reply}</p>
							</li>
						))}
					</ul>
					<svg
						viewBox="0 0 100 100"
						preserveAspectRatio="none"
						aria-hidden
						css={funnelCss}
					>
						{comments.map(({ who, column, episode }) => (
							<polygon
								key={who}
								points={`${column[0]},0 ${column[1]},0 ${((episode / shelfLength) * 100).toFixed(2)},100 ${(((episode - 1) / shelfLength) * 100).toFixed(2)},100`}
							/>
						))}
					</svg>
					<div
						css={shelfCss}
						role="img"
						aria-label="Ninety-one episodes in a row, with 23, 41 and the empty slot for 91 picked out"
					>
						{Array.from({ length: shelfLength }, (_, i) => (
							<i
								key={i}
								className={
									i === 90 ? 'open' : i === 22 || i === 40 ? 'lit' : undefined
								}
								style={{
									height: `${(58 + 40 * Math.abs(Math.sin(i * 1.3) * Math.cos(i * 0.37))).toFixed(0)}%`,
								}}
							/>
						))}
					</div>
					<div css={shelfEndsCss} aria-hidden>
						<span>Episode 1</span>
						<span>91, still empty</span>
					</div>
					<div css={sweepCopyCss}>
						<p>
							“Pull the old mattress code out of every description that still
							has it.”
						</p>
						<p>
							Thirty-one videos from 2023 were still sending people to a dead
							offer. You see the list, say go, and those descriptions point at
							this month’s sponsor.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="The bill for everything after “that’s a wrap”"
				lead="Each of these does one slice of the job and none of them has heard your show. Yours has the transcripts, the briefs, the guest list and your opinion of the word “delve.”"
			>
				<ForLedger
					rows={[
						{
							name: 'Castmagic',
							price: 'Starter: $48 per month, billed annually',
							job: 'Transcripts turned into show notes, titles and posts',
							instead:
								'Notes that read like the last eighty-seven you wrote, with every book and boat linked.',
						},
						{
							name: 'OpusClip',
							price: 'Pro: $29/mo billed monthly',
							job: 'Cutting long episodes into vertical clips with captions',
							instead:
								'In and out points chosen by your taste, sent to your editor or cut and captioned for you.',
						},
						{
							name: 'TubeBuddy',
							price: 'Legend: $26.39/mo, billed $316.68 yearly',
							job: 'Keyword research, bulk description edits, title tests',
							instead:
								'Say what to change across the catalog, check the list, and it’s changed.',
						},
						{
							name: 'ThumbnailTest',
							price: 'Basic: $29/month for one channel and one team member',
							job: 'Rotating thumbnails and titles to see which one wins',
							instead:
								'Three real ideas per upload and a memory of what your viewers click.',
						},
					]}
					keep={[
						'YouTube Studio',
						'Your podcast host',
						'Premiere, Resolve or Descript',
						'Riverside',
						'Google Calendar',
						'QuickBooks',
					]}
					keepNote="You still record where you record and cut where you cut. Your feed, your channel and your editor’s project files stay put, and Kody works through the accounts you already have."
					sources={[
						{ label: 'Castmagic', href: 'https://www.castmagic.io/pricing' },
						{ label: 'OpusClip', href: 'https://www.opus.pro/pricing' },
						{ label: 'TubeBuddy', href: 'https://www.tubebuddy.com/pricing' },
						{ label: 'ThumbnailTest', href: 'https://thumbnailtest.com/' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="youtubers-podcasters"
				title="You’ve already recorded the first test"
				prompt="I make a weekly interview show for YouTube and podcast apps. When I put a finished transcript in Google Drive, write chapters that match the timecodes, show notes in my style with a link for everything we mention, and five clip picks with in and out points. Find the sponsor’s brief in my email and check my read against it: the code, the link and the talking points. Put it all in one doc for me and my editor. Do my latest episode first."
			/>
		</ForPage>
	)
}

const frameCss: CSSObject = { display: 'block', width: '100%', height: '100%' }

const benchCss: CSSObject = {
	background: suite.bench,
	color: suite.text,
	padding: `${spacing.lg} clamp(${spacing.md}, 2.4vw, ${spacing.xl}) clamp(${spacing.md}, 2.4vw, ${spacing.xl})`,
	borderRadius: '.75rem',
}
const benchBarCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	justifyContent: 'space-between',
	gap: `${spacing.xs} ${spacing.lg}`,
	paddingBottom: spacing.md,
	fontSize: '.95rem',
	fontWeight: 600,
	'& span + span': { color: suite.dim, fontWeight: 500 },
}
const tracksCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gap: spacing.xs,
}
const rulerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, 1fr)',
	fontSize: '.8125rem',
	fontVariantNumeric: 'tabular-nums',
	color: suite.dim,
	'& span': {
		paddingLeft: spacing.xs,
		borderLeft: `1px solid ${suite.clip}`,
	},
}
const videoTrackCss: CSSObject = {
	display: 'flex',
	height: '4.25rem',
	background: suite.track,
	'@media (max-width: 760px)': { height: '2.75rem' },
}
const cutCss: CSSObject = {
	display: 'flex',
	alignItems: 'start',
	boxSizing: 'border-box',
	minWidth: 0,
	overflow: 'hidden',
	borderRight: `2px solid ${suite.bench}`,
	'& > span': {
		padding: `${spacing.xs} ${spacing.sm}`,
		fontSize: '.8125rem',
		lineHeight: 1.3,
	},
	'@media (max-width: 1100px)': { '& > span': { display: 'none' } },
}
const cutThumbCss: CSSObject = {
	flex: '0 1 6rem',
	height: '100%',
	minWidth: 0,
	'@media (max-width: 1100px)': { flex: '1 1 100%' },
}
const audioTrackCss: CSSObject = {
	height: '4rem',
	background: suite.track,
	'& > svg': { display: 'block', width: '100%', height: '100%' },
	'@media (max-width: 760px)': { height: '3rem' },
}
const sweep = keyframes({ from: { left: '0%' } })
const playheadCss: CSSObject = {
	position: 'absolute',
	insetBlock: 0,
	left: '100%',
	width: '2px',
	marginLeft: '-2px',
	background: suite.text,
	animation: `${sweep} 3s linear .3s backwards`,
	'&::before': {
		content: '""',
		position: 'absolute',
		top: 0,
		left: '-5px',
		width: '12px',
		height: '12px',
		background: 'inherit',
		clipPath: 'polygon(0 0, 100% 0, 100% 55%, 50% 100%, 0 55%)',
	},
}
const project = keyframes({ from: { opacity: 0 } })
const beamsCss: CSSObject = {
	position: 'relative',
	height: '5rem',
	'& > div': {
		position: 'absolute',
		inset: 0,
		opacity: 0.34,
		animation: `${project} .5s ease-out backwards`,
	},
	// Collapsed instead of removed, so resizing doesn't replay the animation.
	'@media (max-width: 760px)': { height: 0 },
}
const land = keyframes({
	from: { opacity: 0, transform: 'translateY(-14px)' },
})
const liftedCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '23fr 14fr 28fr 24.5fr',
	columnGap: '3.5%',
	alignItems: 'start',
	color: suite.ink,
	'& > li': {
		boxSizing: 'border-box',
		minWidth: 0,
		padding: spacing.md,
		animation: `${land} .6s cubic-bezier(.2, .7, .2, 1) backwards`,
	},
	'& b': { fontSize: '.875rem', fontVariantNumeric: 'tabular-nums' },
	'& h2': { fontSize: '1.15rem', fontWeight: 700, lineHeight: 1.2 },
	'& p': { marginTop: spacing.sm, fontSize: '.95rem', lineHeight: 1.45 },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.md,
		marginTop: spacing.md,
	},
}
const slipCss: CSSObject = { background: suite.amber }
const verticalCss: CSSObject = {
	display: 'grid',
	'&&': { padding: 0 },
	background: suite.coral,
	'& > svg': { display: 'block', width: '100%', aspectRatio: '62 / 72' },
	'& > div': { padding: `${spacing.sm} ${spacing.md} ${spacing.md}` },
	'& h2': { fontSize: '1.05rem' },
	'@media (max-width: 760px)': {
		gridTemplateColumns: '8rem minmax(0, 1fr)',
		alignItems: 'center',
	},
}
const notesCss: CSSObject = {
	background: suite.bone,
	'& dl': { marginTop: spacing.md },
	'& dl > div': {
		display: 'grid',
		gridTemplateColumns: '3.2rem minmax(0, 1fr)',
		paddingBlock: spacing.sm,
		borderTop: '1px solid oklch(0.21 0.02 250 / .2)',
		fontSize: '.95rem',
		lineHeight: 1.4,
	},
	'& dt': { fontVariantNumeric: 'tabular-nums' },
}
const thanksCss: CSSObject = { background: suite.mint }

const readCss: CSSObject = { display: 'grid', gap: spacing['2xl'] }
const readClipsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '1.05fr 1.2fr 1.15fr 1.1fr .85fr',
	gridTemplateRows: 'auto auto',
	columnGap: spacing.xs,
	'& > li': {
		display: 'grid',
		gridRow: 'span 2',
		gridTemplateRows: 'subgrid',
		gap: spacing.md,
	},
	'@media (max-width: 960px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gridTemplateRows: 'none',
		rowGap: spacing.lg,
		'& > li': { gridRow: 'auto', gridTemplateRows: 'auto', gap: spacing.sm },
	},
}
const phraseCss: CSSObject = {
	display: 'grid',
	gridTemplateRows: 'auto 1fr auto',
	gap: spacing.sm,
	padding: spacing.md,
	background: suite.bench,
	color: suite.amber,
	'& span': { fontSize: '.875rem', fontVariantNumeric: 'tabular-nums' },
	'& p': {
		color: suite.text,
		fontSize: '1.15rem',
		fontWeight: 550,
		lineHeight: 1.35,
	},
	'& svg': { display: 'block', width: '100%', height: '2.5rem' },
}
const phraseWrongCss: CSSObject = {
	background: suite.coral,
	color: suite.ink,
	'& p': { color: suite.ink, fontSize: '1.15rem', fontWeight: 650 },
}
const termCss: CSSObject = {
	paddingRight: spacing.md,
	'& h3': { fontSize: '1.05rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': {
		marginTop: spacing.xs,
		fontSize: '.95rem',
		lineHeight: 1.5,
		color: colors.textMuted,
	},
}
const afterReadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	fontSize: '1.12rem',
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const binCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.55fr) minmax(0, 1fr)',
	gap: spacing.xl,
	'& > li': {
		display: 'grid',
		gridRow: 'span 2',
		gridTemplateRows: 'subgrid',
		rowGap: spacing.md,
		alignItems: 'end',
	},
	'& h3': {
		fontSize: '1.35rem',
		fontWeight: 650,
		lineHeight: 1.2,
	},
	'& p': { color: colors.textMuted },
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& > li': { gridRow: 'auto', gridTemplateRows: 'auto' },
	},
}
const binTextCss: CSSObject = { alignSelf: 'start' }
const binFrameCss: CSSObject = {
	position: 'relative',
	aspectRatio: '16 / 9',
	'& > b': {
		position: 'absolute',
		left: 0,
		bottom: 0,
		padding: `0 ${spacing.sm}`,
		background: suite.bench,
		color: suite.text,
		fontVariantNumeric: 'tabular-nums',
	},
}
const offlineCss: CSSObject = {
	display: 'grid',
	placeItems: 'center',
	height: '100%',
	background: 'oklch(0.44 0.17 27)',
	'&&': { color: 'white' },
	fontWeight: 650,
}
const binStatusCss: CSSObject = {
	marginTop: spacing.sm,
	fontWeight: 650,
	'&&': { color: 'var(--for-accent)' },
}

const thumbsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)',
	gap: spacing.md,
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const thumbBigCss: CSSObject = { aspectRatio: '16 / 9', minWidth: 0 }
const thumbPairCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& > div': { position: 'relative', minHeight: 0 },
	'& svg': { position: 'absolute', inset: 0 },
	'@media (max-width: 760px)': {
		gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
		'& > div': { aspectRatio: '16 / 9' },
	},
}
const thumbCopyCss: CSSObject = {
	gridColumn: '1 / -1',
	display: 'grid',
	gridTemplateColumns: 'auto minmax(0, 1fr) minmax(0, 1fr)',
	gap: `${spacing.xl} ${spacing['2xl']}`,
	alignItems: 'start',
	marginTop: spacing.lg,
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { marginTop: spacing.sm, color: colors.textMuted },
	'@media (max-width: 960px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const stampsCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& > div': { width: '5.5rem', aspectRatio: '16 / 9' },
	'@media (max-width: 960px)': {
		gridAutoFlow: 'column',
		justifyContent: 'start',
	},
}

const commentsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 30fr))',
	columnGap: '5%',
	'& > li': {
		display: 'grid',
		gridRow: 'span 4',
		gridTemplateRows: 'subgrid',
		paddingBottom: spacing.md,
	},
	'& h3': {
		marginTop: spacing.md,
		fontSize: '1.1rem',
		fontWeight: 650,
		color: 'var(--for-accent)',
	},
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		rowGap: spacing.xl,
		'& > li': { gridRow: 'auto', gridTemplateRows: 'auto', paddingBottom: 0 },
	},
}
const whoCss: CSSObject = { fontSize: '.95rem', color: colors.textMuted }
const commentCss: CSSObject = {
	fontSize: '1.4rem',
	fontWeight: 600,
	lineHeight: 1.3,
}
const funnelCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: '6rem',
	fill: 'var(--for-accent)',
	opacity: 0.2,
	'@media (max-width: 860px)': { display: 'none' },
}
const shelfCss: CSSObject = {
	display: 'flex',
	alignItems: 'start',
	height: '6rem',
	'& i': {
		flex: '1 1 0',
		minWidth: 0,
		boxSizing: 'border-box',
		borderRight: '2px solid var(--for-panel)',
		background: 'color-mix(in oklab, var(--color-text) 30%, var(--for-panel))',
	},
	'& .lit': { background: 'var(--for-accent)', minHeight: '100%' },
	'& .open': {
		minHeight: '100%',
		border: '2px solid var(--for-accent)',
		background: 'none',
	},
	'@media (max-width: 860px)': {
		marginTop: spacing.xl,
		'& i': { borderRightWidth: '1px' },
	},
}
const shelfEndsCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	marginTop: spacing.sm,
	fontSize: '.9rem',
	color: colors.textMuted,
}
const sweepCopyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	alignItems: 'center',
	marginTop: spacing['2xl'],
	'& p:first-of-type': {
		fontSize: 'clamp(1.4rem, 2.6vw, 2rem)',
		fontWeight: 600,
		lineHeight: 1.25,
	},
	'& p + p': { color: colors.textMuted },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
