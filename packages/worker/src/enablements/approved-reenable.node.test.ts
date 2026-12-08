/**
 * Turning an approved webhook (or email sender rule) back on after
 * enablementDisable: real Approve, real disable, real enablementEnable on a
 * migrated D1. Only the package manifest and its needs closure are stubbed.
 */
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { expect, test, vi } from 'vitest'
import { createSubscriptionDiscoverySourceMocks } from '#worker/test-support/package-subscription-source-mocks.ts'
import {
	buildCredentialApprovalHref,
	parseCredentialApprovalQuery,
} from '#universal/credential-contracts.ts'
import {
	approveCredentialProposal,
	resolveCredentialApproval,
} from '#worker/credentials/credential-approval.ts'
import { buildWriteCredentialMappingStatement } from '#worker/credentials/credential-mappings.ts'
import * as needsClosure from '#worker/credentials/credential-needs-closure.ts'
import { softDeleteGrant } from '#worker/orgs/access-writes.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import {
	mappingFixtureBaseUrl as baseUrl,
	mappingFixtureNeeds,
	mappingFixtureNow as now,
	setupPackageCredentialMappingFixture,
} from '#worker/test-support/package-credential-mapping-fixture.ts'
import { deleteWebhookEndpoint } from '#worker/webhooks/repo.ts'
import { buildWebhookApprovalUrl } from '#worker/webhooks/approval.ts'
import {
	computeWebhookHmacSignature,
	hashWebhookUrlSecret,
} from '#worker/webhooks/crypto.ts'
import { recordEnablementApproval } from './approval-snapshot.ts'
import { checkEnablementMappedCredentials } from './credential-mapping-pause.ts'
import {
	getEnablementById,
	getWebhookEnablementPresence,
	insertEnablement,
} from './repo.ts'
import {
	disableEnablementForCaller,
	enableTriggerForCaller,
} from './service.ts'
import { TriggerEnablementError } from './trigger-enablement-error.ts'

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

const emailTopic = 'email.message.received'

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
	const annAs = (scopes: ReadonlyArray<OrgPermission> | null = null) =>
		deriveRequestContext({
			user: { userId: t.people.ann.personId, username: 'ann' },
			source: { kind: 'session' },
			orgBinding: {
				org: { id: t.acmeId, slug: 'acme-clients' },
				role: 'member',
			},
			scopes,
		})
	const enableIncoming = (scopes: ReadonlyArray<OrgPermission> | null = null) =>
		enableTriggerForCaller({
			env: t.env,
			baseUrl,
			request: annAs(scopes),
			packageIdOrKodyId: t.savedPackage.id,
			kind: 'webhook',
			name: 'incoming',
		})
	const disable = (enablementId: string) =>
		disableEnablementForCaller({
			env: t.env,
			request: annAs(),
			enablementId,
			baseUrl,
		})
	const state = async (id: string) =>
		(await t.db
			.prepare(`SELECT state, approval_json FROM enablements WHERE id = ?`)
			.bind(id)
			.first<{ state: string; approval_json: string | null }>())!
	return { ...t, annAs, enableIncoming, disable, state }
}

/** Ann approves the minted `incoming` webhook, then turns it off. */
async function setupApprovedThenOff(
	beforeApprove?: (t: Awaited<ReturnType<typeof setup>>) => Promise<void>,
	afterApprove?: (
		t: Awaited<ReturnType<typeof setup>>,
		id: string,
	) => Promise<void>,
) {
	const t = await setup()
	await beforeApprove?.(t)
	const proposal = parseCredentialApprovalQuery(
		new URL(
			buildCredentialApprovalHref({
				username: 'acme-clients',
				kodyId: 'digest',
				changes: [],
				enable: [{ kind: 'webhook', name: 'incoming' }],
			}),
			baseUrl,
		).searchParams,
	)
	const scope = await t.scopeFor('ann', 'member')
	const { view } = await resolveCredentialApproval(scope, proposal)
	const outcome = await approveCredentialProposal({
		scope,
		proposal,
		fingerprint: view.fingerprint,
	})
	expect(outcome.status).toBe('approved')
	const id = (await t.db
		.prepare(`SELECT id FROM enablements WHERE trigger_kind = 'webhook'`)
		.first<{ id: string }>())!.id
	expect(JSON.parse((await t.state(id)).approval_json!)).toMatchObject({
		v: 1,
		live: { url: 'hash' },
	})
	await afterApprove?.(t, id)
	await t.disable(id)
	return { t, id }
}

test.each([
	{ layer: 'org', override: null },
	{ layer: 'trigger', override: 'key' },
	{ layer: 'explicit none', override: 'none' },
] as const)(
	'a changed org signing Key uses webhook precedence on re-enable ($layer)',
	async ({ override }) => {
		const { t, id } = await setupApprovedThenOff(
			async (t) => {
				await declareSigningNeed()
				const orgKey = await t.storeKey('org-signing', 'resend')
				const mine = await t.storeKey('my-default', 'resend')
				await t.grantUse(orgKey, 'ann')
				await t.grantUse(mine, 'ann')
				await writeSigningMapping(t, { target: 'org' }, [orgKey])
				await writeSigningMapping(
					t,
					{ target: 'mine', personId: String(t.people.ann.personId) },
					[mine],
				)
			},
			async (t, id) => {
				if (!override) return
				const target = {
					target: 'enablement',
					enablementId: id,
					personId: String(t.people.ann.personId),
				} as const
				const key =
					override === 'key' ? await t.storeKey('override', 'resend') : null
				if (key) await t.grantUse(key, 'ann')
				await writeSigningMapping(t, target, key ? [key] : [])
				const enablement = await getEnablementById({
					db: t.db,
					orgId: t.acmeId,
					id,
				})
				await recordEnablementApproval({
					env: t.env,
					baseUrl,
					request: t.annAs(),
					savedPackage: t.savedPackage,
					enablement: enablement!,
				})
			},
		)
		const replacement = await t.storeKey('org-signing-new', 'resend')
		await t.grantUse(replacement, 'ann')
		await writeSigningMapping(t, { target: 'org' }, [replacement])
		if (override) {
			expect(await t.enableIncoming()).toMatchObject({ id, state: 'on' })
			return
		}
		await expect(t.enableIncoming()).rejects.toMatchObject({
			code: 'webhook_approval_required',
			message: expect.stringContaining(
				'The credentials picked for "mail" changed',
			),
		})
		expect((await t.state(id)).state).toBe('off')
	},
)

async function declareSigningNeed() {
	const { manifest } = await mocks.loadPackageManifestBySourceId()
	manifest.kody.webhooks[0].verification = {
		type: 'hmac-sha256',
		header: 'x-signature',
		encoding: 'hex',
		secretName: 'mail',
	}
}

test('re-enable refuses a trigger signing Key the enabler can no longer Use', async () => {
	let key = ''
	const { t, id } = await setupApprovedThenOff(
		async (t) => {
			await declareSigningNeed()
			key = await t.storeKey('trigger-signing', 'resend')
			await t.grantUse(key, 'ann')
			await writeSigningMapping(t, { target: 'org' }, [key])
		},
		async (t, id) => {
			await writeSigningMapping(
				t,
				{
					target: 'enablement',
					enablementId: id,
					personId: String(t.people.ann.personId),
				},
				[key],
			)
			const enablement = await getEnablementById({
				db: t.db,
				orgId: t.acmeId,
				id,
			})
			await recordEnablementApproval({
				env: t.env,
				baseUrl,
				request: t.annAs(),
				savedPackage: t.savedPackage,
				enablement: enablement!,
			})
		},
	)
	const grant = await t.db
		.prepare(
			'SELECT id FROM grants WHERE org_id = ? AND resource_id = ? AND subject_id = ? AND deleted_at IS NULL',
		)
		.bind(t.acmeId, key, t.people.ann.stableUserId)
		.first<{ id: string }>()
	await softDeleteGrant({
		db: t.db,
		orgId: t.acmeId,
		grantId: grant!.id,
		audit: createTestOrgAuditWriter(),
	})
	const enablement = await getEnablementById({ db: t.db, orgId: t.acmeId, id })
	expect(
		await checkEnablementMappedCredentials({
			env: t.env,
			request: t.annAs(),
			enablement: enablement!,
		}),
	).toMatchObject({ reason: 'credential_access', credentialId: key })
	await expect(t.enableIncoming()).rejects.toMatchObject({
		code: 'webhook_approval_required',
	})
	expect((await t.state(id)).state).toBe('off')
})

test('approval snapshot leaves a signing need unbound even when a same-name Key is available', async () => {
	const { t, id } = await setupApprovedThenOff(undefined, async (t, id) => {
		await declareSigningNeed()
		const key = await t.storeKey('mail', 'resend')
		await t.grantUse(key, 'ann')
		const enablement = await getEnablementById({
			db: t.db,
			orgId: t.acmeId,
			id,
		})
		await recordEnablementApproval({
			env: t.env,
			baseUrl,
			request: t.annAs(),
			savedPackage: t.savedPackage,
			enablement: enablement!,
		})
	})
	const approval = JSON.parse((await t.state(id)).approval_json!)
	expect(JSON.parse(approval.live.credentials.mail)).toEqual({
		trigger: null,
		status: 'unbound',
		ids: [],
	})
	expect(await t.enableIncoming()).toMatchObject({ id, state: 'on' })
})

async function setupSigningAndChallengeNeeds() {
	const t = await setup()
	await declareSigningNeed()
	const { manifest } = await mocks.loadPackageManifestBySourceId()
	manifest.kody.webhooks[0].challenge = {
		type: 'subscription-challenge',
		method: 'GET',
		challenge: { in: 'query', key: 'challenge' },
		prove: {
			kind: 'verify-token',
			in: 'query',
			key: 'token',
			secretName: 'chat',
		},
		respond: { as: 'text' },
	}
	const signing = await t.storeKey('signing', 'resend')
	const proof = await t.storeKey('proof', 'slack')
	await t.grantUse(signing, 'ann')
	await t.grantUse(proof, 'ann')
	const target = {
		type: 'trigger',
		trigger: { kind: 'webhook', name: 'incoming', endpointId: 'ep-incoming' },
	} as const
	return { t, target, signing, proof }
}

test('endpoint Approve writes both signing and challenge need mappings by credential ID', async () => {
	const { t, target, signing, proof } = await setupSigningAndChallengeNeeds()
	const mintProposal = parseCredentialApprovalQuery(
		new URL(
			buildWebhookApprovalUrl({
				baseUrl,
				orgSlug: 'acme-clients',
				packageKodyId: 'digest',
				webhookName: 'incoming',
				endpointId: 'ep-incoming',
			})!,
		).searchParams,
	)
	const scope = await t.scopeFor('ann', 'member')
	const { view: mintView } = await resolveCredentialApproval(
		scope,
		mintProposal,
	)
	expect(mintView.canApprove).toBe(false)
	expect(mintView.errors).toEqual([
		expect.stringContaining('"mail"'),
		expect.stringContaining('"chat"'),
	])
	expect(
		mintView.errors.every((error) =>
			error.includes('Credentials page, select Triggers'),
		),
	).toBe(true)
	expect(
		(
			await approveCredentialProposal({
				scope,
				proposal: mintProposal,
				fingerprint: mintView.fingerprint,
			})
		).status,
	).toBe('invalid')
	expect(await t.enablementCount()).toBe(0)
	const proposal = parseCredentialApprovalQuery(
		new URL(
			buildCredentialApprovalHref({
				username: 'acme-clients',
				kodyId: 'digest',
				changes: [
					{ target, needKey: 'mail', credentials: [{ id: signing }] },
					{ target, needKey: 'chat', credentials: [{ id: proof }] },
				],
				enable: [target.trigger],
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
	const { results } = await t.db
		.prepare(
			`SELECT m.need_key, m.credential_ids_json FROM credential_mappings m
		 JOIN enablements e ON e.id = m.enablement_id
		 WHERE m.target = 'enablement' AND e.instance_id = 'ep-incoming'
		 ORDER BY m.need_key`,
		)
		.all()
	expect(results).toEqual([
		{ need_key: 'chat', credential_ids_json: JSON.stringify([proof]) },
		{ need_key: 'mail', credential_ids_json: JSON.stringify([signing]) },
	])
})

test('the Credentials editor can save a two-key webhook one mapping at a time without org defaults', async () => {
	const { mutatePackageCredentialMappings } =
		await import('#worker/app/handlers/package-credentials.ts')
	const { t, target, signing, proof } = await setupSigningAndChallengeNeeds()
	for (const [needKey, id, count] of [
		['mail', signing, 1],
		['chat', proof, 2],
	] as const) {
		const saved = await mutatePackageCredentialMappings({
			scope: await t.scopeFor('ann', 'member'),
			includePickerChoices: false,
			body: { changes: [{ target, needKey, credentials: [{ id }] }] },
		})
		expect(saved.data).toMatchObject({ ok: true })
		expect(await t.enablementCount()).toBe(1)
		const { results } = await t.db
			.prepare(
				`SELECT m.need_key, m.credential_ids_json FROM credential_mappings m
			 JOIN enablements e ON e.id = m.enablement_id
			 WHERE e.instance_id = 'ep-incoming' AND e.state = 'on'`,
			)
			.all()
		expect(results).toHaveLength(count)
		expect(results).toContainEqual({
			need_key: needKey,
			credential_ids_json: JSON.stringify([id]),
		})
	}
})

test('a minted sibling stages its own Keys until its mint link is approved', async () => {
	const { mutatePackageCredentialMappings } =
		await import('#worker/app/handlers/package-credentials.ts')
	const { buildPackageCredentialsView } =
		await import('#worker/credentials/package-credential-mappings.ts')
	const { t, target, signing, proof } = await setupSigningAndChallengeNeeds()
	const scope = () => t.scopeFor('ann', 'member')
	await t.db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			VALUES ('ann', 'ann@example.com', 'hash', ?)`,
		)
		.bind(t.people.ann.stableUserId)
		.run()
	const save = async (endpointId: string, needKey: string, id: string) => {
		const result = await mutatePackageCredentialMappings({
			scope: await scope(),
			includePickerChoices: false,
			body: {
				changes: [
					{
						target: { ...target, trigger: { ...target.trigger, endpointId } },
						needKey,
						credentials: [{ id }],
					},
				],
			},
		})
		expect(result.data).toMatchObject({ ok: true })
	}
	await save('ep-incoming', 'mail', signing)
	await save('ep-incoming', 'chat', proof)
	const sibling = 'ep-sibling'
	const urlSecret = 'sibling-url'
	await t.db
		.prepare(
			`INSERT INTO webhook_endpoints
			(id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at, instance_label)
		VALUES (?, ?, ?, 'incoming', ?, ?, ?, 'Second URL')`,
		)
		.bind(
			sibling,
			t.acmeId,
			t.savedPackage.id,
			await hashWebhookUrlSecret(urlSecret),
			'2027-01-01T00:00:00.000Z',
			now,
		)
		.run()
	const proposal = parseCredentialApprovalQuery(
		new URL(
			buildWebhookApprovalUrl({
				baseUrl,
				orgSlug: 'acme-clients',
				packageKodyId: 'digest',
				webhookName: 'incoming',
				endpointId: sibling,
			})!,
		).searchParams,
	)
	const view = async () =>
		(await resolveCredentialApproval(await scope(), proposal)).view
	const readMappings = async () =>
		(
			await t.db
				.prepare(
					`SELECT e.instance_id AS endpoint, e.state, m.need_key AS key, m.credential_ids_json AS ids
		 FROM credential_mappings m JOIN enablements e ON e.id = m.enablement_id ORDER BY endpoint, key`,
				)
				.all()
		).results
	const active = await readMappings()
	await writeSigningMapping(t, { target: 'org' }, [signing])
	const personalDefault = await t.storeKey('personal-default', 'resend')
	await t.grantUse(personalDefault, 'ann')
	await writeSigningMapping(
		t,
		{ target: 'mine', personId: (await scope()).actorId },
		[personalDefault],
	)
	expect(
		(await buildPackageCredentialsView(await scope())).triggers,
	).toContainEqual(
		expect.objectContaining({
			pendingWebhooks: [
				expect.objectContaining({
					endpointId: sibling,
					instanceLabel: 'Second URL',
					mappings: expect.arrayContaining([
						expect.objectContaining({
							needKey: 'mail',
							override: null,
							effective: expect.objectContaining({
								source: 'org',
								status: 'ready',
								credentials: [expect.objectContaining({ id: signing })],
							}),
						}),
						expect.objectContaining({
							needKey: 'chat',
							override: null,
							effective: expect.objectContaining({ status: 'unbound' }),
						}),
					]),
				}),
			],
		}),
	)
	const siblingSigning = await t.storeKey('sibling-signing', 'resend')
	const siblingProof = await t.storeKey('sibling-proof', 'slack')
	await t.grantUse(siblingSigning, 'ann')
	await t.grantUse(siblingProof, 'ann')
	const { handleWebhookIngressRequest } =
		await import('#worker/webhooks/http.ts')
	const url = `${baseUrl}/@acme-clients/webhooks/digest/incoming/${urlSecret}`
	const challenge = () =>
		handleWebhookIngressRequest(
			new Request(`${url}?challenge=hello&token=v`),
			t.env,
		)
	const writeOrgProof = (credentialIds: Array<string> | null) =>
		buildWriteCredentialMappingStatement({
			db: t.db,
			orgId: t.acmeId,
			packageId: t.savedPackage.id,
			needKey: 'chat',
			target: { target: 'org' },
			credentialIds,
			updatedByUserId: String(t.people.ann.personId),
			now,
		}).run()
	await writeOrgProof([proof])
	const beforeStaging = await challenge()
	expect(beforeStaging.status).toBe(200)
	expect(await beforeStaging.text()).toBe('hello')
	await save(sibling, 'mail', siblingSigning)
	const afterStaging = await challenge()
	expect(afterStaging.status).toBe(200)
	expect(await afterStaging.text()).toBe('hello')
	await writeOrgProof(null)
	const presence = () =>
		getWebhookEnablementPresence({
			db: t.db,
			orgId: t.acmeId,
			endpointId: sibling,
		})
	expect(await presence()).toBe('never')
	expect((await view()).canApprove).toBe(false)
	await save(sibling, 'chat', siblingProof)
	const staged = [
		{
			endpoint: sibling,
			state: 'off',
			key: 'chat',
			ids: JSON.stringify([siblingProof]),
		},
		{
			endpoint: sibling,
			state: 'off',
			key: 'mail',
			ids: JSON.stringify([siblingSigning]),
		},
	]
	expect(await readMappings()).toEqual([...active, ...staged])
	expect(await presence()).toBe('never')
	const send = vi.fn(async () => {})
	const env = {
		...t.env,
		RUN_LOG: {
			idFromName: (name: string) => name,
			get: () => ({
				startRun: vi.fn(async () => {}),
				finishRun: vi.fn(async () => ({ ok: true, wrote: false })),
			}),
		} as unknown as Env['RUN_LOG'],
		WEBHOOK_DISPATCH_QUEUE: {
			send,
		} as unknown as Env['WEBHOOK_DISPATCH_QUEUE'],
	}
	const body = '{}'
	const signature = await computeWebhookHmacSignature({
		algorithm: 'hmac-sha256',
		secret: 'v',
		body: new TextEncoder().encode(body).buffer,
		encoding: 'hex',
	})
	const deliver = () =>
		handleWebhookIngressRequest(
			new Request(url, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-signature': signature,
				},
				body,
			}),
			env,
		)
	expect((await deliver()).status).toBe(409)
	expect(send).not.toHaveBeenCalled()
	const ready = await view()
	expect(ready.canApprove).toBe(true)
	expect(
		(
			await approveCredentialProposal({
				scope: await scope(),
				proposal,
				fingerprint: ready.fingerprint,
			})
		).status,
	).toBe('approved')
	expect(await readMappings()).toEqual([
		...active,
		...staged.map((row) => ({ ...row, state: 'on' })),
	])
	expect(await presence()).toBe('live')
	expect((await deliver()).status).toBe(202)
	expect(send).toHaveBeenCalledOnce()
})

function writeSigningMapping(
	t: Awaited<ReturnType<typeof setup>>,
	target: Parameters<typeof buildWriteCredentialMappingStatement>[0]['target'],
	credentialIds: Array<string>,
) {
	return buildWriteCredentialMappingStatement({
		db: t.db,
		orgId: t.acmeId,
		packageId: t.savedPackage.id,
		needKey: 'mail',
		target,
		credentialIds,
		updatedByUserId: String(t.people.ann.personId),
		now,
	}).run()
}

test('an unchanged approved webhook comes back on as the same enablement, audited', async () => {
	const { t, id } = await setupApprovedThenOff()
	expect(await t.enableIncoming()).toMatchObject({
		id,
		state: 'on',
		disabledAt: null,
	})
	const { results } = await t.env.AUDIT_DB.prepare(
		`SELECT details_json FROM org_audit_events
		 WHERE action = 'enablement.toggled' AND resource_id = ? ORDER BY rowid`,
	)
		.bind(id)
		.all<{ details_json: string }>()
	expect(JSON.parse(results.at(-1)!.details_json)).toMatchObject({
		from: 'off',
		to: 'on',
		reason: 'Turned back on unchanged since its approval.',
	})
})

test('a republish that drops a credential need still comes back on, even with a pick left for it', async () => {
	const { t, id } = await setupApprovedThenOff()
	await buildWriteCredentialMappingStatement({
		db: t.db,
		orgId: t.acmeId,
		packageId: t.savedPackage.id,
		needKey: 'chat',
		target: {
			target: 'enablement',
			enablementId: id,
			personId: String(t.people.ann.personId),
		},
		credentialIds: [await t.storeKey('team-slack', 'slack')],
		updatedByUserId: String(t.people.ann.personId),
		now,
	}).run()
	vi.spyOn(needsClosure, 'loadPublishedCredentialNeeds').mockResolvedValue(
		mappingFixtureNeeds.filter((need) => need.key !== 'chat'),
	)
	expect(await t.enableIncoming()).toMatchObject({ id, state: 'on' })
})

test.each([
	{
		change: 'a rotated URL',
		expected: 'Its URL was rotated or re-minted',
		apply: async (t: Awaited<ReturnType<typeof setup>>) => {
			await t.db
				.prepare(
					`UPDATE webhook_endpoints SET url_secret_hash = 'hash-2' WHERE id = 'ep-incoming'`,
				)
				.run()
		},
	},
	{
		change: 'different credentials',
		expected: 'The credentials picked for "mail" changed',
		apply: async (t: Awaited<ReturnType<typeof setup>>) => {
			await t.grantUse(await t.storeKey('resend-other', 'resend'), 'ann')
		},
	},
	{
		change: 'a different destination',
		expected: 'The destination its URL is applied to changed',
		apply: async (t: Awaited<ReturnType<typeof setup>>) => {
			await t.db
				.prepare(
					`INSERT INTO webhook_apply_destination_grants (
						user_id, webhook_endpoint_id, destination_fingerprint, destination_json,
						package_id, webhook_name, approved_at
					) VALUES (?, 'ep-incoming', 'fp-new', '{}', ?, 'incoming', ?)`,
				)
				.bind(t.acmeId, t.savedPackage.id, now)
				.run()
		},
	},
	{
		change: 'a version that calls more capabilities',
		expected: 'The package now calls "secretList"',
		apply: async () => {
			const { manifest } = await mocks.loadPackageManifestBySourceId()
			mocks.loadPackageManifestBySourceId.mockResolvedValue({
				manifest: {
					...manifest,
					kody: { ...manifest.kody, capabilities: ['secretList'] },
				},
			})
		},
	},
	{
		change: 'a version that needs another credential',
		expected: 'The package now needs credential "github"',
		apply: async () => {
			vi.spyOn(needsClosure, 'loadPublishedCredentialNeeds').mockResolvedValue([
				...mappingFixtureNeeds,
				{
					key: 'github',
					kind: 'secret',
					provider: 'github',
					description: 'Read pull requests',
					multiple: false,
				},
			])
		},
	},
])(
	'$change still needs Approve, and the refusal says so',
	async ({ apply, expected }) => {
		const { t, id } = await setupApprovedThenOff()
		await apply(t)
		const refused = await t.enableIncoming().then(
			() => null,
			(error: unknown) => error,
		)
		expect(refused).toBeInstanceOf(TriggerEnablementError)
		expect(refused).toMatchObject({ code: 'webhook_approval_required' })
		expect((refused as Error).message).toContain(expected)
		expect((refused as Error).message).toContain(
			'approve-credentials?enable=webhook%3Aincoming',
		)
		expect((await t.state(id)).state).toBe('off')
	},
)

test('a credential narrower than the approval still needs Approve', async () => {
	const { t, id } = await setupApprovedThenOff()
	await expect(t.enableIncoming(['package:execute'])).rejects.toThrow(
		'approved with an unscoped credential',
	)
	expect((await t.state(id)).state).toBe('off')
})

test('turning an off webhook off again keeps its record, so changes made while off still need Approve', async () => {
	const { t, id } = await setupApprovedThenOff()
	await t.db
		.prepare(
			`UPDATE webhook_endpoints SET url_secret_hash = 'hash-2' WHERE id = 'ep-incoming'`,
		)
		.run()
	await t.disable(id)
	await expect(t.enableIncoming()).rejects.toThrow(
		'Its URL was rotated or re-minted',
	)
})

test('deleting the URL revokes the approval', async () => {
	const { t, id } = await setupApprovedThenOff()
	await deleteWebhookEndpoint({
		db: t.db,
		userId: t.acmeId,
		endpointId: 'ep-incoming',
	})
	expect((await t.state(id)).approval_json).toBeNull()
	await expect(t.enableIncoming()).rejects.toMatchObject({
		code: 'webhook_not_minted',
	})
})

test('a webhook with no approval on record needs Approve, and turning it off records none', async () => {
	const t = await setup()
	const legacy = await insertEnablement({
		db: t.db,
		enablement: {
			orgId: t.acmeId,
			packageId: t.savedPackage.id,
			triggerKind: 'webhook',
			triggerName: 'incoming',
			instanceId: 'ep-incoming',
			enablerUserId: String(t.people.ann.personId),
			origin: 'enabled',
		},
	})
	await t.disable(legacy.id)
	expect((await t.state(legacy.id)).approval_json).toBeNull()
	await expect(t.enableIncoming()).rejects.toThrow(
		'No approval is on record for it',
	)
})

test.each([
	{ scenario: 'still in its org', moves: false },
	{ scenario: 'moved after its approval check', moves: true },
])(
	're-enabling an unchanged email sender rule with its package $scenario',
	async ({ moves }) => {
		const t = await setup()
		const { manifest } = await mocks.loadPackageManifestBySourceId()
		mocks.loadPackageManifestBySourceId.mockResolvedValue({
			manifest: {
				...manifest,
				kody: {
					...manifest.kody,
					subscriptions: {
						...manifest.kody.subscriptions,
						[emailTopic]: { handler: './src/h.ts' },
					},
				},
			},
		})
		const rule = await insertEnablement({
			db: t.db,
			enablement: {
				orgId: t.acmeId,
				packageId: t.savedPackage.id,
				triggerKind: 'subscription',
				triggerName: emailTopic,
				instanceId: t.savedPackage.id,
				enablerUserId: String(t.people.ann.personId),
				origin: 'enabled',
				senderKind: 'member',
				senderValue: String(t.people.ann.personId),
			},
		})
		await recordEnablementApproval({
			env: t.env,
			baseUrl,
			request: t.annAs(),
			savedPackage: t.savedPackage,
			enablement: rule,
		})
		await t.disable(rule.id)
		if (moves) {
			const originalBatch = t.db.batch.bind(t.db)
			vi.spyOn(t.db, 'batch').mockImplementationOnce(async (statements) => {
				const moved = await t.db
					.prepare('UPDATE saved_packages SET user_id = ? WHERE id = ?')
					.bind(t.people.bea.stableUserId, t.savedPackage.id)
					.run()
				expect(moved.meta.changes).toBe(1)
				return originalBatch(statements)
			})
		}
		const reenabled = enableTriggerForCaller({
			env: t.env,
			baseUrl,
			request: t.annAs(),
			packageIdOrKodyId: t.savedPackage.id,
			kind: 'subscription',
			name: emailTopic,
		})
		if (moves) {
			await expect(reenabled).rejects.toThrow(
				'The package or enablement changed while it was being turned back on.',
			)
			expect(await t.state(rule.id)).toMatchObject({ state: 'off' })
		} else {
			expect(await reenabled).toMatchObject({
				id: rule.id,
				state: 'on',
				senderKind: 'member',
			})
		}
	},
)

test('a live sender rule does not stop another approved sender rule coming back on', async () => {
	const t = await setup()
	const { manifest } = await mocks.loadPackageManifestBySourceId()
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: {
			...manifest,
			kody: {
				...manifest.kody,
				subscriptions: {
					...manifest.kody.subscriptions,
					[emailTopic]: { handler: './src/h.ts' },
				},
			},
		},
	})
	const rule = (sender: {
		senderKind: 'member' | 'address'
		senderValue: string
	}) =>
		insertEnablement({
			db: t.db,
			enablement: {
				orgId: t.acmeId,
				packageId: t.savedPackage.id,
				triggerKind: 'subscription',
				triggerName: emailTopic,
				instanceId: t.savedPackage.id,
				enablerUserId: String(t.people.ann.personId),
				origin: 'enabled',
				...sender,
			},
		})
	const live = await rule({
		senderKind: 'address',
		senderValue: 'ops@acme.test',
	})
	const off = await rule({
		senderKind: 'member',
		senderValue: String(t.people.ann.personId),
	})
	await recordEnablementApproval({
		env: t.env,
		baseUrl,
		request: t.annAs(),
		savedPackage: t.savedPackage,
		enablement: off,
	})
	await t.disable(off.id)
	expect(
		await enableTriggerForCaller({
			env: t.env,
			baseUrl,
			request: t.annAs(),
			packageIdOrKodyId: t.savedPackage.id,
			kind: 'subscription',
			name: emailTopic,
		}),
	).toMatchObject({ id: off.id, state: 'on', senderKind: 'member' })
	expect((await t.state(live.id)).state).toBe('on')
})

test('multiple live URLs for one webhook name require endpointId and turn back on the chosen URL', async () => {
	const t = await setup()
	await t.db
		.prepare(
			`INSERT INTO webhook_endpoints
				(id, user_id, package_id, webhook_name, instance_label, url_secret_hash, hmac_secret_encrypted, created_at, rotated_at)
			VALUES ('ep-incoming-2', ?, ?, 'incoming', 'staging', 'hash-2', 'sealed-2', ?, ?)`,
		)
		.bind(t.acmeId, t.savedPackage.id, '2099-04-02T00:00:00.000Z', now)
		.run()

	const approveEndpoint = async (endpointId: string) => {
		const scope = await t.scopeFor('ann', 'member')
		const proposal = parseCredentialApprovalQuery(
			new URL(
				buildCredentialApprovalHref({
					username: 'acme-clients',
					kodyId: t.savedPackage.kodyId,
					changes: [],
					enable: [{ kind: 'webhook', name: 'incoming', endpointId }],
				}),
				baseUrl,
			).searchParams,
		)
		const { view } = await resolveCredentialApproval(scope, proposal)
		const approved = await approveCredentialProposal({
			scope,
			proposal,
			fingerprint: view.fingerprint,
		})
		expect(approved.status).toBe('approved')
		const row = await t.db
			.prepare(
				`SELECT id FROM enablements
				WHERE org_id = ? AND trigger_kind = 'webhook' AND instance_id = ? AND state = 'on'`,
			)
			.bind(t.acmeId, endpointId)
			.first<{ id: string }>()
		return row!.id
	}

	const firstId = await approveEndpoint('ep-incoming')
	const secondId = await approveEndpoint('ep-incoming-2')

	// Turn off the second URL while the first stays on.
	await t.disable(secondId)
	expect((await t.state(firstId)).state).toBe('on')
	expect((await t.state(secondId)).state).toBe('off')

	await expect(t.enableIncoming()).rejects.toThrow(TriggerEnablementError)
	await expect(t.enableIncoming()).rejects.toMatchObject({
		code: 'webhook_ambiguous',
	})
	await expect(t.enableIncoming()).rejects.toThrow(
		/Webhook "incoming" has 2 live URLs\. Pass endpointId/,
	)
	expect((await t.state(secondId)).state).toBe('off')

	await expect(
		enableTriggerForCaller({
			env: t.env,
			baseUrl,
			request: t.annAs(),
			packageIdOrKodyId: t.savedPackage.id,
			kind: 'webhook',
			name: 'incoming',
			endpointId: 'ep-does-not-exist',
		}),
	).rejects.toMatchObject({ code: 'webhook_not_minted' })

	const reenabled = await enableTriggerForCaller({
		env: t.env,
		baseUrl,
		request: t.annAs(),
		packageIdOrKodyId: t.savedPackage.id,
		kind: 'webhook',
		name: 'incoming',
		endpointId: 'ep-incoming-2',
	})
	expect(reenabled).toMatchObject({
		id: secondId,
		instanceId: 'ep-incoming-2',
		state: 'on',
	})
	expect((await t.state(secondId)).state).toBe('on')
})
