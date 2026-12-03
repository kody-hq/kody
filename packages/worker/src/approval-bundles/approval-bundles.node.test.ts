import { expect, test, vi } from 'vitest'
import { readCredentialProposalId } from '#universal/credential-contracts.ts'
import { createSubscriptionDiscoverySourceMocks } from '#worker/test-support/package-subscription-source-mocks.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	approveApprovalBundleItems,
	decideApprovalBundleItem,
} from '#app/approval-bundle-decisions.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { approvalBundleCreateCapability } from '#mcp/capabilities/packages/approval-bundle-create.ts'
import { approvalPendingListCapability } from '#mcp/capabilities/packages/approval-pending-list.ts'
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
import { listPendingCredentialProposals } from '#worker/credentials/agent-credential-proposals.ts'
import {
	approvalItemsAwaitingDecision,
	approvalItemsReadyToApprove,
	type ApprovalBundleApproveAllEvent,
	type ApprovalBundleView,
	type ApprovalItemView,
} from '#universal/approval-bundles.ts'
import { insertPackageSecurityAudit } from '#worker/package-capabilities/security-audits-repo.ts'
import { approvePackageCapabilitySet } from '#worker/package-capabilities/capability-approval-service.ts'
import { enqueueWentPublicApproval } from '#worker/package-capabilities/went-public-approval.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import {
	type ApprovalViewer,
	capabilityGrantLines,
	loadApprovalItemView,
} from './item-views.ts'
import {
	approvalBundleClaimLeaseMs,
	deleteApprovalBundlesForMember,
} from './repo.ts'
import { createApprovalBundle, loadApprovalBundleView } from './service.ts'
import { legacyPackageSecurityAudit } from '#worker/package-capabilities/security-audit.test-support.ts'
import { loadAccountPackageApproveCapabilitiesData } from '#app/account-package-capability-approval.ts'
import {
	diffServingCredentialNeeds,
	requireCredentialNeedsApproval,
	reviewsCredentialNeedsAtServingHold,
} from '#worker/credentials/credential-needs-approval.ts'
import { assertCredentialUsesDeclared } from '#worker/credentials/credential-need-enforcement.ts'
import {
	openCredentialClient,
	toCredentialClientError,
} from '#worker/credentials/credential-client.ts'
import {
	readPublishedCredentialNeeds,
	writePublishedCredentialNeeds,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { recordPackageAppPublisher } from '#worker/package-runtime/package-app-authority.ts'
import {
	recordPackageAppProfileGrantNeeds,
	ensurePackageAppProfile,
} from '#worker/package-runtime/package-app-profile.ts'
import { pendingCredentialApprovalUrl } from '#worker/credentials/pending-credential-approval-url.ts'
import * as stampPresence from '#worker/credentials/credential-stamp-presence.ts'
import * as needsClosure from '#worker/credentials/credential-needs-closure.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { insertPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import { buildCapabilitySet } from '#worker/package-capabilities/capability-set.ts'
import { advancePackageServingCommit } from '#worker/package-capabilities/serving-commit-advance.ts'
import {
	emptyDependencySnapshot,
	serializeDependencySnapshot,
} from '#worker/package-capabilities/dependency-snapshot.ts'
import { assertSelfPublishedPackageResolvesNothing } from '#worker/credentials/self-published-package-guard.ts'
import { approveCredentialNeedsRequest } from '#app/account-package-approval-requests.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	PackageServingUpdateQueue,
	type PackageServingUpdate,
} from '#worker/repo/package-serving-update.ts'

const mocks = vi.hoisted(() => ({ loadPackageManifestBySourceId: vi.fn() }))

vi.mock('#worker/package-registry/source.ts', () =>
	createSubscriptionDiscoverySourceMocks(mocks.loadPackageManifestBySourceId),
)

vi.mock('#worker/package-registry/service.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/package-registry/service.ts')
	>()),
	refreshSavedPackageProjection: async () => undefined,
}))

vi.mock('#worker/jobs/service.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#worker/jobs/service.ts')>()),
	syncPublishedPackageJobs: async () => false,
}))

async function setup() {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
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
						'UPDATE entity_sources SET published_commit = ? WHERE id = ?',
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

function bundleItems(view: ApprovalBundleView) {
	return view.groups.flatMap((group) => group.items)
}

test('a newly declared credential pauses an approved public app before publish and is reviewable from a refusal', async () => {
	const t = await setup()
	const source = await getEntitySourceById(t.db, t.savedPackage.sourceId)
	if (!source) throw new Error('Expected a published source')
	const first = await t.loadReview()
	if (!first.ok) throw new Error(first.error)
	await t.db
		.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		)
		.bind(t.savedPackage.id)
		.run()
	await t.db
		.prepare(
			'UPDATE entity_sources SET serving_commit = published_commit WHERE id = ?',
		)
		.bind(source.id)
		.run()
	await insertPackageCapabilityApproval(t.db, {
		id: 'approval-first',
		package_id: t.savedPackage.id,
		owner_user_id: t.acmeId,
		published_commit: 'commit-1',
		fingerprint: first.fingerprint,
		capability_set_json: JSON.stringify(first.entries),
		dependency_snapshot_json: '{}',
		approved_by_user_id: t.people.bea.stableUserId,
		approved_at: '2026-10-13T00:00:00.000Z',
	})
	await expect(
		approvePackageCapabilitySet({
			env: t.env,
			ownerUserId: t.acmeId,
			actorUserId: t.people.bea.stableUserId,
			savedPackage: await t.saved(),
			requestUrl: mappingFixtureBaseUrl,
			expectedFingerprint: first.fingerprint,
			recordPin: true,
		}),
	).resolves.toMatchObject({ wentPublicRequest: null })
	const approval = await requireCredentialNeedsApproval({
		env: t.env,
		source,
		pendingCommit: 'commit-credential',
		files: {
			'package.json': JSON.stringify({
				name: '@acme/digest',
				kody: {
					id: 'digest',
					description: 'Throwaway review app',
					credentials: {
						reporting: {
							kind: 'secret',
							provider: 'example',
							description: 'Read sample reports.',
						},
					},
				},
			}),
		},
	})
	expect(approval?.changes).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ key: 'reporting', change: 'added' }),
		]),
	)
	if (!approval) throw new Error('Expected a paused publish')
	await expect(getEntitySourceById(t.db, source.id)).resolves.toMatchObject({
		published_commit: 'commit-1',
		serving_commit: 'commit-1',
	})
	const waiting = await approvalPendingListCapability.handler(
		{ packages: [t.savedPackage.id] },
		t.agent('bea'),
	)
	expect(waiting.items).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				type: 'publish',
				key: `publish:${approval?.requestId}`,
			}),
		]),
	)
	const review = await t.loadReview()
	expect(review).toMatchObject({
		publishedCommit: 'commit-1',
		review: {
			previousCommit: 'commit-1',
			changes: [
				{
					group: 'credential need',
					label: 'reporting',
					change: 'added',
					after: 'Needs a credential · Key from example',
				},
			],
		},
	})
	const stamp = vi
		.spyOn(stampPresence, 'packageCarriesCredentialStamp')
		.mockResolvedValue(true)
	try {
		const error = await assertCredentialUsesDeclared({
			env: t.env,
			request: t.viewerFor('bea').request,
			orgId: t.acmeId,
			packageId: t.savedPackage.id,
			references: [{ use: 'key', key: 'reporting' }],
		}).catch((error: unknown) => toCredentialClientError(error))
		const reviewHref = review.ok ? review.approveHref : ''
		expect(error).toMatchObject({
			body: {
				code: 'credential_need_undeclared',
				approvalUrl: expect.stringContaining(reviewHref),
				message: expect.stringContaining(reviewHref),
			},
		})
		const after = await approvalPendingListCapability.handler(
			{ packages: [t.savedPackage.id] },
			t.agent('bea'),
		)
		expect(after).toEqual(waiting)
	} finally {
		stamp.mockRestore()
	}
	const publishFromExternalRef = t.mockRepoSession()
	await expect(
		approveCredentialNeedsRequest({
			env: t.env,
			request: new Request(mappingFixtureBaseUrl),
			savedPackage: await t.saved(),
			ownerUserId: t.acmeId,
			actorUserId: t.people.bea.stableUserId,
			requestId: approval.requestId,
		}),
	).resolves.toEqual({ ok: true })
	expect(publishFromExternalRef).toHaveBeenCalledOnce()
	await expect(getEntitySourceById(t.db, source.id)).resolves.toMatchObject({
		published_commit: 'commit-credential',
		serving_commit: 'commit-credential',
	})
})

test('one review of a self-published app serves only the reviewed credential release', async () => {
	const t = await setup()
	vi.mocked(needsClosure.loadPublishedCredentialNeeds).mockRestore()
	const { id: packageId, sourceId } = t.savedPackage
	const actorUserId = t.people.bea.stableUserId
	await t.db
		.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		)
		.bind(packageId)
		.run()
	await t.db
		.prepare(
			'UPDATE entity_sources SET serving_commit = published_commit WHERE id = ?',
		)
		.bind(sourceId)
		.run()
	const source = await getEntitySourceById(t.db, sourceId)
	if (!source) throw new Error('Expected a serving source')
	const empty = await buildCapabilitySet([])
	await insertPackageCapabilityApproval(t.db, {
		id: 'initial-public-pin',
		package_id: packageId,
		owner_user_id: t.acmeId,
		published_commit: 'commit-1',
		fingerprint: empty.fingerprint,
		capability_set_json: '[]',
		dependency_snapshot_json: '{}',
		approved_by_user_id: actorUserId,
		approved_at: '2026-10-13T00:00:00.000Z',
	})
	await t.recordSelfPublish(empty.fingerprint)
	const need = {
		key: 'reporting',
		kind: 'secret' as const,
		provider: 'reports',
		description: 'Read sample reports',
		multiple: false,
	}
	const manifest = {
		name: '@acme/digest',
		kody: {
			id: 'digest',
			description: 'Throwaway review app',
			app: { entry: './app.ts' },
			credentials: { reporting: need },
		},
	}
	mocks.loadPackageManifestBySourceId.mockImplementation(
		async ({ commit }) => ({
			manifest,
			source: { published_commit: commit },
		}),
	)
	const files = { 'package.json': JSON.stringify(manifest) }
	const credentialId = await t.storeKey('demo-report-key', 'reports')
	await t.grantUse(credentialId, 'bea')
	await writePublishedCredentialNeeds({
		env: t.env,
		sourceId,
		publishedCommit: 'commit-1',
		needs: [],
	})
	await ensurePackageAppProfile({
		db: t.db,
		orgId: t.acmeId,
		packageId,
		publisherId: actorUserId,
		now: '2026-10-13T00:00:00.000Z',
	})
	await recordPackageAppPublisher({
		db: t.db,
		scope: { orgId: t.acmeId, packageId },
		personId: actorUserId,
	})
	t.mockRepoSession()
	const stage = async (commit: string) => {
		const current = await getEntitySourceById(t.db, sourceId)
		if (!current) throw new Error('Expected a serving source')
		await expect(
			reviewsCredentialNeedsAtServingHold({
				env: t.env,
				source: current,
				savedPackage: await t.saved(),
			}),
		).resolves.toBe(true)
		await expect(
			requireCredentialNeedsApproval({
				env: t.env,
				source: current,
				pendingCommit: commit,
				files,
			}),
		).resolves.toBeNull()
		await writePublishedCredentialNeeds({
			env: t.env,
			sourceId,
			publishedCommit: commit,
			needs: [need],
		})
		await writePublishedSourceSnapshot({
			env: t.env,
			source: { ...current, published_commit: commit },
			files,
		})
		await recordPackageAppProfileGrantNeeds({
			db: t.db,
			orgId: t.acmeId,
			packageId,
			commit,
			siteRole: null,
			grants: [
				{
					resourceType: 'credential',
					resourceId: credentialId,
					permissions: ['secret:use'],
				},
			],
		})
		await t.db
			.prepare(
				'UPDATE entity_sources SET published_commit = ?, held_commit = NULL WHERE id = ?',
			)
			.bind(commit, sourceId)
			.run()
		await expect(
			advancePackageServingCommit({
				env: t.env,
				sourceId,
				userId: t.acmeId,
				commit,
			}),
		).resolves.toMatchObject({ advanced: false, heldPackageId: packageId })
		const staged = await getEntitySourceById(t.db, sourceId)
		expect(staged).toMatchObject({
			published_commit: commit,
			serving_commit: 'commit-1',
			held_commit: commit,
		})
		if (!staged?.serving_commit || !staged.held_commit)
			throw new Error('Expected separate serving and held commits')
		await expect(
			readPublishedCredentialNeeds({
				env: t.env,
				sourceId,
				publishedCommit: staged.serving_commit,
			}),
		).resolves.toEqual([])
		await expect(
			readPublishedCredentialNeeds({
				env: t.env,
				sourceId,
				publishedCommit: staged.held_commit,
			}),
		).resolves.toMatchObject([{ key: 'reporting' }])
		await expect(
			diffServingCredentialNeeds({ env: t.env, source: staged }),
		).resolves.toMatchObject([{ key: 'reporting', change: 'added' }])
		const review = await t.loadReview()
		if (!review.ok) throw new Error(review.error)
		expect(review.pendingApprovals).toEqual([])
		expect(review.review.changes).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					group: 'credential need',
					label: 'reporting',
					change: 'added',
				}),
				expect.objectContaining({
					group: 'credential',
					label: 'demo-report-key',
					change: 'added',
				}),
				expect.objectContaining({
					group: 'host',
					label: 'api.example.com',
					change: 'added',
				}),
				expect.objectContaining({ group: 'app access grant', change: 'added' }),
			]),
		)
		return review
	}
	const approve = async (expectedFingerprint: string) =>
		approvePackageCapabilitySet({
			env: t.env,
			ownerUserId: t.acmeId,
			actorUserId,
			savedPackage: await t.saved(),
			requestUrl: mappingFixtureBaseUrl,
			expectedFingerprint,
			recordPin: true,
		})
	const first = await stage('commit-held')
	const loadNeeds = needsClosure.loadPublishedCredentialNeeds
	const unavailable = vi
		.spyOn(needsClosure, 'loadPublishedCredentialNeeds')
		.mockImplementation(async (input) => {
			if (input.source?.published_commit === 'commit-1') {
				throw new Error('serving closure temporarily unavailable')
			}
			return await loadNeeds(input)
		})
	try {
		await expect(t.loadReview()).resolves.toMatchObject({
			review: {
				heldCredentialChangesUnavailable: true,
				changes: expect.arrayContaining([
					expect.objectContaining({ group: 'credential', change: 'added' }),
				]),
			},
		})
		await expect(
			loadApprovalItemView(t.viewerFor('bea'), {
				type: 'capabilities',
				packageId,
			}),
		).resolves.toMatchObject({ status: 'pending', canApprove: false })
		await expect(approve(first.approvalFingerprint!)).rejects.toThrow(
			'Credential need changes could not be compared',
		)
		await expect(getEntitySourceById(t.db, sourceId)).resolves.toMatchObject({
			serving_commit: 'commit-1',
			held_commit: 'commit-held',
		})
	} finally {
		unavailable.mockRestore()
	}
	const queued = await approvalPendingListCapability.handler(
		{ packages: [packageId] },
		t.agent('bea'),
	)
	expect(queued.items).toEqual([
		expect.objectContaining({ key: `capabilities:${packageId}` }),
	])
	await expect(t.resolveThroughSelfPublishGuard()).rejects.toMatchObject({
		code: 'credential_need_undeclared',
		approvalUrl: expect.stringContaining('/approve-capabilities'),
	})
	const latest = await stage('commit-republish')
	expect(latest.fingerprint).toBe(first.fingerprint)
	await expect(approve(first.approvalFingerprint!)).rejects.toThrow(
		'Reload, review the updated summary',
	)
	await expect(approve('commit-republish:stale-fingerprint')).rejects.toThrow(
		'Reload, review the updated summary',
	)
	await expect(getEntitySourceById(t.db, sourceId)).resolves.toMatchObject({
		serving_commit: 'commit-1',
		held_commit: 'commit-republish',
	})
	await expect(approve(latest.approvalFingerprint!)).resolves.toMatchObject({
		wentPublicRequest: null,
	})
	await expect(getEntitySourceById(t.db, sourceId)).resolves.toMatchObject({
		serving_commit: 'commit-republish',
		held_commit: null,
	})
	await expect(t.resolveThroughSelfPublishGuard()).resolves.toBeUndefined()
	await expect(
		openCredentialClient(
			{
				env: t.env,
				callerContext: {
					...t.agent('bea', packageId).callerContext,
					request: t.viewerFor('bea').request,
				},
				binding: 'test',
				packageId,
			},
			{ key: 'reporting' },
		),
	).resolves.toMatchObject({
		name: 'demo-report-key',
		hosts: ['api.example.com'],
	})
	const waiting = await approvalPendingListCapability.handler(
		{ packages: [packageId] },
		t.agent('bea'),
	)
	expect(waiting.items).toEqual([])
})

test('a published credential change still links its pending review without duplicating the need', async () => {
	const t = await setup()
	const reporting = {
		kind: 'secret' as const,
		provider: 'example',
		description: 'Read sample reports.',
	}
	mocks.loadPackageManifestBySourceId.mockImplementation(
		async ({ commit }) => ({
			manifest: {
				name: '@acme/digest',
				kody: {
					id: 'digest',
					app: { entry: './app.ts' },
					credentials: commit === 'commit-credential' ? { reporting } : {},
				},
			},
			source: { published_commit: commit },
		}),
	)
	const first = await t.loadReview()
	if (!first.ok) throw new Error(first.error)
	await insertPackageCapabilityApproval(t.db, {
		id: 'approval-first',
		package_id: t.savedPackage.id,
		owner_user_id: t.acmeId,
		published_commit: 'commit-1',
		fingerprint: first.fingerprint,
		capability_set_json: JSON.stringify(first.entries),
		dependency_snapshot_json: serializeDependencySnapshot({
			...emptyDependencySnapshot({
				packageId: t.savedPackage.id,
				kodyId: t.savedPackage.kodyId,
				sourceId: t.savedPackage.sourceId,
				publishedCommit: 'commit-1',
			}),
			reviewDeclarations: {
				unboundNeeds: [],
				credentialNeeds: [],
				manifestFields: [],
			},
		}),
		approved_by_user_id: t.people.bea.stableUserId,
		approved_at: '2026-10-13T00:00:00.000Z',
	})
	await t.db
		.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		)
		.bind(t.savedPackage.id)
		.run()
	const source = await getEntitySourceById(t.db, t.savedPackage.sourceId)
	if (!source) throw new Error('Expected a published source')
	const approval = await requireCredentialNeedsApproval({
		env: t.env,
		source,
		pendingCommit: 'commit-credential',
		files: {
			'package.json': JSON.stringify({
				name: '@acme/digest',
				kody: {
					id: 'digest',
					description: 'Throwaway review app',
					credentials: { reporting },
				},
			}),
		},
	})
	if (!approval) throw new Error('Expected a paused publish')
	await t.db
		.prepare(
			"UPDATE entity_sources SET published_commit = 'commit-credential' WHERE id = ?",
		)
		.bind(source.id)
		.run()
	const review = await t.loadReview()
	if (!review.ok) throw new Error(review.error)
	expect(review.fingerprintMatchesApproval).toBe(true)
	expect(review.unboundNeeds).toEqual(
		expect.arrayContaining([expect.objectContaining({ needKey: 'reporting' })]),
	)
	expect(
		review.review.changes.filter(
			(change) => change.group === 'credential need',
		),
	).toEqual([
		expect.objectContaining({
			label: 'reporting',
			change: 'added',
			row: 'need:reporting',
		}),
	])
	await expect(
		pendingCredentialApprovalUrl({ env: t.env, saved: await t.saved() }),
	).resolves.toEqual(expect.stringContaining(review.approveHref))
})

test('a wider publish holds the serving commit, is listed for approval, and is compared to its pin', async () => {
	const t = await setup()
	mocks.loadPackageManifestBySourceId.mockImplementation(
		async ({ commit }) => ({
			manifest: { name: '@acme/digest', kody: { id: 'digest' } },
			source: { published_commit: commit },
		}),
	)
	const previouslyApproved = await buildCapabilitySet([
		{
			kind: 'storage',
			storageId: 'retired-dependency',
			hosts: [],
			via: ['digest'],
		},
	])
	await insertPackageCapabilityApproval(t.db, {
		id: 'approval-first',
		package_id: t.savedPackage.id,
		owner_user_id: t.acmeId,
		published_commit: 'commit-1',
		fingerprint: previouslyApproved.fingerprint,
		capability_set_json: JSON.stringify(previouslyApproved.entries),
		dependency_snapshot_json: serializeDependencySnapshot({
			...emptyDependencySnapshot({
				packageId: t.savedPackage.id,
				kodyId: t.savedPackage.kodyId,
				sourceId: t.savedPackage.sourceId,
				publishedCommit: 'commit-1',
			}),
			reviewDeclarations: {
				credentialNeeds: [
					{
						needKey: 'archived',
						description: 'An approved need',
						via: ['digest'],
					},
				],
				unboundNeeds: [],
				manifestFields: [],
			},
		}),
		approved_by_user_id: t.people.bea.stableUserId,
		approved_at: '2026-10-13T00:00:00.000Z',
	})
	await t.db
		.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		)
		.bind(t.savedPackage.id)
		.run()
	await t.recordSelfPublish(previouslyApproved.fingerprint)
	for (const publishedCommit of ['commit-1', 'commit-held']) {
		await writePublishedCredentialNeeds({
			env: t.env,
			sourceId: t.savedPackage.sourceId,
			publishedCommit,
			needs: [],
		})
	}
	await t.db
		.prepare(`
		UPDATE entity_sources
		SET serving_commit = 'commit-1', published_commit = 'commit-held'
		WHERE id = ?
	`)
		.bind(t.savedPackage.sourceId)
		.run()
	await expect(
		advancePackageServingCommit({
			env: t.env,
			userId: t.acmeId,
			sourceId: t.savedPackage.sourceId,
			commit: 'commit-held',
		}),
	).resolves.toMatchObject({
		advanced: false,
		heldPackageId: t.savedPackage.id,
	})
	await expect(
		getEntitySourceById(t.db, t.savedPackage.sourceId),
	).resolves.toMatchObject({
		serving_commit: 'commit-1',
		held_commit: 'commit-held',
	})
	const waiting = await approvalPendingListCapability.handler(
		{ packages: [t.savedPackage.id] },
		t.agent('bea'),
	)
	expect(waiting.items).toEqual([
		expect.objectContaining({
			type: 'capabilities',
			key: `capabilities:${t.savedPackage.id}`,
		}),
	])
	const review = await t.loadReview()
	expect(review).toMatchObject({
		publishedCommit: 'commit-held',
		review: {
			previousCommit: 'commit-1',
			isHeld: true,
			declarationsUnavailable: false,
			changes: expect.arrayContaining([
				expect.objectContaining({ group: 'credential', change: 'added' }),
				expect.objectContaining({ group: 'host', change: 'added' }),
				expect.objectContaining({ group: 'capability', change: 'removed' }),
				expect.objectContaining({
					label: 'archived',
					group: 'credential need',
					change: 'removed',
				}),
			]),
		},
	})
	if (!review.ok) throw new Error(review.error)
	expect(mocks.loadPackageManifestBySourceId).not.toHaveBeenCalledWith(
		expect.objectContaining({ commit: 'commit-1' }),
	)
	await t.db
		.prepare(
			"UPDATE package_capability_approvals SET dependency_snapshot_json = '{}' WHERE id = 'approval-first'",
		)
		.run()
	const partialReview = await t.loadReview()
	if (!partialReview.ok) throw new Error(partialReview.error)
	expect(partialReview.review).toMatchObject({
		declarationsUnavailable: true,
		changes: review.review.changes.filter(
			(change) => change.group !== 'credential need',
		),
	})
	const later = await enqueuePackageApprovalRequest(t.db, {
		packageId: t.savedPackage.id,
		ownerUserId: t.acmeId,
		reason: 'credential_needs_changed',
		baseCommit: 'commit-held',
		pendingCommit: 'commit-later',
		requestedByUserId: t.people.bea.stableUserId,
		details: {
			changes: [
				{
					key: 'reporting',
					change: 'added',
					from: '@acme/reports',
					after: { provider: 'reporting', multiple: false },
				},
			],
		},
	})
	const combinedReview = await t.loadReview()
	expect(combinedReview).toMatchObject({
		pendingApprovals: [
			expect.objectContaining({
				id: later.id,
				credentialChanges: [
					expect.objectContaining({ key: 'reporting', from: '@acme/reports' }),
				],
			}),
		],
		review: partialReview.review,
	})
	const landed = await enqueuePackageApprovalRequest(t.db, {
		packageId: t.savedPackage.id,
		ownerUserId: t.acmeId,
		reason: 'credential_needs_changed',
		baseCommit: 'commit-1',
		pendingCommit: 'commit-held',
		requestedByUserId: t.people.bea.stableUserId,
		details: later.details,
	})
	await expect(
		approveCredentialNeedsRequest({
			env: t.env,
			request: new Request(mappingFixtureBaseUrl),
			savedPackage: await t.saved(),
			ownerUserId: t.acmeId,
			actorUserId: t.people.bea.stableUserId,
			requestId: landed.id,
		}),
	).resolves.toEqual({ ok: true })
	await expect(
		getEntitySourceById(t.db, t.savedPackage.sourceId),
	).resolves.toMatchObject({
		serving_commit: 'commit-1',
		held_commit: 'commit-held',
	})
	await expect(t.resolveThroughSelfPublishGuard()).rejects.toMatchObject({
		code: 'credential_need_undeclared',
		approvalUrl: expect.stringContaining('/approve-capabilities'),
	})
	t.mockRepoSession()
	await expect(
		approvePackageCapabilitySet({
			env: t.env,
			ownerUserId: t.acmeId,
			actorUserId: t.people.bea.stableUserId,
			savedPackage: await t.saved(),
			requestUrl: mappingFixtureBaseUrl,
			expectedFingerprint: review.approvalFingerprint!,
			recordPin: true,
		}),
	).resolves.toMatchObject({ wentPublicRequest: null })
	await expect(t.resolveThroughSelfPublishGuard()).resolves.toBeUndefined()
	await expect(
		getEntitySourceById(t.db, t.savedPackage.sourceId),
	).resolves.toMatchObject({ serving_commit: 'commit-held', held_commit: null })
})

test('an already queued needs approval releases a self-published hold without wider access', async () => {
	const t = await setup()
	const { id: packageId, sourceId } = t.savedPackage
	const actorUserId = t.people.bea.stableUserId
	vi.mocked(needsClosure.loadPublishedCredentialNeeds).mockRestore()
	await writePublishedCredentialNeeds({
		env: t.env,
		sourceId,
		publishedCommit: 'commit-1',
		needs: [],
	})
	const first = await t.loadReview()
	if (!first.ok) throw new Error(first.error)
	await insertPackageCapabilityApproval(t.db, {
		id: 'serving-pin',
		package_id: packageId,
		owner_user_id: t.acmeId,
		published_commit: 'commit-1',
		fingerprint: first.fingerprint,
		capability_set_json: JSON.stringify(first.entries),
		dependency_snapshot_json: '{}',
		approved_by_user_id: actorUserId,
		approved_at: '2026-10-13T00:00:00.000Z',
	})
	await t.db
		.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		)
		.bind(packageId)
		.run()
	const need = {
		key: 'reporting',
		kind: 'secret' as const,
		provider: 'reporting',
		description: 'Read reports',
		multiple: false,
	}
	const pendingCommit = 'commit-queued'
	await writePublishedCredentialNeeds({
		env: t.env,
		sourceId,
		publishedCommit: pendingCommit,
		needs: [need],
	})
	await t.recordSelfPublish(first.fingerprint)
	const approval = await enqueuePackageApprovalRequest(t.db, {
		packageId,
		ownerUserId: t.acmeId,
		reason: 'credential_needs_changed',
		baseCommit: 'commit-1',
		pendingCommit,
		requestedByUserId: actorUserId,
		details: {
			credentialChanges: [{ key: need.key, change: 'added', after: need }],
		},
	})
	await t.db
		.prepare(
			"UPDATE entity_sources SET serving_commit = 'commit-1', published_commit = ? WHERE id = ?",
		)
		.bind(pendingCommit, sourceId)
		.run()
	await expect(
		advancePackageServingCommit({
			env: t.env,
			userId: t.acmeId,
			sourceId,
			commit: pendingCommit,
		}),
	).resolves.toMatchObject({ advanced: false, heldPackageId: packageId })
	t.mockRepoSession()
	await expect(
		approveCredentialNeedsRequest({
			env: t.env,
			request: new Request(mappingFixtureBaseUrl),
			savedPackage: await t.saved(),
			ownerUserId: t.acmeId,
			actorUserId,
			requestId: approval.id,
		}),
	).resolves.toEqual({ ok: true })
	await expect(getEntitySourceById(t.db, sourceId)).resolves.toMatchObject({
		serving_commit: pendingCommit,
		held_commit: null,
	})
})

test('the self-publish guard links an existing go-public decision without resolving it', async () => {
	const t = await setup()
	await t.db
		.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		)
		.bind(t.savedPackage.id)
		.run()
	const goPublic = (publishedCommit: string, selfPublish: boolean) =>
		enqueueWentPublicApproval({
			env: t.env,
			ownerUserId: t.acmeId,
			savedPackage: t.savedPackage,
			publishedCommit,
			fingerprint: 'review-fingerprint',
			requestedByUserId: t.people.bea.stableUserId,
			selfPublish,
		})
	const self = await goPublic('commit-self', true)
	await resolvePackageApprovalRequest(t.db, {
		id: self.id,
		status: 'approved',
		resolvedByUserId: t.people.bea.stableUserId,
	})
	const pending = await goPublic('commit-1', false)
	const refusal = await assertSelfPublishedPackageResolvesNothing({
		env: t.env,
		request: t.viewerFor('bea').request,
		packageId: t.savedPackage.id,
		credentialName: 'reporting',
	}).catch((error: unknown) => toCredentialClientError(error))
	expect(refusal).toMatchObject({
		body: {
			code: 'credential_need_undeclared',
			approvalUrl: expect.stringContaining('/approve-capabilities'),
		},
	})
	const waiting = await approvalPendingListCapability.handler(
		{ types: ['publish'], packages: [t.savedPackage.id] },
		t.agent('bea'),
	)
	expect(waiting.items).toEqual([
		expect.objectContaining({ key: `publish:${pending.id}` }),
	])
})

test('an agent bundles pending approvals, and approving from the bundle applies the proposal', async () => {
	const t = await setup()
	await t.proposeDailyChat()
	const request = await t.pausePublish()

	const listed = await approvalPendingListCapability.handler({}, t.agent('bea'))
	expect(listed.items.map((item) => item.type).sort()).toEqual([
		'credential-picks',
		'publish',
	])
	const publish = listed.items.find((item) => item.type === 'publish')!
	expect(publish.key).toBe(`publish:${request.id}`)
	expect(publish.package?.kodyId).toBe('digest')
	expect(publish.grants).toEqual([
		expect.objectContaining({
			change: 'added',
			label: 'dns',
			provider: 'nextdns',
			kind: 'Key',
		}),
	])

	const created = await approvalBundleCreateCapability.handler(
		{ note: 'Approve the credential format updates.' },
		t.agent('bea'),
	)
	expect(created.url).toBe(
		`${mappingFixtureBaseUrl}/@acme-clients/-/approvals/${created.bundleId}`,
	)
	expect(created.items).toHaveLength(2)

	const loaded = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundleId,
	})
	if (!loaded.ok) throw new Error('bundle did not load')
	expect(loaded.view.bundle.note).toBe('Approve the credential format updates.')
	expect(loaded.view.bundle.createdVia).toBe('an MCP client')
	expect(loaded.view.groups).toHaveLength(1)
	expect(approvalItemsAwaitingDecision(loaded.view)).toHaveLength(2)

	const picks = bundleItems(loaded.view).find(
		(item) => item.type === 'credential-picks',
	)!
	const approved = await t.decide({
		bundleId: created.bundleId,
		action: 'approve',
		item: picks.key,
		fingerprint: picks.fingerprint!,
	})
	expect(approved.body).toMatchObject({
		ok: true,
		item: { key: picks.key, status: 'approved' },
	})
	const mapping = await t.db
		.prepare(
			`SELECT credential_ids_json FROM credential_mappings
			WHERE target = 'enablement' AND need_key = 'chat'`,
		)
		.first<{ credential_ids_json: string }>()
	expect(JSON.parse(mapping!.credential_ids_json)).toHaveLength(1)

	const again = await t.decide({
		bundleId: created.bundleId,
		action: 'approve',
		item: picks.key,
		fingerprint: picks.fingerprint!,
	})
	expect(again).toMatchObject({ ok: false, status: 409 })

	expect(await t.bundleAudits()).toEqual([
		expect.objectContaining({
			action: 'approval.bundle.create',
			result: 'success',
			credentialKind: 'mcp-oauth',
		}),
		expect.objectContaining({
			action: 'approval.bundle.approve',
			result: 'success',
			credentialKind: 'session',
			details: expect.objectContaining({ item: picks.key }),
		}),
	])
})

test('Approve all runs one package one item at a time, publish last, each exactly as approving it alone', async () => {
	const t = await setup()
	await t.proposeDailyChat()
	const request = await t.pausePublish()
	const created = await approvalBundleCreateCapability.handler(
		{},
		t.agent('bea'),
	)
	// The publish base moved, so its own approve supersedes it instead of publishing.
	await t.db
		.prepare(`UPDATE entity_sources SET published_commit = 'commit-2'`)
		.run()
	const loaded = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundleId,
	})
	if (!loaded.ok) throw new Error('bundle did not load')
	const items = bundleItems(loaded.view)
	const picks = items.find((item) => item.type === 'credential-picks')!
	const publish = items.find((item) => item.key === `publish:${request.id}`)!

	const { events, results } = await t.approveAll({
		bundleId: created.bundleId,
		items: [picks, publish].map((item) => ({
			item: item.key,
			fingerprint: item.fingerprint!,
		})),
	})

	// The publish moves the published version, so it goes after the picks.
	expect(created.items.map((item) => item.type)).toEqual([
		'publish',
		'credential-picks',
	])
	expect(events.map((event) => [event.phase, event.item])).toEqual(
		[picks.key, publish.key].flatMap((key) => [
			['approving', key],
			['done', key],
		]),
	)
	expect(
		results.find((entry) => entry.item === picks.key)?.result,
	).toMatchObject({ ok: true, item: { status: 'approved' } })
	expect(
		results.find((entry) => entry.item === publish.key)?.result,
	).toMatchObject({
		ok: false,
		error: expect.stringContaining('published version changed'),
	})
	expect(
		(await t.bundleAudits())
			.filter((event) => event.result === 'success')
			.map((event) => [event.action, event.details?.item ?? null]),
	).toEqual([
		['approval.bundle.create', null],
		['approval.bundle.approve', picks.key],
	])
})

test('Approve all runs separate packages in parallel, up to its concurrency', async () => {
	const t = await setup()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items: [{ type: 'publish', requestId: (await t.pausePublish()).id }],
	})
	const items = ['publish:gone-a', 'publish:gone-b'].map((item) => ({
		item,
		fingerprint: 'reviewed',
	}))
	const parallel = await t.approveAll({ bundleId: created.bundle.id, items })
	expect(parallel.events.slice(0, 2).map((event) => event.phase)).toEqual([
		'approving',
		'approving',
	])
	expect(parallel.results.map((entry) => entry.result)).toEqual([
		{ ok: false, error: 'That item is not in this bundle.', item: null },
		{ ok: false, error: 'That item is not in this bundle.', item: null },
	])
	const serial = await t.approveAll({
		bundleId: created.bundle.id,
		items,
		concurrency: 1,
	})
	expect(serial.events.map((event) => event.phase)).toEqual([
		'approving',
		'done',
		'approving',
		'done',
	])
})

test('Approve all starts at most four packages at once', async () => {
	const t = await setup()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items: [{ type: 'publish', requestId: (await t.pausePublish()).id }],
	})
	const { events } = await t.approveAll({
		bundleId: created.bundle.id,
		items: ['a', 'b', 'c', 'd', 'e'].map((id) => ({
			item: `capabilities:gone-${id}`,
			fingerprint: 'reviewed',
		})),
	})
	expect(events.slice(0, 5).map((event) => event.phase)).toEqual([
		'approving',
		'approving',
		'approving',
		'approving',
		'done',
	])
})

test('Approve all runs a package after a package it imports', async () => {
	const t = await setup()
	const now = '2026-10-13T00:00:00.000Z'
	const mailerId = crypto.randomUUID()
	await t.db.batch([
		t.db
			.prepare(
				`INSERT INTO saved_packages (
					id, user_id, name, kody_id, description, tags_json, source_id,
					has_app, hidden, is_private, created_at, updated_at
				) VALUES (?, ?, '@acme/mailer', 'mailer', 'mailer', '[]', ?, 0, 0, 1, ?, ?)`,
			)
			.bind(mailerId, t.acmeId, `source-${mailerId}`, now, now),
		t.db
			.prepare(
				`INSERT INTO published_bundle_artifacts (
					id, user_id, source_id, published_commit, artifact_kind,
					artifact_name, entry_point, kv_key, dependencies_json,
					created_at, updated_at
				) VALUES ('digest-module', ?, ?, 'commit-1', 'module', NULL,
					'index.ts', 'bundle:digest', ?, ?, ?)`,
			)
			.bind(
				t.acmeId,
				t.savedPackage.sourceId,
				JSON.stringify([
					{ sourceId: `source-${mailerId}`, publishedCommit: 'mailer-1' },
				]),
				now,
				now,
			),
	])
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items: [{ type: 'publish', requestId: (await t.pausePublish()).id }],
	})
	const digest = `capabilities:${t.savedPackage.id}`
	const mailer = `capabilities:${mailerId}`
	const { events } = await t.approveAll({
		bundleId: created.bundle.id,
		items: [digest, mailer].map((item) => ({ item, fingerprint: 'reviewed' })),
	})
	expect(events.map((event) => [event.phase, event.item])).toEqual([
		['approving', mailer],
		['done', mailer],
		['approving', digest],
		['done', digest],
	])
})

test('denying a paused publish drops it and records the denial', async () => {
	const t = await setup()
	const request = await t.pausePublish()
	await t.pausePublish()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items: [{ type: 'publish', requestId: request.id }],
	})
	const [item] = created.items
	const stale = await t.decide({
		bundleId: created.bundle.id,
		action: 'deny',
		item: item!.key,
		fingerprint: 'something-else',
	})
	expect(stale).toMatchObject({ ok: false, status: 409 })

	const denied = await t.decide({
		bundleId: created.bundle.id,
		action: 'deny',
		item: item!.key,
		fingerprint: item!.fingerprint!,
	})
	expect(denied.body).toMatchObject({
		ok: true,
		item: { status: 'denied', canApprove: false },
	})
	const row = await t.db
		.prepare(`SELECT status FROM package_approval_requests WHERE id = ?`)
		.bind(request.id)
		.first<{ status: string }>()
	expect(row?.status).toBe('superseded')
	expect((await t.bundleAudits()).map((event) => event.action)).toEqual([
		'approval.bundle.create',
		'approval.bundle.deny',
	])
})

test('write-only members see went_public but cannot deny it', async () => {
	const t = await setup()
	await upsertGrant({
		db: t.db,
		orgId: t.acmeId,
		resourceType: 'package',
		resourceId: t.savedPackage.id,
		family: 'package',
		subject: { type: 'user', id: t.people.ann.stableUserId },
		preset: null,
		permissions: ['package:read', 'package:write'],
		createdByUserId: t.people.bea.stableUserId,
		audit: createTestOrgAuditWriter(),
	})
	const capabilities = await loadApprovalItemView(t.viewerFor('bea'), {
		type: 'capabilities',
		packageId: t.savedPackage.id,
	})
	const request = await enqueueWentPublicApproval({
		env: t.env,
		ownerUserId: t.acmeId,
		savedPackage: t.savedPackage,
		publishedCommit: 'commit-1',
		fingerprint: capabilities.fingerprint!,
		requestedByUserId: t.people.bea.stableUserId,
	})
	const listed = await approvalPendingListCapability.handler(
		{ types: ['publish'] },
		t.agent('ann'),
	)
	expect(listed.items).toEqual([
		expect.objectContaining({
			type: 'publish',
			canApprove: false,
			statusMessage: expect.stringContaining('package:publish'),
		}),
	])
	const view = await loadApprovalItemView(t.viewerFor('ann'), {
		type: 'publish',
		requestId: request.id,
	})
	expect(view).toMatchObject({ canApprove: false, canDeny: false })
	const created = await createApprovalBundle({
		viewer: t.viewerFor('ann'),
		items: [{ type: 'publish', requestId: request.id }],
	})
	const [item] = created.items
	expect(item).toMatchObject({ canApprove: false, canDeny: false })
	const denied = await t.decide({
		person: 'ann',
		bundleId: created.bundle.id,
		action: 'deny',
		item: item!.key,
		fingerprint: item!.fingerprint!,
	})
	expect(denied).toMatchObject({ ok: false, status: 409 })
	const row = await t.db
		.prepare(`SELECT status FROM package_approval_requests WHERE id = ?`)
		.bind(request.id)
		.first<{ status: string }>()
	expect(row?.status).toBe('pending')
})

test('concurrent approve and deny on one item: only the winning decision acts', async () => {
	const t = await setup()
	await t.proposeDailyChat()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		filter: { types: ['credential-picks'] },
	})
	const [item] = created.items
	const [approve, deny] = await Promise.all([
		t.decide({
			bundleId: created.bundle.id,
			action: 'approve',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		}),
		t.decide({
			bundleId: created.bundle.id,
			action: 'deny',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		}),
	])
	expect([approve.ok, deny.ok].filter(Boolean)).toHaveLength(1)
	const loser = approve.ok ? deny : approve
	expect(loser).toMatchObject({ ok: false, status: 409 })
	const mapping = await t.db
		.prepare(
			`SELECT credential_ids_json FROM credential_mappings
			WHERE target = 'enablement' AND need_key = 'chat'`,
		)
		.first<{ credential_ids_json: string }>()
	expect(mapping !== null).toBe(approve.ok)
	const loaded = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundle.id,
	})
	if (!loaded.ok) throw new Error('bundle did not load')
	expect(bundleItems(loaded.view)[0]?.status).toBe(
		approve.ok ? 'approved' : 'denied',
	)
	expect(
		(await t.bundleAudits())
			.filter((event) => event.result === 'success')
			.map((event) => event.action),
	).toEqual([
		'approval.bundle.create',
		approve.ok ? 'approval.bundle.approve' : 'approval.bundle.deny',
	])
})

test('a failed approve gives the item back so it can still be decided', async () => {
	const t = await setup()
	await t.proposeDailyChat()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		filter: { types: ['credential-picks'] },
	})
	const [item] = created.items
	await t.db
		.prepare(`DELETE FROM secret_entries WHERE name = 'team-slack'`)
		.run()
	const failed = await t.decide({
		bundleId: created.bundle.id,
		action: 'approve',
		item: item!.key,
		fingerprint: item!.fingerprint!,
	})
	expect(failed).toMatchObject({ ok: false, status: 409 })
	const denied = await t.decide({
		bundleId: created.bundle.id,
		action: 'deny',
		item: item!.key,
		fingerprint: failed.body.item!.fingerprint!,
	})
	expect(denied.body).toMatchObject({ ok: true, item: { status: 'denied' } })
})

test('a decided item stays decided in its bundle', async () => {
	const t = await setup()
	const request = await t.pausePublish()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items: [{ type: 'publish', requestId: request.id }],
	})
	const [item] = created.items
	await t.db
		.prepare(
			`INSERT INTO approval_bundle_decisions (
				bundle_id, item_key, decision, decided_by_user_id, decided_at,
				finalized_at
			) VALUES (?, ?, 'approved', ?, ?, ?)`,
		)
		.bind(
			created.bundle.id,
			item!.key,
			t.people.bea.personId,
			'2026-10-13T00:00:00.000Z',
			'2026-10-13T00:00:01.000Z',
		)
		.run()
	const loaded = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundle.id,
	})
	if (!loaded.ok) throw new Error('bundle did not load')
	expect(bundleItems(loaded.view)[0]).toMatchObject({
		status: 'approved',
		canApprove: false,
		canDeny: false,
	})
	expect(approvalItemsAwaitingDecision(loaded.view)).toEqual([])
})

test('an in-flight claim blocks others until its lease runs out, and never reads as decided', async () => {
	const t = await setup()
	const request = await t.pausePublish()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items: [{ type: 'publish', requestId: request.id }],
	})
	const [item] = created.items
	const claim = (decidedAt: string) =>
		t.db
			.prepare(
				`INSERT OR REPLACE INTO approval_bundle_decisions (
					bundle_id, item_key, decision, decided_by_user_id, decided_at
				) VALUES (?, ?, 'approved', ?, ?)`,
			)
			.bind(created.bundle.id, item!.key, t.people.bea.personId, decidedAt)
			.run()
	const deny = () =>
		t.decide({
			bundleId: created.bundle.id,
			action: 'deny',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		})

	await claim(new Date().toISOString())
	const loaded = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundle.id,
	})
	if (!loaded.ok) throw new Error('bundle did not load')
	expect(bundleItems(loaded.view)[0]).toMatchObject({
		status: 'pending',
		decision: null,
	})
	const blocked = await deny()
	expect(blocked).toMatchObject({ ok: false, status: 409 })
	expect(blocked.body).toMatchObject({
		error: expect.stringContaining('being decided in another tab'),
	})

	await claim(
		new Date(Date.now() - approvalBundleClaimLeaseMs - 1000).toISOString(),
	)
	const takenOver = await deny()
	expect(takenOver.body).toMatchObject({
		ok: true,
		item: { status: 'denied' },
	})
})

test('a live claim in one bundle blocks the same item in another bundle', async () => {
	const t = await setup()
	const request = await t.pausePublish()
	const items = [{ type: 'publish' as const, requestId: request.id }]
	const first = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items,
	})
	const second = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items,
	})
	const [item] = second.items
	await t.db
		.prepare(
			`INSERT INTO approval_bundle_decisions (
				bundle_id, item_key, decision, decided_by_user_id, decided_at
			) VALUES (?, ?, 'approved', ?, ?)`,
		)
		.bind(
			first.bundle.id,
			item!.key,
			t.people.bea.personId,
			new Date().toISOString(),
		)
		.run()
	const blocked = await t.decide({
		bundleId: second.bundle.id,
		action: 'deny',
		item: item!.key,
		fingerprint: item!.fingerprint!,
	})
	expect(blocked).toMatchObject({ ok: false, status: 409 })
	const row = await t.db
		.prepare(`SELECT status FROM package_approval_requests WHERE id = ?`)
		.bind(request.id)
		.first<{ status: string }>()
	expect(row?.status).toBe('pending')
})

test('an approved proposal hides its older identical copies', async () => {
	const t = await setup()
	await t.proposeDailyChat()
	await t.proposeDailyChat()
	const pending = () =>
		listPendingCredentialProposals({
			db: t.db,
			orgId: t.acmeId,
			personId: t.people.bea.personId,
		})
	const [newest] = await pending()
	expect(await pending()).toHaveLength(1)
	await t.db
		.prepare(
			`UPDATE credential_mapping_proposals SET approved_at = ? WHERE id = ?`,
		)
		.bind(new Date().toISOString(), newest!.id)
		.run()
	expect(await pending()).toEqual([])
})

test('pending items that cannot be approved yet still count as waiting', () => {
	const item = (key: string, canApprove: boolean): ApprovalItemView => ({
		key,
		type: 'credential-picks',
		title: 'Choose credentials',
		summary: '',
		package: null,
		status: 'pending',
		statusMessage: canApprove ? null : 'Fix before approving: revoked.',
		canApprove,
		canDeny: true,
		fingerprint: key,
		detailLabel: 'Approval fingerprint',
		grants: [],
		reviewHref: null,
		decision: null,
	})
	const view = {
		groups: [
			{ package: null, items: [item('ready', true), item('blocked', false)] },
		],
	}
	expect(approvalItemsAwaitingDecision(view).map((entry) => entry.key)).toEqual(
		['ready', 'blocked'],
	)
	expect(approvalItemsReadyToApprove(view).map((entry) => entry.key)).toEqual([
		'ready',
	])
})

test('equal proposals from two agents both wait for approval', async () => {
	const t = await setup()
	await t.proposeDailyChat()
	await t.db
		.prepare(
			`INSERT INTO credential_mapping_proposals (
				id, org_id, package_id, person_user_id, agent_credential_kind,
				agent_credential_id, proposal_json, created_at
			)
			SELECT 'second-agent', org_id, package_id, person_user_id,
				agent_credential_kind, 'another-agent', proposal_json, created_at
			FROM credential_mapping_proposals LIMIT 1`,
		)
		.run()
	const pending = await listPendingCredentialProposals({
		db: t.db,
		orgId: t.acmeId,
		personId: t.people.bea.personId,
	})
	expect(pending).toHaveLength(2)
	expect(pending.map((entry) => entry.agentCredentialId)).toContain(
		'another-agent',
	)
})

test('only the person a bundle was made for can open or decide it', async () => {
	const t = await setup()
	await t.pausePublish()
	const created = await createApprovalBundle({ viewer: t.viewerFor('bea') })
	expect(
		await loadApprovalBundleView({
			viewer: t.viewerFor('ann'),
			bundleId: created.bundle.id,
		}),
	).toEqual({ ok: false, reason: 'unavailable' })
	const [item] = created.items
	expect(
		await t.decide({
			person: 'ann',
			bundleId: created.bundle.id,
			action: 'approve',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		}),
	).toMatchObject({ ok: false, status: 404 })
})

test('an approval link with a live credential proposal id sends the person it waits on to the package approve-credentials page', async () => {
	const t = await setup()
	const proposed = await t.proposeDailyChat()
	const approvalUrl = new URL(proposed.approvalUrl)
	const proposalId = readCredentialProposalId(approvalUrl.searchParams)!
	expect(proposalId).toBeTruthy()

	expect(
		await loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: proposalId,
		}),
	).toEqual({
		ok: false,
		reason: 'proposal',
		href: `${approvalUrl.pathname}${approvalUrl.search}`,
	})
	expect(approvalUrl.pathname).toBe('/@acme-clients/digest/approve-credentials')

	// Someone else in the org, and an id that was never issued, get the
	// same answer, so the page names nothing about the proposal.
	for (const [person, id] of [
		['ann', proposalId],
		['bea', 'not-a-real-id'],
	] as const) {
		expect(
			await loadApprovalBundleView({
				viewer: t.viewerFor(person),
				bundleId: id,
			}),
		).toEqual({ ok: false, reason: 'unavailable' })
	}

	// Bundle ids from approvalBundleCreate still open the bundle.
	const created = await createApprovalBundle({ viewer: t.viewerFor('bea') })
	const bundle = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundle.id,
	})
	expect(bundle).toMatchObject({ ok: true })
})

test('a credential proposal id already approved is no longer a redirect', async () => {
	const t = await setup()
	const proposed = await t.proposeDailyChat()
	const proposalId = readCredentialProposalId(
		new URL(proposed.approvalUrl).searchParams,
	)!
	const created = await createApprovalBundle({ viewer: t.viewerFor('bea') })
	const picks = created.items.find((item) => item.type === 'credential-picks')!
	expect(
		await t.decide({
			bundleId: created.bundle.id,
			action: 'approve',
			item: picks.key,
			fingerprint: picks.fingerprint!,
		}),
	).toMatchObject({ ok: true })
	expect(
		await loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: proposalId,
		}),
	).toEqual({ ok: false, reason: 'unavailable' })
})

test('members without package:publish see no paused publishes to bundle', async () => {
	const t = await setup()
	await t.pausePublish()
	const listed = await approvalPendingListCapability.handler(
		{ types: ['publish'] },
		t.agent('ann'),
	)
	expect(listed.items).toEqual([])
	await expect(
		approvalBundleCreateCapability.handler(
			{ types: ['publish'] },
			t.agent('ann'),
		),
	).rejects.toThrow('Nothing is waiting on you to approve.')
})

test('package code cannot create approval bundles', async () => {
	const t = await setup()
	await t.pausePublish()
	await expect(
		approvalBundleCreateCapability.handler(
			{},
			t.agent('bea', t.savedPackage.id),
		),
	).rejects.toThrow('Package code cannot create approval bundles.')
})

test('bundles expire after 30 days and leave with the member', async () => {
	const t = await setup()
	await t.pausePublish()
	const created = await createApprovalBundle({ viewer: t.viewerFor('bea') })
	expect(
		await loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundle.id,
			now: new Date(Date.parse(created.bundle.createdAt) + 31 * 86_400_000),
		}),
	).toEqual({ ok: false, reason: 'expired' })
	await deleteApprovalBundlesForMember({
		db: t.db,
		orgId: t.acmeId,
		personId: t.people.bea.stableUserId,
	})
	expect(
		await loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundle.id,
		}),
	).toEqual({ ok: false, reason: 'unavailable' })
})

test('a capability that only moved to another dependency still shows a change', () => {
	const entry = {
		kind: 'credential' as const,
		credentialId: 'cred_slack',
		name: 'team-slack',
		credentialKind: 'secret',
		hosts: ['slack.com'],
		via: ['@me/app'],
	}
	const lines = capabilityGrantLines(
		[entry],
		[{ ...entry, via: ['@me/app', '@me/slack-helper'] }],
	)
	expect(lines).toHaveLength(1)
	expect(lines[0]).toMatchObject({
		change: 'changed',
		before: expect.stringContaining('@me/app'),
		after: expect.stringContaining('@me/slack-helper'),
	})
	expect(
		capabilityGrantLines([entry], [{ ...entry, name: 'renamed-slack' }]),
	).toEqual([])
})

test('a held bundle still shows the new grant after a pin was written but release failed', async () => {
	const t = await setup()
	const { id: packageId, sourceId } = t.savedPackage
	await t.db
		.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		)
		.bind(packageId)
		.run()
	mocks.loadPackageManifestBySourceId.mockImplementation(
		async ({ commit }) => ({
			manifest: { name: '@acme/digest', kody: { id: 'digest' } },
			source: { published_commit: commit },
		}),
	)
	const initial = await buildCapabilitySet([])
	const recordPin = async (
		commit: string,
		set: Awaited<ReturnType<typeof buildCapabilitySet>>,
		time: string,
	) =>
		insertPackageCapabilityApproval(t.db, {
			id: `pin-${commit}`,
			package_id: packageId,
			owner_user_id: t.acmeId,
			published_commit: commit,
			fingerprint: set.fingerprint,
			capability_set_json: JSON.stringify(set.entries),
			dependency_snapshot_json: '{}',
			approved_by_user_id: t.people.bea.stableUserId,
			approved_at: time,
		})
	await recordPin('commit-1', initial, '2026-10-13T00:00:00.000Z')
	const credential = await t.storeKey('new-key', 'reporting')
	await t.grantUse(credential, 'bea')
	mocks.loadPackageManifestBySourceId.mockImplementation(
		async ({ commit }) => ({
			manifest: {
				name: '@acme/digest',
				kody: {
					id: 'digest',
					credentials: {
						reporting: { description: 'Read reports', provider: 'reporting' },
					},
				},
			},
			source: { published_commit: commit },
		}),
	)
	await t.db
		.prepare(
			"UPDATE entity_sources SET serving_commit = 'commit-1', published_commit = 'commit-held', held_commit = 'commit-held' WHERE id = ?",
		)
		.bind(sourceId)
		.run()
	const review = await t.loadReview()
	if (!review.ok) throw new Error(review.error)
	await recordPin(
		'commit-held',
		await buildCapabilitySet(review.entries),
		'2026-10-14T00:00:00.000Z',
	)
	const view = await loadApprovalItemView(t.viewerFor('bea'), {
		type: 'capabilities',
		packageId,
	})
	expect(view).toMatchObject({
		status: 'pending',
		grants: expect.arrayContaining([
			expect.objectContaining({ change: 'added', label: 'new-key' }),
		]),
	})
})

test('a credential need grant shows the supplier and required status on both sides', async () => {
	const t = await setup()
	const optional = {
		kind: 'secret',
		provider: 'reporting',
		multiple: false,
		supplier: 'executor',
		required: false,
	}
	const request = await enqueuePackageApprovalRequest(t.db, {
		packageId: t.savedPackage.id,
		ownerUserId: t.acmeId,
		requestedByUserId: t.people.bea.stableUserId,
		reason: 'credential_needs_changed',
		baseCommit: 'commit-1',
		pendingCommit: 'commit-2',
		details: {
			changes: [
				{
					key: 'reporting',
					change: 'changed',
					before: optional,
					after: { ...optional, required: true },
				},
			],
		},
	})
	const view = await loadApprovalItemView(t.viewerFor('bea'), {
		type: 'publish',
		requestId: request.id,
	})
	expect(view.grants).toEqual([
		expect.objectContaining({
			change: 'changed',
			before: expect.stringContaining('supplies their own, optional'),
			after: expect.stringContaining('supplies their own, required'),
			match: expect.stringContaining('No credential'),
		}),
	])
})

test('a capabilities item shows the security audit for the current version only', async () => {
	const t = await setup()
	const ref = { type: 'capabilities' as const, packageId: t.savedPackage.id }

	const before = await loadApprovalItemView(t.viewerFor('bea'), ref)
	expect(before.securityAudit).toEqual({ status: 'not_audited' })
	expect(before.fingerprint).toEqual(expect.any(String))

	await insertPackageSecurityAudit(
		t.db,
		legacyPackageSecurityAudit({
			packageId: t.savedPackage.id,
			ownerUserId: t.acmeId,
			publishedCommit: 'commit-1',
			fingerprint: before.fingerprint!,
			verdict: 'fix_first',
			summary: 'Slack webhook host is broader than needed.',
			recordedByUserId: t.people.bea.personId,
		}),
	)
	const after = await loadApprovalItemView(t.viewerFor('bea'), ref)
	expect(after.securityAudit).toEqual({
		status: 'audited',
		verdict: 'fix_first',
		auditor: 'Audit Agent',
		recordedAt: '2026-10-14T15:30:00.000Z',
	})
	expect(after.canApprove).toBe(before.canApprove)
})

test('a went-public item waits for the capability set, which the package page approves with it', async () => {
	const t = await setup()
	const viewer = t.viewerFor('bea')
	const capabilities = await loadApprovalItemView(viewer, {
		type: 'capabilities',
		packageId: t.savedPackage.id,
	})
	const request = await enqueueWentPublicApproval({
		env: t.env,
		ownerUserId: t.acmeId,
		savedPackage: t.savedPackage,
		publishedCommit: 'commit-1',
		fingerprint: capabilities.fingerprint!,
		requestedByUserId: t.people.bea.stableUserId,
	})
	const ref = { type: 'publish' as const, requestId: request.id }

	const waiting = await loadApprovalItemView(viewer, ref)
	expect(waiting).toMatchObject({
		title: 'Serve on the public internet',
		status: 'pending',
		canApprove: false,
		canDeny: true,
		statusMessage: expect.stringContaining('one Approve also turns on'),
	})
	expect(waiting.reviewHref).toContain('/approve-capabilities')
	// The credential needs the app asks for are listed, not just the hostname.
	expect(waiting.grants.map((grant) => grant.label)).toEqual(
		expect.arrayContaining(['mail', 'chat']),
	)

	const approved = await approvePackageCapabilitySet({
		env: t.env,
		ownerUserId: t.acmeId,
		actorUserId: t.people.bea.stableUserId,
		savedPackage: t.savedPackage,
		requestUrl: mappingFixtureBaseUrl,
		expectedFingerprint: capabilities.fingerprint!,
	})
	expect(approved.wentPublicRequest?.id).toBe(request.id)
	expect(await loadApprovalItemView(viewer, ref)).toMatchObject({
		status: 'pending',
		canApprove: true,
		statusMessage: null,
	})
})
