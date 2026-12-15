import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { expect, test } from 'vitest'
import type { AppCompute } from '../../packages/worker/src/app-compute-worker.ts'
import type { RuntimeWorkerService } from '../../packages/worker/src/runtime-worker.ts'
import { bundleModules } from './worker-skew.ts'

const root = process.env.KODY_TEST_APP_RELEASE_BUNDLE
const fixtureOwnerId = 'app-fixture-owner'
const fixturePackageId = 'app-fixture-package'
const fixtureProfileId = 'app-fixture-profile'
const fixtureCapability = 'metaListCapabilities'
const movedCapability = 'orgMemberList'

async function seedCapabilityApp(db: D1Database) {
	const migrations = await readD1Migrations(
		fileURLToPath(new URL('../../packages/worker/migrations', import.meta.url)),
	)
	for (const migration of migrations) {
		await db.batch(migration.queries.map((query) => db.prepare(query)))
	}
	await db.batch([
		db
			.prepare(`INSERT INTO users (stable_user_id, personal_org_id, username, email, password_hash)
			VALUES (?, ?, 'app-fixture', 'app-fixture@example.test', 'not-a-password')`)
			.bind(fixtureOwnerId, fixtureOwnerId),
		db
			.prepare(`INSERT INTO orgs (id, slug, created_at, updated_at)
			VALUES (?, 'app-fixture', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
			.bind(fixtureOwnerId),
		db
			.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES (?, ?, 'owner', CURRENT_TIMESTAMP)`)
			.bind(fixtureOwnerId, fixtureOwnerId),
		db
			.prepare(`INSERT INTO profiles
			(id, org_id, acting_user_id, package_app_id, name, depth, created_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, 'App fixture', 1, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
			.bind(
				fixtureProfileId,
				fixtureOwnerId,
				fixtureOwnerId,
				fixturePackageId,
				fixtureOwnerId,
			),
		db
			.prepare(`INSERT INTO package_app_authority
			(package_id, owner_id, published_by_person_id, profile_id, updated_at)
			VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`)
			.bind(fixturePackageId, fixtureOwnerId, fixtureOwnerId, fixtureProfileId),
		db
			.prepare(`INSERT INTO grants
			(id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
			VALUES ('app-fixture-grant', ?, 'org', ?, 'profile', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
			.bind(fixtureOwnerId, fixtureOwnerId, fixtureProfileId, fixtureOwnerId),
		db.prepare(`INSERT INTO grant_permissions (grant_id, permission)
			VALUES ('app-fixture-grant', 'member:read')`),
	])
}

function capabilityAppFixtureModule(frontDir: string) {
	return {
		type: 'ESModule' as const,
		path: frontDir + '/capability-app-fixture.js',
		contents: `
import front from './package-app-front.js'
export * from './package-app-front.js'

export default {
	fetch(request, env, ctx) {
		if (new URL(request.url).pathname !== '/fixture-app/')
			return front.fetch(request, env, ctx)
		const child = env.APP_LOADER.get('fixture-app', () => ({
			compatibilityDate: '2026-10-01',
			mainModule: 'app.js',
			globalOutbound: null,
			env: { KODY_RUNTIME: ctx.exports.PackageAppRuntimeBridge({ props: {
				baseUrl: 'https://fixture.test',
				userId: ${JSON.stringify(fixtureOwnerId)},
				orgSlug: 'app-fixture',
				packageId: ${JSON.stringify(fixturePackageId)},
				packageStorageGrantIds: [${JSON.stringify(fixturePackageId)}],
				declaredCapabilities: ${JSON.stringify([fixtureCapability, movedCapability])},
			} }) },
			modules: { 'app.js': ${JSON.stringify(`
export default {
	async fetch(_request, env) {
		const result = await env.KODY_RUNTIME.settle('callCapability', [
			{ name: ${JSON.stringify(fixtureCapability)}, args: { domain: 'meta' } },
		])
		if (!result.ok) return new Response(String(result.error), { status: 500 })
		const moved = await env.KODY_RUNTIME.settle('callCapability', [
			{ name: ${JSON.stringify(movedCapability)}, args: {} },
		])
		if (!moved.ok) return new Response(String(moved.error), { status: 500 })
		return Response.json({ meta: result.value, moved: moved.value })
	},
}
`)} },
		}))
		return child.getEntrypoint().fetch(request)
	},
}
`,
	}
}

test.skipIf(!root).each([true, false])(
	'the built front dispatches to the expected handlers (canary: %s)',
	async (canary) => {
		const frontDir = root + '/front'
		const frontModules = await bundleModules(frontDir, 'package-app-front.js')
		expect(
			frontModules.some(({ path }) =>
				path.endsWith('/mcp/capabilities/capability-manifest.generated.mjs'),
			),
		).toBe(false)
		expect(
			frontModules.some(({ path }) => path.endsWith('/guide-catalog.mjs')),
		).toBe(false)
		const common = {
			compatibilityDate: '2026-10-01',
			compatibilityFlags: ['nodejs_compat'],
		}
		const mf = new Miniflare(
			convertV4MiniflareOptions({
				workers: [
					{
						...common,
						name: 'front',
						modules: canary
							? frontModules
							: [capabilityAppFixtureModule(frontDir), ...frontModules],
						modulesRoot: frontDir,
						...(!canary && {
							d1Databases: { APP_DB: 'capability-app-db' },
							workerLoaders: { APP_LOADER: {} },
						}),
						bindings: {
							PACKAGE_APP_COMPUTE_CANARY: String(canary),
							SENTRY_ENVIRONMENT: 'production',
							APP_COMMIT_SHA: 'tested',
							APP_BASE_URL: 'https://fixture.test',
							PACKAGE_APP_BASE_URL: 'https://fixture-apps.test',
							...(!canary ? { COOKIE_SECRET: 'fixture-cookie' } : {}),
						},
						serviceBindings: {
							APP_COMPUTE: { name: 'compute', entrypoint: 'AppCompute' },
							...(!canary && {
								RUNTIME_WORKER: {
									name: 'runtime',
									entrypoint: 'RuntimeWorkerService',
								},
							}),
						},
					},
					{
						...common,
						name: 'compute',
						modules: await bundleModules(
							root + '/compute',
							'app-compute-worker.js',
						),
						modulesRoot: root + '/compute',
						kvNamespaces: ['BUNDLE_ARTIFACTS_KV'],
						r2Buckets: ['PACKAGE_WASM'],
					},
					...(!canary
						? [
								{
									...common,
									name: 'runtime',
									modules: await bundleModules(
										root + '/runtime',
										'runtime-worker.js',
									),
									modulesRoot: root + '/runtime',
									d1Databases: { APP_DB: 'capability-app-db' },
								},
							]
						: []),
				],
			}),
		)
		try {
			const response = await mf.dispatchFetch(
				'https://fixture.test/__runtime/health',
			)
			expect(response.status).toBe(200)
			expect(await response.json()).toMatchObject({
				status: 'ok',
				commitSha: 'tested',
				cookieSecretConfigured: !canary,
			})
			if (!canary) {
				const { RUNTIME_WORKER } = await mf.getBindings<{
					RUNTIME_WORKER: Service<RuntimeWorkerService>
				}>('front')
				expect(
					(await RUNTIME_WORKER.readBuiltinCapabilityManifest())
						.capabilityManifest.domains.length,
				).toBeGreaterThan(0)
				expect(
					await RUNTIME_WORKER.invokePackageAppCapability({
						name: 'not-a-capability',
						args: {},
						callerContext: {
							baseUrl: 'https://fixture.test',
							executionOrigin: undefined,
							storageContext: null,
							repoContext: null,
							request: null,
						},
						boundPackageId: null,
						packageStorageGrantIds: [],
						prodPreview: false,
					}),
				).toEqual({ ok: true, value: { found: false } })
				await seedCapabilityApp(await mf.getD1Database('APP_DB', 'front'))
				const app = await mf.dispatchFetch('https://fixture.test/fixture-app/')
				const body = await app.text()
				expect(app.status, body).toBe(200)
				expect(JSON.parse(body)).toMatchObject({
					meta: {
						capabilities: expect.arrayContaining([
							expect.objectContaining({ name: fixtureCapability }),
						]),
					},
					moved: { members: [{ user_id: fixtureOwnerId, role: 'owner' }] },
				})
			}
			if (canary) {
				expect(
					(await mf.dispatchFetch('https://fixture.test/packages/test')).status,
				).toBe(404)
			}
			const hostHealth = await mf.dispatchFetch(
				'https://fixture-user.fixture-apps.test/-/health?format=json',
			)
			expect(hostHealth.status).toBe(canary ? 404 : 200)
			if (!canary)
				expect(hostHealth.headers.get('X-App-Commit-Sha')).toBe('tested')
			if (!canary) {
				const { APP_COMPUTE } = await mf.getBindings<{
					APP_COMPUTE: Service<AppCompute>
				}>('front')
				expect(
					await APP_COMPUTE.readGuideBody('package_authoring', false),
				).toMatch(/^#/)
				await expect(
					(async () =>
						await APP_COMPUTE.readGuideBody('admin_events', false))(),
				).rejects.toThrow('Guide missing from compute catalog.')
				const guides = await APP_COMPUTE.rankGuideSections(
					'package authoring',
					['package_authoring', 'nonexistent-guide', 'admin_events'],
					false,
				)
				expect(guides).toHaveLength(3)
				expect(guides[0]?.sectionScore).toBeGreaterThan(0)
				expect(guides[1]).toMatchObject({ matched: false, sectionScore: 0 })
				expect(guides[2]).toEqual(guides[1])
				const fileId = '918ee113-0673-4bae-9661-2a53c5587943'
				const pptx = new Uint8Array(
					await readFile(
						new URL('../../e2e/fixtures/files/launch.pptx', import.meta.url),
					),
				)
				const powerpoint = await APP_COMPUTE.importPowerPoint(
					fileId,
					new Response(pptx).body!,
				)
				expect(powerpoint.ok).toBe(true)
				if (powerpoint.ok) {
					expect(await new Response(powerpoint.value).json()).toMatchObject({
						presentation: {
							slides: [{ title: 'Launch review' }, { title: 'Next steps' }],
						},
					})
				}
				await expect(
					APP_COMPUTE.importPowerPoint(fileId, new Response('invalid').body!),
				).resolves.toEqual({
					ok: false,
					message: 'Invalid ZIP archive.',
				})
				const hyperframes = await APP_COMPUTE.importHyperFrames(
					fileId,
					Response.json({
						html: '<div data-composition-id="intro" data-label="Welcome"></div><script type="application/hyperframes-slideshow+json">{"slides":[{"sceneId":"intro","fragments":[0]}]}</script>',
					}).body!,
				)
				expect(hyperframes.ok).toBe(true)
				if (hyperframes.ok) {
					expect(await new Response(hyperframes.value).json()).toMatchObject({
						presentation: { slides: [{ title: 'Welcome', sceneId: 'intro' }] },
					})
				}
			}
		} finally {
			await mf.dispose()
		}
	},
	30_000,
)
