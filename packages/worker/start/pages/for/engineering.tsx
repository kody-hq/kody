/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.5 0.17 32)', 'oklch(0.77 0.13 42)'],
	paper: ['oklch(0.975 0.006 235)', 'oklch(0.21 0.018 250)'],
	panel: ['oklch(0.935 0.014 235)', 'oklch(0.255 0.022 250)'],
}

/** One color per branch, shared by every graph on the page. */
const lanes = {
	deps: 'light-dark(oklch(0.5 0.15 252), oklch(0.76 0.12 245))',
	flaky: 'light-dark(oklch(0.54 0.18 32), oklch(0.75 0.15 40))',
	release: 'light-dark(oklch(0.48 0.1 165), oklch(0.78 0.12 165))',
	handoff: 'light-dark(oklch(0.52 0.11 75), oklch(0.82 0.13 85))',
} as const

const heroBranches = [
	{
		name: 'chore/deps',
		detail: '10 merged on green, 1 to read',
		color: lanes.deps,
		from: 60,
		to: 450,
		y: 90,
		dots: [180, 255, 330],
	},
	{
		name: 'fix/flaky-coupon',
		detail: 'Fails only after 5 p.m. Found it.',
		color: lanes.flaky,
		from: 270,
		to: 640,
		y: 310,
		dots: [390, 455, 520],
	},
	{
		name: 'docs/release-notes',
		detail: 'PR titles, turned into sentences',
		color: lanes.release,
		from: 590,
		to: 1000,
		y: 90,
		dots: [710, 795, 880],
	},
	{
		name: 'ops/handoff',
		detail: '14 pages, one noisy alert, one fix',
		color: lanes.handoff,
		from: 700,
		to: 1070,
		y: 310,
		dots: [820, 950],
	},
] as const

const people = [
	{ who: 'JO', work: 'Offline cart', x: 215, labelY: 168 },
	{ who: 'PR', work: 'Guest checkout', x: 500, labelY: 246 },
	{ who: 'AK', work: 'Tax engine', x: 795, labelY: 168 },
	{ who: 'JO', work: 'Search, rewritten', x: 940, labelY: 246 },
] as const

const graphTitle =
	'A git graph. People commit features to main while agents carry dependency bumps, a flaky test, release notes and an on-call handoff on branches that merge back.'

function WideGraph() {
	return (
		<svg
			viewBox="0 24 1100 354"
			role="img"
			aria-label={graphTitle}
			css={[graphCss, wideOnlyCss]}
		>
			<path d="M4 200H1096" className="main" />
			{heroBranches.map((branch) => (
				<g
					key={branch.name}
					style={{ '--lane': branch.color } as CSSProperties}
				>
					<path
						className="branch"
						d={`M${branch.from} 200C${branch.from + 48} 200 ${branch.from + 36} ${branch.y} ${branch.from + 90} ${branch.y}H${branch.to - 90}C${branch.to - 36} ${branch.y} ${branch.to - 48} 200 ${branch.to} 200`}
					/>
					{branch.dots.map((x) => (
						<circle key={x} cx={x} cy={branch.y} r="8" className="dot" />
					))}
					<circle cx={branch.to} cy="200" r="10" className="merge" />
					<text
						x={branch.from + 86}
						y={branch.y < 200 ? 44 : 346}
						className="name"
					>
						{branch.name}
					</text>
					<text x={branch.from + 86} y={branch.y < 200 ? 67 : 369}>
						{branch.detail}
					</text>
				</g>
			))}
			{people.map((person) => (
				<g key={person.work}>
					<circle cx={person.x} cy="200" r="19" className="person" />
					<text x={person.x} y="205" className="initials">
						{person.who}
					</text>
					<text x={person.x} y={person.labelY} className="work">
						{person.work}
					</text>
				</g>
			))}
			<text x="4" y="234" className="name">
				main
			</text>
		</svg>
	)
}

/** The same history read top to bottom, for narrow screens. */
function TallGraph() {
	return (
		<svg
			viewBox="0 0 350 616"
			role="img"
			aria-label={graphTitle}
			css={[graphCss, tallOnlyCss]}
		>
			<path d="M20 4V612" className="main" />
			{heroBranches.map((branch, index) => {
				const top = 8 + index * 150
				return (
					<g
						key={branch.name}
						style={{ '--lane': branch.color } as CSSProperties}
					>
						<path
							className="branch"
							d={`M20 ${top}C20 ${top + 26} 66 ${top + 12} 66 ${top + 40}V${top + 66}C66 ${top + 94} 20 ${top + 80} 20 ${top + 106}`}
						/>
						<circle cx="66" cy={top + 42} r="7" className="dot" />
						<circle cx="66" cy={top + 64} r="7" className="dot" />
						<text x="88" y={top + 47} className="name">
							{branch.name}
						</text>
						<text x="88" y={top + 69}>
							{branch.detail}
						</text>
						<circle cx="20" cy={top + 106} r="8" className="merge" />
						<circle cx="20" cy={top + 128} r="16" className="person" />
						<text x="20" y={top + 133} className="initials">
							{people[index]?.who}
						</text>
						<text x="48" y={top + 133} className="work start">
							{people[index]?.work}
						</text>
					</g>
				)
			})}
		</svg>
	)
}

function Diff(props: { file: string; lines: ReadonlyArray<string> }) {
	return (
		<figure css={diffCss}>
			<figcaption>{props.file}</figcaption>
			{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard */}
			<pre tabIndex={0}>
				<code>
					{props.lines.map((line) => (
						<span
							key={line}
							className={
								line.startsWith('+')
									? 'add'
									: line.startsWith('-')
										? 'cut'
										: undefined
							}
						>
							{line}
							{'\n'}
						</span>
					))}
				</code>
			</pre>
		</figure>
	)
}

/** CI runs of one test by Denver hour. `x` failed, `o` passed, `.` no run. */
const couponRuns = [
	['Mon', 'oo.ooo.ooxx.'],
	['Tue', 'o.oooo.oox.x'],
	['Wed', '.ooo.oooo.x.'],
	['Thu', 'ooo.oo.ooxxx'],
	['Fri', 'o.oo.ooo.x..'],
] as const
const runHours = ['8a', '', '10a', '', '12p', '', '2p', '', '', '5p', '', '7p']

const releaseNotes = [
	{
		title: 'fix: null guard in cart reducer (#4121)',
		note: 'A cart holding a deleted product no longer opens to a blank page. Four people wrote in about this one, and their replies are drafted.',
	},
	{
		title: 'feat: idem keys on refund endpoint (#4098)',
		note: 'Refund requests can be retried safely. Send an Idempotency-Key and the second call returns the first refund.',
	},
	{
		title: 'chore: rm legacy export job (#4133)',
		note: 'The old CSV export is gone, as announced in June. Reports has the same columns.',
	},
] as const

const pages = [
	['disk-usage-high', 9, 'Cleared itself every time'],
	['checkout-latency', 3, 'Rolled back once, issue open'],
	['webhook-retries', 2, 'Vendor outage, closed'],
] as const

type Branch = {
	name: string
	color: string
	title: string
	body: string
	artifact: ReactNode
	who: string
	merge: string
	stacked?: boolean
}

function BranchStory(props: { branch: Branch }) {
	const { branch } = props
	return (
		<li css={branchCss} style={{ '--lane': branch.color } as CSSProperties}>
			<svg
				viewBox="0 0 64 80"
				preserveAspectRatio="none"
				aria-hidden="true"
				className="fork"
			>
				<path d="M0 0C0 48 64 28 64 80" />
			</svg>
			<span aria-hidden="true" className="lane" />
			<svg
				viewBox="0 0 64 80"
				preserveAspectRatio="none"
				aria-hidden="true"
				className="join"
			>
				<path d="M64 0C64 52 0 32 0 80" />
			</svg>
			<p css={branchNameCss}>{branch.name}</p>
			<div css={[branchBodyCss, branch.stacked ? stackedCss : undefined]}>
				<div css={branchCopyCss}>
					<h3>{branch.title}</h3>
					<p>{branch.body}</p>
				</div>
				{branch.artifact}
			</div>
			<p css={mergeCss}>
				<span aria-hidden="true">{branch.who}</span>
				{branch.merge}
			</p>
		</li>
	)
}

const changes = [
	{ key: 'patch-bumps', label: 'Patch and minor bumps', auto: true },
	{ key: 'flaky-quarantine', label: 'Quarantining a flaky test', auto: true },
	{ key: 'release-notes', label: 'Release notes', auto: false },
	{ key: 'alert-thresholds', label: 'Alert thresholds', auto: false },
	{ key: 'major-versions', label: 'Major versions', auto: false },
] as const

function listFor(keys: ReadonlyArray<string>) {
	return keys.length
		? `[\n${keys.map((key) => `  '${key}',`).join('\n')}\n]`
		: '[]'
}

function MergeRules() {
	const [auto, setAuto] = useState<ReadonlyArray<string>>(
		changes.filter((change) => change.auto).map((change) => change.key),
	)
	const ask = changes
		.map((change) => change.key)
		.filter((key) => !auto.includes(key))
	return (
		<div css={rulesCss}>
			<ul css={gatesCss}>
				{changes.map(({ key, label }) => {
					const merges = auto.includes(key)
					return (
						<li key={key}>
							<div className="what">
								<h3>{label}</h3>
								<p>
									{merges
										? 'Merges once CI is green'
										: 'Waits for a code owner'}
								</p>
							</div>
							<Button
								size="sm"
								variant="secondary"
								aria-label={`${merges ? 'Make it ask' : 'Let it merge'}: ${label}`}
								onClick={() =>
									setAuto(
										merges
											? auto.filter((other) => other !== key)
											: [...auto, key],
									)
								}
							>
								{merges ? 'Make it ask' : 'Let it merge'}
							</Button>
							<span
								aria-hidden="true"
								className={merges ? 'track open' : 'track'}
							>
								<i />
							</span>
						</li>
					)
				})}
			</ul>
			<figure css={[diffCss, policyCss]}>
				<figcaption>merge-policy.ts</figcaption>
				{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard */}
				<pre tabIndex={0}>
					<code>
						{`export const mergeOnGreen = ${listFor(
							changes
								.map((change) => change.key)
								.filter((key) => auto.includes(key)),
						)}\n\nexport const askACodeOwner = ${listFor(ask)}`}
					</code>
				</pre>
			</figure>
		</div>
	)
}

const packageParts = [
	{
		title: 'It borrows your logins',
		body: 'The package asks for GitHub and PagerDuty by name. The tokens stay in Kody, so nothing sensitive lands in the repo or in somebody’s .env from two laptops ago.',
		code: `"credentials": {
  "github": {
    "description": "Runs and PRs"
  },
  "pagerduty": {
    "description": "Last shift"
  }
},`,
	},
	{
		title: 'Monday at nine, it writes the handoff',
		body: 'A schedule lives next to the code it runs. Change the rotation day in a pull request and git blame will tell you who did.',
		code: `"jobs": {
  "handoff": {
    "entry": "./src/handoff.ts",
    "schedule": {
      "type": "cron",
      "expression": "0 9 * * 1"
    },
    "timezone": "America/Denver"
  }
},`,
	},
	{
		title: 'A red build on main wakes it up',
		body: 'GitHub calls the webhook. The package checks whether that test has failed before on an unrelated diff, and only bothers a person or an agent when there’s something to look at.',
		code: `"webhooks": [
  {
    "name": "ci-failed",
    "export": "./triage-failure"
  }
]`,
	},
] as const

const diffCss: CSSObject = {
	minWidth: 0,
	overflow: 'hidden',
	borderRadius: '.5rem',
	background: colors.surface,
	color: colors.text,
	border: '1px solid var(--for-line)',
	fontFamily: typography.fontFamilyMono,
	fontSize: '.84rem',
	lineHeight: 1.7,
	'& figcaption': {
		padding: `${spacing.sm} ${spacing.md}`,
		borderBottom: '1px solid var(--for-line)',
		color: colors.textMuted,
	},
	'& pre': {
		margin: 0,
		paddingBlock: spacing.sm,
		overflowX: 'auto',
		fontFamily: 'inherit',
	},
	'& code': { display: 'block', width: 'max-content', minWidth: '100%' },
	'& code > span': { display: 'block', paddingInline: spacing.md },
	'& .add': {
		background: 'light-dark(oklch(0.93 0.06 155), oklch(0.34 0.06 160))',
	},
	'& .cut': {
		background: 'light-dark(oklch(0.93 0.04 25), oklch(0.34 0.06 25))',
	},
}
const evidenceCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	minWidth: 0,
}
const runsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '2.4rem repeat(12, minmax(0, 1fr))',
	gap: spacing.xs,
	alignItems: 'center',
	fontSize: '.82rem',
	color: colors.textMuted,
	'& i': {
		aspectRatio: '1.25',
		borderRadius: '.2rem',
		border: '1px solid var(--for-line)',
	},
	'& .o': {
		background: 'light-dark(oklch(0.84 0.03 235), oklch(0.4 0.03 245))',
		borderColor: 'transparent',
	},
	'& .x': { background: 'var(--lane)', borderColor: 'transparent' },
}
const notesCss: CSSObject = {
	'& > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)',
		gap: `${spacing.xs} ${spacing.xl}`,
		paddingBlock: spacing.md,
		borderTop: '1px solid var(--for-line)',
		'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& dt': {
		fontFamily: typography.fontFamilyMono,
		fontSize: '.84rem',
		lineHeight: 1.8,
		color: colors.textMuted,
		overflowWrap: 'anywhere',
	},
	'& dd': { fontSize: '1.05rem' },
}
const tallyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& li': { display: 'grid', gap: spacing.xs },
	'& b': {
		fontFamily: typography.fontFamilyMono,
		fontSize: '.88rem',
		fontWeight: 600,
	},
	'& .marks': { display: 'flex', gap: spacing.xs, height: '1.6rem' },
	'& i': { width: '.5rem', borderRadius: '1rem', background: 'var(--lane)' },
	'& p': { fontSize: '.92rem', color: colors.textMuted },
}

const branches: ReadonlyArray<Branch> = [
	{
		name: 'chore/deps',
		color: lanes.deps,
		title: 'Eleven bumps, and you read one of them',
		body: 'Ten were patch releases, so they went through together once the build was green. The eleventh was a major version. Its changelog says the locale prop is gone, and you pass that prop in two files, so both files are already fixed in the same pull request.',
		artifact: (
			<Diff
				file="src/booking/calendar.tsx"
				lines={[
					'  <DateGrid',
					'    month={month}',
					'-   locale={locale}',
					'+   format={{ locale }}',
					'    onSelect={pickDate}',
					'  />',
				]}
			/>
		),
		who: 'PR',
		merge: 'Priya read six lines and merged.',
	},
	{
		name: 'fix/flaky-coupon',
		color: lanes.flaky,
		title: 'The test everybody reruns',
		body: 'Somebody says “oh, that one, just rerun it” about twice a week. Lay every run out by the hour it started and the test isn’t random at all. It breaks at 5 p.m. in Denver, when UTC rolls over to tomorrow and the coupon expires early. By the next morning’s rerun it’s green.',
		artifact: (
			<div css={evidenceCss}>
				<div
					css={runsCss}
					role="img"
					aria-label="A week of test runs by hour. Every run before 5 p.m. passed and every run after 5 p.m. failed."
				>
					{couponRuns.map(([day, runs]) => [
						<span key={day}>{day}</span>,
						...Array.from(runs, (run, hour) => (
							<i
								key={`${day}-${hour}`}
								className={run === '.' ? undefined : run}
							/>
						)),
					])}
					<span />
					{runHours.map((hour, index) => (
						<span key={index}>{hour}</span>
					))}
				</div>
				<Diff
					file="test/coupon.test.ts"
					lines={[
						'- const today = utcDate(new Date())',
						'+ const today = storeDate(now)',
					]}
				/>
			</div>
		),
		who: 'AK',
		merge: 'Amir approved it and stopped blaming the runner.',
	},
	{
		name: 'docs/release-notes',
		color: lanes.release,
		title: 'Release notes from people who write “fix: null guard”',
		body: 'Nobody wants to be asked on a Thursday afternoon what #4121 actually did. The tag goes out, the merged pull requests and the support tickets behind them get read, and a draft comes back that a customer could follow.',
		artifact: (
			<dl css={notesCss}>
				{releaseNotes.map((entry) => (
					<div key={entry.title}>
						<dt>{entry.title}</dt>
						<dd>{entry.note}</dd>
					</div>
				))}
			</dl>
		),
		who: 'JO',
		merge: 'Jonas changed one word and shipped 2.14.',
		stacked: true,
	},
	{
		name: 'ops/handoff',
		color: lanes.handoff,
		title: 'The next person on call knows what you know',
		body: 'Usually the pager moves on Monday and the context stays in last week’s Slack threads. Here the shift gets written up from the pages themselves, with what was tried and what’s still open. Nine of fourteen were one disk alert that always cleared itself, so the fix to the alert comes with the notes.',
		artifact: (
			<ul css={tallyCss}>
				{pages.map(([alert, count, outcome]) => (
					<li key={alert}>
						<b>
							{alert}, {count} pages
						</b>
						<span aria-hidden="true" className="marks">
							{Array.from({ length: count }, (_, index) => (
								<i key={index} />
							))}
						</span>
						<p>{outcome}</p>
					</li>
				))}
			</ul>
		),
		who: 'PR',
		merge: 'Priya merged the new threshold before taking the pager.',
	},
]

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="engineering"
				layout="panorama"
				action="Build a CI bot"
				lead="Ask your AI agent to build a bot with Kody that investigates flaky tests. Start with the failing runs. Then tell it to open a PR when it can reproduce the bug."
				visual={
					<div css={graphStageCss}>
						<div css={historyCss}>
							<WideGraph />
							<TallGraph />
						</div>
					</div>
				}
			/>

			<ForSection
				tone="panel"
				title="Four branches your team didn’t have to start"
				lead="These are the jobs that never make sprint planning and still eat the sprint. Each one shows up as a branch with the work done and the evidence attached."
			>
				<ol css={spineCss}>
					{branches.map((branch) => (
						<BranchStory key={branch.name} branch={branch} />
					))}
				</ol>
			</ForSection>

			<ForSection
				title="You decide what gets near main"
				lead="Branch protection, required checks and CODEOWNERS all still apply. On top of those, the team writes down which chores can merge themselves. Try it with yours."
			>
				<MergeRules />
			</ForSection>

			<ForSection
				tone="panel"
				title="Your platform team fits in a package.json"
				lead="Every chore is a package your team owns, with real code you can read, review and fork. This one covers the handoff and the red builds."
			>
				<div css={packageCss}>
					{packageParts.map((part) => (
						<div key={part.title}>
							<div className="gloss">
								<h3>{part.title}</h3>
								<p>{part.body}</p>
							</div>
							{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard */}
							<pre tabIndex={0}>
								<code>{part.code}</code>
							</pre>
						</div>
					))}
				</div>
			</ForSection>

			<ForSection
				title="The tooling budget, reviewed like a diff"
				lead="Somewhere in your org there’s a bot that asks for standups and a chart that says reviews are slow. Here’s what those subscriptions do, and what your team could own."
			>
				<ForLedger
					rows={[
						{
							name: 'LinearB',
							price: 'Essentials: $29 per user/month, billed annually',
							job: 'Cycle time, review metrics, workflow rules on pull requests',
							instead:
								'The three numbers your team argues about in retro, and a nudge to the reviewer who’s holding things up.',
						},
						{
							name: 'BuildPulse Test Intelligence',
							price: 'Team: $249/month, $2,988 billed yearly',
							job: 'Flaky-test detection, quarantine, coverage',
							instead:
								'A record of every failure on every commit, plus a pull request that fixes the cause.',
						},
						{
							name: 'LaunchNotes',
							price: 'Growth: $799 per month, billed annually, 2 users',
							job: 'Announcements, public roadmap, release communication',
							instead:
								'Notes drafted from merged work and published on your own docs site, in your own voice.',
						},
						{
							name: 'Geekbot',
							price: 'Basic: $2.50 per participant/month on the annual plan',
							job: 'Async standups in Slack',
							instead:
								'A standup written from commits, reviews and tickets. People only add what git can’t see, like being stuck.',
						},
						{
							name: 'Port',
							price: 'Basic: starting at $30 per month/seat, billed annually',
							job: 'Service catalog, scorecards, self-service actions',
							instead:
								'A page that knows who owns each service because it reads CODEOWNERS and the on-call schedule.',
						},
					]}
					keep={[
						'GitHub',
						'Your CI',
						'PagerDuty',
						'Slack',
						'Linear or Jira',
						'Sentry',
						'Datadog',
					]}
					keepNote="Code, builds, pages and tickets stay where your team already looks. Kody listens to them and answers in the same places: a pull request, a thread, a comment on the issue."
					sources={[
						{ label: 'LinearB', href: 'https://linearb.io/pricing' },
						{ label: 'BuildPulse', href: 'https://buildpulse.io/pricing' },
						{ label: 'LaunchNotes', href: 'https://launchnotes.com/pricing' },
						{ label: 'Geekbot', href: 'https://geekbot.com/pricing/' },
						{ label: 'Port', href: 'https://www.port.io/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="engineering"
				title="Start with the test everyone reruns"
				growth="Keep handing off the chores between a commit and a release. Your agent can build the checks, update the docs and bring the decisions back to the pull request."
				prompt="Find tests that passed on a rerun with no code change in the last month of GitHub Actions. Group failures by cause and show me how to reproduce the most common one."
				requirements="Ask which repository, workflows, branches and date range to analyze. Pair runs only when commit, test, environment and relevant inputs match. Count unique failures, link logs and record runtime versions. Separate likely infrastructure problems from test failures and mark guesses."
				testCase="Show one confirmed rerun pair and one passing run after a code change that must be excluded. Give me a local reproduction command and say whether you actually reproduced it. Don’t rerun CI or change the repo."
			/>
		</ForPage>
	)
}

const graphStageCss: CSSObject = {
	padding: `clamp(${spacing.xl},5vw,calc(${spacing.xl} * 2.5)) 0`,
	background: `radial-gradient(circle, var(--for-line) .7px,transparent .9px) 50% 50% / 18px 18px,radial-gradient(ellipse at center, var(--for-paper),var(--for-panel))`,
	'& svg': { marginInline: 'auto' },
	'& text': {
		paintOrder: 'stroke',
		stroke: 'var(--for-paper)',
		strokeWidth: 4,
		strokeLinejoin: 'round',
	},
	'& text.initials': { stroke: 'none' },
}
const across = keyframes({
	from: { clipPath: 'inset(-6px 100% -6px -6px)' },
	to: { clipPath: 'inset(-6px)' },
})
const down = keyframes({
	from: { clipPath: 'inset(-6px -6px 100% -6px)' },
	to: { clipPath: 'inset(-6px)' },
})
// Follow the direction of the commit history in each layout.
const historyCss: CSSObject = {
	maxWidth: '88rem',
	marginInline: 'auto',
	'@media(max-width:900px)': { paddingInline: spacing.md },
	animation: `${across} 1.85s cubic-bezier(.23, .5, .4, 1) backwards`,
	'@media (max-width: 900px)': { animationName: `${down}` },
}
const graphCss: CSSObject = {
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	fontSize: 16,
	'& text': { fill: colors.textMuted },
	'& .name': {
		fill: 'var(--lane, var(--color-text))',
		fontFamily: typography.fontFamilyMono,
		fontWeight: 600,
		fontSize: 17,
	},
	'& .work': { fill: colors.text, fontWeight: 600, textAnchor: 'middle' },
	'& .start': { textAnchor: 'start' },
	'& .initials': {
		fill: 'var(--for-paper)',
		fontSize: 14,
		fontWeight: 700,
		textAnchor: 'middle',
	},
	'& path': { fill: 'none', strokeLinecap: 'round' },
	'& .main': { stroke: colors.text, strokeWidth: 9 },
	'& .branch': { stroke: 'var(--lane)', strokeWidth: 5 },
	'& .dot': {
		fill: 'var(--for-paper)',
		stroke: 'var(--lane)',
		strokeWidth: 5,
	},
	'& .merge': {
		fill: 'var(--lane)',
		stroke: 'var(--for-paper)',
		strokeWidth: 3,
	},
	'& .person': { fill: colors.text },
}
const wideOnlyCss: CSSObject = {
	display: 'block',
	'@media (max-width: 900px)': { display: 'none' },
}
const tallOnlyCss: CSSObject = {
	display: 'none',
	maxWidth: '30rem',
	fontSize: 14.5,
	'& .name': { fontSize: 15 },
	'@media (max-width: 900px)': { display: 'block' },
}

const spineCss: CSSObject = {
	'--fork': 'clamp(1.25rem, 5vw, 4rem)',
	position: 'relative',
	paddingLeft: spacing.lg,
	'&::before': {
		content: '""',
		position: 'absolute',
		insetBlock: 0,
		left: `calc(${spacing.lg} - 4px)`,
		width: 8,
		borderRadius: 8,
		background: colors.text,
	},
}
const advance = keyframes({ from: { scale: '1 0' } })
const branchCss: CSSObject = {
	viewTimelineName: '--branch',
	'@supports (animation-timeline:view())': {
		'& > .lane::after': {
			content: '""',
			position: 'absolute',
			inset: 0,
			background: 'var(--lane)',
			transformOrigin: 'top',
			animation: `${advance} linear both`,
			animationTimeline: '--branch',
			animationRange: 'entry 15% exit 25%',
		},
	},
	position: 'relative',
	paddingLeft: `calc(var(--fork) + clamp(${spacing.md}, 4vw, ${spacing['2xl']}))`,
	paddingBlock: `calc(${spacing['2xl']} + ${spacing.md}) ${spacing.xl}`,
	'& > svg': {
		position: 'absolute',
		left: 0,
		width: 'var(--fork)',
		height: '5rem',
		overflow: 'visible',
	},
	'& > svg path': {
		fill: 'none',
		stroke: 'var(--lane)',
		strokeWidth: 5,
		vectorEffect: 'non-scaling-stroke',
	},
	'& > .fork': { top: 0 },
	'& > .join': { bottom: '3.25rem' },
	'& > .lane': {
		position: 'absolute',
		left: 'calc(var(--fork) - 2.5px)',
		top: '5rem',
		bottom: '8.25rem',
		width: 5,
		background: 'var(--lane)',
		'@supports (animation-timeline:view())': {
			background: 'color-mix(in oklab,var(--lane) 25%,transparent)',
		},
	},
}
const branchNameCss: CSSObject = {
	position: 'relative',
	marginBottom: spacing.md,
	fontFamily: typography.fontFamilyMono,
	fontWeight: 600,
	color: 'var(--lane)',
	// The first commit, sitting on the lane beside the branch name.
	'&::before': {
		content: '""',
		position: 'absolute',
		top: '.8em',
		left: `calc(-1 * clamp(${spacing.md}, 4vw, ${spacing['2xl']}))`,
		boxSizing: 'border-box',
		width: '1.15rem',
		height: '1.15rem',
		border: '4px solid var(--lane)',
		borderRadius: '50%',
		background: 'var(--for-panel)',
		transform: 'translate(-50%, -50%)',
	},
}
const branchBodyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.05fr)',
	gap: `${spacing.lg} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const stackedCss: CSSObject = {
	gridTemplateColumns: 'minmax(0, 1fr)',
	'& > div > p': { maxWidth: '44rem' },
}
const branchCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': {
		fontSize: 'clamp(1.45rem, 2.4vw, 1.8rem)',
		fontWeight: 650,
		lineHeight: 1.15,
	},
	'& p': { color: colors.textMuted },
}
const mergeCss: CSSObject = {
	position: 'relative',
	display: 'flex',
	alignItems: 'center',
	minHeight: '2.5rem',
	marginTop: spacing['2xl'],
	fontWeight: 600,
	'& > span': {
		position: 'absolute',
		left: `calc(-1 * var(--fork) - clamp(${spacing.md}, 4vw, ${spacing['2xl']}))`,
		display: 'grid',
		placeItems: 'center',
		width: '2.5rem',
		height: '2.5rem',
		borderRadius: '50%',
		background: colors.text,
		color: 'var(--for-panel)',
		fontSize: '.85rem',
		fontWeight: 700,
		transform: 'translateX(-50%)',
	},
}

const rulesCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.9fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'center',
	'@media (max-width: 960px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const gatesCss: CSSObject = {
	'--wait': lanes.handoff,
	// Main runs down the right edge; every row is a branch trying to reach it.
	borderRight: `8px solid ${colors.text}`,
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) 8rem minmax(3.5rem, .7fr)',
		alignItems: 'center',
		gap: spacing.md,
		paddingBlock: spacing.md,
		'@media (max-width: 600px)': {
			gridTemplateColumns: 'minmax(0, 1fr) 2.75rem',
			'& .track': { gridColumn: 2, gridRow: '1 / span 2' },
		},
	},
	'& [data-button]': { justifySelf: 'start' },
	'& h3': { fontSize: '1.12rem', fontWeight: 650, lineHeight: 1.3 },
	'& p': { fontSize: '.95rem', color: colors.textMuted },
	'& .track': {
		position: 'relative',
		height: 5,
		borderRadius: '3px 0 0 3px',
		background: 'linear-gradient(to right, var(--wait) 60%, transparent 60%)',
	},
	'& .track.open': { background: lanes.release },
	'& .track i': {
		position: 'absolute',
		top: '50%',
		left: '60%',
		width: '1.25rem',
		height: '1.25rem',
		border: '5px solid var(--wait)',
		borderRadius: '50%',
		background: 'var(--for-paper)',
		transform: 'translate(-50%, -50%)',
		transition: 'left .35s ease',
	},
	'& .track.open i': {
		left: 'calc(100% + 4px)',
		borderColor: lanes.release,
	},
}
const policyCss: CSSObject = {
	'& pre': { minHeight: '15.5rem', padding: spacing.md },
}

const packageCss: CSSObject = {
	'& > div': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.35fr)',
		columnGap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
		'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& .gloss': {
		display: 'grid',
		alignContent: 'start',
		gap: spacing.sm,
		paddingBlock: spacing.lg,
	},
	'& h3': { fontSize: '1.3rem', fontWeight: 650, lineHeight: 1.25 },
	'& p': { color: colors.textMuted },
	'& pre': {
		margin: 0,
		minWidth: 0,
		overflowX: 'auto',
		padding: spacing.lg,
		borderRadius: '.5rem',
		background: 'oklch(0.27 0.03 250)',
		color: 'oklch(0.94 0.01 235)',
		fontFamily: typography.fontFamilyMono,
		fontSize: '.88rem',
		lineHeight: 1.75,
	},
	'@media (min-width: 861px)': {
		// The three fragments read as one file.
		'& > div pre': { borderRadius: 0 },
		'& > div:first-of-type pre': { borderRadius: '.75rem .75rem 0 0' },
		'& > div:last-of-type pre': { borderRadius: '0 0 .75rem .75rem' },
	},
}
