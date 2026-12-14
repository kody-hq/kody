import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import {
	apexZoneForHostname,
	checkCustomDomainHealth,
	checkZoneRoutesForDomain,
	findShadowingZoneRoutes,
	parseStatusCustomDomains,
} from './check-status-routes.ts'

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'..',
	'..',
)

test('parseStatusCustomDomains reads packages/status/wrangler.jsonc', () => {
	const raw = readFileSync(
		path.join(repoRoot, 'packages/status/wrangler.jsonc'),
		'utf8',
	)
	const parsed = parseStatusCustomDomains(raw)
	expect(parsed.workerName).toBe('kody-status')
	expect(parsed.canonicalDomain).toBe('status.kody.build')
	expect(parsed.customDomains).toContain('status.kody.build')
	expect(parsed.customDomains).toContain('status.kody.codes')
})

test('only an exact status override prevents the wildcard redirect from shadowing health checks', () => {
	const wildcard = { pattern: '*kody.build/*', script: 'kody-domain-redirect' }
	const status = { hostname: 'status.kody.build', workerName: 'kody-status' }
	expect(findShadowingZoneRoutes({ ...status, routes: [wildcard] })).toEqual([
		{ pattern: '*kody.build/*', script: 'kody-domain-redirect' },
	])
	expect(
		findShadowingZoneRoutes({
			...status,
			routes: [
				wildcard,
				{ pattern: 'status.kody.build/*', script: 'kody-status' },
			],
		}),
	).toEqual([])
})

test('findShadowingZoneRoutes ignores http-only, wrong-case path, and omitted-path routes', () => {
	const shadowing = findShadowingZoneRoutes({
		hostname: 'status.kody.codes',
		workerName: 'kody-status',
		routes: [
			{ pattern: 'http://*kody.codes/*', script: 'other-worker' },
			{ pattern: '*kody.codes/HEALTH', script: 'other-worker' },
			{ pattern: '*kody.codes', script: 'other-worker' },
		],
	})
	expect(shadowing).toEqual([])
})

const canonicalHealth = 'https://status.kody.build/health'
const otherHealth = 'https://kody.codes/health'
test.each([
	{
		hostname: 'status.kody.build',
		expectedRedirectTarget: undefined,
		status: 301,
		location: otherHealth,
		ok: false,
		reason: 'redirect-shadowed',
	},
	{
		hostname: 'status.kody.codes',
		expectedRedirectTarget: canonicalHealth,
		status: 308,
		location: canonicalHealth,
		ok: true,
		reason: 'ok',
	},
	{
		hostname: 'status.kody.codes',
		expectedRedirectTarget: canonicalHealth,
		status: 301,
		location: otherHealth,
		ok: false,
		reason: 'redirect-shadowed',
	},
])(
	'$hostname health redirect $status to $location is $reason',
	async ({
		hostname,
		expectedRedirectTarget,
		status,
		location,
		ok,
		reason,
	}) => {
		const result = await checkCustomDomainHealth({
			hostname,
			expectedCommit: 'abc123',
			expectedRedirectTarget,
			fetchFn: async () =>
				new Response(null, { status, headers: { location } }),
		})
		expect(result).toMatchObject({ hostname, ok, status, reason, location })
	},
)

test('checkCustomDomainHealth validates ok and expected commit', async () => {
	const okResult = await checkCustomDomainHealth({
		hostname: 'status.kody.build',
		expectedCommit: 'abc123',
		fetchFn: async () =>
			Response.json({ ok: true, commit: 'abc123' }, { status: 200 }),
	})
	expect(okResult).toMatchObject({ ok: true, commit: 'abc123', reason: 'ok' })

	const mismatch = await checkCustomDomainHealth({
		hostname: 'status.kody.build',
		expectedCommit: 'abc123',
		fetchFn: async () =>
			Response.json({ ok: true, commit: 'def456' }, { status: 200 }),
	})
	expect(mismatch).toMatchObject({
		ok: false,
		commit: 'def456',
		reason: 'commit-mismatch',
	})
})

test('checkZoneRoutesForDomain skips cleanly when API token lacks zone read permission', async () => {
	expect(apexZoneForHostname('status.kody.build')).toBe('kody.build')
	const result = await checkZoneRoutesForDomain({
		hostname: 'status.kody.build',
		workerName: 'kody-status',
		apiToken: 'test-token',
		fetchFn: async () => new Response('Forbidden', { status: 403 }),
	})
	expect(result.status).toBe('skipped')
})
