import { getRequestContext } from '#worker/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { FileProgress } from './workload-tail.ts'
import { startFileWorkload, workloadOwner } from './workload-trace.ts'

export type FileRequestTrace = ReturnType<typeof createTrace>

export function startFileRequest(request: Request) {
	if (request.method !== 'GET') return
	try {
		const context = getRequestContext(request)
		if (!context || context.fileRequest) return context?.fileRequest
		const match = /^\/@[^/]+\/[^/]+\/(tree|files|raw)(?:\/|$)/.exec(
			new URL(request.url).pathname,
		)
		if (!match) return
		const send = startFileWorkload(
			request,
			match[1] === 'raw' ? 'file_raw' : 'file_browse',
		)
		if (!send) return
		context.fileRequest = createTrace(send)
		return context.fileRequest
	} catch {
		// A missing diagnostic must not prevent rendering.
		return
	}
}

// Retain only a fixed set of counters. Copy each checkpoint so earlier
// observations still describe the work in flight when a request is interrupted.
function createTrace(send: (progress: FileProgress) => void) {
	const started = Date.now()
	let active = true
	let readerId = 0
	let viewId = 0
	let remaining = 12
	let checkpoint = 1_048_576
	const state: FileProgress = {
		fileSource: 'unresolved',
		resourceOwnerId: null,
		treeLoads: 0,
		namedRef: false,
		snapshotChunks: 0,
		chunkedSnapshotBytes: 0,
		namedGitFetches: 0,
		namedGitFiles: 0,
		namedGitBytes: 0,
		rawGitFetches: 0,
	}
	function publish(final = false) {
		if (!active || (!final && remaining <= 0)) return
		if (final) active = false
		else remaining--
		send({ ...state })
	}
	publish()
	return {
		select(
			kind: 'listing' | 'package' | 'plain',
			storedOwner: OwnerId | undefined,
			namedRef: boolean,
		) {
			const owner = workloadOwner(storedOwner)
			if (
				state.treeLoads &&
				(state.fileSource !== kind || state.resourceOwnerId !== owner)
			) {
				state.fileSource = 'mixed'
				state.resourceOwnerId = null
			} else {
				state.fileSource = kind
				state.resourceOwnerId = owner
			}
			state.treeLoads++
			state.namedRef ||= namedRef
			publish()
		},
		reader(kind: NonNullable<FileProgress['fileReader']>) {
			const id = ++readerId
			state.fileReader = kind
			state.readerHit = false
			publish()
			return () => {
				// An older read may finish while another reader is still running.
				if (id !== readerId) return
				state.readerHit = true
				publish()
			}
		},
		chunked(bytes: number, parts: number) {
			state.snapshotChunks += parts
			state.chunkedSnapshotBytes += bytes
			publish()
		},
		// The existing repo_* attempt reports the plain-repository tree walk.
		namedGit() {
			let reading = true
			return {
				phase(phase: string) {
					if (reading && phase === 'git_fetch') {
						state.namedGitFetches++
						publish()
					}
				},
				decoded(bytes: number) {
					if (!reading) return
					state.namedGitFiles++
					state.namedGitBytes += bytes
					if (state.namedGitBytes >= checkpoint) {
						checkpoint *= 4
						publish()
					}
				},
				close() {
					reading = false
				},
			}
		},
		rawRead(onFetch?: () => void) {
			// Retain only the counters while an underlying fetch outlives its deadline.
			let reading = true
			return {
				onGitFetch() {
					if (!reading) return
					onFetch?.()
					state.rawGitFetches++
					publish()
				},
				close() {
					reading = false
				},
			}
		},
		raw(source: NonNullable<FileProgress['fileRawSource']>, bytes: number) {
			state.fileRawSource = source
			state.rawBytes = bytes
			publish()
		},
		render(
			kind: NonNullable<FileProgress['fileView']>,
			paths: number,
			bytes: number | null,
		) {
			const id = ++viewId
			state.fileView = kind
			state.viewPaths = paths
			state.viewBytes = bytes ?? undefined
			const at = Date.now()
			state.viewStartMs = Math.max(0, at - started)
			state.highlightMs = undefined
			publish()
			return () => {
				if (id !== viewId) return
				state.highlightMs = Math.max(0, Date.now() - at)
				publish()
			}
		},
		headers() {
			state.headersMs = Math.max(0, Date.now() - started)
			publish(true)
		},
	}
}
