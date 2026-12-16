/** @jsxImportSource @emotion/react */
import { useCallback, useState, type CSSProperties } from 'react'
import { KodyMark } from '../../components/kody-mark.tsx'
import { SiteLink } from '../../components/site-link.tsx'
import { Button } from '../../components/button.tsx'
import { BuildWithAgentButton } from '../../components/build-with-agent-button.tsx'
import { publicAsset } from '../../public-assets.ts'
import { findWithAgent, withAgentIconSrc } from '#universal/with-agents.ts'
import { useHydrated } from '../../components/use-hydrated.ts'
import { allowMotion, sceneRef, whileMediaMatches } from './scroll-scene.ts'
import {
	activityLines,
	compareRows,
	floodTools,
	heroTools,
	internalToolsOnboardingHref,
	personas,
	pillars,
	surveySource,
	surveyStats,
	xrayCode,
	xrayFlags,
} from './story.ts'

type Vars = CSSProperties & Record<`--${string}`, string>

/** Segment window inside a scene: the element animates while `--p` moves a → b. */
function seg(a: number, b: number, extra: Record<string, string> = {}) {
	return { '--a': String(a), '--b': String(b), ...extra } as Vars
}

/** Deterministic scatter so server and client render the same layout. */
function scatter(i: number, salt: number) {
	const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453
	return x - Math.floor(x)
}

const agentSlugs = [
	'claude-code',
	'cursor',
	'codex',
	'chatgpt',
	'claude',
	'copilot',
	'gemini',
	'devin',
] as const

const agents = agentSlugs.flatMap((slug) => {
	const agent = findWithAgent(slug)
	return agent ? [agent] : []
})

function AgentGlyph({ slug, size = 28 }: { slug: string; size?: number }) {
	const agent = findWithAgent(slug)
	if (!agent) return null
	return (
		<span
			className="it-glyph"
			role="img"
			aria-label={agent.name}
			style={
				{
					'--icon': `url("${publicAsset(withAgentIconSrc(agent))}")`,
					'--size': `${size}px`,
				} as Vars
			}
		/>
	)
}

function ChapterMark({ n, label }: { n: string; label: string }) {
	return (
		<p className="it-chapter">
			<span>{n}</span>
			{label}
		</p>
	)
}

export function InternalToolsPage() {
	return (
		<div className="it-page">
			<div className="it-grain" aria-hidden="true" />
			<Hero />
			<Backlog />
			<Flood />
			<Xray />
			<Personas />
			<Turn />
			<Pillars />
			<TwoWays />
			<Compare />
			<Close />
		</div>
	)
}

function Hero() {
	return (
		<section className="it-hero" ref={sceneRef('pass')} data-scene>
			<div className="it-hero-field" aria-hidden="true">
				{heroTools.map((name, i) => {
					const depth = 0.35 + scatter(i, 3) * 0.65
					return (
						<div
							key={name}
							className="it-float"
							style={
								{
									'--x': `${(scatter(i, 1) * 100).toFixed(2)}%`,
									'--y': `${(scatter(i, 2) * 100).toFixed(2)}%`,
									'--d': depth.toFixed(3),
									'--r': `${((scatter(i, 4) - 0.5) * 14).toFixed(2)}deg`,
									'--dur': `${(14 + scatter(i, 5) * 16).toFixed(1)}s`,
									'--delay': `${(-scatter(i, 6) * 20).toFixed(1)}s`,
								} as Vars
							}
						>
							<span className="it-float-bar">
								<i />
								<i />
								<i />
							</span>
							<span className="it-float-name">{name}</span>
							<span className="it-float-lines">
								<i />
								<i />
								<i />
							</span>
							{i % 3 === 0 ? (
								<span className="it-float-warn">no owner</span>
							) : null}
						</div>
					)
				})}
			</div>
			<div className="it-hero-copy">
				<p className="it-eyebrow it-rise" style={{ '--i': '0' } as Vars}>
					<KodyMark size={18} title="" />
					Kody for internal tools
				</p>
				<h1 className="it-rise" style={{ '--i': '1' } as Vars}>
					Your company is about to build a thousand internal tools.
					<span className="it-accent"> Give them a home.</span>
				</h1>
				<p className="it-lede it-rise" style={{ '--i': '2' } as Vars}>
					AI agents turned every engineer, and soon every employee, into a
					toolmaker. Kody is the one place those tools live: hosted apps,
					credentials no agent ever sees, access that matches your org, and a
					record of everything that runs.
				</p>
				<div className="it-actions it-rise" style={{ '--i': '3' } as Vars}>
					<SiteLink className="it-button" href={internalToolsOnboardingHref}>
						Start with one tool <span aria-hidden="true">↗</span>
					</SiteLink>
					<SiteLink className="it-button it-button-quiet" href="/contact">
						Talk to us
					</SiteLink>
				</div>
			</div>
			<a className="it-scroll-cue" href="#it-backlog">
				<span>The story</span>
				<i aria-hidden="true" />
			</a>
		</section>
	)
}

function Backlog() {
	return (
		<section
			id="it-backlog"
			className="it-scene it-backlog"
			ref={sceneRef('pin', '(width > 640px)')}
			data-scene
		>
			<div className="it-stage">
				<div className="it-backlog-copy">
					<ChapterMark n="01" label="The backlog" />
					<h2 className="it-swap" style={seg(0, 0.15)}>
						For twenty years, internal tools came from a queue.
					</h2>
					<p className="it-swap-body" style={seg(0.08, 0.25)}>
						Support needed a refund screen. Sales needed a quote calculator.
						They filed a ticket and waited behind the product roadmap. Tool
						builders made developers faster, and the queue got a little shorter.
					</p>
					<p className="it-kicker-line" style={seg(0.7, 0.9)}>
						Then everyone got an agent.
					</p>
				</div>
				<div className="it-ticket" style={seg(0.05, 0.6)}>
					<div className="it-ticket-head">
						<span className="it-ticket-id">OPS-2291</span>
						<span className="it-ticket-status">Backlog</span>
					</div>
					<p className="it-ticket-title">Refund lookup screen for support</p>
					<dl className="it-ticket-meta">
						<div>
							<dt>Requested by</dt>
							<dd>Support</dd>
						</div>
						<div>
							<dt>Priority</dt>
							<dd>P3</dd>
						</div>
						<div>
							<dt>Waiting</dt>
							<dd>
								<span className="it-counter" aria-label="412 days">
									<span className="it-counter-roll">
										{['3', '14', '41', '90', '186', '412'].map((d) => (
											<span key={d}>{d}</span>
										))}
									</span>
								</span>{' '}
								days
							</dd>
						</div>
					</dl>
					<div className="it-ticket-comments">
						<p style={seg(0.2, 0.3)}>“Any update on this?”</p>
						<p style={seg(0.32, 0.42)}>“Bumping. Still doing this by hand.”</p>
						<p style={seg(0.44, 0.54)}>“Moved to next quarter.”</p>
					</div>
				</div>
			</div>
		</section>
	)
}

function Flood() {
	const total = floodTools.length
	return (
		<section className="it-scene it-flood" ref={sceneRef()} data-scene>
			<div className="it-stage">
				<div className="it-flood-head">
					<ChapterMark n="02" label="The flood" />
					<h2>
						Now the tools build themselves.
						<span className="it-dim"> Nobody keeps the list.</span>
					</h2>
					<div className="it-flood-count" aria-hidden="true">
						<span className="it-counter it-counter-big">
							<span className="it-counter-roll">
								{floodTools.map((_, i) => (
									<span key={i}>{i + 1}</span>
								))}
							</span>
						</span>
						<span className="it-flood-count-label">
							new tools this week
							<br />
							<b>9 agents · 9 stacks · 9 hosts</b>
						</span>
					</div>
				</div>
				<ol className="it-flood-board" aria-label="One week of internal tools">
					{floodTools.map((tool, i) => {
						const start = 0.06 + (i / total) * 0.72
						return (
							<li
								key={tool.name}
								className="it-tool"
								style={seg(start, start + 0.1, {
									'--tx': `${((scatter(i, 7) - 0.5) * 30).toFixed(1)}px`,
									'--rot': `${((scatter(i, 8) - 0.5) * 7).toFixed(2)}deg`,
								})}
							>
								<div className="it-tool-bar">
									<span className="it-tool-dots" aria-hidden="true">
										<i />
										<i />
										<i />
									</span>
									<span className="it-tool-when">{tool.when}</span>
								</div>
								<p className="it-tool-name">{tool.name}</p>
								<p className="it-tool-who">{tool.who}</p>
								<ul className="it-tool-chips">
									<li>{tool.agent}</li>
									<li>{tool.stack}</li>
									<li>{tool.host}</li>
								</ul>
								<p className="it-tool-secret">
									<span aria-hidden="true">⚠</span> {tool.secret}
								</p>
							</li>
						)
					})}
				</ol>
			</div>
		</section>
	)
}

function Xray() {
	return (
		<section
			className="it-scene it-xray"
			ref={sceneRef('pin', '(width > 1024px)')}
			data-scene
		>
			<div className="it-stage">
				<div className="it-xray-copy">
					<ChapterMark n="03" label="Pull one thread" />
					<h2>
						Open any one of them.
						<span className="it-dim"> It’s the same four problems.</span>
					</h2>
					<p className="it-body">
						The agent did what it was asked. It shipped working software fast.
						Nobody asked it where the key should live, who should be allowed in,
						or what happens when its author moves on.
					</p>
				</div>
				<div className="it-xray-window">
					<div className="it-xray-bar">
						<span className="it-tool-dots" aria-hidden="true">
							<i />
							<i />
							<i />
						</span>
						refunds-admin / server.ts
					</div>
					<div className="it-xray-scan" aria-hidden="true" />
					<pre className="it-xray-code">
						{xrayCode.map((line, i) => {
							const flag = xrayFlags.findIndex((f) => f.line === i)
							return (
								<span
									key={i}
									className={flag >= 0 ? 'it-line it-line-flag' : 'it-line'}
									style={
										flag >= 0
											? seg(0.12 + flag * 0.17, 0.2 + flag * 0.17)
											: undefined
									}
								>
									<span className="it-ln">{i + 1}</span>
									{line || ' '}
								</span>
							)
						})}
					</pre>
					<ol className="it-flags">
						{xrayFlags.map((flag, i) => (
							<li
								key={flag.title}
								style={seg(0.14 + i * 0.17, 0.24 + i * 0.17, {
									'--line': String(flag.line),
								})}
							>
								<strong>{flag.title}</strong>
								<span>{flag.body}</span>
							</li>
						))}
					</ol>
				</div>
				<div className="it-stats" style={seg(0.8, 0.95)}>
					{surveyStats.map((stat) => (
						<div key={stat.label} className="it-stat">
							<p className="it-stat-value">
								{stat.value}
								<span>{stat.suffix}</span>
							</p>
							<p className="it-stat-label">{stat.label}</p>
						</div>
					))}
					<p className="it-source">
						Source:{' '}
						<a href={surveySource.href} target="_blank" rel="noreferrer">
							{surveySource.label}
						</a>
					</p>
				</div>
			</div>
		</section>
	)
}

function Personas() {
	const count = personas.length
	return (
		<section
			className="it-scene it-personas"
			ref={sceneRef('pin', '(width > 640px)')}
			data-scene
			style={{ '--count': String(count) } as Vars}
		>
			<div className="it-stage">
				<div className="it-personas-head">
					<ChapterMark n="04" label="Open the box" />
					<h2>
						And that’s only the engineers.
						<span className="it-dim"> Next, everyone else gets an agent.</span>
					</h2>
				</div>
				<div className="it-persona-track">
					{personas.map((persona, i) => (
						<article
							key={persona.team}
							className="it-persona"
							style={
								{
									'--tone': persona.tone,
									'--i': String(i),
								} as Vars
							}
						>
							<p className="it-persona-team">{persona.team}</p>
							<p className="it-persona-name">{persona.name}</p>
							<div className="it-bubble">
								<span className="it-bubble-avatar" aria-hidden="true">
									{persona.name.slice(0, 1)}
								</span>
								<p>{persona.ask}</p>
							</div>
							<div className="it-bubble it-bubble-agent">
								<span className="it-typing" aria-hidden="true">
									<i />
									<i />
									<i />
								</span>
								<p>Sure, I can build that. I’ll need access to…</p>
							</div>
							<p className="it-persona-reality">
								<span aria-hidden="true">↳</span> {persona.reality}
							</p>
						</article>
					))}
				</div>
				<p className="it-personas-foot" style={seg(0.82, 0.96)}>
					Every employee is about to be a toolmaker. Most of them have never
					seen an API key, <em>and they shouldn’t have to.</em>
				</p>
			</div>
		</section>
	)
}

const turnTeams = [
	{
		team: 'Engineering',
		tools: ['refunds-admin', 'on-call-rota', 'access-review'],
	},
	{
		team: 'Sales',
		tools: ['discount-calculator', 'quote-calculator', 'lead-router'],
	},
	{ team: 'Support', tools: ['order-lookup', 'ticket-triage'] },
	{ team: 'Finance', tools: ['invoice-matcher', 'cash-report', 'kpi-digest'] },
	{ team: 'People', tools: ['pto-tracker', 'onboarding-checklist'] },
] as const

function Turn() {
	let n = 0
	return (
		<section className="it-scene it-turn" ref={sceneRef()} data-scene>
			<div className="it-stage">
				<div className="it-turn-glow" aria-hidden="true" />
				<div className="it-turn-copy">
					<ChapterMark n="05" label="The turn" />
					<h2 className="it-turn-q" style={seg(0.02, 0.16)}>
						What if every internal tool had one home?
					</h2>
					<div className="it-turn-brand" style={seg(0.2, 0.34)}>
						<KodyMark size={64} title="Kody" />
					</div>
				</div>
				<div className="it-org" style={seg(0.3, 0.5)}>
					<div className="it-org-bar">
						<span className="it-org-name">
							<KodyMark size={18} title="" /> Acme, Inc.
						</span>
						<span className="it-org-pill">
							34 tools · 5 teams · 0 shared keys
						</span>
					</div>
					<div className="it-org-grid">
						{turnTeams.map((column) => (
							<div key={column.team} className="it-org-col">
								<p className="it-org-team">{column.team}</p>
								{column.tools.map((tool) => {
									const i = n++
									return (
										<div
											key={tool}
											className="it-org-tool"
											style={seg(0.34 + i * 0.022, 0.46 + i * 0.022, {
												'--fx': `${((scatter(i, 9) - 0.5) * 900).toFixed(0)}px`,
												'--fy': `${((scatter(i, 10) - 0.5) * 600).toFixed(0)}px`,
												'--fr': `${((scatter(i, 11) - 0.5) * 50).toFixed(1)}deg`,
											})}
										>
											<span className="it-org-tool-name">{tool}</span>
											<span className="it-org-tool-badges">
												<i title="Credentials in Kody">🔒</i>
												<i title="Team access">◈</i>
												<i title="Activity">◷</i>
											</span>
										</div>
									)
								})}
							</div>
						))}
					</div>
				</div>
			</div>
		</section>
	)
}

function Pillars() {
	const count = pillars.length
	return (
		<section
			className="it-scene it-pillars"
			ref={sceneRef()}
			data-scene
			style={{ '--count': String(count) } as Vars}
			aria-label="How Kody runs internal tools"
		>
			<div className="it-stage">
				<div className="it-pillars-list">
					<ChapterMark n="06" label="One home" />
					<ol>
						{pillars.map((pillar, i) => (
							<li
								key={pillar.id}
								className="it-pillar"
								style={seg(i / count, (i + 1) / count, { '--i': String(i) })}
							>
								<p className="it-pillar-kicker">
									<span>0{i + 1}</span>
									{pillar.kicker}
								</p>
								<h3>{pillar.title}</h3>
								<p className="it-pillar-body">{pillar.body}</p>
							</li>
						))}
					</ol>
				</div>
				<div className="it-pillars-visual" aria-hidden="true">
					<PillarAgents i={0} count={count} />
					<PillarCredentials i={1} count={count} />
					<PillarAccess i={2} count={count} />
					<PillarApps i={3} count={count} />
					<PillarTriggers i={4} count={count} />
					<PillarActivity i={5} count={count} />
				</div>
			</div>
		</section>
	)
}

function visualStyle(i: number, count: number) {
	return seg(i / count, (i + 1) / count)
}

function PillarAgents({ i, count }: { i: number; count: number }) {
	return (
		<div className="it-vis it-vis-agents" style={visualStyle(i, count)}>
			<div className="it-orbit">
				{agents.map((agent, k) => (
					<span
						key={agent.slug}
						className="it-orbit-item"
						style={{ '--k': String(k), '--n': String(agents.length) } as Vars}
					>
						<AgentGlyph slug={agent.slug} size={26} />
					</span>
				))}
			</div>
			<div className="it-orbit-core">
				<KodyMark size={44} title="" />
			</div>
			<div className="it-package-card">
				<p>@acme/refunds-admin</p>
				<span>repo · v1.4 published · 3 collaborators</span>
			</div>
		</div>
	)
}

function PillarCredentials({ i, count }: { i: number; count: number }) {
	return (
		<div className="it-vis it-vis-creds" style={visualStyle(i, count)}>
			<div className="it-flow">
				<div className="it-node">
					<AgentGlyph slug="claude-code" size={22} />
					<span>Agent</span>
					<code>stripe.refunds.create()</code>
				</div>
				<div className="it-wire">
					<i className="it-packet" />
				</div>
				<div className="it-node it-node-kody">
					<KodyMark size={22} title="" />
					<span>Kody boundary</span>
					<code>+ Authorization: ••••••</code>
				</div>
				<div className="it-wire it-wire-ok">
					<i className="it-packet" />
				</div>
				<div className="it-node it-node-ok">
					<span className="it-node-icon">✓</span>
					<span>api.stripe.com</span>
					<code>approved host</code>
				</div>
			</div>
			<div className="it-flow-blocked">
				<span className="it-node-icon">✕</span>
				<span>
					<b>paste-bin.example</b> not an approved host. The key never leaves.
				</span>
			</div>
		</div>
	)
}

const accessPeople = [
	['Sam Rivera', 'Platform', 'Manage'],
	['Support team', '12 people', 'Use'],
	['Dev Patel', 'Support', 'Contribute'],
	['Finance team', '6 people', 'No access'],
] as const

function PillarAccess({ i, count }: { i: number; count: number }) {
	return (
		<div className="it-vis it-vis-access" style={visualStyle(i, count)}>
			<div className="it-panel">
				<p className="it-panel-title">
					refunds-admin <span>People & access</span>
				</p>
				{accessPeople.map(([name, sub, role]) => (
					<div key={name} className="it-person">
						<span className="it-avatar">
							{name
								.split(' ')
								.map((w) => w[0])
								.join('')}
						</span>
						<span className="it-person-name">
							{name}
							<small>{sub}</small>
						</span>
						<span
							className={`it-role it-role-${role.split(' ')[0]?.toLowerCase()}`}
						>
							{role}
						</span>
					</div>
				))}
				<p className="it-panel-note">
					Use runs the tool. It never reveals the Stripe key.
				</p>
			</div>
		</div>
	)
}

function PillarApps({ i, count }: { i: number; count: number }) {
	return (
		<div className="it-vis it-vis-apps" style={visualStyle(i, count)}>
			<div className="it-browser">
				<div className="it-browser-bar">
					<span className="it-tool-dots">
						<i />
						<i />
						<i />
					</span>
					<span className="it-url">
						<span className="it-lock">🔒</span> refunds-admin--acme.kody.run
					</span>
				</div>
				<div className="it-browser-body">
					<p className="it-app-h">Refunds</p>
					{[
						['#48213', 'Jun Park', '$84.00', 'Refunded'],
						['#48207', 'Lena Ortiz', '$12.50', 'Pending'],
						['#48199', 'Omar Haddad', '$230.00', 'Refunded'],
					].map(([id, name, amt, status]) => (
						<div key={id} className="it-app-row">
							<span>{id}</span>
							<span>{name}</span>
							<span>{amt}</span>
							<span className={status === 'Pending' ? 'it-pending' : 'it-done'}>
								{status}
							</span>
						</div>
					))}
					<p className="it-app-foot">
						Signed in as dev@acme.com · Support team
					</p>
				</div>
			</div>
			<div className="it-approval">
				<span className="it-approval-dot" />
				v1.5 held for approval · Sam approves
			</div>
		</div>
	)
}

function PillarTriggers({ i, count }: { i: number; count: number }) {
	return (
		<div className="it-vis it-vis-triggers" style={visualStyle(i, count)}>
			{[
				['◷', 'Every Monday 7:00', 'cash-report'],
				['↯', 'Webhook · Stripe dispute.created', 'dispute-triage'],
				['✉', 'Email to ops+vendors@', 'vendor-intake'],
			].map(([icon, signal, tool], k) => (
				<div
					key={tool}
					className="it-trigger"
					style={{ '--k': String(k) } as Vars}
				>
					<span className="it-trigger-icon">{icon}</span>
					<span className="it-trigger-signal">{signal}</span>
					<span className="it-trigger-arrow" />
					<span className="it-trigger-tool">{tool}</span>
					<span className="it-trigger-ok">ran</span>
				</div>
			))}
			<p className="it-trigger-note">No chat open. No laptop awake.</p>
		</div>
	)
}

function PillarActivity({ i, count }: { i: number; count: number }) {
	return (
		<div className="it-vis it-vis-activity" style={visualStyle(i, count)}>
			<div className="it-log">
				<p className="it-panel-title">
					Activity <span>Acme, Inc.</span>
				</p>
				<div className="it-log-scroll">
					<div className="it-log-track">
						{[...activityLines, ...activityLines].map(
							([time, who, verb, what], k) => (
								<p
									key={k}
									className={
										verb === 'failed to run'
											? 'it-log-line it-log-warn'
											: 'it-log-line'
									}
								>
									<time>{time}</time>
									<b>{who}</b> {verb} <span>{what}</span>
								</p>
							),
						)}
					</div>
				</div>
			</div>
		</div>
	)
}

function TwoWays() {
	const hydrated = useHydrated()
	const [mode, setMode] = useState<'dev' | 'everyone'>('dev')
	const [pinned, setPinned] = useState(false)
	// Auto-cycle until someone picks a side. The ref callback owns the timer,
	// so dropping the ref (after a pick) clears it.
	const cycleRef = useCallback((node: HTMLDivElement | null) => {
		if (!node) return
		return whileMediaMatches(allowMotion, () => {
			const id = window.setInterval(() => {
				setMode((m) => (m === 'dev' ? 'everyone' : 'dev'))
			}, 7000)
			return () => window.clearInterval(id)
		})
	}, [])
	const choose = (next: 'dev' | 'everyone') => {
		setPinned(true)
		setMode(next)
	}
	return (
		<section className="it-two" aria-labelledby="it-two-title">
			<div className="it-wrap">
				<ChapterMark n="07" label="Two ways in" />
				<h2 id="it-two-title">
					Built for the people who write code,
					<span className="it-dim"> and everyone who never will.</span>
				</h2>
				{hydrated && (
					<div className="it-toggle" role="group" aria-label="Choose a builder">
						<Button
							size="sm"
							variant={mode === 'dev' ? 'primary' : 'ghost'}
							aria-pressed={mode === 'dev'}
							onClick={() => choose('dev')}
						>
							Developers
						</Button>
						<Button
							size="sm"
							variant={mode === 'everyone' ? 'primary' : 'ghost'}
							aria-pressed={mode === 'everyone'}
							onClick={() => choose('everyone')}
						>
							Everyone else
						</Button>
					</div>
				)}
				<div
					ref={pinned ? null : cycleRef}
					className="it-two-stage"
					data-mode={hydrated ? mode : undefined}
					aria-live="polite"
				>
					<div
						className="it-two-pane it-two-dev"
						aria-hidden={hydrated && mode !== 'dev'}
					>
						<div className="it-term">
							<div className="it-term-bar">
								<AgentGlyph slug="claude-code" size={16} /> claude —
								acme/refunds-admin
							</div>
							<pre>
								<span className="it-term-user">
									&gt; Add partial refunds. Use the org Stripe connection.
								</span>
								{'\n'}
								<span className="it-term-dim">
									● Searching Kody for stripe…
								</span>
								{'\n'}
								<span className="it-term-dim">
									● Editing src/refund.ts (+18 −4)
								</span>
								{'\n'}
								<span className="it-term-dim">● Running checks… passed</span>
								{'\n'}
								<span className="it-term-ok">
									✓ Published refunds-admin v1.5, held for approval
								</span>
							</pre>
						</div>
						<ul className="it-two-points">
							<li>Real code in a repo you can clone, fork, and review</li>
							<li>Any agent, any framework, the CLI or the API</li>
							<li>Preview a change, then publish it on purpose</li>
						</ul>
					</div>
					<div
						className="it-two-pane it-two-everyone"
						aria-hidden={hydrated && mode !== 'everyone'}
					>
						<div className="it-chat">
							<p className="it-chat-me">
								I need a PTO tracker my managers can approve requests in.
							</p>
							<p className="it-chat-agent">
								Done. I built it with the HR connection your IT team set up.
								Your managers can open it now.
							</p>
							<div className="it-chat-card">
								<span className="it-lock">🔒</span>
								<span>
									<b>pto-tracker</b>
									<small>
										pto-tracker--acme.kody.run · People team can use
									</small>
								</span>
							</div>
						</div>
						<ul className="it-two-points">
							<li>Ask in plain words, from the agent you already use</li>
							<li>Connections IT approved, so nobody pastes a key</li>
							<li>Share with a team in one step, and it keeps running</li>
						</ul>
					</div>
				</div>
				<p className="it-two-foot">
					IT sets the guardrails once. <em>Everyone builds inside them.</em>
				</p>
			</div>
		</section>
	)
}

function Compare() {
	return (
		<section
			className="it-compare it-scene-pass"
			ref={sceneRef('pass')}
			data-scene
			aria-labelledby="it-compare-title"
		>
			<div className="it-wrap">
				<ChapterMark n="08" label="Where it fits" />
				<h2 id="it-compare-title">
					Tool builders govern what they host.
					<span className="it-dim">
						{' '}
						Your agents already build everywhere else.
					</span>
				</h2>
				<div className="it-compare-table" role="table" aria-label="Comparison">
					<div className="it-compare-row it-compare-headrow" role="row">
						<span role="columnheader">
							<span className="it-visually-hidden">Question</span>
						</span>
						<span role="columnheader">Agent-built, on your own</span>
						<span role="columnheader">Low-code tool builders</span>
						<span role="columnheader" className="it-compare-kody">
							<KodyMark size={18} title="" /> Kody
						</span>
					</div>
					{compareRows.map((row, i) => (
						<div
							key={row.label}
							className="it-compare-row"
							role="row"
							style={{ '--i': String(i) } as Vars}
						>
							<span role="rowheader">{row.label}</span>
							<span role="cell">{row.diy}</span>
							<span role="cell">{row.builders}</span>
							<span role="cell" className="it-compare-kody">
								{row.kody}
							</span>
						</div>
					))}
				</div>
			</div>
		</section>
	)
}

function Close() {
	return (
		<section className="it-close" aria-labelledby="it-close-title">
			<div className="it-close-glow" aria-hidden="true" />
			<div className="it-wrap">
				<ChapterMark n="09" label="Start" />
				<h2 id="it-close-title">
					The tools are coming either way.
					<span className="it-accent"> Decide where they live.</span>
				</h2>
				<p className="it-lede">
					Start with one tool your team already wishes it had. Connect the agent
					they use, connect the system it needs, and decide who can run it,
					change it, and see what it did.
				</p>
				<div className="it-actions">
					<SiteLink className="it-button" href={internalToolsOnboardingHref}>
						Start with one tool <span aria-hidden="true">↗</span>
					</SiteLink>
					<SiteLink className="it-button it-button-quiet" href="/contact">
						Talk to us
					</SiteLink>
					<BuildWithAgentButton business />
				</div>
			</div>
		</section>
	)
}
