import type { buildScope } from './builds.ts'
import type { BuildFilters } from '#universal/builds.ts'

type Scope = Awaited<ReturnType<typeof buildScope>>
export type BuildUpdate =
	| { type: 'history'; data: Awaited<ReturnType<Scope['list']>> }
	| { type: 'detail'; after?: number; data: Awaited<ReturnType<Scope['read']>> }

// One bounded HTTP stream per open page. The DO wakes the next read as soon
// as a producer writes. Pull supplies backpressure, and a new request renews
// workspace and log authorization even when a build is quiet.
export function buildFeedResponse(
	scope: Scope,
	input:
		| {
				type: 'detail'
				id: string
				after: number
				withOutput: boolean
				outputRevision?: number
		  }
		| { type: 'history'; filters: BuildFilters; revision: string },
	signal: AbortSignal,
	defer: (task: Promise<unknown>) => void,
) {
	const encoder = new TextEncoder()
	const started = Date.now()
	let cursor =
		input.type === 'detail' && input.withOutput === scope.canSeeLogs
			? input.after
			: undefined
	let revision = input.type === 'history' ? input.revision : undefined
	let outputRevision = input.type === 'detail' ? (input.outputRevision ?? 0) : 0
	let cancelled = false
	let frames = 0
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (cancelled) return
			if (signal.aborted) return controller.close()
			let update: BuildUpdate
			let terminal = false
			if (input.type === 'detail') {
				const data = await scope.read(input.id, cursor, outputRevision)
				if ((data.outputRevision ?? 0) !== outputRevision) cursor = undefined
				outputRevision = data.outputRevision ?? 0
				update = { type: 'detail', after: cursor, data }
				cursor = data.events.at(-1)?.seq ?? cursor ?? 0
				terminal = !data.run.active && !data.awaitingPublish
			} else {
				const data = await scope.list(input.filters, defer, revision)
				revision = data.revision
				update = { type: 'history', data }
			}
			if (cancelled) return
			// A quiet read can straddle the authorization window. Reconnect
			// from the last delivered cursor before forwarding more output.
			if (signal.aborted || Date.now() - started >= 20_000)
				return controller.close()
			controller.enqueue(encoder.encode(JSON.stringify(update) + '\n'))
			if (terminal || ++frames >= 64) controller.close()
		},
		cancel() {
			cancelled = true
		},
	})
	return new Response(stream, {
		headers: {
			'Content-Type': 'application/x-ndjson; charset=utf-8',
			'Cache-Control': 'private, no-store, no-transform',
			'X-Content-Type-Options': 'nosniff',
		},
	})
}
