/**
 * Triggers tab re-enablement for an off approved webhook:
 * real Approve, real disable, real buildPackageCredentialsView +
 * mutatePackageCredentialMappings on a migrated D1.
 */
import { expect, test, vi } from 'vitest'
import { createSubscriptionDiscoverySourceMocks } from '#worker/test-support/package-subscription-source-mocks.ts'
import {
	buildCredentialApprovalHref,
	parseCredentialApprovalQuery,
} from '#universal/credential-contracts.ts'
import { canToggleTriggerEnablement } from '#universal/package-credentials-page.ts'
import {
	approveCredentialProposal,
	resolveCredentialApproval,
} from '#worker/credentials/credential-approval.ts'
import {
	buildPackageCredentialsView,
	loadPackageMappingScope,
} from '#worker/credentials/package-credential-mappings.ts'
import { disableEnablementForCaller } from '#worker/enablements/service.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import {
	mappingFixtureBaseUrl as baseUrl,
	mappingFixtureNow as now,
	setupPackageCredentialMappingFixture,
} from '#worker/test-support/package-credential-mapping-fixture.ts'
import { mutatePackageCredentialMappings } from './package-credentials.ts'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

const mocks = vi.hoisted(() => ({ loadPackageManifestBySourceId: vi.fn() }))

vi.mock('#worker/package-registry/source.ts', () =>
	createSubscriptionDiscoverySourceMocks(mocks.loadPackageManifestBySourceId),
)

async function setup() {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
	})
	await t.db
		.prepare(
			`INSERT INTO webhook_endpoints
				(id, user_id, package_id, webhook_name, url_secret_hash, hmac_secret_encrypted, created_at, rotated_at)
			VALUES ('ep-incoming', ?, ?, 'incoming', 'hash', 'sealed', ?, ?)`,
		)
		.bind(t.acmeId, t.savedPackage.id, now, now)
		.run()
	await t.grantUse(await t.storeKey('resend-prod', 'resend'), 'ann')
	await t.grantPackageUse('ann')
	const annRequest = deriveRequestContext({
		user: { userId: t.people.ann.personId, username: 'ann' },
		source: { kind: 'session' },
		orgBinding: {
			org: { id: t.acmeId, slug: 'acme-clients' },
			role: 'member',
		},
	})
	const loadScope = () =>
		loadPackageMappingScope({
			env: t.env,
			baseUrl,
			request: annRequest,
			savedPackage: t.savedPackage,
			canManage: true,
		})
	return { ...t, annRequest, loadScope }
}

test('Triggers view and handler allow turning an off approved webhook back on', async () => {
	const t = await setup()

	// Before approval: no switch, handler refuses.
	const beforeScope = await t.loadScope()
	const beforeView = await buildPackageCredentialsView(beforeScope)
	const beforeTrigger = beforeView.triggers.find(
		(row) => row.trigger.kind === 'webhook' && row.trigger.name === 'incoming',
	)!
	expect(beforeTrigger.hasApprovedOffEnablement).toBeUndefined()
	expect(canToggleTriggerEnablement(beforeTrigger)).toBe(false)

	const unapproved = await mutatePackageCredentialMappings({
		scope: beforeScope,
		body: {
			enablements: [
				{ trigger: { kind: 'webhook', name: 'incoming' }, state: 'on' },
			],
		},
	})
	expect(unapproved.status).toBe(400)
	expect(unapproved.data).toMatchObject({ ok: false })

	// Approve the webhook, then turn it off.
	const proposal = parseCredentialApprovalQuery(
		new URL(
			buildCredentialApprovalHref({
				username: 'acme-clients',
				kodyId: t.savedPackage.kodyId,
				changes: [],
				enable: [
					{ kind: 'webhook', name: 'incoming', endpointId: 'ep-incoming' },
				],
			}),
			baseUrl,
		).searchParams,
	)
	const { view } = await resolveCredentialApproval(beforeScope, proposal)
	const approved = await approveCredentialProposal({
		scope: beforeScope,
		proposal,
		fingerprint: view.fingerprint,
	})
	expect(approved.status).toBe('approved')
	const enablementId = (await t.db
		.prepare(`SELECT id FROM enablements WHERE trigger_kind = 'webhook'`)
		.first<{ id: string }>())!.id

	await disableEnablementForCaller({
		env: t.env,
		request: t.annRequest,
		enablementId,
		baseUrl,
	})

	// After turning off: view flags hasApprovedOffEnablement and switch is offered.
	const offScope = await t.loadScope()
	const offView = await buildPackageCredentialsView(offScope)
	const offTrigger = offView.triggers.find(
		(row) => row.trigger.kind === 'webhook' && row.trigger.name === 'incoming',
	)!
	expect(offTrigger.enablement).toBeNull()
	expect(offTrigger.hasApprovedOffEnablement).toBe(true)
	expect(canToggleTriggerEnablement(offTrigger)).toBe(true)

	// Turning on via the Triggers handler reaches enableTriggerForCaller and succeeds.
	const reenabled = await mutatePackageCredentialMappings({
		scope: offScope,
		body: {
			enablements: [
				{ trigger: { kind: 'webhook', name: 'incoming' }, state: 'on' },
			],
		},
	})
	expect(reenabled.status).toBe(200)
	expect(reenabled.data).toMatchObject({ ok: true })
	const freshTriggers = (
		reenabled.data as Awaited<ReturnType<typeof buildPackageCredentialsView>>
	).triggers
	const onTrigger = freshTriggers.find(
		(row) => row.trigger.kind === 'webhook' && row.trigger.name === 'incoming',
	)!
	expect(onTrigger.enablement).toMatchObject({
		id: enablementId,
		state: 'on',
		enabledByYou: true,
	})

	// Turn off again, then change the package capabilities so approval is stale.
	await disableEnablementForCaller({
		env: t.env,
		request: t.annRequest,
		enablementId,
		baseUrl,
	})
	const currentManifest = mocks.loadPackageManifestBySourceId.mock.results.at(
		-1,
	)?.value as Promise<{ manifest: Record<string, unknown> }>
	const loaded = await currentManifest
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		...loaded,
		manifest: {
			...loaded.manifest,
			kody: {
				...(loaded.manifest.kody as Record<string, unknown>),
				capabilities: ['jobs:read'],
			},
		},
	})

	const staleScope = await t.loadScope()
	const refused = await mutatePackageCredentialMappings({
		scope: staleScope,
		body: {
			enablements: [
				{ trigger: { kind: 'webhook', name: 'incoming' }, state: 'on' },
			],
		},
	})
	expect(refused.status).toBe(400)
	expect(refused.data).toMatchObject({
		ok: false,
		error: expect.stringContaining('needs a new approval'),
	})
})

test('a mixed save that would stale a webhook approval writes nothing', async () => {
	const t = await setup()
	const scope = await t.loadScope()
	const proposal = parseCredentialApprovalQuery(
		new URL(
			buildCredentialApprovalHref({
				username: 'acme-clients',
				kodyId: t.savedPackage.kodyId,
				changes: [],
				enable: [
					{ kind: 'webhook', name: 'incoming', endpointId: 'ep-incoming' },
				],
			}),
			baseUrl,
		).searchParams,
	)
	const { view } = await resolveCredentialApproval(scope, proposal)
	expect(
		(
			await approveCredentialProposal({
				scope,
				proposal,
				fingerprint: view.fingerprint,
			})
		).status,
	).toBe('approved')
	const webhookId = (await t.db
		.prepare(`SELECT id FROM enablements WHERE trigger_kind = 'webhook'`)
		.first<{ id: string }>())!.id
	await disableEnablementForCaller({
		env: t.env,
		request: t.annRequest,
		enablementId: webhookId,
		baseUrl,
	})
	const snapshot = async () => ({
		mappings: (
			await t.db
				.prepare(
					`SELECT * FROM credential_mappings WHERE package_id = ? ORDER BY rowid`,
				)
				.bind(t.savedPackage.id)
				.all()
		).results,
		enablements: (
			await t.db
				.prepare(
					`SELECT id, trigger_kind, state FROM enablements WHERE package_id = ? ORDER BY id`,
				)
				.bind(t.savedPackage.id)
				.all()
		).results,
	})
	const before = await snapshot()

	const refused = await mutatePackageCredentialMappings({
		scope: await t.loadScope(),
		body: {
			changes: [
				{
					target: { type: 'default', layer: 'mine' },
					needKey: 'mail',
					credentials: [],
				},
			],
			enablements: [
				{ trigger: { kind: 'cron', name: 'daily' }, state: 'on' },
				{ trigger: { kind: 'webhook', name: 'incoming' }, state: 'on' },
			],
		},
	})
	expect(refused.status).toBe(400)
	expect(refused.data).toMatchObject({
		ok: false,
		error: expect.stringContaining('needs a new approval'),
	})
	expect(await snapshot()).toEqual(before)
})
