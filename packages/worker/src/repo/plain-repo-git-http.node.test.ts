import { once } from 'node:events'
import { createServer } from 'node:http'
import { text } from 'node:stream/consumers'
import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { repoPushQueueUpstreamHeader } from '@kody-internal/shared/repo-push-queue-protocol.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { expect, test, vi } from 'vitest'
import { encodeGitPktLine } from './git-pkt-line.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import {
	walletGuardPlanLimits,
	walletGuardWindowMs,
} from '#universal/wallet-guards.ts'

const getEntitySourceById = vi.fn()
const resolveExistingArtifactSourceRepo = vi.fn()

function fakeAnalyticsDataset() {
	const points: Array<AnalyticsEngineDataPoint> = []
	return {
		points,
		binding: {
			writeDataPoint: (point?: AnalyticsEngineDataPoint) => {
				if (point) points.push(point)
			},
		} as AnalyticsEngineDataset,
	}
}

/** Push queue stand-in that sends each handed-off push straight upstream. */
const passThroughPushQueue = {
	fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
		const handed = new Request(input, init)
		return fetch(handed.headers.get(repoPushQueueUpstreamHeader)!, {
			method: 'POST',
			headers: {
				Authorization: handed.headers.get('Authorization')!,
				'Content-Type': 'application/x-git-receive-pack-request',
			},
			body: await handed.arrayBuffer(),
		})
	},
} as Fetcher

function testEnv() {
	return {
		APP_DB: createD1FromSqlite(new DatabaseSync(':memory:')),
		USAGE_EVENTS: fakeAnalyticsDataset().binding,
		REPO_PUSH_QUEUE: passThroughPushQueue,
	} as unknown as Env
}

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		getEntitySourceById(...args),
}))

vi.mock('#worker/repo/artifacts.ts', () => ({
	buildAuthenticatedArtifactsRemote: ({
		remote,
		token,
	}: {
		remote: string
		token: string
	}) => {
		const url = new URL(remote)
		url.username = 'x'
		url.password = token.split('?expires=')[0] ?? token
		return url.toString()
	},
	parseArtifactTokenSecret: (token: string) =>
		token.split('?expires=')[0] ?? token,
	resolveExistingArtifactSourceRepo: (...args: Array<unknown>) =>
		resolveExistingArtifactSourceRepo(...args),
}))

const {
	extractArtifactsTokenFromRequest,
	handlePlainRepoGitHttpRequest,
	parsePlainRepoGitHttpPath,
	plainRepoGitAuthFailureIpRateLimit,
	plainRepoGitAuthFailureSourceRateLimit,
} = await import('./plain-repo-git-http.ts')
const {
	artifactsGitReceivePackBusyCode,
	isArtifactsGitReceivePackBusyResponse,
	readCappedResponseText,
	repositoryBusyRetryResponse,
} = await import('@kody-internal/shared/artifacts-receive-pack-wait.ts')

const sourceId = '11111111-1111-4111-8111-111111111111'
const artifactToken = 'art_plain_token_secret'

function resetMocks() {
	getEntitySourceById.mockReset()
	resolveExistingArtifactSourceRepo.mockReset()
}

const artifactsRemote = 'https://artifacts.example.invalid/repo.git'

function seedPlainRepo(remote = artifactsRemote) {
	getEntitySourceById.mockResolvedValue({
		id: sourceId,
		user_id: ownerIdFromStored('owner-1'),
		entity_kind: 'repo',
		entity_id: 'user-repo-1',
		repo_id: 'plain-notes',
		published_commit: null,
		indexed_commit: null,
		manifest_path: 'package.json',
		source_root: '.',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z',
	})
	resolveExistingArtifactSourceRepo.mockResolvedValue({
		info: async () => ({
			id: 'plain-notes',
			name: 'plain-notes',
			description: null,
			defaultBranch: 'main',
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
			lastPushAt: null,
			source: null,
			readOnly: false,
			remote,
		}),
		createToken: async () => {
			throw new Error('proxy must not mint tokens')
		},
	})
}

// Use a real loopback connection for streaming uploads. Record every request
// before responding so an unexpected method, path or extra call is visible.
async function servePlainRepo(
	endpoint: 'git-upload-pack' | 'git-receive-pack' | 'info/refs',
	result: string,
	status = 200,
) {
	const calls: Array<{
		authorization?: string
		encoding?: string
		body: string
	}> = []
	const server = createServer(async (req, res) => {
		const { authorization, 'content-encoding': encoding } = req.headers
		calls.push({ authorization, encoding, body: await text(req) })
		const info = endpoint === 'info/refs'
		if (
			req.method !== (info ? 'GET' : 'POST') ||
			req.url?.split('?')[0] !== '/repo.git/' + endpoint
		) {
			res.writeHead(404).end()
		} else if (info && authorization?.includes('forged')) {
			res.writeHead(401).end('Unauthorized')
		} else {
			res
				.writeHead(
					status,
					info
						? {}
						: { 'Content-Type': 'application/x-' + endpoint + '-result' },
				)
				.end(result)
		}
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	const address = server.address()
	if (!address || typeof address === 'string') {
		server.close()
		throw new Error('Missing loopback test port')
	}
	const remote = `http://127.0.0.1:${address.port}/repo.git`
	seedPlainRepo(remote)
	return {
		calls,
		[Symbol.asyncDispose]: async () => {
			server.closeAllConnections()
			await server[Symbol.asyncDispose]()
		},
	}
}

test('parsePlainRepoGitHttpPath matches UUID remotes and rejects junk', () => {
	expect(parsePlainRepoGitHttpPath(`/git/sources/${sourceId}.git`)).toEqual({
		kind: 'repo-root',
		sourceId,
	})
	expect(
		parsePlainRepoGitHttpPath(`/git/sources/${sourceId}.git/info/refs`),
	).toEqual({ kind: 'info-refs', sourceId })
	expect(
		parsePlainRepoGitHttpPath(`/git/sources/${sourceId}.git/git-receive-pack`),
	).toEqual({ kind: 'receive-pack', sourceId })
	expect(
		parsePlainRepoGitHttpPath(`/git/sources/${sourceId}.git/git-upload-pack`),
	).toEqual({ kind: 'upload-pack', sourceId })
	expect(parsePlainRepoGitHttpPath('/git/sources/not-a-uuid.git')).toBeNull()
	expect(parsePlainRepoGitHttpPath('/@user/pkg.git')).toBeNull()
})

test('busy detector never rewrites success and matches the Artifacts code', () => {
	expect(
		isArtifactsGitReceivePackBusyResponse({
			status: 200,
			bodyText: artifactsGitReceivePackBusyCode,
		}),
	).toBe(false)
	expect(
		isArtifactsGitReceivePackBusyResponse({
			status: 500,
			bodyText: `remote: ${artifactsGitReceivePackBusyCode}\n`,
		}),
	).toBe(true)
	expect(
		isArtifactsGitReceivePackBusyResponse({
			status: 500,
			bodyText: 'something else',
		}),
	).toBe(false)
})

test('readCappedResponseText detects busy marker in a truncated error body', async () => {
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(
				new TextEncoder().encode(
					`remote: ${artifactsGitReceivePackBusyCode}\n`,
				),
			)
			queueMicrotask(() => controller.error(new Error('upstream truncated')))
		},
	})
	const response = new Response(body, { status: 500 })
	const text = await readCappedResponseText(response)
	expect(
		isArtifactsGitReceivePackBusyResponse({ status: 500, bodyText: text }),
	).toBe(true)
	const retry = repositoryBusyRetryResponse()
	expect(retry.status).toBe(503)
	expect(retry.headers.get('Retry-After')).toBe('5')
})

test('extractArtifactsTokenFromRequest accepts Bearer and Basic', () => {
	expect(
		extractArtifactsTokenFromRequest(
			new Request('https://kody.codes/', {
				headers: { Authorization: `Bearer ${artifactToken}?expires=1` },
			}),
		),
	).toBe(artifactToken)
	expect(
		extractArtifactsTokenFromRequest(
			new Request('https://kody.codes/', {
				headers: {
					Authorization: `Basic ${btoa(`x:${artifactToken}`)}`,
				},
			}),
		),
	).toBe(artifactToken)
	expect(
		extractArtifactsTokenFromRequest(new Request('https://kody.codes/')),
	).toBeNull()
})

test('proxy streams successful receive-pack unchanged', async () => {
	resetMocks()
	const packResult = '000eunpack ok\n0000'
	await using upstream = await servePlainRepo('git-receive-pack', packResult)
	const response = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-receive-pack`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${artifactToken}`,
					'Content-Type': 'application/x-git-receive-pack-request',
				},
				body: 'PACK-OK',
			},
		),
		testEnv(),
	)
	expect(response).not.toBeNull()
	expect(response!.status).toBe(200)
	expect(upstream.calls).toEqual([
		{
			authorization: `Bearer ${artifactToken}`,
			encoding: undefined,
			body: 'PACK-OK',
		},
	])
	expect(await response!.text()).toBe(packResult)
	expect(response!.headers.get('Content-Type')).toBe(
		'application/x-git-receive-pack-result',
	)
})

test('plain repo depth discovery stops at the framed flush, even across chunks', async () => {
	resetMocks()
	seedPlainRepo()
	const oid = '0'.repeat(39) + '1'
	const boundaries =
		encodeGitPktLine(`shallow ${oid}\n`) +
		encodeGitPktLine(`unshallow ${'2'.repeat(40)}\n`) +
		'0000'
	const pack = '0008NAK\nPACK'
	const encoder = new TextEncoder()
	// Keep these exact chunk boundaries. A socket may coalesce writes.
	using upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(
		async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						for (const byte of boundaries.slice(0, -1))
							controller.enqueue(encoder.encode(byte))
						controller.enqueue(encoder.encode('0' + pack))
						controller.close()
					},
				}),
				{
					headers: {
						'Content-Length': String(boundaries.length + pack.length),
					},
				},
			),
	)
	const post = (extra: string) =>
		handlePlainRepoGitHttpRequest(
			new Request(
				`https://kody.codes/git/sources/${sourceId}.git/git-upload-pack`,
				{
					method: 'POST',
					headers: { Authorization: `Bearer ${artifactToken}` },
					body:
						encodeGitPktLine(`want ${oid}\n`) +
						encodeGitPktLine('deepen 2\n') +
						'0000' +
						extra,
				},
			),
			testEnv(),
		)
	const discovery = await post('')
	expect(discovery!.headers.has('content-length')).toBe(false)
	expect(await discovery!.text()).toBe(boundaries)
	expect(await (await post(encodeGitPktLine('done\n')))!.text()).toBe(
		boundaries + pack,
	)
	expect(upstream).toHaveBeenCalledTimes(2)
	for (const [url, init] of upstream.mock.calls) {
		expect(String(url)).toBe(artifactsRemote + '/git-upload-pack')
		expect(init?.method).toBe('POST')
	}
})

test('plain repo depth replies regain the flush of an omitted shallow list', async () => {
	resetMocks()
	seedPlainRepo()
	const oid = '0'.repeat(39) + '1'
	const pack = '0008NAK\nPACK'
	const encoder = new TextEncoder()
	using _upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(
		async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						for (const byte of pack) controller.enqueue(encoder.encode(byte))
						controller.close()
					},
				}),
				{ headers: { 'Content-Length': String(pack.length) } },
			),
	)
	const post = (extra: string) =>
		handlePlainRepoGitHttpRequest(
			new Request(
				`https://kody.codes/git/sources/${sourceId}.git/git-upload-pack`,
				{
					method: 'POST',
					headers: { Authorization: `Bearer ${artifactToken}` },
					body:
						encodeGitPktLine(`want ${oid}\n`) +
						encodeGitPktLine('deepen 30\n') +
						'0000' +
						extra,
				},
			),
			testEnv(),
		)
	const discovery = await post('')
	expect(discovery!.headers.has('content-length')).toBe(false)
	expect(await discovery!.text()).toBe('0000')
	expect(await (await post(encodeGitPktLine('done\n')))!.text()).toBe(
		'0000' + pack,
	)
})

test('the headers deadline cancels a stalled upload-pack negotiation read', async () => {
	resetMocks()
	seedPlainRepo()
	const cancel = vi.fn()
	const request = new Request(
		`https://kody.codes/git/sources/${sourceId}.git/git-upload-pack`,
		{
			method: 'POST',
			headers: { Authorization: `Bearer ${artifactToken}` },
			body: new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('0008'))
				},
				cancel,
			}),
			duplex: 'half',
		} as RequestInit,
	)
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
	try {
		const response = handlePlainRepoGitHttpRequest(request, testEnv())
		await vi.advanceTimersByTimeAsync(119_999)
		expect(cancel).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		expect(cancel).toHaveBeenCalledTimes(1)
		expect((await response)?.status).toBe(503)
	} finally {
		vi.useRealTimers()
	}
})

test('proxy forwards gzip-encoded upload-pack requests to Artifacts decoded', async () => {
	resetMocks()
	const fetchRequest =
		'0014command=fetch\n0001' +
		Array.from(
			{ length: 21 },
			(_, index) => `0032want ${index.toString(16).padStart(40, '0')}\n`,
		).join('') +
		'0009done\n0000'
	await using upstream = await servePlainRepo(
		'git-upload-pack',
		'000dpackfile\n0000',
	)
	const gzipped = await new Response(
		new Blob([fetchRequest])
			.stream()
			.pipeThrough(new CompressionStream('gzip')),
	).arrayBuffer()
	const response = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-upload-pack`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${artifactToken}`,
					'Content-Type': 'application/x-git-upload-pack-request',
					'Content-Encoding': 'gzip',
					'Git-Protocol': 'version=2',
				},
				body: gzipped,
			},
		),
		testEnv(),
	)
	expect(response!.status).toBe(200)
	expect(await response!.text()).toBe('000dpackfile\n0000')
	expect(upstream.calls).toEqual([
		{
			authorization: `Bearer ${artifactToken}`,
			encoding: undefined,
			body: fetchRequest,
		},
	])

	const rejected = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-upload-pack`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${artifactToken}`,
					'Content-Encoding': 'br',
				},
				body: 'x',
			},
		),
		testEnv(),
	)
	expect(rejected!.status).toBe(415)
	expect(upstream.calls).toHaveLength(1)
})

test('proxy forwards a gzip-encoded receive-pack body decoded', async () => {
	resetMocks()
	const packResult = '000eunpack ok\n0000'
	await using upstream = await servePlainRepo('git-receive-pack', packResult)
	const gzipped = await new Response(
		new Blob(['PACK-OK']).stream().pipeThrough(new CompressionStream('gzip')),
	).arrayBuffer()
	const response = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-receive-pack`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${artifactToken}`,
					'Content-Type': 'application/x-git-receive-pack-request',
					'Content-Encoding': 'gzip',
				},
				body: gzipped,
			},
		),
		testEnv(),
	)
	expect(response!.status).toBe(200)
	expect(await response!.text()).toBe(packResult)
	expect(upstream.calls[0]?.encoding).toBeUndefined()
	expect(upstream.calls.map((call) => call.body)).toEqual(['PACK-OK'])
})

test('proxy does not claim busy for unrelated upstream errors', async () => {
	resetMocks()
	await using _upstream = await servePlainRepo(
		'git-receive-pack',
		'internal blowup',
		500,
	)
	const response = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-receive-pack`,
			{
				method: 'POST',
				headers: { Authorization: `Bearer ${artifactToken}` },
				body: 'PACK',
			},
		),
		testEnv(),
	)
	expect(response!.status).toBe(500)
	expect(await response!.text()).toBe('internal blowup')
})

test('proxy requires auth and 404s unknown repos', async () => {
	resetMocks()
	const missingAuth = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-receive-pack`,
			{
				method: 'POST',
				body: 'PACK',
			},
		),
		testEnv(),
	)
	expect(missingAuth!.status).toBe(401)
	expect(missingAuth!.headers.get('WWW-Authenticate')).toBe(
		'Basic realm="kody-git", Bearer realm="kody-git"',
	)

	getEntitySourceById.mockResolvedValue(null)
	const missingRepo = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-receive-pack`,
			{
				method: 'POST',
				headers: { Authorization: `Bearer ${artifactToken}` },
				body: 'PACK',
			},
		),
		testEnv(),
	)
	expect(missingRepo!.status).toBe(404)
})

test('proxy keeps working after promote flips entity_kind to package', async () => {
	resetMocks()
	const packResult = '000eunpack ok\n0000'
	await using upstream = await servePlainRepo('git-receive-pack', packResult)
	getEntitySourceById.mockResolvedValue({
		id: sourceId,
		user_id: ownerIdFromStored('owner-1'),
		entity_kind: 'package',
		entity_id: 'saved-package-1',
		repo_id: 'plain-notes',
		published_commit: 'abc123',
		indexed_commit: 'abc123',
		manifest_path: 'package.json',
		source_root: '.',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-02T00:00:00.000Z',
	})

	const response = await handlePlainRepoGitHttpRequest(
		new Request(
			`https://kody.codes/git/sources/${sourceId}.git/git-receive-pack`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${artifactToken}`,
					'Content-Type': 'application/x-git-receive-pack-request',
				},
				body: 'PACK',
			},
		),
		testEnv(),
	)
	expect(response).not.toBeNull()
	expect(upstream.calls[0]?.authorization).toBe(`Bearer ${artifactToken}`)
	expect(response!.status).toBe(200)
	expect(await response!.text()).toBe(packResult)
})

test('a full git ceiling answers 429, and a forged token never spends the org allowance', async () => {
	resetMocks()
	consoleWarn.mockImplementation(() => {})
	const env = {
		...testEnv(),
		...createInMemoryUserMeterEnv().env,
	} as unknown as Env
	const orgLimit = walletGuardPlanLimits.maxGitOperationsPer5Minutes
	// One slot left in the org's 5-minute window.
	const meter = userMeterRpc({ env, userId: ownerIdFromStored('owner-1') })
	for (let used = 0; used < orgLimit - 1; used += 1) {
		await meter.admitWalletGuard({
			nowMs: Date.now(),
			checks: [
				{
					bucket: 'org:git_operations_per_5_minutes',
					windowMs: walletGuardWindowMs.five_minutes,
					limit: orgLimit,
				},
			],
			mode: 'record',
		})
	}
	await using _upstream = await servePlainRepo(
		'info/refs',
		'001e# service=git-upload-pack\n0000',
	)
	const infoRefs = (token: string) =>
		handlePlainRepoGitHttpRequest(
			new Request(
				`https://kody.codes/git/sources/${sourceId}.git/info/refs?service=git-upload-pack`,
				{ headers: { Authorization: `Bearer ${token}` } },
			),
			env,
		)

	for (let attempt = 0; attempt < 3; attempt += 1) {
		expect((await infoRefs('forged'))!.status).toBe(401)
	}
	// The forged requests were not counted, so the last slot is still free.
	expect((await infoRefs(artifactToken))!.status).toBe(200)

	const refused = await infoRefs(artifactToken)
	expect(refused!.status).toBe(429)
	expect(Number(refused!.headers.get('Retry-After'))).toBeGreaterThan(0)
	expect(await refused!.text()).toContain(
		`Rate limit reached (git_operations_per_5_minutes, per organization): ${orgLimit.toLocaleString('en-US')} git operations per 5 minutes per organization.`,
	)
})

test('repeated rejected tokens answer 429 before the source lookup and upstream call', async () => {
	resetMocks()
	await using upstream = await servePlainRepo(
		'info/refs',
		'001e# service=git-upload-pack\n0000',
	)
	const env = testEnv()
	const infoRefs = (token: string, ip: string) =>
		handlePlainRepoGitHttpRequest(
			new Request(
				`https://kody.codes/git/sources/${sourceId}.git/info/refs?service=git-upload-pack`,
				{
					headers: {
						Authorization: `Bearer ${token}`,
						'CF-Connecting-IP': ip,
					},
				},
			),
			env,
		)

	// Accepted tokens refund their slot, so steady git traffic never trips it.
	for (
		let attempt = 0;
		attempt < plainRepoGitAuthFailureIpRateLimit.maxRequests + 5;
		attempt += 1
	) {
		expect((await infoRefs(artifactToken, '198.51.100.1'))!.status).toBe(200)
	}

	for (
		let attempt = 0;
		attempt < plainRepoGitAuthFailureIpRateLimit.maxRequests;
		attempt += 1
	) {
		expect((await infoRefs(`forged-${attempt}`, '198.51.100.2'))!.status).toBe(
			401,
		)
	}
	const lookupsBefore = getEntitySourceById.mock.calls.length
	const upstreamBefore = upstream.calls.length
	const refused = await infoRefs('forged-final', '198.51.100.2')
	expect(refused!.status).toBe(429)
	expect(refused!.headers.get('Retry-After')).toBe(
		String(plainRepoGitAuthFailureIpRateLimit.windowSeconds),
	)
	// Even a valid token from the throttled address waits out the window.
	expect((await infoRefs(artifactToken, '198.51.100.2'))!.status).toBe(429)
	expect(getEntitySourceById.mock.calls.length).toBe(lookupsBefore)
	expect(upstream.calls.length).toBe(upstreamBefore)

	// Another address keeps working.
	expect((await infoRefs(artifactToken, '198.51.100.3'))!.status).toBe(200)
})

test('unknown repos count as auth failures and the per-source budget spans addresses', async () => {
	resetMocks()
	getEntitySourceById.mockResolvedValue(null)
	const env = testEnv()
	const uploadPack = (ip: string) =>
		handlePlainRepoGitHttpRequest(
			new Request(
				`https://kody.codes/git/sources/${sourceId}.git/git-upload-pack`,
				{
					method: 'POST',
					headers: {
						Authorization: `Bearer ${artifactToken}`,
						'CF-Connecting-IP': ip,
						'Content-Type': 'application/x-git-upload-pack-request',
					},
					body: '0000',
				},
			),
			env,
		)
	for (
		let attempt = 0;
		attempt < plainRepoGitAuthFailureSourceRateLimit.maxRequests;
		attempt += 1
	) {
		expect((await uploadPack(`203.0.113.${attempt}`))!.status).toBe(404)
	}
	const refused = await uploadPack('203.0.113.250')
	expect(refused!.status).toBe(429)
	expect(Number(refused!.headers.get('Retry-After'))).toBeGreaterThan(0)
	expect(getEntitySourceById).toHaveBeenCalledTimes(
		plainRepoGitAuthFailureSourceRateLimit.maxRequests,
	)
})
