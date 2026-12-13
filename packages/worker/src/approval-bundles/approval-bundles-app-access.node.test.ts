import { setup } from './approval-bundles.test-support.ts'
import { expect, test } from 'vitest'
import { approvalBundleCreateCapability } from '#mcp/capabilities/packages/approval-bundle-create.ts'
import { approvalPendingListCapability } from '#mcp/capabilities/packages/approval-pending-list.ts'
import {
	ensurePackageAppProfile,
	loadPackageAppProfileReview,
	recordPackageAppProfileGrantNeeds,
	requestPackageAppProfileReview,
} from '#worker/package-runtime/package-app-profile.ts'
import { loadApprovalItemView } from './item-views.ts'
import { loadApprovalBundleView } from './service.ts'

/** A private app whose uncertain publish scan left its access for an owner. */
async function setupPendingAppAccess() {
	const t = await setup()
	const { id: packageId } = t.savedPackage
	await t.db
		.prepare('UPDATE saved_packages SET has_app = 1 WHERE id = ?')
		.bind(packageId)
		.run()
	await ensurePackageAppProfile({
		db: t.db,
		orgId: t.acmeId,
		packageId,
		publisherId: t.people.bea.personId,
		now: '2026-10-13T00:00:00.000Z',
	})
	await recordPackageAppProfileGrantNeeds({
		db: t.db,
		orgId: t.acmeId,
		packageId,
		commit: 'commit-1',
		grants: [
			{
				resourceType: 'credential',
				resourceId: `cred_${crypto.randomUUID()}`,
				permissions: ['secret:use'],
			},
		],
		siteRole: null,
	})
	await requestPackageAppProfileReview({
		db: t.db,
		orgId: t.acmeId,
		packageId,
		reasons: ['`src/index.ts` imports a name computed at run time.'],
	})
	const review = () =>
		loadPackageAppProfileReview({ db: t.db, orgId: t.acmeId, packageId })
	return { ...t, packageId, review }
}

test("a private app's pending access is listed for approval, and denying it from a bundle records the denial", async () => {
	const t = await setupPendingAppAccess()
	const listed = await approvalPendingListCapability.handler({}, t.agent('bea'))
	const item = listed.items.find((entry) => entry.type === 'capabilities')
	expect(item).toMatchObject({
		title: 'Approve app access',
		canApprove: true,
		summary: expect.stringContaining('imports a name computed at run time'),
	})
	expect(
		await loadApprovalItemView(t.viewerFor('bea'), {
			type: 'capabilities',
			packageId: t.packageId,
		}),
	).toMatchObject({ status: 'pending', canApprove: true, canDeny: true })

	const created = await approvalBundleCreateCapability.handler(
		{ note: 'App access.' },
		t.agent('bea'),
	)
	const loaded = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundleId,
	})
	if (!loaded.ok) throw new Error('bundle did not load')
	const bundled = loaded.view.groups
		.flatMap((group) => group.items)
		.find((entry) => entry.type === 'capabilities')!
	expect(bundled).toMatchObject({ title: 'Approve app access', canDeny: true })
	const denied = await t.decide({
		bundleId: created.bundleId,
		action: 'deny',
		item: bundled.key,
		fingerprint: bundled.fingerprint!,
	})
	expect(denied.body).toMatchObject({
		ok: true,
		item: { key: bundled.key, status: 'denied' },
	})
	expect(await t.review()).toMatchObject({ status: 'denied' })

	// Outside the bundle the item now says what the denial means.
	expect(
		await loadApprovalItemView(t.viewerFor('bea'), {
			type: 'capabilities',
			packageId: t.packageId,
		}),
	).toMatchObject({
		status: 'resolved',
		canApprove: false,
		statusMessage: expect.stringContaining('Calls that need it fail'),
	})
	// Nothing pending is listed anymore.
	const after = await approvalPendingListCapability.handler({}, t.agent('bea'))
	expect(after.items.some((entry) => entry.type === 'capabilities')).toBe(false)
})

test('a review for a commit the package no longer publishes is not listed', async () => {
	const t = await setupPendingAppAccess()
	await t.db
		.prepare('UPDATE entity_sources SET published_commit = ? WHERE id = ?')
		.bind('commit-2', t.savedPackage.sourceId)
		.run()
	expect(await t.review()).toBeNull()
	const listed = await approvalPendingListCapability.handler({}, t.agent('bea'))
	expect(listed.items.some((entry) => entry.type === 'capabilities')).toBe(
		false,
	)
})

test('a decision made on an older commit does not settle a newer review with the same capabilities', async () => {
	const t = await setupPendingAppAccess()
	const created = await approvalBundleCreateCapability.handler(
		{ note: 'App access.' },
		t.agent('bea'),
	)
	const loaded = await loadApprovalBundleView({
		viewer: t.viewerFor('bea'),
		bundleId: created.bundleId,
	})
	if (!loaded.ok) throw new Error('bundle did not load')
	const bundled = loaded.view.groups
		.flatMap((group) => group.items)
		.find((entry) => entry.type === 'capabilities')!
	// A republish at a new commit asks for the same access with new reasons.
	await t.db
		.prepare('UPDATE entity_sources SET published_commit = ? WHERE id = ?')
		.bind('commit-2', t.savedPackage.sourceId)
		.run()
	await t.db
		.prepare(
			'UPDATE package_app_authority SET profile_grants_commit = ? WHERE package_id = ?',
		)
		.bind('commit-2', t.packageId)
		.run()
	const denied = await t.decide({
		bundleId: created.bundleId,
		action: 'deny',
		item: bundled.key,
		fingerprint: bundled.fingerprint!,
	})
	expect(denied.body).toMatchObject({ ok: false })
	expect(await t.review()).toMatchObject({
		status: 'pending',
		commit: 'commit-2',
	})
})
