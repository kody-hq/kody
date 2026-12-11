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

test('findShadowingZoneRoutes detects wildcard route shadowing without exact override', () => {
	const shadowing = findShadowingZoneRoutes({
		hostname: 'status.kody.build',
		workerName: 'kody-status',
		routes: [{ pattern: '*kody.build/*', script: 'kody-domain-redirect' }],
	})
	expect(shadowing).toEqual([
		{ pattern: '*kody.build/*', script: 'kody-domain-redirect' },
	])
})

test('findShadowingZoneRoutes allows wildcard route when explicit custom-domain override targets kody-status', () => {
	const shadowing = findShadowingZoneRoutes({
		hostname: 'status.kody.build',
		workerName: 'kody-status',
		routes: [
			{ pattern: '*kody.build/*', script: 'kody-domain-redirect' },
			{ pattern: 'status.kody.build/*', script: 'kody-status' },
		],
	})
	expect(shadowing).toEqual([])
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

test('checkCustomDomainHealth flags 3xx redirect as redirect-shadowed', async () => {
	const result = await checkCustomDomainHealth({
		hostname: 'status.kody.build',
		expectedCommit: 'abc123',
		fetchFn: async () =>
			new Response(null, {
				status: 301,
				headers: { location: 'https://kody.codes/health' },
			}),
	})
	expect(result).toMatchObject({
		hostname: 'status.kody.build',
		ok: false,
		status: 301,
		location: 'https://kody.codes/health',
		reason: 'redirect-shadowed',
	})
})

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

test('checkCustomDomainHealth validates legacy host 308 redirect to canonical host', async () => {
	const okLegacy = await checkCustomDomainHealth({
		hostname: 'status.kody.codes',
		expectedCommit: 'abc123',
		expectedRedirectTarget: 'https://status.kody.build/health',
		fetchFn: async () =>
			new Response(null, {
				status: 308,
				headers: { location: 'https://status.kody.build/health' },
			}),
	})
	expect(okLegacy).toMatchObject({ ok: true, status: 308, reason: 'ok' })

	const shadowedLegacy = await checkCustomDomainHealth({
		hostname: 'status.kody.codes',
		expectedCommit: 'abc123',
		expectedRedirectTarget: 'https://status.kody.build/health',
		fetchFn: async () =>
			new Response(null, {
				status: 301,
				headers: { location: 'https://kody.codes/health' },
			}),
	})
	expect(shadowedLegacy).toMatchObject({
		ok: false,
		status: 301,
		reason: 'redirect-shadowed',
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
