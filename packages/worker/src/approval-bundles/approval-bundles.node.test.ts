import { runEdge } from '@kody-internal/shared/effect/edge.ts'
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
import { enqueuePackageApprovalRequest } from '#worker/package-capabilities/approval-requests-repo.ts'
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

const mocks = vi.hoisted(() => ({ loadPackageManifestBySourceId: vi.fn() }))

vi.mock('#worker/package-registry/source.ts', () =>
	createSubscriptionDiscoverySourceMocks(mocks.loadPackageManifestBySourceId),
)

async function setup() {
	// effect-migration: needs packages/worker/src/test-support/package-credential-mapping-fixture.ts:setupPackageCredentialMappingFixture to run its setup Effects before returning the fixture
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
		const results = await runEdge(
			approveApprovalBundleItems({
				viewer: viewerFor('bea'),
				request: new Request(`${mappingFixtureBaseUrl}/approvals`),
				user: user('bea'),
				...input,
				onEvent: (event) => events.push(event),
			}),
		)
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
	return {
		...t,
		agent,
		viewerFor,
		proposeDailyChat,
		pausePublish,
		decide,
		approveAll,
		bundleAudits,
	}
}

function bundleItems(view: ApprovalBundleView) {
	return view.groups.flatMap((group) => group.items)
}

test('an agent bundles pending approvals, and approving from the bundle applies the proposal', async () => {
	const t = await setup()
	await runEdge(t.proposeDailyChat())
	const request = await runEdge(t.pausePublish())

	const listed = await runEdge(
		approvalPendingListCapability.handler({}, t.agent('bea')),
	)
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

	const created = await runEdge(
		approvalBundleCreateCapability.handler(
			{ note: 'Approve the credential format updates.' },
			t.agent('bea'),
		),
	)
	expect(created.url).toBe(
		`${mappingFixtureBaseUrl}/@acme-clients/-/approvals/${created.bundleId}`,
	)
	expect(created.items).toHaveLength(2)

	const loaded = await runEdge(
		loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundleId,
		}),
	)
	if (!loaded.ok) throw new Error('bundle did not load')
	expect(loaded.view.bundle.note).toBe('Approve the credential format updates.')
	expect(loaded.view.bundle.createdVia).toBe('an MCP client')
	expect(loaded.view.groups).toHaveLength(1)
	expect(approvalItemsAwaitingDecision(loaded.view)).toHaveLength(2)

	const picks = bundleItems(loaded.view).find(
		(item) => item.type === 'credential-picks',
	)!
	const approved = await runEdge(
		t.decide({
			bundleId: created.bundleId,
			action: 'approve',
			item: picks.key,
			fingerprint: picks.fingerprint!,
		}),
	)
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

	const again = await runEdge(
		t.decide({
			bundleId: created.bundleId,
			action: 'approve',
			item: picks.key,
			fingerprint: picks.fingerprint!,
		}),
	)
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
	await runEdge(t.proposeDailyChat())
	const request = await runEdge(t.pausePublish())
	const created = await runEdge(
		approvalBundleCreateCapability.handler({}, t.agent('bea')),
	)
	// The publish base moved, so its own approve supersedes it instead of publishing.
	await t.db
		.prepare(`UPDATE entity_sources SET published_commit = 'commit-2'`)
		.run()
	const loaded = await runEdge(
		loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundleId,
		}),
	)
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
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items: [
				{ type: 'publish', requestId: (await runEdge(t.pausePublish())).id },
			],
		}),
	)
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
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items: [
				{ type: 'publish', requestId: (await runEdge(t.pausePublish())).id },
			],
		}),
	)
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
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items: [
				{ type: 'publish', requestId: (await runEdge(t.pausePublish())).id },
			],
		}),
	)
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
	const request = await runEdge(t.pausePublish())
	await runEdge(t.pausePublish())
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items: [{ type: 'publish', requestId: request.id }],
		}),
	)
	const [item] = created.items
	const stale = await runEdge(
		t.decide({
			bundleId: created.bundle.id,
			action: 'deny',
			item: item!.key,
			fingerprint: 'something-else',
		}),
	)
	expect(stale).toMatchObject({ ok: false, status: 409 })

	const denied = await runEdge(
		t.decide({
			bundleId: created.bundle.id,
			action: 'deny',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		}),
	)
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
	await runEdge(
		upsertGrant({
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
		}),
	)
	const capabilities = await runEdge(
		loadApprovalItemView(t.viewerFor('bea'), {
			type: 'capabilities',
			packageId: t.savedPackage.id,
		}),
	)
	const request = await runEdge(
		enqueueWentPublicApproval({
			env: t.env,
			ownerUserId: t.acmeId,
			savedPackage: t.savedPackage,
			publishedCommit: 'commit-1',
			fingerprint: capabilities.fingerprint!,
			requestedByUserId: t.people.bea.stableUserId,
		}),
	)
	const listed = await runEdge(
		approvalPendingListCapability.handler(
			{ types: ['publish'] },
			t.agent('ann'),
		),
	)
	expect(listed.items).toEqual([
		expect.objectContaining({
			type: 'publish',
			canApprove: false,
			statusMessage: expect.stringContaining('package:publish'),
		}),
	])
	const view = await runEdge(
		loadApprovalItemView(t.viewerFor('ann'), {
			type: 'publish',
			requestId: request.id,
		}),
	)
	expect(view).toMatchObject({ canApprove: false, canDeny: false })
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('ann'),
			items: [{ type: 'publish', requestId: request.id }],
		}),
	)
	const [item] = created.items
	expect(item).toMatchObject({ canApprove: false, canDeny: false })
	const denied = await runEdge(
		t.decide({
			person: 'ann',
			bundleId: created.bundle.id,
			action: 'deny',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		}),
	)
	expect(denied).toMatchObject({ ok: false, status: 409 })
	const row = await t.db
		.prepare(`SELECT status FROM package_approval_requests WHERE id = ?`)
		.bind(request.id)
		.first<{ status: string }>()
	expect(row?.status).toBe('pending')
})

test('concurrent approve and deny on one item: only the winning decision acts', async () => {
	const t = await setup()
	await runEdge(t.proposeDailyChat())
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			filter: { types: ['credential-picks'] },
		}),
	)
	const [item] = created.items
	const [approve, deny] = await Promise.all([
		runEdge(
			t.decide({
				bundleId: created.bundle.id,
				action: 'approve',
				item: item!.key,
				fingerprint: item!.fingerprint!,
			}),
		),
		runEdge(
			t.decide({
				bundleId: created.bundle.id,
				action: 'deny',
				item: item!.key,
				fingerprint: item!.fingerprint!,
			}),
		),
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
	const loaded = await runEdge(
		loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundle.id,
		}),
	)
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
	await runEdge(t.proposeDailyChat())
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			filter: { types: ['credential-picks'] },
		}),
	)
	const [item] = created.items
	await t.db
		.prepare(`DELETE FROM secret_entries WHERE name = 'team-slack'`)
		.run()
	const failed = await runEdge(
		t.decide({
			bundleId: created.bundle.id,
			action: 'approve',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		}),
	)
	expect(failed).toMatchObject({ ok: false, status: 409 })
	const denied = await runEdge(
		t.decide({
			bundleId: created.bundle.id,
			action: 'deny',
			item: item!.key,
			fingerprint: failed.body.item!.fingerprint!,
		}),
	)
	expect(denied.body).toMatchObject({ ok: true, item: { status: 'denied' } })
})

test('a decided item stays decided in its bundle', async () => {
	const t = await setup()
	const request = await runEdge(t.pausePublish())
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items: [{ type: 'publish', requestId: request.id }],
		}),
	)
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
	const loaded = await runEdge(
		loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundle.id,
		}),
	)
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
	const request = await runEdge(t.pausePublish())
	const created = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items: [{ type: 'publish', requestId: request.id }],
		}),
	)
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
	const loaded = await runEdge(
		loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundle.id,
		}),
	)
	if (!loaded.ok) throw new Error('bundle did not load')
	expect(bundleItems(loaded.view)[0]).toMatchObject({
		status: 'pending',
		decision: null,
	})
	const blocked = await runEdge(deny())
	expect(blocked).toMatchObject({ ok: false, status: 409 })
	expect(blocked.body).toMatchObject({
		error: expect.stringContaining('being decided in another tab'),
	})

	await claim(
		new Date(Date.now() - approvalBundleClaimLeaseMs - 1000).toISOString(),
	)
	const takenOver = await runEdge(deny())
	expect(takenOver.body).toMatchObject({
		ok: true,
		item: { status: 'denied' },
	})
})

test('a live claim in one bundle blocks the same item in another bundle', async () => {
	const t = await setup()
	const request = await runEdge(t.pausePublish())
	const items = [{ type: 'publish' as const, requestId: request.id }]
	const first = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items,
		}),
	)
	const second = await runEdge(
		createApprovalBundle({
			viewer: t.viewerFor('bea'),
			items,
		}),
	)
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
	const blocked = await runEdge(
		t.decide({
			bundleId: second.bundle.id,
			action: 'deny',
			item: item!.key,
			fingerprint: item!.fingerprint!,
		}),
	)
	expect(blocked).toMatchObject({ ok: false, status: 409 })
	const row = await t.db
		.prepare(`SELECT status FROM package_approval_requests WHERE id = ?`)
		.bind(request.id)
		.first<{ status: string }>()
	expect(row?.status).toBe('pending')
})

test('an approved proposal hides its older identical copies', async () => {
	const t = await setup()
	await runEdge(t.proposeDailyChat())
	await runEdge(t.proposeDailyChat())
	const pending = () =>
		listPendingCredentialProposals({
			db: t.db,
			orgId: t.acmeId,
			personId: t.people.bea.personId,
		})
	const [newest] = await runEdge(pending())
	expect(await runEdge(pending())).toHaveLength(1)
	await t.db
		.prepare(
			`UPDATE credential_mapping_proposals SET approved_at = ? WHERE id = ?`,
		)
		.bind(new Date().toISOString(), newest!.id)
		.run()
	expect(await runEdge(pending())).toEqual([])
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
	await runEdge(t.proposeDailyChat())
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
	const pending = await runEdge(
		listPendingCredentialProposals({
			db: t.db,
			orgId: t.acmeId,
			personId: t.people.bea.personId,
		}),
	)
	expect(pending).toHaveLength(2)
	expect(pending.map((entry) => entry.agentCredentialId)).toContain(
		'another-agent',
	)
})

test('only the person a bundle was made for can open or decide it', async () => {
	const t = await setup()
	await runEdge(t.pausePublish())
	const created = await runEdge(
		createApprovalBundle({ viewer: t.viewerFor('bea') }),
	)
	expect(
		await runEdge(
			loadApprovalBundleView({
				viewer: t.viewerFor('ann'),
				bundleId: created.bundle.id,
			}),
		),
	).toEqual({ ok: false, reason: 'unavailable' })
	const [item] = created.items
	expect(
		await runEdge(
			t.decide({
				person: 'ann',
				bundleId: created.bundle.id,
				action: 'approve',
				item: item!.key,
				fingerprint: item!.fingerprint!,
			}),
		),
	).toMatchObject({ ok: false, status: 404 })
})

test('an approval link with a live credential proposal id sends the person it waits on to the package approve-credentials page', async () => {
	const t = await setup()
	const proposed = await runEdge(t.proposeDailyChat())
	const approvalUrl = new URL(proposed.approvalUrl)
	const proposalId = readCredentialProposalId(approvalUrl.searchParams)!
	expect(proposalId).toBeTruthy()

	expect(
		await runEdge(
			loadApprovalBundleView({
				viewer: t.viewerFor('bea'),
				bundleId: proposalId,
			}),
		),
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
			await runEdge(
				loadApprovalBundleView({
					viewer: t.viewerFor(person),
					bundleId: id,
				}),
			),
		).toEqual({ ok: false, reason: 'unavailable' })
	}

	// Bundle ids from approvalBundleCreate still open the bundle.
	const created = await runEdge(
		createApprovalBundle({ viewer: t.viewerFor('bea') }),
	)
	const bundle = await runEdge(
		loadApprovalBundleView({
			viewer: t.viewerFor('bea'),
			bundleId: created.bundle.id,
		}),
	)
	expect(bundle).toMatchObject({ ok: true })
})

test('a credential proposal id already approved is no longer a redirect', async () => {
	const t = await setup()
	const proposed = await runEdge(t.proposeDailyChat())
	const proposalId = readCredentialProposalId(
		new URL(proposed.approvalUrl).searchParams,
	)!
	const created = await runEdge(
		createApprovalBundle({ viewer: t.viewerFor('bea') }),
	)
	const picks = created.items.find((item) => item.type === 'credential-picks')!
	expect(
		await runEdge(
			t.decide({
				bundleId: created.bundle.id,
				action: 'approve',
				item: picks.key,
				fingerprint: picks.fingerprint!,
			}),
		),
	).toMatchObject({ ok: true })
	expect(
		await runEdge(
			loadApprovalBundleView({
				viewer: t.viewerFor('bea'),
				bundleId: proposalId,
			}),
		),
	).toEqual({ ok: false, reason: 'unavailable' })
})

test('members without package:publish see no paused publishes to bundle', async () => {
	const t = await setup()
	await runEdge(t.pausePublish())
	const listed = await runEdge(
		approvalPendingListCapability.handler(
			{ types: ['publish'] },
			t.agent('ann'),
		),
	)
	expect(listed.items).toEqual([])
	await expect(
		runEdge(
			approvalBundleCreateCapability.handler(
				{ types: ['publish'] },
				t.agent('ann'),
			),
		),
	).rejects.toThrow('Nothing is waiting on you to approve.')
})

test('package code cannot create approval bundles', async () => {
	const t = await setup()
	await runEdge(t.pausePublish())
	await expect(
		runEdge(
			approvalBundleCreateCapability.handler(
				{},
				t.agent('bea', t.savedPackage.id),
			),
		),
	).rejects.toThrow('Package code cannot create approval bundles.')
})

test('bundles expire after 30 days and leave with the member', async () => {
	const t = await setup()
	await runEdge(t.pausePublish())
	const created = await runEdge(
		createApprovalBundle({ viewer: t.viewerFor('bea') }),
	)
	expect(
		await runEdge(
			loadApprovalBundleView({
				viewer: t.viewerFor('bea'),
				bundleId: created.bundle.id,
				now: new Date(Date.parse(created.bundle.createdAt) + 31 * 86_400_000),
			}),
		),
	).toEqual({ ok: false, reason: 'expired' })
	await runEdge(
		deleteApprovalBundlesForMember({
			db: t.db,
			orgId: t.acmeId,
			personId: t.people.bea.stableUserId,
		}),
	)
	expect(
		await runEdge(
			loadApprovalBundleView({
				viewer: t.viewerFor('bea'),
				bundleId: created.bundle.id,
			}),
		),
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

test('a capabilities item shows the security audit for the current version only', async () => {
	const t = await setup()
	const ref = { type: 'capabilities' as const, packageId: t.savedPackage.id }

	const before = await runEdge(loadApprovalItemView(t.viewerFor('bea'), ref))
	expect(before.securityAudit).toEqual({ status: 'not_audited' })
	expect(before.fingerprint).toEqual(expect.any(String))

	await runEdge(
		insertPackageSecurityAudit(t.db, {
			id: 'audit-1',
			packageId: t.savedPackage.id,
			ownerUserId: t.acmeId,
			publishedCommit: 'commit-1',
			fingerprint: before.fingerprint!,
			verdict: 'concerns',
			summary: 'Slack webhook host is broader than needed.',
			auditorLabel: 'Audit Agent',
			recordedByUserId: t.people.bea.personId,
			recordedAt: '2026-10-14T15:30:00.000Z',
		}),
	)
	const after = await runEdge(loadApprovalItemView(t.viewerFor('bea'), ref))
	expect(after.securityAudit).toEqual({
		status: 'audited',
		verdict: 'concerns',
		auditor: 'Audit Agent',
		recordedAt: '2026-10-14T15:30:00.000Z',
	})
	expect(after.canApprove).toBe(before.canApprove)
})

test('a went-public item waits for the capability set, which the package page approves with it', async () => {
	const t = await setup()
	const viewer = t.viewerFor('bea')
	const capabilities = await runEdge(
		loadApprovalItemView(viewer, {
			type: 'capabilities',
			packageId: t.savedPackage.id,
		}),
	)
	const request = await runEdge(
		enqueueWentPublicApproval({
			env: t.env,
			ownerUserId: t.acmeId,
			savedPackage: t.savedPackage,
			publishedCommit: 'commit-1',
			fingerprint: capabilities.fingerprint!,
			requestedByUserId: t.people.bea.stableUserId,
		}),
	)
	const ref = { type: 'publish' as const, requestId: request.id }

	const waiting = await runEdge(loadApprovalItemView(viewer, ref))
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

	// effect-migration: needs packages/worker/src/package-capabilities/capability-approval-service.ts:approvePackageCapabilitySet to resolve its unknown Effect context
	const approved = await runEdge(
		approvePackageCapabilitySet({
			env: t.env,
			ownerUserId: t.acmeId,
			actorUserId: t.people.bea.stableUserId,
			savedPackage: t.savedPackage,
			requestUrl: mappingFixtureBaseUrl,
			expectedFingerprint: capabilities.fingerprint!,
		}),
	)
	expect(approved.wentPublicRequest?.id).toBe(request.id)
	expect(await runEdge(loadApprovalItemView(viewer, ref))).toMatchObject({
		status: 'pending',
		canApprove: true,
		statusMessage: null,
	})
})
