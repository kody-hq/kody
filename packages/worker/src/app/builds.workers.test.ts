import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import type { RunLog } from '#worker/run-records/run-log-do.ts'
import { runLogDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import {
	runLogRpc,
	beginRunRecord,
	finishRunRecord,
} from '#worker/run-records/service.ts'
import { packageRunResultKey } from '#worker/repo/package-run-staging-keys.ts'
import { ensureSavedPackagesTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { listCheckableRepositories } from '#worker/package-registry/repo.ts'
import { buildFeedResponse, type BuildUpdate } from './build-feed.ts'
import { createPublishBuild } from '#worker/publish-offload/store.ts'
import { publishBuilderVersion } from '#worker/publish-offload/types.ts'
import { ensurePublishBuildsTestSchema } from '#worker/test-support/publish-builds-test-schema.ts'
import { handlePublishBuildRoute } from '#worker/publish-offload/http.ts'
import { buildScope } from './builds.ts'
import { buildConsoleReporter } from '#worker/run-records/build-progress.ts'
import {
	createExecutionSecretRedactor,
	trackSecretValueForms,
} from '#worker/secrets/execution-secret-redactor.ts'

test('a finished upload can have failed checks, and only its workspace can read the diagnostics', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const rpc = runLogRpc({ env, userId })
	const id = 'dynwf-build-check'
	const projection = {
		id,
		sourceType: 'inline' as const,
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packageCheck',
		idempotencyKey: userId + ':packageCheck:v1:upload',
		runAt: new Date().toISOString(),
	}
	await rpc.upsertWorkflowProjection({ ...projection, status: 'running' })
	await rpc.setWorkflowProjectionProgress({
		id,
		progress: {
			phase: 'checks_failed',
			checkRepo: 'example',
			message: 'typecheck failed.',
		},
	})
	await rpc.upsertWorkflowProjection({
		...projection,
		status: 'complete',
		completedAt: new Date().toISOString(),
	})
	const checks = [{ ok: false, kind: 'typecheck', message: 'Missing export' }]
	await env.REPO_SESSION_BLOBS.put(
		packageRunResultKey(userId, id),
		JSON.stringify({
			kind: 'packageCheck',
			checks,
			ok: false,
			privateField: 'omit',
		}),
	)
	// A late progress notification cannot change the recorded outcome.
	await rpc.setWorkflowProjectionProgress({
		id,
		progress: { phase: 'checks_passed', message: 'Late message' },
	})
	const scope = await buildScope(env, request)
	expect((await scope.list({ repo: 'example' })).runs).toMatchObject([
		{ status: 'failed', active: false, repo: 'example' },
	])
	const detail = await scope.read(id)
	expect(detail.result).toEqual({ checks, ok: false })
	expect(detail.events).toMatchObject([{ phase: 'checks_failed' }])
	expect((await scope.read(id, detail.events[0]!.seq)).events).toEqual([])
	const other = await buildScope(
		env,
		sessionRequestContext(crypto.randomUUID()),
	)
	await expect(other.read(id)).rejects.toThrow('Build not found')
	await expect(other.cancel(id)).rejects.toThrow('Build not found')
	await expect(buildScope(env, null)).rejects.toThrow('Organization not found')
})

test('build details span event pages, resume at the cursor and survive result expiry', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const rpc = runLogRpc({ env, userId })
	const id = 'dynwf-long-build'
	const projection = {
		id,
		sourceType: 'inline' as const,
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: userId + ':packagePublishExternalPush:v3:run',
		runAt: new Date().toISOString(),
	}
	await rpc.upsertWorkflowProjection({ ...projection, status: 'running' })
	for (let i = 0; i < 257; i++) {
		await rpc.setWorkflowProjectionProgress({
			id,
			progress: {
				phase: 'artifact_build',
				message: 'Chunk ' + i,
				gitRef: 'refs/heads/feature/Cart',
			},
		})
	}
	await rpc.upsertWorkflowProjection({
		...projection,
		status: 'complete',
		completedAt: new Date().toISOString(),
	})
	const scope = await buildScope(env, request)
	const detail = await scope.read(id)
	expect(detail.result).toBeNull()
	expect(detail.events).toHaveLength(257)
	expect((await scope.list({ q: 'feature/cart' })).runs).toMatchObject([
		{ id, progress: { gitRef: 'refs/heads/feature/Cart' } },
	])
	expect((await scope.list({ q: 'feature/other' })).runs).toEqual([])
	expect((await scope.read(id, detail.events[255]!.seq)).events).toMatchObject([
		{ message: 'Chunk 256' },
	])
})

test('reading package results does not grant access to execution logs or build mutations', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const id = 'dynwf-permissions'
	const rpc = runLogRpc({ env, userId })
	const now = new Date().toISOString()
	await rpc.upsertWorkflowProjection({
		id,
		sourceType: 'inline',
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: userId + ':packagePublishExternalPush:v3:owner',
		runAt: now,
		status: 'complete',
		completedAt: now,
	})
	const pending: Array<Promise<unknown>> = []
	const handle = beginRunRecord({
		env,
		userId,
		context: {
			surface: 'workflow',
			workflowId: id,
			metadata: { private: 'do not send' },
		},
		waitUntil: (p) => pending.push(p),
	})
	await Promise.all(pending)
	await finishRunRecord({
		env,
		handle,
		status: 'success',
		logs: ['first line', 'second line'],
	})
	const scoped = await buildScope(env, {
		...request,
		credential: { ...request.credential, scopes: ['package:read'] },
	})
	expect((await scoped.list({})).canPublish).toBe(false)
	expect(await scoped.read(id)).toMatchObject({
		attempts: [],
		canViewWorkflow: false,
		canCancel: false,
		canCheck: false,
	})
	await expect(scoped.cancel(id)).rejects.toThrow('job:execute')
	await expect(scoped.refs('checkout')).rejects.toThrow('package:publish')
	await expect(
		scoped.check(
			{
				userId: request.actor!.userId,
				email: 'reader@example.com',
				displayName: 'Reader',
			},
			{ id },
		),
	).rejects.toThrow('package:publish')
	await expect(
		buildScope(env, {
			...request,
			credential: { ...request.credential, scopes: ['job:read'] },
		}),
	).rejects.toThrow('package:read')
	await expect(
		buildScope(env, { ...request, membership: null }),
	).rejects.toThrow('Organization not found')
	const owner = await buildScope(env, request)
	const detail = await owner.read(id)
	expect(detail.attempts).toMatchObject([
		{ logs: [{ message: 'first line' }, { message: 'second line' }] },
	])
	expect(JSON.stringify(detail)).not.toContain('do not send')
	expect(JSON.stringify(detail)).not.toContain('packagePublishExternalPush:v3')
})

test('a push is no longer available after its package leaves the workspace', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	await ensureSavedPackagesTestSchema(env.APP_DB)
	const id = 'dynwf-transferred'
	await runLogRpc({ env, userId }).upsertWorkflowProjection({
		id,
		sourceType: 'inline',
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packagePublishReconciledPush',
		idempotencyKey: userId + ':packagePublishReconciledPush:v1:source:head',
		packageId: 'gone',
		sourceId: 'source',
		kodyId: 'example',
		runAt: new Date().toISOString(),
		status: 'running',
	})
	const scope = await buildScope(env, request)
	await env.APP_DB.prepare(
		"INSERT INTO saved_packages(id,user_id,source_id,kody_id) VALUES ('gone',?,'source','example')",
	)
		.bind(userId)
		.run()
	expect((await scope.list({})).runs).toHaveLength(1)
	expect(await listCheckableRepositories(env.APP_DB, userId)).toEqual([
		'example',
	])
	await env.APP_DB.prepare(
		"UPDATE saved_packages SET locked_at=CURRENT_TIMESTAMP WHERE id='gone'",
	).run()
	expect(await listCheckableRepositories(env.APP_DB, userId)).toEqual([])
	await env.APP_DB.prepare(
		"UPDATE saved_packages SET user_id='other' WHERE id='gone'",
	).run()
	expect((await scope.list({})).runs).toEqual([])
	await expect(scope.read(id)).rejects.toThrow('Build not found')
	await expect(scope.cancel(id)).rejects.toThrow('Build not found')
	await expect(scope.artifacts(id)).rejects.toThrow('Build not found')
})

test('older checks keep a neutral state after expiry and read a retained result when present', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const id = 'dynwf-older'
	await runLogRpc({ env, userId }).upsertWorkflowProjection({
		id,
		sourceType: 'inline',
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packageCheck',
		idempotencyKey: userId + ':packageCheck:v1:older',
		runAt: new Date().toISOString(),
		status: 'complete',
		completedAt: new Date().toISOString(),
	})
	const scope = await buildScope(env, request)
	expect((await scope.read(id)).run.state).toBe('finished')
	await env.REPO_SESSION_BLOBS.put(
		packageRunResultKey(userId, id),
		JSON.stringify({ kind: 'packageCheck', ok: false }),
	)
	expect((await scope.read(id)).run.state).toBe('failed')
})

test('a retry shows the previous attempt only to log readers and ignores later events after cancellation', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const id = 'dynwf-retry'
	const rpc = runLogRpc({ env, userId })
	const runAt = new Date().toISOString()
	const projection = {
		id,
		sourceType: 'inline' as const,
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: userId + ':packagePublishExternalPush:v3:retry',
		runAt,
		isPackageBuild: true,
	}
	await rpc.upsertWorkflowProjection({ ...projection, status: 'running' })
	const tasks: Array<Promise<unknown>> = []
	const handle = beginRunRecord({
		env,
		userId,
		context: { surface: 'workflow', workflowId: id },
		waitUntil: (p) => tasks.push(p),
	})
	await Promise.all(tasks)
	const scope = await buildScope(env, request)
	expect((await scope.read(id)).attempts).toEqual([])
	await finishRunRecord({
		env,
		handle,
		status: 'error',
		logs: ['Diagnostic'],
		error: new Error('Disconnected'),
		skipErrorSubscriptions: true,
	})
	await rpc.setWorkflowProjectionProgress({
		id,
		progress: { phase: 'retry', message: 'Waiting to retry.' },
	})
	const live = await scope.read(id)
	expect(live.run.active).toBe(true)
	expect(live.attempts).toMatchObject([
		{ error: 'Disconnected', logs: [{ message: 'Diagnostic' }] },
	])
	const reader = await buildScope(env, {
		...request,
		credential: { ...request.credential, scopes: ['package:read'] },
	})
	expect((await reader.read(id)).attempts).toEqual([])
	await rpc.upsertWorkflowProjection({ ...projection, status: 'cancelled' })
	await rpc.setWorkflowProjectionProgress({
		id,
		progress: { phase: 'publish', message: 'Too late' },
	})
	expect((await scope.read(id)).events).toEqual(live.events)
	await expect(scope.artifacts(id)).rejects.toThrow('Build not found')
})

test('history reconciles an idle workflow in the background and leaves a busy builder alone', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const rpc = runLogRpc({ env, userId })
	const old = new Date(Date.now() - 120_000).toISOString()
	for (const id of ['interrupted', 'busy']) {
		await rpc.upsertWorkflowProjection({
			id,
			sourceType: 'inline',
			bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
			workflowName: 'packageCheck',
			idempotencyKey: userId + ':packageCheck:v1:' + id,
			runAt: old,
			updatedAt: old,
			createdAt: old,
			status: 'running',
			isPackageBuild: true,
		})
	}
	await rpc.setWorkflowProjectionProgress({
		id: 'busy',
		progress: { phase: 'checks', message: 'Checking.' },
	})
	const read: Array<string> = []
	const local = Object.create(env) as Env
	Object.defineProperty(local, 'DYNAMIC_CALLABLE_WORKFLOWS', {
		value: {
			async get(id: string) {
				read.push(id)
				return {
					id,
					async status() {
						return { status: 'terminated' }
					},
				}
			},
		},
	})
	const scope = await buildScope(local, request)
	const work: Array<Promise<unknown>> = []
	expect(
		(await scope.list({ state: 'active' }, (p) => work.push(p))).runs,
	).toHaveLength(2)
	await Promise.all(work)
	expect(read).toEqual(['interrupted'])
	expect((await scope.list({ state: 'active' })).runs.map((r) => r.id)).toEqual(
		['busy'],
	)
	expect((await scope.list({ state: 'failed' })).runs.map((r) => r.id)).toEqual(
		['interrupted'],
	)
})

function readFeed(
	scope: Awaited<ReturnType<typeof buildScope>>,
	input: Parameters<typeof buildFeedResponse>[1],
) {
	const response = buildFeedResponse(
		scope,
		input,
		new AbortController().signal,
		() => {},
	)
	expect(response.headers.get('content-type')).toContain('application/x-ndjson')
	expect(response.headers.get('cache-control')).toContain('no-store')
	const reader = response.body!.getReader()
	return {
		cancel: () => reader.cancel(),
		async next() {
			const frame = await reader.read()
			return frame.done
				? null
				: (JSON.parse(new TextDecoder().decode(frame.value)) as BuildUpdate)
		},
	}
}

test('history wakes on a new run, then detail streams private output through cancellation and resets on access changes', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const rpc = runLogRpc({ env, userId })
	const scope = await buildScope(env, request)
	const { revision } = await scope.list({})
	const history = readFeed(scope, { type: 'history', filters: {}, revision })
	const added = history.next()
	const id = 'dynwf-live'
	const projection = {
		id,
		sourceType: 'inline' as const,
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packageCheck',
		idempotencyKey: userId + ':packageCheck:commit-v1:live',
		runAt: new Date().toISOString(),
		isPackageBuild: true,
	}
	await rpc.upsertWorkflowProjection({ ...projection, status: 'running' })
	expect(await added).toMatchObject({
		type: 'history',
		data: { runs: [{ id, active: true }] },
	})
	await history.cancel()
	const detail = readFeed(scope, {
		type: 'detail',
		id,
		after: 0,
		withOutput: true,
	})
	const started = detail.next()
	const entries = [
		{
			source: 'executor' as const,
			level: 'info' as const,
			message: 'Hello, builder\nSecond line',
		},
	]
	await rpc.appendBuildOutput({ id, entries })
	const update = await started
	if (update?.type !== 'detail')
		throw new Error('Expected a live detail frame.')
	expect(update.data.events).toMatchObject([
		{ outputLines: 2, output: entries },
	])
	expect(update.data.run.active).toBe(true)
	const seq = update.data.events[0]!.seq
	const restricted = await buildScope(env, {
		...request,
		credential: { ...request.credential, scopes: ['package:read'] },
	})
	const review = readFeed(restricted, {
		type: 'detail',
		id,
		after: seq,
		withOutput: true,
	})
	const redacted = await review.next()
	if (redacted?.type !== 'detail') throw new Error('Expected a scoped replay.')
	expect(redacted.after).toBeUndefined()
	expect(redacted.data.canViewWorkflow).toBe(false)
	expect(redacted.data.events).toMatchObject([{ seq, outputLines: 2 }])
	expect(JSON.stringify(redacted)).not.toContain('Hello, builder')
	await review.cancel()
	await rpc.setWorkflowProjectionProgress({
		id,
		progress: { phase: 'checks', message: 'Checking.' },
	})
	expect(await detail.next()).toMatchObject({
		type: 'detail',
		after: seq,
		data: { events: [{ message: 'Checking.' }] },
	})
	await rpc.upsertWorkflowProjection({
		...projection,
		status: 'cancelled',
		completedAt: new Date().toISOString(),
	})
	await rpc.appendBuildOutput({ id, entries })
	expect(await detail.next()).toMatchObject({
		type: 'detail',
		data: { run: { state: 'cancelled' }, events: [] },
	})
	expect(await detail.next()).toBeNull()
	expect((await scope.read(id)).events).toHaveLength(2)
})

test('revoking earlier console output refreshes open and reconnecting readers without renumbering other attempts', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const rpc = runLogRpc({ env, userId })
	const scope = await buildScope(env, request)
	const id = 'dynwf-live-redaction'
	await rpc.upsertWorkflowProjection({
		id,
		sourceType: 'inline',
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: id,
		runAt: new Date().toISOString(),
		isPackageBuild: true,
		status: 'running',
	})
	const secret = 'late credential:/?=123'
	const report = buildConsoleReporter(env, userId, id)
	const other = buildConsoleReporter(env, userId, id, 'independent')
	await other(['earlier attempt'])
	await report([
		secret,
		'safe',
		encodeURIComponent(secret),
		btoa(secret) + '\nnext',
	])
	const original = await scope.read(id)
	const seq = original.events.at(-1)!.seq
	const subscription = {
		type: 'detail',
		id,
		after: seq,
		withOutput: true,
	} as const
	const feed = readFeed(scope, subscription)
	const changed = feed.next()
	const redactor = createExecutionSecretRedactor()
	trackSecretValueForms(redactor.track, secret)
	await report.redact!(redactor.redactLogMessage)
	const revision = await changed
	expect(revision?.type === 'detail' && revision.after).toBeUndefined()
	const snapshot = await scope.read(id)
	expect(snapshot.outputRevision).toBe(3)
	expect(snapshot.events.map((e) => [e.seq, e.outputLines])).toEqual(
		original.events.map((e) => [e.seq, e.outputLines]),
	)
	expect(
		snapshot.events.flatMap((e) => e.output?.map((line) => line.message) ?? []),
	).toEqual([
		'earlier attempt',
		'[REDACTED SECRET]',
		'safe',
		'[REDACTED SECRET]',
		'[REDACTED SECRET]',
		'next',
	])
	expect(JSON.stringify(snapshot)).not.toContain('consoleKey')
	const reconnect = readFeed(scope, subscription)
	for (const update of [revision, await reconnect.next()]) {
		if (update?.type !== 'detail')
			throw new Error('Expected a replacement frame.')
		expect(update.after).toBeUndefined()
		expect(update.data.events).toEqual(snapshot.events)
	}
	await reconnect.cancel()
	await feed.cancel()
	// When revocation wins the race with an RPC in flight, its text must
	// never enter the journal.
	await rpc.redactBuildOutput({ id, keys: ['late'] })
	await rpc.appendBuildOutput({
		id,
		entries: [
			{ level: 'log', source: 'executor', consoleKey: 'late', message: secret },
		],
	})
	expect((await scope.read(id)).events.at(-1)?.output?.[0]?.message).toBe(
		'[REDACTED SECRET]',
	)
})

test.each(['publish', 'expiry', 'alarm', 'other owner'])(
	'a missed CLI seal is checked against its owner and manifest on recovery (%s)',
	async (recovery) => {
		await ensurePublishBuildsTestSchema()
		const userId = sessionRequestContext(crypto.randomUUID()).org.id
		const rpc = runLogRpc({ env, userId })
		const target = {
			packageId: 'pkg',
			sourceId: 'src',
			commit: 'f'.repeat(40),
			origin: 'cli' as const,
		}
		const {
			buildId: id,
			ticket,
			expiresAt,
		} = await createPublishBuild({
			...target,
			db: env.APP_DB,
			ownerUserId: userId,
			orgId: userId,
			requesterUserId: 'actor',
		})
		await rpc.updateBuildUpload({
			...target,
			type: 'start',
			id,
			repo: 'demo',
			gitRef: 'refs/heads/main',
			expiresAt,
		})
		// Only the notification binding is down. D1 and the manifest store
		// are live, so the builder must still get a successful response.
		const url = new URL(
			'https://api.kody.test/v1/publish-builds/' + id + '/seal',
		)
		const response = await handlePublishBuildRoute({
			url,
			env: { ...env, RUN_LOG: undefined } as unknown as Env,
			request: new Request(url, {
				method: 'POST',
				headers: {
					authorization: 'Bearer ' + ticket,
					'content-type': 'application/json',
				},
				body: JSON.stringify({
					builderVersion: publishBuilderVersion,
					commit: target.commit,
					files: [],
					targets: [],
				}),
			}),
		})
		expect(response.status).toBe(200)
		const input = { id, owner: userId, includeAttempts: true }
		const workflowId = 'dynwf-repair'
		expect((await rpc.readBuildSnapshot(input))?.run.active).toBe(true)
		if (recovery === 'publish') {
			await rpc.upsertWorkflowProjection({
				id: workflowId,
				sourceType: 'inline',
				bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
				workflowName: 'packagePublishExternalPush',
				idempotencyKey: userId + ':packagePublishExternalPush:v3:demo',
				runAt: new Date().toISOString(),
				isPackageBuild: true,
				status: 'running',
				packageId: target.packageId,
				sourceId: target.sourceId,
				enqueuedCommit: target.commit,
			})
			expect(
				await rpc.updateBuildUpload({ type: 'published', id, workflowId }),
			).toBe(true)
		} else {
			if (recovery === 'other owner') {
				await env.APP_DB.prepare(
					'UPDATE publish_builds SET owner_user_id = ? WHERE id = ?',
				)
					.bind(crypto.randomUUID(), id)
					.run()
			}
			const logs = env.RUN_LOG as DurableObjectNamespace<RunLog>
			await runInDurableObject(
				logs.get(logs.idFromName(runLogDurableObjectName(userId))),
				async (instance: RunLog, state) => {
					const sql = state.storage.sql
					sql.exec(
						'UPDATE build_uploads SET expires_at = ? WHERE id = ?',
						new Date(Date.now() - 1000).toISOString(),
						id,
					)
					if (recovery === 'alarm') {
						await instance.alarm()
						expect(
							sql
								.exec('SELECT status FROM build_uploads WHERE id = ?', id)
								.one().status,
						).toBe('complete')
					}
				},
			)
		}
		const snapshot = await rpc.readBuildSnapshot(input)
		if (recovery === 'other owner') {
			expect(snapshot?.run.state).toBe('failed')
			expect(snapshot?.events.map((event) => event.phase)).toEqual([
				'local_build',
				'upload_failed',
			])
			return
		}
		expect(snapshot?.run).toMatchObject({
			active: false,
			state: 'passed',
			error: null,
		})
		if (recovery === 'publish') expect(snapshot?.related?.id).toBe(workflowId)
		await rpc.updateBuildUpload({ type: 'sealed', id })
		expect(
			(await rpc.readBuildSnapshot(input))?.events.map((event) => event.phase),
		).toEqual(['local_build', 'upload_sealed'])
	},
)

test('a local builder sends only to its own ticket, replays once and links to the verified publish', async () => {
	const request = sessionRequestContext(crypto.randomUUID())
	const userId = request.org.id
	const rpc = runLogRpc({ env, userId })
	await ensureSavedPackagesTestSchema(env.APP_DB)
	await ensurePublishBuildsTestSchema()
	const commit = 'd'.repeat(40)
	const packageId = 'shop'
	const sourceId = 'shop-source'
	const {
		ticket,
		buildId: id,
		expiresAt,
	} = await createPublishBuild({
		db: env.APP_DB,
		packageId,
		sourceId,
		ownerUserId: userId,
		requesterUserId: 'person',
		orgId: userId,
		commit,
		origin: 'cli',
	})
	await rpc.updateBuildUpload({
		type: 'start',
		id,
		expiresAt,
		packageId,
		sourceId,
		repo: 'shop',
		commit,
		origin: 'cli',
		gitRef: 'refs/heads/main',
	})
	const scope = await buildScope(env, request)
	const start = await scope.read(id)
	expect(start.run).toMatchObject({ kind: 'Local', active: true, commit })
	expect(start.canCancel).toBe(false)
	await expect(scope.cancel(id)).rejects.toThrow('Stop this build')
	const send = (body: unknown, auth = ticket) => {
		const url = new URL(
			'https://api.kody.test/v1/publish-builds/' + id + '/log',
		)
		return handlePublishBuildRoute({
			env,
			url,
			request: new Request(url, {
				method: 'POST',
				headers: {
					authorization: 'Bearer ' + auth,
					'content-type': 'application/json',
				},
				body: JSON.stringify(body),
			}),
		})
	}
	const chunk = {
		offset: 0,
		lines: ['[warn] First warning', 'ticket=' + ticket],
	}
	await expect(send(chunk, 'invalid')).rejects.toMatchObject({ status: 401 })
	await expect(send({ ...chunk, workflowId: 'other' })).rejects.toMatchObject({
		status: 400,
	})
	await expect(
		send({ offset: 0, lines: ['x'.repeat(16385)] }),
	).rejects.toMatchObject({ status: 400 })
	expect((await send(chunk)).ok).toBe(true)
	expect((await send(chunk)).ok).toBe(true)
	const output = await scope.read(id, start.events[0]!.seq)
	expect(output.events).toMatchObject([
		{
			output: [
				{ source: 'builder', message: 'First warning', level: 'warn' },
				{ source: 'builder', message: 'ticket=[redacted]' },
			],
		},
	])
	const assets = {
		offset: 2,
		lines: ['Private asset path'],
		upload: { unit: 'asset', done: 1, total: 2 },
	}
	await expect(
		send({ ...assets, upload: { ...assets.upload, unit: 'other' } }),
	).rejects.toMatchObject({ status: 400 })
	await send(assets)
	await send(assets)
	const assetHistory = await scope.list({ kind: 'Local' })
	expect(assetHistory.runs[0]!.progress).toMatchObject({
		phase: 'asset_upload',
		message: '1 of 2 assets uploaded.',
		done: 1,
		total: 2,
	})
	expect(JSON.stringify(assetHistory)).not.toContain('Private asset path')
	const progress = {
		offset: 3,
		lines: ['sensitive path'],
		upload: { done: 3, total: 7 },
	}
	await send(progress)
	await send(progress)
	const history = await scope.list({ kind: 'Local', q: 'main' })
	expect(history.runs[0]!.progress).toMatchObject({
		phase: 'builder_upload',
		done: 3,
		total: 7,
		gitRef: 'refs/heads/main',
	})
	expect(JSON.stringify(history)).not.toContain('sensitive path')
	expect(history.runs.map((r) => r.id)).toEqual([id])
	expect(JSON.stringify(history)).not.toContain('First warning')
	await rpc.updateBuildUpload({ type: 'sealed', id })
	const sealed = await scope.read(id)
	expect(sealed).toMatchObject({
		run: { active: false, state: 'passed' },
		awaitingPublish: true,
	})
	expect(sealed.canInspectArtifacts).toBe(false)
	await send({ offset: 4, lines: ['Too late'] })
	const workflowId = 'dynwf-shop'
	await rpc.upsertWorkflowProjection({
		id: workflowId,
		sourceType: 'inline',
		bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: userId + ':packagePublishExternalPush:v3:shop',
		runAt: new Date().toISOString(),
		isPackageBuild: true,
		status: 'running',
		packageId,
		sourceId,
		enqueuedCommit: commit,
	})
	const watch = readFeed(scope, {
		type: 'detail',
		id,
		after: sealed.events.at(-1)!.seq,
		withOutput: true,
	})
	const next = watch.next()
	await rpc.updateBuildUpload({ type: 'published', id, workflowId })
	expect(await next).toMatchObject({
		type: 'detail',
		data: { events: [], related: { id: workflowId } },
	})
	expect(await watch.next()).toBeNull()
	expect((await scope.read(workflowId)).related?.id).toBe(id)
	expect((await scope.read(id)).events).toHaveLength(5)
	const other = await buildScope(
		env,
		sessionRequestContext(crypto.randomUUID()),
	)
	await expect(other.read(id)).rejects.toThrow('Build not found')
})
