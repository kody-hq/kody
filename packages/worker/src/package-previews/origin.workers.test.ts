import {
	applyD1Migrations,
	env,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import { createPackageAppSessionCookie } from '#app/package-app-session.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import { persistIntegrationTokens } from '#worker/integrations/credentials.ts'
import { listOrgIntegrationApiBaseUrls } from '#worker/integrations/repo.ts'
import { upsertIntegration } from '#worker/integrations/service.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { loadPackageAppRunsAs } from '#worker/package-runtime/package-app-authority.ts'
import { buildKodyAppBundle } from '#worker/package-runtime/module-graph-bundle-builders.ts'
import { hydrateKodyRuntimeModules } from '#worker/package-runtime/module-graph-hydration.ts'
import { packageRealtimeSessionRpc } from '#worker/package-runtime/realtime-session.ts'
import { isRuntimeWorkerOwnedRequest } from '#worker/runtime-worker-routing.ts'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { packageRealtimeSessionDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { persistPackagePreviewArtifact } from './artifact.ts'
import { previewDispatchEntry } from './dispatch-plan.ts'
import { dispatchPackagePreviewOnRuntime } from './dispatch.ts'
import { fetchPackagePreview } from './fetch.ts'
import { readPreviewLogs } from './logs.ts'
import { handlePackagePreviewOrigin, packagePreviewOpenUrl } from './origin.ts'
import { purgePackagePreviews } from './purge.ts'
import { computeProdPreviewGrantNeeds } from './prod-grant-needs.ts'
import { decideProdPreviewReview } from './prod-review.ts'
import { reservePackagePreview, revokePackagePreview } from './repo.ts'
import { issuePackagePreviewShare } from './shares.ts'
import { inspectPreviewStorage } from './storage-inspect.ts'

test('approved prod preview authenticates hosted fetches and runs realtime until the profile is revoked', async () => {
	silenceExpectedConsoleWarns([
		/\[worker-bundler\] createWorker\(\): This package is experimental/,
	])
	const db = env.APP_DB
	const { TEST_MIGRATIONS } = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, TEST_MIGRATIONS)
	const config = {
		...env,
		APP_BASE_URL: 'https://app.kody.test',
		PACKAGE_APP_BASE_URL: 'https://packages.isolated.test',
		SENTRY_ENVIRONMENT: 'preview',
		WRANGLER_IS_LOCAL_DEV: 'false',
	} as unknown as Env
	const username = 'prod-preview-owner'
	const email = `${username}@example.com`
	const orgId = testStableUserIdFromEmail(email)
	const owner = ownerIdFromStored(orgId)
	const person = personIdFromStored(orgId)
	const packageId = crypto.randomUUID()
	const sourceId = crypto.randomUUID()
	const id = crypto.randomUUID().replaceAll('-', '')
	const sourceCommit = 'a'.repeat(40)
	await seedAccount({ db, email, username })
	await db
		.prepare(
			'INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id) VALUES (?, ?, ?, ?, ?, ?)',
		)
		.bind(packageId, orgId, '@prod-preview-owner/demo', 'demo', '', sourceId)
		.run()
	const identity = { id, orgId, creatorUserId: orgId, sourceCommit }
	await reservePackagePreview({
		db,
		...identity,
		sourcePackageId: packageId,
		sourceId,
		target: 'prod',
	})
	await upsertIntegration({
		env: { ...config, IMAGES: undefined },
		userId: orgId,
		config: {
			name: 'fixture',
			clientId: 'test-client',
			flow: 'pkce',
			tokenUrl: 'https://upstream.example/token',
			apiBaseUrl: 'https://upstream.example/v1/',
			authorization: {
				authorizeUrl: 'https://upstream.example/oauth',
				scopes: [],
			},
		},
		audit: null,
	})
	await persistIntegrationTokens({
		env: config,
		userId: owner,
		name: 'fixture',
		accessToken: 'test-access-token',
		refreshPolicy: 'not_applicable',
		audit: null,
	})
	const manifest = parseAuthoredPackageJson({
		content: JSON.stringify({
			name: '@prod-preview-owner/demo',
			exports: { './deferred': './deferred.js' },
			kody: {
				id: 'demo',
				description: 'Prod preview fixture',
				app: { entry: './app.js', capabilities: ['integrationGet'] },
				credentials: {
					fixture: {
						kind: 'oauth',
						provider: 'fixture',
						description: 'Fixture integration',
					},
				},
			},
		}),
	})
	const sourceFiles = {
		'deferred.js': `import { waitUntil } from 'cloudflare:workers'
			import { createAuthenticatedFetch } from 'kody:runtime'
			export default function () {
				waitUntil((async () => {
					const fetch = await createAuthenticatedFetch('fixture')
					await (await fetch('/dispatch-gate')).text()
					await (await fetch('/dispatch-deferred')).text()
				})())
				return 'scheduled'
			}`,
		'app.js': `import { createAuthenticatedFetch, kody } from 'kody:runtime'
			async function read(path) {
				const fetch = await createAuthenticatedFetch('fixture')
				return await (await fetch(path)).text()
			}
			export default {
				async fetch(request) {
					try {
						if (new URL(request.url).pathname === '/public') {
							return Response.json({
								cookie: request.headers.get('Cookie'),
								authorization: request.headers.get('Authorization'),
								identity: await Promise.resolve().then(() => kody.metaGetCurrentUser()).catch(() => null),
							}, { headers: { 'Set-Cookie': 'app=1' } })
						}
						if (new URL(request.url).pathname === '/workspace') {
							return new Response((await kody.metaGetCurrentUser()).org.slug)
						}
						return new Response(await read('/item'))
					} catch (error) {
						return new Response(error.message, { status: 500 })
					}
				},
			}
			export async function handleRealtimeEvent({ event }) {
				if (event === 'connect') {
					await createAuthenticatedFetch('fixture')
					return [{ type: 'subscribe', topic: 'approved:' + (await kody.metaGetCurrentUser()).org.slug }]
				}
			}`,
	}
	const baseUrl = config.APP_BASE_URL
	const entry = previewDispatchEntry(manifest, sourceFiles, 'app.js')!
	const bundle = await buildKodyAppBundle({
		env: config,
		baseUrl,
		userId: orgId,
		rootPackageId: packageId,
		rootManifest: manifest,
		sourceFiles: { ...sourceFiles, [entry.entry]: entry.source },
		entryPoint: entry.entry,
	})
	const { review, credentialNeeds } = await computeProdPreviewGrantNeeds({
		env: config,
		orgId,
		packageId,
		packageKodyId: 'demo',
		sourceId,
		sourceCommit,
		publisherId: orgId,
		baseUrl,
		entryPoint: 'app.js',
		manifest,
		sourceFiles,
		dependencies: bundle.dependencies,
	})
	const sealed = await persistPackagePreviewArtifact({
		env: config,
		...identity,
		grantReviewJson: JSON.stringify(review),
		artifact: {
			manifest,
			sourceFiles,
			dispatch: true,
			mockIntegrationApiBaseUrls: {},
			credentialNeeds,
			client: null,
			bundle: {
				...bundle,
				hydrated: await hydrateKodyRuntimeModules({
					env: config,
					baseUrl,
					userId: orgId,
					modules: bundle.modules,
				}),
			},
		},
	})
	const artifactDigest = sealed!.artifact_digest!
	const slug = `preview---${id}`
	const origin = `https://${slug}.packages.isolated.test`
	const cookie = (
		await createPackageAppSessionCookie({
			env: config,
			session: { stableUserId: orgId, username: orgId },
			slug,
			secure: true,
			expiresAt: Date.now() + 60_000,
		})
	)[0]!.split(';')[0]!
	const hosted = (path: string, headers?: HeadersInit) =>
		handlePackagePreviewOrigin(new Request(origin + path, { headers }), config)
	const connect = () =>
		hosted('/ws', { Cookie: cookie, Upgrade: 'websocket', Origin: origin })
	expect((await hosted('/', { Cookie: cookie }))?.status).toBe(404)
	expect((await connect())?.status).toBe(404)
	const caller: RequestContext = {
		actor: { userId: person, username },
		org: { id: owner, slug: username },
		attribution: { kind: 'user', userId: person },
		membership: { role: 'owner' },
		credential: {
			kind: 'api-token',
			id: null,
			orgId: owner,
			scopes: [
				'package:publish',
				'package:write',
				'integration:read',
				'integration:use',
			],
		},
	}
	const approved = await decideProdPreviewReview({
		env: config,
		id,
		caller,
		decision: {
			target: 'prod',
			sourceCommit,
			artifactDigest,
			decision: 'approve',
		},
	})
	expect((await hosted('/'))?.status).toBe(403)
	const realFetch = globalThis.fetch
	const dispatchGate = Promise.withResolvers<void>()
	let dispatchGateReached = false
	const deferredFetch = vi.fn()
	const upstream = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init)
			if (new URL(request.url).hostname !== 'upstream.example')
				return realFetch(input, init)
			expect(request.headers.get('Authorization')).toBe(
				'Bearer test-access-token',
			)
			const path = new URL(request.url).pathname
			if (path === '/v1/dispatch-gate') {
				dispatchGateReached = true
				await dispatchGate.promise
			}
			if (path === '/v1/dispatch-deferred') deferredFetch()
			return new Response(path)
		},
	)
	vi.stubGlobal('fetch', upstream)
	try {
		const response = await hosted('/', { Cookie: cookie })
		const body = await response?.text()
		expect({ status: response?.status, body }).toEqual({
			status: 200,
			body: '/v1/item',
		})
		expect(await (await hosted('/workspace', { Cookie: cookie }))?.text()).toBe(
			username,
		)
		const share = (await issuePackagePreviewShare({
			env: config,
			previewId: id,
			orgId,
			artifactDigest,
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		}))!
		const link = new URL(share.url)
		expect(isRuntimeWorkerOwnedRequest(new Request(link), config)).toBe(true)
		const shared = (path: string, headers?: HeadersInit) =>
			handlePackagePreviewOrigin(
				new Request(new URL(path, link), { headers }),
				config,
			)
		expect((await shared('/public', { Cookie: cookie }))?.status).toBe(404)
		expect(
			(await shared(link.pathname + '?token=' + '1'.repeat(64)))?.status,
		).toBe(404)
		expect((await hosted(link.pathname + link.search))?.status).toBe(403)
		const opened = (await shared(link.pathname + link.search, {
			Cookie: cookie,
		}))!
		expect(opened.status).toBe(302)
		expect(opened.headers.get('Location')).toBe('/')
		expect(opened.headers.get('X-Robots-Tag')).toBe('noindex')
		expect(opened.headers.get('Set-Cookie')).toMatch(
			/^__Host-kody_preview_share=.*; Path=\/; Secure; HttpOnly; SameSite=Lax$/,
		)
		const shareCookie = opened.headers.get('Set-Cookie')!.split(';')[0]!
		const credentials = {
			Cookie: shareCookie + '; ' + cookie,
			Authorization: 'Bearer not-for-package-code',
		}
		const publicPage = (await shared('/public', credentials))!
		const publicBody = await publicPage.text()
		expect(publicPage.status, publicBody).toBe(200)
		expect(JSON.parse(publicBody)).toEqual({
			cookie: null,
			authorization: null,
			identity: null,
		})
		expect(publicPage.headers.get('Set-Cookie')).toBeNull()
		expect(publicPage.headers.get('Cache-Control')).toBe('private, no-store')
		expect(publicPage.headers.get('X-Robots-Tag')).toBe('noindex')
		const unsupported = (await shared('/ws', {
			...credentials,
			Upgrade: 'websocket',
		}))!
		expect(unsupported.status).toBe(404)
		expect(unsupported.headers.get('X-Robots-Tag')).toBe('noindex')
		const upstreamCalls = upstream.mock.calls.length
		expect((await shared('/', credentials))?.status).toBe(500)
		expect(upstream.mock.calls.length).toBe(upstreamCalls)
		const dispatched = await dispatchPackagePreviewOnRuntime(config, {
			dispatch: { id, surface: 'invoke', name: 'deferred' },
			caller,
		})
		dispatchGate.resolve()
		expect(dispatched).toMatchObject({ status: 'success', result: 'scheduled' })
		await expect
			.poll(
				() => ({
					dispatchGateReached,
					deferredCalls: deferredFetch.mock.calls.length,
				}),
				{ timeout: 10_000 },
			)
			.toEqual({ dispatchGateReached: true, deferredCalls: 1 })
		const upgrade = await connect()
		expect(upgrade?.status).toBe(101)
		const socket = upgrade!.webSocket!
		socket.accept()
		try {
			const realtime = packageRealtimeSessionRpc({
				env: config,
				userId: owner,
				packageId,
				kodyId: 'demo',
				sourceId,
				baseUrl,
				preview: { id, artifactDigest, origin },
			})
			expect((await realtime.listSessions()).sessions).toMatchObject([
				{
					topics: [`approved:${username}`],
					visitor: { userId: orgId, role: 'owner' },
				},
			])
			const closed = new Promise<number>((resolve) => {
				socket.addEventListener('close', (event) => resolve(event.code), {
					once: true,
				})
			})
			await db
				.prepare('UPDATE profiles SET revoked_at = ? WHERE id = ?')
				.bind(new Date().toISOString(), approved.preview_profile_id)
				.run()
			const namespace = env.PACKAGE_REALTIME_SESSION
			await runInDurableObject(
				namespace.get(
					namespace.idFromName(
						packageRealtimeSessionDurableObjectName({
							userId: owner,
							packageId: `preview:${id}`,
						}),
					),
				),
				(instance) => instance.alarm(),
			)
			await expect(closed).resolves.toBe(1008)
			expect((await connect())?.status).toBe(404)
			expect((await hosted('/', { Cookie: cookie }))?.status).toBe(404)
			expect((await shared('/public', credentials))?.status).toBe(404)
		} finally {
			socket.close()
		}
	} finally {
		dispatchGate.resolve()
		vi.unstubAllGlobals()
	}
})

test.each(['mock', 'prod'] as const)(
	'sealed %s synthetic handlers share preview storage and report their run outcomes',
	async (target) => {
		silenceExpectedConsoleWarns([
			/\[worker-bundler\] createWorker\(\): This package is experimental/,
		])
		const db = env.APP_DB
		const { TEST_MIGRATIONS } = env as typeof env & {
			TEST_MIGRATIONS: Array<D1Migration>
		}
		await applyD1Migrations(db, TEST_MIGRATIONS)
		const username = `preview-dispatch-${target}`
		const email = `${username}@example.com`
		const orgId = testStableUserIdFromEmail(email)
		const packageId = crypto.randomUUID()
		const sourceId = crypto.randomUUID()
		await seedAccount({ db, email, username })
		await db
			.prepare(
				'INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id) VALUES (?, ?, ?, ?, ?, ?)',
			)
			.bind(packageId, orgId, '@preview-dispatch/demo', 'demo', '', sourceId)
			.run()
		const id = crypto.randomUUID().replaceAll('-', '')
		const identity = {
			id,
			orgId,
			creatorUserId: orgId,
			sourceCommit: 'a'.repeat(40),
		}
		await reservePackagePreview({
			db,
			...identity,
			sourcePackageId: packageId,
			sourceId,
			target,
		})
		const sourceFiles = {
			'package.json': JSON.stringify({
				name: '@preview-dispatch/demo',
				exports: { './seed': './handlers' },
				kody: {
					id: 'demo',
					description: 'Preview dispatch fixture',
					app: { entry: './app.js' },
					jobs: {
						seed: {
							entry: './handlers/index',
							schedule: { type: 'cron', expression: '0 * * * *' },
						},
					},
					webhooks: [
						{ name: 'test-hook', export: './seed', inputMode: 'request' },
					],
					subscriptions: {
						'@preview-dispatch/demo.changed': {
							handler: './handlers/index.js',
						},
					},
				},
			}),
			'app.js': 'export default () => new Response("app")',
			'handlers/index.ts': `import { packageStorage } from 'kody:runtime';
			export default async function(params) {
				const storage = packageStorage();
				const prior = await storage.get('seed');
				await storage.set('seed', params);
				console.info('seeded preview storage');
				return { params, prior: prior ?? null };
			}`,
		}
		const manifest = parseAuthoredPackageJson({
			content: sourceFiles['package.json'],
		})
		const entry = previewDispatchEntry(manifest, sourceFiles, 'app.js')!
		const config = env as unknown as Env
		const baseUrl = 'https://app.kody.test'
		const bundle = await buildKodyAppBundle({
			env: config,
			baseUrl,
			userId: orgId,
			rootPackageId: packageId,
			rootManifest: manifest,
			sourceFiles: { ...sourceFiles, [entry.entry]: entry.source },
			entryPoint: entry.entry,
		})
		const hydrated = await hydrateKodyRuntimeModules({
			env: config,
			baseUrl,
			userId: orgId,
			modules: bundle.modules,
		})
		const sealed = await persistPackagePreviewArtifact({
			env: config,
			...identity,
			...(target === 'prod' && {
				grantReviewJson: JSON.stringify({
					publisherId: orgId,
					scan: { status: 'clean', capabilities: [] },
					needs: [],
					siteRole: null,
				}),
			}),
			artifact: {
				manifest,
				bundle: { ...bundle, hydrated },
				client: null,
				sourceFiles,
				mockIntegrationApiBaseUrls: {},
				dispatch: true,
			},
		})
		const person = personIdFromStored(orgId)
		const caller: RequestContext = {
			actor: { userId: person, username: 'preview-dispatch' },
			org: { id: ownerIdFromStored(orgId), slug: 'preview-dispatch' },
			attribution: { kind: 'user', userId: person },
			membership: { role: 'owner' },
			credential: {
				kind: 'api-token',
				id: null,
				orgId: ownerIdFromStored(orgId),
				scopes: ['package:write', 'package:publish'],
			},
		}
		const dispatch = (
			input: Omit<
				Parameters<typeof dispatchPackagePreviewOnRuntime>[1]['dispatch'],
				'id'
			>,
		) =>
			dispatchPackagePreviewOnRuntime(config, {
				dispatch: { ...input, id },
				caller,
			})
		if (target === 'prod') {
			await expect(
				dispatch({ surface: 'invoke', name: 'seed' }),
			).rejects.toThrow('Preview not found.')
			const approved = await decideProdPreviewReview({
				env: config,
				id,
				caller,
				decision: {
					target,
					sourceCommit: identity.sourceCommit,
					artifactDigest: sealed!.artifact_digest!,
					decision: 'approve',
				},
			})
			const scope = {
				orgId: ownerIdFromStored(orgId),
				packageId,
				preview: { id, artifactDigest: sealed!.artifact_digest!, target },
			}
			expect(await loadPackageAppRunsAs({ env: config, scope })).toMatchObject({
				status: 'ready',
				request: { credential: { profileId: approved.preview_profile_id } },
			})
			expect(
				await loadPackageAppRunsAs({
					env: config,
					scope: {
						...scope,
						preview: { ...scope.preview, artifactDigest: '0'.repeat(64) },
					},
				}),
			).toMatchObject({ status: 'unavailable', reason: 'profile-unavailable' })
		}
		expect(
			await dispatch({
				surface: 'invoke',
				name: 'seed',
				body: '{"test":1}',
				dryRun: true,
			}),
		).toMatchObject({
			status: 'dry_run',
			handler: 'handlers/index.ts',
		})
		expect(
			await inspectPreviewStorage({ env: config, request: caller }, { id }),
		).toMatchObject({ buckets: [] })
		expect(
			await dispatch({ surface: 'invoke', name: 'seed', body: '{"test":1}' }),
		).toMatchObject({
			status: 'success',
			result: { params: { test: 1 }, prior: null },
		})
		const { buckets } = (await inspectPreviewStorage(
			{ env: config, request: caller },
			{ id },
		)) as { buckets: Array<string> }
		expect(buckets).toEqual([expect.stringContaining(`preview:${id}:`)])
		expect(
			await dispatch({
				surface: 'webhook',
				name: 'test-hook',
				body: '{"test":2}',
			}),
		).toMatchObject({
			status: 'success',
			result: {
				params: { synthetic: true, request: { json: { test: 2 } } },
				prior: { test: 1 },
			},
		})
		const event = '@preview-dispatch/demo.changed'
		expect(
			await dispatch({ surface: 'emit', name: event, body: '{"test":3}' }),
		).toMatchObject({
			status: 'success',
			result: { params: { event, synthetic: true, test: 3 } },
		})
		const pending: Array<Promise<unknown>> = []
		const accepted = await runWithDeferredWork(
			(work) => pending.push(work),
			() =>
				dispatch({
					surface: 'job',
					name: 'seed',
					body: '{"test":4}',
					noWait: true,
				}),
		)
		expect(accepted).toMatchObject({
			status: 'accepted',
			run_id: expect.any(String),
		})
		expect(pending).toHaveLength(1)
		await Promise.all(pending)
		expect(
			await readPreviewLogs({ env: config, request: caller }, { id }),
		).toMatchObject({
			runs: [
				{ surface: 'invoke', status: 'success' },
				{ surface: 'webhook', status: 'success' },
				{ surface: 'emit', status: 'success' },
				{
					surface: 'job',
					status: 'success',
					logs: [{ message: 'seeded preview storage' }],
				},
			],
		})
		if (target === 'prod') {
			await db
				.prepare(
					`UPDATE profiles SET revoked_at = ? WHERE id = (SELECT preview_profile_id FROM package_previews WHERE id = ?)`,
				)
				.bind(new Date().toISOString(), id)
				.run()
			await expect(
				dispatch({ surface: 'invoke', name: 'seed' }),
			).rejects.toThrow('Preview not found.')
		}
	},
)

test('preview assets require a live member session scoped to the separate preview host', async () => {
	silenceExpectedConsoleWarns([
		/\[worker-bundler\] createWorker\(\): This package is experimental/,
	])
	const db = env.APP_DB
	const { TEST_MIGRATIONS } = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, TEST_MIGRATIONS)
	const config = {
		...env,
		APP_BASE_URL: 'https://app.kody.test',
		PACKAGE_APP_BASE_URL: 'https://packages.isolated.test',
		SENTRY_ENVIRONMENT: 'preview',
		WRANGLER_IS_LOCAL_DEV: 'false',
	} as unknown as Env
	const email = 'preview-owner@example.com'
	const orgId = testStableUserIdFromEmail(email)
	const packageId = crypto.randomUUID()
	const sourceId = crypto.randomUUID()
	await seedAccount({ db, email, username: 'preview-owner' })
	await db.batch([
		db
			.prepare(
				`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES (?, 'relative', 'relative', 'test-client', 'https://upstream.example/token', 'https://upstream.example/v1/', 'pkce')`,
			)
			.bind(orgId),
		db
			.prepare(
				`INSERT INTO user_integrations (user_id, name, app_slug, app_owner_id)
			 VALUES (?, 'relative', 'relative', ?)`,
			)
			.bind(orgId, orgId),
	])
	await db
		.prepare(
			'INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id) VALUES (?, ?, ?, ?, ?, ?)',
		)
		.bind(packageId, orgId, '@preview-owner/demo', 'demo', '', sourceId)
		.run()
	const id = crypto.randomUUID().replaceAll('-', '')
	const build = { id, orgId, creatorUserId: orgId, sourceCommit: 'commit' }
	expect(
		await reservePackagePreview({
			db,
			...build,
			sourcePackageId: packageId,
			sourceId,
		}),
	).not.toBeNull()
	const sourceFiles = {
		'app.js': `import { waitUntil } from 'cloudflare:workers'
		import { createAuthenticatedFetch, kody } from 'kody:runtime'
		export async function handleRealtimeEvent({ event }) {
			if (event === 'connect') {
				const visitor = await kody.metaGetCurrentUser()
				return [{ type: 'subscribe', topic: visitor.org.slug + ':' + visitor.user_id }]
			}
		}
		let releaseWork
		export default {
			async fetch(request) {
				const path = new URL(request.url).pathname
				if (path === '/preview-log') {
					console.info('preview log fixture')
					return new Response(null, { status: 500 })
				}
				if (path === '/visitor') {
					const visitor = await kody.metaGetCurrentUser()
					try {
						await kody.integrationGet({ name: 'relative' })
					} catch (error) {
						return Response.json({ visitor, denied: error.message })
					}
					return new Response('Live capability unexpectedly succeeded', { status: 500 })
				}
				if (path === '/authenticated-mock-bodies') {
					try {
						const fetch = await createAuthenticatedFetch('relative')
						const url = 'https://upstream.example/v1/echo'
						const form = new FormData()
						form.set('field', 'form value')
						const responses = await Promise.all([
							fetch(new Request(url)),
							fetch(new Request(url), { method: 'HEAD' }),
							fetch('/echo', { method: 'POST', body: form }),
							fetch(new URL(url), { method: 'POST', body: new URLSearchParams({ field: 'encoded value' }) }),
							fetch(url, { method: 'POST', body: new Blob([Uint8Array.of(0, 255)], { type: 'application/octet-stream' }) }),
							fetch(new Request(url, { method: 'POST', body: Uint8Array.of(254, 1) })),
						])
						return Response.json(await Promise.all(responses.map((response) =>
							response.headers.has('x-echo-head')
								? JSON.parse(response.headers.get('x-echo-head'))
								: response.json(),
						)))
					} catch (error) {
						return new Response(error.message, { status: 500 })
					}
				}
				if (path === '/authenticated-mock') {
					try {
						const fetch = await createAuthenticatedFetch('never-configured')
						const matched = await fetch('https://upstream.example/matched')
						const fetchRelative = await createAuthenticatedFetch('relative')
						const relative = await fetchRelative('/matched?limit=1')
						let unmatched
						try {
							await fetch('https://upstream.example/unmatched')
						} catch (error) {
							unmatched = error.message
						}
						return Response.json([await matched.text(), await relative.text(), unmatched])
					} catch (error) {
						return new Response(error.message, { status: 500 })
					}
				}
				if (path === '/release-work') {
					releaseWork?.()
				} else if (path === '/wait-until') {
					waitUntil(new Promise((resolve) => {
						const fallback = setTimeout(resolve, 30_000)
						releaseWork = () => { clearTimeout(fallback); resolve() }
					}))
					return new Response(null, { status: 204 })
				}
				return new Response(request.headers.get('Cookie') ?? 'no cookies')
			},
		}`,
		'public/example.txt': 'sealed asset',
	}
	const manifest = {
		name: '@preview-owner/demo',
		exports: {},
		kody: {
			id: 'demo',
			description: 'Preview',
			app: { entry: 'app.js', assets: 'public' },
		},
	}
	const bundle = await buildKodyAppBundle({
		env: config,
		baseUrl: config.APP_BASE_URL,
		userId: orgId,
		rootPackageId: packageId,
		rootManifest: manifest,
		sourceFiles,
		entryPoint: 'app.js',
	})
	const sealed = await persistPackagePreviewArtifact({
		env: config,
		...build,
		artifact: {
			manifest,
			bundle: {
				...bundle,
				hydrated: await hydrateKodyRuntimeModules({
					env: config,
					baseUrl: config.APP_BASE_URL,
					userId: orgId,
					modules: bundle.modules,
				}),
			},
			client: null,
			mocks: {
				mainModule: 'mock.js',
				modules: {
					'mock.js': `export default { async fetch(request) {
						if (new URL(request.url).pathname === '/matched') return new Response('mocked')
						if (request.url === 'https://upstream.example/v1/matched?limit=1') return new Response('relative mock')
						if (request.url === 'https://upstream.example/v1/echo') {
							const type = request.headers.get('content-type') ?? ''
							if (request.method === 'HEAD') {
								return new Response(null, { headers: { 'x-echo-head': JSON.stringify(['HEAD', type, request.body === null ? null : await request.text()]) } })
							}
							if (type.startsWith('multipart/form-data') || type.startsWith('application/x-www-form-urlencoded')) {
								return Response.json([type.split(';')[0], (await request.formData()).get('field')])
							}
							return Response.json([request.method, type, request.body === null ? null : [...new Uint8Array(await request.arrayBuffer())]])
						}
						return Response.redirect('https://outside.example/')
					} }`,
				},
			},
			sourceFiles,
			mockIntegrationApiBaseUrls: await listOrgIntegrationApiBaseUrls({
				db,
				orgId,
			}),
		},
	})
	const origin = `https://preview---${id}.packages.isolated.test`
	const request = (cookie?: string) =>
		new Request(`${origin}/_assets/example.txt`, {
			headers: cookie ? { Cookie: cookie } : {},
		})
	expect(isRuntimeWorkerOwnedRequest(request(), config)).toBe(true)
	expect(
		await handlePackagePreviewOrigin(
			new Request(packagePreviewOpenUrl(config, id)!),
			config,
		),
	).toMatchObject({ status: 403 })
	expect(
		packagePreviewOpenUrl(
			{ ...config, PACKAGE_APP_BASE_URL: '' } as unknown as Env,
			id,
		),
	).toBeNull()
	expect(
		await handlePackagePreviewOrigin(
			new Request(`https://app.kody.test/_assets/example.txt`),
			config,
		),
	).toBeNull()
	expect(await handlePackagePreviewOrigin(request(), config)).toMatchObject({
		status: 403,
	})
	const makeCookie = async (slug: string, stableUserId = orgId) =>
		(
			await createPackageAppSessionCookie({
				env: config,
				session: { stableUserId, username: orgId },
				slug,
				secure: true,
				expiresAt: Date.now() + 60_000,
			})
		)[0]!.split(';')[0]!
	const slug = `preview---${id}`
	expect(
		await handlePackagePreviewOrigin(request(await makeCookie('demo')), config),
	).toMatchObject({ status: 403 })
	const outsider = 'preview-outsider@example.com'
	await seedAccount({ db, email: outsider, username: 'preview-outsider' })
	expect(
		await handlePackagePreviewOrigin(
			request(await makeCookie(slug, testStableUserIdFromEmail(outsider))),
			config,
		),
	).toMatchObject({ status: 403 })
	const cookie = await makeCookie(slug)
	expect(
		await handlePackagePreviewOrigin(
			new Request(origin, {
				method: 'POST',
				headers: { Cookie: cookie, Origin: 'https://app.kody.test' },
			}),
			config,
		),
	).toMatchObject({ status: 403 })
	const served = await handlePackagePreviewOrigin(request(cookie), config)
	expect(served?.status).toBe(200)
	expect(served?.headers.get('X-Robots-Tag')).toBe('noindex')
	expect(await served?.text()).toBe('sealed asset')
	const person = personIdFromStored(orgId)
	const caller: RequestContext = {
		actor: { userId: person, username: 'preview-owner' },
		org: { id: ownerIdFromStored(orgId), slug: 'preview-owner' },
		attribution: { kind: 'user', userId: person },
		membership: { role: 'owner' },
		credential: {
			kind: 'api-token',
			id: null,
			orgId: ownerIdFromStored(orgId),
			scopes: ['package:write'],
		},
	}
	const controlFetch = (path: string, requestCaller = caller) =>
		fetchPackagePreview(config, requestCaller, { id, path, method: 'GET' })
	expect(await controlFetch('/_assets/example.txt')).toMatchObject({
		status: 200,
		body: 'sealed asset',
		url: `${origin}/_assets/example.txt`,
	})
	await expect(controlFetch('//outside.example/')).rejects.toThrow(
		'requires a path',
	)
	await expect(
		controlFetch('/_assets/example.txt', {
			...caller,
			credential: { ...caller.credential, scopes: ['package:read'] },
		}),
	).rejects.toThrow('This credential is not scoped for package:write')
	expect(await controlFetch('/preview-log')).toMatchObject({ status: 500 })
	await expect
		.poll(async () => {
			const { runs } = await readPreviewLogs(
				{ env: config, request: caller },
				{ id },
			)
			return runs
		})
		.toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					status: 'error',
					surface: 'app_fetch',
					logs: [{ level: 'info', message: 'preview log fixture' }],
				}),
			]),
		)
	const app = await handlePackagePreviewOrigin(
		new Request(origin, {
			headers: { Cookie: `${cookie}; unrelated=not-visible` },
		}),
		config,
	)
	const body = await app?.text()
	expect({ status: app?.status, body }).toEqual({
		status: 200,
		body: 'no cookies',
	})
	expect(body).toBe('no cookies')
	const memberIdentity = await handlePackagePreviewOrigin(
		new Request(origin + '/visitor', {
			headers: {
				Cookie: cookie,
				'X-Kody-Visitor': JSON.stringify({
					userId: 'forged',
					username: 'forged',
				}),
			},
		}),
		config,
	)
	expect(memberIdentity?.status).toBe(200)
	expect(await memberIdentity?.json()).toMatchObject({
		visitor: {
			user_id: orgId,
			email: '',
			org: { slug: 'preview-owner' },
			scopes: [],
			profile: null,
		},
		denied: 'This operation is unavailable in mock previews.',
	})
	const fetchApp = (path: string) =>
		handlePackagePreviewOrigin(
			new Request(origin + path, { headers: { Cookie: cookie } }),
			config,
		)
	await db
		.prepare(
			"UPDATE user_integrations SET deleted_at = ? WHERE user_id = ? AND name = 'relative'",
		)
		.bind(new Date().toISOString(), orgId)
		.run()
	const mocked = await fetchApp('/authenticated-mock')
	expect({ status: mocked?.status, body: await mocked?.text() }).toEqual({
		status: 200,
		body: JSON.stringify([
			'mocked',
			'relative mock',
			'No mock matched this preview request.',
		]),
	})
	const mockedBodies = await fetchApp('/authenticated-mock-bodies')
	const bodies = await mockedBodies?.text()
	expect(mockedBodies?.status, bodies).toBe(200)
	expect(JSON.parse(bodies ?? '')).toEqual([
		['GET', '', null],
		['HEAD', '', null],
		['multipart/form-data', 'form value'],
		['application/x-www-form-urlencoded', 'encoded value'],
		['POST', 'application/octet-stream', [0, 255]],
		['POST', '', [254, 1]],
	])
	const findPendingVisits = async () =>
		(
			await db
				.prepare(
					'SELECT nonce, work_pending, response_done FROM package_app_visits WHERE work_pending = 1',
				)
				.all<{ nonce: string; work_pending: number; response_done: number }>()
		).results
	const previousVisits = new Set(
		(await findPendingVisits()).map(({ nonce }) => nonce),
	)
	const pendingWork = async () =>
		(await findPendingVisits()).find(
			({ nonce }) => !previousVisits.has(nonce),
		) ?? null
	try {
		expect((await fetchApp('/wait-until'))?.status).toBe(204)
		await expect.poll(pendingWork, { timeout: 5000 }).toMatchObject({
			work_pending: 1,
			response_done: 1,
		})
	} finally {
		await (await fetchApp('/release-work'))?.text()
	}
	await expect.poll(pendingWork, { timeout: 5000 }).toBeNull()
	const connect = (callerOrigin = origin) =>
		handlePackagePreviewOrigin(
			new Request(`${origin}/ws`, {
				headers: { Cookie: cookie, Upgrade: 'websocket', Origin: callerOrigin },
			}),
			config,
		)
	expect((await connect('https://app.kody.test'))?.status).toBe(403)
	const upgrade = await connect()
	expect(upgrade?.status).toBe(101)
	upgrade?.webSocket?.accept()
	try {
		const realtime = packageRealtimeSessionRpc({
			env: config,
			userId: ownerIdFromStored(orgId),
			packageId,
			kodyId: 'demo',
			sourceId,
			baseUrl: config.APP_BASE_URL,
			preview: { id, artifactDigest: sealed!.artifact_digest!, origin },
		})
		expect((await realtime.listSessions()).sessions).toMatchObject([
			{
				anonymous: false,
				topics: [`preview-owner:${orgId}`],
				visitor: { userId: orgId, role: 'owner' },
			},
		])
	} finally {
		upgrade?.webSocket?.close()
	}
	await revokePackagePreview({ db, id, orgId })
	expect((await connect())?.status).toBe(404)
	expect(
		await handlePackagePreviewOrigin(request(cookie), config),
	).toMatchObject({ status: 404 })
	const namespace = env.PACKAGE_REALTIME_SESSION
	const stub = namespace.get(
		namespace.idFromName(
			packageRealtimeSessionDurableObjectName({
				userId: ownerIdFromStored(orgId),
				packageId: `preview:${id}`,
			}),
		),
	)
	const stored = () =>
		runInDurableObject(
			stub,
			async (_instance, state) => (await state.storage.list()).size,
		)
	expect(await stored()).toBeGreaterThan(0)
	expect(
		await purgePackagePreviews(config, new Date(Date.now() + 6 * 60_000)),
	).toMatchObject({ failures: 0 })
	expect(await stored()).toBe(0)
})

test('a preview renders its app and its MCP app through the generic shell', async () => {
	silenceExpectedConsoleWarns([
		/\[worker-bundler\] createWorker\(\): This package is experimental/,
	])
	const db = env.APP_DB
	const { TEST_MIGRATIONS } = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, TEST_MIGRATIONS)
	const config = {
		...env,
		APP_BASE_URL: 'https://app.kody.test',
		PACKAGE_APP_BASE_URL: 'https://packages.isolated.test',
		SENTRY_ENVIRONMENT: 'preview',
		WRANGLER_IS_LOCAL_DEV: 'false',
	} as unknown as Env
	const email = 'shell-preview-owner@example.com'
	const orgId = testStableUserIdFromEmail(email)
	const packageId = crypto.randomUUID()
	const sourceId = crypto.randomUUID()
	await seedAccount({ db, email, username: 'shell-preview-owner' })
	await db
		.prepare(
			'INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id) VALUES (?, ?, ?, ?, ?, ?)',
		)
		.bind(packageId, orgId, '@shell-preview-owner/demo', 'demo', '', sourceId)
		.run()
	const id = crypto.randomUUID().replaceAll('-', '')
	const build = { id, orgId, creatorUserId: orgId, sourceCommit: 'commit' }
	expect(
		await reservePackagePreview({
			db,
			...build,
			sourcePackageId: packageId,
			sourceId,
		}),
	).not.toBeNull()
	const sourceFiles = {
		'app.js': `export default { fetch: () => new Response('portal') }`,
		'board.js': `export default function mount({ root, data }) {
			root.textContent = 'board ' + JSON.stringify(data)
		}`,
	}
	const manifest = parseAuthoredPackageJson({
		content: JSON.stringify({
			name: '@shell-preview-owner/demo',
			exports: {},
			kody: {
				id: 'demo',
				description: 'Preview',
				app: {
					default: { entry: 'app.js' },
					board: { type: 'mcp', client: 'board.js' },
				},
			},
		}),
	})
	const bundle = await buildKodyAppBundle({
		env: config,
		baseUrl: config.APP_BASE_URL,
		userId: orgId,
		rootPackageId: packageId,
		rootManifest: manifest,
		sourceFiles,
		entryPoint: 'app.js',
	})
	await persistPackagePreviewArtifact({
		env: config,
		...build,
		artifact: {
			manifest,
			bundle: {
				...bundle,
				hydrated: await hydrateKodyRuntimeModules({
					env: config,
					baseUrl: config.APP_BASE_URL,
					userId: orgId,
					modules: bundle.modules,
				}),
			},
			client: null,
			mocks: null,
			sourceFiles,
			mockIntegrationApiBaseUrls: [],
		},
	})
	const origin = `https://preview---${id}.packages.isolated.test`
	const cookie = (
		await createPackageAppSessionCookie({
			env: config,
			session: { stableUserId: orgId, username: orgId },
			slug: `preview---${id}`,
			secure: true,
			expiresAt: Date.now() + 60_000,
		})
	)[0]!.split(';')[0]!
	const get = async (path: string) =>
		(await handlePackagePreviewOrigin(
			new Request(`${origin}${path}`, { headers: { Cookie: cookie } }),
			config,
		))!

	const serverApp = await get('/-/mcp-app-preview')
	expect(serverApp.status).toBe(200)
	const serverHost = await serverApp.text()
	expect(serverHost).toContain('<iframe id="shell"')
	expect(serverHost).toContain('"frameUrl":"/"')
	expect(await (await get('/')).text()).toBe('portal')

	const mcpApp = await get(
		`/-/mcp-app-preview?app=board&data=${encodeURIComponent('{"n":1}')}`,
	)
	expect(mcpApp.status).toBe(200)
	const mcpHost = await mcpApp.text()
	const moduleUrl = /"moduleUrl":"([^"]+)"/.exec(mcpHost)?.[1]
	expect(moduleUrl).toMatch(
		new RegExp(`^${origin}/-/mcp-app-preview/client/board/`),
	)
	expect(mcpHost).toContain('"data":{"n":1}')
	const module = await get(new URL(moduleUrl!).pathname)
	expect(module.status).toBe(200)
	expect(module.headers.get('Content-Type')).toContain('text/javascript')
	expect(await module.text()).toContain('board ')

	expect((await get('/-/mcp-app-preview?app=missing')).status).toBe(404)
})
