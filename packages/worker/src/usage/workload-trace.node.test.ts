import { startExecuteRequest } from './execute-request-trace.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { startFileRequest } from './file-request-trace.ts'
import { channel } from 'node:diagnostics_channel'
import { expect, test, vi } from 'vitest'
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

test('only canonical file GETs get a route trace, including early exits', () => {
	const inputs = [
		['GET', '/@private-owner/project/tree/main/private-file?ref=private-ref'],
		['GET', '/@private-owner/project/files'],
		['GET', '/@private-owner/project/raw/main/foo'],
		['GET', '/@private-owner/project/rawdata'],
		['GET', '/?to=/@private-owner/project/tree/main'],
		['POST', '/@private-owner/project/tree/main'],
		['HEAD', '/@private-owner/project/raw/main/foo'],
	] as const
	for (const [method, path] of inputs) {
		const req = new Request('https://example.test' + path, { method })
		const entries = capture(() =>
			runWithRequestContext(req, () => {
				const observation = startFileRequest(req)
				expect(startFileRequest(req)).toBe(observation)
				observation?.headers()
			}),
		)
		logWorkloadTails([trace(entries)])
	}
	const rows = consoleInfo.mock.calls.map(([row]) => row)
	expect(rows).toHaveLength(6)
	const ends = rows.filter((row) => row.event === 'kody_workload_end')
	expect(ends.map((row) => row.workload)).toEqual([
		'file_browse',
		'file_browse',
		'file_raw',
	])
	for (const end of ends) {
		expect(end).toMatchObject({
			resourceOwnerId: null,
			workspaceId: null,
			fileSource: 'unresolved',
			treeLoads: 0,
			headersMs: expect.any(Number),
		})
	}
	expect(JSON.stringify(rows)).not.toContain('private-')
})

test('a file GET and its repo attempt share CPU and keep the last valid per-request checkpoint', () => {
	const req = new Request(
		'https://example.test/@private-owner/project/tree/main',
	)
	const entries = capture(() =>
		runWithRequestContext(req, () => {
			const file = startFileRequest(req)!
			file.select('plain', owner, false)
			const read = startRepoRead(req, owner, 'repo_browse')
			const hit = file.reader('native')
			read.treeRead()
			read.finish('directory', undefined, 8)
			hit()
			file.render('markdown', 8, 22)()
			file.headers()
			file.select('listing', workspace, true)
		}),
	)
	expect(entries[1]!.message.fileProgress.fileSource).toBe('unresolved')
	const final = entries.at(-1)!
	final.message.fileProgress.extra = 'private-field'
	const other = entries.find(({ message }) => message.treePhase)!
	const malformed = {
		...other,
		message: { ...other.message, attemptId: final.message.attemptId },
	}
	consoleInfo.mockClear()
	logWorkloadTails([trace([...entries, malformed])])
	const [file, repo] = consoleInfo.mock.calls.map(([entry]) => entry)
	expect(file).toMatchObject({
		workload: 'file_browse',
		resourceOwnerId: owner,
		workspaceId: null,
		treeLoads: 1,
		fileSource: 'plain',
		fileReader: 'native',
		readerHit: true,
		fileView: 'markdown',
		viewPaths: 8,
		viewBytes: 22,
		highlightMs: expect.any(Number),
		headersMs: expect.any(Number),
		cpuMs: 4,
		wallMs: 5000,
	})
	expect(file).not.toHaveProperty('treePhase')
	expect(file).not.toHaveProperty('extra')
	expect(repo).toMatchObject({
		invocationId: file.attemptId,
		workload: 'repo_browse',
		result: 'directory',
		treeReads: 1,
		cpuMs: null,
		wallMs: null,
	})
})

test('a large named-ref walk has bounded checkpoints, ignores late callbacks and keeps exact final counts', () => {
	const req = new Request('https://example.test/@a/b/raw/main')
	const entries = capture(() =>
		runWithRequestContext(req, () => {
			const file = startFileRequest(req)!
			file.select('package', owner, true)
			file.reader('published')
			file.chunked(30_000_000, 3)
			const hit = file.reader('git')
			const git = file.namedGit()
			for (let i = 0; i < 20; i++) git.phase('git_fetch')
			for (let i = 0; i < 10_000; i++) git.decoded(10_000)
			git.close()
			git.phase('git_fetch')
			git.decoded(9999)
			hit()
			const read = file.rawRead()
			read.onGitFetch()
			read.close()
			read.onGitFetch()
			file.raw('artifact_file', 16)
			file.headers()
			file.headers()
		}),
	)
	expect(entries).toHaveLength(14)
	logWorkloadTails([trace(entries)])
	expect(consoleInfo.mock.calls.at(-1)![0]).toMatchObject({
		workload: 'file_raw',
		fileSource: 'package',
		fileReader: 'git',
		namedRef: true,
		readerHit: true,
		namedGitFetches: 20,
		namedGitFiles: 10000,
		namedGitBytes: 100_000_000,
		rawGitFetches: 1,
		fileRawSource: 'artifact_file',
		rawBytes: 16,
		chunkedSnapshotBytes: 30_000_000,
		snapshotChunks: 3,
		headersMs: expect.any(Number),
	})
})

test('unresolved or mixed owners stay anonymous and interrupted reads do not imply success', () => {
	const req = new Request('https://example.test/@a/b/files')
	const entries = capture(() =>
		runWithRequestContext(req, () => {
			const file = startFileRequest(req)!
			file.select('listing', ownerIdFromStored('unknown-owner'), false)
			file.select('listing', owner, false)
			file.select('listing', owner, false)
			file.reader('published')
			file.chunked(50_000_000, 5)
		}),
	)
	expect(JSON.stringify(entries)).not.toContain('unknown-owner')
	logWorkloadTails([
		trace(entries, { outcome: 'exceededMemory', truncated: true }),
	])
	const end = consoleInfo.mock.calls.at(-1)![0]
	expect(end).toMatchObject({
		resourceOwnerId: null,
		fileSource: 'mixed',
		treeLoads: 3,
		readerHit: false,
		snapshotChunks: 5,
		truncated: true,
	})
	expect(end).not.toHaveProperty('headersMs')
})

test('older completions cannot mark later file reads or previews complete', () => {
	const req = new Request('https://example.test/@a/b/tree/main')
	const entries = capture(() =>
		runWithRequestContext(req, () => {
			const file = startFileRequest(req)!
			file.select('listing', owner, false)
			const hit = file.reader('published')
			const highlighted = file.render('code', 2, 50)
			file.reader('artifact')
			file.render('markdown', 3, null)
			hit()
			highlighted()
		}),
	)
	logWorkloadTails([trace(entries)])
	const end = consoleInfo.mock.calls.at(-1)![0]
	expect(end).toMatchObject({
		fileReader: 'artifact',
		readerHit: false,
		fileView: 'markdown',
		viewPaths: 3,
	})
	expect(end.highlightMs).toBeUndefined()
	expect(end.viewBytes).toBeUndefined()
})

test('a memory interruption retains only valid execute checkpoints under the same anonymous isolate as MCP', () => {
	const mcp = capture(() =>
		markMcpWorkload(request, workspace, {
			lane: 'modern',
			method: 'subscriptions/listen',
		}),
	)
	const entries = capture(() => {
		const execute = startExecuteRequest(request)!
		execute.parse(1000)
		execute.preflight(400)
		execute.run('handle')
		execute.phase('bundle')
		execute.phase('hydrate')
		// A lost isolate never reaches handler cleanup.
	})
	resetIsolateState()
	expect(entries[1]!.message.executeProgress).not.toHaveProperty('requestBytes')
	expect(entries[0]!.message.isolateId).toBe(mcp[0]!.message.isolateId)
	const last = entries.at(-1)!
	last.message.executeProgress.extra = 'private-field'
	const malformed = (fields: Record<string, unknown>) => ({
		...last,
		message: {
			attemptId: last.message.attemptId,
			executeProgress: {
				...last.message.executeProgress,
				executePhase: 'result',
				...fields,
			},
		},
	})
	const other = malformed({})
	other.message.attemptId = mcp[0]!.message.attemptId
	consoleInfo.mockClear()
	logWorkloadTails([
		trace(
			[
				...entries,
				malformed({ requestBytes: -1 }),
				malformed({ executePhase: 'private-phase' }),
				malformed({ paramsChars: Infinity }),
			],
			{ outcome: 'exceededMemory', truncated: true },
		),
		trace([...mcp, other]),
	])
	const [interrupted, listener] = consoleInfo.mock.calls.map(([row]) => row)
	expect(interrupted).toMatchObject({
		workload: 'api_execute',
		workspaceId: null,
		resourceOwnerId: null,
		lane: null,
		httpStatus: 200,
		outcome: 'exceededMemory',
		truncated: true,
		requestBytes: 1000,
		sourceChars: 400,
		executePhase: 'hydrate',
		executeRun: 'handle',
		executeAtMs: { bundle: expect.any(Number), hydrate: expect.any(Number) },
	})
	expect(interrupted).not.toHaveProperty('executeDispatchMs')
	expect(interrupted).not.toHaveProperty('executeResponseMs')
	expect(listener).not.toHaveProperty('executePhase')
	expect(JSON.stringify(consoleInfo.mock.calls)).not.toContain('private-')
})

test('a confirmed error survives interruption before the next phase', () => {
	const entries = capture(() => {
		const execute = startExecuteRequest(request)!
		execute.recorded('success', true, 'on-failure')
		execute.recorded('error', false, 'eager')
		execute.phase('bundle')
		execute.recorded('error', true, 'eager')
	})
	resetIsolateState()
	expect(entries).toHaveLength(4)
	expect(entries.at(-2)!.message.executeProgress).not.toHaveProperty(
		'executeRecorded',
	)
	expect(entries.at(-1)!.message.executeProgress).toMatchObject({
		executePhase: 'bundle',
		executeRecorded: 'error',
		executeRecordedMs: expect.any(Number),
	})
})

test('overlapping handlers keep separate sizes and a follow response freezes the last phase', () => {
	const entries = capture(() => {
		const first = startExecuteRequest(request)!
		const second = startExecuteRequest(request)!
		first.parse(10)
		second.parse(20)
		first.dispatch(1300, 100)
		first.reply('follow', undefined)
		first.phase('result')
		first.recorded('error', true, 'eager')
		first.recorded('success', true, 'eager')
		first.limit(500, 150)
		first.limited(150, false)
		first.serialize()
		first.finish(true)
		first.finish(false)
		first.dispatch(2400, 30)
		second.run('existing')
		second.reply('replay', 0)
		second.finish(true)
		startExecuteRequest(request)!.finish(false)
	})
	consoleInfo.mockClear()
	logWorkloadTails([trace(entries)])
	const [first, second, next] = consoleInfo.mock.calls.map(([row]) => row)
	expect(first).toMatchObject({
		executeActiveStart: 1,
		executeActiveMax: 2,
		executePhase: 'dispatch',
		executeReply: 'follow',
		requestBytes: 10,
		moduleChars: 1300,
		paramsChars: 100,
		executeResponseMs: expect.any(Number),
		executeSerializeMs: expect.any(Number),
	})
	expect(first).not.toHaveProperty('executeRecorded')
	expect(first).not.toHaveProperty('executeLimitBytes')
	expect(first).not.toHaveProperty('executeResultBytes')
	expect(second).toMatchObject({
		executeActiveStart: 2,
		executeRun: 'existing',
		executeReply: 'replay',
		requestBytes: 20,
	})
	expect(second).not.toHaveProperty('moduleChars')
	expect(next).toMatchObject({ executeActiveStart: 1 })
})

test('execute updates are bounded and a failing sink does not strand a handler', () => {
	const entries = capture(() => {
		const publish = vi.spyOn(channelForWorkload, 'publish')
		try {
			const execute = startExecuteRequest(request)!
			publish.mockImplementationOnce(() => {
				throw new Error('closed')
			})
			execute.phase('body')
			execute.dispatch(3_000_000_000, NaN)
			for (let i = 0; i < 1000; i++) execute.phase('bundle')
			execute.reply('result', 'private-value')
			execute.finish(true)
			execute.phase('format')
			expect(publish).toHaveBeenCalledTimes(26)
		} finally {
			publish.mockRestore()
		}
	})
	expect(entries).toHaveLength(25)
	expect(entries.at(-1)!.message.executeProgress).toMatchObject({
		executeReply: 'result',
		executeResponseMs: expect.any(Number),
		moduleChars: 2_147_483_647,
	})
	expect(JSON.stringify(entries)).not.toContain('private-')
	const next = capture(() => startExecuteRequest(request)!.finish(true))
	expect(next.at(-1)!.message.executeProgress.executeActiveStart).toBe(1)
})

test('abandoned execute slots age out and late cleanup cannot remove another request', () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const abandoned = startExecuteRequest(request)!
		vi.setSystemTime(Date.now() + 180_001)
		const entries = capture(() => {
			const current = startExecuteRequest(request)!
			abandoned.finish(false)
			const overlapping = startExecuteRequest(request)!
			current.finish(true)
			overlapping.finish(true)
		})
		expect(entries[1]!.message.executeProgress.executeActiveStart).toBe(1)
		expect(entries.at(-1)!.message.executeProgress.executeActiveStart).toBe(2)
	} finally {
		vi.useRealTimers()
		resetIsolateState()
	}
})

test('dispatch retries preserve the first sizes and leave room for output checkpoints through serialization', () => {
	const entries = capture(() => {
		const execute = startExecuteRequest(request)!
		execute.phase('body')
		execute.parse(80)
		execute.phase('prepare')
		execute.preflight(40)
		execute.phase('registry_start')
		execute.phase('admission')
		execute.phase('run_record')
		execute.run('claimed')
		execute.phase('route')
		execute.phase('registry')
		execute.phase('memories')
		execute.phase('classify')
		execute.phase('bundle')
		execute.phase('hydrate')
		execute.phase('provider-assembly')
		execute.phase('sandbox')
		execute.dispatch(150, 20)
		for (let i = 0; i < 3; i++) execute.dispatch(170, 40)
		execute.phase('result')
		execute.recorded('success', true, 'eager')
		execute.phase('format')
		execute.limit(100, 150)
		execute.limited(250, true)
		execute.reply('result', 250)
		execute.serialize()
		execute.finish(true)
	})
	expect(entries).toHaveLength(26)
	const pending = entries.slice(0, -1)
	expect(pending.at(-1)?.message.executeProgress).toMatchObject({
		executeSerializeMs: expect.any(Number),
		moduleChars: 150,
		paramsChars: 20,
	})
	const limiting = entries.findIndex(
		(e) => e.message.executeProgress?.executePhase === 'limit',
	)
	expect(limiting).toBeGreaterThan(0)
	consoleInfo.mockClear()
	logWorkloadTails([
		trace(entries.slice(0, limiting + 1), { outcome: 'exceededMemory' }),
		trace(entries),
	])
	const [interruption, done] = consoleInfo.mock.calls.map(([row]) => row)
	expect(interruption).toMatchObject({
		executePhase: 'limit',
		executeRecorded: 'success',
		executeLimitBytes: 100,
		executeStringChars: 150,
	})
	expect(interruption).not.toHaveProperty('executeResultBytes')
	expect(done).toMatchObject({
		executePhase: 'limited',
		executeResultBytes: 250,
		executeTruncated: true,
		executeAtMs: { limit: expect.any(Number), limited: expect.any(Number) },
	})
})
