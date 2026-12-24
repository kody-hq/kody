import * as Sentry from '@sentry/cloudflare'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, expect, test, vi } from 'vitest'
import * as integrationAuthorization from '#mcp/capabilities/integrations/authorize-integration.ts'
import * as repoSessionAuthorization from '#mcp/capabilities/repo/authorize-repo-session-package.ts'
import * as integrationService from '#worker/integrations/service.ts'
import { mintCliCredentialBootstrap } from '#worker/api-tokens/cli-credential-bootstrap.ts'
import {
	mintApiToken,
	apiTokenLifetimeAliases,
	apiTokenPolicy,
	PersonalApiTokenCapError,
} from '#worker/api-tokens/service.ts'
import { authenticateApiRequest } from '#worker/open-api/authenticate.ts'
import { handleOpenApiRequest } from '#worker/open-api/http-handler.ts'
import { recordPreviewRun } from '#worker/package-previews/repo.ts'
import * as packageOwner from '#worker/package-registry/package-owner.ts'
import { resolveRepoWorkspacePath } from '#worker/repo/repo-session-tree.ts'
import {
	createOpenApiTestHarness as createApi,
	openApiTestAppOrigin as appOrigin,
} from '#worker/test-support/open-api-http.ts'
import {
	auditEventSummaries,
	logAuditEventSpy,
} from '#worker/test-support/audit-log-spy.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'

afterEach(() => {
	vi.restoreAllMocks()
})

test.each([
	['tree', '.git'],
	['tree', 'not found/.git'],
	['tree', 'SQLITE_BUSY/.git'],
	['file', '.git/config'],
])(
	'GET /v1/repo-sessions/:id/%s rejects %s without reporting to Sentry',
	async (operation, path) => {
		const captureException = vi.spyOn(Sentry, 'captureException')
		const api = await createApi()
		const token = await api.mint(['package:read'])
		vi.spyOn(
			repoSessionAuthorization,
			'authorizeRepoSessionPackageRead',
		).mockResolvedValue(null)
		const validatePath = vi.fn(async ({ path }: { path: string }) => {
			try {
				return resolveRepoWorkspacePath(path, '/session')
			} catch (error) {
				if (!(error instanceof Error)) throw error
				throw Object.assign(new Error(error.message), { name: error.name })
			}
		})
		Object.assign(api.env, {
			REPO_SESSION: {
				idFromName: (name: string) => name,
				get: () => ({ tree: validatePath, readFile: validatePath }),
			},
		})

		expect(
			await api.call(
				'GET',
				`/v1/repo-sessions/session-1/${operation}?path=${encodeURIComponent(path)}`,
				{ token },
			),
		).toMatchObject({
			status: 400,
			body: {
				error: {
					code: 'invalid_request',
					message: `Repo path "${path}" is not allowed for repo session paths: paths cannot contain ".git" segments.`,
				},
			},
		})
		expect(validatePath).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ path }),
		)
		expect(captureException).not.toHaveBeenCalled()
	},
)

test.each([
	['/v1/packages/git-remote', { name: '@other-scope/demo' }],
	[
		'/v1/packages/fork',
		{ package: '@example/demo', kody_id: '@other-scope/demo' },
	],
] as const)(
	'POST %s returns mismatched package scope guidance without reporting to Sentry',
	async (path, body) => {
		const captureException = vi.spyOn(Sentry, 'captureException')
		const api = await createApi()
		const token = await api.mint(['package:read', 'package:create'])

		expect(await api.call('POST', path, { token, body })).toMatchObject({
			status: 400,
			body: {
				error: {
					code: 'invalid_request',
					message:
						'Cannot use package name "@other-scope/demo": scope "@other-scope" does not match the acting owner "@api-user". Use the leaf after "/" or "@api-user/…".',
				},
			},
		})
		expect(captureException).not.toHaveBeenCalled()
	},
)

test('POST /v1/packages/git-remote still reports unexpected platform errors', async () => {
	consoleError.mockImplementation(() => {})
	const captureException = vi.spyOn(Sentry, 'captureException')
	const api = await createApi()
	const token = await api.mint(['package:read'])
	const error = new Error('Package owner lookup failed.')
	vi.spyOn(packageOwner, 'resolvePackageOwnerContext').mockRejectedValueOnce(
		error,
	)

	expect(
		await api.call('POST', '/v1/packages/git-remote', {
			token,
			body: { name: 'demo' },
		}),
	).toMatchObject({ status: 500, body: { error: { code: 'internal_error' } } })
	expect(captureException).toHaveBeenCalledExactlyOnceWith(error)
})

test('preview creation accepts base64 package trees above the generic JSON limit and bounds chunked bodies', async () => {
	const api = await createApi()
	const token = await api.mint(['package:write'])
	const path = '/v1/package-previews'
	const accepted = await api.call('POST', path, {
		token,
		body: {
			packageId: 'missing-package',
			sourceCommit: 'a'.repeat(40),
			sourceFiles: { 'package.json': '{}' },
			binaryContents: { 'asset.bin': 'AAAA'.repeat(1_400_000) },
		},
	})
	expect(accepted.status).toBe(404)
	expect(accepted.body.error?.message).toBe('Source package not found.')
	const oversized = await api.call('POST', path, {
		token,
		body: ' '.repeat(24 * 1024 * 1024 + 1),
	})
	expect(oversized.status).toBe(413)
})

test('preview routes require a scoped Open API token, not a CLI OAuth bearer', async () => {
	const token = 'preview-oauth-fixture'
	const api = await createApi({ oauthAccessToken: token })
	for (const [method, path] of [
		['GET', '/v1/package-previews'],
		['POST', '/v1/package-previews'],
		['DELETE', `/v1/package-previews/${'a'.repeat(32)}`],
		['POST', `/v1/package-previews/${'a'.repeat(32)}/approval`],
	] as const) {
		expect((await api.call(method, path, { token })).status).toBe(401)
	}
})

test('prod preview review binds the decision to the pending artifact and hides the preview profile', async () => {
	const api = await createApi()
	const token = await api.mint(['package:read', 'package:publish'])
	const readToken = await api.mint(['package:read'])
	const id = 'a'.repeat(32)
	const rejectedId = 'b'.repeat(32)
	const sourceCommit = 'c'.repeat(40)
	const artifactDigest = 'd'.repeat(64)
	const expiresAt = new Date(Date.now() + 60_000).toISOString()
	const grantReview = {
		publisherId: api.userId,
		needs: [],
		scan: { status: 'uncertain', reasons: ['Computed capability name.'] },
		siteRole: null,
	}
	api.sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		 VALUES ('preview-source', ?, '@api-user/demo', 'demo', '', 'source')`,
		)
		.run(api.userId)
	for (const previewId of [id, rejectedId]) {
		api.sqlite
			.prepare(
				`INSERT INTO package_previews
			 (id, org_id, creator_user_id, source_package_id, source_id, source_commit,
			  target, artifact_digest, created_at, expires_at, grant_review_status, grant_review_json)
			 VALUES (?, ?, ?, 'preview-source', 'source', ?, 'prod', ?, ?, ?, 'pending', ?)`,
			)
			.run(
				previewId,
				api.userId,
				api.userId,
				sourceCommit,
				artifactDigest,
				new Date().toISOString(),
				expiresAt,
				JSON.stringify(grantReview),
			)
	}
	const item = `/v1/package-previews/${id}`
	const approve = {
		target: 'prod',
		sourceCommit,
		artifactDigest,
		decision: 'approve',
	}
	const decide = (body: typeof approve, credential = token) =>
		api.call('POST', `${item}/approval`, { token: credential, body })
	expect(await api.call('GET', item, { token })).toMatchObject({
		status: 200,
		body: { build_status: 'pending', grant_review: grantReview },
	})
	expect((await decide({ ...approve, target: 'mock' })).status).toBe(400)
	expect(
		(await decide({ ...approve, sourceCommit: 'e'.repeat(40) })).status,
	).toBe(409)
	expect(
		(await decide({ ...approve, artifactDigest: 'e'.repeat(64) })).status,
	).toBe(409)
	expect((await decide(approve, readToken)).status).toBe(403)
	const approved = await decide(approve)
	expect(approved).toMatchObject({
		status: 200,
		body: { build_status: 'approved' },
	})
	expect(approved.body).not.toHaveProperty('preview_profile_id')
	expect(
		api.sqlite
			.prepare(
				`SELECT pr.package_app_id, pr.expires_at, pr.acting_user_id
		 FROM profiles pr JOIN package_previews p ON p.preview_profile_id = pr.id
		 WHERE p.id = ?`,
			)
			.get(id),
	).toMatchObject({
		package_app_id: expect.stringMatching(
			new RegExp(`^preview:${id}:${artifactDigest}:`),
		),
		expires_at: expiresAt,
		acting_user_id: api.userId,
	})
	expect((await decide(approve)).status).toBe(409)
	const rejected = await api.call(
		'POST',
		`/v1/package-previews/${rejectedId}/approval`,
		{
			token,
			body: { ...approve, decision: 'reject' },
		},
	)
	expect(rejected).toMatchObject({
		status: 200,
		body: { build_status: 'rejected' },
	})
	expect(
		api.sqlite
			.prepare('SELECT count(*) AS count FROM package_app_authority')
			.get(),
	).toEqual({ count: 0 })
})

test('preview fetch keeps runtime authorization errors separate from app responses', async () => {
	const api = await createApi()
	const token = await api.mint(['package:write'])
	const id = 'a'.repeat(32)
	const path = `/v1/package-previews/${id}/fetch`
	api.env.APP_BASE_URL = 'https://kody.test'
	api.env.PACKAGE_APP_BASE_URL = 'https://kody.run'
	const fetchPackagePreview = vi
		.fn()
		.mockResolvedValueOnce({
			error: {
				status: 403,
				code: 'insufficient_scope',
				message: 'Preview access refused.',
				headers: {},
			},
		})
		.mockResolvedValueOnce({
			response: new Response('App refusal', { status: 403 }),
		})
	api.env.RUNTIME_WORKER = {
		fetchPackagePreview,
	} as unknown as Env['RUNTIME_WORKER']
	const body = {
		path: '/example',
		method: 'POST',
		body: 'fixture',
		headers: { Authorization: 'not forwarded' },
	}
	const refused = await api.call('POST', path, { token, body })
	expect(refused.status).toBe(403)
	expect(refused.body.error?.code).toBe('insufficient_scope')
	const served = await api.call('POST', path, { token, body })
	expect(served.status).toBe(200)
	expect(served.body).toMatchObject({ status: 403, body: 'App refusal' })
	const forwarded = fetchPackagePreview.mock.calls[0]?.[0]
	expect(forwarded.id).toBe(id)
	expect(forwarded.request.headers.has('Authorization')).toBe(false)
	expect(await forwarded.request.text()).toBe('fixture')
})

test('preview dispatch forwards only a validated request to the runtime', async () => {
	const api = await createApi()
	const token = await api.mint(['package:write'])
	const id = 'a'.repeat(32)
	const path = `/v1/package-previews/${id}/dispatch`
	const dispatchPackagePreview = vi.fn().mockResolvedValue({
		result: { status: 'accepted', run_id: 'preview-run' },
	})
	api.env.RUNTIME_WORKER = {
		dispatchPackagePreview,
	} as unknown as Env['RUNTIME_WORKER']
	const body = {
		surface: 'job',
		name: 'cleanup',
		body: '{"sample":true}',
		noWait: true,
	}
	expect(
		await api.call('POST', path, {
			token,
			body: { ...body, surface: 'unknown' },
		}),
	).toMatchObject({ status: 400 })
	expect(await api.call('POST', path, { token, body })).toMatchObject({
		status: 202,
		body: { status: 'accepted', run_id: 'preview-run' },
	})
	expect(dispatchPackagePreview).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			dispatch: { ...body, id },
			caller: expect.objectContaining({ membership: { role: 'owner' } }),
		}),
	)
})

test('preview deletion revokes under the caller account write lease', async () => {
	const api = await createApi()
	const token = await api.mint(['package:read', 'package:write'])
	const id = 'a'.repeat(32)
	api.sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		 VALUES ('preview-source', ?, '@api-user/demo', 'demo', '', 'source')`,
		)
		.run(api.userId)
	api.sqlite
		.prepare(
			`INSERT INTO package_previews
		 (id, org_id, creator_user_id, source_package_id, source_id, source_commit, target, created_at, expires_at)
		 VALUES (?, ?, ?, 'preview-source', 'source', 'commit', 'mock', ?, ?)`,
		)
		.run(
			id,
			api.userId,
			api.userId,
			new Date().toISOString(),
			new Date(Date.now() + 60_000).toISOString(),
		)
	const holders: Array<string> = []
	api.sqlite.function('inspect_preview_lease', () => {
		for (const state of api.userMeter.deletionByUser.values())
			for (const lease of state.leases.values()) holders.push(lease.holder)
		return null
	})
	api.sqlite
		.exec(`CREATE TRIGGER observe_preview_revoke BEFORE UPDATE OF revoked_at ON package_previews
		BEGIN SELECT inspect_preview_lease(); END`)
	const status = await api.call('GET', `/v1/package-previews/${id}`, { token })
	expect(status.status).toBe(200)
	expect(status.body).toMatchObject({ id, target: 'mock' })
	expect(status.body).toMatchObject({
		build_status: 'building',
		latest_run: null,
	})
	const reset = await api.call('PUT', `/v1/package-previews/${id}`, {
		token,
		body: {
			expectedArtifactDigest: 'a'.repeat(64),
			sourceCommit: 'b'.repeat(40),
			sourceFiles: {},
			resetStorage: true,
		},
	})
	expect(reset.status).toBe(400)
	expect(reset.body.error?.message).toBe(
		'Preview storage reset requires explicit confirmation.',
	)
	api.sqlite
		.prepare('UPDATE package_previews SET artifact_digest = ? WHERE id = ?')
		.run('a'.repeat(64), id)
	api.env.PACKAGE_APP_BASE_URL = 'https://kody.run'
	const sharesPath = `/v1/package-previews/${id}/shares`
	const readOnlyShareToken = await api.mint(['package:read'])
	expect(
		(await api.call('GET', sharesPath, { token: readOnlyShareToken })).status,
	).toBe(403)
	expect(
		(
			await api.call('POST', sharesPath, {
				token,
				body: { artifactDigest: 'b'.repeat(64) },
			})
		).status,
	).toBe(404)
	const issued = await api.call('POST', sharesPath, {
		token,
		body: { artifactDigest: 'a'.repeat(64) },
	})
	expect(issued.status).toBe(201)
	expect(issued.body.url).toMatch(
		/^https:\/\/preview-share-[a-f0-9]{32}\.kody\.run\//,
	)
	expect((await api.call('GET', sharesPath, { token })).body).toEqual({
		shares: [
			{
				id: issued.body.id,
				created_at: issued.body.created_at,
				expires_at: issued.body.expires_at,
			},
		],
	})
	expect(
		await api.call('DELETE', `${sharesPath}/${issued.body.id}`, { token }),
	).toMatchObject({
		status: 200,
		body: { revoked: true },
	})
	expect((await api.call('GET', sharesPath, { token })).body).toEqual({
		shares: [],
	})
	expect(
		await api.call('POST', '/v1/package-previews/share', {
			token,
			body: { id, operation: 'list' },
		}),
	).toMatchObject({ status: 200, body: { shares: [] } })
	const storage = `/v1/package-previews/${id}/storage`
	const inventory = await api.call('GET', storage, { token })
	expect(inventory.status).toBe(200)
	expect(inventory.body).toMatchObject({ preview_id: id, buckets: [] })
	const liveBucket = await api.call(
		'GET',
		`${storage}?bucket=package%3Apreview-source`,
		{ token },
	)
	expect(liveBucket.status).toBe(404)
	const storageDelete = await api.call('DELETE', storage, { token })
	expect(storageDelete.status).toBe(405)
	const logPath = `/v1/package-previews/${id}/logs`
	expect(await api.call('GET', logPath, { token })).toMatchObject({
		status: 200,
		body: { runs: [], next_after: 0 },
	})
	const record = (runId: string, artifactDigest = 'a'.repeat(64)) =>
		recordPreviewRun({
			db: api.env.APP_DB,
			id,
			artifactDigest,
			runId,
			surface: 'app_fetch',
			status: 'success',
			logs: [{ level: 'log', message: runId }],
		})
	await record('stale', 'b'.repeat(64))
	await record('current')
	const logs = await api.call('GET', logPath, { token })
	expect(logs.status).toBe(200)
	expect(logs.body.runs).toEqual([
		expect.objectContaining({
			run_id: 'current',
			logs: [{ level: 'log', message: 'current' }],
		}),
	])
	expect(
		await api.call('GET', `${logPath}?after=${logs.body.next_after}`, {
			token,
		}),
	).toMatchObject({
		status: 200,
		body: { runs: [], next_after: logs.body.next_after },
	})
	expect(await api.call('GET', `${logPath}?after=-1`, { token })).toMatchObject(
		{ status: 400 },
	)
	const readToken = await api.mint(['package:read'])
	expect(await api.call('GET', logPath, { token: readToken })).toMatchObject({
		status: 403,
	})
	expect(
		await api.call('GET', `/v1/package-previews/${id}`, { token }),
	).toMatchObject({
		status: 200,
		body: {
			build_status: 'ready',
			latest_run: { run_id: 'current', status: 'success' },
		},
	})
	const response = await api.call('DELETE', `/v1/package-previews/${id}`, {
		token,
	})
	expect(response.status).toBe(200)
	expect(holders).toEqual(['api:packagePreviewDelete'])
	expect(await api.call('GET', logPath, { token })).toMatchObject({
		status: 404,
	})
})

test('revalidates the OpenAPI document by content hash with If-None-Match', async () => {
	const api = await createApi()
	const first = await api.call('GET', '/openapi.json')
	const etag = first.headers.get('ETag')
	expect(etag).not.toBeNull()
	const again = await api.call('GET', '/openapi.json')
	expect(again.headers.get('ETag')).toBe(etag)

	const unchanged = await api.call('GET', '/openapi.json', {
		headers: { 'If-None-Match': `"stale", ${etag}` },
	})
	expect(unchanged.status).toBe(304)
	expect(unchanged.body).toBeNull()
	expect(unchanged.headers.get('ETag')).toBe(etag)
	expect(unchanged.headers.get('Cache-Control')).toBe('public, max-age=300')

	const changed = await api.call('GET', '/openapi.json', {
		headers: { 'If-None-Match': '"stale"' },
	})
	expect(changed.status).toBe(200)
	expect(changed.body['openapi']).toBe('3.1.0')

	// Opaque tags may contain commas; a substring that looks like our ETag
	// inside a different quoted validator must not 304.
	const embedded = await api.call('GET', '/openapi.json', {
		headers: { 'If-None-Match': `"prefix,${etag?.slice(1, -1)},suffix"` },
	})
	expect(embedded.status).toBe(200)

	const weak = await api.call('GET', '/openapi.json', {
		headers: { 'If-None-Match': `W/${etag}` },
	})
	expect(weak.status).toBe(304)
})

test('rejects missing, invalid, and revoked tokens with 401', async () => {
	const api = await createApi()
	const missing = await api.call('GET', '/v1/me')
	expect(missing.status).toBe(401)
	expect(missing.headers.get('WWW-Authenticate')).toBe(
		'Bearer realm="kody-api"',
	)
	expect(missing.body.error?.code).toBe('unauthorized')

	const token = await api.mint(['org:read'])
	const tampered = `${token.slice(0, -4)}AAAA`
	const invalid = await api.call('GET', '/v1/me', { token: tampered })
	expect(invalid.status).toBe(401)
	expect(invalid.headers.get('WWW-Authenticate')).toContain(
		'error="invalid_token"',
	)
	expect(JSON.stringify(invalid.body)).not.toContain(tampered)

	const revoke = await api.call('DELETE', '/v1/tokens/current', { token })
	expect(revoke.status).toBe(200)
	expect(revoke.body).toMatchObject({ revoked: true })
	const audit = await api.env.AUDIT_DB.prepare(
		`SELECT actor_user_id, credential_id, resource_id, details_json
		 FROM org_audit_events WHERE action = 'token.api_token.revoked'`,
	).first()
	expect(audit).toMatchObject({
		actor_user_id: api.userId,
		credential_id: revoke.body.id,
		resource_id: revoke.body.id,
		details_json: JSON.stringify({ reason: 'explicit_current_token' }),
	})
	const afterRevoke = await api.call('GET', '/v1/me', { token })
	expect(afterRevoke.status).toBe(401)
	expect(afterRevoke.body.error?.message).toMatch(/revoked/)
})

test.each(['activity', 'reclaim'] as const)(
	'API token authentication and cap reclaim honor the %s write winning',
	async (winner) => {
		const api = await createApi()
		const now = new Date()
		const base = {
			db: api.db,
			auditDb: api.env.AUDIT_DB,
			userId: api.userId,
			scopes: ['org:read'],
			createdVia: 'api' as const,
			...apiTokenLifetimeAliases.long,
		}
		const idle = await mintApiToken({
			...base,
			name: 'idle',
			now: new Date(
				now.getTime() - (apiTokenPolicy.reclaimIdleSeconds + 60) * 1000,
			),
		})
		for (let i = 1; i < apiTokenPolicy.maxActiveTokensPerUser; i++) {
			await mintApiToken({ ...base, name: `recent-${i}`, now })
		}

		const activityReady = Promise.withResolvers<void>()
		const activityMayWrite = Promise.withResolvers<void>()
		const prepare = api.db.prepare.bind(api.db)
		vi.spyOn(api.db, 'prepare').mockImplementation((sql) => {
			const statement = prepare(sql)
			if (sql.includes('SET expires_at = ?, last_used_at = ?')) {
				const bind = statement.bind.bind(statement)
				vi.spyOn(statement, 'bind').mockImplementation((...params) => {
					const bound = bind(...params)
					const run = bound.run.bind(bound)
					vi.spyOn(bound, 'run').mockImplementation(async () => {
						activityReady.resolve()
						await activityMayWrite.promise
						return run()
					})
					return bound
				})
			}
			return statement
		})
		const reclaimReady = Promise.withResolvers<void>()
		const reclaimMayWrite = Promise.withResolvers<void>()
		const batch = api.db.batch.bind(api.db)
		vi.spyOn(api.db, 'batch').mockImplementationOnce(async (statements) => {
			reclaimReady.resolve()
			await reclaimMayWrite.promise
			return batch(statements)
		})
		const mint = mintApiToken({ ...base, name: 'replacement', now }).then(
			(token) => ({ token }),
			(error: unknown) => ({ error }),
		)
		await reclaimReady.promise
		const request = handleOpenApiRequest({
			request: new Request('https://api.kody.test/v1/me', {
				headers: { Authorization: `Bearer ${idle.token}` },
			}),
			env: api.env,
			appOrigin,
			waitUntil: () => {},
		})
		try {
			await activityReady.promise
			if (winner === 'activity') {
				activityMayWrite.resolve()
				expect((await request).status).toBe(200)
				reclaimMayWrite.resolve()
				expect(await mint).toEqual({
					error: expect.any(PersonalApiTokenCapError),
				})
			} else {
				reclaimMayWrite.resolve()
				expect(await mint).toMatchObject({ token: { status: 'active' } })
				activityMayWrite.resolve()
				expect((await request).status).toBe(401)
			}
		} finally {
			activityMayWrite.resolve()
			reclaimMayWrite.resolve()
		}
	},
)

test('records legacy and current CLI metadata from authenticated Open API requests', async () => {
	const api = await createApi()
	const token = await api.mint(['org:read'])
	const ua = { 'user-agent': '@kodycodes/cli/3.68.9' }
	expect((await api.call('GET', '/v1/me', { headers: ua })).status).toBe(401)
	expect(api.sqlite.prepare('SELECT * FROM client_installs').all()).toEqual([])
	expect((await api.call('GET', '/v1/me', { token, headers: ua })).status).toBe(
		200,
	)
	const installId = '120b3425-b6ec-4466-b4f3-f194d9a1f112'
	const builtAt = '2026-02-01T00:00:00.000Z'
	expect(
		(
			await api.call('GET', '/v1/me', {
				token,
				headers: {
					...ua,
					'x-kody-client': 'cli',
					'x-kody-client-version': '3.68.10',
					'x-kody-client-built-at': builtAt,
					'x-kody-client-platform': 'linux/x64/node26',
					'x-kody-client-install-id': installId,
				},
			})
		).status,
	).toBe(200)
	expect(
		api.sqlite
			.prepare(`SELECT install_id, user_id, version, built_at
		FROM client_installs ORDER BY install_id`)
			.all(),
	).toEqual([
		{
			install_id: null,
			user_id: api.userId,
			version: '3.68.9',
			built_at: null,
		},
		{
			install_id: installId,
			user_id: api.userId,
			version: '3.68.10',
			built_at: builtAt,
		},
	])
})

test('bootstrap redeem returns the minting session org as login_org', async () => {
	const api = await createApi()
	const now = new Date().toISOString()
	api.sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			 VALUES ('org-bootstrap-redeem', 'bootstrap-team', 'Bootstrap Team', ?, ?)`,
		)
		.run(now, now)
	const minted = await mintCliCredentialBootstrap({
		db: api.db,
		userId: ownerIdFromStored(api.userId),
		orgId: 'org-bootstrap-redeem',
		lifetime: 'short',
	})
	const redeemed = await api.call('POST', '/v1/tokens/bootstrap/redeem', {
		body: { code: minted.bootstrap_code },
	})
	expect(redeemed.status).toBe(200)
	expect(redeemed.body).toMatchObject({
		org_binding: 'user',
		user_id: api.userId,
		login_org: { slug: 'bootstrap-team' },
	})
})

test('bootstrap redeem returns actionable conflict at the personal token cap', async () => {
	const api = await createApi()
	await api.mint(['org:read'])
	api.sqlite
		.prepare(
			`WITH RECURSIVE cap(n) AS (
			SELECT 1 UNION ALL SELECT n + 1 FROM cap WHERE n < 499
		)
		INSERT INTO api_tokens (
			id, user_id, org_id, org_binding, name, token_hash, scopes_json,
			idle_ttl_seconds, expires_at, max_expires_at, created_via, created_at, updated_at
		)
		SELECT 'fixture-' || cap.n, user_id, org_id, org_binding, name,
			'fixture-hash-' || cap.n, scopes_json, idle_ttl_seconds, expires_at,
			max_expires_at, created_via, created_at, updated_at
		FROM api_tokens CROSS JOIN cap LIMIT 499`,
		)
		.run()
	const minted = await mintCliCredentialBootstrap({
		db: api.db,
		userId: ownerIdFromStored(api.userId),
		lifetime: 'short',
	})
	const response = await api.call('POST', '/v1/tokens/bootstrap/redeem', {
		body: { code: minted.bootstrap_code },
	})
	expect(response.status).toBe(409)
	expect(JSON.stringify(response.body)).toMatch(
		/500 active API token cap.*Revoke an old token/u,
	)
})

test('runs capability operations under the token scope and slides expiry', async () => {
	const api = await createApi()
	const token = await api.mint(['org:read'])
	const me = await api.call('GET', '/v1/me', { token })
	expect(me.status).toBe(200)
	expect(JSON.stringify(me.body)).toContain('api-user@example.com')

	const current = await api.call('GET', '/v1/tokens/current', { token })
	expect(current.status).toBe(200)
	expect(current.body).toMatchObject({
		scopes: ['org:read'],
		status: 'active',
	})
	expect(current.body['last_used_at']).toEqual(expect.any(String))
	expect(current.body).not.toHaveProperty('token')

	const denied = await api.call('GET', '/v1/secrets', { token })
	expect(denied.status).toBe(403)
	expect(denied.body['error']).toMatchObject({
		code: 'insufficient_scope',
		details: { required_permission: 'secret:use' },
	})

	const usage = api.sqlite
		.prepare(
			`SELECT event_count, error_count FROM usage_rollups WHERE metric = 'api_call' AND user_id = ?`,
		)
		.get(api.userId)
	expect(usage).toEqual({ event_count: 2, error_count: 0 })
})

test('writes secrets through path params and never returns the value', async () => {
	const api = await createApi()
	const token = await api.mint(['secret:use', 'secret:write', 'secret:create'])
	const saved = await api.call('PUT', '/v1/secrets/user/api-test-secret', {
		token,
		body: { value: 'super-secret-value', description: 'from the api' },
	})
	expect(saved.status).toBe(200)
	expect(JSON.stringify(saved.body)).not.toContain('super-secret-value')

	const listed = await api.call('GET', '/v1/secrets?scope=user', { token })
	expect(listed.status).toBe(200)
	expect(JSON.stringify(listed.body)).toContain('api-test-secret')
	expect(JSON.stringify(listed.body)).not.toContain('super-secret-value')

	const conflict = await api.call('PUT', '/v1/secrets/user/api-test-secret', {
		token,
		body: { name: 'other', value: 'x' },
	})
	expect(conflict.status).toBe(400)

	const wrongType = await api.call('PUT', '/v1/secrets/user/x', {
		token,
		body: 'value=x',
		contentType: 'text/plain',
	})
	expect(wrongType.status).toBe(415)
})

test('forwards deprecated integration locks with the legacy body and deprecation headers', async () => {
	const api = await createApi()
	const token = await api.mint(['integration:use'])
	const authorizeIntegration = vi
		.spyOn(integrationAuthorization, 'authorizeIntegration')
		.mockResolvedValue(undefined)
	const lockIntegrationToPackage = vi
		.spyOn(integrationService, 'lockIntegrationToPackage')
		.mockResolvedValue({
			outcome: 'locked',
			connection: { name: 'google', allowedPackageIds: ['pkg-123'] },
			packageKodyId: 'drafts',
		} as never)
	const response = await api.call('POST', '/v1/integrations/google/lock', {
		token,
		body: { kind: 'secret', package_id: 'pkg-123' },
	})

	expect(response.status).toBe(200)
	expect(authorizeIntegration).toHaveBeenCalledWith(
		expect.anything(),
		'integration:use',
		'google',
	)
	expect(lockIntegrationToPackage).toHaveBeenCalledWith(
		expect.objectContaining({ name: 'google', packageId: 'pkg-123' }),
	)
	expect(response.body).toMatchObject({
		name: 'google',
		usage_mode: 'packages',
		allowed_package_ids: ['pkg-123'],
		usage_url: expect.any(String),
		status: 'locked',
		approval_url: expect.any(String),
		message: expect.any(String),
	})
	expect(Object.keys(response.body).sort()).toEqual(
		[
			'name',
			'usage_mode',
			'allowed_package_ids',
			'usage_url',
			'status',
			'approval_url',
			'message',
		].sort(),
	)
	expect(response.body).not.toHaveProperty('kind')
	expect(response.headers.get('Deprecation')).toBe('@1792800000')
	expect(response.headers.get('Sunset')).toBe('Fri, 22 Jan 2027 00:00:00 GMT')
	expect(response.headers.get('Link')).toBe(
		'<https://kody.codes/docs/api-versioning.md>; rel="deprecation"',
	)
})

test('rejects deprecated integration locks without integration:use before dispatch', async () => {
	const api = await createApi()
	const lockIntegrationToPackage = vi
		.spyOn(integrationService, 'lockIntegrationToPackage')
		.mockResolvedValue({
			name: 'google',
			allowedPackageIds: ['pkg-123'],
		} as never)
	const response = await api.call('POST', '/v1/integrations/google/lock', {
		token: await api.mint(['secret:use']),
		body: { package_id: 'pkg-123' },
	})

	expect(response.status).toBe(403)
	expect(response.body['error']).toMatchObject({
		code: 'insufficient_scope',
		details: { required_permission: 'integration:use' },
	})
	expect(lockIntegrationToPackage).not.toHaveBeenCalled()
})

test('token minting enforces parent scopes for local-execute', async () => {
	const api = await createApi()
	const parent = await api.mint(['token:delete', 'token:read', 'package:read'])
	const child = await api.call('POST', '/v1/tokens', {
		token: parent,
		body: {
			name: 'child',
			scopes: ['package:read'],
			lifetime: 'short',
			idle_ttl_seconds: 300,
			max_lifetime_seconds: 600,
		},
	})
	expect(child.status).toBe(400)

	const childOk = await api.call('POST', '/v1/tokens', {
		token: parent,
		body: {
			name: 'child',
			scopes: ['package:read'],
			idle_ttl_seconds: 300,
			max_lifetime_seconds: 600,
		},
	})
	expect(childOk.status).toBe(200)
	expect(childOk.body).toMatchObject({
		scopes: ['package:read'],
		idle_ttl_seconds: 300,
		token_type: 'Bearer',
		created_via: 'api',
	})
	expect(childOk.body['token']).toMatch(/^kody_at_/)

	const missingLifetime = await api.call('POST', '/v1/tokens', {
		token: parent,
		body: { name: 'no-life', scopes: ['package:read'] },
	})
	expect(missingLifetime.status).toBe(400)
	expect(missingLifetime.body.error?.message).toMatch(
		/Token lifetime is required/,
	)

	const escalate = await api.call('POST', '/v1/tokens', {
		token: parent,
		body: { name: 'escalate', scopes: ['secret:use'], lifetime: 'short' },
	})
	expect(escalate.status).toBe(400)

	const missingParentScope = await api.call('POST', '/v1/tokens', {
		token: parent,
		body: { name: 'local', scopes: ['org:execute'], lifetime: 'short' },
	})
	expect(missingParentScope.status).toBe(400)

	const listed = await api.call('GET', '/v1/tokens', { token: parent })
	expect(listed.status).toBe(200)
	expect(listed.body['tokens']).toHaveLength(2)
	expect(JSON.stringify(listed.body)).not.toContain(childOk.body['token'])

	const noTokenRead = await api.mint(['package:read'])
	const listDenied = await api.call('GET', '/v1/tokens', {
		token: noTokenRead,
	})
	expect(listDenied.status).toBe(403)
	expect(listDenied.body.error?.code).toMatch(/insufficient_scope|forbidden/)
})

test('a token can only rotate tokens it could have minted', async () => {
	const api = await createApi()
	const rotator = await api.mint(['token:delete', 'token:read'])
	const stronger = await mintApiToken({
		db: api.db,
		userId: api.userId,
		name: 'stronger',
		scopes: ['secret:use', 'secret:write'],
		idleTtlSeconds: apiTokenLifetimeAliases.short.idleTtlSeconds,
		maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
		createdVia: 'mcp-api',
	})
	const denied = await api.call('POST', `/v1/tokens/${stronger.id}/rotate`, {
		token: rotator,
	})
	expect(denied.status).toBe(403)
	expect(denied.body.error).toMatchObject({
		code: 'insufficient_scope',
		details: { missing_scopes: ['secret:use', 'secret:write'] },
	})
	expect(JSON.stringify(denied.body)).not.toMatch(/kody_at_/)
	const stillWorks = await api.call('GET', '/v1/secrets', {
		token: stronger.token,
	})
	expect(stillWorks.status).toBe(200)

	const longerLived = await mintApiToken({
		db: api.db,
		userId: api.userId,
		name: 'longer',
		scopes: ['token:delete'],
		idleTtlSeconds: apiTokenLifetimeAliases.short.idleTtlSeconds,
		maxLifetimeSeconds: 7 * 24 * 60 * 60,
		createdVia: 'mcp-api',
	})
	const outlives = await api.call(
		'POST',
		`/v1/tokens/${longerLived.id}/rotate`,
		{ token: rotator },
	)
	expect(outlives.status).toBe(403)
	expect(outlives.body.error?.message).toMatch(/outlives/)

	const peer = await mintApiToken({
		db: api.db,
		userId: api.userId,
		name: 'peer',
		scopes: ['token:read'],
		idleTtlSeconds: 60,
		maxLifetimeSeconds: 60 * 60,
		createdVia: 'api',
	})
	const allowed = await api.call('POST', `/v1/tokens/${peer.id}/rotate`, {
		token: rotator,
	})
	expect(allowed.status).toBe(200)
	expect(allowed.body['token']).toMatch(/^kody_at_/)
})

test('reported expiry includes the slide from the current request', async () => {
	const api = await createApi()
	const idleTtlSeconds = apiTokenLifetimeAliases.short.idleTtlSeconds
	const minted = await mintApiToken({
		db: api.db,
		userId: api.userId,
		name: 'aged',
		scopes: ['org:read'],
		idleTtlSeconds,
		maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
		createdVia: 'api',
		now: new Date(Date.now() - 5 * 60 * 1000),
	})
	const before = Date.now()
	const current = await api.call('GET', '/v1/tokens/current', {
		token: minted.token,
	})
	expect(current.status).toBe(200)
	const reported = Date.parse(String(current.body['expires_at']))
	expect(reported).toBeGreaterThan(Date.parse(minted.expires_at))
	expect(reported).toBeGreaterThanOrEqual(before + idleTtlSeconds * 1000 - 1000)
	const stored = api.sqlite
		.prepare(`SELECT expires_at FROM api_tokens WHERE id = ?`)
		.get(minted.id) as { expires_at: string }
	expect(stored.expires_at).toBe(current.body['expires_at'])
})

test('local-execute tokens are mintable when the parent holds the scope', async () => {
	const api = await createApi()
	const parent = await mintWithLocalExecute(api)
	const minted = await api.call('POST', '/v1/tokens', {
		token: parent,
		body: { name: 'local', scopes: ['org:execute'], lifetime: 'short' },
	})
	expect(minted.status).toBe(200)
	expect(minted.body['scopes']).toEqual(['org:execute'])
})

async function mintWithLocalExecute(
	api: Awaited<ReturnType<typeof createApi>>,
) {
	const minted = await mintApiToken({
		db: api.db,
		userId: api.userId,
		name: 'parent',
		scopes: ['token:delete', 'org:execute'],
		idleTtlSeconds: apiTokenLifetimeAliases.short.idleTtlSeconds,
		maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
		createdVia: 'mcp-api',
	})
	return minted.token
}

test('capability proxy session matches the CLI preflight contract', async () => {
	const api = await createApi()
	const token = await mintWithLocalExecute(api)
	const session = await api.call('GET', '/v1/capability-proxy/session', {
		token,
	})
	expect(session.status).toBe(200)
	expect(session.body).toMatchObject({
		scopes: ['org:execute', 'token:delete'],
		expiresAt: expect.any(String),
		maxExpiresAt: expect.any(String),
		user: { userId: api.userId, email: 'api-user@example.com' },
		features: expect.arrayContaining(['credential-call-map']),
	})

	const noScope = await api.call('GET', '/v1/capability-proxy/session', {
		token: await api.mint(['org:read']),
	})
	expect(noScope.status).toBe(403)
	expect(noScope.body.error?.code).toBe('insufficient_scope')

	const bad = await api.call('GET', '/v1/capability-proxy/session', {
		token: `${token.slice(0, -4)}AAAA`,
	})
	expect(bad.status).toBe(401)
})

test('capability proxy returns 400 for malformed bodies when authorized', async () => {
	const api = await createApi()
	const token = await mintWithLocalExecute(api)

	const response = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: '{not-json',
	})
	expect(response.status).toBe(400)
	expect(response.body.error?.code).toBe('invalid_request')
})

test.each([
	{
		error: new TypeError(
			"Can't read from request stream because client disconnected.",
		),
		status: 499,
		code: 'client_disconnected',
	},
	{
		error: new TypeError('Unexpected request stream failure.'),
		status: 500,
		code: 'internal_error',
	},
])(
	'capability proxy returns $status when a body read fails with $code',
	async ({ error, status, code }) => {
		consoleError.mockImplementation(() => {})
		const captureException = vi.spyOn(Sentry, 'captureException')
		const api = await createApi()
		const token = await mintWithLocalExecute(api)
		const body = new ReadableStream({
			pull(controller) {
				controller.error(error)
			},
		})
		const init = {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
				'X-Kody-Client': 'cli',
			},
			body,
			duplex: 'half',
		}
		const response = await handleOpenApiRequest({
			request: new Request(
				'https://api.kody.test/v1/capability-proxy/call?org=api-user',
				init,
			),
			env: api.env,
			appOrigin,
			waitUntil: () => {},
		})

		expect(response.status).toBe(status)
		expect(await response.json()).toMatchObject({ error: { code } })
		const failureLog = expect.stringContaining(
			'"event":"open-api-request-failed"',
		)
		if (status === 499) {
			expect(captureException).not.toHaveBeenCalled()
			expect(consoleError).not.toHaveBeenCalled()
		} else {
			expect(captureException).toHaveBeenCalledExactlyOnceWith(error)
			expect(consoleError).toHaveBeenCalledWith(failureLog, error)
		}
	},
)

test('incorrect CapabilityProxy secrets do not attribute api_call usage to the owner', async () => {
	const points: Array<{
		blobs: Array<string | null | undefined>
		indexes?: Array<string | null | undefined>
	}> = []
	const api = await createApi({ captureUsage: points })
	const token = await mintWithLocalExecute(api)
	const wrongSecret = `${token.slice(0, -4)}AAAA`

	const response = await api.call('GET', '/v1/capability-proxy/session', {
		token: wrongSecret,
	})
	expect(response.status).toBe(401)
	expect(
		points.filter(
			(point) =>
				point.blobs[1] === 'api_call' && point.indexes?.[0] === api.userId,
		),
	).toEqual([])
})

test('capability proxy records distinguishable observe-only api_call telemetry', async () => {
	const points: Array<{
		blobs: Array<string | null | undefined>
		indexes?: Array<string | null | undefined>
	}> = []
	const api = await createApi({ captureUsage: points })
	const token = await mintWithLocalExecute(api)

	const session = await api.call('GET', '/v1/capability-proxy/session', {
		token,
	})
	expect(session.status).toBe(200)

	const noScope = await api.call('GET', '/v1/capability-proxy/session', {
		token: await api.mint(['org:read']),
	})
	expect(noScope.status).toBe(403)
	expect(noScope.body.error?.code).toBe('insufficient_scope')

	await api.call('DELETE', '/v1/tokens/current', { token })
	const revoked = await api.call('GET', '/v1/capability-proxy/session', {
		token,
	})
	expect(revoked.status).toBe(401)

	const proxyCalls = points.filter(
		(point) =>
			point.blobs[1] === 'api_call' &&
			String(point.blobs[2] ?? '').startsWith('capabilityProxySession'),
	)
	expect(proxyCalls.map((point) => [point.blobs[2], point.blobs[3]])).toEqual([
		['capabilityProxySession', 'success'],
		['capabilityProxySession:insufficient_scope', 'error'],
		['capabilityProxySession:unauthorized', 'error'],
	])
	expect(proxyCalls.every((point) => point.indexes?.[0] === api.userId)).toBe(
		true,
	)
	expect(
		points.some(
			(point) =>
				point.blobs[1] === 'execute' || point.blobs[1] === 'dynamic_worker_day',
		),
	).toBe(false)
})

test('capability proxy checks a credentials call map before local code runs', async () => {
	const api = await createApi()
	const token = await mintWithLocalExecute(api)
	const noMap = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: { path: ['kody', 'credentialClientCheck'], args: [{}] },
	})
	expect(noMap.status).toBe(200)
	expect(noMap.body).toEqual({ result: { ok: true, value: { warnings: [] } } })
	const missingPick = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: {
			path: ['kody', 'credentialClientCheck'],
			args: [{}],
			credentials: { github: 'no-such-credential' },
		},
	})
	expect(missingPick.status).toBe(200)
	expect(missingPick.body).toMatchObject({
		result: { ok: false, error: { code: 'credential_not_found' } },
	})
	const badMap = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: {
			path: ['kody', 'credentialClientCheck'],
			args: [{}],
			credentials: { github: { name: 'x', scope: 'team' } },
		},
	})
	expect(badMap.status).toBe(400)
})

test('capability proxy runs kody:runtime calls and meters each hop', async () => {
	const api = await createApi()
	const token = await mintWithLocalExecute(api)
	const me = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: { path: ['kody', 'metaGetCurrentUser'], args: [{}] },
	})
	expect(me.status).toBe(200)
	expect(me.body).toEqual({ result: expect.any(Object) })
	expect(JSON.stringify(me.body['result'])).toContain('api-user@example.com')

	const unknown = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: { path: ['kody', 'noSuchCapability'], args: [] },
	})
	expect(unknown.status).toBe(404)
	expect(unknown.body.error?.message).toContain('kody.noSuchCapability')

	for (const inherited of ['toString', 'constructor', 'hasOwnProperty']) {
		const response = await api.call('POST', '/v1/capability-proxy/call', {
			token,
			body: { path: ['kody', inherited], args: [] },
		})
		expect(response.status).toBe(404)
	}

	const unknownRoot = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: { path: ['fetch', 'raw'], args: [] },
	})
	expect(unknownRoot.status).toBe(404)

	const missingServer = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: { path: ['kody', 'mcp', 'home', 'lights_on'], args: [{}] },
	})
	expect(missingServer.status).toBe(404)
	expect(missingServer.body.error?.message).toContain('home')

	const extraKey = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: { path: ['kody', 'metaGetCurrentUser'], args: [], extra: true },
	})
	expect(extraKey.status).toBe(400)

	const usage = api.sqlite
		.prepare(
			`SELECT event_count FROM usage_rollups WHERE metric = 'api_call' AND user_id = ?`,
		)
		.get(api.userId) as { event_count: number }
	expect(usage.event_count).toBe(8)
	const executeUsage = api.sqlite
		.prepare(
			`SELECT COUNT(*) AS count FROM usage_rollups WHERE metric IN ('execute', 'dynamic_worker_day') AND user_id = ?`,
		)
		.get(api.userId)
	expect(executeUsage).toEqual({ count: 0 })

	await api.call('DELETE', '/v1/tokens/current', { token })
	const revoked = await api.call('POST', '/v1/capability-proxy/call', {
		token,
		body: { path: ['kody', 'metaGetCurrentUser'], args: [{}] },
	})
	expect(revoked.status).toBe(401)
})

test('records attributable token denials and keeps unknown credentials unattributed', async () => {
	const oauthAccessToken = 'fixture-cli-grant'
	const api = await createApi({ emailVerified: false, oauthAccessToken })
	const token = await api.mint(['org:read'])
	await api.call('GET', '/v1/me', { token: 'unknown-token' })
	await api.call('GET', '/v1/me', { token })
	await api.call('GET', '/v1/capability-proxy/session', {
		token: oauthAccessToken,
	})
	expect(
		auditEventSummaries().filter((event) =>
			event.includes('_token_principal_denied'),
		),
	).toEqual([
		'api_token_principal_denied:failure',
		'cli_token_principal_denied:failure',
	])
})

test('mirrors the /mcp account gates', async () => {
	const unverified = await createApi({ emailVerified: false })
	const unverifiedToken = await unverified.mint(['org:read'])
	const unverifiedResponse = await unverified.call('GET', '/v1/me', {
		token: unverifiedToken,
	})
	expect(unverifiedResponse.status).toBe(403)
	expect(unverifiedResponse.body.error?.code).toBe(
		'email_verification_required',
	)

	const suspended = await createApi({ suspended: true })
	const suspendedToken = await suspended.mint(['org:read'])
	const suspendedResponse = await suspended.call('GET', '/v1/me', {
		token: suspendedToken,
	})
	expect(suspendedResponse.status).toBe(403)
	expect(suspendedResponse.body.error?.code).toBe('account_suspended')

	const reset = await createApi()
	const resetToken = await reset.mint(['org:read'])
	reset.sqlite
		.prepare(`UPDATE users SET password_changed_at = ? WHERE id = 1`)
		.run(new Date(Date.now() + 1000).toISOString())
	const resetResponse = await reset.call('GET', '/v1/me', {
		token: resetToken,
	})
	expect(resetResponse.status).toBe(401)

	const deleting = await createApi()
	const deletingToken = await deleting.mint(['org:read'])
	deleting.sqlite
		.prepare(`UPDATE users SET deleting_at = ? WHERE id = 1`)
		.run(new Date().toISOString())
	const deletingResponse = await deleting.call('GET', '/v1/me', {
		token: deletingToken,
	})
	expect(deletingResponse.status).toBe(401)
})

/** Counts D1 calls that each cost one network trip; a batch is one. */
function countD1RoundTrips(db: D1Database) {
	const raw = new WeakMap<object, D1PreparedStatement>()
	const counter = { trips: 0, db: undefined as unknown as D1Database }
	const count = (statement: D1PreparedStatement): D1PreparedStatement => {
		const counted = {
			bind: (...values: Array<unknown>) => count(statement.bind(...values)),
			first: () => (counter.trips++, statement.first()),
			all: () => (counter.trips++, statement.all()),
			run: () => (counter.trips++, statement.run()),
		} as unknown as D1PreparedStatement
		raw.set(counted, statement)
		return counted
	}
	counter.db = {
		prepare: (sql: string) => count(db.prepare(sql)),
		batch: (statements: Array<D1PreparedStatement>) => {
			counter.trips++
			return db.batch(statements.map((statement) => raw.get(statement)!))
		},
	} as unknown as D1Database
	return counter
}

test.each([
	{ name: 'org-bound', orgBinding: 'org', createdVia: 'api', trips: 2 },
	{ name: 'user-bound', orgBinding: 'user', createdVia: 'api', trips: 3 },
	{ name: 'CLI login', orgBinding: 'user', createdVia: 'cli-login', trips: 3 },
	{
		name: 'CLI login with a profile',
		orgBinding: 'org',
		createdVia: 'cli-login',
		profile: true,
		trips: 3,
	},
] as const)(
	'$name token signs in with $trips D1 round trips and rereads access every time',
	async ({ orgBinding, createdVia, trips, ...options }) => {
		const api = await createApi()
		const now = new Date().toISOString()
		const profileId = 'profile' in options ? 'profile-1' : null
		if (profileId) {
			api.sqlite
				.prepare(
					`INSERT INTO profiles (
						id, org_id, owner_kind, acting_user_id, name, depth,
						created_by_user_id, created_at, updated_at
					) VALUES (?, ?, 'person', ?, 'agent', 1, ?, ?, ?)`,
				)
				.run(profileId, api.userId, api.userId, api.userId, now, now)
		}
		const { token } = await mintApiToken({
			db: api.db,
			userId: api.userId,
			name: 'trips',
			scopes: ['org:read'],
			...apiTokenLifetimeAliases.short,
			createdVia,
			orgBinding,
			profileId,
		})
		// Recently used, so the debounced last-used write stays out of the count.
		api.sqlite.prepare('UPDATE api_tokens SET last_used_at = ?').run(now)
		const signIn = async () => {
			const counter = countD1RoundTrips(api.db)
			const ctx = await authenticateApiRequest({
				request: new Request('https://api.kody.test/v1/me', {
					headers: { Authorization: `Bearer ${token}` },
				}),
				env: { ...api.env, APP_DB: counter.db },
				appOrigin,
				waitUntil: () => {},
			})
			return { ctx, trips: counter.trips }
		}

		const signedIn = await signIn()
		expect(signedIn.trips).toBe(trips)
		expect(signedIn.ctx.callerContext).toMatchObject({
			orgBinding: { org: { id: api.userId }, role: 'owner' },
			user: { roles: [] },
		})

		api.sqlite.exec(
			`INSERT INTO user_roles (user_id, role_id)
			 SELECT 1, id FROM roles WHERE name = 'admin'`,
		)
		expect((await signIn()).ctx.callerContext.user.roles).toEqual(['admin'])

		for (const [table, column] of [
			['org_memberships', 'deleted_at'],
			['orgs', 'suspended_at'],
			['orgs', 'deleted_at'],
		] as const) {
			logAuditEventSpy.mockClear()
			api.sqlite.prepare(`UPDATE ${table} SET ${column} = ?`).run(now)
			await expect(signIn()).rejects.toMatchObject({
				status: 401,
				code: 'unauthorized',
				message: expect.stringContaining(
					orgBinding === 'user'
						? 'API token cannot access that org.'
						: 'API token is not bound to an org you can access.',
				),
			})
			expect(auditEventSummaries()).toEqual([
				'api_token_principal_denied:failure',
			])
			api.sqlite.exec(`UPDATE ${table} SET ${column} = NULL`)
		}

		// A suspended account is refused before its missing org is mentioned.
		api.sqlite.prepare('UPDATE org_memberships SET deleted_at = ?').run(now)
		api.sqlite.prepare('UPDATE users SET suspended_at = ?').run(now)
		await expect(signIn()).rejects.toMatchObject({ code: 'account_suspended' })
		api.sqlite.prepare('UPDATE users SET deleted_at = ?').run(now)
		await expect(signIn()).rejects.toMatchObject({
			status: 401,
			message: 'Invalid API token.',
		})
	},
)

test('local-execute package-graph requires scope and meters as api_call prep', async () => {
	const points: Array<{
		blobs: Array<string | null | undefined>
		indexes?: Array<string | null | undefined>
	}> = []
	const api = await createApi({ captureUsage: points })
	const token = await mintWithLocalExecute(api)

	const empty = await api.call('POST', '/v1/local-execute/package-graph', {
		token,
		body: {
			code: `export default async function main() {
  return fetch('https://api.example.com', {
    headers: { authorization: 'Bearer {{secret:demoToken}}' },
  })
}`,
		},
	})
	expect(empty.status).toBe(200)
	expect(empty.body).toMatchObject({
		imports: [],
		warnings: [],
		packageBindings: {},
		packageIdsByImport: {},
		modules: [
			{
				name: '.__kody_virtual__/runtime.js',
				esModule: expect.stringMatching(
					/__kodyGatewayFetch[\s\S]*globalThis\.fetch\s*=/,
				),
			},
		],
	})

	const dynamic = await api.call('POST', '/v1/local-execute/package-graph', {
		token,
		body: {
			code: `const m = await import('kody:@missing/pkg/export')
export default async () => m`,
		},
	})
	expect(dynamic.status).toBe(400)
	expect(dynamic.body.error?.code).toBe('unsupported_dynamic_package_import')

	const unresolved = await api.call('POST', '/v1/local-execute/package-graph', {
		token,
		body: {
			code: `import x from 'kody:@missing/pkg/export'
export default async () => x`,
		},
	})
	expect(unresolved.status).toBe(400)
	expect(unresolved.body.error?.code).toBe('package_import_unresolved')

	const noScope = await api.call('POST', '/v1/local-execute/package-graph', {
		token: await api.mint(['org:read']),
		body: { code: 'export default async function main() { return 1 }' },
	})
	expect(noScope.status).toBe(403)
	expect(noScope.body.error?.code).toBe('insufficient_scope')

	const packageGraphCalls = points.filter(
		(point) =>
			point.blobs[1] === 'api_call' &&
			String(point.blobs[2] ?? '').startsWith('localExecutePackageGraph'),
	)
	expect(
		packageGraphCalls.map((point) => [point.blobs[2], point.blobs[3]]),
	).toEqual(
		expect.arrayContaining([
			['localExecutePackageGraph', 'success'],
			['localExecutePackageGraph:unsupported_dynamic_package_import', 'error'],
			['localExecutePackageGraph:package_import_unresolved', 'error'],
			['localExecutePackageGraph:insufficient_scope', 'error'],
		]),
	)
	expect(
		points.some(
			(point) =>
				point.blobs[1] === 'execute' || point.blobs[1] === 'dynamic_worker_day',
		),
	).toBe(false)
})

test('package-graph accepts code over the old 512k char cap and imports-only prep', async () => {
	const { maxLocalExecutePackageGraphCodeBytes } =
		await import('./local-execute-package-graph.ts')
	const api = await createApi()
	const token = await mintWithLocalExecute(api)

	// Former Zod `.max(512_000)` rejected TanStack / React worker bundles
	// (~1.2–1.7 MiB). Inline code may now approach the Open API JSON body cap
	// (minus JSON-wrapper headroom).
	const overLegacyCap = `${'//'.padEnd(512_001, 'x')}\nexport default async function main() { return 1 }\n`
	expect(overLegacyCap.length).toBeGreaterThan(512_000)
	expect(overLegacyCap.length).toBeLessThan(
		maxLocalExecutePackageGraphCodeBytes,
	)
	const large = await api.call('POST', '/v1/local-execute/package-graph', {
		token,
		body: { code: overLegacyCap },
	})
	expect(large.status).toBe(200)
	expect(large.body).toMatchObject({
		imports: [],
		modules: [{ name: '.__kody_virtual__/runtime.js' }],
	})

	// Same size class with a real `kody:@` import so resolution still runs.
	const largeUnresolved = await api.call(
		'POST',
		'/v1/local-execute/package-graph',
		{
			token,
			body: {
				code: `import x from 'kody:@missing/pkg/export'\n${'//'.padEnd(512_001, 'x')}\nexport default async () => x\n`,
			},
		},
	)
	expect(largeUnresolved.status).toBe(400)
	expect(largeUnresolved.body.error?.code).toBe('package_import_unresolved')

	// Large `kody dev` bundles: pass imports alone (origin synthesizes entry).
	const importsOnly = await api.call(
		'POST',
		'/v1/local-execute/package-graph',
		{
			token,
			body: { imports: [] },
		},
	)
	expect(importsOnly.status).toBe(200)
	expect(importsOnly.body).toMatchObject({
		imports: [],
		modules: [{ name: '.__kody_virtual__/runtime.js' }],
	})

	const unresolvedImportsOnly = await api.call(
		'POST',
		'/v1/local-execute/package-graph',
		{
			token,
			body: { imports: ['kody:@missing/pkg/export'] },
		},
	)
	expect(unresolvedImportsOnly.status).toBe(400)
	expect(unresolvedImportsOnly.body.error?.code).toBe(
		'package_import_unresolved',
	)

	const neither = await api.call('POST', '/v1/local-execute/package-graph', {
		token,
		body: {},
	})
	expect(neither.status).toBe(400)
	expect(neither.body.error?.code).toBe('invalid_request')

	// Over the shared JSON body / code ceiling: stay under the HTTP body reader
	// (5 MiB) so the handler's size assert runs. Message must name actual size
	// and limit — not a bare "Invalid parameters."
	const [{ packageGraphCodeTooLargeMessage }, { maxApiRequestBodyBytes }] =
		await Promise.all([
			import('./local-execute-package-graph.ts'),
			import('./request-params.ts'),
		])
	const overCeilingBytes = maxLocalExecutePackageGraphCodeBytes + 1
	const overCeiling = await api.call(
		'POST',
		'/v1/local-execute/package-graph',
		{
			token,
			body: { code: 'x'.repeat(overCeilingBytes) },
		},
	)
	expect(overCeiling.status).toBe(400)
	expect(overCeiling.body.error?.code).toBe('invalid_request')
	expect(overCeiling.body.error?.message).toBe(
		packageGraphCodeTooLargeMessage(overCeilingBytes),
	)
	expect(overCeiling.body.error?.message).toMatch(
		new RegExp(
			`code is ${overCeilingBytes} UTF-8 bytes; the maximum is ${maxLocalExecutePackageGraphCodeBytes}`,
		),
	)
	expect(overCeiling.body.error?.message).not.toBe('Invalid parameters.')

	// Multibyte source under the character maxLength can still blow the UTF-8
	// byte budget. Keep the JSON body under 5 MiB so the handler assert runs
	// (not the generic payload_too_large path).
	const euroCount = Math.floor(maxLocalExecutePackageGraphCodeBytes / 3) + 1
	const multibyteNearCeiling = '€'.repeat(euroCount)
	const multibyteBytes = new TextEncoder().encode(
		multibyteNearCeiling,
	).byteLength
	expect(multibyteNearCeiling.length).toBeLessThanOrEqual(
		maxLocalExecutePackageGraphCodeBytes,
	)
	expect(multibyteBytes).toBeGreaterThan(maxLocalExecutePackageGraphCodeBytes)
	expect(multibyteBytes).toBeLessThan(maxApiRequestBodyBytes)
	const multibyte = await api.call('POST', '/v1/local-execute/package-graph', {
		token,
		body: { code: multibyteNearCeiling },
	})
	expect(multibyte.status).toBe(400)
	expect(multibyte.body.error?.code).toBe('invalid_request')
	expect(multibyte.body.error?.message).toBe(
		packageGraphCodeTooLargeMessage(multibyteBytes),
	)
	expect(multibyte.body.error?.message).not.toBe('Invalid parameters.')
})

test('MCP OAuth Bearer authenticates CapabilityProxy and package-graph', async () => {
	const oauthToken = 'cli-oauth-access-token-not-kody-at'
	const api = await createApi({
		oauthAccessToken: oauthToken,
		oauthAudience: `${appOrigin}/mcp`,
	})

	const session = await api.call('GET', '/v1/capability-proxy/session', {
		token: oauthToken,
	})
	expect(session.status).toBe(200)
	expect(session.body).toMatchObject({
		scopes: ['org:execute'],
		expiresAt: expect.any(String),
		maxExpiresAt: expect.any(String),
		idleTtlSeconds: expect.any(Number),
		user: { userId: api.userId, email: 'api-user@example.com' },
		limits: {
			maxPathSegments: expect.any(Number),
			maxArgs: expect.any(Number),
			maxRequestBytes: expect.any(Number),
		},
	})

	const call = await api.call('POST', '/v1/capability-proxy/call', {
		token: oauthToken,
		body: { path: ['kody', 'metaGetCurrentUser'], args: [{}] },
	})
	expect(call.status).toBe(200)
	expect(JSON.stringify(call.body['result'])).toContain('api-user@example.com')

	const packageGraph = await api.call(
		'POST',
		'/v1/local-execute/package-graph',
		{
			token: oauthToken,
			body: {
				code: 'export default async function main() { return 1 }',
			},
		},
	)
	expect(packageGraph.status).toBe(200)
	expect(packageGraph.body.imports).toEqual([])
	expect(packageGraph.body.warnings).toEqual([])
	expect(packageGraph.body.modules).toEqual([
		expect.objectContaining({
			name: '.__kody_virtual__/runtime.js',
			esModule: expect.stringContaining('__kodyGatewayFetch'),
		}),
	])
})

test('MCP OAuth Bearer is rejected unless it is a valid CLI token on a local-execute route', async () => {
	const invalid = await createApi({
		oauthAccessToken: 'valid-oauth',
		oauthUnwrapFails: true,
	})
	const invalidResponse = await invalid.call(
		'GET',
		'/v1/capability-proxy/session',
		{ token: 'not-a-valid-oauth-or-api-token' },
	)
	expect(invalidResponse.status).toBe(401)
	expect(invalidResponse.body.error?.code).toBe('unauthorized')

	const oauthToken = 'cli-oauth-for-me-route'
	const localOnly = await createApi({
		oauthAccessToken: oauthToken,
	})
	for (const path of ['/v1/me', '/v1/tokens'] as const) {
		const response = await localOnly.call('GET', path, { token: oauthToken })
		expect(response.status).toBe(401)
		expect(response.body.error?.message).toBe('Invalid API token.')
	}

	const wrongAudience = await createApi({
		oauthAccessToken: 'cli-oauth-wrong-audience',
		oauthAudience: 'https://other.example/mcp',
	})
	expect(
		(
			await wrongAudience.call('GET', '/v1/capability-proxy/session', {
				token: 'cli-oauth-wrong-audience',
			})
		).status,
	).toBe(401)

	const nonCli = await createApi({
		oauthAccessToken: 'host-mcp-oauth-not-cli',
		oauthClientId: 'https://cursor.com/oauth/callback-client',
	})
	expect(
		(
			await nonCli.call('GET', '/v1/capability-proxy/session', {
				token: 'host-mcp-oauth-not-cli',
			})
		).status,
	).toBe(401)
})

test('search tool route always returns the documented isError flag', async () => {
	const api = await createApi()
	const token = await api.mint(['search:read'])
	for (const body of [
		{ query: 'secrets' },
		{ entity: 'capability:secretList' },
	]) {
		const response = await api.call('POST', '/v1/search/tool', { token, body })
		expect(response.status).toBe(200)
		expect(response.body).toMatchObject({
			content: expect.any(Array),
			structuredContent: expect.any(Object),
			isError: false,
		})
	}
})

test('search tool route reads a package outside the token scopes as missing', async () => {
	const api = await createApi()
	const now = new Date().toISOString()
	api.sqlite
		.prepare(
			`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, tags_json, search_text,
				source_id, has_app, hidden, is_private, created_at, updated_at
			) VALUES (?, ?, ?, ?, '', '[]', NULL, ?, 0, 0, 0, ?, ?)`,
		)
		.run(
			'pkg-a-id',
			api.userId,
			'@api-user/pkg-a',
			'pkg-a',
			'source-a',
			now,
			now,
		)
	const token = await api.mint(['search:read'])
	const errors = []
	for (const entity of [
		'package:pkg-a#index.ts',
		'package:pkg-missing#index.ts',
	]) {
		const response = await api.call('POST', '/v1/search/tool', {
			token,
			body: { entity },
		})
		expect(response.status).toBe(200)
		expect(response.body).toMatchObject({ isError: true })
		errors.push(
			(response.body['structuredContent'] as { error?: string }).error,
		)
	}
	expect(errors).toEqual([
		'Saved package not found for this user.',
		'Saved package not found for this user.',
	])
})
