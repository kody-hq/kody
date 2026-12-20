import { channel } from 'node:diagnostics_channel'
import type { ExecuteProgress, FileProgress } from './workload-tail.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpProtocolClassification } from '#mcp/protocol-metrics.ts'

// Short-lived origin traces only. These labels never key a usage counter,
// determine a payer or enter a cached Worker factory.
export const workloadChannelName = 'kody:origin-workload-v1'
const markers = channel(workloadChannelName)
const isolate = isolateState<string | null>(() => null)

type RepoWorkload = 'repo_browse' | 'repo_raw' | 'repo_readme'
type McpWorkload = 'mcp_listen' | 'mcp_session_get' | 'mcp_tool' | 'mcp_other'
export const treePhases = [
	'snapshot',
	'native',
	'native_tree',
	'native_blob',
	'git',
	'git_fetch',
	'git_walk',
] as const
type Source = (typeof treePhases)[number]
type RawSource = 'artifact_file' | 'tree_value' | 'native_blob'
type ReadResult =
	| 'file'
	| 'directory'
	| 'empty'
	| 'too_large'
	| 'missing'
	| 'error'

export function workloadOwner(id: OwnerId | undefined | null) {
	return typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) ? id : null
}

function start(
	request: Request,
	scope:
		| {
				workspaceId: OwnerId
				workload: McpWorkload
				lane: McpProtocolClassification['lane']
		  }
		| { resourceOwnerId: OwnerId; workload: RepoWorkload }
		| {
				resourceOwnerId: null
				workload: 'file_browse' | 'file_raw' | 'api_execute'
		  },
) {
	try {
		const colo = request.cf?.colo
		const id =
			'workspaceId' in scope ? scope.workspaceId : scope.resourceOwnerId
		const orgId = workloadOwner(id)
		const identity = {
			attemptId: crypto.randomUUID(),
			isolateId: (isolate.current ??= crypto.randomUUID()),
			workload: scope.workload,
			colo: typeof colo === 'string' && /^[A-Z]{3}$/.test(colo) ? colo : null,
			workspaceId: 'workspaceId' in scope ? orgId : null,
			resourceOwnerId: 'resourceOwnerId' in scope ? orgId : null,
			lane: 'lane' in scope ? scope.lane : null,
		}
		// A memory failure can interrupt the invocation before its last marker.
		// Count starts independently so missing tails remain measurable.
		try {
			console.info({ event: 'kody_workload_start', ...identity })
		} catch {
			// An unavailable log sink need not suppress the independent marker.
		}
		markers.publish(identity)
		return identity.attemptId
	} catch {
		// Best effort, including when diagnostics are unavailable.
		return null
	}
}

export function startExecuteWorkload(request: Request) {
	const attemptId = start(request, {
		resourceOwnerId: null,
		workload: 'api_execute',
	})
	if (!attemptId) return
	return (executeProgress: ExecuteProgress) => {
		try {
			markers.publish({ attemptId, executeProgress })
		} catch {
			// A missing diagnostic must not fail or retry the operation.
		}
	}
}

export function startFileWorkload(
	request: Request,
	workload: 'file_browse' | 'file_raw',
) {
	const attemptId = start(request, { resourceOwnerId: null, workload })
	if (!attemptId) return
	return (fileProgress: FileProgress) => {
		try {
			markers.publish({ attemptId, fileProgress })
		} catch {
			// The route must keep running if the diagnostics sink is unavailable.
		}
	}
}

export function markMcpWorkload(
	request: Request,
	workspaceId: OwnerId,
	classification: Pick<McpProtocolClassification, 'lane' | 'method'>,
) {
	// Only the allowlisted category crosses the diagnostics boundary. The
	// method, client name and RPC ids all come from the caller.
	const workload =
		classification.method === 'subscriptions/listen'
			? 'mcp_listen'
			: classification.method === 'http:GET'
				? 'mcp_session_get'
				: classification.method === 'tools/call'
					? 'mcp_tool'
					: 'mcp_other'
	start(request, { workspaceId, workload, lane: classification.lane })
}

export type RepoReadTrace = ReturnType<typeof startRepoRead>

export function startRepoRead(
	request: Request,
	resourceOwnerId: OwnerId,
	workload: RepoWorkload,
) {
	const attemptId = start(request, { resourceOwnerId, workload })
	let treePhase: Source = 'snapshot'
	let rawSource: RawSource | undefined
	let fetches = 0
	let decodedBytes = 0
	let decodedFiles = 0
	let upstreamError = false
	let finished = false
	let treeReads = 0
	let blobBytes = 0
	let blobs = 0
	let treeCheckpoint = 1
	// Record progress before a large walk can fail. At most four extra
	// markers per operation, even for huge trees or repeated fetches.
	let checkpoint = 1024 * 1024
	function publish(
		result?: ReadResult,
		returnedBytes?: number,
		listedPaths?: number,
	) {
		// A deadline can settle before Git stops calling its progress hooks.
		if (!attemptId || finished) return
		try {
			markers.publish({
				attemptId,
				treePhase,
				rawSource,
				fetches,
				treeReads,
				blobs,
				blobBytes,
				listedPaths,
				decodedBytes,
				decodedFiles,
				upstreamError,
				result,
				returnedBytes,
			})
		} catch {
			// A closed trace must not change the response or trigger a retry.
		}
	}
	publish()
	return {
		raw(value: RawSource) {
			rawSource = value
			publish()
		},
		rawGitFetch() {
			// A raw file can require a second fetch after a completed tree walk.
			// Keep the tree phase so both operations remain visible.
			fetches++
			publish()
		},
		phase(value: Source) {
			treePhase = value
			if (value === 'git_fetch') fetches++
			publish()
		},
		treeRead() {
			treePhase = 'native_tree'
			treeReads++
			// The final marker always has the exact count. Bound progress logs
			// independently of the number of directories and retried calls.
			if (treeReads === treeCheckpoint && treeCheckpoint <= 4096) {
				treeCheckpoint *= 8
				publish()
			}
		},
		blob(bytes: number) {
			treePhase = 'native_blob'
			blobs++
			blobBytes += bytes
			publish()
		},
		decoded(bytes: number) {
			decodedBytes += bytes
			decodedFiles++
			if (decodedBytes >= checkpoint && checkpoint <= 64 * 1024 * 1024) {
				checkpoint *= 4
				publish()
			}
		},
		error() {
			upstreamError = true
			publish('error')
		},
		finish(result: ReadResult, returnedBytes?: number, listedPaths?: number) {
			if (result === 'error') upstreamError = true
			publish(result, returnedBytes, listedPaths)
			finished = true
		},
	}
}
