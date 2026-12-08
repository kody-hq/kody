import {
	approvalBundleMocks as mocks,
	setup,
} from './approval-bundles.test-support.ts'
import { expect, test, vi } from 'vitest'
import { approvalPendingListCapability } from '#mcp/capabilities/packages/approval-pending-list.ts'
import { mappingFixtureBaseUrl } from '#worker/test-support/package-credential-mapping-fixture.ts'
import { approvePackageCapabilitySet } from '#worker/package-capabilities/capability-approval-service.ts'
import { loadApprovalItemView } from './item-views.ts'
import {
	diffServingCredentialNeeds,
	requireCredentialNeedsApproval,
	reviewsCredentialNeedsAtServingHold,
} from '#worker/credentials/credential-needs-approval.ts'
import { openCredentialClient } from '#worker/credentials/credential-client.ts'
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
import * as needsClosure from '#worker/credentials/credential-needs-closure.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { insertPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import { buildCapabilitySet } from '#worker/package-capabilities/capability-set.ts'
import { advancePackageServingCommit } from '#worker/package-capabilities/serving-commit-advance.ts'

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
