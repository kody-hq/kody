import type * as EntitySourcesModule from '#worker/repo/entity-sources.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { http, HttpResponse } from 'msw'
import { gzipSync } from 'node:zlib'
import { expect, test, vi } from 'vitest'
import {
	encodeGitFlushPkt,
	encodeGitPktLine,
} from '#worker/repo/git-pkt-line.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'

const noted = vi.hoisted(() => [] as Array<unknown>)
const reported = vi.hoisted(() => [] as Array<Array<unknown>>)
const reopened = vi.hoisted(() => [] as Array<unknown>)

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: async () => ({ lockedAt: null }),
}))

vi.mock('#worker/repo/entity-sources.ts', async (importOriginal) => ({
	...(await importOriginal<typeof EntitySourcesModule>()),
	markEntitySourcePendingExternalReconcile: async (
		_db: unknown,
		input: { id: string; userId: string; tokenExpiresAt: string },
	) => {
		reopened.push({ id: input.id, userId: input.userId })
		return true
	},
}))

vi.mock('#worker/package-runtime/package-app-authority.ts', () => ({
	notePackageAppPublishRequester: async (input: {
		scope: unknown
		personId: string
		commit: string
	}) => {
		noted.push({
			scope: input.scope,
			personId: input.personId,
			commit: input.commit,
		})
	},
}))

vi.mock('#worker/api-tokens/service.ts', () => ({
	authenticateApiToken: async () => ({
		ok: true,
		record: {
			user_id: 'user-pusher',
			org_id: 'org-1',
			org_binding: 'user',
			scopes: null,
		},
	}),
	getApiTokenIssuedAtMs: () => 0,
	recordApiTokenUse: async ({ record }: { record: unknown }) => record,
}))

vi.mock('#worker/mcp-auth-user-context.ts', () => ({
	buildMcpUserContextFromGrantProps: async () => ({
		user: { userId: 'user-pusher', username: 'pusher' },
		emailVerified: true,
		suspended: false,
		passwordChangedAt: null,
	}),
}))

vi.mock('#worker/password-change-lockout.ts', () => ({
	isCredentialInvalidatedByStoredPasswordChange: () => false,
}))

vi.mock('#worker/repo/git-http-target.ts', () => ({
	resolveGitHttpTargetAccess: async () => ({
		ownerHandle: 'acme',
		repoName: 'app',
		resourceKind: 'package',
		resourceId: 'pkg-app',
		resourceOrgId: ownerIdFromStored('org-acme'),
		sourceId: 'source-app',
		repoId: 'app',
		canRead: true,
		canWrite: true,
	}),
}))

vi.mock('#worker/repo/artifacts.ts', () => ({
	buildAuthenticatedArtifactsRemote: ({ remote }: { remote: string }) => remote,
	parseArtifactTokenSecret: (token: string) => token,
	resolveExistingArtifactSourceRepo: async () => ({
		info: async () => ({ remote: artifactsRemote, defaultBranch: 'main' }),
		createToken: async () => ({ plaintext: 'art_token' }),
	}),
}))

vi.mock('#app/rate-limit.ts', () => ({
	checkRateLimit: async () => ({ allowed: true }),
}))

vi.mock('#worker/audit-log.ts', () => ({
	getRequestIp: () => '203.0.113.10',
}))

vi.mock('#worker/outbound/typed-failure.ts', () => ({
	reportHandledError: (...args: Array<unknown>) => reported.push(args),
}))

const { handlePublicPackageGitHttpRequest } =
	await import('./public-package-git-http.ts')

const artifactsRemote =
	'https://acct.artifacts.cloudflare.net/git/default/app.git'
const apiToken = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`
const packResult = '000eunpack ok\n0000'

function pushRequest(body: string) {
	return new Request('https://kody.codes/@acme/app.git/git-receive-pack', {
		method: 'POST',
		headers: {
			Authorization: `Basic ${btoa(`pusher:${apiToken}`)}`,
			'Content-Type': 'application/x-git-receive-pack-request',
		},
		body,
	})
}

test('a package push notes the authenticated pusher for each pushed commit', async () => {
	noted.length = 0
	reopened.length = 0
	const newOid = '2'.repeat(40)
	const body =
		encodeGitPktLine(
			`${'1'.repeat(40)} ${newOid} refs/heads/main\0 report-status\n`,
		) +
		encodeGitFlushPkt() +
		'PACK-bytes'
	const forwarded: Array<string> = []
	using _server = createMswNodeServer([
		http.post(`${artifactsRemote}/git-receive-pack`, async ({ request }) => {
			forwarded.push(await request.text())
			return HttpResponse.text(packResult, { status: 200 })
		}),
	])
	const pending: Array<Promise<unknown>> = []
	const response = await handlePublicPackageGitHttpRequest(
		pushRequest(body),
		{ APP_DB: {} } as unknown as Env,
		(promise) => pending.push(promise),
	)
	expect(response!.status).toBe(200)
	expect(await response!.text()).toBe(packResult)
	await Promise.all(pending)
	expect(forwarded).toEqual([body])
	expect(noted).toEqual([
		{
			scope: { orgId: 'org-acme', packageId: 'pkg-app' },
			personId: 'user-pusher',
			commit: newOid,
		},
	])
	expect(reopened).toEqual([{ id: 'source-app', userId: 'org-acme' }])
})

test('a rejected package push leaves the reconcile window alone', async () => {
	reopened.length = 0
	using _server = createMswNodeServer([
		http.post(`${artifactsRemote}/git-receive-pack`, () =>
			HttpResponse.text('denied', { status: 403 }),
		),
	])
	const response = await handlePublicPackageGitHttpRequest(
		pushRequest(encodeGitFlushPkt()),
		{ APP_DB: {} } as unknown as Env,
		() => {},
	)
	expect(response!.status).toBe(200)
	expect(await response!.text()).toContain('rejected git-receive-pack')
	expect(reopened).toEqual([])
})

test('a gzip-encoded package push is decoded before forwarding and still notes its commit', async () => {
	noted.length = 0
	const newOid = '4'.repeat(40)
	const body =
		encodeGitPktLine(
			`${'1'.repeat(40)} ${newOid} refs/heads/main\0 report-status\n`,
		) +
		encodeGitFlushPkt() +
		`PACK-${'payload'.repeat(200)}`
	const forwarded: Array<Uint8Array> = []
	using _server = createMswNodeServer([
		http.post(`${artifactsRemote}/git-receive-pack`, async ({ request }) => {
			forwarded.push(new Uint8Array(await request.arrayBuffer()))
			return HttpResponse.text(packResult, { status: 200 })
		}),
	])
	const response = await handlePublicPackageGitHttpRequest(
		new Request('https://kody.codes/@acme/app.git/git-receive-pack', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${apiToken}`,
				'Content-Type': 'application/x-git-receive-pack-request',
				'Content-Encoding': 'gzip',
			},
			body: gzipSync(Buffer.from(body)),
		}),
		{ APP_DB: {} } as unknown as Env,
	)
	expect(response!.status).toBe(200)
	await response!.arrayBuffer()
	expect(forwarded).toEqual([new TextEncoder().encode(body)])
	expect(noted).toEqual([
		{
			scope: { orgId: 'org-acme', packageId: 'pkg-app' },
			personId: 'user-pusher',
			commit: newOid,
		},
	])
})

test('receive-pack prefix read errors are reported before the push is rejected', async () => {
	reported.length = 0
	const readError = new Error('receive-pack body stream failed')
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.error(readError)
		},
	})
	const response = await handlePublicPackageGitHttpRequest(
		new Request('https://kody.codes/@acme/app.git/git-receive-pack', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${apiToken}`,
				'Content-Type': 'application/x-git-receive-pack-request',
			},
			body,
			duplex: 'half',
		} as RequestInit & { duplex: 'half' }),
		{ APP_DB: {} } as unknown as Env,
	)

	expect(response?.status).toBe(200)
	expect(await response?.text()).toContain('Kody could not read this push')
	expect(reported).toContainEqual([
		'public-package-git-http-read-receive-pack-prefix',
		readError,
	])
})
