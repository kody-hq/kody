import { contextRunCancelledSummary } from '#mcp/execution-timeout-next-step.ts'
import {
	applyD1Migrations,
	env,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import {
	ecpDeadlineCancelGraceMs,
	ecpCommitGraceMs,
	ecpDefaultAcceptWindowMs,
	ecpDefaultGrant,
	ecpHttpSignaturePrefix,
	ecpPingFrame,
	ecpPingIntervalMs,
	ecpPongTimeoutMs,
	ecpLostAfterDeadlineMs,
	ecpRunReadyWindowMs,
	ecpRunStartAckFeature,
	ecpSandboxFeature,
	importEd25519PrivateKey,
	parseEnvelope,
	decodeEnvelopePayload,
	sha256Base64Url,
	signDetached,
	signEcpHttpRequest,
	signFrame,
	type EcpFramePayload,
	ecpHopRecordingChunkSize,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import testKeys from '@kody-internal/shared/execution-context-protocol/vectors/test-keys.json'
import {
	consoleError,
	consoleInfo,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'
import {
	brandPersonKeyedOwner,
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	beginRunRecord,
	clearRunRecords,
	createRunRecordHandle,
	getRunRecord,
} from '#worker/run-records/service.ts'
import {
	type RunRecordHandle,
	runRecordStaleRunningTtlMsShortLived,
} from '#worker/run-records/types.ts'
import { runLogDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { insertExecutionContext, setOptIn } from './store.ts'
import { hopRecordingKey } from './hop-recording.ts'
import {
	ExecutionContextSessionV1,
	type ExecutionContextLease,
	type ExecutionContextSnapshot,
} from './session-do.ts'

// 100 × 50ms (~5s) timed out under full validate / CI workerd load while
// isolation stayed green (#4469, #4477, #4484). Stay under the workers-unit
// 40s test budget so a slow first `run.request` is not a false flake.
const frameWaitMs = 30_000
// The window includes storage and signing. Only a frame sent before the
// deadline counts as unanswered, so check receipt while the offer is live.
const unansweredOfferWindowMs = 2_000

// Queue drains look up the context row in APP_DB (#4905).
beforeAll(async () => {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, TEST_MIGRATIONS)
})

const contextJwk = testKeys.context as {
	kty: 'OKP'
	crv: 'Ed25519'
	x: string
	d: string
}

function snapshot(ecid: string): ExecutionContextSnapshot {
	return {
		ecid,
		name: 'build-box',
		orgId: 'org_test',
		operatorUserId: 'user_operator',
		publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: contextJwk.x },
		grant: ecpDefaultGrant,
		grantVersion: 1,
	}
}

async function connect(
	ecid: string,
	hello: Record<string, unknown> = {},
	context = snapshot(ecid),
) {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	const issued = await stub.issueConnectTicket({
		snapshot: context,
		nonce: crypto.randomUUID(),
	})
	if (!issued.ok) throw new Error(issued.code)
	const response = await stub.fetch(
		`https://session.test/connect?ticket=${issued.ticket}`,
		{ headers: { Upgrade: 'websocket' } },
	)
	expect(response.status).toBe(101)
	const ws = response.webSocket!
	ws.accept()
	const inbox: Array<EcpFramePayload> = []
	const waiters: Array<() => void> = []
	ws.addEventListener('message', (event) => {
		const envelope = parseEnvelope(JSON.parse(String(event.data)))
		if (envelope)
			inbox.push(decodeEnvelopePayload(envelope.p) as EcpFramePayload)
		for (const wake of waiters.splice(0)) wake()
	})
	const next = async (type: string) => {
		const deadline = Date.now() + frameWaitMs
		for (;;) {
			const found = inbox.findIndex((frame) => frame.t === type)
			if (found >= 0) return inbox.splice(found, 1)[0]!
			if (Date.now() >= deadline) {
				throw new Error(`no ${type} frame`)
			}
			await new Promise<void>((resolve) => {
				waiters.push(resolve)
				setTimeout(resolve, 50)
			})
		}
	}
	const welcome = await next('welcome')
	const key = await importEd25519PrivateKey(contextJwk)
	let seq = 0
	const send = async (
		t: string,
		body: Record<string, unknown>,
		override?: Partial<EcpFramePayload>,
	) => {
		seq += 1
		ws.send(
			await signFrame({
				privateKey: key,
				kid: 'ctx',
				payload: {
					v: 1,
					t,
					ec: ecid,
					sid: welcome.sid,
					seq,
					ts: Date.now(),
					body,
					...override,
				},
			}),
		)
	}
	await send('hello', {
		protocol: { min: 1, max: 1 },
		status: { acceptingRuns: true, running: 0, maxConcurrent: 2 },
		...hello,
	})
	// Sending a WebSocket frame does not wait for its async signature check.
	// Dispatch only after the session has processed hello and accepts runs.
	await expect
		.poll(() => stub.getStatus(), { timeout: frameWaitMs })
		.toMatchObject({
			online: true,
			acceptingRuns: true,
		})
	return { stub, ws, next, send, key, welcome }
}

function lease(ecid: string, runId: string): ExecutionContextLease {
	return {
		runId,
		ecid,
		requester: { userId: 'user_requester', handle: 'requester' },
		orgId: 'org_test',
		callerScopes: null,
		runtime: { mode: 'all' },
		deadline: Date.now() + 60_000,
		sharedRun: true,
	}
}

/**
 * Seed the APP_DB rows a queue drain checks before it redispatches: the
 * context row, live org memberships for the requester and operator, the
 * requester's opt-in under all-members access.
 */
async function seedRunnableContext(ecid: string, contextName?: string) {
	const { orgId, operatorUserId, name, publicKeyJwk, grant, grantVersion } =
		snapshot(ecid)
	const requester = lease(ecid, 'seed').requester.userId
	const now = new Date().toISOString()
	const inserted = await insertExecutionContext(
		env.APP_DB,
		{
			id: ecid,
			org_id: orgId,
			operator_user_id: operatorUserId,
			name: contextName ?? name,
			public_key_jwk: JSON.stringify(publicKeyJwk),
			thumbprint: `thumb-${ecid}`,
			created_at: now,
			client_name: null,
			client_version: null,
			capabilities_json: null,
			grant_json: JSON.stringify(grant),
			grant_version: grantVersion,
		},
		{ perOperator: 10, perOrg: 10 },
	)
	expect(inserted, `Seed execution context ${ecid}`).toBe(true)
	// Tests in this suite share D1 and the same operator's quota.
	onTestFinished(async () => {
		await env.APP_DB.batch([
			env.APP_DB.prepare(
				'DELETE FROM execution_context_opt_ins WHERE context_id = ?',
			).bind(ecid),
			env.APP_DB.prepare('DELETE FROM execution_contexts WHERE id = ?').bind(
				ecid,
			),
		])
	})
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			`UPDATE execution_contexts SET all_members = 1 WHERE id = ?`,
		).bind(ecid),
		env.APP_DB.prepare(
			`INSERT OR IGNORE INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?), (?, ?, 'member', ?)`,
		).bind(orgId, requester, now, orgId, operatorUserId, now),
		env.APP_DB.prepare(
			`INSERT OR IGNORE INTO users (username, email, password_hash, stable_user_id)
			 VALUES (?, ?, 'test-password-hash', ?)`,
		).bind(requester, `${requester}@example.com`, requester),
		env.APP_DB.prepare(
			`INSERT OR IGNORE INTO users (username,email,password_hash,stable_user_id) VALUES (?,?,'test-password-hash',?)`,
		).bind(operatorUserId, `${operatorUserId}@example.com`, operatorUserId),
	])
	await setOptIn(env.APP_DB, {
		contextId: ecid,
		userId: requester,
		orgId,
		now,
	})
}

function runRequest(runId: string) {
	return {
		runId,
		deadline: Date.now() + 60_000,
		// Match the frame wait so a slow runner accept under load is not
		// dispatched as expired before the test reads its frames (#4610).
		acceptBy: Date.now() + frameWaitMs,
		requestedBy: {
			userId: 'user_requester',
			handle: 'requester',
			orgId: 'org_test',
			orgSlug: 'test',
		},
		source: {
			kind: 'code' as const,
			code: 'export default () => 1',
			sha256: 'x',
		},
		params: {},
		credentialPicks: {},
		limits: { timeoutMs: 60_000, maxResultBytes: 102_400, memoryMb: 512 },
		grantVersion: 1,
		apiUrl: 'https://api.test',
	}
}

test('welcome advertises shared heartbeat defaults and queued offers use ecpDefaultAcceptWindowMs', async () => {
	const ecid = 'ec_shared_timing_defaults'
	const context = { ...snapshot(ecid), name: 'shared-timing-defaults' }
	await seedRunnableContext(ecid, context.name)
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	await stub.enqueue({
		request: runRequest('run_queued_timing'),
		lease: lease(ecid, 'run_queued_timing'),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	})

	const beforeConnect = Date.now()
	const { ws, welcome, next, send } = await connect(ecid, {}, context)
	expect(welcome.body).toMatchObject({
		pingMs: ecpPingIntervalMs,
		pongTimeoutMs: ecpPongTimeoutMs,
	})

	const offer = await next('run.request')
	const afterOffer = Date.now()
	const acceptBy = offer.body.acceptBy as number
	expect(acceptBy).toBeGreaterThanOrEqual(
		beforeConnect + ecpDefaultAcceptWindowMs,
	)
	expect(acceptBy).toBeLessThanOrEqual(afterOffer + ecpDefaultAcceptWindowMs)

	await send('run.reject', {
		runId: 'run_queued_timing',
		code: 'busy',
	})
	ws.close()
})

async function seedDeviceCaller() {
	const { createMcpCallerContext } = await import('#mcp/context.ts')
	const { provisionPersonalOrg, mintPersonalOrgIdForSignup } =
		await import('#worker/orgs/provision.ts')
	const { testStableUserIdFromEmail } =
		await import('#worker/test-support/stable-user-id.ts')
	const createdAt = new Date().toISOString()
	const username = 'devices-' + crypto.randomUUID().slice(0, 8)
	const email = username + '@example.invalid'
	const stableUserId = testStableUserIdFromEmail(email)
	const userId = personIdFromStored(stableUserId)
	const orgId = mintPersonalOrgIdForSignup()
	await env.APP_DB.prepare(
		`INSERT INTO users(username,email,password_hash,email_verified_at,stable_user_id,personal_org_id) VALUES (?,?,'test-password-hash',?,?,?)`,
	)
		.bind(username, email, createdAt, userId, orgId)
		.run()
	await provisionPersonalOrg(env.APP_DB, {
		stableUserId,
		username,
		orgId,
		createdAt,
	})
	const ctx = () => ({
		env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://kody.dev',
			user: { userId, personalOrgId: orgId, email, displayName: username },
		}),
	})
	return { userId, orgId, ctx, createdAt }
}

async function connectDeviceCaller() {
	const { userId, orgId, ctx, createdAt } = await seedDeviceCaller()
	const ecid = 'ec_' + crypto.randomUUID().replaceAll('-', '')
	const grant = {
		...ecpDefaultGrant,
		commands: { enabled: true },
		payload: { ...ecpDefaultGrant.payload, maxResultBytes: 1024 * 1024 },
	}
	const mac = { ...snapshot(ecid), operatorUserId: userId, orgId, grant }
	const capabilities = { os: 'darwin', features: [ecpSandboxFeature] }
	await insertExecutionContext(
		env.APP_DB,
		{
			id: ecid,
			org_id: orgId,
			operator_user_id: userId,
			name: mac.name,
			public_key_jwk: JSON.stringify(mac.publicKeyJwk),
			thumbprint: 'thumb-' + ecid,
			created_at: createdAt,
			client_name: null,
			client_version: null,
			capabilities_json: JSON.stringify(capabilities),
			grant_json: JSON.stringify(grant),
			grant_version: mac.grantVersion,
		},
		{ perOperator: 10, perOrg: 10 },
	)
	const { stub, next, send, ws } = await connect(ecid, { capabilities }, mac)
	onTestFinished(() => ws.close())
	return { userId, ctx, ecid, grant, stub, next, send }
}

test('public machine execution forwards responseLimit and keeps a replayable display result', async () => {
	const { executeCapability } =
		await import('#mcp/capabilities/meta/execute.ts')
	const { ctx, ecid, stub, next, send } = await connectDeviceCaller()
	const responseLimit = 200_000
	const action = executeCapability.handler(
		{
			context: ecid,
			code: "export default function main() { return 'x'.repeat(180000) }",
			responseLimit,
		},
		ctx(),
	)
	const offer = await next('run.request')
	const runId = String(offer.body.runId)
	await send('run.accept', { runId }, { re: offer.seq })
	await next('run.commit')
	const value = 'x'.repeat(180_000)
	const result = {
		isError: false,
		content: [{ type: 'text', text: value }],
		structuredContent: { result: value },
	}
	await send('run.result', { runId, ...result })
	await next('run.result.ack')
	expect(await action).toMatchObject({ ok: true, result: value })
	expect(offer.body.responseLimit).toBe(responseLimit)
	expect(offer.body).not.toHaveProperty('structuredResultOnly')
	expect(await stub.awaitResult({ runId, waitMs: 0 })).toMatchObject({
		state: 'succeeded',
		result,
	})
})

test('the device pilot dispatches to the chosen Mac without keeping its raw result in Activity', async () => {
	const {
		deviceExtensionCallCapability: call,
		deviceExtensionListCapability: list,
	} = await import('#mcp/capabilities/execution-contexts/device-extensions.ts')
	const { userId, ctx, ecid, grant, stub, next, send } =
		await connectDeviceCaller()
	const outside = await seedDeviceCaller()
	const selector = { extension: 'imessage', action: 'status', context: ecid }
	await expect(call.handler(selector, outside.ctx())).rejects.toThrow(
		/required feature flag "device-extensions"/,
	)
	await env.APP_DB.prepare(
		`INSERT INTO feature_flag_user_overrides(flag_key,user_id,enabled) SELECT 'device-extensions',id,1 FROM users WHERE stable_user_id=?`,
	)
		.bind(userId)
		.run()
	expect(await list.handler({}, ctx())).toMatchObject({
		machines: [{ id: ecid, commands: true, acceptingRuns: true }],
	})
	const action = call.handler(selector, ctx())
	const offer = await Promise.race([
		next('run.request'),
		action.then(() => {
			throw new Error('Status finished without a device request.')
		}),
	])
	const runId = String(offer.body.runId)
	expect(offer.body).toMatchObject({
		params: {
			file: '/usr/bin/osascript',
			args: ['-l', 'JavaScript', '-'],
			stdin: expect.stringContaining('nativeMain({"action":"status"})'),
		},
		responseLimit: 1024 * 1024,
		structuredResultOnly: true,
		limits: { maxResultBytes: grant.payload.maxResultBytes },
	})
	await send('run.accept', { runId }, { re: offer.seq })
	await next('run.commit')
	const raw = {
		runner: 'fixture-machine',
		readable: true,
		contacts: { readable: true },
		automation: 'authorized',
		nextSteps: [],
	}
	await send('run.result', {
		runId,
		isError: false,
		content: [],
		structuredContent: {
			result: {
				exitCode: 0,
				stdout: JSON.stringify({ ok: true, result: raw }),
			},
		},
	})
	await next('run.result.ack')
	expect(await action).toMatchObject(raw)
	const read = async () =>
		(await getRunRecord({ env, userId: brandPersonKeyedOwner(userId), runId }))
			?.run
	await expect
		.poll(read)
		.toMatchObject({ status: 'success', name: 'imessage/status' })
	const stored = await read()
	expect(stored?.metadata).not.toHaveProperty('result')
	expect(JSON.stringify(stored)).not.toContain(raw.runner)
	// A previous Desktop version still sends the display text too. The real
	// page fits in the 1 MiB grant, but two copies exceed the session budget.
	const page = call.handler(
		{
			...selector,
			action: 'messages',
			input: { chatId: 1, limit: 45 },
		},
		ctx(),
	)
	const request = await next('run.request')
	const pageRunId = String(request.body.runId)
	await send('run.accept', { runId: pageRunId }, { re: request.seq })
	await next('run.commit')
	const messages = Array.from({ length: 45 }, (_, id) => ({
		id,
		text: 'é'.repeat(8000),
	}))
	const commandResult = {
		exitCode: 0,
		stdout: JSON.stringify({
			ok: true,
			result: { messages, nextCursor: null },
		}),
	}
	await send('run.result', {
		runId: pageRunId,
		isError: false,
		content: [{ type: 'text', text: JSON.stringify(commandResult, null, 2) }],
		structuredContent: { result: commandResult },
	})
	await next('run.result.ack')
	expect(await page).toEqual({ messages, nextCursor: null })
	await runInDurableObject(stub, (_instance, state) => {
		const rows = state.storage.sql
			.exec(
				'SELECT result_json IS NULL AS cleared FROM runs WHERE run_id IN (?, ?)',
				runId,
				pageRunId,
			)
			.toArray()
		expect(rows).toEqual([{ cleared: 1 }, { cleared: 1 }])
	})
	// Exercise the same cloud runtime and capability proxy an agent uses.
	const { executeCapability } =
		await import('#mcp/capabilities/meta/execute.ts')
	consoleWarn.mockImplementation(() => {})
	const preview = await executeCapability.handler(
		{
			context: 'cloud',
			params: { context: ecid },
			code: `import { kody } from 'kody:runtime'
			export default async function main({context}) {
				const {machines} = await kody.deviceExtensionList({})
				const target = {extension: 'imessage', context}
				const draft = await kody.deviceExtensionCall({...target,action:'draft',
					input:{target: {recipient: 'preview@example.invalid'},text:'Synthetic preview'}})
				const {dryRun,sent} = await kody.deviceExtensionCall({...target,action:'send',input:{draft,confirmSend:false}})
				return {id:machines[0].id,dryRun,sent}
			}`,
		},
		ctx(),
	)
	expect(preview).toMatchObject({
		ok: true,
		result: { id: ecid, dryRun: true, sent: false },
	})
})

test.each(['purge', 'revoke'])(
	'device operations stay on the registered machine and cannot reappear after %s',
	async (mode) => {
		const context = snapshot('ec_extension_ops_' + mode)
		const stub = env.EXECUTION_CONTEXT_SESSION.get(
			env.EXECUTION_CONTEXT_SESSION.idFromName(context.ecid),
		)
		const scope = {
			contextId: context.ecid,
			userId: context.operatorUserId,
			orgId: context.orgId,
			extension: 'example',
		}
		const id = crypto.randomUUID()
		const claim = { kind: 'claim' as const, id }
		await expect(stub.extensionOperation(scope, claim)).resolves.toEqual({
			ok: false,
			code: 'not_operator',
		})
		await stub.issueConnectTicket({
			snapshot: context,
			nonce: crypto.randomUUID(),
		})
		for (const field of ['userId', 'orgId', 'contextId']) {
			await expect(
				stub.extensionOperation({ ...scope, [field]: 'other' }, claim),
			).resolves.toEqual({ ok: false, code: 'not_operator' })
		}
		const proof = await stub.extensionOperation(scope, {
			kind: 'sign',
			fingerprint: 'opaque',
		})
		if (!('signature' in proof)) throw new Error('Missing signature')
		const verify = {
			kind: 'verify' as const,
			fingerprint: 'opaque',
			signature: proof.signature,
		}
		expect(await stub.extensionOperation(scope, verify)).toEqual({ ok: true })
		const results = await Promise.all([
			stub.extensionOperation(scope, claim),
			stub.extensionOperation(scope, claim),
		])
		expect(results).toContainEqual({ receipt: null })
		expect(results).toContainEqual({
			receipt: expect.objectContaining({ state: 'pending' }),
		})
		await stub.purgeRequester({ userId: 'another' })
		expect(
			await stub.extensionOperation(scope, { kind: 'receipt', id }),
		).toMatchObject({ receipt: { state: 'pending' } })
		if (mode === 'purge')
			await stub.purgeRequester({ userId: context.operatorUserId })
		else await stub.revoke({ reason: 'revoked_by_user' })
		for (const operation of [verify, claim, { kind: 'receipt' as const, id }]) {
			await expect(stub.extensionOperation(scope, operation)).resolves.toEqual({
				ok: false,
				code: 'not_operator',
			})
		}
		await runInDurableObject(stub, (_instance, state) => {
			expect(
				state.storage.sql.exec('SELECT * FROM extension_operations').toArray(),
			).toEqual([])
			expect(
				state.storage.sql
					.exec("SELECT key FROM meta WHERE key = 'extension-operation-key'")
					.toArray(),
			).toEqual([])
		})
	},
)

test('tickets are single use, a dispatch with no socket is offline, and nothing starts before commit', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_offline'),
	)
	const nonce = crypto.randomUUID()
	const issued = await stub.issueConnectTicket({
		snapshot: snapshot('ec_offline'),
		nonce,
	})
	expect(issued.ok).toBe(true)
	expect(
		await stub.issueConnectTicket({ snapshot: snapshot('ec_offline'), nonce }),
	).toEqual({
		ok: false,
		code: 'replay',
	})
	const dispatched = await stub.dispatch({
		request: runRequest('run_offline'),
		lease: lease('ec_offline', 'run_offline'),
		runRecord: null,
		position: 1,
	})
	expect(dispatched.outcome).toBe('offline')
	if (!issued.ok) throw new Error('ticket')
	const first = await stub.fetch(
		`https://session.test/connect?ticket=${issued.ticket}`,
		{
			headers: { Upgrade: 'websocket' },
		},
	)
	expect(first.status).toBe(101)
	first.webSocket!.accept()
	const second = await stub.fetch(
		`https://session.test/connect?ticket=${issued.ticket}`,
		{
			headers: { Upgrade: 'websocket' },
		},
	)
	expect(second.status).toBe(401)
	first.webSocket!.close()
})

test('packages served to a committed run are kept on its lease, and refused for a run that is not committed', async () => {
	const ecid = 'ec_run_packages'
	const { stub, next, send, key } = await connect(ecid)
	expect(
		await stub.recordRunPackages({
			runId: 'run_pkgs',
			entryPackageIds: ['pkg_a'],
			packageIds: ['pkg_a'],
		}),
	).toEqual({ ok: false })
	const dispatching = stub.dispatch({
		request: runRequest('run_pkgs'),
		lease: lease(ecid, 'run_pkgs'),
		runRecord: null,
		position: 1,
	})
	const request = await next('run.request')
	await send('run.accept', { runId: 'run_pkgs' }, { re: request.seq })
	expect(await dispatching).toEqual({ outcome: 'committed' })
	await next('run.commit')

	expect(
		await stub.recordRunPackages({
			runId: 'run_pkgs',
			entryPackageIds: ['pkg_a'],
			packageIds: ['pkg_a', 'pkg_dep'],
		}),
	).toEqual({ ok: true })
	expect(
		await stub.recordRunPackages({
			runId: 'run_other',
			entryPackageIds: ['pkg_x'],
			packageIds: ['pkg_x'],
		}),
	).toEqual({ ok: false })
	expect(
		await stub.recordRunPackages({
			runId: 'run_pkgs',
			entryPackageIds: ['pkg_b'],
			packageIds: ['pkg_b'],
		}),
	).toEqual({ ok: true })

	const ts = Date.now()
	const n = crypto.randomUUID().replaceAll('-', '')
	const bodySha256 = await sha256Base64Url('{}')
	const s = await signDetached({
		prefix: ecpHttpSignaturePrefix,
		message: ['POST', '/v1/capability-proxy', String(ts), n, bodySha256].join(
			'\n',
		),
		privateKey: key,
	})
	const authorized = await stub.authorizeRunCall({
		runId: 'run_pkgs',
		signature: { ec: ecid, ts, n, s },
		method: 'POST',
		pathAndQuery: '/v1/capability-proxy',
		bodySha256,
	})
	expect(authorized.ok && authorized.lease.packages).toEqual({
		entries: ['pkg_a', 'pkg_b'],
		all: ['pkg_a', 'pkg_b', 'pkg_dep'],
	})
})

test('repeated signed package graph calls persist replay protection without rewriting identical leases', async () => {
	const ec = 'ec_same_graph'
	const { stub, next, send, key } = await connect(ec)
	const runId = 'same_graph'
	const dispatching = stub.dispatch({
		request: runRequest(runId),
		lease: lease(ec, runId),
		runRecord: null,
		position: 1,
	})
	const request = await next('run.request')
	await send('run.accept', { runId }, { re: request.seq })
	expect(await dispatching).toEqual({ outcome: 'committed' })
	await next('run.commit')
	const body = '{}'
	const method = 'POST'
	const pathAndQuery = '/v1/capability-proxy'
	const bodySha256 = await sha256Base64Url(body)
	const calls = await Promise.all(
		Array.from({ length: 8 }, async () => ({
			runId,
			method,
			pathAndQuery,
			bodySha256,
			signature: await signEcpHttpRequest({
				ec,
				method,
				pathAndQuery,
				body,
				privateKey: key,
			}),
		})),
	)
	const graph = {
		runId,
		entryPackageIds: ['entry'],
		packageIds: ['entry', 'dependency'],
	}
	await stub.recordRunPackages(graph)
	const writes = await runInDurableObject(stub, async (instance, state) => {
		const spy = vi.spyOn(state.storage.sql, 'exec')
		try {
			for (const call of calls) {
				expect(await instance.authorizeRunCall(call)).toMatchObject({
					ok: true,
				})
				expect(await instance.recordRunPackages(graph)).toEqual({ ok: true })
			}
			expect(
				spy.mock.calls.some(([sql]) => sql.includes('SET lease_json')),
			).toBe(false)
			return spy.mock.results.reduce(
				(total, result) =>
					total + (result.type === 'return' ? result.value.rowsWritten : 0),
				0,
			)
		} finally {
			spy.mockRestore()
		}
	})
	const [first] = calls
	if (!first) throw new Error('Missing signed call')
	expect(await stub.authorizeRunCall(first)).toEqual({
		ok: false,
		code: 'replay',
	})
	// One durable nonce and its indexes. The identical graph must cost no writes.
	expect(writes / calls.length).toBeLessThanOrEqual(3)
})

test('two-phase dispatch: accept, commit, result, then per-hop authorization ends with the lease', async () => {
	const ecid = 'ec_two_phase'
	const { stub, next, send, key } = await connect(ecid)
	const dispatching = stub.dispatch({
		request: runRequest('run_a'),
		lease: lease(ecid, 'run_a'),
		runRecord: null,
		position: 1,
	})
	const request = await next('run.request')
	expect(request.body.runId).toBe('run_a')
	await send('run.accept', { runId: 'run_a' }, { re: request.seq })
	expect(await dispatching).toEqual({ outcome: 'committed' })
	expect((await next('run.commit')).body.runId).toBe('run_a')

	const body = '{"path":"kody.search"}'
	const ts = Date.now()
	const n = crypto.randomUUID().replaceAll('-', '')
	const bodySha256 = await sha256Base64Url(body)
	const message = [
		'POST',
		'/v1/capability-proxy',
		String(ts),
		n,
		bodySha256,
	].join('\n')
	const s = await signDetached({
		prefix: ecpHttpSignaturePrefix,
		message,
		privateKey: key,
	})
	const call = {
		runId: 'run_a',
		signature: { ec: ecid, ts, n, s },
		method: 'POST',
		pathAndQuery: '/v1/capability-proxy',
		bodySha256,
	}
	const expiredSignature = await signEcpHttpRequest({
		ec: ecid,
		method: call.method,
		pathAndQuery: call.pathAndQuery,
		body,
		privateKey: key,
		now: ts - 67_000,
		nonce: n,
	})
	expect(
		await stub.authorizeRunCall({ ...call, signature: expiredSignature }),
	).toEqual({
		ok: false,
		code: 'clock_skew',
	})
	const firstBundleMissingDependencyIds = { id: 'legacy', name: '@test/legacy' }
	await stub.recordRunPackages({
		runId: 'run_a',
		entryPackageIds: ['legacy'],
		packageIds: ['legacy'],
		firstBundleMissingDependencyIds,
	})
	await stub.recordRunPackages({
		runId: 'run_a',
		entryPackageIds: ['modern'],
		packageIds: ['modern'],
	})
	const authorized = await stub.authorizeRunCall(call)
	expect(authorized).toMatchObject({
		ok: true,
		lease: { packages: { firstBundleMissingDependencyIds } },
	})
	expect(authorized.ok && authorized.lease.requester.userId).toBe(
		'user_requester',
	)
	expect(await stub.authorizeRunCall(call)).toEqual({
		ok: false,
		code: 'replay',
	})
	expect(
		await stub.authorizeRunCall({
			...call,
			signature: {
				...call.signature,
				n: crypto.randomUUID().replaceAll('-', ''),
			},
		}),
	).toEqual({ ok: false, code: 'bad_signature' })

	await send('run.result', {
		runId: 'run_a',
		isError: false,
		content: [{ type: 'text', text: '1' }],
		structuredContent: { result: 1 },
	})
	await next('run.result.ack')
	expect(
		await stub.awaitResult({ runId: 'run_a', waitMs: 1000 }),
	).toMatchObject({
		state: 'succeeded',
		result: { structuredContent: { result: 1 } },
	})
	const n2 = crypto.randomUUID().replaceAll('-', '')
	const s2 = await signDetached({
		prefix: ecpHttpSignaturePrefix,
		message: ['POST', '/v1/capability-proxy', String(ts), n2, bodySha256].join(
			'\n',
		),
		privateKey: key,
	})
	expect(
		await stub.authorizeRunCall({
			...call,
			signature: { ec: ecid, ts, n: n2, s: s2 },
		}),
	).toEqual({
		ok: false,
		code: 'lease_ended',
		normalCompletion: true,
		leaseRun: {
			rowMissing: false,
			outcome: 'succeeded',
			cancelReason: null,
			failureReason: null,
			endedAt: expect.any(String),
			deadline: expect.any(String),
			msSinceEndedAt: expect.any(Number),
		},
		owner: {
			runId: 'run_a',
			requesterId: 'user_requester',
			orgId: lease(ecid, 'run_a').orgId,
		},
	})
	await stub.revoke({ reason: 'test' })
	const n3 = crypto.randomUUID().replaceAll('-', '')
	const s3 = await signDetached({
		prefix: ecpHttpSignaturePrefix,
		message: ['POST', '/v1/capability-proxy', String(ts), n3, bodySha256].join(
			'\n',
		),
		privateKey: key,
	})
	expect(
		await stub.authorizeRunCall({
			...call,
			signature: { ec: ecid, ts, n: n3, s: s3 },
		}),
	).toEqual({ ok: false, code: 'revoked' })
	const history = await stub.listHistory({})
	expect(history.rows[0]).toMatchObject({
		runId: 'run_a',
		outcome: 'succeeded',
	})
	expect(JSON.stringify(history)).not.toContain('export default')
}, 60_000)

test('API-token and MCP runs carry the API origin the daemon connected through, not the app origin', async () => {
	const ecid = 'ec_api_origin'
	const { stub, next, send } = await connect(ecid)
	// Both API-token and MCP callers route with callerContext.baseUrl, which
	// is the app origin; the daemon only trusts its own API origin.
	for (const runId of ['run_api_token', 'run_mcp']) {
		const dispatching = stub.dispatch({
			request: { ...runRequest(runId), apiUrl: 'https://kody.codes' },
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
		const request = await next('run.request')
		expect(request.body).toMatchObject({
			runId,
			apiUrl: 'https://session.test',
		})
		await send('run.accept', { runId }, { re: request.seq })
		expect(await dispatching).toEqual({ outcome: 'committed' })
		expect((await next('run.commit')).body.runId).toBe(runId)
		await send('run.result', {
			runId,
			isError: false,
			content: [{ type: 'text', text: '1' }],
			structuredContent: { result: 1 },
		})
		await next('run.result.ack')
		expect(await stub.awaitResult({ runId, waitMs: 1000 })).toMatchObject({
			state: 'succeeded',
		})
	}
})

test('a reject falls through, and cancel and revocation end leases', async () => {
	const ecid = 'ec_cancel'
	const { stub, next, send, ws } = await connect(ecid)
	const rejected = stub.dispatch({
		request: runRequest('run_r'),
		lease: lease(ecid, 'run_r'),
		runRecord: null,
		position: 1,
	})
	const request = await next('run.request')
	await send(
		'run.reject',
		{ runId: 'run_r', code: 'busy' },
		{ re: request.seq },
	)
	expect(await rejected).toEqual({ outcome: 'busy' })

	const committed = stub.dispatch({
		request: runRequest('run_c'),
		lease: lease(ecid, 'run_c'),
		runRecord: null,
		position: 1,
	})
	const second = await next('run.request')
	await send('run.accept', { runId: 'run_c' }, { re: second.seq })
	expect((await committed).outcome).toBe('committed')
	expect(
		await stub.cancel({ runId: 'run_c', reason: 'caller_cancelled' }),
	).toEqual({ cancelled: true })
	expect((await next('run.cancel')).body).toMatchObject({
		runId: 'run_c',
		reason: 'caller_cancelled',
	})
	await send('run.result', {
		runId: 'run_c',
		isError: false,
		structuredContent: { result: 2 },
	})
	expect(await stub.awaitResult({ runId: 'run_c', waitMs: 200 })).toEqual({
		state: 'cancelled',
		reason: 'caller_cancelled',
	})

	const third = stub.dispatch({
		request: runRequest('run_v'),
		lease: lease(ecid, 'run_v'),
		runRecord: null,
		position: 1,
	})
	const r3 = await next('run.request')
	await send('run.accept', { runId: 'run_v' }, { re: r3.seq })
	expect((await third).outcome).toBe('committed')
	expect(
		await stub.endLeases({
			userIds: ['user_requester'],
			reason: 'access_lost',
		}),
	).toEqual({ ended: 1 })
	await stub.revoke({ reason: 'operator' })
	expect((await stub.getStatus()).revoked).toBe(true)
	expect(
		(
			await stub.issueConnectTicket({
				snapshot: snapshot(ecid),
				nonce: 'n-after',
			})
		).ok,
	).toBe(false)
	ws.close()
}, 60_000)

test('an unanswered run offer reads the context offline until its next heartbeat', async () => {
	const ecid = 'ec_unanswered'
	const { stub, next, send, ws } = await connect(ecid)
	const dispatch = (runId: string, acceptWithinMs: number) =>
		stub.dispatch({
			request: { ...runRequest(runId), acceptBy: Date.now() + acceptWithinMs },
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
	const asleep = dispatch('run_asleep', unansweredOfferWindowMs)
	const first = await next('run.request')
	expect(first.body.acceptBy).toBeGreaterThan(Date.now())
	expect(await asleep).toEqual({ outcome: 'timeout', code: 'timeout' })
	expect(await dispatch('run_next', frameWaitMs)).toEqual({
		outcome: 'offline',
	})
	expect((await stub.getStatus()).online).toBe(false)
	await new Promise((resolve) => setTimeout(resolve, 5))
	ws.send(ecpPingFrame)
	await expect
		.poll(async () => (await stub.getStatus()).online, {
			timeout: frameWaitMs,
		})
		.toBe(true)
	const awake = dispatch('run_awake', frameWaitMs)
	const offered = await next('run.request')
	expect(offered.body).toMatchObject({ runId: 'run_awake' })
	await send(
		'run.reject',
		{ runId: 'run_awake', code: 'busy' },
		{ re: offered.seq },
	)
	expect(await awake).toEqual({ outcome: 'busy' })
	ws.close()
}, 60_000)

test('ending a pending lease fences the offer before waiting for the daemon', async () => {
	const ecid = 'ec_end_pending'
	const runId = 'run_end_pending'
	const { stub, next, send, ws } = await connect(ecid)
	const dispatch = stub.dispatch({
		request: runRequest(runId),
		lease: lease(ecid, runId),
		runRecord: null,
		position: 1,
	})
	const offer = await next('run.request')
	await runInDurableObject(stub, async (instance, state) => {
		const ending = instance.endLeases({ reason: 'access_lost' })
		expect(
			state.storage.sql
				.exec<{ state: string }>(
					'SELECT state FROM runs WHERE run_id = ?',
					runId,
				)
				.one().state,
		).toBe('aborted')
		await ending
	})
	// The daemon has to release this offer even if its reply never arrives.
	expect((await next('run.abort')).body).toMatchObject({ runId })
	await send('run.accept', { runId }, { re: offer.seq })
	expect(await dispatch).toEqual({ outcome: 'aborted' })
	expect((await next('run.abort')).body).toMatchObject({ runId })
	ws.close()
}, 60_000)

test('a pause fences pending offers even if resumed before acceptance', async () => {
	const ecid = 'ec_pause_attended'
	const { stub, next, send, ws } = await connect(ecid)
	const offer = (runId: string) =>
		stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
	const before = offer('before')
	const request = await next('run.request')
	await stub.setPaused({
		paused: { at: new Date().toISOString(), by: 'kent', reason: 'disk full' },
		name: 'build-box',
	})
	await stub.setPaused({ paused: null, name: 'build-box' })
	await send('run.accept', { runId: 'before' }, { re: request.seq })
	expect(await before).toEqual({ outcome: 'aborted' })
	expect((await next('run.abort')).body).toMatchObject({ runId: 'before' })
	const after = offer('after')
	const nextRequest = await next('run.request')
	await send('run.accept', { runId: 'after' }, { re: nextRequest.seq })
	expect(await after).toEqual({ outcome: 'committed' })
	ws.close()
}, 60_000)

test('the alarm releases a pending slot even when a reset lost the waiter', async () => {
	const ecid = 'ec_offer_reset'
	const runId = 'run_no_waiter'
	const { stub, next, ws } = await connect(ecid)
	await runInDurableObject(stub, async (instance, state) => {
		state.storage.sql.exec(
			`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by, created_at)
			 VALUES (?, 'dispatched', ?, ?, ?, ?)`,
			runId,
			JSON.stringify(lease(ecid, runId)),
			Date.now() + 60_000,
			Date.now() - ecpCommitGraceMs - 1,
			Date.now() - 60_000,
		)
		await instance.alarm()
	})
	expect((await next('run.abort')).body).toMatchObject({ runId })
	ws.close()
}, 60_000)

test('lease termination stages every release before signing and an alarm replays only this socket', async () => {
	const ecid = 'ec_recover_aborts'
	const { stub, next, welcome, ws } = await connect(ecid)
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql
		for (const id of ['a', 'b']) {
			sql.exec(
				`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by, created_at)
				 VALUES (?, 'dispatched', ?, ?, ?, ?)`,
				id,
				JSON.stringify(lease(ecid, id)),
				Date.now() + 60_000,
				Date.now() + 5000,
				Date.now(),
			)
		}
		await state.storage.deleteAlarm()
		const ending = instance.endLeases({ reason: 'access_lost' })
		const pending = () =>
			sql
				.exec('SELECT run_id, sid FROM pending_aborts ORDER BY run_id')
				.toArray()
		const beforeSend = pending()
		expect(beforeSend).toEqual([
			{ run_id: 'a', sid: welcome.sid },
			{ run_id: 'b', sid: welcome.sid },
		])
		await ending
		expect(await state.storage.getAlarm()).not.toBeNull()
		expect(pending()).toEqual([])
		// Restore the durable state as if the instance had reset during signing.
		// Another socket has since closed. Its abort must not reach this one.
		sql.exec(
			"INSERT INTO pending_aborts VALUES ('a', ?), ('b', 'other-session')",
			welcome.sid,
		)
		await instance.alarm()
		expect(pending()).toEqual([])
	})
	const frames = [
		await next('run.abort'),
		await next('run.abort'),
		await next('run.abort'),
	]
	expect(
		frames
			.slice(0, 2)
			.map((frame) => frame.body.runId)
			.sort(),
	).toEqual(['a', 'b'])
	expect(frames[2]!.body.runId).toBe('a')
	expect(frames.map((frame) => frame.seq)).toEqual([2, 3, 4])
	ws.close()
}, 60_000)

test('a rejected retry alarm still releases the open socket immediately', async () => {
	const ecid = 'ec_abort_alarm_error'
	const runId = 'run_release_without_alarm'
	const { stub, next, ws } = await connect(ecid)
	consoleInfo.mockImplementation(() => {})
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql
		sql.exec(
			`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by, created_at)
			 VALUES (?, 'dispatched', ?, ?, ?, ?)`,
			runId,
			JSON.stringify(lease(ecid, runId)),
			Date.now() + 60_000,
			Date.now() + 5000,
			Date.now(),
		)
		const schedule = vi
			.spyOn(state.storage, 'transaction')
			.mockRejectedValueOnce(new Error('alarm unavailable'))
		try {
			await instance.endLeases({ reason: 'access_lost' })
			expect(schedule).toHaveBeenCalled()
		} finally {
			schedule.mockRestore()
		}
		expect(sql.exec('SELECT run_id FROM pending_aborts').toArray()).toEqual([])
	})
	expect((await next('run.abort')).body).toMatchObject({ runId })
	expect(consoleInfo).toHaveBeenCalledWith(
		expect.stringContaining('execution-context-abort-alarm'),
	)
	ws.close()
}, 60_000)

test('the previous abort can exhaust the retry window without marking the daemon offline', async () => {
	const ecid = 'ec_expired_before_retry'
	const runId = 'run_expired_before_retry'
	const { stub, next, welcome, ws } = await connect(ecid)
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql
		sql.exec('INSERT INTO pending_aborts VALUES (?,?)', runId, welcome.sid)
		// Move the deadline while dispatch is waiting for the old abort.
		const request = runRequest(runId)
		const retry = instance.dispatch({
			request,
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
		request.acceptBy = Date.now() - 1
		await expect(retry).resolves.toEqual({
			outcome: 'timeout',
			code: 'timeout',
		})
		expect(sql.exec('SELECT run_id FROM runs').toArray()).toEqual([])
		expect(sql.exec('SELECT outcome FROM history').toArray()).toEqual([
			{ outcome: 'timeout' },
		])
	})
	expect((await next('run.abort')).body.runId).toBe(runId)
	expect((await stub.getStatus()).online).toBe(true)
	ws.close()
}, 60_000)

test('a retry flushes its previous abort before the next offer even if the alarm has not run', async () => {
	const ecid = 'ec_recover_before_retry'
	const runId = 'run_retry_recovered'
	const { stub, next, send, welcome, ws } = await connect(ecid, {
		capabilities: { features: [ecpRunStartAckFeature] },
	})
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec(
			`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by, created_at)
			 VALUES (?, 'aborted', ?, ?, ?, ?)`,
			runId,
			JSON.stringify(lease(ecid, runId)),
			Date.now() + 60_000,
			Date.now() - 1,
			Date.now() - 10_000,
		)
		state.storage.sql.exec(
			'INSERT INTO pending_aborts (run_id,sid) VALUES (?,?)',
			runId,
			welcome.sid,
		)
	})
	const retry = stub.dispatch({
		request: runRequest(runId),
		lease: lease(ecid, runId),
		runRecord: null,
		position: 1,
	})
	const offer = await next('run.request')
	const abort = await next('run.abort')
	expect(abort.body.runId).toBe(runId)
	expect(abort.seq).toBeLessThan(offer.seq)
	await send('run.accept', { runId }, { re: offer.seq })
	expect(await retry).toEqual({ outcome: 'committed' })
	const commit = await next('run.commit')
	expect(commit.body.startAck).toBe(true)
	await send('run.ready', { runId }, { re: commit.seq })
	expect((await next('run.start')).seq).toBe(commit.seq + 1)
	ws.close()
}, 60_000)

test('a replacement daemon releases the old offer before retrying the run', async () => {
	const ecid = 'ec_replace_offer'
	const runId = 'run_replace_offer'
	const first = await connect(ecid)
	const offer = () =>
		first.stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
	const pending = offer()
	await first.next('run.request')
	const second = await connect(ecid)
	expect(await pending).toEqual({ outcome: 'offline' })
	const retry = offer()
	const request = await second.next('run.request')
	await second.send('run.accept', { runId }, { re: request.seq })
	expect(await retry).toEqual({ outcome: 'committed' })
	await second.next('run.commit')
	second.ws.close()
}, 60_000)

test('a reply to the first offer cannot commit its retry, and a reset leaves an alarm for the slot', async () => {
	const ecid = 'ec_pending_retry'
	const runId = 'run_pending_retry'
	const { stub, next, send, ws } = await connect(ecid)
	const request = runRequest(runId)
	const offer = () =>
		stub.dispatch({
			request,
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
	const first = offer()
	const original = await next('run.request')
	await send('run.reject', { runId, code: 'busy' }, { re: original.seq })
	expect(await first).toEqual({ outcome: 'busy' })
	const second = offer()
	const retry = await next('run.request')
	await runInDurableObject(stub, async (instance, state) => {
		const recoverBy = request.acceptBy + ecpCommitGraceMs
		expect((await state.storage.getAlarm()) ?? Infinity).toBeLessThanOrEqual(
			recoverBy,
		)
		// An earlier alarm must rearm even without any queued or committed run.
		await state.storage.deleteAlarm()
		await instance.alarm()
		expect(await state.storage.getAlarm()).toBe(recoverBy)
	})
	await send('run.accept', { runId }, { re: original.seq })
	await send('run.reject', { runId, code: 'busy' }, { re: retry.seq })
	expect(await second).toEqual({ outcome: 'busy' })
	ws.close()
}, 60_000)

test.each(['expiry', 'pause', 'late alarm'])(
	'a queued offer cannot commit after %s',
	async (cause) => {
		const suffix = cause.replaceAll(' ', '-')
		const ecid = `ec_queued_handoff_${suffix}`
		const runId = 'run_queued_handoff'
		const context = { ...snapshot(ecid), name: `handoff-${suffix}` }
		await seedRunnableContext(ecid, context.name)
		const { stub, next, send, ws } = await connect(ecid, {}, context)
		await stub.enqueue({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			requires: [],
			position: 1,
			expiresAt: Date.now() + 60_000,
		})
		const offer = await next('run.request')
		if (cause === 'pause') {
			await stub.setPaused({
				paused: {
					at: new Date().toISOString(),
					by: 'kent',
					reason: 'disk full',
				},
				name: 'build-box',
			})
		} else {
			await runInDurableObject(stub, async (instance, state) => {
				state.storage.sql.exec(
					'UPDATE queued SET expires_at = ?',
					Date.now() - 1,
				)
				if (cause === 'expiry') await instance.alarm()
			})
		}
		await send('run.accept', { runId }, { re: offer.seq })
		expect((await next('run.abort')).body).toMatchObject({ runId })
		await runInDurableObject(stub, async (instance, state) => {
			expect(
				state.storage.sql
					.exec<{ state: string }>(
						'SELECT state FROM runs WHERE run_id = ?',
						runId,
					)
					.one().state,
			).toBe('aborted')
			if (cause === 'late alarm') await instance.alarm()
		})
		expect(await stub.listQueued()).toEqual([])
		// The parent can arrive after the queued offer has already been dropped.
		const owner = ownerIdFromStored('user_requester')
		const parent = beginRunRecord({
			env,
			userId: owner,
			context: { surface: 'subscription', name: 'on-event' },
		})
		if (!parent) throw new Error('Expected a parent run record handle.')
		expect(
			await stub.attachParentRunRecord({ runId, parentRunRecord: parent }),
		).toEqual({ attached: true })
		expect(
			(await getRunRecord({ env, userId: owner, runId: parent.id }))?.run,
		).toMatchObject({
			status: 'error',
			errorName:
				cause === 'pause'
					? 'ExecutionContextUnavailable'
					: 'ExecutionContextQueueExpired',
		})
		ws.close()
	},
	60_000,
)

test('a run queued behind an unanswered offer is rechecked soon and redispatched once heartbeats resume', async () => {
	const ecid = 'ec_unanswered_queue'
	await seedRunnableContext(ecid)
	const { stub, next, send, ws } = await connect(ecid, {
		capabilities: { features: [ecpRunStartAckFeature, ecpSandboxFeature] },
	})
	const asleep = stub.dispatch({
		request: {
			...runRequest('run_asleep'),
			acceptBy: Date.now() + unansweredOfferWindowMs,
		},
		lease: lease(ecid, 'run_asleep'),
		runRecord: null,
		position: 1,
	})
	const first = await next('run.request')
	expect(first.body.acceptBy).toBeGreaterThan(Date.now())
	expect(await asleep).toEqual({ outcome: 'timeout', code: 'timeout' })
	const before = Date.now()
	// A shared-org background run: the surface's 5-minute cloud budget, not
	// the default grant's 90s.
	await stub.enqueue({
		request: {
			...runRequest('run_waiting'),
			limits: { timeoutMs: 300_000, maxResultBytes: 102_400, memoryMb: 512 },
		},
		lease: lease(ecid, 'run_waiting'),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: before + 10 * 60_000,
	})
	await runInDurableObject(stub, async (_instance, state) => {
		const alarm = await state.storage.getAlarm()
		expect(alarm ?? Infinity).toBeGreaterThanOrEqual(before)
		expect(alarm ?? Infinity).toBeLessThan(before + 60_000)
	})
	await new Promise((resolve) => setTimeout(resolve, 5))
	onTestFinished(async () => {
		await env.APP_DB.prepare(
			`DELETE FROM feature_flag_user_overrides WHERE flag_key='build-providers' AND user_id=(SELECT id FROM users WHERE stable_user_id=?)`,
		)
			.bind(snapshot(ecid).operatorUserId)
			.run()
	})
	// Roll out while the request is already queued, with shell access off.
	await env.APP_DB.prepare(
		`INSERT INTO feature_flag_user_overrides (flag_key,user_id,enabled) SELECT 'build-providers',id,1 FROM users WHERE stable_user_id=?`,
	)
		.bind(snapshot(ecid).operatorUserId)
		.run()
	ws.send(ecpPingFrame)
	await expect
		.poll(async () => (await stub.getStatus()).online, {
			timeout: frameWaitMs,
		})
		.toBe(true)
	// The alarm drains only for a live socket.
	const drained = runInDurableObject(stub, async (instance) => {
		await instance.alarm()
	})
	const offered = await next('run.request')
	expect(offered.body).toMatchObject({
		runId: 'run_waiting',
		sandboxHostCommands: true,
	})
	await send('run.accept', { runId: 'run_waiting' }, { re: offered.seq })
	await drained
	// A queued run has no waiting caller to send it elsewhere, so there is
	// no startAck: the daemon starts on run.commit and a drop records the loss.
	expect((await next('run.commit')).body).toEqual({ runId: 'run_waiting' })
	expect(await stub.listQueued()).toEqual([])
	await runInDurableObject(stub, (_instance, state) => {
		const row = state.storage.sql
			.exec<{
				deadline: number
				lease_json: string
			}>(`SELECT deadline, lease_json FROM runs WHERE run_id = 'run_waiting'`)
			.one()
		expect(JSON.parse(row.lease_json)).toMatchObject({
			sharedRun: true,
			timeoutMs: 300_000,
		})
		expect(row.deadline - before).toBeGreaterThan(290_000)
	})
	ws.close()
	await runInDurableObject(stub, async (instance, state) => {
		state.storage.sql.exec(
			`UPDATE runs SET deadline = ? WHERE run_id = 'run_waiting'`,
			Date.now() - ecpLostAfterDeadlineMs - 1,
		)
		await instance.alarm()
	})
	expect(await stub.awaitResult({ runId: 'run_waiting', waitMs: 0 })).toEqual({
		state: 'lost',
		mayHaveStarted: true,
	})
}, 60_000)

test('runs awaiting the daemon hold a slot, so a third concurrent dispatch at maxConcurrent 2 is busy', async () => {
	const ecid = 'ec_slots'
	const { stub, next, send } = await connect(ecid)
	const dispatch = (runId: string) =>
		stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
	const first = dispatch('run_1')
	const second = dispatch('run_2')
	const firstRequest = await next('run.request')
	const secondRequest = await next('run.request')
	expect(await dispatch('run_3')).toEqual({ outcome: 'busy' })
	await send(
		'run.reject',
		{ runId: 'run_1', code: 'busy' },
		{ re: firstRequest.seq },
	)
	await send(
		'run.reject',
		{ runId: 'run_2', code: 'busy' },
		{ re: secondRequest.seq },
	)
	expect(await first).toEqual({ outcome: 'busy' })
	expect(await second).toEqual({ outcome: 'busy' })
})

test('a replayed or out-of-order frame closes the socket, and an unsigned ping with a payload is refused', async () => {
	const { ws, next, send } = await connect('ec_replay')
	const closed = new Promise<number>((resolve) =>
		ws.addEventListener('close', (event) => resolve(event.code)),
	)
	ws.send('{"t":"ping","body":{"x":1}}')
	expect((await next('error')).body.code).toBe('bad_signature')
	await expect(closed).resolves.toBe(1008)
	void send
})

test('history purges a requester and keeps nothing but metadata', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_purge'),
	)
	await stub.issueConnectTicket({
		snapshot: snapshot('ec_purge'),
		nonce: 'p1',
	})
	await stub.dispatch({
		request: runRequest('run_p'),
		lease: lease('ec_purge', 'run_p'),
		runRecord: null,
		position: 2,
	})
	expect((await stub.listHistory({})).rows).toHaveLength(1)
	await stub.noteRanOn({ runId: 'run_p', ranOn: 'cloud' })
	expect((await stub.listHistory({})).rows[0]?.fallback).toEqual({
		position: 2,
		ranOn: 'cloud',
	})
	await stub.purgeRequester({ userId: 'user_requester' })
	expect((await stub.listHistory({})).rows).toHaveLength(0)
	await runInDurableObject(stub, async (instance) => {
		expect(instance).toBeInstanceOf(ExecutionContextSessionV1)
	})
})

test('a queued run waits for reconnect and expires on the alarm', async () => {
	const ecid = 'ec_queue'
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	await stub.issueConnectTicket({
		snapshot: snapshot(ecid),
		nonce: crypto.randomUUID(),
	})
	const expiresAt = Date.now() + 60_000
	expect(
		await stub.enqueue({
			request: runRequest('run_queued'),
			lease: lease(ecid, 'run_queued'),
			runRecord: null,
			requires: [],
			position: 1,
			expiresAt,
		}),
	).toEqual({ queued: true })
	expect(await stub.listQueued()).toEqual([
		expect.objectContaining({ runId: 'run_queued', expiresAt }),
	])
	await runInDurableObject(stub, async (instance, state) => {
		state.storage.sql.exec(`UPDATE queued SET expires_at = ?`, Date.now() - 1)
		await instance.alarm()
	})
	expect(await stub.listQueued()).toEqual([])
	expect(consoleInfo).toHaveBeenCalledWith({
		event: 'execution_context_run_terminal',
		runId: 'run_queued',
		executionContextId: ecid,
		outcome: 'expired',
		failureReason: 'queue_expired',
		cancelReason: null,
		endedAt: expect.any(String),
		deadline: null,
	})
})

test.each(['3.43.9', undefined, '9.unknown.0'])(
	'whole LAN refuses immediate dispatch when the current hello reports %s',
	async (version) => {
		const ecid = 'ec_whole_lan_old'
		const { stub, ws, next } = await connect(ecid, {
			client: { name: 'kody-cli', version },
		})
		const context = snapshot(ecid)
		await stub.updateGrant({
			snapshot: {
				...context,
				grant: { ...context.grant, egress: { mode: 'public-and-lan' } },
				grantVersion: 2,
			},
		})
		// A run offered right before a grant update must not gain whole LAN.
		expect((await next('grant.update')).body).toMatchObject({
			grant: { egress: { mode: 'public' } },
		})
		expect(
			await stub.dispatch({
				request: runRequest('run_old_lan'),
				lease: lease(ecid, 'run_old_lan'),
				runRecord: null,
				position: 1,
			}),
		).toEqual({ outcome: 'rejected', code: 'whole_lan_daemon_outdated' })
		ws.close()
	},
)

test('whole LAN refuses a queued run when the current hello no longer reports a supported CLI', async () => {
	const ecid = 'ec_whole_lan_queue'
	const context = { ...snapshot(ecid), name: 'whole-lan-queue' }
	context.grant = { ...context.grant, egress: { mode: 'public-and-lan' } }
	await seedRunnableContext(ecid, context.name)
	await env.APP_DB.prepare(
		"UPDATE execution_contexts SET grant_json = ?, client_name = 'kody-cli', client_version = '3.44.0' WHERE id = ?",
	)
		.bind(JSON.stringify(context.grant), ecid)
		.run()
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	await stub.enqueue({
		request: runRequest('run_queued_lan'),
		lease: lease(ecid, 'run_queued_lan'),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	})
	const { ws } = await connect(ecid, {}, context)
	await expect.poll(() => stub.listQueued()).toEqual([])
	expect((await stub.listHistory({})).rows).toEqual([
		expect.objectContaining({ runId: 'run_queued_lan', outcome: 'rejected' }),
	])
	ws.close()
})

test('whole LAN admits a run when the connected daemon reports CLI 3.44.0', async () => {
	const ecid = 'ec_whole_lan_current'
	const context = snapshot(ecid)
	context.grant = { ...context.grant, egress: { mode: 'public-and-lan' } }
	const { stub, ws, next, send } = await connect(
		ecid,
		{ client: { name: 'kody-cli', version: '3.44.0' } },
		context,
	)
	const dispatch = stub.dispatch({
		request: runRequest('run_current_lan'),
		lease: lease(ecid, 'run_current_lan'),
		runRecord: null,
		position: 1,
	})
	const offer = await next('run.request')
	await send('run.accept', { runId: 'run_current_lan' }, { re: offer.seq })
	expect(await dispatch).toEqual({ outcome: 'committed' })
	ws.close()
})

test('a malformed ECP_FRAME_SIGNING_KEYS closes the socket loudly, then heals once the keys parse', async () => {
	consoleError.mockImplementation(() => {})
	const ecid = 'ec_bad_keys'
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	const goodKeys = env.ECP_FRAME_SIGNING_KEYS
	if (!goodKeys) throw new Error('test signing keys missing')
	// What the dotenv-staged deploy secret looked like: escaped quotes.
	const setKeys = (raw: string) =>
		runInDurableObject(stub, (instance) => {
			;(instance as unknown as { env: Env }).env = {
				...env,
				ECP_FRAME_SIGNING_KEYS: raw,
			}
		})
	await setKeys(JSON.stringify(goodKeys).slice(1, -1))
	const issued = await stub.issueConnectTicket({
		snapshot: snapshot(ecid),
		nonce: crypto.randomUUID(),
	})
	if (!issued.ok) throw new Error(issued.code)
	const response = await stub.fetch(
		`https://session.test/connect?ticket=${issued.ticket}`,
		{ headers: { Upgrade: 'websocket' } },
	)
	expect(response.status).toBe(101)
	const ws = response.webSocket!
	const frames: Array<string> = []
	ws.addEventListener('message', (event) => frames.push(String(event.data)))
	const closed = new Promise<{ code: number; reason: string }>((resolve) =>
		ws.addEventListener('close', (event) =>
			resolve({ code: event.code, reason: event.reason }),
		),
	)
	ws.accept()
	await expect(closed).resolves.toEqual({
		code: 1011,
		reason: 'server keys invalid',
	})
	expect(frames).toEqual([])
	expect(consoleError).toHaveBeenCalledWith(
		'execution_context_frame_send_failed',
		expect.objectContaining({
			ecid,
			frameType: 'welcome',
			reason: 'server keys invalid',
			error: 'ECP_FRAME_SIGNING_KEYS is not valid JSON.',
		}),
	)
	expect(JSON.stringify(consoleError.mock.calls)).not.toContain('"d"')

	await setKeys(goodKeys)
	const { welcome } = await connect(ecid)
	expect(welcome.t).toBe('welcome')
})

for (const busy of [false, true]) {
	test(`a parent attached to a run queued ${busy ? 'after a busy offer' : 'while offline'} is held, then ends as the child did`, async () => {
		const ecid = busy ? 'ec_queue_parent_busy' : 'ec_queue_parent'
		const runId = 'run_queued_parent'
		let stub = env.EXECUTION_CONTEXT_SESSION.get(
			env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
		)
		if (busy) {
			const connected = await connect(ecid)
			stub = connected.stub
			const offered = stub.dispatch({
				request: runRequest(runId),
				lease: lease(ecid, runId),
				runRecord: null,
				position: 1,
			})
			const request = await connected.next('run.request')
			await connected.send(
				'run.reject',
				{ runId, code: 'busy' },
				{ re: request.seq },
			)
			expect(await offered).toEqual({ outcome: 'busy' })
			connected.ws.close()
			await expect.poll(async () => (await stub.getStatus()).online).toBe(false)
		} else {
			await stub.issueConnectTicket({
				snapshot: snapshot(ecid),
				nonce: crypto.randomUUID(),
			})
		}
		const owner = ownerIdFromStored('user_requester')
		// Already past the 3-minute TTL, like a run queued behind a busy context.
		const startedAt = new Date(
			Date.now() - runRecordStaleRunningTtlMsShortLived - 1_000,
		).toISOString()
		const parent: RunRecordHandle = {
			id: crypto.randomUUID(),
			userId: owner,
			startedAt,
			persistence: 'eager',
			context: { surface: 'subscription', name: 'on-event' },
		}
		const child: RunRecordHandle = {
			...parent,
			id: crypto.randomUUID(),
			context: { ...parent.context, parentRunId: parent.id },
		}
		const expiresAt = Date.now() + 60 * 60_000
		await stub.enqueue({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: child,
			requires: [],
			position: 1,
			expiresAt,
		})
		expect(
			await stub.attachParentRunRecord({ runId, parentRunRecord: parent }),
		).toEqual({ attached: true })
		const held = new Date(
			expiresAt +
				ecpDeadlineCancelGraceMs +
				runRecordStaleRunningTtlMsShortLived,
		).toISOString()
		for (const id of [child.id, parent.id]) {
			expect(
				(await getRunRecord({ env, userId: owner, runId: id }))?.run,
			).toMatchObject({ status: 'running', finishedAt: null })
			expect(
				await runInDurableObject(
					env.RUN_LOG.get(
						env.RUN_LOG.idFromName(runLogDurableObjectName(owner)),
					),
					async (_instance, state) =>
						state.storage.sql
							.exec<{
								stale_after: string | null
							}>(`SELECT stale_after FROM runs WHERE id = ?`, id)
							.one().stale_after,
				),
			).toBe(held)
		}

		await runInDurableObject(stub, async (instance, state) => {
			state.storage.sql.exec(`UPDATE queued SET expires_at = ?`, Date.now() - 1)
			await instance.alarm()
		})
		const childRun = (
			await getRunRecord({ env, userId: owner, runId: child.id })
		)?.run
		expect(childRun).toMatchObject({
			status: 'error',
			errorMessage: expect.stringContaining('execution_context_queue_expired'),
		})
		expect(
			(await getRunRecord({ env, userId: owner, runId: parent.id }))?.run,
		).toMatchObject({ status: 'error', errorMessage: childRun?.errorMessage })
	})
}

test('revoking a context fails its queued runs at once', async () => {
	const ecid = 'ec_queue_revoked'
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	await stub.issueConnectTicket({
		snapshot: snapshot(ecid),
		nonce: crypto.randomUUID(),
	})
	await stub.enqueue({
		request: runRequest('run_queued_revoked'),
		lease: lease(ecid, 'run_queued_revoked'),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	})
	expect(await stub.listQueued()).toHaveLength(1)
	await stub.revoke({ reason: 'test' })
	expect(await stub.listQueued()).toEqual([])
})

test.each([
	'on',
	'off',
	'expired',
	'r2 failure',
	'attached parent',
	'cancelled',
] as const)(
	'hop recording %s does not change the terminal run outcome',
	async (mode) => {
		const ecid = `ec_record_hops_${mode.replaceAll(' ', '_')}`
		await seedRunnableContext(ecid, ecid)
		const { stub, next, send, ws } = await connect(
			ecid,
			mode === 'cancelled'
				? { capabilities: { features: ['cancel-timing'] } }
				: {},
		)
		const owner = ownerIdFromStored('org_test')
		const handle = beginRunRecord({
			env,
			userId: owner,
			context: {
				surface: 'execute',
				name: null,
				metadata: { executionContext: { id: ecid } },
			},
		})
		if (!handle) throw new Error('Expected a run record handle.')
		const { id: runId } = handle
		const expiresAt = Date.now() + 86_400_000
		const configure = (expiry: number | null) =>
			env.APP_DB.prepare(
				`UPDATE execution_contexts SET hop_recording_expires_at = ? WHERE id = ?`,
			)
				.bind(expiry, ecid)
				.run()
		await configure(mode === 'off' ? null : expiresAt)
		const dispatched = stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: handle,
			hopRecordingExpiresAt: mode === 'off' ? undefined : expiresAt,
			position: 1,
		})
		const request = await next('run.request')
		expect(request.body.hopRecordingExpiresAt).toBe(
			mode === 'off' ? undefined : expiresAt,
		)
		await send('run.accept', { runId }, { re: request.seq })
		expect((await dispatched).outcome).toBe('committed')
		await next('run.commit')
		const parent =
			mode === 'attached parent'
				? beginRunRecord({
						env,
						userId: ownerIdFromStored('org_parent'),
						context: {
							surface: 'execute',
							name: null,
						},
					})
				: null
		if (mode === 'attached parent') {
			if (!parent) throw new Error('Expected a parent run record handle.')
			expect(
				await stub.attachParentRunRecord({ runId, parentRunRecord: parent }),
			).toEqual({ attached: true })
		}
		let sampleExpiry = expiresAt
		if (mode === 'expired') {
			sampleExpiry = Date.now()
			await configure(sampleExpiry)
			await runInDurableObject(stub, (_instance, state) => {
				state.storage.sql.exec(
					`UPDATE runs SET started_at = ? WHERE run_id = ?`,
					sampleExpiry - 1,
					runId,
				)
			})
		}
		const bucket = env.REPO_SESSION_BLOBS
		let writes = 0
		if (mode === 'r2 failure') {
			await runInDurableObject(stub, (instance) => {
				const session = instance as unknown as { env: Env }
				session.env = Object.create(session.env, {
					REPO_SESSION_BLOBS: {
						value: {
							put: async () => {
								writes++
								throw new Error('R2 unavailable')
							},
						},
					},
				})
			})
		}
		const cancel =
			mode === 'cancelled'
				? await (async () => {
						expect(
							await stub.cancel({ runId, reason: 'caller_cancelled' }),
						).toEqual({ cancelled: true })
						return await next('run.cancel')
					})()
				: null
		await send('run.result', {
			runId,
			isError: false,
			content: [],
			structuredContent: { result: 42 },
		})
		await next('run.result.ack')
		if (parent) {
			await expect
				.poll(() =>
					runInDurableObject(stub, (_instance, state) =>
						state.storage.sql
							.exec(
								`SELECT run_id FROM parent_run_records WHERE run_id = ?`,
								runId,
							)
							.toArray(),
					),
				)
				.toEqual([])
		}
		const samples = Array.from({ length: cancel ? 1 : 2_050 }, (_, atMs) => ({
			op: 'kody.storageSet',
			atMs,
			ms: 10,
			writeLeaseMs: 8,
			storageSetToDoEntryMs: 2,
			storageInventoryPrimary: false,
			storageInventoryRegion: 'WNAM',
			payload: 'discarded',
		}))
		for (
			let offset = 0;
			offset < samples.length;
			offset += ecpHopRecordingChunkSize
		) {
			const chunk = samples.slice(offset, offset + ecpHopRecordingChunkSize)
			await send('run.hops', {
				runId,
				expiresAt: sampleExpiry,
				offset,
				samples: chunk,
				done: offset + chunk.length === samples.length,
			})
		}
		const getRecord = () => getRunRecord({ env, userId: owner, runId })
		if (cancel) {
			await send('run.accept', { runId })
			await next('run.abort')
			expect(await getRecord()).toMatchObject({ run: { status: 'running' } })
			await send(
				'run.cancel.ack',
				{ runId, timing: { daemonMs: 25 } },
				{ re: cancel.seq },
			)
		}
		await expect
			.poll(getRecord)
			.toMatchObject({ run: { status: cancel ? 'error' : 'success' } })
		const key = hopRecordingKey(ecid, owner, runId)
		if (mode === 'r2 failure') {
			await expect.poll(() => writes).toBe(1)
		}
		if (mode === 'on' || parent || cancel) {
			await expect.poll(getRecord).toMatchObject({
				run: { metadata: { executionContext: { hopRecording: { key } } } },
			})
			const artifact = await bucket.get(key)
			expect(await artifact?.json()).toEqual(
				samples.map(({ payload: _, ...sample }) => sample),
			)
			if (parent) {
				const parentKey = hopRecordingKey(ecid, parent.userId, parent.id)
				await expect
					.poll(() =>
						getRunRecord({ env, userId: parent.userId, runId: parent.id }),
					)
					.toMatchObject({
						run: {
							status: 'success',
							metadata: {
								executionContext: { hopRecording: { key: parentKey } },
							},
						},
					})
				expect(await (await bucket.get(parentKey))?.json()).toEqual(
					samples.map(({ payload: _, ...sample }) => sample),
				)
				await clearRunRecords({ env, userId: parent.userId })
				await expect.poll(() => bucket.head(parentKey)).toBeNull()
				expect(await bucket.head(key)).not.toBeNull()
			}
			await clearRunRecords({ env, userId: owner })
			await expect.poll(() => bucket.head(key)).toBeNull()
		} else {
			expect(await bucket.head(key)).toBeNull()
			expect(
				(await getRecord())?.run.metadata.executionContext,
			).not.toHaveProperty('hopRecording')
		}
		const closed = new Promise<void>((resolve) =>
			ws.addEventListener('close', () => resolve(), { once: true }),
		)
		ws.close()
		await closed
	},
)

async function connectPrivateRuns(ecid: string) {
	const { stub, next, send, ws } = await connect(ecid)
	onTestFinished(() => ws.close())
	const userId = snapshot(ecid).operatorUserId
	const dispatch = (runId: string) =>
		stub.dispatch({
			request: runRequest(runId),
			lease: {
				...lease(ecid, runId),
				requester: { userId, handle: null },
				sharedRun: false,
				privateResultLimit: 1024,
			},
			runRecord: null,
			position: 1,
		})
	const commit = async (runId: string) => {
		const dispatching = dispatch(runId)
		const offer = await next('run.request')
		await send('run.accept', { runId }, { re: offer.seq })
		expect(await dispatching).toEqual({ outcome: 'committed' })
		await next('run.commit')
	}
	return { stub, next, send, dispatch, commit, userId }
}

test.each(['purge', 'revoke'])(
	'%s fences every private run before waiting for the machine',
	async (mode) => {
		const { stub, next, send, commit, userId } = await connectPrivateRuns(
			'ec_private_' + mode,
		)
		const finish = async (runId: string) => {
			await send('run.result', {
				runId,
				isError: false,
				structuredContent: { result: 'uncollected text' },
			})
			await next('run.result.ack')
		}
		await commit('uncollected')
		await finish('uncollected')
		await commit('first')
		await commit('second')
		await runInDurableObject(stub, async (instance, state) => {
			const sql = state.storage.sql
			expect(
				sql
					.exec('SELECT result_json FROM runs WHERE run_id = ?', 'uncollected')
					.one().result_json,
			).toContain('uncollected text')
			const ending =
				mode === 'purge'
					? instance.purgeRequester({ userId })
					: instance.revoke({ reason: 'revoked_by_user' })
			const active = sql
				.exec("SELECT run_id FROM runs WHERE state = 'committed'")
				.toArray()
			await ending
			expect(active).toEqual([])
		})
		const cancelled = [
			(await next('run.cancel')).body.runId,
			(await next('run.cancel')).body.runId,
		]
		expect(cancelled.sort()).toEqual(['first', 'second'])
		if (mode === 'purge') await finish('second')
		await runInDurableObject(stub, (_instance, state) => {
			expect(
				state.storage.sql
					.exec('SELECT run_id FROM runs WHERE result_json IS NOT NULL')
					.toArray(),
			).toEqual([])
		})
	},
)

test('operator purge aborts a private offer without interrupting a shared run', async () => {
	const ecid = 'ec_private_offer'
	const { stub, next, send, dispatch, userId } = await connectPrivateRuns(ecid)
	const shared = stub.dispatch({
		request: runRequest('shared'),
		lease: lease(ecid, 'shared'),
		runRecord: null,
		position: 1,
	})
	const request = await next('run.request')
	await send('run.accept', { runId: 'shared' }, { re: request.seq })
	expect(await shared).toEqual({ outcome: 'committed' })
	await next('run.commit')
	const offering = dispatch('private')
	const offer = await next('run.request')
	await stub.purgeRequester({ userId })
	expect((await next('run.abort')).body.runId).toBe('private')
	await send('run.accept', { runId: 'private' }, { re: offer.seq })
	expect(await offering).toEqual({ outcome: 'aborted' })
	await runInDurableObject(stub, (_instance, state) => {
		expect(
			state.storage.sql
				.exec('SELECT run_id FROM history WHERE requester_user_id = ?', userId)
				.toArray(),
		).toEqual([])
	})
	expect(await dispatch('late')).toMatchObject({ outcome: 'aborted' })
	await send('run.result', {
		runId: 'shared',
		isError: false,
		structuredContent: { result: 1 },
	})
	await next('run.result.ack')
	expect(
		await stub.awaitResult({ runId: 'shared', waitMs: 1000 }),
	).toMatchObject({
		state: 'succeeded',
		result: { structuredContent: { result: 1 } },
	})
})

test('a private failure keeps command details out of machine history', async () => {
	const { stub, next, send, commit } =
		await connectPrivateRuns('ec_private_error')
	const runId = 'run_private_error'
	await commit(runId)
	await send('run.result', {
		runId,
		isError: true,
		content: [{ type: 'text', text: 'sensitive display' }],
		structuredContent: {
			error: 'sensitive error',
			errorCode: 'sensitive code',
		},
	})
	await next('run.result.ack')
	const outcome = await stub.awaitResult({ runId, waitMs: 1000 })
	expect(outcome.state).toBe('failed')
	await runInDurableObject(stub, (_instance, state) => {
		const row = state.storage.sql
			.exec('SELECT * FROM history WHERE run_id = ?', runId)
			.one()
		expect(row.outcome).toBe('failed')
		expect(JSON.stringify(row)).not.toContain('sensitive')
	})
})

test('a private deadline keeps only timing even if the caller disconnects', async () => {
	const { stub, next, send, commit } = await connectPrivateRuns(
		'ec_private_deadline',
	)
	const runId = 'run_deadline'
	await commit(runId)
	const timing = { daemonMs: 100, hopCount: 0, hopMs: 0 }
	await send('run.result', {
		runId,
		isError: true,
		cancelReason: 'deadline',
		content: [{ type: 'text', text: 'private display' }],
		structuredContent: { error: 'private error' },
		timing,
	})
	await next('run.result.ack')
	await runInDurableObject(stub, (_instance, state) => {
		const stored = state.storage.sql
			.exec<{ result_json: string }>(
				'SELECT result_json FROM runs WHERE run_id = ?',
				runId,
			)
			.one()
		expect(JSON.parse(stored.result_json)).toEqual({
			timing: expect.objectContaining(timing),
		})
	})
	expect(await stub.awaitResult({ runId, waitMs: 1000 })).toEqual({
		state: 'cancelled',
		reason: 'deadline',
		timing: expect.objectContaining(timing),
	})
})

test('structured results honor the selected grant and the full outcome budget independently', async () => {
	const { stub, next, send, commit } = await connectPrivateRuns(
		'ec_structured_budget',
	)
	for (const extraLogs of [false, true]) {
		const runId = 'run_structured_' + extraLogs
		await commit(runId)
		await send('run.result', {
			runId,
			isError: false,
			content: [],
			structuredContent: {
				result: 'x'.repeat(2048),
				logs: extraLogs ? ['x'.repeat(1024 * 1024)] : [],
			},
		})
		await next('run.result.ack')
		const settled = await stub.awaitResult({ runId, waitMs: 1000 })
		if (extraLogs) {
			expect(settled).toMatchObject({
				state: 'failed',
				result: { structuredContent: { errorCode: 'payload_too_large' } },
			})
		} else {
			expect(settled).toMatchObject({
				state: 'succeeded',
				result: {
					content: [],
					structuredContent: {
						result: 'x'.repeat(1024),
						returnedBytes: 2048,
						truncated: true,
					},
				},
			})
		}
	}
})

test('hop timing does not consume the run outcome budget', async () => {
	const ecid = 'ec_result_budget'
	const { stub, next, send } = await connect(ecid)
	const outcome = {
		isError: false,
		content: [{ type: 'text', text: '42' }],
		structuredContent: { result: 42, logs: [''] },
	}
	const logBytes = 1024 * 1024 - JSON.stringify(outcome).length - 32
	outcome.structuredContent.logs[0] = 'x'.repeat(logBytes)
	const timing = {
		daemonMs: 100,
		hopCount: 5,
		hopMs: 80,
		hopOps: [{ op: 'kody.metaGetCurrentUser', count: 5, totalMs: 80 }],
	}
	for (const withTiming of [false, true]) {
		const runId = withTiming ? 'run_timed' : 'run_untimed'
		const dispatching = stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
		const request = await next('run.request')
		await send('run.accept', { runId }, { re: request.seq })
		expect(await dispatching).toEqual({ outcome: 'committed' })
		await next('run.commit')
		await send('run.result', {
			runId,
			...outcome,
			...(withTiming ? { timing } : {}),
		})
		await next('run.result.ack')
		expect(await stub.awaitResult({ runId, waitMs: 1000 })).toMatchObject({
			state: 'succeeded',
			result: {
				...outcome,
				...(withTiming ? { timing } : {}),
			},
		})
	}
})

test('history keeps a failure reason and error summary for failed, cancelled and lost runs', async () => {
	const ecid = 'ec_failures'
	const { stub, next, send, ws, key } = await connect(ecid)
	const commit = async (runId: string) => {
		const dispatching = stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
		const request = await next('run.request')
		await send('run.accept', { runId }, { re: request.seq })
		expect((await dispatching).outcome).toBe('committed')
		await next('run.commit')
	}

	await commit('run_failed')
	await send('run.result', {
		runId: 'run_failed',
		isError: true,
		content: [{ type: 'text', text: 'Error: missing credential' }],
		structuredContent: {
			error: `Credential "example" is not available here. ${'x'.repeat(600)}`,
			errorCode: 'credential_unavailable',
		},
	})
	await next('run.result.ack')
	await commit('run_cancelled')
	await runInDurableObject(stub, async (instance) => {
		await instance.cancel({
			runId: 'run_cancelled',
			reason: 'caller_cancelled',
		})
		await instance.cancel({
			runId: 'run_cancelled',
			reason: 'caller_cancelled',
		})
		expect(
			consoleInfo.mock.calls
				.map(([value]) => value)
				.filter(
					(value) =>
						value?.event === 'execution_context_run_terminal' &&
						value.runId === 'run_cancelled',
				),
		).toEqual([
			{
				event: 'execution_context_run_terminal',
				runId: 'run_cancelled',
				executionContextId: ecid,
				outcome: 'cancelled',
				cancelReason: 'caller_cancelled',
				failureReason: 'caller_cancelled',
				endedAt: expect.any(String),
				deadline: expect.any(String),
			},
		])
	})
	await commit('run_expired')
	await commit('run_lost')
	// With the daemon still connected a late alarm cancels; gone, it is lost.
	ws.close()
	await expect.poll(() => stub.getStatus()).toMatchObject({ online: false })
	await runInDurableObject(stub, async (instance, state) => {
		state.storage.sql.exec(
			`UPDATE runs SET deadline = ? WHERE run_id = 'run_lost'`,
			Date.now() - 60_000,
		)
		await instance.alarm()
		state.storage.sql.exec(
			`UPDATE runs SET deadline = ? WHERE run_id = 'run_expired'`,
			Date.now() - 1,
		)
	})

	const body = '{"path":"kody.search"}'
	const method = 'POST'
	const pathAndQuery = '/v1/capability-proxy'
	const bodySha256 = await sha256Base64Url(body)
	for (const [
		runId,
		normalCompletion,
		outcome,
		failureReason,
		cancelReason,
	] of [
		['run_failed', true, 'failed', 'run_error', null],
		[
			'run_cancelled',
			false,
			'cancelled',
			'caller_cancelled',
			'caller_cancelled',
		],
		['run_expired', false, 'committed', null, null],
		['run_lost', false, 'lost', 'execution_context_lost', null],
		['run_missing', false, null, null, null],
	] as const) {
		const signature = await signEcpHttpRequest({
			ec: ecid,
			method,
			pathAndQuery,
			body,
			privateKey: key,
		})
		expect(
			await stub.authorizeRunCall({
				runId,
				signature,
				method,
				pathAndQuery,
				bodySha256,
			}),
		).toEqual({
			ok: false,
			code: 'lease_ended',
			normalCompletion,
			leaseRun: {
				rowMissing: outcome === null,
				outcome,
				failureReason,
				cancelReason,
				endedAt:
					!outcome || outcome === 'committed' ? null : expect.any(String),
				deadline: outcome ? expect.any(String) : null,
				msSinceEndedAt:
					!outcome || outcome === 'committed' ? null : expect.any(Number),
			},
			...(runId === 'run_missing'
				? {}
				: {
						owner: {
							runId,
							orgId: lease(ecid, runId).orgId,
							requesterId: 'user_requester',
						},
					}),
		})
	}

	const rows = new Map(
		(await stub.listHistory({})).rows.map((row) => [row.runId, row]),
	)
	const failed = rows.get('run_failed')
	expect(failed).toMatchObject({
		outcome: 'failed',
		failureReason: 'credential_unavailable',
	})
	expect(failed?.errorSummary).toMatch(/^Credential "example" is not available/)
	expect(failed?.errorSummary?.length).toBeLessThanOrEqual(500)
	expect(rows.get('run_cancelled')).toMatchObject({
		outcome: 'cancelled',
		cancelReason: 'caller_cancelled',
		failureReason: 'caller_cancelled',
		errorSummary: 'The run on build-box was cancelled (caller_cancelled).',
	})
	expect(rows.get('run_lost')).toMatchObject({
		outcome: 'lost',
		failureReason: 'execution_context_lost',
		errorSummary: expect.stringContaining('execution_context_lost'),
	})

	expect(
		await stub.getStartedRun({
			runId: 'run_failed',
			requesterUserId: 'user_requester',
			orgId: 'org_test',
		}),
	).toMatchObject({
		ecid,
		name: 'build-box',
		row: { runId: 'run_failed', failureReason: 'credential_unavailable' },
	})
	expect(
		await stub.getStartedRun({
			runId: 'run_failed',
			requesterUserId: 'user_someone_else',
			orgId: 'org_test',
		}),
	).toBeNull()
	expect(
		await stub.getStartedRun({
			runId: 'run_failed',
			requesterUserId: 'user_requester',
			orgId: 'org_other',
		}),
	).toBeNull()
}, 60_000)

test('a run that never started here is not returned as a started run', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_never_started'),
	)
	await stub.issueConnectTicket({
		snapshot: snapshot('ec_never_started'),
		nonce: crypto.randomUUID(),
	})
	await stub.dispatch({
		request: runRequest('run_skipped'),
		lease: lease('ec_never_started', 'run_skipped'),
		runRecord: null,
		position: 1,
	})
	expect(
		await stub.getStartedRun({
			runId: 'run_skipped',
			requesterUserId: 'user_requester',
			orgId: 'org_test',
		}),
	).toBeNull()
})

test('a deadline stop is a cancel with cancelReason deadline and completes the main run record', async () => {
	const deadlineSummary = contextRunCancelledSummary({
		reason: 'deadline',
		context: 'build-box',
		timeoutMs: 300_000,
	})
	expect(deadlineSummary).toContain('used its full 300s')
	const ecid = 'ec_deadline'
	const { stub, next, send } = await connect(ecid)
	const userId = 'user_requester'
	const pending: Array<Promise<unknown>> = []
	const handleFor = () =>
		beginRunRecord({
			env,
			userId: ownerIdFromStored(userId),
			context: {
				surface: 'execute',
				name: null,
				metadata: { executionContext: { id: ecid } },
				idempotencyKey: `key-${crypto.randomUUID()}`,
				startedBy: {
					userId,
					username: 'requester',
					client: 'cli',
					label: 'example-token',
				},
			},
			waitUntil: (promise) => {
				pending.push(promise)
			},
		})
	const commit = async (
		runId: string,
		handle: RunRecordHandle | null,
		leaseOverrides: Partial<ExecutionContextLease> = {},
	) => {
		const dispatching = stub.dispatch({
			request: runRequest(runId),
			lease: { ...lease(ecid, runId), timeoutMs: 300_000, ...leaseOverrides },
			runRecord: handle,
			position: 1,
		})
		const request = await next('run.request')
		await send('run.accept', { runId }, { re: request.seq })
		expect((await dispatching).outcome).toBe('committed')
		await next('run.commit')
	}

	const grantOverride = handleFor()
	await commit('run_grant_override_deadline', grantOverride, {
		timeoutMs: 90_000,
		surfaceTimeoutMs: 300_000,
		workflowStep: true,
	})
	await send('run.result', {
		runId: 'run_grant_override_deadline',
		isError: true,
		content: [
			{ type: 'text', text: 'Local execute was cancelled before it finished.' },
		],
		structuredContent: {
			error: 'Local execute was cancelled before it finished.',
		},
		cancelReason: 'deadline',
	})
	await next('run.result.ack')
	await drainWaitUntil(pending)
	const overrideHistory = (await stub.listHistory({})).rows.find(
		(row) => row.runId === 'run_grant_override_deadline',
	)
	expect(overrideHistory?.outcome).toBe('cancelled')
	expect(overrideHistory?.errorSummary).toContain('grant.limits.timeoutMs')
	expect(overrideHistory?.errorSummary).toContain(
		'Kody cloud gives this surface 300s',
	)
	expect(overrideHistory?.errorSummary).not.toContain(
		'the same as on Kody cloud',
	)

	const local = handleFor()
	await commit('run_local_deadline', local)
	await send('run.result', {
		runId: 'run_local_deadline',
		isError: true,
		content: [
			{ type: 'text', text: 'Local execute was cancelled before it finished.' },
		],
		structuredContent: {
			error: 'Local execute was cancelled before it finished.',
		},
		cancelReason: 'deadline',
		timing: {
			daemonMs: 30,
			hopCount: 1,
			hopMs: 10,
			hopOps: [{ op: 'kody.metaGetCurrentUser', count: 1, totalMs: 10 }],
		},
	})
	await next('run.result.ack')

	const server = handleFor()
	await commit('run_server_deadline', server)
	await runInDurableObject(stub, async (instance, state) => {
		state.storage.sql.exec(
			`UPDATE runs SET deadline = ? WHERE run_id = 'run_server_deadline'`,
			Date.now() - 10_000,
		)
		await instance.alarm()
	})
	expect((await next('run.cancel')).body).toMatchObject({
		runId: 'run_server_deadline',
		reason: 'deadline',
	})
	await drainWaitUntil(pending)

	const rows = new Map(
		(await stub.listHistory({})).rows.map((row) => [row.runId, row]),
	)
	for (const runId of ['run_local_deadline', 'run_server_deadline']) {
		expect(rows.get(runId)).toMatchObject({
			outcome: 'cancelled',
			cancelReason: 'deadline',
			failureReason: 'deadline',
			errorSummary:
				runId === 'run_local_deadline'
					? expect.stringContaining('Its 1 kody.* call took only 10ms')
					: deadlineSummary,
		})
	}
	expect(
		await stub.awaitResult({ runId: 'run_local_deadline', waitMs: 0 }),
	).toMatchObject({
		state: 'cancelled',
		reason: 'deadline',
		timing: { hopCount: 1 },
	})

	for (const handle of [local, server]) {
		if (!handle) throw new Error('run record handle')
		const record = await getRunRecord({
			env,
			userId: ownerIdFromStored(userId),
			runId: handle.id,
		})
		expect(record?.run).toMatchObject({
			id: handle.id,
			status: 'error',
			idempotencyKey: handle.context.idempotencyKey,
			startedBy: { userId, username: 'requester', client: 'cli' },
			errorMessage:
				handle === local
					? expect.stringContaining('Its 1 kody.* call took only 10ms')
					: deadlineSummary,
		})
		expect(record?.run.finishedAt).toEqual(expect.any(String))
		if (handle === local)
			expect(record?.run.metadata).toMatchObject({
				executionContext: {
					timing: { hopOps: [{ op: 'kody.metaGetCurrentUser', count: 1 }] },
				},
			})
	}
})

async function drainWaitUntil(pending: Array<Promise<unknown>>) {
	while (pending.length > 0) await pending.shift()
}

test('a committed run holds its run record running until the context deadline', async () => {
	const ecid = 'ec_hold'
	const { stub, next, send } = await connect(ecid)
	const userId = 'user_requester'
	const owner = ownerIdFromStored(userId)
	const handle: RunRecordHandle = {
		id: crypto.randomUUID(),
		userId: owner,
		// Already past the 3-minute execute TTL, like a long run on a context.
		startedAt: new Date(
			Date.now() - runRecordStaleRunningTtlMsShortLived - 1_000,
		).toISOString(),
		persistence: 'eager',
		context: { surface: 'execute', name: null },
	}
	const runId = 'run_hold'
	const request = { ...runRequest(runId), deadline: Date.now() + 15 * 60_000 }
	const dispatching = stub.dispatch({
		request,
		lease: { ...lease(ecid, runId), deadline: request.deadline },
		runRecord: handle,
		position: 1,
	})
	const offered = await next('run.request')
	await send('run.accept', { runId }, { re: offered.seq })
	expect((await dispatching).outcome).toBe('committed')
	await next('run.commit')

	expect(
		(await getRunRecord({ env, userId: owner, runId: handle.id }))?.run,
	).toMatchObject({ id: handle.id, status: 'running', finishedAt: null })
	const runLog = env.RUN_LOG.get(
		env.RUN_LOG.idFromName(runLogDurableObjectName(owner)),
	)
	const staleAfter = await runInDurableObject(
		runLog,
		async (_instance, state) =>
			state.storage.sql
				.exec<{
					stale_after: string | null
				}>(`SELECT stale_after FROM runs WHERE id = ?`, handle.id)
				.one().stale_after,
	)
	expect(staleAfter).toBe(
		new Date(
			request.deadline +
				ecpDeadlineCancelGraceMs +
				runRecordStaleRunningTtlMsShortLived,
		).toISOString(),
	)
})

for (const failed of [false, true]) {
	test(`a parent attached while its context run runs ends as the child ${failed ? 'failed' : 'succeeded'}`, async () => {
		const ecid = failed ? 'ec_attach_running_failed' : 'ec_attach_running_ok'
		const { stub, next, send } = await connect(ecid)
		const owner = ownerIdFromStored('user_requester')
		// Already past the 3-minute TTL, like a long deferred run.
		const startedAt = new Date(
			Date.now() - runRecordStaleRunningTtlMsShortLived - 1_000,
		).toISOString()
		const parent: RunRecordHandle = {
			id: crypto.randomUUID(),
			userId: owner,
			startedAt,
			persistence: 'eager',
			context: { surface: 'subscription', name: 'on-event' },
		}
		const child: RunRecordHandle = {
			id: crypto.randomUUID(),
			userId: owner,
			startedAt,
			persistence: 'eager',
			context: {
				surface: 'subscription',
				name: 'on-event',
				parentRunId: parent.id,
			},
		}
		const runId = failed ? 'run_attach_failed' : 'run_attach_ok'
		const request = { ...runRequest(runId), deadline: Date.now() + 15 * 60_000 }
		const dispatching = stub.dispatch({
			request,
			lease: { ...lease(ecid, runId), deadline: request.deadline },
			runRecord: child,
			position: 1,
		})
		const offered = await next('run.request')
		await send('run.accept', { runId }, { re: offered.seq })
		expect((await dispatching).outcome).toBe('committed')
		await next('run.commit')

		expect(
			await stub.attachParentRunRecord({ runId, parentRunRecord: parent }),
		).toEqual({ attached: true })
		expect(
			(await getRunRecord({ env, userId: owner, runId: parent.id }))?.run,
		).toMatchObject({ status: 'running', finishedAt: null })
		const staleAfter = await runInDurableObject(
			env.RUN_LOG.get(env.RUN_LOG.idFromName(runLogDurableObjectName(owner))),
			async (_instance, state) =>
				state.storage.sql
					.exec<{
						stale_after: string | null
					}>(`SELECT stale_after FROM runs WHERE id = ?`, parent.id)
					.one().stale_after,
		)
		expect(staleAfter).toBe(
			new Date(
				request.deadline +
					ecpDeadlineCancelGraceMs +
					runRecordStaleRunningTtlMsShortLived,
			).toISOString(),
		)

		await send(
			'run.result',
			failed
				? {
						runId,
						isError: true,
						content: [{ type: 'text', text: 'Error: boom' }],
						structuredContent: { error: 'boom' },
					}
				: {
						runId,
						isError: false,
						content: [{ type: 'text', text: '42' }],
						structuredContent: { result: 42, logs: [] },
					},
		)
		await next('run.result.ack')
		const expected = failed
			? { status: 'error', errorMessage: 'boom' }
			: { status: 'success', errorMessage: null, metadata: { result: 42 } }
		for (const id of [child.id, parent.id]) {
			await expect
				.poll(
					async () =>
						(await getRunRecord({ env, userId: owner, runId: id }))?.run,
				)
				.toMatchObject(expected)
		}
	})
}

test('a live session reports when it last heard from the daemon', async () => {
	const before = Date.now()
	const { stub, ws } = await connect('ec_last_seen')
	const status = await stub.getStatus()
	expect(status.online).toBe(true)
	expect(Date.parse(status.lastSeenAt ?? '')).toBeGreaterThanOrEqual(
		before - 1_000,
	)
	ws.close()
	await expect
		.poll(() => stub.getStatus())
		.toMatchObject({ online: false, lastSeenAt: null })
})

test('a reconnecting daemon ends the committed runs it no longer holds at once', async () => {
	const ecid = 'ec_reconnect'
	const first = await connect(ecid, {
		status: { acceptingRuns: true, running: 0, maxConcurrent: 4 },
	})
	const commit = async (runId: string) => {
		const dispatching = first.stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
		const request = await first.next('run.request')
		await first.send('run.accept', { runId }, { re: request.seq })
		expect((await dispatching).outcome).toBe('committed')
		await first.next('run.commit')
	}
	await commit('run_dropped')
	await commit('run_finished_offline')
	await commit('run_still_held')
	await commit('run_cancelled_offline')
	// The daemon never saw this cancel: its socket had already dropped.
	await first.stub.cancel({
		runId: 'run_cancelled_offline',
		reason: 'user_cancelled',
	})

	const second = await connect(ecid, {
		heldRuns: ['run_still_held', 'run_cancelled_offline'],
		pendingResults: [
			{
				runId: 'run_finished_offline',
				isError: false,
				content: [{ type: 'text', text: 'done' }],
				structuredContent: { result: { slept: 3 } },
			},
		],
	})
	expect(
		await second.stub.awaitResult({ runId: 'run_dropped', waitMs: 0 }),
		// This daemon starts on run.commit, so the run may have started.
	).toEqual({ state: 'lost', mayHaveStarted: true })
	expect(
		await second.stub.awaitResult({ runId: 'run_finished_offline', waitMs: 0 }),
	).toMatchObject({
		state: 'succeeded',
		result: { structuredContent: { result: { slept: 3 } } },
	})
	expect(
		await second.stub.awaitResult({ runId: 'run_still_held', waitMs: 0 }),
	).toEqual({ state: 'pending' })
	expect((await second.next('run.cancel')).body).toEqual({
		runId: 'run_cancelled_offline',
		reason: 'user_cancelled',
	})
	const rows = new Map(
		(await second.stub.listHistory({})).rows.map((row) => [row.runId, row]),
	)
	expect(rows.get('run_dropped')).toMatchObject({
		outcome: 'lost',
		failureReason: 'execution_context_lost',
	})
	expect(rows.get('run_finished_offline')).toMatchObject({
		outcome: 'succeeded',
	})
	await second.send('run.result', {
		runId: 'run_still_held',
		isError: false,
		content: [],
		structuredContent: { result: 1 },
	})
	await second.next('run.result.ack')
	expect(
		await second.stub.awaitResult({ runId: 'run_still_held', waitMs: 1_000 }),
	).toMatchObject({ state: 'succeeded' })
	second.ws.close()
}, 60_000)

test('a daemon that confirms it is ready starts on run.start, and a run it never confirmed is lost unstarted', async () => {
	const ecid = 'ec_start_ack'
	const { stub, ws, next, send } = await connect(ecid, {
		capabilities: { features: [ecpRunStartAckFeature] },
		status: { acceptingRuns: true, running: 0, maxConcurrent: 4 },
	})
	const commit = async (runId: string) => {
		const dispatching = stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
		const request = await next('run.request')
		await send('run.accept', { runId }, { re: request.seq })
		expect((await dispatching).outcome).toBe('committed')
		expect((await next('run.commit')).body).toEqual({ runId, startAck: true })
	}
	await commit('run_started')
	await send('run.ready', { runId: 'run_started' })
	expect((await next('run.start')).body).toEqual({ runId: 'run_started' })

	// No run.ready within the window: lost, and the late run.ready is refused.
	await commit('run_slow')
	await runInDurableObject(stub, async (instance, state) => {
		state.storage.sql.exec(
			`UPDATE runs SET started_at = started_at - ? WHERE run_id = 'run_slow'`,
			ecpRunReadyWindowMs,
		)
		await instance.alarm()
	})
	expect(await stub.awaitResult({ runId: 'run_slow', waitMs: 0 })).toEqual({
		state: 'lost',
		mayHaveStarted: false,
	})
	expect((await next('run.abort')).body).toEqual({ runId: 'run_slow' })
	await send('run.ready', { runId: 'run_slow' })
	expect((await next('run.abort')).body).toEqual({ runId: 'run_slow' })

	// A run.ready after the window is refused even before the alarm runs.
	await commit('run_late')
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec(
			`UPDATE runs SET started_at = started_at - ? WHERE run_id = 'run_late'`,
			ecpRunReadyWindowMs,
		)
	})
	await send('run.ready', { runId: 'run_late' })
	expect((await next('run.abort')).body).toEqual({ runId: 'run_late' })
	expect(await stub.awaitResult({ runId: 'run_late', waitMs: 0 })).toEqual({
		state: 'lost',
		mayHaveStarted: false,
	})

	// The socket drops before run.ready: the waiting caller hears at once.
	await commit('run_unstarted')
	const waiting = stub.awaitResult({ runId: 'run_unstarted', waitMs: 20_000 })
	ws.close()
	expect(await waiting).toEqual({ state: 'lost', mayHaveStarted: false })
	expect(await stub.recordLostRun({ runId: 'run_unstarted' })).toEqual({
		recorded: true,
	})
	// The confirmed run keeps running for the daemon's next connection.
	expect(await stub.awaitResult({ runId: 'run_started', waitMs: 0 })).toEqual({
		state: 'pending',
	})
}, 60_000)

test('an older daemon that omits heldRuns leaves committed runs to the alarm', async () => {
	const ecid = 'ec_reconnect_legacy'
	const first = await connect(ecid)
	const dispatching = first.stub.dispatch({
		request: runRequest('run_legacy'),
		lease: lease(ecid, 'run_legacy'),
		runRecord: null,
		position: 1,
	})
	const request = await first.next('run.request')
	await first.send('run.accept', { runId: 'run_legacy' }, { re: request.seq })
	expect((await dispatching).outcome).toBe('committed')
	await first.next('run.commit')

	const second = await connect(ecid)
	expect(
		await second.stub.awaitResult({ runId: 'run_legacy', waitMs: 0 }),
	).toEqual({ state: 'pending' })
	second.ws.close()
}, 60_000)

test('an overdue run with no daemon connected is rechecked before it would be lost', async () => {
	const ecid = 'ec_overdue_recheck'
	const { stub, next, send, ws } = await connect(ecid)
	const dispatching = stub.dispatch({
		request: runRequest('run_overdue'),
		lease: lease(ecid, 'run_overdue'),
		runRecord: null,
		position: 1,
	})
	const request = await next('run.request')
	await send('run.accept', { runId: 'run_overdue' }, { re: request.seq })
	expect((await dispatching).outcome).toBe('committed')
	await next('run.commit')
	ws.close()
	await expect.poll(() => stub.getStatus()).toMatchObject({ online: false })

	await runInDurableObject(stub, async (instance, state) => {
		state.storage.sql.exec(
			`UPDATE runs SET deadline = ? WHERE run_id = 'run_overdue'`,
			Date.now() - 10_000,
		)
		const before = Date.now()
		await instance.alarm()
		const row = state.storage.sql
			.exec<{
				state: string
			}>(`SELECT state FROM runs WHERE run_id = 'run_overdue'`)
			.one()
		expect(row.state).toBe('committed')
		const alarm = await state.storage.getAlarm()
		expect(alarm).not.toBeNull()
		expect(alarm ?? 0).toBeLessThanOrEqual(before + 6_000)
	})
})

test('dispatching a run that is already committed leaves the live run alone', async () => {
	const ecid = 'ec_redispatch_committed'
	// One slot, so the live run fills the context.
	const { stub, next, send } = await connect(ecid, {
		status: { acceptingRuns: true, running: 0, maxConcurrent: 1 },
	})
	const first = stub.dispatch({
		request: runRequest('run_dup'),
		lease: lease(ecid, 'run_dup'),
		runRecord: null,
		position: 1,
	})
	const request = await next('run.request')
	await send('run.accept', { runId: 'run_dup' }, { re: request.seq })
	expect(await first).toEqual({ outcome: 'committed' })
	await next('run.commit')

	// A queue drain that restarts before deleting its row dispatches the same
	// run again. It must not re-offer, abort, or overwrite the committed run.
	expect(
		await stub.dispatch({
			request: runRequest('run_dup'),
			lease: lease(ecid, 'run_dup'),
			runRecord: null,
			position: 1,
		}),
	).toEqual({ outcome: 'committed' })

	await send('run.result', {
		runId: 'run_dup',
		isError: false,
		content: [{ type: 'text', text: '1' }],
		structuredContent: { result: 1 },
	})
	await next('run.result.ack')
	expect(
		await stub.awaitResult({ runId: 'run_dup', waitMs: 1000 }),
	).toMatchObject({ state: 'succeeded' })
}, 60_000)

test.each(['aborted', 'rejected'])(
	'a %s offer can redispatch and commit without carrying over its end time',
	async (state) => {
		const ecid = `ec_retry_${state}`
		const runId = `run_retry_${state}`
		const { stub, next, send, key } = await connect(ecid)
		const previousEndedAt = Date.now() - 1_000
		await runInDurableObject(stub, async (_instance, ctx) => {
			ctx.storage.sql.exec(
				`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by, created_at, ended_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				runId,
				state,
				JSON.stringify(lease(ecid, runId)),
				Date.now() + 60_000,
				Date.now() + 30_000,
				previousEndedAt,
				previousEndedAt,
			)
		})
		const dispatching = stub.dispatch({
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			position: 1,
		})
		const request = await next('run.request')
		await send('run.accept', { runId }, { re: request.seq })
		expect(await dispatching).toEqual({ outcome: 'committed' })
		await next('run.commit')
		const deadline = Date.now() - 1
		await runInDurableObject(stub, async (_instance, ctx) => {
			expect(
				ctx.storage.sql
					.exec<{ state: string; ended_at: number | null }>(
						'SELECT state, ended_at FROM runs WHERE run_id = ?',
						runId,
					)
					.one(),
			).toEqual({ state: 'committed', ended_at: null })

			// Simulate a stale timestamp persisted before the redispatch fix.
			ctx.storage.sql.exec(
				'UPDATE runs SET deadline = ?, ended_at = ? WHERE run_id = ?',
				deadline,
				previousEndedAt,
				runId,
			)
		})
		const body = '{"path":"kody.search"}'
		const method = 'POST'
		const pathAndQuery = '/v1/capability-proxy'
		const signature = await signEcpHttpRequest({
			ec: ecid,
			method,
			pathAndQuery,
			body,
			privateKey: key,
		})
		expect(
			await stub.authorizeRunCall({
				runId,
				signature,
				method,
				pathAndQuery,
				bodySha256: await sha256Base64Url(body),
			}),
		).toMatchObject({
			ok: false,
			code: 'lease_ended',
			normalCompletion: false,
			leaseRun: {
				outcome: 'committed',
				endedAt: null,
				deadline: new Date(deadline).toISOString(),
				msSinceEndedAt: null,
			},
		})
	},
)

test('a person cancels their own running run with user_cancelled, and only theirs', async () => {
	const ecid = 'ec_user_cancel'
	const { stub, next, send } = await connect(ecid, {
		capabilities: { features: ['cancel-timing'] },
	})
	const userId = 'user_requester'
	const pending: Array<Promise<unknown>> = []
	const startRecord = () =>
		beginRunRecord({
			env,
			userId: ownerIdFromStored(userId),
			context: {
				surface: 'execute',
				name: null,
				metadata: { executionContext: { id: ecid } },
				idempotencyKey: `key-${crypto.randomUUID()}`,
				startedBy: {
					userId,
					username: 'requester',
					client: 'cli',
					label: 'example-token',
				},
			},
			waitUntil: (promise) => {
				pending.push(promise)
			},
		})
	const handle = startRecord()
	const parent = startRecord()
	if (!parent) throw new Error('parent run record handle')
	const dispatching = stub.dispatch({
		request: runRequest('run_user_cancel'),
		lease: lease(ecid, 'run_user_cancel'),
		runRecord: handle,
		position: 1,
	})
	const request = await next('run.request')
	await send('run.accept', { runId: 'run_user_cancel' }, { re: request.seq })
	expect((await dispatching).outcome).toBe('committed')
	await next('run.commit')

	expect(
		await stub.cancelRunFor({
			runId: 'run_user_cancel',
			orgId: 'org_test',
			requesterUserId: 'user_someone_else',
		}),
	).toEqual({ status: 'not_found' })
	expect(
		await stub.cancelRunFor({
			runId: 'run_user_cancel',
			orgId: 'org_other',
		}),
	).toEqual({ status: 'not_found' })

	expect(
		await stub.cancelRunFor({
			runId: 'run_user_cancel',
			orgId: 'org_test',
			requesterUserId: userId,
		}),
	).toEqual({ status: 'cancelled', queued: false, requesterUserId: userId })
	const cancel = await next('run.cancel')
	expect(cancel.body).toMatchObject({
		runId: 'run_user_cancel',
		reason: 'user_cancelled',
	})
	expect(
		await stub.attachParentRunRecord({
			runId: 'run_user_cancel',
			parentRunRecord: parent,
		}),
	).toEqual({ attached: true })
	await send(
		'run.cancel.ack',
		{
			runId: 'run_user_cancel',
			timing: { daemonMs: 20, hopCount: 1 },
		},
		{ re: cancel.seq },
	)
	expect(
		await stub.cancelRunFor({ runId: 'run_user_cancel', orgId: 'org_test' }),
	).toEqual({ status: 'finished', state: 'cancelled' })
	await drainWaitUntil(pending)

	const row = (await stub.listHistory({})).rows.find(
		(entry) => entry.runId === 'run_user_cancel',
	)
	expect(row).toMatchObject({
		outcome: 'cancelled',
		cancelReason: 'user_cancelled',
		failureReason: 'user_cancelled',
		errorSummary: 'The run on build-box was cancelled (user_cancelled).',
	})
	if (!handle) throw new Error('run record handle')
	await expect
		.poll(
			async () =>
				(
					await getRunRecord({
						env,
						userId: ownerIdFromStored(userId),
						runId: handle.id,
					})
				)?.run,
		)
		.toMatchObject({
			status: 'error',
			errorMessage: 'The run on build-box was cancelled (user_cancelled).',
			metadata: { executionContext: { timing: { hopCount: 1 } } },
		})
	await expect
		.poll(
			async () =>
				(
					await getRunRecord({
						env,
						userId: ownerIdFromStored(userId),
						runId: parent.id,
					})
				)?.run,
		)
		.toMatchObject({
			status: 'error',
			metadata: { executionContext: { timing: { hopCount: 1 } } },
		})
})

test('cancelling a queued run drops it before it runs', async () => {
	const ecid = 'ec_user_cancel_queued'
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	await stub.issueConnectTicket({
		snapshot: snapshot(ecid),
		nonce: crypto.randomUUID(),
	})
	await stub.enqueue({
		request: runRequest('run_queued_cancel'),
		lease: lease(ecid, 'run_queued_cancel'),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	})
	expect(
		await stub.cancelRunFor({
			runId: 'run_queued_cancel',
			orgId: 'org_test',
			requesterUserId: 'user_someone_else',
		}),
	).toEqual({ status: 'not_found' })
	expect(await stub.listQueued()).toHaveLength(1)
	expect(
		await stub.cancelRunFor({
			runId: 'run_queued_cancel',
			orgId: 'org_test',
			requesterUserId: 'user_requester',
		}),
	).toEqual({
		status: 'cancelled',
		queued: true,
		requesterUserId: 'user_requester',
	})
	expect(await stub.listQueued()).toEqual([])
	expect(
		await stub.cancelRunFor({ runId: 'run_queued_cancel', orgId: 'org_test' }),
	).toEqual({ status: 'not_found' })
})

test('a queued run whose earlier attempt was refused can still be cancelled', async () => {
	const ecid = 'ec_user_cancel_retry'
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	await stub.issueConnectTicket({
		snapshot: snapshot(ecid),
		nonce: crypto.randomUUID(),
	})
	await stub.enqueue({
		request: runRequest('run_queued_retry'),
		lease: lease(ecid, 'run_queued_retry'),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	})
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec(
			`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by, created_at)
			 VALUES ('run_queued_retry', 'rejected', ?, ?, ?, ?)`,
			JSON.stringify(lease(ecid, 'run_queued_retry')),
			Date.now() + 60_000,
			Date.now(),
			Date.now(),
		)
	})
	expect(
		await stub.cancelRunFor({
			runId: 'run_queued_retry',
			orgId: 'org_test',
			requesterUserId: 'user_requester',
		}),
	).toEqual({
		status: 'cancelled',
		queued: true,
		requesterUserId: 'user_requester',
	})
	expect(await stub.listQueued()).toEqual([])
	expect(
		await stub.cancelRunFor({ runId: 'run_queued_retry', orgId: 'org_test' }),
	).toEqual({ status: 'finished', state: 'rejected' })
})

test('a queued offer rechecks ownership after waiting for a previous abort', async () => {
	const ecid = 'ec_queue_abort_recheck'
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	const runId = 'run_queued_abort_recheck'
	const entry = {
		request: runRequest(runId),
		lease: lease(ecid, runId),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	}
	await stub.enqueue(entry)
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql
		// Clearing a disconnected socket's pending abort yields before the
		// offer. Pause synchronously takes the queue row during that turn.
		sql.exec('INSERT INTO pending_aborts VALUES (?, ?)', runId, 'old-socket')
		const handoff = instance.dispatch({ ...entry, unattended: true })
		const paused = instance.setPaused({
			paused: {
				at: new Date().toISOString(),
				by: 'kent',
				reason: 'maintenance',
			},
			name: 'build-box',
		})
		expect(instance.listQueued()).toEqual([])
		await expect(handoff).resolves.toEqual({ outcome: 'aborted' })
		await paused
		expect(sql.exec('SELECT run_id FROM history').toArray()).toEqual([])
		expect(sql.exec('SELECT run_id FROM runs').toArray()).toEqual([])
		// Conversely a direct retry arriving during a failure must fail even
		// if the final write completes before the abort flush would resume.
		sql.exec('INSERT INTO pending_aborts VALUES (?, ?)', runId, 'old-socket')
		sql.exec(
			'INSERT INTO queued_failures (run_id, run_record_json, message, name, reason) VALUES (?, NULL, ?, ?, ?)',
			runId,
			'Original cancellation',
			'ExecutionContextRunCancelled',
			'user_cancelled',
		)
		const retry = instance.dispatch(entry)
		sql.exec('DELETE FROM queued_failures WHERE run_id = ?', runId)
		await expect(retry).rejects.toThrow('failure is being recorded')
		await instance.alarm()
		expect(sql.exec('SELECT run_id FROM pending_aborts').toArray()).toEqual([])
	})
})

test('a queued cancellation holds its run ID through record settlement', async () => {
	const ecid = 'ec_queue_cancel_duplicate'
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
	)
	const userId = ownerIdFromStored('user_requester')
	const runRecord = beginRunRecord({
		env,
		userId,
		context: { surface: 'execute', name: null },
	})
	if (!runRecord) throw new Error('Missing run record')
	const runId = runRecord.id
	const entry = {
		request: runRequest(runId),
		lease: lease(ecid, runId),
		runRecord,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	}
	await stub.enqueue(entry)
	await runInDurableObject(stub, async (instance, state) => {
		// A retry before cancellation is idempotent. Only the queue can offer it.
		await expect(instance.enqueue(entry)).resolves.toEqual({ queued: true })
		expect(instance.listQueued()).toHaveLength(1)
		await expect(instance.dispatch(entry)).rejects.toThrow('already queued')
		// Start both retries in the same turn, before cancel's first await resumes.
		const cancelling = instance.cancelRunFor({ runId, orgId: 'org_test' })
		expect(instance.listQueued()).toEqual([])
		const pending = () =>
			state.storage.sql
				.exec('SELECT run_id, reason FROM queued_failures')
				.toArray()
		expect(pending()).toEqual([{ run_id: runId, reason: 'user_cancelled' }])
		await Promise.all([
			expect(instance.enqueue(entry)).rejects.toThrow(
				'failure is being recorded',
			),
			expect(instance.dispatch(entry)).rejects.toThrow(
				'failure is being recorded',
			),
			expect(cancelling).resolves.toMatchObject({ status: 'cancelled' }),
		])
		expect(instance.listQueued()).toEqual([])
		expect(pending()).toEqual([])
		expect(
			state.storage.sql.exec('SELECT run_id FROM history').toArray(),
		).toEqual([])
	})
	expect((await getRunRecord({ env, userId, runId }))?.run).toMatchObject({
		status: 'error',
		errorName: 'ExecutionContextRunCancelled',
	})
})

test.each(['pause', 'alarm'])(
	'a reset with a pending parent failure and duplicate queue row preserves the original outcome on %s',
	async (retry) => {
		const ecid = 'ec_queue_collision_' + retry
		const stub = env.EXECUTION_CONTEXT_SESSION.get(
			env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
		)
		const userId = ownerIdFromStored('user_requester')
		const parent = beginRunRecord({
			env,
			userId,
			context: { surface: 'subscription', name: 'on-event' },
		})
		if (!parent) throw new Error('Missing parent run record')
		const runId = 'run_queued_collision'
		const entry = {
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			requires: [],
			position: 1,
			expiresAt: Date.now() + 60_000,
		}
		await stub.enqueue(entry)
		await runInDurableObject(stub, async (instance, state) => {
			// Recreate a reset after the child write and an old duplicate enqueue.
			// No in-memory settlement flag survives the reset.
			const sql = state.storage.sql
			sql.exec(
				'INSERT INTO queued_failures (run_id, run_record_json, message, name, reason) VALUES (?, NULL, ?, ?, ?)',
				runId,
				'Original queue timeout',
				'ExecutionContextQueueExpired',
				'queue_expired',
			)
			sql.exec(
				'INSERT INTO parent_run_records VALUES (?, ?)',
				runId,
				JSON.stringify(parent),
			)
			await expect(instance.enqueue(entry)).rejects.toThrow(
				'failure is being recorded',
			)
			await expect(instance.dispatch(entry)).rejects.toThrow(
				'failure is being recorded',
			)
			if (retry === 'pause') {
				await instance.setPaused({
					paused: {
						at: new Date().toISOString(),
						by: 'kent',
						reason: 'disk full',
					},
					name: 'build-box',
				})
			} else {
				await instance.alarm()
			}
			expect(instance.listQueued()).toEqual([])
			expect(sql.exec('SELECT run_id FROM queued_failures').toArray()).toEqual(
				[],
			)
			expect(
				sql.exec('SELECT run_id FROM parent_run_records').toArray(),
			).toEqual([])
		})
		expect(
			(await getRunRecord({ env, userId, runId: parent.id }))?.run,
		).toMatchObject({
			status: 'error',
			errorName: 'ExecutionContextQueueExpired',
			errorMessage: 'Original queue timeout',
		})
	},
)

test.each([true, false])(
	'a late parent keeps the queue failure time (offline probe: %s)',
	async (probe) => {
		const ecid = 'ec_offline_parent_' + probe
		const stub = env.EXECUTION_CONTEXT_SESSION.get(
			env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
		)
		const userId = ownerIdFromStored('user_requester')
		const parent = createRunRecordHandle({
			env,
			userId,
			context: { surface: 'job', jobId: 'job-paused' },
			startedAt: new Date(Date.now() - 60_000).toISOString(),
		})
		if (!parent) throw new Error('Expected a parent run record handle.')
		const runId = 'late-queue-parent-' + probe
		const entry = {
			request: runRequest(runId),
			lease: lease(ecid, runId),
			runRecord: null,
			requires: [],
			position: 1,
			expiresAt: Date.now() + 60_000,
		}
		if (probe)
			await expect(stub.dispatch(entry)).resolves.toMatchObject({
				outcome: 'offline',
			})
		await stub.enqueue(entry)
		await runInDurableObject(stub, async (instance, state) => {
			const sql = state.storage.sql
			const pausing = instance.setPaused({
				paused: {
					at: new Date().toISOString(),
					by: 'kent',
					reason: 'disk full',
				},
				name: 'build-box',
			})
			const end = sql
				.exec<{ ended_at: number }>(
					'SELECT ended_at FROM queued_failures WHERE run_id = ?',
					runId,
				)
				.one().ended_at
			const finishedAt = new Date(end).toISOString()
			await pausing
			expect(sql.exec('SELECT run_id FROM queued_failures').toArray()).toEqual(
				[],
			)
			const runtime = instance as unknown as { env: Env }
			const original = runtime.env
			const updates: Array<unknown> = []
			try {
				runtime.env = {
					...original,
					JOBS: {
						async recordDeferredJobTerminalStatus(input: unknown) {
							updates.push(input)
							return true
						},
					} as unknown as Env['JOBS'],
				}
				expect(
					await instance.attachParentRunRecord({
						runId,
						parentRunRecord: parent,
					}),
				).toEqual({ attached: true })
				// A lost reply must not restart delivery for the same parent.
				expect(
					await instance.attachParentRunRecord({
						runId,
						parentRunRecord: parent,
					}),
				).toEqual({ attached: true })
			} finally {
				runtime.env = original
			}
			expect(updates).toEqual([
				expect.objectContaining({
					lastRunAt: finishedAt,
					lastRunStatus: 'error',
				}),
			])
			expect(
				(await getRunRecord({ env, userId, runId: parent.id }))?.run,
			).toMatchObject({
				status: 'error',
				errorName: 'ExecutionContextUnavailable',
				errorMessage: expect.stringContaining('build-box was paused'),
				finishedAt,
			})
			await expect(instance.enqueue(entry)).rejects.toThrow('has ended')
			await instance.purgeRequester({ userId: entry.lease.requester.userId })
			expect(sql.exec('SELECT run_id FROM queued_outcomes').toArray()).toEqual(
				[],
			)
		})
	},
	60_000,
)

test.each(['retry alarm', 'late attachment'])(
	'a %s during a queued failure write leaves a durable wake for remaining work',
	async (overlap) => {
		const stub = env.EXECUTION_CONTEXT_SESSION.get(
			env.EXECUTION_CONTEXT_SESSION.idFromName('ec_queued_wake_' + overlap),
		)
		const userId = ownerIdFromStored('user_requester')
		const parent = (jobId: string) => {
			const handle = createRunRecordHandle({
				env,
				userId,
				context: { surface: 'job', jobId },
			})
			if (!handle) throw new Error('Missing parent run record')
			return handle
		}
		const first = parent('job-first')
		const target = overlap === 'retry alarm' ? first : parent('job-late')
		if (overlap === 'retry alarm') consoleWarn.mockImplementation(() => {})
		const runId = 'queued_failure_overlap'
		await runInDurableObject(stub, async (instance, state) => {
			const sql = state.storage.sql
			const endedAt = Date.now()
			sql.exec(
				'INSERT INTO queued_failures (run_id, message, name, reason, ended_at) VALUES (?, ?, ?, ?, ?)',
				runId,
				'Queue expired',
				'ExecutionContextQueueExpired',
				'queue_expired',
				endedAt,
			)
			const runtime = instance as unknown as { env: Env }
			const original = runtime.env
			const updates: Array<unknown> = []
			try {
				runtime.env = {
					...original,
					JOBS: {
						async recordDeferredJobTerminalStatus(input: unknown) {
							updates.push(input)
							if (updates.length === 1) {
								// The original wake is consumed while the job write
								// is awaiting its response. No other work is due.
								await state.storage.deleteAlarm()
								if (overlap === 'retry alarm') {
									await instance.alarm()
									throw new Error('Temporary job write failure')
								}
								await instance.attachParentRunRecord({
									runId,
									parentRunRecord: target,
								})
							}
							return true
						},
					} as unknown as Env['JOBS'],
				}
				await instance.attachParentRunRecord({ runId, parentRunRecord: first })
				expect(updates).toHaveLength(1)
				if (overlap === 'retry alarm') {
					expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(
						'execution-context-parent-job-status-update-failed',
						expect.objectContaining({
							jobId: 'job-first',
							runId,
							error: 'Temporary job write failure',
						}),
					)
				}
				expect(
					sql.exec('SELECT run_id FROM queued_failures').toArray(),
				).toEqual([{ run_id: runId }])
				expect(await state.storage.getAlarm()).not.toBeNull()
				await instance.alarm()
				expect(updates).toHaveLength(2)
				expect(updates[1]).toMatchObject({
					jobId: target.context.jobId,
					lastRunAt: new Date(endedAt).toISOString(),
					lastRunStatus: 'error',
				})
				expect(
					sql.exec('SELECT run_id FROM queued_failures').toArray(),
				).toEqual([])
				expect(
					sql.exec('SELECT run_id FROM parent_run_records').toArray(),
				).toEqual([])
			} finally {
				runtime.env = original
			}
		})
	},
)

test('a parent attaching after a reset gets the staged error even without a queue row', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_pause_late_parent'),
	)
	const userId = ownerIdFromStored('user_requester')
	const parent = beginRunRecord({
		env,
		userId,
		context: { surface: 'subscription', name: 'on-event' },
	})
	if (!parent) throw new Error('Missing parent run record')
	const runId = 'paused_before_attachment'
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql
		sql.exec(
			'INSERT INTO queued_failures (run_id, run_record_json, message, name, reason) VALUES (?, NULL, ?, ?, ?)',
			runId,
			'build-box was paused for maintenance',
			'ExecutionContextUnavailable',
			'paused',
		)
		await expect(
			instance.attachParentRunRecord({ runId, parentRunRecord: parent }),
		).resolves.toEqual({ attached: true })
		expect(sql.exec('SELECT run_id FROM queued_failures').toArray()).toEqual([])
		expect(sql.exec('SELECT run_id FROM parent_run_records').toArray()).toEqual(
			[],
		)
	})
	expect(
		(await getRunRecord({ env, userId, runId: parent.id }))?.run,
	).toMatchObject({
		status: 'error',
		errorName: 'ExecutionContextUnavailable',
		errorMessage: 'build-box was paused for maintenance',
	})
})

test('a failed child readback leaves only that failure pending and the next alarm can retry', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_queue_retry_read'),
	)
	const userId = ownerIdFromStored('user_requester')
	const child = createRunRecordHandle({
		env,
		userId,
		context: { surface: 'execute', name: null },
	})
	if (!child) throw new Error('Missing child run record')
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql
		for (const [id, handle] of [
			['a', JSON.stringify(child)],
			['b', null],
		] as const) {
			sql.exec(
				'INSERT INTO queued_failures (run_id, run_record_json, message, name, reason) VALUES (?, ?, ?, ?, ?)',
				id,
				handle,
				'Queue expired',
				'ExecutionContextQueueExpired',
				'queue_expired',
			)
		}
		const runtime = instance as unknown as { env: Env }
		const original = runtime.env
		let readAttempts = 0
		try {
			runtime.env = {
				...original,
				RUN_LOG: {
					idFromName: () => 'test',
					get: () => ({
						finishRun: async () => ({ wrote: false }),
						getRun: async () => {
							readAttempts++
							throw new Error('read unavailable')
						},
					}),
				} as unknown as Env['RUN_LOG'],
			}
			await instance.alarm()
		} finally {
			runtime.env = original
		}
		expect(readAttempts).toBe(1)
		expect(sql.exec('SELECT run_id FROM queued_failures').toArray()).toEqual([
			{ run_id: 'a' },
		])
		expect(await state.storage.getAlarm()).not.toBeNull()
		await instance.alarm()
		expect(sql.exec('SELECT run_id FROM queued_failures').toArray()).toEqual([])
	})
	expect(
		(await getRunRecord({ env, userId, runId: child.id }))?.run.status,
	).toBe('error')
})

test.each(['scheduled', 'manual'])(
	'pause saves each %s job outcome before writing and survives reset',
	async (kind) => {
		const ecid = 'ec_pause_reset_' + kind
		const stub = env.EXECUTION_CONTEXT_SESSION.get(
			env.EXECUTION_CONTEXT_SESSION.idFromName(ecid),
		)
		const userId = ownerIdFromStored('user_requester')
		const record = () => {
			const handle = beginRunRecord({
				env,
				userId,
				context: { surface: 'execute', name: null },
			})
			if (!handle) throw new Error('Missing run record')
			return handle
		}
		for (const runId of ['first', 'second']) {
			await stub.enqueue({
				request: runRequest(runId),
				lease: lease(ecid, runId),
				runRecord: record(),
				requires: [],
				position: 1,
				expiresAt: Date.now() + 60_000,
			})
		}
		const recovered = record()
		const parent = record()
		if (kind === 'scheduled')
			parent.context.idempotencyKey =
				'scheduled-job:job-retry:2026-08-21T10:00:00.000Z'
		const endedAt = Date.now() - 20_000
		parent.startedAt = recovered.startedAt = new Date(
			endedAt - 1_000,
		).toISOString()
		await runInDurableObject(stub, async (instance, state) => {
			const sql = state.storage.sql
			const pending = () =>
				sql.exec('SELECT run_id FROM queued_failures ORDER BY run_id').toArray()
			const paused = instance.setPaused({
				paused: {
					at: new Date().toISOString(),
					by: 'kent',
					reason: 'disk full',
				},
				name: 'build-box',
			})
			expect(pending()).toEqual([{ run_id: 'first' }, { run_id: 'second' }])
			expect(instance.listQueued()).toEqual([])
			const failure = sql
				.exec<{ message: string; name: string; reason: string }>(
					"SELECT message, name, reason FROM queued_failures WHERE run_id = 'second'",
				)
				.one()
			expect(
				sql
					.exec('SELECT ended_at FROM queued_failures ORDER BY run_id')
					.toArray(),
			).toEqual([
				{ ended_at: expect.any(Number) },
				{ ended_at: expect.any(Number) },
			])
			await paused
			expect(pending()).toEqual([])
			await instance.setPaused({ paused: null, name: 'build-box' })
			// Recreate the durable state at the interruption with fresh handles.
			sql.exec(
				'INSERT INTO queued_failures (run_id, run_record_json, message, name, reason, ended_at) VALUES (?, ?, ?, ?, ?, ?)',
				recovered.id,
				JSON.stringify(recovered),
				failure.message,
				failure.name,
				failure.reason,
				endedAt,
			)
			sql.exec(
				'INSERT INTO parent_run_records VALUES (?, ?)',
				recovered.id,
				JSON.stringify(parent),
			)
			await instance.alarm()
			expect(pending()).toEqual([])
			// The first write happens late. A second reset after the parent write
			// also cannot change the recorded terminal time, even without a key.
			const recorded = (await getRunRecord({ env, userId, runId: parent.id }))
				?.run
			expect(recorded?.finishedAt).toBe(new Date(endedAt).toISOString())
			parent.context.jobId = 'job-retry'
			sql.exec(
				'INSERT INTO queued_failures (run_id, run_record_json, message, name, reason) VALUES (?, NULL, ?, ?, ?)',
				recovered.id,
				failure.message,
				failure.name,
				failure.reason,
			)
			sql.exec(
				'INSERT INTO parent_run_records VALUES (?, ?)',
				recovered.id,
				JSON.stringify(parent),
			)
			const runtime = instance as unknown as { env: Env }
			const original = runtime.env
			const updates: Array<unknown> = []
			try {
				runtime.env = {
					...original,
					JOBS: {
						async recordDeferredJobTerminalStatus(update: unknown) {
							updates.push(update)
							return true
						},
					} as unknown as Env['JOBS'],
				}
				await instance.alarm()
			} finally {
				runtime.env = original
			}
			expect(updates).toEqual([
				expect.objectContaining({
					jobId: 'job-retry',
					lastRunAt: recorded?.finishedAt,
					lastRunStatus: 'error',
				}),
			])
			expect(pending()).toEqual([])
		})
		for (const handle of [recovered, parent]) {
			expect(
				(await getRunRecord({ env, userId, runId: handle.id }))?.run,
			).toMatchObject({
				status: 'error',
				finishedAt: new Date(endedAt).toISOString(),
				errorName: 'ExecutionContextUnavailable',
				errorMessage: expect.stringContaining('build-box was paused'),
			})
		}
	},
	60_000,
)

test('pausing fails queued runs, tells the connected daemon, and a reconnect welcome carries the pause', async () => {
	const ecid = 'ec_pause'
	const { stub, next } = await connect(ecid)
	await stub.enqueue({
		request: runRequest('run_queued_paused'),
		lease: lease(ecid, 'run_queued_paused'),
		runRecord: null,
		requires: [],
		position: 1,
		expiresAt: Date.now() + 60_000,
	})
	const pause = {
		at: '2026-11-05T00:00:00.000Z',
		by: 'kent',
		reason: 'disk full',
	}
	await stub.setPaused({ paused: pause, name: 'build-box' })
	expect(await stub.listQueued()).toEqual([])
	expect((await next('state.update')).body).toEqual({ paused: pause })
	// Still connected: a paused daemon stays online for resume, status and update.
	expect(await stub.getStatus()).toMatchObject({ online: true })

	const reconnected = await connect(ecid)
	expect(reconnected.welcome.body).toMatchObject({ paused: pause })
	await stub.setPaused({ paused: null, name: 'build-box' })
	expect((await reconnected.next('state.update')).body).toEqual({
		paused: null,
	})
})

test('control requests round-trip over the signed socket, and fail fast when they cannot', async () => {
	const offline = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_control_offline'),
	)
	await offline.issueConnectTicket({
		snapshot: snapshot('ec_control_offline'),
		nonce: crypto.randomUUID(),
	})
	expect(await offline.control({ op: 'status' })).toEqual({
		ok: false,
		code: 'context_offline',
	})

	const old = await connect('ec_control_old')
	expect(await old.stub.control({ op: 'status' })).toEqual({
		ok: false,
		code: 'daemon_outdated',
	})

	const { stub, next, send } = await connect('ec_control', {
		capabilities: { features: ['daemon-control'] },
	})
	const status = stub.control({ op: 'logs', args: { lines: 2 } })
	const request = await next('control.request')
	expect(request.body).toMatchObject({ op: 'logs', args: { lines: 2 } })
	await send(
		'control.result',
		{ id: request.body.id, ok: true, data: { lines: ['a', 'b'] } },
		{ re: request.seq },
	)
	expect(await status).toEqual({ ok: true, data: { lines: ['a', 'b'] } })

	const restart = stub.control({ op: 'restart' })
	const restartRequest = await next('control.request')
	await send('control.result', {
		id: restartRequest.body.id,
		ok: false,
		code: 'not_service_managed',
		message: 'This daemon runs in a terminal.',
	})
	expect(await restart).toEqual({
		ok: false,
		code: 'not_service_managed',
		message: 'This daemon runs in a terminal.',
	})

	expect(await stub.control({ op: 'status', timeoutMs: 1_000 })).toEqual({
		ok: false,
		code: 'daemon_timeout',
	})
})

test('shell commands are listed newest first for one org, without named commands', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_shell_use'),
	)
	const started = (orgId: string, detail: Record<string, unknown>) =>
		stub.recordAudit({ event: 'command_started', orgId, detail })
	await started('org_a', { command: 'ls' })
	await started('org_a', { command: 'kdocker', capability: 'kdocker' })
	await started('org_b', { command: 'whoami' })
	await started('org_a', { command: 'docker ps', entryPackageIds: ['pkg_1'] })
	await stub.recordAudit({ event: 'command_finished', orgId: 'org_a' })

	const all = await stub.listShellCommands({ orgId: 'org_a', limit: 10 })
	expect(all.more).toBe(false)
	expect(all.rows.map((row) => JSON.parse(row.detailJson).command)).toEqual([
		'docker ps',
		'ls',
	])
	const first = await stub.listShellCommands({ orgId: 'org_a', limit: 1 })
	expect(first.rows).toHaveLength(1)
	expect(first.more).toBe(true)
})

test('session DO creates indexes for hot alarm, nonce, ticket, and pruning queries', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_indexes'),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		const indexes = state.storage.sql
			.exec<{ name: string }>(
				`SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'`,
			)
			.toArray()
			.map((row) => row.name)
		expect(indexes).toEqual(
			expect.arrayContaining([
				'history_dispatched',
				'runs_state_deadline',
				'runs_created_at',
				'nonces_expires_at',
				'tickets_expires_at',
				'audit_at',
				'queued_expires_at',
			]),
		)

		const planQueries = [
			`SELECT COUNT(*) FROM runs WHERE state IN ('dispatched', 'committed')`,
			`SELECT run_id FROM runs WHERE state = 'committed' AND deadline <= 1000`,
			`SELECT MIN(deadline) FROM runs WHERE state = 'committed'`,
			`DELETE FROM runs WHERE created_at < 1000 AND state NOT IN ('dispatched', 'committed')`,
			`DELETE FROM nonces WHERE expires_at <= 1000`,
			`DELETE FROM tickets WHERE expires_at <= 1000`,
			`DELETE FROM audit WHERE at < 1000`,
			`DELETE FROM queued WHERE expires_at <= 1000`,
		]
		for (const query of planQueries) {
			const plan = state.storage.sql
				.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`)
				.toArray()
				.map((row) => row.detail)
				.join(' | ')
			expect(plan).toContain('USING')
			expect(plan).not.toMatch(/\bSCAN\b/)
		}
	})
})

test('a stale capability record cannot send a sandboxed run to an older live daemon', async () => {
	const ecid = 'ec_sandbox_old'
	const { stub, ws } = await connect(ecid)
	expect(
		await stub.dispatch({
			request: { ...runRequest('old'), sandboxHostCommands: true },
			lease: lease(ecid, 'old'),
			runRecord: null,
			position: 1,
		}),
	).toEqual({ outcome: 'rejected', code: 'sandbox_daemon_outdated' })
	ws.close()
})
