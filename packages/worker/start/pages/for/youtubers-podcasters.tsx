/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { Button } from '../../components/button.tsx'
import { publicAsset } from '../../public-assets.ts'
import { useState, type ReactNode } from 'react'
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

/** Frames from one episode of a show about old boats. */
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

// The contact sheet contains four 160 × 90 frames in two rows.
const frames = publicAsset('/images/for/dry-dock-frames.webp')
const shots = {
	shipwright: <image href={frames} width="320" height="180" />,
	paint: <image href={frames} x="-160" width="320" height="180" />,
	host: <image href={frames} y="-90" width="320" height="180" />,
	welder: <image href={frames} x="-160" y="-90" width="320" height="180" />,
	hull: (
		<image
			href={publicAsset('/images/for/youtubers-podcasters.webp')}
			width="160"
			height="90"
		/>
	),
}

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
	{ width: 20.6, shot: 'hull', name: 'Elspeth, wide' },
	{ width: 2, lift: 1 },
	{ width: 11, shot: 'hull', name: 'Shed b-roll' },
	{ width: 11, shot: 'paint', name: 'Hull detail' },
	{ width: 1.6, lift: 2 },
	{ width: 22.8, shot: 'shipwright', name: 'Elspeth, tight' },
	{ width: 12.4, shot: 'hull', name: 'Launch day' },
	{ width: 3.6, lift: 3 },
] as const

const waves = wavePath(260, 60)

function sweepDelay(at: number) {
	return { animationDelay: `${(0.3 + at * 0.03).toFixed(2)}s` }
}

const chapters = [
	{ time: '06:41', shot: 'host', label: 'Sponsor read' },
	{ time: '18:40', shot: 'shipwright', label: 'The interview' },
	{ time: '31:05', shot: 'paint', label: 'Stripping the hull' },
	{ time: '50:12', shot: 'hull', label: 'Launch day' },
] as const
function CutTimeline() {
	const [selection, setSelection] = useState<number | null>(null)
	const chapter = chapters[selection ?? 1]!

	return (
		<figure css={benchCss}>
			<div css={screenCss}>
				<Frame shot={chapter.shot} />
				<div css={benchBarCss}>
					<span>Dry Dock 88, “The ferry nobody wanted”</span>
					<span aria-live="polite">
						{chapter.time} · {chapter.label}
					</span>
				</div>
			</div>
			<div css={chapterCss} role="group" aria-label="Preview a chapter">
				{chapters.map((item, i) => (
					<Button
						variant="ghost"
						type="button"
						key={item.time}
						aria-pressed={chapter === item}
						onClick={() => setSelection(i)}
					>
						{item.time} {item.label}
					</Button>
				))}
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
									{cut.width >= 10 ? <span>{cut.name}</span> : null}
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
				<div
					css={playheadCss}
					style={
						selection === null
							? undefined
							: { left: `${lifts[selection]!.at}%`, animation: 'none' }
					}
				/>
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
				layout="landscape"
				backdrop={{
					src: '/images/for/youtubers-podcasters.webp',
					alt: 'Elspeth looking up at the ferry in the boat shed.',
					position: '18% 65%',
				}}
				action="Build a show notes tool"
				lead="Show your AI agent one finished episode. It can build software with Kody to draft chapters and pick clips for every interview. New sponsor? Ask it to check the read against the brief."
			/>
			<div css={suiteCss}>
				<div css={wrapCss}>
					<CutTimeline />
				</div>
			</div>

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
				title="Start with your last episode"
				growth="Teach your agent the rest of your show. From the guest’s first email to a listener’s question a year later, it can keep the releases, clips and sources together."
				prompt="Turn this transcript into chapters and five clip ideas with exact timecodes. Check the sponsor read against the brief. Put everything in one document for my editor."
				requirements="Ask for the final cut, timecoded transcript, sponsor brief and preferred clip lengths. Use the final cut’s timebase. Include chapter start times, clip in and out points, exact quotes and why each clip works. Match each sponsor requirement to a timestamp or mark it missing."
				testCase="Check that every time falls inside the cut and the clips do not repeat. If fewer than five qualify or the transcript lacks timing, explain the gap instead of inventing clips. Leave publishing and sponsor contact to me."
			/>
		</ForPage>
	)
}

const frameCss: CSSObject = { display: 'block', width: '100%', height: '100%' }

const suiteCss: CSSObject = {
	background: suite.bench,
	paddingBottom: spacing['2xl'],
}
const chapterCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
	marginBlock: spacing.md,
	'& button': {
		font: 'inherit',
		fontSize: '.9rem',
		fontVariantNumeric: 'tabular-nums',
		cursor: 'pointer',
		padding: `${spacing.sm} ${spacing.md}`,
		borderRadius: '.4rem',
		background: suite.track,
		color: suite.text,
		border: '1px solid transparent',
	},
	'& button:hover': { borderColor: suite.dim },
	'& button[aria-pressed=true]': { color: suite.ink, background: suite.amber },
}
const screenCss: CSSObject = {
	position: 'relative',
	aspectRatio: '16/9',
	overflow: 'hidden',
	width: '100%',
	borderRadius: '.5rem',
}
const benchCss: CSSObject = {
	position: 'relative',
	background: 'rgb(16 20 27 / .85)',
	backdropFilter: 'blur(20px)',
	color: suite.text,
	padding: `clamp(${spacing.md},2vw,${spacing.xl})`,
	borderRadius: '.8rem',
	border: '1px solid #ffffff2b',
	marginTop: `calc(-1 * ${spacing.lg})`,
	'@media (max-width:800px)': { marginTop: `calc(-.5 * ${spacing.lg})` },
	'@media (min-width:920px)': {
		display: 'grid',
		gridTemplateColumns: '1.7fr 1fr',
		alignItems: 'center',
		gap: spacing.lg,
		'& > div:nth-of-type(2)': { display: 'grid', margin: 0 },
		'& > div:nth-of-type(n+3), & > ul': { gridColumn: '1 / -1' },
	},
}
const benchBarCss: CSSObject = {
	position: 'absolute',
	inset: 'auto 0 0',
	padding: `${spacing['2xl']} ${spacing.md} ${spacing.md}`,
	background: 'linear-gradient(transparent, rgb(0 0 0 / .92))',
	display: 'flex',
	flexWrap: 'wrap',
	justifyContent: 'space-between',
	gap: `${spacing.xs} ${spacing.lg}`,
	fontSize: '.95rem',
	fontWeight: 600,
	'& span + span': { color: suite.text, fontWeight: 500 },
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
	position: 'relative',
	display: 'flex',
	alignItems: 'start',
	boxSizing: 'border-box',
	minWidth: 0,
	overflow: 'hidden',
	borderRight: `2px solid ${suite.bench}`,
	'& > span': {
		position: 'absolute',
		bottom: 0,
		left: 0,
		background: 'rgb(5 9 15 / .8)',
		padding: `${spacing.xs} ${spacing.sm}`,
		fontSize: '.8125rem',
		lineHeight: 1.3,
	},
	'@media (max-width: 1100px)': { '& > span': { display: 'none' } },
}
const cutThumbCss: CSSObject = {
	flex: '1 1 100%',
	height: '100%',
	minWidth: 0,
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
	left: '35.6%',
	transition: 'left .4s ease',
	width: '2px',
	marginLeft: '-2px',
	background: suite.text,
	animation: `${sweep} 1.2s linear .3s backwards`,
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
