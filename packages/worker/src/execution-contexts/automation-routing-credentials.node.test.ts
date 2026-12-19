/**
 * An automation routed to an execution context carries the trigger
 * enablement it runs for on the server-side lease, so the run's credential
 * callbacks read that trigger's mappings, as the same run would on cloud.
 */
import type * as FlagModule from './flag.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { ecpPackageRuntimeStoreFeature } from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { resolvePackageAutomationRouting } from '#worker/package-invocations/automation-routing.ts'
import {
	type AutomationRouting,
	routeAutomationRun,
} from './automation-execution.ts'
import type { ExecutionContextLease } from './session-do.ts'

vi.mock('./flag.ts', async (importOriginal) => ({
	...(await importOriginal<typeof FlagModule>()),
	isExecutionContextsEnabledFor: async () => true,
}))

vi.mock('#worker/package-invocations/module-artifacts.ts', () => ({
	loadInvokeManifestBySourceId: async () => ({
		manifest: { name: '@test/package' },
	}),
}))

const orgId = 'org_acme'
const operator = 'user_operator'
const operatorId = personIdFromStored(operator)
const now = '2026-11-06T00:00:00.000Z'

function setup() {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const capabilities = JSON.stringify({
		features: [ecpPackageRuntimeStoreFeature],
	})
	sqlite.exec(`
		INSERT INTO users (username,email,password_hash,stable_user_id) VALUES ('operator','operator@example.com','unused','${operator}');
 INSERT INTO orgs (id, slug, access_epoch, created_at, updated_at)
			VALUES ('${orgId}', 'acme', 0, '${now}', '${now}');
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES ('${orgId}', '${operator}', 'member', '${now}');
		INSERT INTO execution_contexts (id, org_id, operator_user_id, all_members, name,
			public_key_jwk, thumbprint, created_at, capabilities_json)
			VALUES ('ec_a', '${orgId}', '${operator}', 0, 'ec_a', '{}', 'thumb_ec_a', '${now}', '${capabilities}');
		INSERT INTO execution_context_chains (org_id, user_id, strict, version, updated_at, updated_by_kind)
			VALUES ('${orgId}', '${operator}', 0, 1, '${now}', 'user');
		INSERT INTO execution_context_chain_entries (org_id, user_id, position, context_id)
			VALUES ('${orgId}', '${operator}', 0, 'ec_a'),
			       ('${orgId}', '${operator}', 1, NULL);
	`)
	const leases: Array<ExecutionContextLease> = []
	const requests: Array<Record<string, unknown>> = []
	const sessions = {
		idFromName: (ecid: string) => ecid,
		get: () => ({
			dispatch: async (input: {
				lease: ExecutionContextLease
				request: Record<string, unknown>
			}) => {
				leases.push(input.lease)
				requests.push(input.request)
				return { outcome: 'offline' }
			},
		}),
	}
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		EXECUTION_CONTEXT_SESSION: sessions,
	} as unknown as Env
	return { env, leases, requests }
}

const orgBinding = {
	org: { id: ownerIdFromStored(orgId), slug: 'acme' },
	role: 'member',
} as const
const enablement = {
	id: 'enablement-1',
	revision: 7,
	enabler: { userId: operatorId },
	role: 'member',
} as const
const triggerSources = [
	{ kind: 'platform-event', sourceId: 'subscription-1', enablement },
	{ kind: 'schedule', jobId: 'job-1', enablement },
	{ kind: 'webhook', sourceId: 'webhook-1', enablement },
	{
		kind: 'inbound-email',
		sourceId: 'inbox-1',
		sender: { kind: 'inbox-owner' },
		enablement,
	},
] as const

function route(
	env: Env,
	request: ReturnType<typeof deriveRequestContext>,
	setting: AutomationRouting['setting'],
	surface: { surfaceTimeoutMs?: number; needsResult?: boolean } = {},
) {
	return routeAutomationRun({
		env,
		callerContext: {
			baseUrl: 'https://kody.test',
			request,
		} as unknown as McpCallerContext,
		routing: {
			setting,
			contextCode: 'export default async () => 1',
			...(surface.needsResult ? { needsResult: true } : {}),
			...(surface.surfaceTimeoutMs
				? { surfaceTimeoutMs: surface.surfaceTimeoutMs }
				: {}),
		},
		runRecord: { id: 'run_1', context: { metadata: {} } } as never,
		params: {},
		waitMs: 0,
	})
}

test('every trigger kind routed by the default chain or a named context leases its enablement', async () => {
	for (const source of triggerSources) {
		for (const setting of [null, { context: 'ec_a' }] as const) {
			const { env, leases } = setup()
			const request = deriveRequestContext({
				user: { userId: operatorId },
				source,
				orgBinding,
			})
			// The fake context answers offline: the chain ends on cloud and a
			// named context refuses, after the lease was offered either way.
			await route(env, request, setting).catch((error: unknown) => {
				if (!setting) throw error
			})
			expect(leases, `${source.kind} ${JSON.stringify(setting)}`).toEqual([
				expect.objectContaining({
					ecid: 'ec_a',
					requester: { userId: operator, handle: null },
					enablementId: 'enablement-1',
					enablementRevision: 7,
				}),
			])
		}
	}
})

test('a run with no enablement leases none', async () => {
	const { env, leases } = setup()
	await route(
		env,
		deriveRequestContext({
			user: { userId: operatorId },
			source: { kind: 'session' },
			orgBinding,
		}),
		null,
	)
	expect(leases).toHaveLength(1)
	expect(leases[0]).not.toHaveProperty('enablementId')
	expect(leases[0]).not.toHaveProperty('enablementRevision')
})

test('the workflow-invoked export carries its manifest package name on the EC lease', async () => {
	const { env, leases, requests } = setup()
	const routing = await resolvePackageAutomationRouting({
		env,
		orgId,
		packageId: 'pkg-workflow',
		sourceId: 'src-workflow',
		target: {
			kind: 'workflow',
			exportName: 'notify',
			execution: { context: 'ec_a' },
		},
	})
	if (!routing) throw new Error('Expected a routed workflow export.')
	const request = deriveRequestContext({
		user: { userId: operatorId },
		source: { kind: 'session' },
		orgBinding,
	})
	await expect(
		routeAutomationRun({
			env,
			callerContext: {
				baseUrl: 'https://kody.test',
				request,
			} as McpCallerContext,
			routing,
			runRecord: { id: 'workflow-export', context: { metadata: {} } } as never,
			params: null,
			waitMs: 1,
		}),
	).rejects.toThrow(/offline/)
	expect(leases).toEqual([
		expect.objectContaining({
			automationPackageName: '@test/package',
			workflowStep: true,
		}),
	])
	expect(requests[0]).toMatchObject({
		source: {
			kind: 'code',
			code: expect.stringContaining('kody:@test/package/notify'),
		},
	})
})

test('a context run gets the budget its surface gets on Kody cloud', async () => {
	const cases = [
		// Jobs, async webhooks, subscriptions: the background budget.
		{ surface: {}, timeoutMs: 300_000 },
		// A sync webhook's routing carries the interactive budget.
		{ surface: { surfaceTimeoutMs: 90_000 }, timeoutMs: 90_000 },
		// A workflow step always gets the background budget.
		{
			surface: { needsResult: true, surfaceTimeoutMs: 90_000 },
			timeoutMs: 300_000,
		},
	]
	for (const { surface, timeoutMs } of cases) {
		const { env, leases } = setup()
		const request = deriveRequestContext({
			user: { userId: operatorId },
			source: triggerSources[1],
			orgBinding,
		})
		await route(env, request, null, surface)
		expect(leases[0]?.timeoutMs, JSON.stringify(surface)).toBe(timeoutMs)
	}
})

test('an automation routed with undefined params omits params instead of sending {}', async () => {
	const { env, requests } = setup()
	const request = deriveRequestContext({
		user: { userId: operatorId },
		source: triggerSources[1],
		orgBinding,
	})
	await routeAutomationRun({
		env,
		callerContext: {
			baseUrl: 'https://kody.test',
			request,
		} as unknown as McpCallerContext,
		routing: {
			setting: null,
			contextCode: 'export default async (params) => params === undefined',
		},
		runRecord: { id: 'run_1', context: { metadata: {} } } as never,
		params: undefined,
		waitMs: 0,
	})
	expect(requests).toHaveLength(1)
	expect('params' in requests[0]!).toBe(false)
})
