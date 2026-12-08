import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { beforeEach, expect, test } from 'vitest'
import { ensurePackageAppCustomHostnamesTestSchema } from '#worker/test-support/package-app-custom-hostnames-test-schema.ts'
import {
	accessFixture,
	accessFixtureOrigin,
	packageAppSessionCookieFor,
	seedPackageAppAccessFixture,
} from '#worker/test-support/package-app-access-fixture.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { packageAppCookiePrefix } from '#worker/package-runtime/package-app-cookie-prefix.ts'

beforeEach(async () => {
	await ensurePackageAppCustomHostnamesTestSchema()
})

function configureProductionOrigins() {
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.APP_BASE_URL = 'https://app.kody.test:8788'
	mutableEnv.PACKAGE_APP_BASE_URL = 'https://packages.isolated.test'
	mutableEnv.SENTRY_ENVIRONMENT = 'production'
}

async function workerFetch(url: string, init: RequestInit = {}) {
	return await exports.default.fetch(
		new Request(url, { redirect: 'manual', ...init }),
	)
}

async function publishAssets(app: { id: string; slug: string }) {
	const { orgId, orgSlug, publicApp } = accessFixture
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			serving_commit, manifest_path, source_root, created_at, updated_at
		) VALUES (?, ?, 'package', ?, ?, ?, ?, 'package.json', '/', ?, ?)`,
	)
		.bind(
			`src-${app.id}`,
			orgId,
			app.id,
			`repo-${app.id}`,
			publicApp.approvedCommit,
			publicApp.approvedCommit,
			'2026-10-14T00:00:00.000Z',
			'2026-10-14T00:00:00.000Z',
		)
		.run()
	const source = await getEntitySourceById(env.APP_DB, `src-${app.id}`)
	if (!source) throw new Error('Missing fixture source')
	await writePublishedSourceSnapshot({
		env,
		source,
		files: {
			'package.json': JSON.stringify({
				name: `@${orgSlug}/${app.slug}`,
				kody: {
					description: 'Resource policy fixture',
					app: {
						entry: './app.ts',
						assets: { directory: 'public', immutable: ['chunks'] },
					},
				},
			}),
			'public/theme.css': ':root { --brand: #1d232a }',
			'public/chunks/icon.123.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
		},
	})
}

async function seed() {
	configureProductionOrigins()
	await seedPackageAppAccessFixture()
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(({ name }) =>
			name.endsWith('-package-app-served-commits.sql'),
		),
	)
	await publishAssets(accessFixture.privateApp)
	await publishAssets(accessFixture.publicApp)
}

const corp = 'Cross-Origin-Resource-Policy'
// A sibling package-app host is same-site, so the browser attaches this
// host's package session to its subresource loads.
const siblingSubresource = {
	'Sec-Fetch-Site': 'same-site',
	'Sec-Fetch-Mode': 'no-cors',
	'Sec-Fetch-Dest': 'style',
}

test('a private app asset served with a package session is same-origin only', async () => {
	await seed()
	const { privateApp } = accessFixture
	const base = `${accessFixtureOrigin}/packages/${privateApp.slug}/_assets`
	const member = await packageAppSessionCookieFor('member')
	for (const path of ['/theme.css', '/chunks/icon.123.svg']) {
		const response = await workerFetch(`${base}${path}`, {
			headers: { ...siblingSubresource, Cookie: member },
		})
		expect({ path, status: response.status }).toEqual({ path, status: 200 })
		expect({ path, corp: response.headers.get(corp) }).toEqual({
			path,
			corp: 'same-origin',
		})
		await response.body?.cancel()
	}
	const anonymous = await workerFetch(`${base}/theme.css`, {
		headers: siblingSubresource,
	})
	expect(anonymous.status).toBe(403)
	expect(anonymous.headers.get(corp)).toBe('same-origin')
	await anonymous.body?.cancel()
})

test('public app assets stay embeddable only while served anonymously', async () => {
	await seed()
	const { publicApp } = accessFixture
	const base = `${accessFixtureOrigin}/packages/${publicApp.slug}/_assets`
	for (const path of ['/theme.css', '/chunks/icon.123.svg']) {
		const anonymous = await workerFetch(`${base}${path}`)
		expect({ path, status: anonymous.status }).toEqual({ path, status: 200 })
		expect({ path, corp: anonymous.headers.get(corp) }).toEqual({
			path,
			corp: null,
		})
		await anonymous.body?.cancel()
	}
	const signedIn = await workerFetch(`${base}/theme.css`, {
		headers: {
			...siblingSubresource,
			Cookie: await packageAppSessionCookieFor('member', publicApp.slug),
		},
	})
	expect(signedIn.status).toBe(200)
	expect(signedIn.headers.get(corp)).toBe('same-origin')
	await signedIn.body?.cancel()
	const prefix = await packageAppCookiePrefix(publicApp.id)
	for (const [path, expected] of [
		['/theme.css', 'same-origin'],
		// Published immutable bytes never depend on cookies and are shared-cached.
		['/chunks/icon.123.svg', null],
	] as const) {
		const withAppCookie = await workerFetch(`${base}${path}`, {
			headers: { ...siblingSubresource, Cookie: `${prefix}session=1` },
		})
		expect({ path, status: withAppCookie.status }).toEqual({
			path,
			status: 200,
		})
		expect({ path, corp: withAppCookie.headers.get(corp) }).toEqual({
			path,
			corp: expected,
		})
		await withAppCookie.body?.cancel()
	}
})
