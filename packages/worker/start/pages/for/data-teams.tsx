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
	wrapCss,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.43 0.085 178)', 'oklch(0.84 0.12 176)'],
	paper: ['oklch(0.985 0.004 180)', 'oklch(0.19 0.018 190)'],
	panel: ['oklch(0.95 0.06 99)', 'oklch(0.25 0.026 170)'],
}

/** The sticky note keeps its own color in both themes. */
const note = 'oklch(0.89 0.15 96)'
const noteInk = 'oklch(0.26 0.04 90)'

type GraphNode = {
	x: number
	y: number
	w: number
	label: string
	state?: 'traced' | 'broken'
}
type Graph = {
	viewBox: string
	nodes: ReadonlyArray<GraphNode>
	edges: ReadonlyArray<string>
	/** From the question, upstream to the broken node. */
	trace: string
	/** From the finding back to the answer. */
	back: string
	ask: readonly [x: number, y: number]
	askScale: number
	finding: readonly [x: number, y: number]
	answer: readonly [x: number, y: number]
}

const nodeHeight = 38

/** Desktop: sources on the left, the question on the right. */
const wide: Graph = {
	viewBox: '0 -400 1120 880',
	nodes: [
		{ x: 4, y: 30, w: 158, label: 'app.users' },
		{ x: 4, y: 122, w: 158, label: 'web.events' },
		{ x: 4, y: 214, w: 158, label: 'android.events' },
		{ x: 4, y: 372, w: 158, label: 'ios.events' },
		{ x: 226, y: 30, w: 158, label: 'stg_users' },
		{ x: 226, y: 122, w: 158, label: 'stg_web' },
		{ x: 226, y: 214, w: 158, label: 'stg_android' },
		{ x: 226, y: 372, w: 158, label: 'stg_ios', state: 'broken' },
		{ x: 448, y: 30, w: 158, label: 'dim_users' },
		{ x: 448, y: 168, w: 158, label: 'int_signups', state: 'traced' },
		{ x: 670, y: 30, w: 158, label: 'fct_revenue' },
		{ x: 670, y: 168, w: 158, label: 'fct_signups', state: 'traced' },
	],
	edges: [
		'M162 49H226',
		'M162 141H226',
		'M162 233H226',
		'M162 391H226',
		'M384 49H448',
		'M384 141C416 141 416 187 448 187',
		'M384 233C416 233 416 187 448 187',
		'M606 49H670',
		'M606 49C638 49 638 187 670 187',
	],
	trace: 'M996 -240V60C996 150 930 187 828 187H606 448C396 187 436 391 384 391',
	back: 'M812 380H886',
	ask: [866, -392],
	askScale: 1.2,
	finding: [448, 300],
	answer: [886, 246],
}

/** Phones: the question on top, sources at the bottom. */
const tall: Graph = {
	viewBox: '-2 0 368 836',
	nodes: [
		{ x: 105, y: 190, w: 150, label: 'fct_signups', state: 'traced' },
		{ x: 105, y: 264, w: 150, label: 'int_signups', state: 'traced' },
		{ x: 2, y: 338, w: 112, label: 'stg_web' },
		{ x: 124, y: 338, w: 112, label: 'stg_android' },
		{ x: 246, y: 338, w: 112, label: 'stg_ios', state: 'broken' },
	],
	edges: ['M180 302C180 322 58 318 58 338', 'M180 302V338'],
	trace: 'M180 132V190 302C180 322 302 318 302 338',
	back: 'M180 564V604',
	ask: [78, 10],
	askScale: 1,
	finding: [0, 404],
	answer: [62, 604],
}

function Lineage(props: { graph: Graph; className: string }) {
	const { graph } = props
	const [askX, askY] = graph.ask
	const [findX, findY] = graph.finding
	const [answerX, answerY] = graph.answer
	return (
		<svg
			viewBox={graph.viewBox}
			className={props.className}
			css={lineageCss}
			role="img"
			aria-label="A sticky note asks why signups dipped. Its path runs upstream through fct_signups and int_signups to stg_ios, which has received no rows since Sunday because an app release renamed an event. The answer: signups were up slightly at 4,154, and the report had missed 1,284 iPhone signups."
		>
			<defs>
				<pattern
					id={`grid-${props.className}`}
					width="20"
					height="20"
					patternUnits="userSpaceOnUse"
				>
					<circle cx="2" cy="2" r="1.1" fill="currentColor" opacity=".16" />
				</pattern>
			</defs>
			<rect width="100%" height="100%" fill={`url(#grid-${props.className})`} />
			{graph.edges.map((d) => (
				<path key={d} d={d} className="edge" />
			))}
			<path d={graph.trace} pathLength={1} className="trace" />
			{graph.nodes.map((node) => (
				<g
					key={node.label}
					transform={`translate(${node.x} ${node.y})`}
					className={node.state ?? 'idle'}
				>
					<rect width={node.w} height={nodeHeight} rx="5" className="node" />
					<text x={node.w / 2} y="24" className="code mid">
						{node.label}
					</text>
				</g>
			))}

			<g transform={`translate(${findX} ${findY})`} className="late finding">
				<rect width="364" height="160" rx="9" className="slip" />
				<text x="18" y="31" className="strong bad">
					No rows since Sunday, 11:40 p.m.
				</text>
				<text x="18" y="56">
					App release 8.4 renamed the event.
				</text>
				<path d="M1 74H363V104H1Z" className="removed" />
				<path d="M1 104H363V134H1Z" className="added" />
				<text x="18" y="94" className="code">
					- &apos;signup_done&apos;
				</text>
				<text x="18" y="124" className="code">
					+ &apos;signup_done&apos;, &apos;signup_completed&apos;
				</text>
			</g>

			<path d={graph.back} pathLength={1} className="back" />

			<g transform={`translate(${answerX} ${answerY})`} className="late answer">
				<rect width="232" height="212" rx="9" className="slip" />
				<path
					d="M4 10V202"
					stroke="var(--for-accent)"
					strokeWidth="4"
					strokeLinecap="round"
				/>
				<text x="18" y="34" className="strong">
					Signups didn’t dip.
				</text>
				<text x="18" y="56" className="strong">
					We missed iPhones.
				</text>
				<text x="18" y="92">
					Reported
				</text>
				<text x="214" y="92" className="end">
					2,870
				</text>
				<text x="18" y="118">
					iPhones, recovered
				</text>
				<text x="214" y="118" className="end">
					1,284
				</text>
				<path d="M18 132H214" className="rule" />
				<text x="18" y="156" className="strong">
					Real signups
				</text>
				<text x="214" y="156" className="strong end">
					4,154
				</text>
				<text x="18" y="188" className="quiet">
					4,120 the week before
				</text>
			</g>

			<g
				transform={`translate(${askX} ${askY}) scale(${graph.askScale}) rotate(2.5 102 60)`}
			>
				<path d="M6 8H200L196 130 10 126Z" className="noteShade" />
				<path d="M0 0H204V100C202 112 194 120 182 122H0Z" className="note" />
				<path
					d="M204 100C196 100 186 102 184 106S184 118 182 122Z"
					className="curl"
				/>
				<text x="18" y="38" className="noteText">
					Why did
				</text>
				<text x="18" y="66" className="noteText">
					signups dip?
				</text>
				<text x="18" y="100" className="noteBy">
					Noemi, Mon 9:12
				</text>
			</g>
			<path
				d="M-9 -9H9V4L4 9H-9Z"
				className="runner"
				style={{ offsetPath: `path("${graph.trace}")` }}
			/>
		</svg>
	)
}

/** 640 accounts, most recently seen first. Each dot stands for a hundred. */
function mix(seed: number) {
	let n = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b)
	n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35)
	return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}
const accounts = Array.from({ length: 640 }, (_, i) => ({
	days: Math.floor((i / 640) ** 1.7 * 180),
	acted: mix(i + 1) < 0.76,
	paid: mix(i + 2000) < 0.34 - i / 2600,
	emailed: mix(i + 5000) < 0.3,
}))
type Account = (typeof accounts)[number]

const definitions = [
	{
		team: 'Marketing',
		rule: 'Seen, or opened an email, in 30 days',
		sql: `select count(*)
from accounts
where last_seen_at >= current_date - 30
   or last_email_open_at >= current_date - 30`,
		test: (a: Account) => a.days < 30 || a.emailed,
	},
	{
		team: 'Product',
		rule: 'Did something that matters in 28 days',
		sql: `select count(distinct account_id)
from events
where is_core_action
  and occurred_at >= current_date - 28`,
		test: (a: Account) => a.days < 28 && a.acted,
	},
	{
		team: 'Growth',
		rule: 'Any session in 7 days',
		sql: `select count(distinct account_id)
from sessions
where started_at >= current_date - 7`,
		test: (a: Account) => a.days < 7,
	},
	{
		team: 'Finance',
		rule: 'Has a paid seat, used or not',
		sql: `select count(distinct account_id)
from subscriptions
where status = 'active'
  and mrr > 0`,
		test: (a: Account) => a.paid,
	},
	{
		team: 'Support',
		rule: 'Can still log in',
		sql: `select count(*)
from accounts
where deleted_at is null`,
		test: () => true,
	},
].map((definition) => {
	const hits = accounts.map(definition.test)
	const total = hits.filter(Boolean).length * 100
	return {
		...definition,
		hits,
		total: `${Math.floor(total / 1000)},${String(total % 1000).padStart(3, '0')}`,
	}
})

function ActiveUsers() {
	const [team, setTeam] = useState('Product')
	const current = definitions.find((d) => d.team === team) ?? definitions[0]!
	return (
		<div css={activeCss}>
			<ul css={definitionsCss}>
				{definitions.map((definition) => (
					<li
						key={definition.team}
						data-on={definition === current ? '' : undefined}
					>
						<Button
							size="sm"
							variant={definition === current ? 'primary' : 'secondary'}
							aria-pressed={definition === current}
							onClick={() => setTeam(definition.team)}
						>
							{definition.team}
						</Button>
						<span>{definition.rule}</span>
						<b>{definition.total}</b>
					</li>
				))}
			</ul>
			<div css={dotsPanelCss}>
				<svg
					viewBox="0 0 400 160"
					css={dotsCss}
					role="img"
					aria-label={`${current.total} of 64,000 accounts count as active under the ${current.team} definition`}
				>
					{accounts.map((_, i) => (
						<circle
							key={i}
							cx={Math.floor(i / 16) * 10 + 5}
							cy={(i % 16) * 10 + 5}
							r={current.hits[i] ? 4 : 2}
							className={current.hits[i] ? 'on' : undefined}
						/>
					))}
				</svg>
				<p css={captionCss}>
					The same 64,000 accounts. A dot is a hundred of them, most recently
					seen on the left.
				</p>
				<pre css={sqlCss}>
					<code>{current.sql}</code>
				</pre>
			</div>
		</div>
	)
}

const days = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
const platforms = [
	{
		name: 'Web',
		rows: [92, 100, 97, 95, 84, 48, 45, 94, 99, 98, 93, 86, 46, 47],
	},
	{
		name: 'Android',
		rows: [70, 74, 71, 73, 68, 60, 57, 72, 73, 75, 70, 67, 61, 58],
	},
	{ name: 'iOS', rows: [80, 85, 83, 84, 78, 70, 66, 0, 0, 0, 0, 0, 0, 0] },
] as const

const quickQuestions = [
	{
		who: 'Farrah, 1:26 p.m.',
		ask: 'How many German trials converted? Board deck, need it by 2',
		answer: '41 of 236, or 17%.',
		detail:
			'Trials that started in October and paid within 30 days. That’s the rule from the last board deck, so the two slides agree.',
		proof: 'fct_trials, refreshed 6:04 a.m. Query attached.',
		turn: '-2deg',
	},
	{
		who: 'Mo, Success',
		ask: 'can you just pull everyone still on the old plan?? csv is fine',
		answer: '612 accounts, already in your renewals sheet.',
		detail:
			'It refreshes each morning, so nobody calls a customer who switched yesterday. The CSV would’ve been wrong by Thursday.',
		proof: 'dim_accounts joined to plans. 9 test accounts left out.',
		turn: '1.6deg',
	},
	{
		who: 'Gwen, after standup',
		ask: 'is churn up or is it just me',
		answer: '2.6% this month, 2.0% last month.',
		detail:
			'Most of the gap is three accounts from one reseller that left on the same day. Without them it’s 2.1%.',
		proof: 'fct_churn by account. The three names are linked.',
		turn: '-1.2deg',
	},
] as const

const boards = {
	tiles: {
		tile: 'M8 8H46V28H8ZM50 8H88V28H50ZM92 8H130V28H92ZM134 8H172V28H134ZM8 34H108V74H8ZM114 34H172V74H114ZM8 80H58V104H8ZM64 80H172V104H64Z',
		marks:
			'M14 64 28 54 42 58 56 46 70 52 86 42 102 48M120 68V56M130 68V46M140 68V52M150 68V60M160 68V49M70 98 88 92 106 95 124 88 142 92 164 86',
	},
	grid: {
		tile: 'M8 8H172V20H8ZM8 26H172V104H8Z',
		marks:
			'M8 42H172M8 58H172M8 74H172M8 90H172M50 26V104M92 26V104M132 26V104M16 34H40M16 50H36M16 66H42M16 82H34M16 97H40',
	},
	filters: {
		tile: 'M8 8H52V104H8ZM58 8H172V60H58ZM58 66H172V104H58Z',
		marks:
			'M14 16H46M14 25H46M14 34H46M14 43H46M14 52H46M14 61H46M14 70H46M14 79H46M14 88H46M14 97H46M64 22 82 30 100 28 118 42 136 40 166 52M68 98V80M82 98V86M96 98V76M110 98V88M124 98V82M138 98V90M152 98V79',
	},
} as const

function Retired(props: {
	board: keyof typeof boards
	name: string
	opened: string
	children: ReactNode
}) {
	return (
		<li css={retiredCss}>
			<svg viewBox="0 0 180 112" aria-hidden="true" className="thumb">
				<path d="M0 0H180V112H0Z" className="board" />
				<path d={boards[props.board].tile} className="tile" />
				<path d={boards[props.board].marks} className="squiggle" />
			</svg>
			<div className="old">
				<h3>{props.name}</h3>
				<p>{props.opened}</p>
			</div>
			<div className="new">{props.children}</div>
		</li>
	)
}

export function Page() {
	const [take, setTake] = useState(0)
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="data-teams"
				layout="overlap"
				action="Build a signup check"
				lead="Ask your AI agent to build a signup check with Kody. It can trace a dip back to a missing event in dbt. Need the SQL in every Slack alert? Ask for it."
				visual={
					<>
						<Lineage key={`wide-${take}`} graph={wide} className="wide" />
						<Lineage key={`tall-${take}`} graph={tall} className="tall" />
						<div
							css={{
								textAlign: 'center',
								'@media (prefers-reduced-motion:reduce)': { display: 'none' },
							}}
						>
							<Button
								variant="secondary"
								size="sm"
								onClick={() => setTake(take + 1)}
							>
								Replay trace
							</Button>
						</div>
					</>
				}
			/>

			<ForSection
				tone="panel"
				title="Ask five teams how many active users you have"
				lead="They’ll all be right, and the meeting will still run over. Pick a team and watch who counts."
			>
				<ActiveUsers />
				<div css={settleCss}>
					<p className="say">
						“Active means a core action in the last 28 days, staff accounts
						excluded. Finance’s number is called paying accounts from now on.”
					</p>
					<p>
						Say it once, and that rule is what every agent at the company
						queries. It lives in your repo, it goes through review like any
						other model, and it’s printed under each number it produces.
					</p>
				</div>
			</ForSection>

			<section css={brokenBandCss}>
				<div css={[wrapCss, brokenCss]}>
					<div css={brokenHeadCss}>
						<h2>Seven green checkmarks and no iPhones</h2>
						<p>
							The job ran every morning. It read zero iOS rows, wrote zero iOS
							rows and reported success. A green run tells you the SQL finished.
							You found out the rest from a VP.
						</p>
					</div>
					<div css={chartWrapCss}>
						<div
							css={chartCss}
							role="img"
							aria-label="Fourteen days of daily signup events. The nightly job passed every day. Web and Android hold steady through both weeks, while iOS drops to zero on the second Monday and stays there."
						>
							<span className="name">Job</span>
							{Array.from({ length: 14 }, (_, i) => (
								<svg key={i} viewBox="0 0 16 16" className="tick">
									<path d="M3 8.5 6.5 12 13 4.5" />
								</svg>
							))}
							{platforms.map((platform) => [
								<span key={platform.name} className="name">
									{platform.name}
								</span>,
								...platform.rows.map((rows, i) => (
									<span
										key={`${platform.name}-${i}`}
										className={rows ? 'bar' : 'bar none'}
										style={{ '--rows': `${rows}%` } as CSSProperties}
									/>
								)),
							])}
							<span />
							{[...days, ...days].map((day, i) => (
								<span key={i} className="day">
									{day}
									<b>{i ? i : 30}</b>
								</span>
							))}
						</div>
					</div>
					<div css={caughtCss}>
						<div className="told">
							<h3>What Monday the 7th looks like now</h3>
							<p className="message">
								<b>#data, 6:20 a.m.</b>
								iOS signups stopped at 11:40 last night. A normal Monday has
								about 40 by now. App release 8.4 went out eight minutes earlier
								and renamed the event. Fix is ready for you to merge, and I’ll
								backfill the gap after.
							</p>
							<p>
								The check compares each platform with its own usual Monday. Your
								agent wrote it after you said, “Tell me when a source goes
								quiet, even if the job passes.” Kody runs it after every load.
							</p>
						</div>
						<pre css={diffCss}>
							<code>
								<span className="file">models/staging/stg_ios.sql</span>
								<span>{"  from {{ source('ios', 'events') }}"}</span>
								<span className="del">
									{"- where event_name = 'signup_done'"}
								</span>
								<span className="add">{'+ where event_name in ('}</span>
								<span className="add">{"+   'signup_done',"}</span>
								<span className="add">{"+   'signup_completed'"}</span>
								<span className="add">{'+ )'}</span>
							</code>
						</pre>
					</div>
				</div>
			</section>

			<ForSection
				title="“Quick question, can you just pull…”"
				lead="It’s never quick, and there are four more behind it. These get answered in the thread they were asked in, with enough evidence that nobody needs to ask you if it’s right."
			>
				<ol css={asksCss}>
					{quickQuestions.map((question) => (
						<li key={question.who}>
							<div
								css={stickyCss}
								style={{ '--turn': question.turn } as CSSProperties}
							>
								<p>{question.ask}</p>
								<p className="who">{question.who}</p>
							</div>
							<div css={replyCss}>
								<h3>{question.answer}</h3>
								<p>{question.detail}</p>
								<p className="proof">{question.proof}</p>
							</div>
						</li>
					))}
				</ol>
				<p css={leftoverCss}>
					Then there’s “should we charge by seat or by usage?” That one comes to
					you, with the tables already joined and your whole afternoon free to
					think about it.
				</p>
			</ForSection>

			<ForSection
				tone="panel"
				title="“Exec KPIs v3 FINAL (use this one)”"
				lead="Your agent reads the BI tool’s own usage log, asks the last few viewers what they came for, and sends that part to where they already look."
			>
				<ul css={retiredListCss}>
					<Retired
						board="tiles"
						name="Exec KPIs v3 FINAL"
						opened="14 tiles. Opened twice since August, once by you."
					>
						<p className="where">Farrah’s inbox, Mondays at 8</p>
						<p className="big">
							Revenue is up 3%. Signups are flat. Refunds doubled, and it’s all
							one coupon.
						</p>
					</Retired>
					<Retired
						board="grid"
						name="Ops Weekly (copy) (2)"
						opened="Exported to CSV every Friday by the same person."
					>
						<p className="where">The Ops sheet, cell C2</p>
						<div css={cellsCss}>
							<span className="head">Week of</span>
							<span className="head">Shipped</span>
							<span className="head">Late</span>
							<span>Dec 7</span>
							<span>1,906</span>
							<span className="live">38</span>
						</div>
					</Retired>
					<Retired
						board="filters"
						name="Churn Deep Dive"
						opened="22 filters. Everyone leaves them on the default."
					>
						<p className="where">A text to Emeka, only if churn passes 3%</p>
						<p className="big">Last sent October 3. No news is the report.</p>
					</Retired>
				</ul>
			</ForSection>

			<ForSection
				title="The subscriptions sitting on top of your warehouse"
				lead="You already pay to store and model the data. These are the extra bills for looking at it, checking it and explaining what the columns mean."
			>
				<ForLedger
					rows={[
						{
							name: 'Metabase',
							price: 'Pro: $575/month + $12 per user/month, first 10 included',
							job: 'Dashboards, saved questions, scheduled reports',
							instead:
								'The three numbers each person reads, sent to where they read them, and a chart when a chart helps.',
						},
						{
							name: 'Hex',
							price: 'Team: $75 per Editor/month',
							job: 'Notebooks, published data apps, scheduled runs',
							instead:
								'One-off analysis your agent runs and saves with its SQL, plus small apps shaped to one decision.',
						},
						{
							name: 'Monte Carlo',
							price: 'Pay per monitor',
							job: 'Freshness, volume and schema monitoring, incident triage',
							instead:
								'Checks that know a normal Monday for your tables, trace a miss upstream and open the pull request.',
						},
						{
							name: 'Secoda',
							job: 'Data catalog, lineage, documentation',
							instead:
								'Definitions that sit beside the models and show up under the answer, where someone will read them.',
						},
					]}
					keep={['Snowflake', 'BigQuery', 'dbt', 'Airflow', 'GitHub', 'Slack']}
					keepNote="Your warehouse still holds the data, dbt still builds the models, and every change still goes through your review. Kody works through them with the access you give it."
					sources={[
						{ label: 'Metabase', href: 'https://www.metabase.com/pricing/' },
						{ label: 'Hex', href: 'https://hex.tech/pricing/' },
						{
							label: 'Monte Carlo',
							href: 'https://montecarlo.ai/request-for-pricing',
						},
						{ label: 'Secoda', href: 'https://www.secoda.co/pricing' },
					]}
				/>
			</ForSection>

			<ForClose
				slug="data-teams"
				title="Start with the number you had to explain last week"
				growth="Once the check knows which tables depend on each other, ask it to warn the people using bad numbers and prepare a fix for review in GitHub."
				prompt="After each dbt run, compare signups with the last four matching weekdays. Break out iPhone events and show me the query behind any unusual drop."
				requirements="Confirm the dbt job, warehouse, signup definition, unique key, timezone, event mapping and alert threshold. Compare equivalent completed intervals, including a separate iPhone breakdown. Show counts, baseline, percentage change, freshness, source tables and read-only SQL."
				testCase="Replay a normal day, a late data load and a renamed iPhone event. Distinguish missing data from a real drop. Flag a zero baseline without dividing by it. Produce one draft alert per affected run."
			/>
		</ForPage>
	)
}

const draw = keyframes({ from: { strokeDashoffset: 1 } })
const travel = keyframes({ from: { offsetDistance: '0%' } })
const appear = keyframes({ from: { opacity: 0 } })
const alarm = keyframes({
	from: { stroke: 'var(--for-line)', strokeWidth: 1.5 },
})

const lineageCss: CSSObject = {
	'--bad': 'light-dark(oklch(0.52 0.19 28), oklch(0.77 0.13 32))',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	fontFamily: typography.fontFamily,
	fontSize: 15,
	// The question hangs beside the headline and drops into the graph.
	'&.wide': { display: 'block', marginTop: '-38%', pointerEvents: 'none' },
	'&.tall': { display: 'none' },
	'@media (max-width: 1040px)': {
		'&.wide': { display: 'none' },
		'&.tall': { display: 'block', maxWidth: '26rem', marginInline: 'auto' },
	},
	'& text': { fill: colors.text },
	'& .code': { fontFamily: typography.fontFamilyMono, fontSize: 14 },
	'& .strong': { fontWeight: 650, fontSize: 17 },
	'& .mid': { textAnchor: 'middle' },
	'& .end': { textAnchor: 'end' },
	'& .bad': { fill: 'var(--bad)' },
	'& .quiet': { fill: colors.textMuted },
	'& .edge': { fill: 'none', stroke: 'var(--for-line)', strokeWidth: 2 },
	'& .node': {
		fill: 'var(--for-paper)',
		stroke: 'var(--for-line)',
		strokeWidth: 1.5,
	},
	'& .idle .code': { fill: colors.textMuted },
	'& .traced .node': {
		stroke: 'var(--for-accent)',
		strokeWidth: 2,
		fill: 'color-mix(in oklab, var(--for-accent) 10%, var(--for-paper))',
	},
	'& .broken .node': {
		stroke: 'var(--bad)',
		strokeWidth: 3,
		strokeDasharray: '7 5',
		animation: `${alarm} .3s 2.1s backwards`,
	},
	'& .broken .code': { fontWeight: 700 },
	'& .trace': {
		filter:
			'drop-shadow(0 0 5px color-mix(in oklab,var(--for-accent) 40%,transparent))',
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 4,
		strokeDasharray: 1,
		animation: `${draw} 1.8s .4s cubic-bezier(.5, 0, .3, 1) backwards`,
	},
	'& .runner': {
		fill: note,
		stroke: noteInk,
		strokeWidth: 1.5,
		offsetRotate: '8deg',
		offsetDistance: '100%',
		animation: `${travel} 1.8s .4s cubic-bezier(.5, 0, .3, 1) backwards`,
	},
	'& .late': { animation: `${appear} .5s backwards` },
	'& .finding': { animationDelay: '2.3s' },
	'& .back': {
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 4,
		strokeDasharray: 1,
		animation: `${draw} .38s 2.85s ease-out backwards`,
	},
	'& .answer': { animationDelay: '3.2s' },
	'& .finding, & .answer, & .note': {
		filter:
			'drop-shadow(0 3px 2px rgb(0 0 0 / .09)) drop-shadow(1px 8px 9px rgb(0 0 0 / .08))',
	},
	'& .slip': {
		fill: colors.surface,
		stroke: 'var(--for-line)',
		strokeWidth: 1.5,
	},
	'& .rule': { stroke: 'var(--for-line)', strokeWidth: 1.5 },
	'& .removed': {
		fill: 'light-dark(oklch(0.94 0.035 25), oklch(0.32 0.06 25))',
	},
	'& .added': {
		fill: 'light-dark(oklch(0.93 0.05 165), oklch(0.33 0.05 170))',
	},
	'& .note': { fill: note },
	'& .curl': { fill: 'oklch(0.78 0.13 92)' },
	'& .noteShade': { fill: 'oklch(0.2 0.03 180 / .16)' },
	'& .noteText': { fill: noteInk, fontWeight: 650, fontSize: 24 },
	'& .noteBy': { fill: noteInk, fontSize: 14 },
}

const activeCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	alignItems: 'start',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const definitionsCss: CSSObject = {
	'& li': {
		display: 'grid',
		gridTemplateColumns: '7rem minmax(0, 1fr) auto',
		alignItems: 'center',
		gap: spacing.md,
		paddingBlock: spacing.md,
		borderBottom: '1px solid var(--for-line)',
	},
	'& li:first-of-type': { borderTop: '1px solid var(--for-line)' },
	'& span': { lineHeight: 1.35 },
	'& b': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.5rem',
		fontVariantNumeric: 'tabular-nums',
		letterSpacing: '-0.02em',
	},
	'& [data-on] b': { color: 'var(--for-accent)' },
	'@media (max-width: 480px)': {
		'& li': {
			gridTemplateColumns: 'minmax(0, 1fr) auto',
			gap: `${spacing.sm} ${spacing.md}`,
		},
		'& li > :first-of-type': { justifySelf: 'start' },
		'& span': { gridRow: 2, gridColumn: '1 / -1' },
	},
}
const dotsPanelCss: CSSObject = { display: 'grid', gap: spacing.md }
const dotsCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& circle': {
		fill: 'color-mix(in oklab, var(--color-text) 30%, transparent)',
		transition: 'r .35s ease, fill .35s ease',
	},
	'& .on': { fill: 'var(--for-accent)' },
}
const captionCss: CSSObject = { fontSize: '.92rem', color: colors.textMuted }
const sqlCss: CSSObject = {
	margin: 0,
	minHeight: '5lh',
	paddingTop: spacing.md,
	borderTop: '1px solid var(--for-line)',
	overflowX: 'auto',
	fontFamily: typography.fontFamilyMono,
	fontSize: '.875rem',
	lineHeight: 1.6,
	'& code': { font: 'inherit' },
}
const settleCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
	gap: `${spacing.lg} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'& .say': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.3rem, 2.2vw, 1.7rem)',
		fontWeight: 600,
		lineHeight: 1.3,
	},
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}

/** Dark in both themes, like the terminal you'd find this out in. */
const brokenBandCss: CSSObject = {
	'--ink': 'oklch(0.95 0.012 175)',
	'--dim': 'oklch(0.78 0.025 180)',
	'--ok': 'oklch(0.8 0.12 172)',
	'--miss': 'oklch(0.77 0.14 32)',
	background: 'oklch(0.27 0.045 188)',
	color: 'var(--ink)',
}
const brokenCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
}
const brokenHeadCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
	alignItems: 'end',
	gap: `${spacing.lg} ${spacing['2xl']}`,
	'& h2': {
		fontSize: 'clamp(2rem, 4.6vw, 3.6rem)',
		fontWeight: 700,
		lineHeight: 1.03,
		letterSpacing: '-0.03em',
	},
	'& p': { fontSize: '1.1rem', color: 'var(--dim)' },
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const chartWrapCss: CSSObject = { minWidth: 0 }
const chartCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'auto repeat(14, minmax(0, 1fr))',
	gap: `clamp(2px, .5vw, ${spacing.sm})`,
	rowGap: spacing.md,
	alignItems: 'end',
	'& .name': {
		alignSelf: 'end',
		paddingRight: spacing.sm,
		fontSize: '.9rem',
		lineHeight: 1.2,
	},
	'& .tick': {
		display: 'block',
		justifySelf: 'center',
		width: '100%',
		maxWidth: 22,
		'& path': {
			fill: 'none',
			stroke: 'var(--ok)',
			strokeWidth: 2.4,
			strokeLinecap: 'round',
			strokeLinejoin: 'round',
		},
	},
	'& .bar': {
		height: 'clamp(3.2rem, 7vw, 5rem)',
		background:
			'linear-gradient(to top, var(--ok) var(--rows), transparent var(--rows))',
	},
	'& .none': {
		background: 'none',
		boxSizing: 'border-box',
		border: '1.5px dashed var(--miss)',
	},
	'& .day': {
		textAlign: 'center',
		fontSize: '.85rem',
		lineHeight: 1.4,
		color: 'var(--dim)',
		'& b': { display: 'block', fontWeight: 600, color: 'var(--ink)' },
	},
}
const caughtCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
	alignItems: 'center',
	gap: `${spacing.xl} ${spacing['2xl']}`,
	'& .told': {
		display: 'grid',
		gap: spacing.md,
		'& > p:last-of-type': { color: 'var(--dim)' },
	},
	'& h3': { fontSize: '1.5rem', fontWeight: 650, lineHeight: 1.2 },
	'& .message': {
		padding: spacing.lg,
		borderRadius: '.25rem 1rem 1rem 1rem',
		background: 'oklch(0.34 0.05 186)',
		'& b': { display: 'block', color: 'var(--ok)' },
	},
	'@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const diffCss: CSSObject = {
	margin: 0,
	paddingBlock: spacing.md,
	overflowX: 'auto',
	background: 'oklch(0.19 0.03 190)',
	fontFamily: typography.fontFamilyMono,
	fontSize: 'clamp(.82rem, 1.2vw, .92rem)',
	lineHeight: 1.9,
	'& code': { display: 'grid', font: 'inherit' },
	'& span': { paddingInline: spacing.lg },
	'& .file': {
		color: 'var(--dim)',
		paddingBottom: spacing.sm,
		marginBottom: spacing.sm,
		borderBottom: '1px solid oklch(0.95 0.01 175 / .18)',
	},
	'& .del': { background: 'oklch(0.32 0.07 28)', color: 'oklch(0.9 0.05 30)' },
	'& .add': {
		background: 'oklch(0.31 0.055 170)',
		color: 'oklch(0.93 0.06 170)',
	},
}

const asksCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'& > li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 17rem) minmax(0, 34rem)',
		alignItems: 'center',
		gap: `${spacing.lg} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	},
	'& > li:nth-of-type(2)': {
		marginLeft: `clamp(0px, 9vw, calc(${spacing['2xl']} * 3))`,
	},
	'& > li:nth-of-type(3)': {
		marginLeft: `clamp(0px, 3.5vw, ${spacing['2xl']})`,
	},
	'@media (max-width: 760px)': {
		'& > li': { gridTemplateColumns: 'minmax(0, 1fr)' },
		'& > li:nth-of-type(n)': { marginLeft: 0 },
	},
}
const stickyCss: CSSObject = {
	display: 'grid',
	alignContent: 'space-between',
	gap: spacing.lg,
	minHeight: '11rem',
	maxWidth: '17rem',
	boxSizing: 'border-box',
	padding: spacing.lg,
	background: note,
	color: noteInk,
	transform: 'rotate(var(--turn))',
	borderBottomRightRadius: '2rem .75rem',
	boxShadow: '0 14px 22px -16px rgb(0 0 0 / .55)',
	fontFamily: 'var(--font-display)',
	fontSize: '1.2rem',
	fontWeight: 600,
	lineHeight: 1.3,
	'& .who': { fontSize: '.92rem', fontWeight: 500 },
	'@media (max-width: 760px)': { minHeight: '8.5rem' },
}
const replyCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	'& h3': {
		fontSize: 'clamp(1.4rem, 2.4vw, 1.8rem)',
		fontWeight: 680,
		lineHeight: 1.15,
		letterSpacing: '-0.02em',
	},
	'& .proof': {
		fontFamily: typography.fontFamilyMono,
		fontSize: '.85rem',
		color: 'var(--for-accent)',
	},
}
const leftoverCss: CSSObject = {
	maxWidth: '42rem',
	paddingTop: spacing.lg,
	fontSize: '1.15rem',
}

const retiredListCss: CSSObject = { borderTop: '1px solid var(--for-line)' }
const retiredCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '10rem minmax(0, 1fr) minmax(0, 1.35fr)',
	alignItems: 'center',
	gap: `${spacing.md} clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	paddingBlock: spacing.xl,
	borderBottom: '1px solid var(--for-line)',
	'& .thumb': {
		display: 'block',
		width: '100%',
		maxWidth: '10rem',
		'& .board': {
			fill: 'color-mix(in oklab, var(--color-text) 12%, var(--for-panel))',
		},
		'& .tile': {
			fill: 'color-mix(in oklab, var(--color-text) 3%, var(--for-panel))',
		},
		'& .squiggle': {
			fill: 'none',
			stroke: 'color-mix(in oklab, var(--color-text) 38%, var(--for-panel))',
			strokeWidth: 2,
		},
	},
	'& .old': {
		'& h3': {
			fontSize: '1.2rem',
			fontWeight: 600,
			lineHeight: 1.3,
			textDecoration: 'line-through',
			textDecorationThickness: '2px',
			textDecorationColor: 'var(--for-accent)',
		},
		'& p': { color: colors.textMuted },
	},
	'& .new': {
		display: 'grid',
		gap: spacing.sm,
		'& .where': { fontWeight: 600, color: 'var(--for-accent)' },
		'& .big': {
			fontFamily: 'var(--font-display)',
			fontSize: '1.35rem',
			fontWeight: 600,
			lineHeight: 1.3,
		},
	},
	'@media (max-width: 860px)': {
		gridTemplateColumns: '6rem minmax(0, 1fr)',
		'& .new': { gridColumn: '1 / -1' },
	},
}
const cellsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 7rem))',
	width: 'fit-content',
	maxWidth: '100%',
	background: colors.surface,
	fontVariantNumeric: 'tabular-nums',
	borderTop: '1px solid var(--for-line)',
	borderLeft: '1px solid var(--for-line)',
	'& span': {
		padding: `${spacing.xs} ${spacing.md}`,
		borderRight: '1px solid var(--for-line)',
		borderBottom: '1px solid var(--for-line)',
	},
	'& .head': { color: colors.textMuted },
	'& .live': {
		outline: '2px solid var(--for-accent)',
		outlineOffset: -1,
		fontWeight: 650,
	},
}
