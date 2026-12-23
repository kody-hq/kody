import type * as FillPlacementOptInsModule from '#worker/credentials/fill-placement-opt-ins.ts'
import type * as CloudflareWorkersModule from 'cloudflare:workers'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { expect, test, vi } from 'vitest'
import { createCredentialClientKodyTools } from '#mcp/credential-client-tools.ts'
import { credentialClientToolNames } from '#mcp/execute-modules/credential-client-source.ts'
import { executeGatewayFetch } from '#mcp/fetch-gateway.ts'
import { createRunCredentialClientToolOptions } from '#mcp/run-kody-registry.ts'
import {
	writePublishedCredentialNeeds,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	advanceEntitySourceServingCommit,
	readEntitySourceById,
} from '#worker/repo/entity-sources.ts'
import {
	encryptUserOauthAccessToken,
	userIntegrationCredentialContext,
} from '#worker/secrets/crypto.ts'
import {
	createCredentialClientFixtures,
	now,
	resendKey,
} from '#worker/test-support/credential-client-fixtures.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { credentialClientHeaderName } from './credential-client-header.ts'
import { signCredentialClientHandle } from './credential-client-handle.ts'
import {
	openCredentialClient,
	refreshCredentialClient,
} from './credential-client.ts'
import {
	buildWriteCredentialMappingStatement,
	runCredentialMappingWrite,
} from './credential-mappings.ts'
import {
	evaluateLegacyMigration,
	planServingLegacyMigrationApprovals,
	servingLegacyMigrationPublishFields,
} from './legacy-migration-approvals.ts'

vi.mock(
	'#worker/credentials/fill-placement-opt-ins.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof FillPlacementOptInsModule>()),
		readFillPlacementOptIn: async () => ({
			query: true,
			path: true,
			body: true,
		}),
	}),
)

const scheduledAudits = vi.hoisted(() => [] as Array<Promise<unknown>>)

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<typeof CloudflareWorkersModule>()),
	waitUntil: (promise: Promise<unknown>) => {
		scheduledAudits.push(promise)
	},
}))

const { setup } = createCredentialClientFixtures(scheduledAudits)

test('a legacy providerless Key proof and existing OAuth mapping resolve in hosted package credential fetch', async () => {
	const t = await setup()
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/test',
	})
	const sourceId = `source-${packageId}`
	t.env.BUNDLE_ARTIFACTS_KV = createMemoryKvNamespace().kv
	const key = 'cloudflareApiToken'
	const credentialId = await t.storeKey({ name: key, provider: null })
	const accessToken = 'test-google-access-token'
	const oauthId = 'google-work'
	const token = await encryptUserOauthAccessToken(
		t.env,
		accessToken,
		userIntegrationCredentialContext(t.acmeId, oauthId),
	)
	await t.db.batch([
		t.db
			.prepare(`INSERT INTO user_oauth_apps
			(user_id, slug, provider, client_id, token_url, api_base_url, flow)
			VALUES (?, 'google', 'google', 'client', 'https://oauth.example.com/token', 'https://www.googleapis.com', 'pkce')`)
			.bind(t.acmeId),
		...['google-work', 'google-personal'].map((name) =>
			t.db
				.prepare(`INSERT INTO user_integrations
				(id, user_id, name, app_slug, provider, required_hosts_json, access_token_encrypted, connected_at, refresh_policy)
				VALUES (?, ?, ?, 'google', 'google', '["www.googleapis.com"]', ?, ?, 'not_applicable')`)
				.bind(name, t.acmeId, name, token, now),
		),
		t.db
			.prepare(
				'UPDATE secret_entries SET created_at=?, policy_changed_at=? WHERE id=?',
			)
			.bind(now, now, credentialId),
		t.db
			.prepare(
				'INSERT INTO credential_mapping_history_coverage (org_id,cutoff_at,complete_at) VALUES (?,?,?)',
			)
			.bind(t.acmeId, now, now),
		t.db
			.prepare(`INSERT INTO entity_sources
			(id,user_id,entity_kind,entity_id,repo_id,published_commit,serving_commit,manifest_path,source_root,created_at,updated_at)
			VALUES (?,?,'package',?,'repo-test','before','before','package.json','/',?,?)`)
			.bind(sourceId, t.acmeId, packageId, now, now),
	])
	const mapGoogle = (credentialIds: Array<string>) =>
		runCredentialMappingWrite(
			t.db,
			buildWriteCredentialMappingStatement({
				db: t.db,
				orgId: t.acmeId,
				packageId,
				needKey: 'google',
				target: { target: 'org' },
				credentialIds,
				updatedByUserId: t.people.bea.personId,
				now,
			}),
		)
	const source = (await readEntitySourceById(t.db, sourceId))!
	const manifest = JSON.stringify({
		name: '@acme/test',
		kody: {
			description: 'Test',
			credentials: {
				[key]: { kind: 'secret', description: 'Cloudflare' },
				google: { kind: 'oauth', description: 'Google' },
			},
		},
	})
	for (const [commit, code] of [
		[
			'before',
			'import { createAuthenticatedFetch } from "kody:runtime"; export const run = () => fetch("https://api.resend.com", { headers: { Authorization: "Bearer {{secret:cloudflareApiToken}}" } }); export const tasks = async () => (await createAuthenticatedFetch("google"))("https://www.googleapis.com/tasks")',
		],
		[
			'after',
			'import { credential } from "kody:runtime"; export const run = async () => (await credential("cloudflareApiToken")).fetch("https://api.resend.com"); export const tasks = async () => (await credential("google")).fetch("https://www.googleapis.com/tasks")',
		],
	] as const) {
		await writePublishedSourceSnapshot({
			env: t.env,
			source: { ...source, published_commit: commit },
			files: { 'package.json': manifest, 'index.ts': code },
		})
	}
	await t.db
		.prepare("UPDATE entity_sources SET published_commit='after' WHERE id=?")
		.bind(sourceId)
		.run()
	await writePublishedCredentialNeeds({
		env: t.env,
		sourceId,
		userId: t.acmeId,
		publishedCommit: 'after',
		needs: [
			{
				key,
				provider: key,
				kind: 'secret',
				description: 'Mail',
				multiple: false,
			},
			{
				key: 'google',
				provider: 'google',
				kind: 'oauth',
				description: 'Google',
				multiple: false,
			},
		],
	})
	const migration = {
		env: t.env,
		source: { ...source, published_commit: 'after' },
		commit: 'after',
	}
	await mapGoogle([])
	await expect(evaluateLegacyMigration(migration)).resolves.toMatchObject({
		outcomes: expect.arrayContaining([
			{
				needKey: 'google',
				outcome: 'approval_required',
				reason: 'ineligible_credential',
			},
		]),
	})
	await mapGoogle([oauthId])
	await runCredentialMappingWrite(
		t.db,
		buildWriteCredentialMappingStatement({
			db: t.db,
			orgId: t.acmeId,
			packageId,
			needKey: 'google',
			target: { target: 'mine', personId: t.people.ann.personId },
			credentialIds: ['google-personal'],
			updatedByUserId: t.people.ann.personId,
			now,
		}),
	)
	await expect(evaluateLegacyMigration(migration)).resolves.toMatchObject({
		outcomes: [
			{ needKey: key, outcome: 'eligible', reason: null },
			{
				needKey: 'google',
				outcome: 'existing_mapping',
				reason: 'existing_mapping',
			},
		],
	})
	const statements = await planServingLegacyMigrationApprovals(migration)
	await expect(
		advanceEntitySourceServingCommit(
			t.db,
			{
				id: sourceId,
				userId: t.acmeId,
				commit: 'after',
				expectedServingCommit: 'before',
			},
			[],
			statements,
		),
	).resolves.toBe(true)
	await expect(
		servingLegacyMigrationPublishFields({
			env: t.env,
			orgId: t.acmeId,
			packageId,
			commit: 'after',
		}),
	).resolves.toEqual({
		legacy_credential_migration: [
			{ needKey: key, outcome: 'bound', reason: null },
			{
				needKey: 'google',
				outcome: 'existing_mapping',
				reason: 'existing_mapping',
			},
		],
	})

	const request = t.requestAs('bea', 'owner')
	const ctx = t.contextFor({ request, packageId })
	const options = (runPackageId: string | null) =>
		createRunCredentialClientToolOptions({
			env: t.env,
			callerContext: {
				...ctx.callerContext,
				user: { userId: request.actor!.userId },
			} as McpCallerContext,
			runPackageId,
			binding: ctx.binding,
			entryPackageIds: [packageId],
			callMap: null,
		})!
	const open = (runPackageId: string | null, need: string) =>
		createCredentialClientKodyTools({
			env: t.env,
			callerContext: ctx.callerContext,
			options: options(runPackageId),
		})[credentialClientToolNames.open]!({ key: need }) as Promise<
			| { ok: true; value: { handle: string } }
			| { ok: false; error: { code: string } }
		>
	await expect(open(null, key)).resolves.toMatchObject({
		ok: false,
		error: { code: 'credential_unbound' },
	})
	await expect(open(null, 'google')).resolves.toMatchObject({
		ok: false,
		error: { code: 'credential_ambiguous' },
	})
	const keyClient = await open(packageId, key)
	const googleClient = await open(packageId, 'google')
	if (!keyClient.ok || !googleClient.ok)
		throw new Error('Package credential did not open')
	const fetch = vi.fn(async (outbound: Request) => {
		expect(outbound.headers.get('authorization')).toBe(
			`Bearer ${new URL(outbound.url).hostname === 'www.googleapis.com' ? accessToken : resendKey}`,
		)
		return new Response(null, { status: 204 })
	})
	const fetchWith = (url: string, handle: string) =>
		executeGatewayFetch({
			env: t.env,
			props: {
				baseUrl: 'https://example.com',
				userId: t.acmeId,
				email: null,
				request,
				storageContext: null,
				boundPackageId: packageId,
				grantedSecretAuthorityPackageIds: [packageId],
				credentialClientBinding: ctx.binding,
			},
			request: new Request(url, {
				headers: { [credentialClientHeaderName]: handle },
			}),
			globalFetch: fetch as unknown as typeof globalThis.fetch,
		})
	expect(
		(await fetchWith('https://api.resend.com/emails', keyClient.value.handle))
			.status,
	).toBe(204)
	expect(
		(
			await fetchWith(
				'https://www.googleapis.com/tasks',
				googleClient.value.handle,
			)
		).status,
	).toBe(204)
	expect(fetch).toHaveBeenCalledTimes(2)
	const restrictedGoogle = await signCredentialClientHandle({
		env: t.env,
		handle: {
			id: oauthId,
			name: oauthId,
			kind: 'oauth',
			scope: 'org',
			org: t.acmeId,
			actor: request.actor!.userId,
			binding: ctx.binding,
			grandfathered: {
				hosts: ['www.googleapis.com'],
				inject: {
					kind: 'header',
					name: 'Authorization',
					format: 'Bearer {value}',
				},
			},
		},
	})
	await expect(
		refreshCredentialClient(ctx, { handle: restrictedGoogle }),
	).resolves.toEqual({ refreshed: false })
	await writePublishedCredentialNeeds({
		env: t.env,
		sourceId,
		userId: t.acmeId,
		publishedCommit: 'after',
		needs: [{ key, provider: key, description: 'Mail', multiple: false }],
	})
	await expect(
		openCredentialClient(
			t.contextFor({ request: t.requestAs('bea', 'owner'), packageId }),
			{ key },
		),
	).resolves.toMatchObject({ handle: expect.any(String) })
})
