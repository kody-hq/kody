import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	adminCredentialNeedsRolloutActivateCapability as activate,
	adminCredentialNeedsRolloutDisableCapability as disable,
	adminCredentialNeedsRolloutStatusCapability as status,
} from './admin-credential-needs-rollout.ts'

const actor = 'a'.repeat(64)
const readerMerge = 'b'.repeat(40)
const front = 'c'.repeat(40)

function context(roles: Array<string>) {
	return {
		env: { ...env, SENTRY_ENVIRONMENT: 'development' },
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.test',
			user: {
				userId: personIdFromStored(actor),
				username: 'operator',
				email: 'operator@example.test',
				displayName: 'Operator',
				roles,
			},
		}),
	}
}

afterEach(() => vi.unstubAllGlobals())

test('rollout controls are admin-only, deployment-gated, fixed and idempotent', async () => {
	const migrations = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, migrations.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, migrations.TEST_AUDIT_MIGRATIONS)
	await env.APP_DB.prepare(
		"INSERT INTO users (username, email, stable_user_id, password_hash) VALUES ('operator', 'operator@example.test', ?, '')",
	)
		.bind(actor)
		.run()
	let runtime = 'd'.repeat(40)
	let servingWorker = 'runtime'
	const fetch = vi.fn(async (input: Request | string) => {
		const url = new URL(typeof input === 'string' ? input : input.url)
		if (url.hostname === 'gratitext--kentcdodds.kody.run')
			return Response.json(
				{ status: 'ok', commitSha: front },
				{ headers: { 'X-Kody-Serving-Worker': servingWorker } },
			)
		if (url.hostname === 'kody-runtime.kody-a99.workers.dev')
			return Response.json(
				{ status: 'ok', commitSha: runtime },
				{ headers: { 'X-Kody-Serving-Worker': 'runtime' } },
			)
		if (url.pathname.endsWith('/pulls/6379'))
			return Response.json({
				merged: true,
				merge_commit_sha: readerMerge,
				head: { sha: 'e'.repeat(40) },
				base: { ref: 'main' },
			})
		if (url.pathname.endsWith(`/compare/${readerMerge}...${front}`)) {
			return Response.json({ status: 'ahead' })
		}
		if (url.pathname.endsWith(`/compare/${readerMerge}...${readerMerge}`)) {
			return Response.json({ status: 'identical' })
		}
		if (url.pathname.endsWith(`/compare/${readerMerge}...${runtime}`)) {
			return Response.json({ status: 'diverged' })
		}
		return new Response(null, { status: 503 })
	})
	vi.stubGlobal('fetch', fetch)
	for (const capability of [status, activate, disable])
		await expect(capability.handler({}, context(['user']))).rejects.toThrow(
			'lacks required role "admin"',
		)
	const admin = context(['admin'])
	await expect(activate.handler({ sql: 'SELECT 1' }, admin)).rejects.toThrow(
		/sql/,
	)
	expect(fetch).not.toHaveBeenCalled()
	await expect(status.handler({}, admin)).resolves.toMatchObject({
		frontSha: null,
		canActivate: false,
	})
	servingWorker = 'front'
	await expect(status.handler({}, admin)).resolves.toEqual({
		epoch: 0,
		enabled: 0,
		frontSha: front,
		runtimeSha: runtime,
		readerMergeSha: readerMerge,
		canActivate: false,
	})
	await expect(activate.handler({}, admin)).rejects.toThrow('epoch=0')
	runtime = readerMerge
	await expect(status.handler({}, admin)).resolves.toMatchObject({
		canActivate: true,
	})
	await expect(activate.handler({}, admin)).resolves.toEqual({
		epoch: 1,
		enabled: 1,
	})
	await expect(activate.handler({}, admin)).resolves.toEqual({
		epoch: 1,
		enabled: 1,
	})
	fetch.mockClear()
	await expect(disable.handler({}, admin)).resolves.toEqual({
		epoch: 1,
		enabled: 0,
	})
	await expect(disable.handler({}, admin)).resolves.toEqual({
		epoch: 1,
		enabled: 0,
	})
	expect(fetch).not.toHaveBeenCalled()
	await expect(activate.handler({}, admin)).resolves.toEqual({
		epoch: 2,
		enabled: 1,
	})

	const { results } = await env.AUDIT_DB.prepare(
		"SELECT action, result, reason, timestamp FROM audit_events WHERE action LIKE 'adminCredentialNeedsRollout%' AND result = 'success' ORDER BY id",
	).all<{
		action: string
		result: string
		reason: string
		timestamp: string
	}>()
	expect(
		results.map((row) => [
			row.action.slice('adminCredentialNeedsRollout'.length),
			row.reason,
		]),
	).toEqual([
		['Status', `actor=${actor};epoch=0;enabled=0`],
		['Status', `actor=${actor};epoch=0;enabled=0`],
		['Status', `actor=${actor};epoch=0;enabled=0`],
		['Activate', `actor=${actor};epoch=1;enabled=1`],
		['Activate', `actor=${actor};epoch=1;enabled=1`],
		['Disable', `actor=${actor};epoch=1;enabled=0`],
		['Disable', `actor=${actor};epoch=1;enabled=0`],
		['Activate', `actor=${actor};epoch=2;enabled=1`],
	])
	expect(
		results.every((row) => Number.isFinite(Date.parse(row.timestamp))),
	).toBe(true)
})
