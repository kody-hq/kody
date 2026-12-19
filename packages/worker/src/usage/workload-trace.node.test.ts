import { channel } from 'node:diagnostics_channel'
import { expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { consoleInfo } from '#worker/test-support/console-spies.ts'
import {
	markMcpWorkload,
	startRepoRead,
	workloadChannelName,
} from './workload-trace.ts'
import { logWorkloadTails } from './workload-tail.ts'

const workspace = ownerIdFromStored('a'.repeat(64))
const owner = ownerIdFromStored('b'.repeat(64))
const request = new Request('https://example.test/private-file')
const channelForWorkload = channel(workloadChannelName)

function capture(fn: () => void) {
	const entries: Array<TraceDiagnosticChannelEvent> = []
	const record = (message: unknown) => {
		entries.push({ channel: workloadChannelName, message, timestamp: 123 })
	}
	channelForWorkload.subscribe(record)
	try {
		fn()
	} finally {
		channelForWorkload.unsubscribe(record)
	}
	return entries
}

function trace(
	entries: Array<TraceDiagnosticChannelEvent>,
	overrides: Partial<TraceItem> = {},
) {
	return {
		event: {
			response: { status: 200 },
			request: {},
		} as TraceItemFetchEventInfo,
		eventTimestamp: 123,
		outcome: 'ok',
		truncated: false,
		cpuTime: 4,
		wallTime: 5000,
		diagnosticsChannelEvents: entries,
		...overrides,
	}
}

test('two origins on one isolate retain separate scopes and HTTP 200 can still end in a memory failure', () => {
	const first = capture(() =>
		markMcpWorkload(request, workspace, {
			lane: 'modern',
			method: 'subscriptions/listen',
		}),
	)
	const second = capture(() => {
		const read = startRepoRead(request, owner, 'repo_browse')
		read.phase('git_fetch')
		read.phase('git_walk')
		read.decoded(1024)
		read.phase('git_fetch')
		read.phase('git_walk')
		read.decoded(2048)
		read.finish('file')
	})
	expect(first).toHaveLength(1)
	const { isolateId, attemptId } = first[0]!.message
	expect(consoleInfo).toHaveBeenCalledWith(
		expect.objectContaining({
			event: 'kody_workload_start',
			isolateId,
			attemptId,
			workspaceId: workspace,
			resourceOwnerId: null,
		}),
	)
	expect(second[0]!.message.isolateId).toBe(isolateId)
	expect(second[0]!.message.attemptId).not.toBe(attemptId)
	consoleInfo.mockClear()
	logWorkloadTails([trace(first, { outcome: 'exceededMemory' }), trace(second)])
	expect(consoleInfo).toHaveBeenCalledTimes(2)
	expect(consoleInfo).toHaveBeenNthCalledWith(
		1,
		expect.objectContaining({
			event: 'kody_workload_end',
			workload: 'mcp_listen',
			isolateId,
			attemptId,
			httpStatus: 200,
			outcome: 'exceededMemory',
			cpuMs: 4,
			wallMs: 5000,
		}),
	)
	expect(consoleInfo).toHaveBeenNthCalledWith(
		2,
		expect.objectContaining({
			resourceOwnerId: owner,
			workspaceId: null,
			result: 'file',
			treePhase: 'git_walk',
			fetches: 2,
			decodedFiles: 2,
			decodedBytes: 3072,
		}),
	)
	resetIsolateState()
	const next = capture(() =>
		markMcpWorkload(request, workspace, { lane: 'legacy', method: 'http:GET' }),
	)
	expect(next[0]!.message.isolateId).not.toBe(isolateId)
	expect(next[0]!.message.workload).toBe('mcp_session_get')
})

test('a missing completion leaves evidence of the expensive phase without inferring delivery', () => {
	const rows = capture(() => {
		const read = startRepoRead(request, owner, 'repo_raw')
		read.phase('git_fetch')
		read.phase('git_walk')
	})
	logWorkloadTails([
		trace(rows, {
			outcome: 'exceededMemory',
			truncated: true,
			event: null,
			cpuTime: Number.NaN,
		}),
	])
	const end = consoleInfo.mock.calls.at(-1)![0]
	expect(end).toMatchObject({
		event: 'kody_workload_end',
		treePhase: 'git_walk',
		truncated: true,
		httpStatus: null,
		cpuMs: null,
	})
	expect(end.result).toBeUndefined()
	expect(end.returnedBytes).toBeUndefined()
})

test('shared page reads count invocation CPU once and retain a failed upstream read even with an empty result', () => {
	const entries = capture(() => {
		const listing = startRepoRead(request, owner, 'repo_browse')
		const raw = startRepoRead(request, owner, 'repo_raw')
		listing.error()
		raw.finish('file', 16)
		listing.finish('empty')
	})
	consoleInfo.mockClear()
	logWorkloadTails([trace(entries)])
	const calls = consoleInfo.mock.calls.map(([data]) => data)
	expect(calls).toHaveLength(2)
	expect(calls[0]).toMatchObject({
		cpuMs: 4,
		wallMs: 5000,
		upstreamError: true,
		result: 'empty',
	})
	expect(calls[1]).toMatchObject({
		cpuMs: null,
		wallMs: null,
		invocationId: calls[0].attemptId,
		returnedBytes: 16,
		upstreamError: false,
	})
})

test('only known categories and validated fields reach logs', () => {
	const entries = capture(() =>
		markMcpWorkload(request, ownerIdFromStored('private-file'), {
			lane: 'legacy',
			method: 'private-file',
		}),
	)
	entries[0]!.message.extra = 'private-file'
	const other = {
		channel: 'irrelevant',
		message: { extra: 'private-file' },
		timestamp: 10,
	}
	logWorkloadTails([
		trace([other]),
		trace([{ ...other, channel: workloadChannelName }]),
		trace(entries, {
			outcome: 'private-file',
			scriptVersion: { message: 'private-file' },
		}),
	])
	expect(consoleInfo).toHaveBeenCalledTimes(2)
	expect(consoleInfo.mock.calls.at(-1)![0]).toMatchObject({
		workload: 'mcp_other',
		workspaceId: null,
		outcome: 'unknown',
		version: null,
	})
	expect(JSON.stringify(consoleInfo.mock.calls)).not.toContain('private-file')
})

test('a broken diagnostic sink leaves the next event and the caller intact', () => {
	const entries = capture(() =>
		markMcpWorkload(request, workspace, {
			lane: 'modern',
			method: 'tools/call',
		}),
	)
	consoleInfo.mockImplementationOnce(() => {
		throw Error('sink unavailable')
	})
	expect(() =>
		startRepoRead(request, owner, 'repo_readme').finish('missing'),
	).not.toThrow()
	consoleInfo.mockImplementationOnce(() => {
		throw Error('sink unavailable')
	})
	logWorkloadTails([trace(entries), trace(entries)])
	expect(consoleInfo.mock.calls.at(-1)![0]).toMatchObject({
		event: 'kody_workload_end',
		workload: 'mcp_tool',
	})
})

test('a large tree records a bounded number of progress checkpoints across retries', () => {
	const entries = capture(() => {
		const trace = startRepoRead(request, owner, 'repo_raw')
		trace.phase('git_fetch')
		trace.phase('git_walk')
		for (let i = 0; i < 200; i++) trace.decoded(1024 * 1024)
		trace.raw('artifact_file')
		trace.rawGitFetch()
		trace.error()
		trace.raw('tree_value')
		trace.finish('file', 16)
	})
	expect(entries).toHaveLength(13)
	logWorkloadTails([trace(entries)])
	expect(consoleInfo.mock.calls.at(-1)![0]).toMatchObject({
		treePhase: 'git_walk',
		rawSource: 'tree_value',
		fetches: 2,
		upstreamError: true,
		decodedBytes: 200 * 1024 * 1024,
		decodedFiles: 200,
		returnedBytes: 16,
	})
})

test('a page with many reads has bounded tail output and reports coverage loss', () => {
	const entries = capture(() => {
		for (let i = 0; i < 11; i++)
			startRepoRead(request, owner, 'repo_browse').finish('directory')
	})
	consoleInfo.mockClear()
	logWorkloadTails([trace(entries)])
	expect(consoleInfo).toHaveBeenCalledTimes(8)
	expect(consoleInfo.mock.calls.at(-1)![0]).toMatchObject({
		omittedAttempts: 3,
	})
})

test('late Git callbacks cannot replace a completed fallback or a terminal error', () => {
	const entries = capture(() => {
		const read = startRepoRead(request, owner, 'repo_raw')
		read.phase('git_fetch')
		read.phase('git_walk')
		read.decoded(16)
		read.raw('artifact_file')
		const lateFetch = read.rawGitFetch
		read.error()
		read.raw('tree_value')
		read.finish('file', 16)
		// A deadline can return before the underlying operation stops.
		lateFetch()
		read.phase('git_fetch')
		read.decoded(2 * 1024 * 1024)
		read.error()

		const readme = startRepoRead(request, owner, 'repo_readme')
		readme.phase('git_walk')
		readme.finish('error')
		readme.decoded(4 * 1024 * 1024)
	})
	consoleInfo.mockClear()
	logWorkloadTails([trace(entries)])
	const calls = consoleInfo.mock.calls.map(([data]) => data)
	expect(calls).toHaveLength(2)
	expect(calls[0]).toMatchObject({
		result: 'file',
		returnedBytes: 16,
		treePhase: 'git_walk',
		rawSource: 'tree_value',
		upstreamError: true,
		decodedBytes: 16,
		fetches: 1,
	})
	expect(calls[1]).toMatchObject({
		result: 'error',
		treePhase: 'git_walk',
		upstreamError: true,
		decodedBytes: 0,
	})
})

test('the native reader records bounded directory progress and the delivered view separately', () => {
	const entries = capture(() => {
		const read = startRepoRead(request, owner, 'repo_browse')
		read.phase('native')
		for (let n = 0; n < 10_000; n++) read.treeRead()
		read.phase('native_blob')
		read.blob(16)
		read.finish('file', undefined, 15_000)
		read.treeRead()
		read.blob(32)
	})
	expect(entries).toHaveLength(11)
	logWorkloadTails([trace(entries)])
	expect(consoleInfo.mock.calls.at(-1)![0]).toMatchObject({
		treePhase: 'native_blob',
		treeReads: 10_000,
		listedPaths: 15_000,
		blobs: 1,
		blobBytes: 16,
		result: 'file',
		fetches: 0,
	})
})

test('a newer tail retains the read outcome from an older origin during rollout', () => {
	const entries = capture(() => {
		const read = startRepoRead(request, owner, 'repo_raw')
		read.phase('git_fetch')
		read.finish('missing')
	})
	for (const { message } of entries) {
		delete message.treeReads
		delete message.blobBytes
		delete message.blobs
	}
	logWorkloadTails([trace(entries)])
	expect(consoleInfo.mock.calls.at(-1)![0]).toMatchObject({
		treePhase: 'git_fetch',
		fetches: 1,
		result: 'missing',
	})
})
