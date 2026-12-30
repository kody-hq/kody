import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { test, expect, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { serveExternalAsset } from '#worker/package-runtime/package-app-external-assets.ts'
import {
	canonicalAssets,
	assetUpload,
	verifyPublicPublisherAssets,
} from './asset-upload.ts'
import type { PublishBuildRow } from './store.ts'
import { sha256Hex } from './module-hashes.ts'

test('unsafe, reserved and oversized files cannot be sealed', () => {
	expect(() =>
		canonicalAssets({
			directory: 'dist',
			immutable: [],
			files: [1, 2].map((bytes) => ({
				bytes,
				path: String(bytes),
				sha256: '0'.repeat(64),
			})),
		}),
	).toThrow(/Conflicting lengths/)
	for (const path of [
		'../image',
		'node_modules/key',
		'a\nb',
		'.env',
		'a//b',
		'__version.json',
		'a\\b',
	])
		expect(() =>
			canonicalAssets({
				directory: 'dist',
				immutable: [],
				files: [{ path, bytes: 1, sha256: '0'.repeat(64) }],
			}),
		).toThrow(/Reserved, unsafe or duplicate/)
	expect(() =>
		canonicalAssets({
			directory: 'dist',
			immutable: [],
			files: [{ path: 'big', bytes: 96 * 1024 * 1024, sha256: '0'.repeat(64) }],
		}),
	).toThrow(/95 MiB/)
})

const policy = vi.hoisted(() => ({ enabled: true }))
vi.mock('./flag.ts', () => ({
	buildProvidersEnabled: async () => policy.enabled,
}))

test.each(['provider', 'context'] as const)(
	'%s cannot prepare assets without build-providers even with a claimed CLI origin',
	async (origin) => {
		policy.enabled = false
		try {
			const row = { status: 'uploading', origin } as PublishBuildRow
			const request = new Request('https://test/', {
				method: 'POST',
				body: JSON.stringify({ origin: 'cli' }),
			})
			await expect(
				assetUpload({} as Env, row, request, 'prepare'),
			).rejects.toThrow(/cannot upload/)
		} finally {
			policy.enabled = true
		}
	},
)

test('only a verified publisher upload can establish provenance for a retained public digest', async () => {
	const records = new Map<string, string>()
	const bucket = {
		put: async (key: string, value: string) => records.set(key, value),
		head: async (key: string) => records.get(key),
	} as unknown as R2Bucket
	const source = { entity_id: 'app', id: 'source', user_id: 'owner' }
	const retained = { kind: 'retained', digest: 'one' } as const
	const cli = { kind: 'cli', digest: 'one', buildId: 'ticket' } as const
	expect(
		await verifyPublicPublisherAssets(bucket, source, 'one', retained),
	).toBe(false)
	expect(await verifyPublicPublisherAssets(bucket, source, 'two', cli)).toBe(
		false,
	)
	expect(await verifyPublicPublisherAssets(bucket, source, 'one', cli)).toBe(
		true,
	)
	expect(
		await verifyPublicPublisherAssets(bucket, source, 'one', retained),
	).toBe(true)
	expect(
		await verifyPublicPublisherAssets(bucket, source, 'one', undefined),
	).toBe(false)
	expect(
		await verifyPublicPublisherAssets(
			bucket,
			{ ...source, user_id: 'other' },
			'one',
			retained,
		),
	).toBe(false)
})

test.each(['cli', 'context', 'provider'] as const)(
	'%s requires complete uploads and serves verified asset ranges',
	async (origin) => {
		const db = new DatabaseSync(':memory:')
		db.exec(
			"CREATE TABLE publish_builds(id TEXT,status TEXT,assets_digest TEXT,assets_sealed INTEGER); INSERT INTO publish_builds VALUES('build','uploading',NULL,0)",
		)
		const objects = new Map<string, Uint8Array>()
		const env = {
			APP_DB: createD1FromSqlite(db),
			REPO_SESSION_BLOBS: {
				async put(
					key: string,
					body: Uint8Array | ReadableStream,
					{ sha256 }: { sha256: string },
				) {
					const data =
						body instanceof Uint8Array
							? body
							: new Uint8Array(await new Response(body).arrayBuffer())
					expect(await sha256Hex(data)).toBe(sha256)
					objects.set(key, data)
				},
				async head(key: string) {
					return { size: objects.get(key)?.length }
				},
				async get(
					key: string,
					options?: { range?: { offset: number; length: number } },
				) {
					const data = objects.get(key)!
					const range = options?.range
					return {
						json: async () => JSON.parse(new TextDecoder().decode(data)),
						body: range
							? data.slice(range.offset, range.offset + range.length)
							: data,
					}
				},
			},
		} as unknown as Env
		const sha256 = await sha256Hex('hello')
		const row = {
			id: 'build',
			status: 'uploading',
			origin,
			package_id: 'app',
		} as PublishBuildRow
		const request = (body: string) =>
			new Request('https://test/', {
				method: 'PUT',
				body,
				headers: { 'Content-Length': String(body.length) },
			})
		const prepared = await assetUpload(
			env,
			row,
			request(
				JSON.stringify({
					directory: 'dist',
					immutable: [],
					files: [{ path: 'sound.mp3', sha256, bytes: 5 }],
				}),
			),
			'prepare',
		)
		const { digest, missing } = await prepared.json<{
			digest: string
			missing: Array<string>
		}>()
		expect(missing).toEqual([sha256])
		row.assets_digest = digest
		await expect(
			assetUpload(
				env,
				row,
				request(
					JSON.stringify({
						directory: 'dist',
						immutable: [],
						files: [{ path: 'changed.mp3', sha256, bytes: 5 }],
					}),
				),
				'prepare',
			),
		).rejects.toThrow(/output changed/)
		await expect(assetUpload(env, row, request('hi'), sha256)).rejects.toThrow(
			/size differs/,
		)
		await expect(
			assetUpload(env, row, request('hello'), '0'.repeat(64)),
		).rejects.toThrow(/size differs/)
		expect((await assetUpload(env, row, request(''), 'seal')).status).toBe(409)
		await assetUpload(env, row, request('hello'), sha256)
		expect((await assetUpload(env, row, request(''), 'seal')).status).toBe(200)
		row.assets_sealed = 1
		await expect(
			assetUpload(env, row, request('hello'), sha256),
		).rejects.toThrow(/cannot upload/)
		const serve = (headers: Record<string, string>) =>
			serveExternalAsset({
				env,
				packageId: 'app',
				owner: 'owner',
				digest,
				request: new Request('https://test/', { headers }),
				path: 'sound.mp3',
				immutable: false,
				appBasePath: '/',
				cacheControl: 'private, max-age=300',
			})
		expect((await serve({ Range: 'bytes=0-1,3-4' }))?.status).toBe(200)
		const response = await serve({ Range: 'Bytes=1-3' })
		expect(response?.status).toBe(206)
		expect(response?.headers.get('Content-Range')).toBe('bytes 1-3/5')
		expect(await response?.text()).toBe('ell')
		expect((await serve({ Range: 'bytes=9-' }))?.status).toBe(416)
		expect((await serve({ 'If-None-Match': '"' + sha256 + '"' }))?.status).toBe(
			304,
		)
		db.close()
	},
)

test('history migration preserves legacy rows and distinguishes two releases at one commit', () => {
	const db = new DatabaseSync(':memory:')
	db.exec(`CREATE TABLE saved_packages(id TEXT PRIMARY KEY,user_id TEXT,source_id TEXT,has_app INTEGER,is_internet_visible INTEGER,deleted_at TEXT);
 CREATE TABLE entity_sources(id TEXT,entity_id TEXT,entity_kind TEXT,user_id TEXT,published_commit TEXT,serving_commit TEXT,deleted_at TEXT);
 CREATE TABLE package_capability_approvals(package_id TEXT,owner_user_id TEXT,published_commit TEXT);
 CREATE TABLE publish_builds(id TEXT);
 INSERT INTO entity_sources VALUES('s','p','package','o','head','head',NULL);`)
	const apply = (name: string) =>
		db.exec(
			readFileSync(
				new URL('../../migrations/' + name + '.sql', import.meta.url),
				'utf8',
			),
		)
	apply('0325-package-app-served-commits')
	apply('0326-package-app-record-current-approval')
	db.exec("INSERT INTO saved_packages VALUES('p','o','s',1,0,NULL)")
	apply('0466-package-app-assets')
	db.exec(
		"UPDATE entity_sources SET assets_manifest_digest='one'; UPDATE entity_sources SET assets_manifest_digest='two'; UPDATE entity_sources SET assets_manifest_digest='one'",
	)
	const count = () =>
		db.prepare('SELECT count(*) AS n FROM package_app_asset_releases').get()?.[
			'n'
		]
	expect(count()).toBe(2)
	apply('0468-public-asset-releases')
	db.exec(
		"UPDATE saved_packages SET is_internet_visible=1; UPDATE entity_sources SET assets_manifest_digest='unapproved'; INSERT INTO package_capability_approvals VALUES('p','o','head'); UPDATE entity_sources SET assets_manifest_digest='public'",
	)
	expect(
		db
			.prepare(
				'SELECT assets_manifest_digest FROM package_app_asset_releases WHERE was_public=1',
			)
			.all(),
	).toEqual([{ assets_manifest_digest: 'public' }])
	db.exec(
		"UPDATE saved_packages SET is_internet_visible=0; UPDATE entity_sources SET assets_manifest_digest='private'",
	)
	expect(count()).toBe(5)
	expect(
		db.prepare('SELECT count(*) AS n FROM package_app_served_commits').get()?.[
			'n'
		],
	).toBe(2)
	db.exec("UPDATE saved_packages SET user_id='new'")
	expect(count()).toBe(0)
	db.close()
})
