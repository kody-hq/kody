import { afterEach, expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { servePackageAppAssetRequest } from './package-app-assets.ts'
import { applyPackageAppCacheHeaders } from './package-app-cache-headers.ts'
import { applyPackageAppResponseRewrite } from './package-app-response-rewrite.ts'
import { buildPublishedSourceSnapshotKvKey } from './published-runtime-artifacts.ts'
import { transferArtifactKey } from './transfer-artifact-keys.ts'

const privateImmutable = 'private, max-age=31536000, immutable'
const publicImmutable = 'public, max-age=31536000, immutable'
const manifestContent = (immutable = true) =>
	JSON.stringify({
		name: '@demo/assets',
		kody: {
			description: 'Immutable asset test fixture',
			app: {
				entry: './app.ts',
				assets: immutable
					? { directory: 'public', immutable: ['chunks'] }
					: 'public',
			},
		},
	})
const manifest = () => parseAuthoredPackageJson({ content: manifestContent() })
const snapshotKey = (commit: string) =>
	buildPublishedSourceSnapshotKvKey({
		sourceId: 'source',
		publishedCommit: commit,
	})

function fixture(
	input: {
		assetsDigest?: string
		files?: Record<string, string>
		sourceRoot?: string
		commits?: Array<string>
		transferIds?: Record<string, string>
		previous?: Record<
			string,
			{
				files: Record<string, string>
				immutable?: boolean
				sourceRoot?: string
				legacySourceRelative?: boolean
			}
		>
	} = {},
) {
	const all = vi.fn(async () => ({
		results: (input.commits ?? []).map((published_commit) => ({
			published_commit,
			transfer_id: input.transferIds?.[published_commit] ?? null,
			committed_at_ms: null,
		})),
	}))
	const bind = vi.fn(() => ({ all }))
	const prepare = vi.fn((sql: string) =>
		sql.includes('JOIN package_capability_approvals') ||
		sql.includes('FROM committed_org_transfer_artifact_publications')
			? { bind: () => ({ first: async () => null }) }
			: { bind },
	)
	const loadSourceFiles = vi.fn(async () => input.files ?? {})
	const getSnapshot = vi.fn(async (key: string) => {
		const commit = input.commits?.find(
			(entry) =>
				transferArtifactKey(snapshotKey(entry), input.transferIds?.[entry]) ===
				key,
		)
		if (!commit) return null
		const old = input.previous?.[commit]
		if (!old) return null
		const manifestPath = old.sourceRoot
			? `${old.sourceRoot}/package.json`
			: 'package.json'
		return {
			version: 1,
			sourceId: 'source',
			entityId: 'package',
			entityKind: 'package',
			publishedCommit: commit,
			manifestPath,
			sourceRoot: old.sourceRoot ?? '/',
			files: {
				...old.files,
				[old.legacySourceRelative ? 'package.json' : manifestPath]:
					manifestContent(old.immutable),
			},
		}
	})
	const putSnapshot = vi.fn()
	const artifactsFetch = vi.fn()
	return {
		all,
		bind,
		prepare,
		loadSourceFiles,
		getSnapshot,
		putSnapshot,
		artifactsFetch,
		serve: (
			relativePath: string,
			publicImmutableAssets = false,
			method = 'GET',
			query = '',
			headers?: HeadersInit,
		) =>
			servePackageAppAssetRequest({
				request: new Request(
					`https://demo.kody.run/assets/_assets/${relativePath}${query}`,
					{ method, headers },
				),
				env: {
					APP_DB: { prepare },
					BUNDLE_ARTIFACTS_KV: { get: getSnapshot, put: putSnapshot },
					ARTIFACTS: { fetch: artifactsFetch },
				} as unknown as Env,
				userId: 'owner',
				manifest: manifest(),
				savedPackage: {
					id: 'package',
					assetsDigest: input.assetsDigest,
					kodyId: 'assets',
					sourceId: 'source',
					publishedCommit: 'current',
					manifestPath: input.sourceRoot
						? `${input.sourceRoot}/package.json`
						: 'package.json',
					sourceRoot: input.sourceRoot ?? '/',
				},
				loadSourceFiles,
				publicHistoryOnly: publicImmutableAssets,
				publicImmutableAssets,
				relativePath,
				appBasePath: '/assets',
				hostedUrl: 'https://demo.kody.run/assets',
			}),
	}
}

afterEach(() => vi.unstubAllGlobals())

test('anonymous requests cannot read current or historical private assets', async () => {
	const { serve, all, loadSourceFiles } = fixture({
		assetsDigest: 'a'.repeat(64),
	})
	for (const path of ['texture.png', 'chunks/old.123.js']) {
		const response = await serve(path, true)
		expect(response.status).toBe(404)
	}
	expect(all).not.toHaveBeenCalled()
	expect(loadSourceFiles).not.toHaveBeenCalled()
})

test('only opted-in public assets skip Cookie variation, and signed-in stays private', async () => {
	const { serve } = fixture({
		files: {
			'public/chunks/chunk.abc.js': 'chunk',
			'public/chunks-extra/logo.svg': 'logo',
		},
	})
	for (const visible of [true, false]) {
		const optedIn = applyPackageAppCacheHeaders(
			await serve('chunks/chunk.abc.js', visible),
			'anonymous',
		)
		expect(optedIn.headers.get('Cache-Control')).toBe(
			visible ? publicImmutable : privateImmutable,
		)
		expect(optedIn.headers.get('Vary')).toBe(visible ? null : 'Cookie')
		const ordinary = await serve('chunks-extra/logo.svg', visible)
		expect(ordinary.headers.get('Cache-Control')).toBe('private, max-age=300')
	}
	const publicAsset = await serve('chunks/chunk.abc.js', true)
	const signedIn = applyPackageAppResponseRewrite(publicAsset, {
		cacheAudience: 'signed-in',
	}).response
	expect(signedIn.headers.get('Cache-Control')).toBe(privateImmutable)
	expect(signedIn.headers.get('Vary')).toBe('Cookie')
	const author = new Response(null, {
		headers: { 'Cache-Control': publicImmutable },
	})
	expect(
		applyPackageAppResponseRewrite(author, {
			cacheAudience: 'anonymous',
		}).response.headers.get('Vary'),
	).toBe('Cookie')
})

test('If-None-Match revalidates with weak comparison, lists, and *', async () => {
	const { serve } = fixture({ files: { 'public/pack.json': '{"a":1}' } })
	const etag = '"current:public/pack.json"'
	const revalidate = (ifNoneMatch: string) =>
		serve('pack.json', false, 'GET', '', { 'If-None-Match': ifNoneMatch })
	for (const ifNoneMatch of [etag, `W/${etag}`, `"stale", W/${etag}`, '*']) {
		const response = await revalidate(ifNoneMatch)
		expect(response.status).toBe(304)
		expect(response.headers.get('ETag')).toBe(etag)
		expect(await response.text()).toBe('')
	}
	const changed = await revalidate('W/"older:public/pack.json"')
	expect(changed.status).toBe(200)
	expect(await changed.text()).toBe('{"a":1}')
})

test('prefers the selected commit and only looks back for paths opted in at both commits', async () => {
	const { serve, bind, getSnapshot } = fixture({
		files: { 'public/chunks/current.js': 'current' },
		commits: ['purged', 'not-opted-in', 'previous'],
		previous: {
			'not-opted-in': {
				files: { 'public/chunks/wrong.js': 'wrong' },
				immutable: false,
			},
			previous: {
				files: {
					'public/chunks/old.js': 'old',
					'public/chunks/current.js': 'older',
				},
			},
		},
	})
	await expect((await serve('chunks/current.js')).text()).resolves.toBe(
		'current',
	)
	expect(bind).not.toHaveBeenCalled()
	const old = await serve('chunks/old.js', true)
	expect(old.headers.get('Cache-Control')).toBe(publicImmutable)
	await expect(old.text()).resolves.toBe('old')
	expect(bind).toHaveBeenCalledExactlyOnceWith(
		'package',
		'owner',
		'current',
		1,
		'source',
	)
	expect(getSnapshot.mock.calls).toEqual([
		[snapshotKey('purged'), 'json'],
		[snapshotKey('not-opted-in'), 'json'],
		[snapshotKey('previous'), 'json'],
	])
	for (const path of [
		'chunks/wrong.js',
		'chunks/never-published.js',
		'ordinary.js',
	]) {
		const missing = await serve(path, true)
		expect(missing.status).toBe(404)
		expect(missing.headers.get('Cache-Control')).toBe('no-store')
	}
	expect(bind).toHaveBeenCalledTimes(3)
})

test('a missing immutable source map uses one D1 query across four historical commits', async () => {
	const { serve, prepare, getSnapshot } = fixture({
		commits: ['newest', 'newer', 'older', 'oldest'],
	})
	expect((await serve('chunks/missing.js.map', true)).status).toBe(404)
	expect(getSnapshot).toHaveBeenCalledTimes(4)
	expect(prepare).toHaveBeenCalledTimes(1)
})

test('historical assets use the committed transfer snapshot when present', async () => {
	const { serve, prepare, getSnapshot } = fixture({
		commits: ['previous'],
		transferIds: { previous: 'transfer' },
		previous: {
			previous: { files: { 'public/chunks/old.js': 'transferred' } },
		},
	})
	await expect((await serve('chunks/old.js')).text()).resolves.toBe(
		'transferred',
	)
	expect(prepare).toHaveBeenCalledTimes(1)
	expect(getSnapshot).toHaveBeenCalledExactlyOnceWith(
		transferArtifactKey(snapshotKey('previous'), 'transfer'),
		'json',
	)
})

test('retained private chunks are served without reconstructing purged historical snapshots', async () => {
	const { serve, bind, getSnapshot, putSnapshot, artifactsFetch } = fixture({
		commits: ['purged', 'previous'],
		previous: { previous: { files: { 'public/chunks/old.js': 'old' } } },
	})
	const old = await serve('chunks/old.js')
	expect(old.headers.get('Cache-Control')).toBe(privateImmutable)
	await expect(old.text()).resolves.toBe('old')
	expect(bind).toHaveBeenCalledExactlyOnceWith(
		'package',
		'owner',
		'current',
		0,
		'source',
	)
	const missing = await serve('chunks/purged.js', true)
	expect(missing.status).toBe(404)
	expect(missing.headers.get('Cache-Control')).toBe('no-store')
	expect(getSnapshot).toHaveBeenCalledWith(snapshotKey('purged'), 'json')
	expect(artifactsFetch).not.toHaveBeenCalled()
	expect(putSnapshot).not.toHaveBeenCalled()
})

test('current and historical assets use their own package root, not a repo-root sibling', async () => {
	const { serve } = fixture({
		sourceRoot: 'apps/current',
		files: {
			'apps/current/public/chunks/current.js': 'current bytes',
			'public/chunks/old.js': 'wrong current bytes',
		},
		commits: ['previous', 'legacy'],
		previous: {
			previous: {
				sourceRoot: 'apps/previous',
				files: {
					'apps/previous/public/chunks/old.js': 'historical bytes',
					'public/chunks/old.js': 'wrong historical bytes',
					'public/chunks/sibling.js': 'not a package asset',
				},
			},
			legacy: {
				sourceRoot: 'apps/legacy',
				legacySourceRelative: true,
				files: { 'public/chunks/legacy.js': 'legacy bytes' },
			},
		},
	})
	await expect((await serve('chunks/current.js')).text()).resolves.toBe(
		'current bytes',
	)
	await expect((await serve('chunks/old.js')).text()).resolves.toBe(
		'historical bytes',
	)
	await expect((await serve('chunks/legacy.js')).text()).resolves.toBe(
		'legacy bytes',
	)
	const missing = await serve('chunks/sibling.js')
	expect(missing.status).toBe(404)
	expect(missing.headers.get('Cache-Control')).toBe('no-store')
})

test('edge stores and reuses only public immutable GETs and keys by the full URL', async () => {
	const entries = new Map<string, Response>()
	const match = vi.fn(async (key: Request) => entries.get(key.url)?.clone())
	const put = vi.fn(async (key: Request, response: Response) => {
		entries.set(key.url, response)
	})
	vi.stubGlobal('caches', { default: { match, put } })
	const { serve, loadSourceFiles } = fixture({
		files: {
			'public/chunks/chunk.js': 'chunk',
			'public/ordinary.js': 'ordinary',
		},
	})
	await serve('chunks/chunk.js', false)
	await serve('ordinary.js', true)
	await serve('chunks/chunk.js', true, 'HEAD')
	expect(match).not.toHaveBeenCalled()
	expect(put).not.toHaveBeenCalled()
	await serve('chunks/missing.js', true)
	expect(put).not.toHaveBeenCalled()
	await serve('chunks/chunk.js', true, 'GET', '?key=1')
	expect(put).toHaveBeenCalledTimes(1)
	loadSourceFiles.mockClear()
	const hit = await serve('chunks/chunk.js', true, 'GET', '?key=1')
	await expect(hit.text()).resolves.toBe('chunk')
	expect(hit.headers.get('x-kody-immutable-asset-serving-version')).toBeNull()
	expect(loadSourceFiles).not.toHaveBeenCalled()
	await serve('chunks/chunk.js', true, 'GET', '?key=2')
	expect(loadSourceFiles).toHaveBeenCalledTimes(1)
	expect(put).toHaveBeenCalledTimes(2)
})

test('external releases check audience, approval and digest before the shared cache and never serve private history anonymously', async () => {
	const { DatabaseSync } = await import('node:sqlite')
	const { createD1FromSqlite } =
		await import('#worker/test-support/create-d1-from-sqlite.ts')
	const db = new DatabaseSync(':memory:')
	db.exec(`CREATE TABLE saved_packages(id TEXT,user_id TEXT,source_id TEXT,is_internet_visible INTEGER,has_app INTEGER,deleted_at TEXT);
 CREATE TABLE entity_sources(id TEXT,entity_id TEXT,user_id TEXT,entity_kind TEXT,deleted_at TEXT,serving_commit TEXT,assets_manifest_digest TEXT);
 CREATE TABLE package_capability_approvals(package_id TEXT,owner_user_id TEXT,published_commit TEXT);
 CREATE TABLE package_app_asset_releases(package_id TEXT,assets_manifest_digest TEXT,was_public INTEGER,served_at TEXT);
 INSERT INTO saved_packages VALUES('app','owner','src',1,1,NULL);
 INSERT INTO entity_sources VALUES('src','app','owner','package',NULL,'head','first');
 INSERT INTO package_capability_approvals VALUES('app','owner','head');
 INSERT INTO package_app_asset_releases VALUES('app','secret',0,'today'),('app','old',1,'yesterday');`)
	const entries = new Map<string, Response>()
	const match = vi.fn(async (key: Request) => entries.get(key.url)?.clone())
	vi.stubGlobal('caches', {
		default: {
			match,
			put: async (key: Request, response: Response) =>
				entries.set(key.url, response),
		},
	})
	const get = vi.fn(async (key: string) => {
		const id = key.split('/').at(-1)!
		const path =
			id === 'secret' ? 'secret.js' : id === 'old' ? 'old.js' : 'current.js'
		return {
			json: async () => ({
				immutable: ['chunks'],
				files: [
					{
						path: 'chunks/' + path,
						sha256: id,
						bytes: id.length,
						type: 'text/javascript',
					},
				],
			}),
			body: id,
		}
	})
	const serve = (digest: string, name = 'current.js', anonymous = true) =>
		servePackageAppAssetRequest({
			request: new Request('https://example.test/_assets/chunks/' + name),
			env: {
				APP_DB: createD1FromSqlite(db),
				REPO_SESSION_BLOBS: { get },
			} as unknown as Env,
			userId: 'owner',
			manifest: manifest(),
			savedPackage: {
				id: 'app',
				sourceId: 'src',
				kodyId: 'app',
				assetsDigest: digest,
				publishedCommit: 'head',
				manifestPath: 'package.json',
				sourceRoot: '/',
			},
			loadSourceFiles: async () => {
				throw new Error('Unexpected source load')
			},
			publicHistoryOnly: anonymous,
			publicImmutableAssets: anonymous,
			relativePath: 'chunks/' + name,
			appBasePath: '/app',
			hostedUrl: 'https://example.test/app',
		})
	// A confirmed release is trusted for 15 s per isolate; step past it
	// after each change so the live check runs again.
	vi.useFakeTimers({ toFake: ['Date'] })
	const later = () => vi.setSystemTime(Date.now() + 16_000)
	try {
		const first = await serve('first')
		expect(first.headers.get('Cache-Control')).toBe(publicImmutable)
		expect(await first.text()).toBe('first')
		expect((await serve('first', 'secret.js')).status).toBe(404)
		expect((await serve('first', 'secret.js', false)).status).toBe(404)
		expect(await (await serve('first', 'old.js')).text()).toBe('old')
		expect(get.mock.calls.some(([key]) => key.endsWith('/secret'))).toBe(false)
		db.exec("UPDATE entity_sources SET assets_manifest_digest='second'")
		later()
		expect((await serve('first')).status).toBe(404)
		expect(await (await serve('second')).text()).toBe('second')
		db.exec("UPDATE entity_sources SET assets_manifest_digest='first'")
		later()
		expect(await (await serve('first')).text()).toBe('first')
		match.mockClear()
		db.exec('UPDATE saved_packages SET is_internet_visible=0')
		later()
		expect((await serve('first')).status).toBe(404)
		const member = await serve('first', 'current.js', false)
		expect(member.headers.get('Cache-Control')).toBe(privateImmutable)
		db.exec(
			'UPDATE saved_packages SET is_internet_visible=1; DELETE FROM package_capability_approvals',
		)
		later()
		expect((await serve('first')).status).toBe(404)
		expect(match).not.toHaveBeenCalled()
	} finally {
		vi.useRealTimers()
		db.close()
	}
})

test('a confirmed public release skips D1 for 15 s and keeps serving while D1 is overloaded', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const { consoleWarn } = await import('#worker/test-support/console-spies.ts')
	consoleWarn.mockImplementation(() => {})
	let overloaded = false
	const first = vi.fn(async () => {
		if (overloaded)
			throw new Error(
				'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
			)
		return { 1: 1 }
	})
	const prepare = vi.fn(() => ({ bind: () => ({ first }) }))
	const get = vi.fn(async (key: string) =>
		key.includes('/manifests/')
			? {
					json: async () => ({
						immutable: [],
						files: [
							{ path: 'page.html', sha256: 'sha', bytes: 4, type: 'text/html' },
						],
					}),
				}
			: { body: new Response('page').body },
	)
	const serve = () =>
		servePackageAppAssetRequest({
			request: new Request('https://site.example/_assets/page.html'),
			env: {
				APP_DB: { prepare },
				REPO_SESSION_BLOBS: { get },
			} as unknown as Env,
			userId: 'stale-owner',
			manifest: manifest(),
			savedPackage: {
				id: 'stale-app',
				sourceId: 'stale-src',
				kodyId: 'stale-app',
				assetsDigest: 'stale-digest',
				publishedCommit: 'head',
				manifestPath: 'package.json',
				sourceRoot: '/',
			},
			loadSourceFiles: async () => ({}),
			publicHistoryOnly: true,
			publicImmutableAssets: false,
			relativePath: 'page.html',
			appBasePath: '',
			hostedUrl: 'https://site.example',
		})
	try {
		expect((await serve()).status).toBe(200)
		expect((await serve()).status).toBe(200)
		expect(first).toHaveBeenCalledTimes(1)
		overloaded = true
		vi.setSystemTime(Date.now() + 60_000)
		const stale = await serve()
		expect(stale.status).toBe(200)
		await expect(stale.text()).resolves.toBe('page')
		// Served without D1's answer: no cache may keep it past a withdrawal.
		expect(stale.headers.get('Cache-Control')).toBe('no-store')
		expect(first).toHaveBeenCalledTimes(2)
		expect(consoleWarn).toHaveBeenCalledWith(
			'package-app-asset-audience-stale',
			expect.objectContaining({ packageId: 'stale-app' }),
		)
		// Past the stale window the D1 failure surfaces again.
		vi.setSystemTime(Date.now() + 11 * 60_000)
		await expect(serve()).rejects.toThrow(/overloaded/)
	} finally {
		vi.useRealTimers()
	}
})

function audienceFixture(id: string) {
	const answers: Array<() => Promise<unknown>> = []
	const first = vi.fn(() => {
		const next = answers.shift()
		if (!next) throw new Error('unexpected D1 read')
		return next()
	})
	const prepare = vi.fn(() => ({ bind: () => ({ first }) }))
	const get = vi.fn(async (key: string) =>
		key.includes('/manifests/')
			? {
					json: async () => ({
						immutable: [],
						files: [
							{ path: 'page.html', sha256: 'sha', bytes: 4, type: 'text/html' },
						],
					}),
				}
			: { body: new Response('page').body },
	)
	const serve = () =>
		servePackageAppAssetRequest({
			request: new Request('https://site.example/_assets/page.html'),
			env: {
				APP_DB: { prepare },
				REPO_SESSION_BLOBS: { get },
			} as unknown as Env,
			userId: `${id}-owner`,
			manifest: manifest(),
			savedPackage: {
				id: `${id}-app`,
				sourceId: `${id}-src`,
				kodyId: `${id}-app`,
				assetsDigest: `${id}-digest`,
				publishedCommit: 'head',
				manifestPath: 'package.json',
				sourceRoot: '/',
			},
			loadSourceFiles: async () => ({}),
			publicHistoryOnly: true,
			publicImmutableAssets: false,
			relativePath: 'page.html',
			appBasePath: '',
			hostedUrl: 'https://site.example',
		})
	return { answers, first, serve }
}

test('a burst on a cold isolate shares one audience query and its answer', async () => {
	const { answers, first, serve } = audienceFixture('burst')
	let answer!: (row: unknown) => void
	answers.push(
		() =>
			new Promise((resolve) => {
				answer = resolve
			}),
	)
	const burst = Array.from({ length: 50 }, () => serve())
	answer(null)
	const statuses = (await Promise.all(burst)).map((response) => response.status)
	expect(new Set(statuses)).toEqual(new Set([404]))
	expect(first).toHaveBeenCalledTimes(1)
	// A denial is not cached: the next request asks D1 again.
	answers.push(async () => ({ 1: 1 }))
	expect((await serve()).status).toBe(200)
	expect(first).toHaveBeenCalledTimes(2)
})

test('a denial clears the confirmation that would otherwise serve through D1 overload', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const { answers, serve } = audienceFixture('denied')
	try {
		answers.push(async () => ({ 1: 1 }))
		expect((await serve()).status).toBe(200)
		vi.setSystemTime(Date.now() + 60_000)
		answers.push(async () => null)
		expect((await serve()).status).toBe(404)
		answers.push(async () => {
			throw new Error('D1_ERROR: D1 DB is overloaded.')
		})
		await expect(serve()).rejects.toThrow(/overloaded/)
	} finally {
		vi.useRealTimers()
	}
})

test('inline package app assets honor Range and If-Range requests consistently with external assets', async () => {
	const payload = '0123456789'
	const serve = (
		headers?: HeadersInit,
		method: 'GET' | 'HEAD' = 'GET',
		publishedCommit: string | null = 'commit-video',
	) =>
		servePackageAppAssetRequest({
			request: new Request('https://site.example/_assets/clip.mp4', {
				method,
				headers,
			}),
			env: {} as Env,
			userId: 'owner-1',
			manifest: manifest(),
			savedPackage: {
				id: 'pkg-video',
				sourceId: 'src-video',
				kodyId: 'pkg-video',
				publishedCommit,
				manifestPath: 'package.json',
				sourceRoot: '/',
			},
			loadSourceFiles: async () => ({ 'public/clip.mp4': payload }),
			publicHistoryOnly: false,
			publicImmutableAssets: false,
			relativePath: 'clip.mp4',
			appBasePath: '',
			hostedUrl: 'https://site.example',
		})

	const full = await serve()
	expect(full.status).toBe(200)
	expect(full.headers.get('Accept-Ranges')).toBe('bytes')
	expect(full.headers.get('Content-Length')).toBe('10')
	expect(full.headers.get('Content-Type')).toBe('video/mp4')
	await expect(full.text()).resolves.toBe(payload)
	const etag = full.headers.get('ETag')
	expect(etag).toBeTruthy()

	const head = await serve({ Range: 'bytes=0-3' }, 'HEAD')
	expect(head.status).toBe(200)
	expect(head.headers.get('Accept-Ranges')).toBe('bytes')
	expect(head.headers.get('Content-Length')).toBe('10')
	expect(head.headers.get('Content-Range')).toBeNull()
	await expect(head.text()).resolves.toBe('')

	const slice = await serve({ Range: 'bytes=2-5' })
	expect(slice.status).toBe(206)
	expect(slice.headers.get('Accept-Ranges')).toBe('bytes')
	expect(slice.headers.get('Content-Range')).toBe('bytes 2-5/10')
	expect(slice.headers.get('Content-Length')).toBe('4')
	await expect(slice.text()).resolves.toBe('2345')

	const suffix = await serve({ Range: 'bytes=-3' })
	expect(suffix.status).toBe(206)
	expect(suffix.headers.get('Content-Range')).toBe('bytes 7-9/10')
	expect(suffix.headers.get('Content-Length')).toBe('3')
	await expect(suffix.text()).resolves.toBe('789')

	const openEnded = await serve({ Range: 'bytes=6-' })
	expect(openEnded.status).toBe(206)
	expect(openEnded.headers.get('Content-Range')).toBe('bytes 6-9/10')
	expect(openEnded.headers.get('Content-Length')).toBe('4')
	await expect(openEnded.text()).resolves.toBe('6789')

	const matchingIfRange = await serve({
		Range: 'bytes=0-1',
		'If-Range': etag!,
	})
	expect(matchingIfRange.status).toBe(206)
	await expect(matchingIfRange.text()).resolves.toBe('01')

	const staleIfRange = await serve({
		Range: 'bytes=0-1',
		'If-Range': '"stale-etag"',
	})
	expect(staleIfRange.status).toBe(200)
	expect(staleIfRange.headers.get('Content-Range')).toBeNull()
	await expect(staleIfRange.text()).resolves.toBe(payload)

	const unsatisfiable = await serve({ Range: 'bytes=10-20' })
	expect(unsatisfiable.status).toBe(416)
	expect(unsatisfiable.headers.get('Content-Range')).toBe('bytes */10')
	await expect(unsatisfiable.text()).resolves.toBe('')

	const multiRange = await serve({ Range: 'bytes=0-1, 2-3' })
	expect(multiRange.status).toBe(200)
	await expect(multiRange.text()).resolves.toBe(payload)
})
