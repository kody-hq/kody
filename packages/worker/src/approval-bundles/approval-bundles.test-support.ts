import type * as ServiceModule from '#worker/package-registry/service.ts'
import type * as ServiceModule2 from '#worker/jobs/service.ts'
import { expect, vi } from 'vitest'
import { createSubscriptionDiscoverySourceMocks } from '#worker/test-support/package-subscription-source-mocks.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	approveApprovalBundleItems,
	decideApprovalBundleItem,
} from '#app/approval-bundle-decisions.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { credentialMappingProposeCapability } from '#mcp/capabilities/secrets/credential-mapping-propose.ts'
import {
	enqueuePackageApprovalRequest,
	resolvePackageApprovalRequest,
} from '#worker/package-capabilities/approval-requests-repo.ts'
import {
	mappingFixtureBaseUrl,
	setupPackageCredentialMappingFixture,
	type MappingFixturePerson,
} from '#worker/test-support/package-credential-mapping-fixture.ts'
import type { ApprovalBundleApproveAllEvent } from '#universal/approval-bundles.ts'
import { enqueueWentPublicApproval } from '#worker/package-capabilities/went-public-approval.ts'
import type { ApprovalViewer } from './item-views.ts'
import { loadAccountPackageApproveCapabilitiesData } from '#app/account-package-capability-approval.ts'
import { advancePackageServingCommit } from '#worker/package-capabilities/serving-commit-advance.ts'
import { assertSelfPublishedPackageResolvesNothing } from '#worker/credentials/self-published-package-guard.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	PackageServingUpdateQueue,
	type PackageServingUpdate,
} from '#worker/repo/package-serving-update.ts'

const mocks = vi.hoisted(() => ({
	loadPackageManifestBySourceId: vi.fn(),
}))
export const approvalBundleMocks = mocks

vi.mock('#worker/package-registry/source.ts', () =>
	createSubscriptionDiscoverySourceMocks(mocks.loadPackageManifestBySourceId),
)

vi.mock('#worker/package-registry/service.ts', async (importOriginal) => ({
	...(await importOriginal<typeof ServiceModule>()),
	refreshSavedPackageProjection: async () => undefined,
}))

vi.mock('#worker/jobs/service.ts', async (importOriginal) => ({
	...(await importOriginal<typeof ServiceModule2>()),
	syncPublishedPackageJobs: async () => false,
}))

export async function setup() {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
		grantCreator: true,
	})
	await t.storeKey('team-slack', 'slack')
	await t.db
		.prepare(
			`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, published_commit,
				manifest_path, source_root, created_at, updated_at
			) VALUES (?, ?, 'package', ?, ?, 'commit-1', 'package.json', '/', ?, ?)`,
		)
		.bind(
			t.savedPackage.sourceId,
			t.acmeId,
			t.savedPackage.id,
			`repo-${t.savedPackage.id}`,
			'2026-10-13T00:00:00.000Z',
			'2026-10-13T00:00:00.000Z',
		)
		.run()
	const agent = (person: MappingFixturePerson, packageId?: string) => ({
		env: t.env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: mappingFixtureBaseUrl,
			oauthClientId: 'client-a',
			user: {
				userId: t.people[person].personId,
				email: `${person}@example.com`,
				displayName: person,
			},
			orgBinding: {
				org: { id: t.acmeId, slug: 'acme-clients' },
				role: person === 'bea' ? 'owner' : 'member',
			},
			...(packageId
				? {
						storageContext: {
							sessionId: null,
							appId: null,
							packageId,
							storageId: null,
						},
					}
				: {}),
		}),
	})
	const viewerFor = (person: MappingFixturePerson): ApprovalViewer => ({
		env: t.env,
		baseUrl: mappingFixtureBaseUrl,
		request: t.requestAs(person, person === 'bea' ? 'owner' : 'member'),
	})
	const proposeDailyChat = () =>
		credentialMappingProposeCapability.handler(
			{
				kodyId: 'digest',
				triggers: [
					{
						kind: 'cron',
						name: 'daily',
						credentials: { chat: { name: 'team-slack' } },
					},
				],
				reason: 'Daily digest needs Slack.',
			},
			agent('bea'),
		)
	const pausePublish = () =>
		enqueuePackageApprovalRequest(t.db, {
			packageId: t.savedPackage.id,
			ownerUserId: t.acmeId,
			reason: 'credential_needs_changed',
			pendingCommit: 'e650a38aaaaaaaa',
			baseCommit: 'commit-1',
			details: {
				changes: [
					{
						change: 'added',
						key: 'dns',
						from: null,
						after: { kind: 'secret', provider: 'nextdns', multiple: false },
					},
				],
			},
			requestedByUserId: t.people.bea.stableUserId,
		})
	const user = (person: MappingFixturePerson) =>
		({
			userId: 0,
			username: person,
			mcpUser: { userId: t.people[person].personId, username: person },
		}) as unknown as AuthenticatedAppUser
	const decide = (input: {
		person?: MappingFixturePerson
		bundleId: string
		action: 'approve' | 'deny'
		item: string
		fingerprint: string
	}) => {
		const person = input.person ?? 'bea'
		return decideApprovalBundleItem({
			viewer: viewerFor(person),
			request: new Request(`${mappingFixtureBaseUrl}/approvals`),
			user: user(person),
			bundleId: input.bundleId,
			decision: {
				action: input.action,
				item: input.item,
				fingerprint: input.fingerprint,
			},
		})
	}
	const approveAll = async (input: {
		bundleId: string
		items: Array<{ item: string; fingerprint: string }>
		concurrency?: number
	}) => {
		const events: Array<ApprovalBundleApproveAllEvent> = []
		const results = await approveApprovalBundleItems({
			viewer: viewerFor('bea'),
			request: new Request(`${mappingFixtureBaseUrl}/approvals`),
			user: user('bea'),
			...input,
			onEvent: (event) => events.push(event),
		})
		return { events, results }
	}
	const bundleAudits = async () => {
		const rows = await t.env.AUDIT_DB.prepare(
			`SELECT action, result, credential_kind, details_json
			FROM org_audit_events
			WHERE resource_type = 'approval_bundle' ORDER BY rowid`,
		).all<{
			action: string
			result: string
			credential_kind: string | null
			details_json: string | null
		}>()
		return (rows.results ?? []).map((row) => ({
			action: row.action,
			result: row.result,
			credentialKind: row.credential_kind,
			details: row.details_json ? JSON.parse(row.details_json) : null,
		}))
	}
	const saved = async () => {
		const record = await getSavedPackageById(t.db, {
			userId: t.acmeId,
			packageId: t.savedPackage.id,
		})
		if (!record) throw new Error('Expected a saved package')
		return record
	}
	const recordSelfPublish = async (fingerprint: string) => {
		const request = await enqueueWentPublicApproval({
			env: t.env,
			ownerUserId: t.acmeId,
			savedPackage: await saved(),
			publishedCommit: 'commit-1',
			fingerprint,
			requestedByUserId: t.people.bea.stableUserId,
			selfPublish: true,
		})
		await resolvePackageApprovalRequest(t.db, {
			id: request.id,
			status: 'approved',
			resolvedByUserId: t.people.bea.stableUserId,
		})
	}
	const mockRepoSession = () => {
		const queue = new PackageServingUpdateQueue()
		const publishFromExternalRef = vi.fn(
			async (input: {
				sourceId: string
				newCommit: string
				credentialNeedsApproved: boolean
			}) => {
				expect(input.credentialNeedsApproved).toBe(true)
				await t.db
					.prepare(
						'UPDATE entity_sources SET published_commit = ? WHERE id = ? AND deleted_at IS NULL',
					)
					.bind(input.newCommit, input.sourceId)
					.run()
				await advancePackageServingCommit({
					env: t.env,
					userId: t.acmeId,
					sourceId: input.sourceId,
					commit: input.newCommit,
				})
				return { status: 'published' }
			},
		)
		Object.assign(t.env, {
			REPO_SESSION: {
				idFromName: (name: string) => name,
				get: () => ({
					updatePackageServing: (update: PackageServingUpdate) =>
						queue.run(t.env, update),
					publishFromExternalRef,
				}),
			},
		})
		return publishFromExternalRef
	}
	return {
		...t,
		agent,
		viewerFor,
		proposeDailyChat,
		pausePublish,
		decide,
		approveAll,
		bundleAudits,
		saved,
		recordSelfPublish,
		mockRepoSession,
		resolveThroughSelfPublishGuard: () =>
			assertSelfPublishedPackageResolvesNothing({
				env: t.env,
				request: null,
				packageId: t.savedPackage.id,
				credentialName: 'reporting',
			}),
		loadReview: () =>
			loadAccountPackageApproveCapabilitiesData({
				env: t.env,
				request: new Request(mappingFixtureBaseUrl),
				user: user('bea'),
				packageId: t.savedPackage.id,
			}),
	}
}
