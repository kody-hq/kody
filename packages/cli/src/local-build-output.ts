import type { BuildUploadProgress } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { builderTranscript } from './execution-context/build-output.js'
import { ticketFetch, type PublishBuildTicket } from './local-publish-build.js'

/** A single writer keeps the upload cursor ordered. A retried batch carries
 * the same offset. Recording output must never block publication on a
 * disconnected log endpoint. */
export function localBuildOutput(
	fetchFn: typeof fetch,
	ticket: Pick<PublishBuildTicket, 'ticket' | 'uploadUrl'>,
) {
	let pending = Promise.resolve()
	let limit = Infinity
	let stopped = false
	let cursor = 0
	const close = new AbortController()
	function queue(
		offset: number,
		lines: Array<string>,
		upload?: BuildUploadProgress,
		failed = false,
	) {
		pending = pending.then(async () => {
			for (let attempt = 0; attempt < 2; attempt++) {
				if ((stopped && !failed) || close.signal.aborted || Date.now() >= limit)
					return
				try {
					await ticketFetch(fetchFn, ticket, '/log', {
						method: 'POST',
						signal: AbortSignal.any([close.signal, AbortSignal.timeout(1500)]),
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							offset,
							lines,
							...(upload ? { upload } : {}),
							...(failed ? { failed } : {}),
						}),
					})
					return
				} catch {
					if (attempt) stopped = true
				}
			}
		})
	}
	const output = builderTranscript([ticket.ticket], (offset, lines, upload) => {
		cursor = offset + lines.length
		let batch: Array<string> = []
		let bytes = 0
		for (const line of lines) {
			const size = Buffer.byteLength(JSON.stringify(line)) + 1
			if (batch.length >= 32 || bytes + size > 128 * 1024) {
				queue(offset, batch)
				offset += batch.length
				batch = []
				bytes = 0
			}
			batch.push(line)
			bytes += size
		}
		if (batch.length) queue(offset, batch, upload)
	})
	return {
		line: output.line,
		async finish(failed = false) {
			output.finish(failed)
			if (failed) queue(cursor, [], undefined, true)
			limit = Date.now() + 2000
			const timeout = setTimeout(() => close.abort(), 2000)
			try {
				await pending
			} finally {
				clearTimeout(timeout)
			}
		},
	}
}
