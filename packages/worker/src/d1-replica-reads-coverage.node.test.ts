import { expect, test } from 'vitest'
import {
	allowReplicaReads,
	beginD1ReplicaReads,
	d1FreshReadSetCookie,
	installD1ReplicaReads,
	refreshD1ReplicaReadRollout,
	renderWithReplicaReads,
	settleReplicaReadResponse,
	writeD1OnViewIfChanged,
	type D1ReplicaRequestClass,
} from '#worker/d1-replica-reads.ts'
import { refreshPackageMergeRequestHead } from '#worker/package-capabilities/merge-requests-repo.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { fakeReplicatedD1 } from '#worker/test-support/replicated-d1.ts'

async function setup() {
	const d1 = fakeReplicatedD1({ enabled: 1, rollout_percent: null })
	const env = { APP_DB: d1.db } as Env
	installD1ReplicaReads(env)
	await refreshD1ReplicaReadRollout(env)
	d1.served.length = 0
	return { ...d1, env }
}

type Call = {
	requestClass: D1ReplicaRequestClass
	readOnly: boolean
	body?: string
	/** Sets no `content-length`, like a streamed upload. */
	streamed?: boolean
	work: (attempt: Request) => Promise<Response>
}

/** One POST through the same lifecycle the HTTP boundaries run. */
async function post(env: Env, call: Call) {
	const body = call.body ?? '{"id":1}'
	const request = new Request('https://kody.codes/mcp', {
		method: 'POST',
		body,
		headers: call.streamed
			? {}
			: { 'content-length': String(new TextEncoder().encode(body).length) },
	})
	return runWithRequestContext(request, async () => {
		beginD1ReplicaReads(request, env, call.requestClass)
		const response = await renderWithReplicaReads(request, async (attempt) => {
			if (call.readOnly) allowReplicaReads(attempt)
			return settleReplicaReadResponse(await call.work(attempt))
		})
		return {
			text: await response.text(),
			// `/mcp` has no browser cookie to bookmark.
			setCookie:
				call.requestClass === 'mcp'
					? undefined
					: await d1FreshReadSetCookie(request, env),
		}
	})
}

async function readRole(env: Env) {
	const row = await env.APP_DB.prepare('SELECT role').first<{
		member: boolean
	}>()
	return String(row?.member)
}

/** Drops the `SELECT 1` that reads a bookmark for the `kody_d1` cookie. */
const reads = (served: Array<string>) =>
	served.filter((entry) => !entry.endsWith(':SELECT 1'))

const readOnlyTool = (env: Env) => async () => new Response(await readRole(env))

test.each([
	{ branchHead: 'stored-head', statements: ['replica:SELECT role'] },
	{
		branchHead: 'moved-head',
		statements: [
			'replica:SELECT role',
			'primary:SELECT role',
			expect.stringMatching(/^primary:UPDATE package_merge_requests/),
		],
	},
])(
	'a GET syncs the merge-request head on primary only when it moves ($branchHead)',
	async ({ branchHead, statements }) => {
		const { env, served } = await setup()
		consoleWarn.mockImplementation(() => {})
		const request = new Request('https://kody.codes/_serverFn/sync')
		const response = await runWithRequestContext(request, async () => {
			beginD1ReplicaReads(request, env, 'server-function')
			allowReplicaReads(request)
			return renderWithReplicaReads(request, async () => {
				await readRole(env)
				await writeD1OnViewIfChanged('stored-head', branchHead, (headCommit) =>
					refreshPackageMergeRequestHead(env.APP_DB, {
						id: 'request',
						packageId: 'package',
						ownerUserId: 'owner',
						headCommit,
					}),
				)
				return new Response('ok')
			})
		})
		expect(response.status).toBe(200)
		expect(served).toEqual(statements)
		expect(consoleWarn).toHaveBeenCalledTimes(
			branchHead === 'stored-head' ? 0 : 1,
		)
	},
)

test('a read-only POST server function reads a replica and sets no bookmark', async () => {
	const { env, served, sessions } = await setup()
	const result = await post(env, {
		requestClass: 'server-function',
		readOnly: true,
		work: readOnlyTool(env),
	})
	expect(result).toEqual({ text: 'true', setCookie: undefined })
	expect(sessions).toEqual(['first-unconstrained'])
	expect(served).toEqual(['replica:SELECT role'])
})

test('a POST server function that does not opt in, or streams its body, reads the primary', async () => {
	const { env, served, sessions } = await setup()
	await post(env, {
		requestClass: 'server-function',
		readOnly: false,
		work: readOnlyTool(env),
	})
	await post(env, {
		requestClass: 'server-function',
		readOnly: true,
		streamed: true,
		work: readOnlyTool(env),
	})
	// Their only session is the `kody_d1` bookmark a POST may need.
	expect(sessions).not.toContain('first-unconstrained')
	expect(reads(served)).toEqual(['primary:SELECT role', 'primary:SELECT role'])
})

test('a POST that writes after a replica read reruns on the primary with its body, writing once', async () => {
	const { env, served } = await setup()
	consoleWarn.mockImplementation(() => {})
	const bodies: Array<string> = []
	const result = await post(env, {
		requestClass: 'server-function',
		readOnly: true,
		body: '{"revoke":true}',
		work: async (attempt) => {
			bodies.push(await attempt.text())
			// The stale replica still grants; the write must not follow it.
			if ((await readRole(env)) === 'true')
				await env.APP_DB.prepare('UPDATE revoke').run()
			return new Response(await readRole(env))
		},
	})
	expect(bodies).toEqual(['{"revoke":true}', '{"revoke":true}'])
	expect(reads(served)).toEqual([
		'replica:SELECT role',
		'primary:SELECT role',
		'primary:UPDATE revoke',
		'primary:SELECT role',
	])
	expect(result.text).toBe('false')
	expect(result.setCookie).toMatch(/^kody_d1=/)
	expect(consoleWarn).toHaveBeenCalledWith(
		'D1 replica read retried on the primary: POST /mcp wrote (UPDATE revoke)',
	)
})

test('a failed replica read reruns a read-only POST on the primary', async () => {
	const { env, served, failReplicaReads, replicate } = await setup()
	consoleWarn.mockImplementation(() => {})
	replicate()
	failReplicaReads()
	const bodies: Array<string> = []
	const result = await post(env, {
		requestClass: 'mcp',
		readOnly: true,
		work: async (attempt) => {
			bodies.push(await attempt.text())
			await readRole(env)
			return new Response(await readRole(env))
		},
	})
	expect(result.text).toBe('true')
	expect(bodies).toEqual(['{"id":1}', '{"id":1}'])
	expect(served.at(-1)).toBe('primary:SELECT role')
})

test('a read-only MCP call starts on the primary, then reads a caught-up replica', async () => {
	const { env, served, sessions, replicate } = await setup()
	replicate()
	const result = await post(env, {
		requestClass: 'mcp',
		readOnly: true,
		work: async () =>
			new Response(`${await readRole(env)} ${await readRole(env)}`),
	})
	expect(result).toEqual({ text: 'true true', setCookie: undefined })
	expect(sessions).toEqual(['first-primary'])
	expect(served).toEqual(['primary-session:SELECT role', 'replica:SELECT role'])
})

test('an MCP write tool reads and writes the primary', async () => {
	const { env, served, sessions } = await setup()
	const result = await post(env, {
		requestClass: 'mcp',
		readOnly: false,
		work: async () => {
			await env.APP_DB.prepare('UPDATE revoke').run()
			return new Response(await readRole(env))
		},
	})
	expect(result.text).toBe('false')
	expect(sessions).toEqual([])
	expect(served).toEqual(['primary:UPDATE revoke', 'primary:SELECT role'])
})

test('a read-only MCP call right after a write sees it without a cookie', async () => {
	const { env, served } = await setup()
	await post(env, {
		requestClass: 'mcp',
		readOnly: false,
		work: async () => {
			await env.APP_DB.prepare('UPDATE revoke').run()
			return new Response('ok')
		},
	})
	served.length = 0
	// The replica has not caught up, so the session's first read goes to the
	// primary and every later read waits for that bookmark.
	const result = await post(env, {
		requestClass: 'mcp',
		readOnly: true,
		work: async () =>
			new Response(`${await readRole(env)} ${await readRole(env)}`),
	})
	expect(result.text).toBe('false false')
	expect(served).toEqual([
		'primary-session:SELECT role',
		'primary-session:SELECT role',
	])
})

test('an MCP reply that reads while its body streams can still rerun on the primary', async () => {
	const { env, served } = await setup()
	consoleWarn.mockImplementation(() => {})
	let runs = 0
	const result = await post(env, {
		requestClass: 'mcp',
		readOnly: true,
		work: async () => {
			runs++
			const encoder = new TextEncoder()
			return new Response(
				new ReadableStream({
					async start(controller) {
						await readRole(env)
						if (runs === 1) await env.APP_DB.prepare('UPDATE revoke').run()
						controller.enqueue(encoder.encode(String(runs)))
						controller.close()
					},
				}),
			)
		},
	})
	expect(runs).toBe(2)
	expect(result.text).toBe('2')
	expect(served).toEqual(['primary-session:SELECT role', 'primary:SELECT role'])
})
