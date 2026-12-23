import { renderToStaticMarkup } from 'react-dom/server'
import { expect, onTestFinished, test, vi } from 'vitest'
import type {
	ChatActor,
	ChatParticipant,
	ChatActivity,
} from '#universal/kody-chat.ts'
import { ActivityLine, typingSignal } from './activity.tsx'

const self: ChatActor = {
	id: 'me',
	username: 'alex',
	name: 'Alex',
	kind: 'human',
	source: 'website',
	profile: null,
}
const human = { ...self, id: '2', name: 'Sam' }
const bot: ChatActor = {
	...human,
	id: '3',
	kind: 'agent',
	name: 'Planner',
	source: 'package',
}
function participant(
	actor: ChatActor,
	state: ChatActivity['state'],
	detail: Partial<ChatActivity> = {},
): ChatParticipant {
	return {
		actor,
		online: true,
		canControl: false,
		stopped: false,
		activity: {
			state,
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			...detail,
		},
	}
}
function render(
	participants: Array<ChatParticipant>,
	threadId?: number,
	paused = false,
) {
	return renderToStaticMarkup(
		<ActivityLine
			snapshot={{ self, participants, paused }}
			threadId={threadId}
		/>,
	)
}

test('the same fixed-height status line renders with or without signals and separates agent intent from typing', () => {
	const idle = render([])
	expect(idle).toContain('role="status"')
	expect(idle).toContain('height:1.5rem')
	expect(idle).toContain('height:2.25rem')
	expect(render([participant(human, 'typing')])).toContain('Sam is typing…')
	const both = render([
		participant(bot, 'responding', { sequence: 14 }),
		participant(human, 'typing'),
	])
	expect(both).toContain('Planner is preparing a reply to #14')
	expect(both).toContain('aria-label="Agent"')
	expect(both).toContain('Sam is typing…')
	expect(both).toContain('+1 more')
	expect(both).toContain('height:1.5rem')
	expect(both).toContain('height:2.25rem')
})
test('no own, unrelated, paused, stopped or stale activity is announced', () => {
	const p = participant(bot, 'acknowledged', { sequence: 12, threadId: 3 })
	expect(render([p], 3)).toContain('Planner acknowledged #12')
	for (const html of [
		render([p]),
		render([p], 4),
		render([p], 3, true),
		render([{ ...p, stopped: true }], 3),
		render([participant(self, 'typing')]),
		render([
			participant(bot, 'responding', { expiresAt: new Date(0).toISOString() }),
		]),
	])
		expect(html).not.toContain('title=')
})
test('a slow start serializes a later idle, drops duplicate sends and never carries a draft', async () => {
	let release!: () => void
	const pending = new Promise<void>((resolve) => {
		release = resolve
	})
	const submit = vi.fn(async () => {
		await pending
		return { activity: null }
	})
	const signal = typingSignal({ roomId: 'room', submit }, 7)
	signal(false)
	signal(true)
	signal(true)
	signal(false)
	signal(false)
	expect(submit).toHaveBeenCalledTimes(1)
	expect(submit).toHaveBeenCalledWith({
		type: 'activity',
		room_id: 'room',
		thread_id: 7,
		state: 'typing',
	})
	release()
	await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2))
	expect(submit).toHaveBeenLastCalledWith({
		type: 'activity',
		room_id: 'room',
		thread_id: 7,
		state: 'idle',
	})
})
test('typing renews at most once per three seconds and recovers after a failed heartbeat', async () => {
	vi.useFakeTimers()
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const submit = vi
		.fn(async () => ({ activity: null }))
		.mockRejectedValueOnce(new Error('lost'))
	const signal = typingSignal({ roomId: 'room', submit })
	signal(true)
	await vi.advanceTimersByTimeAsync(2999)
	signal(true)
	expect(submit).toHaveBeenCalledTimes(1)
	await vi.advanceTimersByTimeAsync(1)
	signal(true)
	expect(submit).toHaveBeenCalledTimes(2)
	await vi.advanceTimersByTimeAsync(8000)
	expect(submit).toHaveBeenCalledTimes(2)
})
