/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties } from 'react'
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
	accent: ['oklch(0.43 0.085 220)', 'oklch(0.83 0.09 205)'],
	paper: ['oklch(0.982 0.005 215)', 'oklch(0.185 0.022 235)'],
	panel: ['oklch(0.945 0.013 212)', 'oklch(0.23 0.028 233)'],
}

/** What the tide leaves behind, from the water's edge up the beach. */
const tideLines = [
	{
		label: 'Answered, with a link to the docs',
		count: 88,
		rows: 3,
		color: 'oklch(0.9 0.05 195)',
		drift: 190,
	},
	{
		label: 'Duplicates, joined to the original',
		count: 57,
		rows: 2,
		color: 'oklch(0.97 0.006 215)',
		drift: 70,
	},
	{
		label: 'Asked for a reproduction',
		count: 41,
		rows: 2,
		color: 'oklch(0.87 0.11 92)',
		drift: -30,
	},
	{
		label: 'Reproduced, with a failing test',
		count: 25,
		rows: 1,
		color: 'oklch(0.76 0.12 48)',
		drift: -120,
	},
] as const

const yours = [
	{
		ref: '#4127',
		title: 'Should retry give up on a 401?',
		note: 'A design call. Sixty comments, boiled down to the two real positions.',
	},
	{
		ref: 'Private report',
		title: 'Path traversal in the static server',
		note: 'Confirmed on a private fork. A patch is drafted and nobody else has been told.',
	},
	{
		ref: '#4133',
		title: 'Marloes’s first pull request',
		note: 'Windows paths, tests passing. She opened it on Thursday and she’s nervous.',
	},
] as const

/** Repeatable scatter in -1..1, so server and browser agree. */
function scatter(seed: number) {
	let hash = Math.imul(seed ^ (seed >>> 7), 0x9e3779b1)
	hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b)
	hash ^= hash >>> 13
	return ((hash >>> 0) % 1000) / 500 - 1
}

const tickets = tideLines.map((line, lineIndex) => {
	const columns = Math.ceil(line.count / line.rows)
	return Array.from({ length: line.count }, (_, i) => {
		const seed = lineIndex * 100 + i + 1
		const column = Math.floor(i / line.rows)
		const across = (column + 0.5) / columns
		const swell = Math.sin(across * 5.4 + 0.5) * 1.1
		const x = across * 100 + scatter(seed) * (22 / columns)
		const y = (i % line.rows) * 2 + swell + 1.3 + scatter(seed * 3) * 0.25
		return {
			left: `${x.toFixed(2)}%`,
			top: `calc(${y.toFixed(2)} * var(--unit))`,
			background: line.color,
			'--turn': `${Math.round(scatter(seed * 5) * 13)}deg`,
			'--sea-x': `${(scatter(seed * 11) * 9).toFixed(1)}cqw`,
			'--sea-y': `${Math.round(line.drift + scatter(seed * 17) * 250)}px`,
			'--sea-turn': `${Math.round(scatter(seed * 23) * 80)}deg`,
			'--wait': `${(lineIndex * 0.16 + across * 0.35).toFixed(2)}s`,
		} as CSSProperties
	})
})

function Tide() {
	const [high, setHigh] = useState(false)
	return (
		<div css={beachCss} data-tide={high ? 'high' : 'low'}>
			<div css={waterCss} className="water" aria-hidden="true">
				<svg viewBox="0 0 1200 90" preserveAspectRatio="none">
					<path
						className="wash"
						d="M0 0H1200V50C1090 90 1010 78 900 52S700 26 590 58 380 92 250 66 90 40 0 68Z"
					/>
					<path
						className="foam"
						d="M105 82q58 9 123-6M278 68q43-9 110-5M685 46q71-14 172 9M937 74q82 18 146 10"
					/>
					<path
						className="deep"
						d="M0-20H1200V32C1090 70 1010 60 900 36S700 10 590 40 380 74 250 48 90 24 0 50Z"
					/>
				</svg>
			</div>
			<div css={seaTextCss}>
				<div aria-live="polite">
					<p className="count">
						{high ? '214 open issues' : '3 open issues are yours'}
					</p>
					<p>
						{high
							? 'Three of them need you. Good luck finding them before work.'
							: 'The other 211 have been read, and each one got a real reply.'}
					</p>
				</div>
				<Button size="sm" onClick={() => setHigh(!high)}>
					{high ? 'Let the tide out' : 'See it at high tide'}
				</Button>
			</div>
			<ul css={linesCss}>
				{tideLines.map((line, i) => (
					<li key={line.label}>
						<p className="tag">
							<b>{line.count}</b> {line.label}
						</p>
						<div
							aria-hidden="true"
							css={bandCss}
							style={{ height: `calc(${line.rows * 2 + 2.4} * var(--unit))` }}
						>
							{tickets[i]!.map((style, j) => (
								<i key={j} css={ticketCss} style={style} />
							))}
						</div>
					</li>
				))}
			</ul>
			<ul css={yoursCss} className="yours">
				{yours.map((issue) => (
					<li key={issue.ref}>
						<p className="ref">{issue.ref}</p>
						<h2>{issue.title}</h2>
						<p>{issue.note}</p>
					</li>
				))}
			</ul>
		</div>
	)
}

/** Halving sixteen commits: `[first, last]` still suspect, then the one run. */
const bisect = [
	{ from: 1, to: 16, run: 8, pass: true },
	{ from: 9, to: 16, run: 12, pass: false },
	{ from: 9, to: 12, run: 10, pass: true },
	{ from: 11, to: 12, run: 11, pass: false },
] as const

function Bisect() {
	return (
		<figure css={bisectCss}>
			<svg
				viewBox="0 0 640 236"
				role="img"
				aria-label="Sixteen commits narrowed to one in four test runs. Commit 8 passes, 12 fails, 10 passes and 11 fails, so commit 11 broke it."
			>
				{bisect.map((step, row) => (
					<g key={step.run} transform={`translate(0 ${row * 50 + 24})`}>
						<rect
							className="range"
							x={(step.from - 1) * 40 + 3}
							y="-19"
							width={(step.to - step.from + 1) * 40 - 6}
							height="38"
							rx="19"
						/>
						{Array.from({ length: 16 }, (_, i) => {
							const commit = i + 1
							const x = i * 40 + 20
							if (commit === step.run) {
								return (
									<g
										key={commit}
										transform={`translate(${x} 0)`}
										className={step.pass ? 'pass' : 'fail'}
									>
										<circle r="13" />
										<path
											d={
												step.pass
													? 'M-5.5 .5-1.5 4.5 6-4.5'
													: 'M-4.5-4.5 4.5 4.5M4.5-4.5-4.5 4.5'
											}
										/>
									</g>
								)
							}
							const suspect = commit >= step.from && commit <= step.to
							return (
								<circle
									key={commit}
									cx={x}
									r={suspect ? 5 : 2.5}
									className={suspect ? 'suspect' : 'cleared'}
								/>
							)
						})}
					</g>
				))}
				<path className="found" d="M420 194V224" />
			</svg>
			<figcaption>
				<span>4.1.2 worked</span>
				<strong>Broke in “Skip zero-length parts”</strong>
				<span>4.2.0 didn’t</span>
			</figcaption>
		</figure>
	)
}

const askings = [
	'require() of ES Module not supported',
	'Cannot use import statement outside a module',
	'ESM???',
	'Jest can’t find the package after upgrade',
	'exports is not defined in ES module scope',
	'Please bring back CommonJS',
	'[Bug] default is not a function',
	'Works in Vite, breaks in our Lambda',
] as const

function Converging() {
	return (
		<div css={convergeCss}>
			<ul css={askingsCss}>
				{askings.map((asking) => (
					<li key={asking}>{asking}</li>
				))}
			</ul>
			<svg
				viewBox="0 0 200 400"
				preserveAspectRatio="none"
				aria-hidden="true"
				css={currentCss}
			>
				{askings.map((asking, i) => (
					<path
						key={asking}
						d={`M0 ${i * 50 + 25}C110 ${i * 50 + 25} 90 200 200 200`}
					/>
				))}
			</svg>
			<div css={docCss}>
				<p className="file">Installation guide</p>
				<h3>Using this from CommonJS</h3>
				<p>
					Version 4 ships as ES modules. On Node 22.12 and later, a plain
					require works. On anything older, load it with a dynamic import:
				</p>
				<code>const lib = await import('uploads')</code>
				<p>
					Seeing “default is not a function” in Jest? Your transform is
					rewriting the import. Here’s the two-line fix.
				</p>
			</div>
		</div>
	)
}

const release = [
	{
		kind: 'Changed',
		line: 'retry stops on a 401. If you relied on the old behavior, pass retryOn: [401].',
		note: 'That one-line migration was run against four projects that depend on you before it went in the notes.',
	},
	{
		kind: 'Fixed',
		line: 'Empty files survive a multipart upload again. Found by Sunniva.',
		note: 'Sunniva never opened a pull request. She wrote a nine-line reproduction, and that’s a contribution, so she’s in the credits.',
	},
	{
		kind: 'Added',
		line: 'Cached path lookups on Windows, by Marloes. Her first contribution.',
		note: 'You heard about her pull request on day two, with the CI hiccup already explained to her. First-timers who wait three weeks don’t come back.',
	},
	{
		kind: 'Thanks',
		line: 'To Tomas and 30 other sponsors.',
		note: 'Tomas has sent $5 a month for four years. There’s a note to him in your drafts, saying what his money covered.',
	},
] as const

const rules = [
	{
		rule: '“I look at the repo on Wednesdays and Sundays. Only a security report can interrupt dinner.”',
		result:
			'Everyone who files on a Monday hears when you’ll be around. You get one email on each of your days, shortest decision first.',
	},
	{
		rule: '“Never close an issue just because it’s old.”',
		result:
			'Old reports get run against the latest release. The fixed ones close with the version that fixed them. The real ones stay open, now with proof.',
	},
	{
		rule: '“If a thread turns nasty, lock it and hand it to Mirela. I don’t need to read it.”',
		result:
			'Mirela gets the thread and your code of conduct. You get two sentences, and the insults stay on the server.',
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="open-source"
				layout="stack"
				action="Start with your oldest issues"
				lead="Of the 214 issues that piled up while you were away, three need a maintainer’s call. Teach your agent your project’s rules once. Kody keeps it sorting duplicates, testing reports and drafting replies between releases."
				visual={<Tide />}
			/>

			<ForSection
				title="“Broken after the update, please fix ASAP”"
				lead="No version, no stack trace, no code. Usually you’d spend the next hour asking questions and building a sandbox. This time you open a branch with a failing test."
			>
				<div css={reproCss}>
					<div css={reproCopyCss}>
						<h3>The questions get asked kindly, once</h3>
						<p>
							Which version, which runtime, what did you expect. The reporter
							gets a sandbox with your library already installed and is asked to
							break it there.
						</p>
						<h3>Then the bug gets cornered</h3>
						<p>
							If it breaks, it’s cut down until nothing can be removed. The test
							runs back through your history until one commit is left standing.
						</p>
						<h3>And sometimes there’s no bug</h3>
						<p>
							The reporter hears what was really wrong, with the fix for their
							setup, and you never see it.
						</p>
					</div>
					<div css={evidenceCss}>
						<Bisect />
						<pre css={codeCss}>
							{`test('keeps empty files', async () => {
  const form = new FormData()
  form.append('f', new File([], 'a.csv'))
  const parts = await encode(form)
  expect(parts).toHaveLength(1) // got 0
})`}
						</pre>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="Eight titles, one question, and nobody found #2210"
				lead="You’ve typed “duplicate of” so often your keyboard suggests it. Every asker gets their answer in the thread, then the docs get the paragraph they were missing, opened as a pull request in your voice."
			>
				<Converging />
				<p css={afterCss}>
					If two more people ask after it’s merged, the paragraph is the
					problem, and you get a better one to review. Discord questions count
					toward the same tally, so good answers stop scrolling away.
				</p>
			</ForSection>

			<ForSection
				title="Release notes that remember who helped"
				lead="You tag the release. The notes are already drafted from what was merged, sorted by who’ll be affected, with the people in them."
			>
				<div css={releaseCss}>
					<p css={versionCss}>5.0.0</p>
					<ul>
						{release.map((entry) => (
							<li key={entry.kind} css={entryCss}>
								<h3>{entry.kind}</h3>
								<p className="line">{entry.line}</p>
								<p className="note">{entry.note}</p>
							</li>
						))}
					</ul>
				</div>
			</ForSection>

			<section css={awayCss}>
				<div css={[wrapCss, awayInnerCss]}>
					<div css={awayHeadCss}>
						<h2>Take August off</h2>
						<p>
							You’re allowed to love a project and close the laptop. Write down
							how you want it looked after, in the words you’d use with a
							co-maintainer, and it holds when you’re gone. Nothing goes out
							under your name unless you’ve said it can.
						</p>
					</div>
					<ul css={rulesCss}>
						{rules.map((item) => (
							<li key={item.rule}>
								<h3>{item.rule}</h3>
								<p>{item.result}</p>
							</li>
						))}
					</ul>
				</div>
			</section>

			<ForSection
				title="One maintainer’s judgment, where four bots used to be"
				lead="Each bot in the repo knows one trick and none of them have read your contributing guide. Yours is built from it. It’s your code, so when the project changes its mind, you change a sentence."
			>
				<ForLedger
					rows={[
						{
							name: 'Dosu',
							price: 'Pro: $16/month ($192 billed upfront)',
							job: 'Answers on issues, docs that keep up with the code',
							instead:
								'Answers that follow your labels, your tone and your list of things never to promise.',
						},
						{
							name: 'kapa.ai',
							job: 'An “Ask AI” box for docs, plus Slack and Discord bots',
							instead:
								'Discord, docs and issues share one memory, and a repeated question becomes a docs pull request.',
						},
						{
							name: 'Headway',
							price: 'Pro: $29/month',
							job: 'A public changelog page on your own domain',
							instead:
								'A changelog written from your merged pull requests, crediting reporters as well as committers.',
						},
						{
							name: 'The stale action',
							job: 'By default, labels a quiet issue after 60 days and closes it 7 days later',
							instead:
								'Every quiet issue gets re-tested on the current release before anyone decides its fate.',
						},
					]}
					keep={[
						'GitHub',
						'npm, PyPI or crates.io',
						'Your CI',
						'Discord',
						'GitHub Sponsors',
						'Open Collective',
					]}
					keepNote="Contributors keep filing, forking and chatting exactly where they do today. Your code, your packages and your sponsors’ money stay put, and Kody works through the accounts you connect."
					sources={[
						{ label: 'Dosu', href: 'https://dosu.dev/pricing' },
						{ label: 'Headway', href: 'https://headwayapp.co' },
						{ label: 'kapa.ai', href: 'https://www.kapa.ai/pricing' },
						{
							label: 'actions/stale',
							href: 'https://github.com/actions/stale',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="open-source"
				title="Hand over the 50 issues you’ve been avoiding"
				prompt="I maintain an open source library on GitHub. Read my contributing guide and docs, then go through my 50 oldest open issues. Tell me which are duplicates, which the docs already answer, and which still break on the latest release, with a failing test for each. Draft the replies in my voice and show me first. Give me a short list of the ones only I can decide."
			/>
		</ForPage>
	)
}

const washIn = keyframes({
	from: {
		transform: 'translate(var(--sea-x), var(--sea-y)) rotate(var(--sea-turn))',
	},
})
const recede = keyframes({ from: { transform: 'translateY(0)' } })
const backwash = keyframes({
	from: { transform: 'translateY(-8px)', opacity: 0 },
	'60%': { transform: 'translateY(6px)', opacity: 1 },
})
const surface = keyframes({ from: { opacity: 0 } })

const beachCss: CSSObject = {
	'--ink': 'light-dark(oklch(0.27 0.03 230), oklch(0.94 0.01 215))',
	'--sand': 'light-dark(oklch(0.925 0.022 82), oklch(0.315 0.018 235))',
	'--wet': 'light-dark(oklch(0.84 0.026 88), oklch(0.265 0.024 235))',
	position: 'relative',
	containerType: 'inline-size',
	overflow: 'hidden',
	borderRadius: '14px',
	color: 'var(--ink)',
	background:
		'linear-gradient(var(--wet) 0 34%, color-mix(in oklab, var(--wet), var(--sand) 55%) 58%, var(--sand) 76%)',
	'&[data-tide=high]': {
		'& .water': { transform: 'translateY(0)' },
		'& .tag': { opacity: 0 },
		// Still there, somewhere under all that.
		'& .yours': { opacity: 0.1, transform: 'translateY(2rem)' },
		'& i': {
			transform:
				'translate(var(--sea-x), var(--sea-y)) rotate(var(--sea-turn))',
			transitionDelay: '0s',
		},
	},
}
const waterCss: CSSObject = {
	position: 'absolute',
	inset: 0,
	background:
		'linear-gradient(0deg, oklch(.39 .07 222), oklch(.28 .065 235) 12rem)',
	transform: 'translateY(calc(-100% + 8.5rem))',
	transition: 'transform 1.5s cubic-bezier(.45, 0, .2, 1)',
	animation: `${recede} 1.9s cubic-bezier(.45, 0, .2, 1) .3s backwards`,
	'& svg': {
		position: 'absolute',
		top: 'calc(100% - 1px)',
		overflow: 'visible',
		left: 0,
		width: '100%',
		height: 'clamp(2rem, 6cqw, 4.5rem)',
	},
	'& .deep': { fill: 'oklch(0.39 0.07 222)' },
	'& .foam': {
		fill: 'none',
		stroke: 'light-dark(oklch(0.99 0.01 205), oklch(0.72 0.05 215))',
		strokeWidth: 3,
		strokeLinecap: 'round',
		opacity: 0.7,
		animation: `${backwash} 1.25s 1.45s backwards`,
	},
	'& .wash': { fill: 'light-dark(oklch(0.97 0.01 205), oklch(0.62 0.05 215))' },
	'@container (max-width: 640px)': {
		transform: 'translateY(calc(-100% + 11rem))',
	},
}
const seaTextCss: CSSObject = {
	position: 'relative',
	zIndex: 1,
	display: 'flex',
	flexWrap: 'wrap',
	justifyContent: 'space-between',
	alignItems: 'start',
	gap: spacing.md,
	minHeight: '8.5rem',
	boxSizing: 'border-box',
	padding: `${spacing.lg} clamp(${spacing.md}, 3cqw, ${spacing.xl})`,
	color: 'oklch(0.97 0.012 210)',
	'& .count': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.5rem, 3.2cqw, 2.3rem)',
		fontWeight: 700,
		lineHeight: 1.2,
		letterSpacing: '-0.02em',
	},
	'@container (max-width: 640px)': { minHeight: '11rem' },
}
const linesCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	gap: spacing.md,
	paddingTop: `calc(${spacing.xl} * 2)`,
	paddingInline: `clamp(${spacing.md}, 3cqw, ${spacing.xl})`,
	'& .tag': {
		fontSize: '.95rem',
		transition: 'opacity .4s ease',
		animation: `${surface} .6s ease 1.8s backwards`,
	},
	'& b': { fontVariantNumeric: 'tabular-nums' },
}
const bandCss: CSSObject = {
	'--unit': '1cqw',
	position: 'relative',
	'@container (max-width: 640px)': { '--unit': '1.45cqw' },
}
const ticketCss: CSSObject = {
	position: 'absolute',
	width: 'calc(2.1 * var(--unit))',
	height: 'calc(1.5 * var(--unit))',
	marginLeft: 'calc(-1.05 * var(--unit))',
	borderRadius: 'calc(.25 * var(--unit))',
	transform: 'rotate(var(--turn))',
	boxShadow: '0 1px 1.5px oklch(0.2 0.03 230 / .45)',
	transition: 'transform 1.3s cubic-bezier(.4, 0, .15, 1) var(--wait)',
	animation: `${washIn} 1.5s cubic-bezier(.4, 0, .15, 1) calc(.4s + var(--wait)) backwards`,
	// Two lines of a title nobody has time to read.
	'&::before': {
		content: '""',
		position: 'absolute',
		inset: '26% 38% auto 14%',
		height: '14%',
		background: 'oklch(0.3 0.04 230 / .65)',
		boxShadow: '0 calc(.5 * var(--unit)) oklch(0.3 0.04 230 / .35)',
	},
}
const yoursCss: CSSObject = {
	transition: 'opacity 1s ease, transform 1.2s ease',
	position: 'relative',
	marginTop: spacing.md,
	display: 'grid',
	gridTemplateColumns: '1.05fr 1.15fr 1fr',
	gap: spacing.md,
	alignItems: 'start',
	padding: `${spacing.lg} clamp(${spacing.md}, 3cqw, ${spacing.xl}) ${spacing.xl}`,
	'& li': {
		padding: `${spacing.md} ${spacing.lg}`,
		borderRadius: '6px',
		background: 'light-dark(oklch(0.995 0.003 210), oklch(.21 .028 225))',
		color: 'var(--ink)',
		boxShadow: '0 10px 22px -12px oklch(0.2 0.03 230 / .6)',
		fontSize: '.95rem',
		lineHeight: 1.45,
	},
	'& li:nth-of-type(1)': { transform: 'rotate(-.8deg)' },
	'& li:nth-of-type(2)': { transform: 'translateY(.5rem) rotate(.5deg)' },
	'& li:nth-of-type(3)': { transform: 'rotate(1.1deg)' },
	'& .ref': {
		color: 'light-dark(oklch(0.5 0.13 42), oklch(.8 .107 45))',
		fontWeight: 650,
	},
	'& h2': {
		fontSize: '1.2rem',
		fontWeight: 680,
		lineHeight: 1.25,
		paddingBlock: spacing.xs,
	},
	'@container (max-width: 760px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		'& li:nth-of-type(n)': { transform: 'none' },
	},
}

const reproCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const reproCopyCss: CSSObject = {
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': {
		color: colors.textMuted,
		paddingBlock: `${spacing.xs} ${spacing.lg}`,
	},
}
const evidenceCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.xl,
}
const bisectCss: CSSObject = {
	'& svg': { display: 'block', width: '100%', height: 'auto' },
	'& .range': { fill: 'var(--for-panel)' },
	'& .suspect': { fill: 'var(--for-accent)' },
	'& .cleared': { fill: colors.textMuted, opacity: 0.5 },
	'& .pass circle': { fill: 'oklch(0.5 0.1 165)' },
	'& .fail circle': { fill: 'oklch(0.54 0.16 38)' },
	'& .pass path, & .fail path': {
		fill: 'none',
		stroke: 'white',
		strokeWidth: 2.5,
		strokeLinecap: 'round',
	},
	'& .found': { stroke: 'oklch(0.62 0.16 40)', strokeWidth: 2.5 },
	'& figcaption': {
		display: 'flex',
		flexWrap: 'wrap',
		justifyContent: 'space-between',
		gap: `${spacing.xs} ${spacing.md}`,
		fontSize: '.95rem',
		color: colors.textMuted,
	},
	'& strong': { color: colors.text, fontWeight: 650 },
	'@media (max-width: 640px)': {
		'& strong': { order: -1, width: '100%' },
	},
}
const codeCss: CSSObject = {
	margin: 0,
	padding: spacing.lg,
	overflowX: 'auto',
	borderRadius: '6px',
	background: 'oklch(0.27 0.035 230)',
	color: 'oklch(0.94 0.015 210)',
	fontFamily: typography.fontFamilyMono,
	fontSize: '.88rem',
	lineHeight: 1.65,
	'@media (max-width: 640px)': { padding: spacing.md, fontSize: '13px' },
}

const convergeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'auto minmax(4rem, 1fr) minmax(0, 27rem)',
	alignItems: 'center',
	'@media (max-width: 860px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.lg,
	},
}
const askingsCss: CSSObject = {
	display: 'grid',
	gridAutoRows: '3.25rem',
	'& li': {
		display: 'flex',
		alignItems: 'center',
		paddingRight: spacing.md,
		fontWeight: 550,
	},
	'@media (max-width: 860px)': {
		gridAutoRows: 'auto',
		'& li': {
			paddingBlock: spacing.sm,
			borderBottom: '1px solid var(--for-line)',
		},
	},
}
const currentCss: CSSObject = {
	width: '100%',
	height: 0,
	minHeight: '100%',
	'& path': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 1.5,
		vectorEffect: 'non-scaling-stroke',
	},
	'@media (max-width: 860px)': { display: 'none' },
}
const docCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	padding: `${spacing.xl} clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	background: 'var(--for-paper)',
	boxShadow: '0 18px 40px -28px oklch(0.2 0.03 230 / .7)',
	'& .file': {
		fontFamily: typography.fontFamilyMono,
		fontSize: '.88rem',
		color: colors.textMuted,
	},
	'& h3': { fontSize: '1.5rem', fontWeight: 680, lineHeight: 1.2 },
	'& code': {
		fontFamily: typography.fontFamilyMono,
		fontSize: '.85rem',
		overflowWrap: 'anywhere',
		color: 'var(--for-accent)',
	},
}
const afterCss: CSSObject = { maxWidth: '42rem', fontSize: '1.05rem' }

const releaseCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.lg,
}
const versionCss: CSSObject = {
	fontFamily: 'var(--font-display)',
	fontSize: 'clamp(5rem, 17vw, 13rem)',
	fontWeight: 760,
	lineHeight: 0.8,
	letterSpacing: '-0.06em',
	fontVariantNumeric: 'tabular-nums',
	color: 'var(--for-accent)',
	paddingBottom: spacing.lg,
}
const entryCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '6rem minmax(0, 1.25fr) minmax(0, 1fr)',
	gap: `${spacing.sm} clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	paddingBlock: spacing.lg,
	alignItems: 'baseline',
	'& h3': { fontSize: '1rem', fontWeight: 650, color: 'var(--for-accent)' },
	'& .line': { fontSize: '1.25rem', fontWeight: 600, lineHeight: 1.4 },
	'& .note': { color: colors.textMuted },
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

const awayCss: CSSObject = {
	background: 'oklch(0.33 0.062 224)',
	color: 'oklch(0.96 0.012 210)',
}
const awayInnerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.35fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	paddingBlock: `clamp(${spacing['2xl']}, 9vw, calc(${spacing['2xl']} * 2.5))`,
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const awayHeadCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& h2': {
		fontSize: 'clamp(2.8rem, 6.5vw, 5rem)',
		fontWeight: 740,
		lineHeight: 0.98,
		letterSpacing: '-0.04em',
	},
	'& p': { fontSize: '1.12rem', color: 'oklch(0.88 0.03 210)' },
}
const rulesCss: CSSObject = {
	display: 'grid',
	gap: spacing['2xl'],
	'& h3': {
		fontSize: 'clamp(1.3rem, 2.2vw, 1.65rem)',
		fontWeight: 600,
		lineHeight: 1.3,
		color: 'oklch(0.89 0.1 92)',
		paddingBottom: spacing.sm,
	},
	'& p': { color: 'oklch(0.9 0.02 210)', maxWidth: '36rem' },
}
