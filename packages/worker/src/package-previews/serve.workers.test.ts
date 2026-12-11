import { env } from 'cloudflare:workers'
import {
	applyD1Migrations,
	createExecutionContext,
	type D1Migration,
	waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, expect, test, vi } from 'vitest'
import { handlePackageAppOriginRequest } from '#app/package-app-origin.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { checkPackageAppRateLimit } from '#worker/package-runtime/package-app-rate-limit.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import {
	publishBuildBlobKey,
	publishBuildDocumentKey,
} from '#worker/publish-offload/store.ts'
import { isRuntimeWorkerOwnedRequest } from '#worker/runtime-worker-routing.ts'
import { ensureUsageRollupsTestSchema } from '#worker/usage/test-schema.ts'
import { buildPackagePreviewHostLabel } from '@kody-internal/shared/package-app-host-label.ts'
import { issueStaticPreviewPass } from './access.ts'
import { buildPreviewUrl, previewPassQueryParam } from './address.ts'
import { reservePackagePreview, revokePackagePreview } from './repo.ts'

beforeAll(async () => {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await ensureOrgsTestSchema(env.APP_DB)
	await ensureUsageRollupsTestSchema(env.APP_DB)
	await env.APP_DB.prepare(
		'CREATE TABLE IF NOT EXISTS saved_packages (id TEXT PRIMARY KEY, user_id TEXT, source_id TEXT, deleting_at TEXT, deleted_at TEXT)',
	).run()
	await env.APP_DB.prepare(
		'CREATE TABLE IF NOT EXISTS entity_sources (id TEXT PRIMARY KEY, serving_commit TEXT)',
	).run()
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(({ name }) => /^(0247|0401|0402)-/.test(name)),
	)
})

test.each([
	{ hosted: false, revoke: 'delete' as const },
	{ hosted: true, revoke: 'delete' as const },
	{ hosted: false, revoke: 'source delete' as const },
	{ hosted: true, revoke: 'source transfer' as const },
])(
	'static preview ACL in the package app origin handler (wildcard: $hosted, revoke: $revoke)',
	async ({ hosted, revoke }) => {
		const previewId = crypto.randomUUID().replaceAll('-', '').slice(0, 24)
		const hostLabel = await buildPackagePreviewHostLabel({
			id: previewId,
			leaf: hosted ? 'a'.repeat(63) : 'site',
			handle: 'publisher',
		})
		expect(hostLabel.length).toBeLessThanOrEqual(63)
		const appOrigin = 'https://app.example.test'
		const packageAppOrigin = hosted ? 'https://apps.example.net' : null
		const runtime = {
			...env,
			APP_BASE_URL: appOrigin,
			PACKAGE_APP_BASE_URL: packageAppOrigin ?? '',
			SENTRY_ENVIRONMENT: hosted ? 'production' : 'preview',
		} as unknown as Env
		const url = buildPreviewUrl({
			previewId,
			hostLabel,
			appOrigin,
			packageAppOrigin,
		})
		const orgId = `publisher-${previewId}`
		await env.APP_DB.prepare(
			'INSERT INTO orgs(id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
		)
			.bind(orgId, orgId, '2026-01-01', '2026-01-01')
			.run()
		const source =
			revoke === 'delete'
				? null
				: { packageId: `app-${previewId}`, sourceId: `source-${previewId}` }
		if (source) {
			await env.APP_DB.prepare(
				'INSERT INTO saved_packages(id, user_id, source_id) VALUES (?, ?, ?)',
			)
				.bind(source.packageId, orgId, source.sourceId)
				.run()
		}
		await reservePackagePreview({
			db: env.APP_DB,
			id: previewId,
			hostLabel,
			orgId,
			kind: 'static',
			creatorUserId: 'creator',
			destinationLeaf: 'site',
			source,
		})
		const content =
			revoke === 'source delete'
				? '<h1>Built preview</h1>'
				: '<html><body>Built preview</body></html>'
		const hash = await sha256Hex(content)
		const image = Uint8Array.of(0, 255, 128, 1)
		const imageHash = await sha256Hex(image)
		const buildId = crypto.randomUUID()
		const document = JSON.stringify({
			purpose: 'direct_assets',
			version: 1,
			files: [
				{ path: 'image.png', size: image.byteLength, chunks: [imageHash] },
				{ path: 'index.html', size: content.length, chunks: [hash] },
			],
		})
		const digest = await sha256Hex(document)
		await Promise.all([
			env.APP_DB.prepare(
				'UPDATE package_previews SET build_id = ?, deployment_digest = ? WHERE id = ?',
			)
				.bind(buildId, digest, previewId)
				.run(),
			env.REPO_SESSION_BLOBS.put(
				publishBuildDocumentKey(buildId, digest),
				document,
			),
			env.REPO_SESSION_BLOBS.put(publishBuildBlobKey(buildId, hash), content),
			env.REPO_SESSION_BLOBS.put(
				publishBuildBlobKey(buildId, imageHash),
				image,
			),
		])
		const send = async (target: URL, init?: RequestInit) => {
			const request = new Request(target, init)
			expect(isRuntimeWorkerOwnedRequest(request, runtime)).toBe(true)
			const ctx = createExecutionContext()
			const response = await handlePackageAppOriginRequest(
				request,
				runtime,
				ctx,
			)
			await waitOnExecutionContext(ctx)
			if (!response)
				throw new Error('Preview request fell through the package app handler.')
			return response
		}
		expect((await send(url)).status).toBe(404)
		const pass = await issueStaticPreviewPass({
			db: env.APP_DB,
			orgId,
			previewId,
			origin: url.origin,
			ttlSeconds: 60,
		})
		if (!pass) throw new Error('Missing pass.')
		const shareUrl = new URL(url)
		shareUrl.searchParams.set(previewPassQueryParam, pass.token)
		expect((await send(shareUrl, { method: 'POST' })).status).toBe(405)
		if (hosted) {
			const other = new URL(shareUrl)
			other.port = '8443'
			expect((await send(other)).status).toBe(404)
			other.port = ''
			other.hostname = other.hostname.replace('--h--', '--other--')
			expect((await send(other)).status).toBe(404)
		}
		const redemption = await send(shareUrl)
		expect(redemption.status).toBe(302)
		expect(redemption.headers.get('Location')).toBe(url.href)
		const cookie = redemption.headers.get('Set-Cookie')?.split(';')[0]
		if (!cookie) throw new Error('Missing pass cookie.')
		const headers = { Cookie: cookie }
		const served = await send(url, { headers })
		expect(served.status).toBe(200)
		expect(await served.text()).toBe(
			revoke === 'source delete'
				? '<h1>Built preview</h1><aside>Preview</aside>'
				: '<html><body><aside>Preview</aside>Built preview</body></html>',
		)
		expect(served.headers.get('X-Robots-Tag')).toContain('noindex')
		expect(served.headers.get('Cache-Control')).toContain('no-store')
		expect(served.headers.get('Referrer-Policy')).toBe('no-referrer')
		const head = await send(url, { method: 'HEAD', headers })
		expect(head.status).toBe(200)
		expect(await head.text()).toBe('')
		expect(
			(await send(url, { headers: { ...headers, 'Service-Worker': 'script' } }))
				.status,
		).toBe(405)
		expect(
			await env.APP_DB.prepare(
				"SELECT event_count, total_bytes FROM usage_rollups WHERE user_id = ? AND metric = 'api_call'",
			)
				.bind(orgId)
				.first(),
		).toEqual({ event_count: 2, total_bytes: content.length })
		const servedImage = await send(new URL('image.png', url), { headers })
		expect(servedImage.status).toBe(200)
		expect(servedImage.headers.get('Content-Type')).toBe('image/png')
		expect(new Uint8Array(await servedImage.arrayBuffer())).toEqual(image)
		await env.APP_DB.prepare(
			"UPDATE package_preview_passes SET expires_at = '2026-01-01' WHERE preview_id = ?",
		)
			.bind(previewId)
			.run()
		expect((await send(url, { headers })).status).toBe(404)
		await env.APP_DB.prepare(
			'UPDATE package_preview_passes SET expires_at = ? WHERE preview_id = ?',
		)
			.bind(pass.expiresAt, previewId)
			.run()
		const restored = await send(url, { headers })
		expect(restored.status).toBe(200)
		expect(await restored.text()).toContain('<aside>Preview</aside>')
		if (hosted) {
			await env.REPO_SESSION_BLOBS.put(
				publishBuildBlobKey(buildId, hash),
				content.replace('Built preview', 'Wrong preview'),
			)
			const corrupt = await send(url, { headers })
			await expect(corrupt.text()).rejects.toThrow()
		}
		if (revoke === 'delete') {
			vi.useFakeTimers({ toFake: ['Date'] })
			try {
				const now = Date.now()
				vi.setSystemTime(now)
				const bucket = {
					buckets: env.PACKAGE_APP_RATE_LIMIT_BUCKET,
					packageId: `preview:${previewId}`,
					windowSeconds: 60,
					nowMilliseconds: now,
					...(hosted
						? { key: 'all-passes', limit: 600 }
						: { key: `pass:${pass.token}`, limit: 300 }),
				}
				let remaining = bucket.limit
				while (remaining > 0) {
					const rate = await checkPackageAppRateLimit(bucket)
					expect(rate.allowed).toBe(true)
					remaining = rate.remaining
				}
				const limited = await send(url, { method: 'HEAD', headers })
				expect(limited.status).toBe(429)
				expect(limited.headers.get('Retry-After')).toBe(
					String(60 - (Math.floor(now / 1000) % 60)),
				)
			} finally {
				vi.useRealTimers()
			}
		}
		if (revoke === 'source delete' && source) {
			await env.APP_DB.prepare('DELETE FROM saved_packages WHERE id = ?')
				.bind(source.packageId)
				.run()
		} else if (revoke === 'source transfer' && source) {
			await env.APP_DB.prepare(
				'UPDATE saved_packages SET user_id = ? WHERE id = ?',
			)
				.bind('new-owner', source.packageId)
				.run()
		} else {
			await revokePackagePreview({ db: env.APP_DB, orgId, previewId })
		}
		expect((await send(url, { headers })).status).toBe(404)
	},
)
