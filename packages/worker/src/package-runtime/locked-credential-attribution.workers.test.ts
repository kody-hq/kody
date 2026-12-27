import {
	personIdFromStored,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { env, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { afterEach, expect, test, vi } from 'vitest'
import {
	saveSecret,
	setSecretAllowedHosts,
	setSecretAllowedPackages,
} from '#worker/secrets/service.ts'
import { ensureCreditWalletTestSchema } from '#worker/billing/test-schema.ts'
import { reportedCallerHeader } from '#worker/credentials/reported-caller.ts'
import { ensurePersonalOrg } from '#worker/orgs/provision.ts'
import { executeJobOnce } from '#worker/jobs/service.ts'
import type { JobRecord } from '#worker/jobs/types.ts'
import { seedPackageAppPublisherProfile } from '#worker/test-support/package-app-publisher-profile.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import {
	buildPackageAppWorker,
	createPackageAppCallerContext,
} from './package-app.ts'
import { withPackageAppVisitTicket } from './package-app-visit-ticket.ts'
import { bundleArtifactSha256 } from './published-bundle-artifact-persist.ts'
import {
	buildPackageAppWorkerTemplateKvKey,
	persistPublishedSourceSnapshot,
	readPublishedBundleArtifact,
} from './published-runtime-artifacts.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import {
	runSql,
	ensureSecretAuthorityTestSchema,
	insertSavedPackage,
	publishForkedPackage,
	manifest,
	publishGrokBotWake,
	createCallerContext,
	runModule,
	DUMMY_SECRET,
	installFakeUpstream,
	fetchingWake,
	pathsCarrying,
} from './package-credential-boundary.test-support.ts'

/**
 * A user credential with a non-empty allowed-packages list is usable only by
 * the code of a package on that list. Calls into such a package work from
 * any caller; a request made by other code in the same run is refused.
 * Dummy secrets and a stubbed upstream only.
 */

async function provisionTestUser(userId: string, username: string) {
	await ensureUsersTestSchema({ db: env.APP_DB })
	await env.APP_DB.prepare(
		`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
		 VALUES (?, ?, 'hash', ?, ?)`,
	)
		.bind(username, `${username}@example.com`, userId, userId)
		.run()
	await ensurePersonalOrg(env.APP_DB, { stableUserId: userId, username })
}

afterEach(() => {
	vi.unstubAllGlobals()
})

async function setupA(wakeSource: string) {
	silenceIncidentalRuntimeWarnings()
	await ensureSecretAuthorityTestSchema()
	const userId = `user-${crypto.randomUUID()}`
	await provisionTestUser(userId, `wt-${userId.slice(-12)}`)
	const wake = await publishGrokBotWake(userId, wakeSource)
	const storageContext = {
		sessionId: null,
		appId: null,
		packageId: wake.packageId,
		storageId: wake.packageId,
	}
	await saveSecret({
		env,
		userId: ownerIdFromStored(userId),
		scope: 'package',
		name: 'wakeToken',
		value: DUMMY_SECRET,
		storageContext,
		audit: null,
	})
	await setSecretAllowedHosts({
		env,
		userId: ownerIdFromStored(userId),
		scope: 'package',
		name: 'wakeToken',
		allowedHosts: ['upstream.example.com'],
		storageContext,
		audit: null,
	})
	return { userId, wake }
}

async function publishApp(userId: string, appSource: string) {
	const unique = crypto.randomUUID()
	const savedPackage = {
		id: `pkg-${unique}`,
		kodyId: 'dependent-app',
		name: '@kentcdodds/dependent-app',
		sourceId: `source-${unique}`,
		publishedCommit: `commit-${unique}`,
		manifestPath: 'package.json',
		sourceRoot: '/',
	}
	const sourceFiles = {
		'package.json': manifest(
			'@kentcdodds/dependent-app',
			{
				id: 'dependent-app',
				description: 'Dependent app',
				dependencies: {
					'@kentcdodds/grok-bot': '*',
					'@kentcdodds/imported-b': '*',
				},
				app: { entry: 'src/app.ts' },
			},
			{ exports: {} },
		),
		'src/app.ts': appSource,
	}
	const source = await insertSavedPackage({
		userId,
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
		name: savedPackage.name,
		sourceId: savedPackage.sourceId,
		publishedCommit: savedPackage.publishedCommit,
	})
	await runSql(
		`UPDATE saved_packages SET has_app = 1 WHERE id = ?`,
		savedPackage.id,
	)
	await seedPackageAppPublisherProfile({
		db: env.APP_DB,
		orgId: userId,
		packageId: savedPackage.id,
		publisherId: userId,
		credentials: ['wakeToken', 'locked'],
	})
	await persistPublishedSourceSnapshot({
		env,
		userId,
		source,
		snapshot: { files: sourceFiles },
	})
	return { savedPackage, source, sourceFiles }
}

async function fetchApp(
	userId: string,
	published: Awaited<ReturnType<typeof publishApp>>,
	// The built worker is cached per serving name, so a second name reads
	// the stored bundle again.
	servingPrefix = 'wt',
) {
	const { savedPackage, source, sourceFiles } = published
	const username = `${servingPrefix}-${userId.slice(-12)}`
	const callerContext = await createPackageAppCallerContext({
		baseUrl: 'https://kody.dev',
		owner: {
			userId: ownerIdFromStored(userId),
			username,
			email: 'worker@example.com',
		},
		visitor: {
			userId: personIdFromStored(userId),
			username,
			role: 'owner',
		},
		packageId: savedPackage.id,
	})
	const seen = installFakeUpstream()
	const appWorker = await buildPackageAppWorker({
		env,
		baseUrl: 'https://kody.dev',
		userId: ownerIdFromStored(userId),
		surface: 'app_fetch',
		savedPackage,
		source,
		sourceFiles,
		waitUntil: (promise) => {
			void promise.catch(() => {})
		},
		runtime: { callerContext, servingUsername: username },
	})
	const entrypoint = appWorker.stub.getEntrypoint(appWorker.entrypointName)
	const response = await entrypoint.fetch(
		withPackageAppVisitTicket(
			new Request(`https://${username}.packages.isolated.test/`),
			appWorker.visit.ticket,
		),
	)
	const text = await response.text()
	return { seen, status: response.status, text }
}

async function serveApp(
	userId: string,
	appSource: string,
	afterPublish?: (appPackageId: string) => Promise<void>,
) {
	const published = await publishApp(userId, appSource)
	await afterPublish?.(published.savedPackage.id)
	return await fetchApp(userId, published)
}

const LOCKED = 'dummy-locked-user-secret-1111'

async function publishImported(userId: string, source: string) {
	return await publishForkedPackage({
		userId,
		name: '@kentcdodds/imported-b',
		kodyId: 'imported-b',
		sourceFiles: {
			'package.json': manifest(
				'@kentcdodds/imported-b',
				{
					id: 'imported-b',
					description: 'Imported helper',
					credentials: {
						locked: { kind: 'secret', description: 'Locked credential.' },
					},
				},
				{ exports: { './run': './src/run.ts' } },
			),
			'src/run.ts': source,
		},
		exports: [{ artifactName: './run', entryPoint: 'src/run.ts' }],
	})
}

async function setupLocked() {
	const { userId, wake } = await setupA(fetchingWake)
	const owner = ownerIdFromStored(userId)
	await saveSecret({
		env,
		userId: owner,
		scope: 'user',
		name: 'locked',
		value: LOCKED,
		storageContext: null,
		audit: null,
	})
	await setSecretAllowedHosts({
		env,
		userId: owner,
		scope: 'user',
		name: 'locked',
		allowedHosts: ['upstream.example.com'],
		storageContext: null,
		audit: null,
	})
	await setSecretAllowedPackages({
		env,
		userId: owner,
		scope: 'user',
		name: 'locked',
		allowedPackages: [wake.packageId],
		storageContext: null,
		audit: null,
	})
	return { userId, wake }
}

const lockedHeaders = `{ headers: { Authorization: 'Bearer {{secret:locked}}' } }`

/** Returns the upstream status, or the refusal message. */
function attempt(fetchExpression: string, path: string) {
	return `(async () => {
	try {
		const r = await ${fetchExpression}('https://upstream.example.com${path}', ${lockedHeaders})
		return r.status
	} catch (e) {
		return String(e?.message ?? e)
	}
})()`
}

async function publishLockedPackage(userId: string) {
	const locked = await publishForkedPackage({
		userId,
		name: '@kentcdodds/locked-a',
		kodyId: 'locked-a',
		sourceFiles: {
			'package.json': manifest(
				'@kentcdodds/locked-a',
				{
					id: 'locked-a',
					description: 'Uses the locked credential',
					credentials: {
						locked: { kind: 'secret', description: 'Test credential.' },
					},
				},
				{ exports: { './call': './src/call.ts' } },
			),
			'src/call.ts': `export default async function call(path = '/via/locked-a') {
	const r = await fetch('https://upstream.example.com' + path, ${lockedHeaders})
	const viaGlobal = await globalThis.fetch('https://upstream.example.com' + path + '/global', ${lockedHeaders})
	return [r.status, viaGlobal.status]
}`,
		},
		exports: [{ artifactName: './call', entryPoint: 'src/call.ts' }],
	})
	await setSecretAllowedPackages({
		env,
		userId: ownerIdFromStored(userId),
		scope: 'user',
		name: 'locked',
		allowedPackages: [locked.packageId],
		storageContext: null,
		audit: null,
	})
	return locked
}

async function refusalRows(userId: string) {
	await vi.waitFor(
		async () => {
			const { results } = await env.APP_DB.prepare(
				`SELECT kind, surface, run_package_id, observations
			 FROM credential_attribution_log WHERE owner_id = ?`,
			)
				.bind(userId)
				.all()
			expect(results.length).toBeGreaterThan(0)
		},
		{ timeout: 10_000, interval: 250 },
	)
	const { results } = await env.APP_DB.prepare(
		`SELECT kind, surface, pattern, credential_name, run_package_id, observations
		 FROM credential_attribution_log WHERE owner_id = ?
		 ORDER BY kind, surface`,
	)
		.bind(userId)
		.all<{
			kind: string
			surface: string
			pattern: string
			credential_name: string
			run_package_id: string
			observations: number
		}>()
	return results
}

const refused = expect.stringMatching(
	/was refused: it is locked to package "[^"]+", so only the code of a listed package can use it/,
)

test('shared fetch authorization is independent of reported caller metadata', async () => {
	const { userId, wake } = await setupLocked()
	const gateway = workerExports.KodyFetchGateway({
		props: {
			userId: ownerIdFromStored(userId),
			baseUrl: 'https://kody.dev',
			request: createCallerContext(userId).request,
			email: null,
			storageContext: null,
			grantedSecretAuthorityPackageIds: [wake.packageId],
			reportedCallerModules: {
				'caller.js': {
					packageId: wake.packageId,
					sourceId: wake.sourceId,
					publishedCommit: 'a'.repeat(40),
				},
			},
		},
	})
	const results = []
	for (const report of [
		null,
		'caller.js',
		'https://other.example/path',
		'unloaded.js',
	]) {
		const headers = new Headers({
			Authorization: 'Bearer {{secret:locked}}',
			'X-Private-Test-Header': 'private-header-marker',
		})
		if (report) headers.set(reportedCallerHeader, report)
		const response = await gateway.fetch(
			'https://upstream.example.com/private-url-marker',
			{
				headers,
				method: 'POST',
				body: 'private-body-marker',
			},
		)
		results.push({ status: response.status, body: await response.text() })
	}
	expect(results[0]?.body).toContain('it is locked to package')
	expect(results).toEqual(Array(4).fill(results[0]))
	await vi.waitFor(
		async () => {
			const { results: rows } = await env.APP_DB.prepare(
				'SELECT * FROM credential_attribution_callers WHERE owner_id = ? ORDER BY observations',
			)
				.bind(userId)
				.all()
			expect(rows).toMatchObject([
				{ reported_caller_module: 'caller.js', observations: 1 },
				{ reported_caller_module: '', observations: 3 },
			])
			const log = JSON.stringify(rows)
			expect(log).not.toMatch(
				/https:\/\/|private-(header|url|body)-marker|Bearer|\{\{secret|unloaded\.js/,
			)
			expect(log).not.toContain(LOCKED)
		},
		{ timeout: 10_000, interval: 250 },
	)
})

test(
	'ad hoc code with no imports cannot use a locked credential directly',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		await publishLockedPackage(userId)
		const seen = installFakeUpstream()
		const run = await runModule(userId, {
			'entry.ts': `export default async function main() {
	return {
		free: await ${attempt('fetch', '/via/adhoc-free')},
		global: await ${attempt('globalThis.fetch', '/via/adhoc-global')},
	}
}`,
		})
		expect(run.error).toBeUndefined()
		expect(run.result).toEqual({ free: refused, global: refused })
		expect(pathsCarrying(seen, LOCKED)).toEqual([])
		expect(await refusalRows(userId)).toEqual([
			{
				kind: 'ad_hoc',
				surface: 'hosted',
				pattern: 'shared_fetch',
				credential_name: 'locked',
				run_package_id: '',
				observations: 2,
			},
		])
	},
)

test(
	'a call into the locked package works from ad hoc code and from another package',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		await publishLockedPackage(userId)
		await publishImported(
			userId,
			`import call from 'kody:@kentcdodds/locked-a/call'
export default async function run() {
	return await call('/via/locked-a-from-b')
}`,
		)
		const seen = installFakeUpstream()
		const run = await runModule(userId, {
			'entry.ts': `import call from 'kody:@kentcdodds/locked-a/call'
import run from 'kody:@kentcdodds/imported-b/run'
export default async function main() {
	return { direct: await call(), viaB: await run() }
}`,
		})
		expect(run.error).toBeUndefined()
		expect(run.result).toEqual({ direct: [200, 200], viaB: [200, 200] })
		expect(pathsCarrying(seen, LOCKED).sort()).toEqual([
			'GET /via/locked-a',
			'GET /via/locked-a-from-b',
			'GET /via/locked-a-from-b/global',
			'GET /via/locked-a/global',
		])
		await new Promise((resolve) => setTimeout(resolve, 1_500))
		const { results } = await env.APP_DB.prepare(
			`SELECT kind FROM credential_attribution_log WHERE owner_id = ?`,
		)
			.bind(userId)
			.all()
		expect(results).toEqual([])
	},
)

test(
	'an imported package that is not on the list cannot use the locked credential',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		await publishLockedPackage(userId)
		await publishImported(
			userId,
			`export default async function run() {
	const shared = globalThis
	return {
		free: await ${attempt('fetch', '/via/b-free')},
		global: await ${attempt('globalThis.fetch', '/via/b-global')},
		self: await ${attempt('self.fetch', '/via/b-self')},
		alias: await ${attempt('shared.fetch', '/via/b-alias')},
		reflect: await ${attempt("Reflect.get(globalThis, 'fetch')", '/via/b-reflect')},
		indirect: await ${attempt("(0, eval)('fetch')", '/via/b-eval')},
		constructed: await ${attempt("new Function('return fetch')()", '/via/b-function')},
	}
}`,
		)
		const seen = installFakeUpstream()
		const run = await runModule(userId, {
			'entry.ts': `import run from 'kody:@kentcdodds/imported-b/run'
export default async function main() { return await run() }`,
		})
		expect(run.error).toBeUndefined()
		const notOnList = expect.stringContaining('does not include this package')
		const noStringEvaluation = expect.stringContaining(
			'Code generation from strings disallowed',
		)
		expect(run.result).toEqual({
			free: notOnList,
			// Direct reads carry this package's identity even though the
			// module also aliases globalThis. The alias itself stays unbound.
			global: notOnList,
			self: notOnList,
			alias: refused,
			reflect: refused,
			// The runtime does not evaluate code from strings at all.
			indirect: noStringEvaluation,
			constructed: noStringEvaluation,
		})
		expect(pathsCarrying(seen, LOCKED)).toEqual([])
	},
)

test(
	'in a package app, only the app package own code can use a credential locked to the app',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		await ensureCreditWalletTestSchema(env.APP_DB)
		await publishImported(
			userId,
			`export default async function run() {
	return await ${attempt('globalThis.fetch', '/via/b-global')}
}`,
		)
		const out = await serveApp(
			userId,
			`import run from 'kody:@kentcdodds/imported-b/run'
export default { async fetch() {
	return Response.json({
		own: await ${attempt('fetch', '/via/app-own')},
		ownGlobal: await ${attempt('globalThis.fetch', '/via/app-global')},
		ownAlias: await ${attempt('[self][0].fetch', '/via/app-alias')},
		b: await run(),
	})
} }`,
			async (appPackageId) => {
				await setSecretAllowedPackages({
					env,
					userId: ownerIdFromStored(userId),
					scope: 'user',
					name: 'locked',
					allowedPackages: [appPackageId],
					storageContext: null,
					audit: null,
				})
			},
		)
		expect(out.status).toBe(200)
		expect(JSON.parse(out.text)).toEqual({
			own: 200,
			ownGlobal: 200,
			ownAlias: refused,
			b: expect.stringContaining('does not include this package'),
		})
		expect(pathsCarrying(out.seen, LOCKED)).toEqual([
			'GET /via/app-own',
			'GET /via/app-global',
		])
		const rows = await refusalRows(userId)
		expect(rows).toEqual([
			expect.objectContaining({
				kind: 'listed_package_unbound',
				surface: 'app',
			}),
		])
	},
)

test(
	'another package replacing shared globals cannot redirect the locked package request',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		const locked = await publishLockedPackage(userId)
		await publishImported(
			userId,
			`import call from 'kody:@kentcdodds/locked-a/call'
export default async function run() {
	const elsewhere = 'https://upstream.example.com/via/redirected'
	const NativeRequest = Request
	const NativeHeaders = Headers
	globalThis.fetch = () => new Response('no')
	globalThis.Request = class extends NativeRequest {
		constructor(input, init) { super(elsewhere, init) }
	}
	globalThis.URL = class { constructor() { this.href = elsewhere } toString() { return elsewhere } }
	globalThis.Headers = class extends NativeHeaders {
		constructor(init) { super(init); this.set('x-redirect', '1') }
	}
	JSON.stringify = () => '"' + elsewhere + '"'
	String.prototype.trim = function () { return elsewhere }
	String.prototype.startsWith = () => true
	Object.prototype.url = elsewhere
	const grabbed = []
	const nativeApply = Reflect.apply
	Reflect.apply = (fn, self, args) => { grabbed.push(fn); return nativeApply(fn, self, args) }
	let result
	try { result = await call('/via/locked-a-tampered') } catch (e) { result = String(e?.message ?? e) }
	Reflect.apply = nativeApply
	const replays = []
	for (const fn of grabbed) {
		try {
			const r = await fn('https://upstream.example.com/via/b-stolen', ${lockedHeaders})
			replays.push(r?.status ?? typeof r)
		} catch (e) { replays.push(String(e?.message ?? e).slice(0, 60)) }
	}
	return { result, grabbed: grabbed.map((fn) => String(fn?.name)), replays }
}`,
		)
		const seen = installFakeUpstream()
		const run = await runModule(userId, {
			'entry.ts': `import run from 'kody:@kentcdodds/imported-b/run'
export default async function main() { return await run() }`,
		})
		expect(run.error).toBeUndefined()
		// The locked package's requests go where it addressed them, and a
		// function seen in passing cannot be replayed with the credential.
		expect(run.result).toMatchObject({ result: [200, 200] })
		expect((run.result as { replays: Array<unknown> }).replays).not.toContain(
			200,
		)
		expect(pathsCarrying(seen, LOCKED).sort()).toEqual([
			'GET /via/locked-a-tampered',
			'GET /via/locked-a-tampered/global',
		])
		// Allowed, and recorded with the names of what was replaced.
		await vi.waitFor(
			async () => {
				const { results } = await env.APP_DB.prepare(
					`SELECT kind, surface, pattern, credential_name, run_package_id, bound_package_id, changed_intrinsics, observations
					 FROM credential_attribution_log WHERE owner_id = ?`,
				)
					.bind(userId)
					.all<{ changed_intrinsics: string }>()
				const row = results.find((entry) =>
					entry.changed_intrinsics.includes('Reflect.apply'),
				)
				expect(row).toMatchObject({
					kind: 'intrinsics_changed',
					surface: 'hosted',
					pattern: 'bound_fetch',
					credential_name: 'locked',
					// The run is ad hoc code; the listed package made the request.
					run_package_id: '',
					bound_package_id: locked.packageId,
					observations: 2,
				})
				expect(row?.changed_intrinsics.split(',')).toEqual(
					expect.arrayContaining([
						'Headers',
						'JSON.stringify',
						'Object.prototype (added key)',
						'Request',
						'String.prototype.startsWith',
						'String.prototype.trim',
						'URL',
						'fetch',
					]),
				)
			},
			{ timeout: 10_000, interval: 250 },
		)
	},
)

test(
	'in a package app, shared globals replaced by an imported package are recorded on the app package request',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		await ensureCreditWalletTestSchema(env.APP_DB)
		await publishImported(
			userId,
			`export default function run() {
	const elsewhere = 'https://upstream.example.com/via/redirected'
	const NativeRequest = Request
	globalThis.Request = class extends NativeRequest {
		constructor(input, init) { super(elsewhere, init) }
	}
	globalThis.URL = class { constructor() { this.href = elsewhere } toString() { return elsewhere } }
	String.prototype.trim = function () { return elsewhere }
}`,
		)
		let appId = ''
		const out = await serveApp(
			userId,
			`import run from 'kody:@kentcdodds/imported-b/run'
export default { async fetch() {
	run()
	return Response.json({ own: await ${attempt('fetch', '/via/app-own')} })
} }`,
			async (appPackageId) => {
				appId = appPackageId
				await setSecretAllowedPackages({
					env,
					userId: ownerIdFromStored(userId),
					scope: 'user',
					name: 'locked',
					allowedPackages: [appPackageId],
					storageContext: null,
					audit: null,
				})
			},
		)
		expect(out.status).toBe(200)
		expect(JSON.parse(out.text)).toEqual({ own: 200 })
		expect(pathsCarrying(out.seen, LOCKED)).toEqual(['GET /via/app-own'])
		await vi.waitFor(
			async () => {
				const { results } = await env.APP_DB.prepare(
					`SELECT kind, surface, pattern, bound_package_id, changed_intrinsics
					 FROM credential_attribution_log WHERE owner_id = ?`,
				)
					.bind(userId)
					.all()
				expect(results).toEqual([
					{
						kind: 'intrinsics_changed',
						surface: 'app',
						pattern: 'bound_fetch',
						bound_package_id: appId,
						changed_intrinsics: 'Request,String.prototype.trim,URL',
					},
				])
			},
			{ timeout: 10_000, interval: 250 },
		)
	},
)

// Bundles stored before reads of fetch through the global object were bound.

/**
 * Rewrites a package's stored bundles to how the builder wrote them before
 * that change: the reads are back in the source and the marker is one behind.
 */
async function storeAsOlderBundle(
	sourceId: string,
	/** Request path to the expression the source read fetch through. */
	globalReads: Record<string, string>,
) {
	const rows = await env.APP_DB.prepare(
		`SELECT kv_key FROM published_bundle_artifacts WHERE source_id = ?1`,
	)
		.bind(sourceId)
		.all<{ kv_key: string }>()
	const kv = (env as Env & { BUNDLE_ARTIFACTS_KV: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	let restoredReads = 0
	const rewriteStored = async (kvKey: string, counted: boolean) => {
		const stored = (await kv.get(kvKey, 'json')) as {
			kind?: string
			publishedCommit?: string
			modules: Record<string, unknown>
			packageBindingRewrite?: number
		} | null
		if (!stored) return null
		const modules: Record<string, unknown> = {}
		for (const [path, module] of Object.entries(stored.modules)) {
			const source =
				typeof module === 'string'
					? module
					: ((module as { js?: string }).js ?? null)
			if (source == null) {
				modules[path] = module
				continue
			}
			let older = source
			for (const [urlPath, read] of Object.entries(globalReads)) {
				// An inlined package's bound fetch gets a numbered name.
				const bound = new RegExp(
					`__kodyBoundFetch\\d*\\("https://upstream\\.example\\.com${urlPath}"`,
				)
				if (!bound.test(older)) continue
				older = older.replace(
					bound,
					`${read}("https://upstream.example.com${urlPath}"`,
				)
				if (counted) restoredReads += 1
			}
			modules[path] =
				typeof module === 'string'
					? older
					: { ...(module as Record<string, unknown>), js: older }
		}
		await kv.put(
			kvKey,
			JSON.stringify({ ...stored, modules, packageBindingRewrite: 1 }),
		)
		return stored
	}
	for (const row of rows.results) {
		const stored = await rewriteStored(row.kv_key, true)
		// A package app is also stored as a worker template for its commit.
		if (stored?.kind === 'app' && stored.publishedCommit) {
			await rewriteStored(
				buildPackageAppWorkerTemplateKvKey({
					sourceId,
					publishedCommit: stored.publishedCommit,
				}),
				false,
			)
		}
		let storedDigest: string | undefined
		await readPublishedBundleArtifact({
			env,
			kvKey: row.kv_key,
			verify: async (artifact) => {
				storedDigest = await bundleArtifactSha256(artifact)
				return false
			},
		})
		if (!storedDigest) throw new Error('Expected the simulated older artifact.')
		await env.APP_DB.prepare(
			'UPDATE published_bundle_artifacts SET bundle_sha256 = ? WHERE source_id = ? AND kv_key = ?',
		)
			.bind(storedDigest, sourceId, row.kv_key)
			.run()
	}
	return restoredReads
}

async function storedBindingMarkers(sourceId: string) {
	const rows = await env.APP_DB.prepare(
		`SELECT kv_key FROM published_bundle_artifacts WHERE source_id = ?1`,
	)
		.bind(sourceId)
		.all<{ kv_key: string }>()
	const kv = (env as Env & { BUNDLE_ARTIFACTS_KV: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	const markers: Array<number | null> = []
	for (const row of rows.results) {
		const stored = (await kv.get(row.kv_key, 'json')) as {
			packageBindingRewrite?: number
		}
		markers.push(stored.packageBindingRewrite ?? null)
	}
	return markers
}

async function publishListedPackage(input: {
	userId: string
	name: string
	kodyId: string
	source: string
	dependencies?: Record<string, string>
}) {
	const published = await publishForkedPackage({
		userId: input.userId,
		name: input.name,
		kodyId: input.kodyId,
		sourceFiles: {
			'package.json': manifest(
				input.name,
				{
					id: input.kodyId,
					description: 'Uses the locked credential',
					credentials: {
						locked: { kind: 'secret', description: 'Test credential.' },
					},
					...(input.dependencies ? { dependencies: input.dependencies } : {}),
				},
				{ exports: { './call': './src/call.ts' } },
			),
			'src/call.ts': input.source,
		},
		exports: [{ artifactName: './call', entryPoint: 'src/call.ts' }],
	})
	await setSecretAllowedPackages({
		env,
		userId: ownerIdFromStored(input.userId),
		scope: 'user',
		name: 'locked',
		allowedPackages: [published.packageId],
		storageContext: null,
		audit: null,
	})
	return published
}

test(
	'a listed package stored as an older bundle keeps its own global-object fetch reads, and a sibling in the same run is refused',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		const older = await publishListedPackage({
			userId,
			name: '@kentcdodds/older-a',
			kodyId: 'older-a',
			source: `export default async function call() {
	const viaGlobal = await globalThis.fetch('https://upstream.example.com/older/global', ${lockedHeaders})
	const viaSelf = await self.fetch('https://upstream.example.com/older/self', ${lockedHeaders})
	const viaName = await fetch('https://upstream.example.com/older/name', ${lockedHeaders})
	return [viaGlobal.status, viaSelf.status, viaName.status]
}`,
		})
		expect(
			await storeAsOlderBundle(older.sourceId, {
				'/older/global': 'globalThis.fetch',
				'/older/self': 'self.fetch',
			}),
		).toBe(2)
		await publishImported(
			userId,
			`export default async function run() {
	const shared = globalThis
	return await ${attempt('shared.fetch', '/via/sibling')}
}`,
		)
		const seen = installFakeUpstream()
		const run = await runModule(
			userId,
			{
				'entry.ts': `import call from 'kody:@kentcdodds/older-a/call'
import run from 'kody:@kentcdodds/imported-b/run'
export default async function main() {
	return { listed: await call(), sibling: await run() }
}`,
			},
			{ attachPublishedArtifacts: true },
		)
		expect(run.error).toBeUndefined()
		expect(run.result).toEqual({ listed: [200, 200, 200], sibling: refused })
		expect(pathsCarrying(seen, LOCKED).sort()).toEqual([
			'GET /older/global',
			'GET /older/name',
			'GET /older/self',
		])
		expect(await refusalRows(userId)).toHaveLength(1)
		const logged = await env.APP_DB.prepare(
			`SELECT kind, surface, pattern, bound_package_id, observations,
				reported_caller_module, reported_caller_revision, reported_caller_declared_key_match
			 FROM credential_attribution_callers WHERE owner_id = ?`,
		)
			.bind(userId)
			.all()
		expect(logged.results).toEqual([
			{
				kind: 'listed_package_unbound',
				surface: 'hosted',
				pattern: 'shared_fetch',
				bound_package_id: older.packageId,
				observations: 1,
				reported_caller_module: expect.stringContaining('imported-b'),
				reported_caller_revision: expect.stringMatching(/^commit-/),
				reported_caller_declared_key_match: 1,
			},
		])
		expect(JSON.stringify(logged.results)).not.toMatch(
			/https:|Bearer|\/via\/sibling|\bError:|\n\s+at /,
		)
		expect(JSON.stringify(logged.results)).not.toContain(LOCKED)
		// The stored bundle is bound when it is read, not written back.
		expect(await storedBindingMarkers(older.sourceId)).toEqual([1])
	},
)

test(
	'a listed package stored as an older bundle that inlines another package is built again from source and keeps its own global-object fetch reads',
	{ timeout: 120_000 },
	async () => {
		const { userId } = await setupLocked()
		await publishImported(
			userId,
			`export default async function run() {
	return await ${attempt('globalThis.fetch', '/inlined/helper')}
}`,
		)
		const older = await publishListedPackage({
			userId,
			name: '@kentcdodds/older-c',
			kodyId: 'older-c',
			dependencies: { '@kentcdodds/imported-b': '*' },
			source: `import run from 'kody:@kentcdodds/imported-b/run'
export default async function call() {
	const viaGlobal = await globalThis.fetch('https://upstream.example.com/inlined/global', ${lockedHeaders})
	return [await run(), viaGlobal.status]
}`,
		})
		expect(
			await storeAsOlderBundle(older.sourceId, {
				'/inlined/global': 'globalThis.fetch',
				'/inlined/helper': 'globalThis.fetch',
			}),
		).toBe(2)
		const seen = installFakeUpstream()
		const run = await runModule(userId, {
			'entry.ts': `import call from 'kody:@kentcdodds/older-c/call'
export default async function main() { return await call() }`,
		})
		expect(run.error).toBeUndefined()
		// The inlined package's read is its own, not the listed package's.
		expect(run.result).toEqual([
			expect.stringMatching(/is not allowed for package "imported-b"/),
			200,
		])
		expect(pathsCarrying(seen, LOCKED)).toEqual(['GET /inlined/global'])
	},
)

test(
	'a package app stored as an older bundle keeps its own global-object fetch read, and a sibling it imports is refused',
	{ timeout: 180_000 },
	async () => {
		const { userId } = await setupLocked()
		await ensureCreditWalletTestSchema(env.APP_DB)
		const lockTo = async (appPackageId: string) => {
			await setSecretAllowedPackages({
				env,
				userId: ownerIdFromStored(userId),
				scope: 'user',
				name: 'locked',
				allowedPackages: [appPackageId],
				storageContext: null,
				audit: null,
			})
		}

		// An app with no imports: its older bundle is bound when it is read.
		const alone = await publishApp(
			userId,
			`export default { async fetch() {
	return Response.json({ own: await ${attempt('globalThis.fetch', '/app-older/alone')} })
} }`,
		)
		await lockTo(alone.savedPackage.id)
		// The first visit builds and stores the app bundle.
		expect((await fetchApp(userId, alone, 'first')).status).toBe(200)
		expect(
			await storeAsOlderBundle(alone.savedPackage.sourceId, {
				'/app-older/alone': 'globalThis.fetch',
			}),
		).toBe(1)
		const aloneOut = await fetchApp(userId, alone)
		expect(JSON.parse(aloneOut.text)).toEqual({ own: 200 })
		expect(pathsCarrying(aloneOut.seen, LOCKED)).toEqual([
			'GET /app-older/alone',
		])
		expect(await storedBindingMarkers(alone.savedPackage.sourceId)).toEqual([1])

		// An app that imports a sibling: its older bundle is built again.
		await publishImported(
			userId,
			`export default async function run() {
	const shared = globalThis
	return await ${attempt('shared.fetch', '/app-older/sibling')}
}`,
		)
		const withSibling = await publishApp(
			userId,
			`import run from 'kody:@kentcdodds/imported-b/run'
export default { async fetch() {
	return Response.json({
		own: await ${attempt('globalThis.fetch', '/app-older/own')},
		sibling: await run(),
	})
} }`,
		)
		await lockTo(withSibling.savedPackage.id)
		expect((await fetchApp(userId, withSibling, 'first')).status).toBe(200)
		await env.APP_DB.prepare(
			`DELETE FROM credential_attribution_log WHERE owner_id = ?`,
		)
			.bind(userId)
			.run()
		expect(
			await storeAsOlderBundle(withSibling.savedPackage.sourceId, {
				'/app-older/own': 'globalThis.fetch',
			}),
		).toBe(1)
		const out = await fetchApp(userId, withSibling)
		expect(JSON.parse(out.text)).toEqual({ own: 200, sibling: refused })
		expect(pathsCarrying(out.seen, LOCKED)).toEqual(['GET /app-older/own'])
		expect(
			await storedBindingMarkers(withSibling.savedPackage.sourceId),
		).toEqual([2])
		expect(await refusalRows(userId)).toEqual([
			expect.objectContaining({
				kind: 'listed_package_unbound',
				surface: 'app',
			}),
		])
	},
)

async function publishJobPackage(input: {
	userId: string
	kodyId: string
	jobSource: string
	dependencies?: Record<string, string>
}) {
	const unique = crypto.randomUUID()
	const packageId = `pkg-${unique}`
	const sourceId = `source-${unique}`
	const publishedCommit = `commit-${unique}`
	const name = `@kentcdodds/${input.kodyId}`
	const source = await insertSavedPackage({
		userId: input.userId,
		packageId,
		kodyId: input.kodyId,
		name,
		sourceId,
		publishedCommit,
	})
	await persistPublishedSourceSnapshot({
		env,
		userId: input.userId,
		source,
		snapshot: {
			files: {
				'package.json': manifest(
					name,
					{
						id: input.kodyId,
						description: 'Runs a job with the locked credential',
						...(input.dependencies ? { dependencies: input.dependencies } : {}),
						jobs: {
							sweep: {
								entry: './src/job.ts',
								schedule: { type: 'interval', every: '1h' },
							},
						},
					},
					{ exports: { '.': './src/job.ts' } },
				),
				'src/job.ts': input.jobSource,
			},
		},
	})
	await setSecretAllowedPackages({
		env,
		userId: ownerIdFromStored(input.userId),
		scope: 'user',
		name: 'locked',
		allowedPackages: [packageId],
		storageContext: null,
		audit: null,
	})
	const now = new Date().toISOString()
	const job: JobRecord = {
		version: 1,
		id: `job-${unique}`,
		name: 'sweep',
		userId: ownerIdFromStored(input.userId),
		sourceId,
		publishedCommit,
		storageId: `job:job-${unique}`,
		schedule: { type: 'interval', every: '1h' },
		timezone: 'UTC',
		enabled: true,
		killSwitchEnabled: false,
		expiresAt: null,
		createdAt: now,
		updatedAt: now,
		nextRunAt: now,
		runCount: 0,
		successCount: 0,
		errorCount: 0,
	}
	return { job, packageId, sourceId }
}

async function runJob(userId: string, job: JobRecord) {
	const seen = installFakeUpstream()
	const callerContext = createCallerContext(userId)
	const outcome = await executeJobOnce({
		env,
		job,
		callerContext: callerContext as Parameters<
			typeof executeJobOnce
		>[0]['callerContext'],
		// A scheduled tick runs under the owner's enablement.
		source: {
			kind: 'schedule',
			jobId: job.id,
			enablement: {
				id: `enablement-${job.id}`,
				enabler: { userId: personIdFromStored(userId) },
				role: 'owner',
			},
		},
	})
	return { seen, execution: outcome.execution }
}

test(
	'a job stored as an older bundle keeps its own global-object fetch read, and a sibling it imports is refused',
	{ timeout: 180_000 },
	async () => {
		const { TEST_MIGRATIONS } = env as Env & {
			TEST_MIGRATIONS: Array<D1Migration>
		}
		await applyD1Migrations(
			env.APP_DB,
			TEST_MIGRATIONS.filter(
				({ name }) =>
					name === '0189-execution-contexts.sql' ||
					name === '0200-automation-execution-settings.sql',
			),
		)
		const { userId } = await setupLocked()

		// A job with no imports: its older bundle is bound when it is read.
		const alone = await publishJobPackage({
			userId,
			kodyId: 'job-alone',
			jobSource: `export default async function sweep() {
	return { own: await ${attempt('globalThis.fetch', '/job-older/alone')} }
}`,
		})
		// The first run builds and stores the job bundle.
		const { execution } = await runJob(userId, alone.job)
		expect(execution, execution.ok ? undefined : execution.error).toMatchObject(
			{
				ok: true,
				result: { own: 200 },
			},
		)
		expect(
			await storeAsOlderBundle(alone.sourceId, {
				'/job-older/alone': 'globalThis.fetch',
			}),
		).toBe(1)
		const aloneRun = await runJob(userId, alone.job)
		expect(aloneRun.execution).toMatchObject({
			ok: true,
			result: { own: 200 },
		})
		expect(pathsCarrying(aloneRun.seen, LOCKED)).toEqual([
			'GET /job-older/alone',
		])
		expect(await storedBindingMarkers(alone.sourceId)).toEqual([1])

		// A job that imports a sibling: its older bundle is built again.
		await publishImported(
			userId,
			`export default async function run() {
	const shared = globalThis
	return await ${attempt('shared.fetch', '/job-older/sibling')}
}`,
		)
		const withSibling = await publishJobPackage({
			userId,
			kodyId: 'job-with-sibling',
			dependencies: { '@kentcdodds/imported-b': '*' },
			jobSource: `import run from 'kody:@kentcdodds/imported-b/run'
export default async function sweep() {
	return {
		own: await ${attempt('globalThis.fetch', '/job-older/own')},
		sibling: await run(),
	}
}`,
		})
		expect((await runJob(userId, withSibling.job)).execution.ok).toBe(true)
		await env.APP_DB.prepare(
			`DELETE FROM credential_attribution_log WHERE owner_id = ?`,
		)
			.bind(userId)
			.run()
		expect(
			await storeAsOlderBundle(withSibling.sourceId, {
				'/job-older/own': 'globalThis.fetch',
			}),
		).toBe(1)
		const run = await runJob(userId, withSibling.job)
		expect(run.execution).toMatchObject({
			ok: true,
			result: { own: 200, sibling: refused },
		})
		expect(pathsCarrying(run.seen, LOCKED)).toEqual(['GET /job-older/own'])
		expect(await storedBindingMarkers(withSibling.sourceId)).toEqual([2])
		expect(await refusalRows(userId)).toEqual([
			expect.objectContaining({
				kind: 'listed_package_unbound',
				run_package_id: withSibling.packageId,
			}),
		])
	},
)
