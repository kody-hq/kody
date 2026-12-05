import { useCallback, useRef, useState, type CSSProperties } from 'react'
import { Button } from '../../components/button.tsx'
import { Checkbox } from '../../components/choice-controls.tsx'
import { publicAsset } from '../../public-assets.ts'
import { actorColors } from '#universal/collaboration-color.ts'

/**
 * `/features/files` hero: a Kody page with people and agents editing it.
 * The server picks the two agents, so hydration renders the same frame.
 * Each row is sized by the final text, independently of the animated text
 * and carets over it. The server and reduced motion show the last frame;
 * the loop runs only while the page is on screen.
 */

export type FilesHeroAgent = { label: string; icon: string }

type ActorId = 'maya' | 'agentA' | 'theo' | 'agentB'
type BlockId = 'title' | 'goal' | 'draft' | 'video' | 'docs' | 'note'
type Caret = { block: BlockId; at: number; from?: number }
type Frame = {
	goal: number
	docs: number
	video: boolean
	saving: boolean
	carets: Record<ActorId, Caret>
	hold: number
}

const blocks: ReadonlyArray<{
	id: BlockId
	kind: 'heading' | 'paragraph' | 'task' | 'callout'
	text: string
	typed?: 'goal' | 'docs'
}> = [
	{ id: 'title', kind: 'heading', text: 'Launch plan' },
	{
		id: 'goal',
		kind: 'paragraph',
		text: 'Files opens to early access on Tuesday at 10am.',
		typed: 'goal',
	},
	{ id: 'draft', kind: 'task', text: 'Draft the announcement' },
	{ id: 'video', kind: 'task', text: 'Record the demo video' },
	{ id: 'docs', kind: 'task', text: 'Update the Files docs', typed: 'docs' },
	{
		id: 'note',
		kind: 'callout',
		text: 'Agents edit one block without replacing the rest.',
	},
]

const text = (id: BlockId) => blocks.find((block) => block.id === id)!.text
const goalTyped = ' at 10am.'.length
const goalBase = text('goal').length - goalTyped
const docsLength = text('docs').length
const videoSelection = text('video').indexOf('demo video')
const noteSelection = text('note').indexOf('one block')

function buildFrames(): Array<Frame> {
	const events: Array<{ at: number; apply: (frame: Frame) => void }> = []
	for (let index = 1; index <= docsLength; index++)
		events.push({
			at: 600 + index * 80,
			apply: (frame) => {
				frame.docs = index
				frame.carets.agentA = { block: 'docs', at: index }
			},
		})
	for (let index = 1; index <= goalTyped; index++)
		events.push({
			at: 1300 + index * 110,
			apply: (frame) => {
				frame.goal = goalBase + index
				frame.carets.agentB = { block: 'goal', at: goalBase + index }
			},
		})
	events.push(
		{ at: 600, apply: (frame) => void (frame.saving = true) },
		{
			at: 1500,
			apply: (frame) =>
				void (frame.carets.maya = {
					block: 'video',
					from: videoSelection,
					at: text('video').length,
				}),
		},
		{
			at: 2100,
			apply: (frame) =>
				void (frame.carets.theo = {
					block: 'note',
					from: noteSelection,
					at: noteSelection + 'one block'.length,
				}),
		},
		{ at: 2800, apply: (frame) => void (frame.saving = false) },
		{
			at: 3000,
			apply: (frame) => void (frame.carets.maya = { block: 'video', at: 0 }),
		},
		{
			at: 3400,
			apply: (frame) => {
				frame.video = true
				frame.saving = true
			},
		},
		{
			at: 4000,
			apply: (frame) => {
				frame.saving = false
				frame.carets.maya = { block: 'draft', at: text('draft').length }
			},
		},
		{
			at: 4400,
			apply: (frame) =>
				void (frame.carets.theo = {
					block: 'title',
					at: text('title').length,
				}),
		},
		{ at: 7800, apply: () => {} },
	)
	events.sort((a, b) => a.at - b.at)
	let current: Frame = {
		goal: goalBase,
		docs: 0,
		video: false,
		saving: false,
		hold: 0,
		carets: {
			agentA: { block: 'docs', at: 0 },
			agentB: { block: 'goal', at: goalBase },
			maya: { block: 'draft', at: text('draft').length },
			theo: { block: 'title', at: text('title').length },
		},
	}
	const frames: Array<Frame> = []
	let time = 0
	for (const event of events) {
		if (event.at > time) {
			current.hold = event.at - time
			frames.push(current)
			time = event.at
			current = structuredClone(current)
		}
		event.apply(current)
	}
	current.hold = 3200
	frames.push(current)
	return frames
}

const filesHeroFrames = buildFrames()
const lastFrame = filesHeroFrames.length - 1
const fadeMs = 320

export function FilesHero(props: { agents: ReadonlyArray<FilesHeroAgent> }) {
	const [agentA, agentB] = props.agents
	const actors: Record<
		ActorId,
		{ name: string; icon?: string; color: string }
	> = {
		maya: { name: 'Maya', color: actorColors[1] },
		agentA: {
			name: agentA?.label ?? 'Agent',
			icon: agentA?.icon,
			color: actorColors[0],
		},
		theo: { name: 'Theo', color: actorColors[4] },
		agentB: {
			name: agentB?.label ?? 'Agent',
			icon: agentB?.icon,
			color: actorColors[2],
		},
	}
	const [index, setIndex] = useState(lastFrame)
	const [fading, setFading] = useState(false)
	const [paused, setPaused] = useState<boolean | null>(null)
	const position = useRef(lastFrame)

	const play = useCallback(
		(node: HTMLElement | null) => {
			if (!node || paused === true) return
			const reduce = matchMedia('(prefers-reduced-motion: reduce)')
			if (paused === null && reduce.matches) {
				setPaused(true)
				return
			}
			let timer: ReturnType<typeof setTimeout> | undefined
			const step = (at: number) => {
				timer = setTimeout(() => {
					if (at < lastFrame) {
						position.current = at + 1
						setIndex(at + 1)
						step(at + 1)
						return
					}
					setFading(true)
					timer = setTimeout(() => {
						position.current = 0
						setIndex(0)
						setFading(false)
						step(0)
					}, fadeMs)
				}, filesHeroFrames[at]!.hold)
			}
			// A cancelled fade would otherwise leave the page invisible.
			const halt = () => {
				clearTimeout(timer)
				setFading(false)
			}
			const observer = new IntersectionObserver(([entry]) => {
				halt()
				if (entry?.isIntersecting) step(position.current)
			})
			observer.observe(node)
			return () => {
				observer.disconnect()
				halt()
			}
		},
		[paused],
	)

	const frame = filesHeroFrames[index]!
	const agentNames = `${actors.agentA.name} and ${actors.agentB.name}`
	return (
		<figure className="ui-window fx-page" ref={play}>
			<div className="ui-title fx-page-bar">
				<span className="fx-crumbs" aria-hidden="true">
					<span>Files</span>
					<span className="fx-crumb-sep">›</span>
					<span>Launch</span>
					<span className="fx-crumb-sep">›</span>
					<strong>Launch plan</strong>
				</span>
				<span className="fx-presence" aria-hidden="true">
					{(Object.keys(actors) as Array<ActorId>).map((id) => (
						<span
							key={id}
							className="fx-avatar"
							style={{ '--who': actors[id].color } as CSSProperties}
						>
							{actors[id].icon ? (
								<AgentIcon icon={actors[id].icon} />
							) : (
								actors[id].name.slice(0, 1)
							)}
						</span>
					))}
				</span>
				<span className="fx-sync" aria-hidden="true">
					{frame.saving ? 'Saving…' : 'Saved'}
				</span>
				<Button
					size="xs"
					variant="ghost"
					type="button"
					className="fx-play"
					onClick={() => setPaused(paused !== true)}
				>
					{paused === true ? 'Play demo' : 'Pause demo'}
				</Button>
			</div>
			<div
				className="fx-doc"
				data-fading={fading ? '' : undefined}
				aria-hidden="true"
			>
				{blocks.map((block) => {
					const visible = block.typed ? frame[block.typed] : block.text.length
					const carets = (Object.keys(actors) as Array<ActorId>).filter(
						(id) => frame.carets[id].block === block.id,
					)
					return (
						<div key={block.id} className="fx-block" data-kind={block.kind}>
							{block.kind === 'task' ? (
								<Checkbox
									tabIndex={-1}
									readOnly
									checked={
										block.id === 'draft' ||
										(block.id === 'video' && frame.video)
									}
								/>
							) : null}
							<span className="fx-text">
								<span className="fx-text-size">{block.text}</span>
								<span className="fx-text-content">
									{renderText(block.text, visible, carets, frame, actors)}
								</span>
							</span>
						</div>
					)
				})}
			</div>
			<figcaption className="visually-hidden">
				Demo of a Kody page called Launch plan. Maya, Theo, {agentNames} edit it
				at the same time, each with a labelled cursor: one agent adds a task,
				the other sets the launch time, and Maya checks off the demo video.
			</figcaption>
		</figure>
	)
}

function renderText(
	value: string,
	visible: number,
	carets: Array<ActorId>,
	frame: Frame,
	actors: Record<ActorId, { name: string; icon?: string; color: string }>,
) {
	const cuts = new Set([0, visible, value.length])
	let selection: { from: number; to: number; color: string } | null = null
	for (const id of carets) {
		const caret = frame.carets[id]
		cuts.add(caret.at)
		if (caret.from !== undefined) {
			cuts.add(caret.from)
			selection = { from: caret.from, to: caret.at, color: actors[id].color }
		}
	}
	const points = [...cuts].sort((a, b) => a - b)
	const out = []
	for (const [position, start] of points.entries()) {
		for (const id of carets)
			if (frame.carets[id].at === start)
				out.push(<CaretMark key={id} actor={actors[id]} flip={start > 30} />)
		const end = points[position + 1]
		if (end === undefined) break
		const piece = value.slice(start, end)
		const selected = selection && start >= selection.from && end <= selection.to
		out.push(
			<span
				key={start}
				className={start >= visible ? 'fx-untyped' : undefined}
				style={
					selected
						? ({ '--who': selection!.color } as CSSProperties)
						: undefined
				}
				data-selected={selected ? '' : undefined}
			>
				{piece}
			</span>,
		)
	}
	return out
}

function CaretMark(props: {
	actor: { name: string; icon?: string; color: string }
	flip: boolean
}) {
	return (
		<span
			className="fx-caret"
			data-flip={props.flip ? '' : undefined}
			style={{ '--who': props.actor.color } as CSSProperties}
		>
			<span className="fx-caret-label">
				{props.actor.icon ? <AgentIcon icon={props.actor.icon} /> : null}
				{props.actor.name}
			</span>
		</span>
	)
}

function AgentIcon(props: { icon: string }) {
	return (
		<span
			className="fx-agent-icon"
			style={
				{
					'--icon': `url("${publicAsset(`/images/icons/${props.icon}.svg`)}")`,
				} as CSSProperties
			}
		/>
	)
}
