import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	repoPushQueueAttemptsHeader,
	repoPushQueueDepthHeader,
	repoPushQueuePathHeader,
	repoPushQueueSourceIdHeader,
	repoPushQueueWaitMsHeader,
	repoPushQueueWallMsHeader,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'
import { expect, test, vi } from 'vitest'

vi.mock('#worker/api-tokens/service.ts', () => ({
	authenticateApiToken: async () => ({
		ok: true,
		record: {
			user_id: 'user-1',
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
		user: { userId: 'user-1', username: 'kody' },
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
		ownerHandle: 'kody',
		repoName: 'probe',
		resourceKind: 'repo',
		resourceId: 'user-repo-1',
		resourceOrgId: ownerIdFromStored('owner-1'),
		sourceId,
		repoId: 'probe',
		canRead: true,
		canWrite: true,
	}),
}))

vi.mock('#worker/repo/artifacts.ts', () => ({
	buildAuthenticatedArtifactsRemote: ({ remote }: { remote: string }) => remote,
	parseArtifactTokenSecret: (token: string) => token,
	resolveExistingArtifactSourceRepo: async () => ({
		info: async () => ({ remote: artifactsRemote, defaultBranch: 'main' }),
		createToken: async () => ({ plaintext: artifactToken }),
	}),
}))

vi.mock('#app/rate-limit.ts', () => ({
	checkRateLimit: async () => ({ allowed: true }),
}))

vi.mock('#worker/audit-log.ts', () => ({
	getRequestIp: () => '203.0.113.10',
}))

const { handlePublicPackageGitHttpRequest } =
	await import('./public-package-git-http.ts')

const sourceId = '57a9ce42-dfc2-4867-bc01-2c0d05f23f07'
const artifactsRemote =
	'https://acct.artifacts.cloudflare.net/git/default/probe.git'
const artifactToken = 'art_plain_write_token'
const apiToken = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`
const packResult = '000eunpack ok\n0000'

function analyticsDataset() {
	const points: Array<AnalyticsEngineDataPoint> = []
	const binding = {
		writeDataPoint: (point?: AnalyticsEngineDataPoint) => {
			if (point) points.push(point)
		},
	} as AnalyticsEngineDataset
	return { points, binding }
}

async function pushOnce(input: { queue: Fetcher }) {
	const usageEvents = analyticsDataset()
	const response = await handlePublicPackageGitHttpRequest(
		new Request('https://kody.codes/@kody/probe.git/git-receive-pack', {
			method: 'POST',
			headers: {
				Authorization: `Basic ${btoa(`kody:${apiToken}`)}`,
				'Content-Type': 'application/x-git-receive-pack-request',
			},
			body: 'PACK',
		}),
		{
			APP_DB: {},
			USAGE_EVENTS: usageEvents.binding,
			REPO_PUSH_QUEUE: input.queue,
		} as unknown as Env,
	)
	const gitPushes = usageEvents.points
		.filter((point) => point.blobs?.[1] === 'git_push')
		.map((point) => ({
			userId: point.blobs?.[0],
			path: point.blobs?.[2],
			outcome: point.blobs?.[3],
			errorName: point.blobs?.[12],
			durationMs: point.doubles?.[0],
			waitMs: point.doubles?.[5],
			queueDepth: point.doubles?.[6],
			attempts: point.doubles?.[7],
		}))
	return { response: response!, gitPushes }
}

test('one plain-repo push on the canonical remote records one queued git_push', async () => {
	const handedSourceIds: Array<string | null> = []
	const queue = {
		fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
			handedSourceIds.push(
				new Request(input, init).headers.get(repoPushQueueSourceIdHeader),
			)
			return new Response(packResult, {
				status: 200,
				headers: {
					[repoPushQueuePathHeader]: 'v1',
					[repoPushQueueWallMsHeader]: '4500',
					[repoPushQueueWaitMsHeader]: '1200',
					[repoPushQueueDepthHeader]: '3',
					[repoPushQueueAttemptsHeader]: '2',
				},
			})
		},
	} as Fetcher

	const { response, gitPushes } = await pushOnce({ queue })

	expect(response.status).toBe(200)
	expect(await response.text()).toBe(packResult)
	expect(handedSourceIds).toEqual([sourceId])
	expect(gitPushes).toEqual([
		{
			userId: 'owner-1',
			path: 'queued',
			outcome: 'success',
			errorName: '',
			durationMs: 4500,
			waitMs: 1200,
			queueDepth: 3,
			attempts: 2,
		},
	])
})
