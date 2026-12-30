import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { DatabaseSync } from 'node:sqlite'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { credentialClientToolNames } from '#worker/mcp/execute-modules/credential-client-source.ts'
import { PackageAppRuntimeBridge } from './package-app.ts'
import type * as PackageAppAuthority from './package-app-authority.ts'
import {
	createPackageAppRequestVisit,
	endPackageAppVisit,
	mintPackageAppVisitTicket,
} from './package-app-visit-ticket.ts'

const seenBindings: Array<string> = []
const sqlite = new DatabaseSync(':memory:')
applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
const visitEnv = { APP_DB: createD1FromSqlite(sqlite) } as Env

vi.mock('#worker/mcp/credential-client-tools.ts', () => ({
	createCredentialClientKodyTools: (input: {
		options: { binding: string }
	}) => {
		seenBindings.push(input.options.binding)
		return {
			credentialClientOpen: async () => ({ ok: true, value: { handle: 'h' } }),
			credentialClientSign: async () => ({
				ok: true,
				value: { signature: 'sig' },
			}),
		}
	},
}))

vi.mock('./package-app-authority.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof PackageAppAuthority>()
	return {
		...actual,
		loadPackageAppRunsAs: async () => ({
			status: 'ready',
			personId: personIdFromStored('user-1'),
			source: 'publisher',
			role: 'owner',
			email: 'user@example.com',
			username: 'user',
			displayName: 'User',
			request: {
				org: { id: ownerIdFromStored('user-1'), slug: 'user' },
				actor: { userId: personIdFromStored('user-1'), username: 'user' },
				membership: { role: 'owner' },
				credential: { profileId: null },
			},
		}),
	}
})

test('credential client binding comes from the visit ticket so open and sign share it across RPC instances', async () => {
	resetIsolateState()
	seenBindings.length = 0
	const sharedBinding = 'run:shared-across-rpc-instances'
	const visitAudience = {
		host: 'https://example.com',
		packageId: 'package-1',
		kodyId: 'example',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
	}
	const minted = await mintPackageAppVisitTicket({
		env: visitEnv,
		visitor: {
			userId: personIdFromStored('user-1'),
			username: 'user',
			role: 'owner',
		},
		owner: {
			userId: ownerIdFromStored('user-1'),
			orgSlug: 'user',
			email: 'user@example.com',
			displayName: 'User',
		},
		audience: visitAudience,
		credentialClientBinding: sharedBinding,
	})
	const props = {
		baseUrl: 'https://example.com',
		userId: ownerIdFromStored('user-1'),
		orgSlug: 'user',
		visitor: { userId: 'user-1', username: 'user', role: 'owner' },
		email: 'user@example.com',
		displayName: 'User',
		packageId: 'package-1',
		kodyId: 'example',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
		packageStorageGrantIds: ['package-1'],
		packageSecretRefKey: '',
		packageBindingToken: 'binding-token-for-test',
		gatewayProps: null,
		visitAudience,
	}
	const opener = new PackageAppRuntimeBridge(
		{
			props: { ...props, credentialClientBinding: 'run:stale-opener' },
			waitUntil() {},
		} as never,
		visitEnv,
	)
	const signer = new PackageAppRuntimeBridge(
		{
			props: { ...props, credentialClientBinding: 'run:stale-signer' },
			waitUntil() {},
		} as never,
		visitEnv,
	)
	for (const bridge of [opener, signer]) {
		vi.spyOn(
			bridge as unknown as {
				publishedCredentialSupplier: () => Promise<null>
			},
			'publishedCredentialSupplier',
		).mockResolvedValue(null)
	}
	await opener.credentialClientCall({
		name: credentialClientToolNames.open,
		args: { key: 'powersync-jwt' },
		visitTicket: minted.ticket,
	})
	await signer.credentialClientCall({
		name: credentialClientToolNames.sign,
		args: { handle: 'h-from-ticket', host: 'powersync.example', operation: {} },
		visitTicket: minted.ticket,
	})
	expect(seenBindings).toEqual([sharedBinding, sharedBinding])
})

test('plain credential(key) on an executor need is refused before any credential client opens', async () => {
	seenBindings.length = 0
	const bridge = new PackageAppRuntimeBridge(
		{
			props: {
				baseUrl: 'https://example.com',
				userId: ownerIdFromStored('user-1'),
				orgSlug: 'user',
				visitor: { userId: 'user-1', username: 'user', role: 'owner' },
				packageId: 'package-1',
				kodyId: 'example',
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
				packageStorageGrantIds: ['package-1'],
				credentialClientBinding: 'run:test',
				packageSecretRefKey: '',
				packageBindingToken: 'binding-token-for-test',
				gatewayProps: null,
			},
			waitUntil() {},
		} as never,
		{} as Env,
	)
	vi.spyOn(
		bridge as unknown as {
			publishedCredentialSupplier: (key: string) => Promise<string | null>
		},
		'publishedCredentialSupplier',
	).mockImplementation(async (key) => (key === 'github' ? 'executor' : null))

	await expect(
		bridge.credentialClientCall({
			name: credentialClientToolNames.open,
			args: { key: 'github' },
		}),
	).rejects.toMatchObject({
		body: {
			code: 'credential_denied',
			message: expect.stringContaining('credential.visitor("github")'),
		},
	})
	expect(seenBindings).toEqual([])
})

test.each(['member', 'former-member'])(
	'prod preview work requires live membership (%s)',
	async (username) => {
		const visitAudience = {
			host: 'https://example.com',
			packageId: 'package-1',
			kodyId: 'example',
			sourceId: 'source-1',
			publishedCommit: 'commit-1',
		}
		const orgId = ownerIdFromStored('org-preview')
		const userId = personIdFromStored(username)
		if (username === 'member') {
			sqlite
				.prepare(
					`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
				)
				.run(orgId, userId, new Date().toISOString())
		}
		const bindingToken = 'binding-token-for-test'
		const { ticket, nonce } = await mintPackageAppVisitTicket({
			env: visitEnv,
			visitor: {
				userId,
				username,
				role: 'member',
			},
			owner: { userId: orgId, orgSlug: 'org', email: '', displayName: 'Org' },
			audience: visitAudience,
			credentialClientBinding: 'run:preview',
		})
		const bridge = new PackageAppRuntimeBridge(
			{
				props: {
					userId: orgId,
					visitAudience,
					packageBindingToken: bindingToken,
					preview: { target: 'prod' },
				},
				waitUntil() {},
			} as never,
			visitEnv,
		)
		const readVisit = sqlite.prepare(
			'SELECT work_pending FROM package_app_visits WHERE nonce = ?',
		)
		const started = bridge.packageRuntimeVisitWork(
			bindingToken,
			ticket,
			'started',
		)
		if (username === 'member') {
			await expect(started).resolves.toEqual({ ok: true })
			expect(readVisit.get(nonce)).toEqual({ work_pending: 1 })
			await bridge.packageRuntimeVisitWork(bindingToken, ticket, 'settled')
		} else {
			await expect(started).rejects.toThrow(
				'Prod preview authority requires an organization member.',
			)
		}
		expect(readVisit.get(nonce)).toEqual({ work_pending: 0 })
		await endPackageAppVisit(visitEnv.APP_DB, nonce)
		expect(readVisit.get(nonce)).toBeUndefined()
	},
)

test('settling preview visit work still clears work_pending when the preview is unavailable', async () => {
	resetIsolateState()
	const orgId = ownerIdFromStored('org-1')
	const memberId = personIdFromStored('member-1')
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.run(orgId, memberId, new Date().toISOString())
	const visitAudience = {
		host: 'https://preview.example.com',
		packageId: 'package-1',
		kodyId: 'example',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
	}
	const bindingToken = 'binding-token-preview-settle'
	const { nonce, ticket } = await mintPackageAppVisitTicket({
		env: visitEnv,
		visitor: {
			userId: memberId,
			username: 'member',
			role: 'member',
		},
		owner: { userId: orgId, orgSlug: 'org', email: '', displayName: 'Org' },
		audience: visitAudience,
		credentialClientBinding: 'run:preview',
	})
	const pending: Array<Promise<unknown>> = []
	const bridge = new PackageAppRuntimeBridge(
		{
			props: {
				userId: orgId,
				visitAudience,
				packageBindingToken: bindingToken,
				savedPackage: {
					id: 'package-1',
					sourceId: 'source-1',
					publishedCommit: 'commit-1',
				},
				preview: {
					id: 'missing-preview',
					artifactDigest: 'digest-1',
					target: 'prod',
				},
			},
			waitUntil(promise: Promise<unknown>) {
				pending.push(promise)
			},
		} as never,
		visitEnv,
	)
	const readVisit = sqlite.prepare(
		'SELECT work_pending FROM package_app_visits WHERE nonce = ?',
	)
	await expect(
		bridge.packageRuntimeVisitWork(bindingToken, ticket, 'started'),
	).resolves.toEqual({ ok: true })
	expect(readVisit.get(nonce)).toEqual({ work_pending: 1 })
	sqlite
		.prepare('DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?')
		.run(orgId, memberId)
	// Preview row does not exist (unavailable) and member was revoked, yet
	// settling pending visit work still clears work_pending to 0.
	const settled = await bridge.settle('packageRuntimeVisitWork', [
		bindingToken,
		ticket,
		'settled',
	])
	expect(settled).toEqual({ ok: true, value: { ok: true } })
	expect(readVisit.get(nonce)).toEqual({ work_pending: 0 })
	await endPackageAppVisit(visitEnv.APP_DB, nonce)
	await expect(
		bridge.packageRuntimeVisitWork(bindingToken, ticket, 'settled'),
	).rejects.toThrow('Package app visit ticket is not valid.')
	expect(pending).toHaveLength(2)
	await Promise.all(pending)
})

test('an executor-only ticket answers identity only and acts as no visitor elsewhere', async () => {
	resetIsolateState()
	const visitAudience = {
		host: 'https://example.com',
		packageId: 'package-1',
		kodyId: 'example',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
	}
	const minted = await mintPackageAppVisitTicket({
		env: visitEnv,
		visitor: {
			userId: personIdFromStored('outsider-1'),
			username: 'outsider',
			role: null,
		},
		owner: {
			userId: ownerIdFromStored('org-1'),
			orgSlug: 'org',
			email: '',
			displayName: 'Org',
		},
		audience: visitAudience,
		credentialClientBinding: 'run:outsider',
		grantId: 'grant-1',
		scopes: ['profile', 'need:github'],
		executorOnly: true,
	})
	const bridge = new PackageAppRuntimeBridge(
		{
			props: {
				baseUrl: 'https://example.com',
				userId: ownerIdFromStored('org-1'),
				orgSlug: 'org',
				visitor: null,
				packageId: 'package-1',
				kodyId: 'example',
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
				packageStorageGrantIds: ['package-1'],
				credentialClientBinding: 'run:outsider',
				packageSecretRefKey: '',
				packageBindingToken: 'binding-token-for-test',
				gatewayProps: null,
				visitAudience,
			},
			waitUntil() {},
		} as never,
		visitEnv,
	)
	const internals = bridge as unknown as {
		visitorFor: (ticket: string) => Promise<unknown>
		createCallerContext: (
			storageId: string | null,
			ticket: string,
		) => Promise<{ request: unknown; user: unknown }>
		visitorIdentityAnswer: (
			boundPackageId: string | null,
			args: Record<string, unknown>,
			ticket: string,
		) => Promise<unknown>
	}
	expect(await internals.visitorFor(minted.ticket)).toBeNull()
	const context = await internals.createCallerContext(null, minted.ticket)
	expect(context.user).toBeNull()
	expect(context.request).toBeNull()
	expect(
		await internals.visitorIdentityAnswer(null, {}, minted.ticket),
	).toEqual({
		user_id: 'outsider-1',
		username: 'outsider',
		email: '',
		display_name: 'outsider',
		org: { slug: 'org' },
		profile: null,
		scopes: ['profile', 'need:github'],
	})
})

test('an anonymous request carries its own binding across RPC instances and stays anonymous', async () => {
	resetIsolateState()
	seenBindings.length = 0
	const visitAudience = {
		host: 'https://example.com',
		packageId: 'package-1',
		kodyId: 'rooms',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
	}
	const owner = {
		userId: ownerIdFromStored('org-1'),
		orgSlug: 'example',
		email: '',
		displayName: 'Example',
	}
	const visit = () =>
		createPackageAppRequestVisit({
			env: visitEnv,
			visitor: null,
			owner,
			audience: visitAudience,
			request: null,
			requireAnonymousTicket: true,
		})
	const first = await visit()
	const second = await visit()
	expect(first.credentialClientBinding).not.toBe(second.credentialClientBinding)
	// One shared worker per commit: props are frozen from some other request.
	const bridge = () => {
		const instance = new PackageAppRuntimeBridge(
			{
				props: {
					baseUrl: 'https://example.com',
					userId: owner.userId,
					orgSlug: 'example',
					visitor: null,
					packageId: 'package-1',
					kodyId: 'rooms',
					sourceId: 'source-1',
					publishedCommit: 'commit-1',
					packageStorageGrantIds: ['package-1'],
					credentialClientBinding: 'run:frozen-in-props',
					packageSecretRefKey: '',
					packageBindingToken: 'binding-token-for-test',
					gatewayProps: null,
					visitAudience,
				},
				waitUntil() {},
			} as never,
			visitEnv,
		)
		vi.spyOn(
			instance as unknown as {
				publishedCredentialSupplier: () => Promise<null>
			},
			'publishedCredentialSupplier',
		).mockResolvedValue(null)
		return instance
	}
	const opener = bridge()
	const signer = bridge()
	await opener.credentialClientCall({
		name: credentialClientToolNames.open,
		args: { key: 'webhook' },
		visitTicket: first.ticket,
	})
	await signer.credentialClientCall({
		name: credentialClientToolNames.sign,
		args: { handle: 'h', host: 'hooks.example.com', operation: {} },
		visitTicket: first.ticket,
	})
	await signer.credentialClientCall({
		name: credentialClientToolNames.sign,
		args: { handle: 'h', host: 'hooks.example.com', operation: {} },
		visitTicket: second.ticket,
	})
	expect(seenBindings).toEqual([
		first.credentialClientBinding,
		first.credentialClientBinding,
		second.credentialClientBinding,
	])

	// The ticket names nobody: no visitor, no acting person, no storage owner.
	const internals = opener as unknown as {
		visitorFor: (ticket: string) => Promise<unknown>
		createCallerContext: (
			storageId: string | null,
			ticket: string,
		) => Promise<{ request: unknown; user: unknown }>
	}
	expect(await internals.visitorFor(first.ticket!)).toBeNull()
	const context = await internals.createCallerContext(
		'package-1',
		first.ticket!,
	)
	expect(context.user).toBeNull()
	expect(context.request).toBeNull()
})

test('a ticketless call still fails closed with no binding instead of reusing props', async () => {
	seenBindings.length = 0
	const bridge = new PackageAppRuntimeBridge(
		{
			props: {
				baseUrl: 'https://example.com',
				userId: ownerIdFromStored('org-1'),
				orgSlug: 'example',
				visitor: {
					userId: 'frozen-visitor',
					username: 'frozen',
					role: 'owner',
				},
				packageId: 'package-1',
				kodyId: 'rooms',
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
				packageStorageGrantIds: ['package-1'],
				credentialClientBinding: 'run:frozen-in-props',
				packageSecretRefKey: '',
				packageBindingToken: 'binding-token-for-test',
				gatewayProps: null,
				visitAudience: {
					host: 'https://example.com',
					packageId: 'package-1',
					kodyId: 'rooms',
					sourceId: 'source-1',
					publishedCommit: 'commit-1',
				},
			},
			waitUntil() {},
		} as never,
		{} as Env,
	)
	vi.spyOn(
		bridge as unknown as { publishedCredentialSupplier: () => Promise<null> },
		'publishedCredentialSupplier',
	).mockResolvedValue(null)
	const context = await (
		bridge as unknown as {
			createCallerContext: (storageId: null, ticket: null) => Promise<unknown>
		}
	).createCallerContext(null, null)
	expect(context).toMatchObject({ user: null, request: null })
	for (const name of [
		credentialClientToolNames.open,
		credentialClientToolNames.sign,
	]) {
		await expect(
			bridge.credentialClientCall({ name, args: { key: 'webhook' } }),
		).rejects.toThrow('Package app credentials require an active visit.')
	}
	expect(seenBindings).toEqual([])
})
