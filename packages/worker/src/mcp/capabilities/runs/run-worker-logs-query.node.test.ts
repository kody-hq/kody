import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	emitHopDiagnostic,
	hopDiagnosticEventType,
	newHopDiagnosticId,
} from '#worker/execution-contexts/hop-diagnostic.ts'
import { consoleInfo } from '#worker/test-support/console-spies.ts'
import { everyFeatureFlag } from '#worker/test-support/feature-flag-map.ts'
import type { RunRecord } from '#worker/run-records/types.ts'
import type * as FeatureFlagService from '#worker/feature-flags/service.ts'
import type * as FeatureFlagExposure from '#worker/feature-flags/exposure.ts'
import { runWorkerLogsQueryCapability } from './run-worker-logs-query.ts'

const mocks = vi.hoisted(() => ({
	findStartedContextRun: vi.fn(),
	getFeatureFlagEvaluationsForUser: vi.fn(),
}))

vi.mock('#worker/execution-contexts/service.ts', () => ({
	findStartedContextRun: mocks.findStartedContextRun,
}))
vi.mock('#worker/feature-flags/service.ts', async (importOriginal) => ({
	...(await importOriginal<typeof FeatureFlagService>()),
	getFeatureFlagEvaluationsForUser: mocks.getFeatureFlagEvaluationsForUser,
}))
vi.mock('#worker/feature-flags/exposure.ts', async (importOriginal) => ({
	...(await importOriginal<typeof FeatureFlagExposure>()),
	recordFeatureFlagExposures: vi.fn(),
}))

const own = {
	runId: 'run_own',
	orgId: 'org_own',
	requesterId: personIdFromStored('person_own'),
}
const foreign = {
	runId: 'run_foreign',
	orgId: 'org_other',
	requesterId: personIdFromStored('person_other'),
}
const fetchMock = vi.fn()
const invoke = runWorkerLogsQueryCapability.handler

function fixture(input?: { flag?: boolean; token?: boolean }) {
	mocks.getFeatureFlagEvaluationsForUser.mockResolvedValue(
		everyFeatureFlag(
			{ enabled: false, source: 'default' },
			{
				'run-worker-logs': { enabled: input?.flag ?? true, source: 'default' },
			},
		),
	)
	return {
		env: {
			APP_DB: {
				prepare: () => ({ bind: () => ({ first: async () => ({ id: 1 }) }) }),
			},
			APP_BASE_URL: 'https://example.test',
			COOKIE_SECRET: 'local signing fixture, not a deployed credential',
			CLOUDFLARE_ACCOUNT_ID: 'mock-account',
			...(input?.token === false
				? {}
				: { CLOUDFLARE_OBSERVABILITY_READ_TOKEN: 'mock-value' }),
		} as unknown as Env,
		callerContext: createMcpCallerContext({
			baseUrl: 'https://example.test',
			source: { kind: 'mcp-oauth' },
			user: {
				userId: own.requesterId,
				email: 'member@example.test',
				displayName: 'Member',
				roles: ['user'],
			},
			orgBinding: { org: { id: own.orgId, slug: 'team' }, role: 'member' },
		}),
	}
}

beforeEach(() => {
	mocks.findStartedContextRun.mockReset()
	mocks.getFeatureFlagEvaluationsForUser.mockReset()
	fetchMock.mockReset()
	vi.stubGlobal('fetch', fetchMock)
	mocks.findStartedContextRun.mockImplementation(
		async (_env, { runId, orgId, userId }) =>
			runId === own.runId && orgId === own.orgId && userId === own.requesterId
				? ({ id: runId } as RunRecord)
				: null,
	)
})
afterEach(() => vi.unstubAllGlobals())

test.each([
	['a different requester in the same org', 'run_other_member'],
	['a different org', foreign.runId],
	['an unknown run', 'run_unknown'],
	['a run that never started', 'run_not_started'],
])('does not query for %s', async (_reason, runId) => {
	const ctx = fixture()
	await expect(invoke({ run_id: runId }, ctx)).resolves.toEqual({
		status: 'not_found',
		events: [],
	})
	expect(mocks.findStartedContextRun).toHaveBeenCalledWith(ctx.env, {
		orgId: own.orgId,
		userId: own.requesterId,
		runId,
	})
	expect(fetchMock).not.toHaveBeenCalled()
})

test('a hop from another run cannot be paired with an authorized run or used alone', async () => {
	const hop_id = newHopDiagnosticId(foreign.runId)
	const ctx = fixture()
	await expect(
		invoke({ hop_id, run_id: own.runId }, ctx),
	).resolves.toMatchObject({ status: 'not_found' })
	expect(mocks.findStartedContextRun).not.toHaveBeenCalled()
	await expect(invoke({ hop_id }, ctx)).resolves.toMatchObject({
		status: 'not_found',
	})
	expect(mocks.findStartedContextRun).toHaveBeenCalledWith(ctx.env, {
		orgId: own.orgId,
		userId: own.requesterId,
		runId: foreign.runId,
	})
	expect(fetchMock).not.toHaveBeenCalled()
})

test('the off flag prevents even the ownership lookup', async () => {
	await expect(
		invoke({ run_id: own.runId }, fixture({ flag: false })),
	).rejects.toThrow(/flag "run-worker-logs"/)
	expect(mocks.findStartedContextRun).not.toHaveBeenCalled()
	expect(fetchMock).not.toHaveBeenCalled()
})

test('missing configuration is structured and never queries Cloudflare', async () => {
	await expect(
		invoke({ run_id: own.runId }, fixture({ token: false })),
	).resolves.toEqual({
		status: 'not_configured',
		events: [],
	})
	expect(fetchMock).not.toHaveBeenCalled()
})

test('returns only the safe projection of authentic diagnostics for the exact run, org, requester and optional hop', async () => {
	const ctx = fixture()
	async function makeEvent(
		owner = own,
		hopId = newHopDiagnosticId(owner.runId),
	) {
		await emitHopDiagnostic(
			ctx.env,
			{
				owner,
				leaseRejection: 'lease_ended',
				leaseRun: {
					rowMissing: false,
					outcome: 'committed',
					cancelReason: null,
					failureReason: null,
					endedAt: null,
					deadline: '2026-01-01T00:00:00.000Z',
					msSinceEndedAt: null,
				},
			},
			hopId,
			401,
		)
		return consoleInfo.mock.lastCall?.[0] as Record<string, unknown>
	}
	const hop_id = newHopDiagnosticId(own.runId)
	const matching = await makeEvent(own, hop_id)
	const otherHop = await makeEvent()
	const missingProof = { ...matching, diagnosticProof: undefined }
	const modified = { ...matching, status_code: 200 }
	fetchMock.mockImplementation(async () =>
		Response.json({
			success: true,
			result: {
				events: {
					events: [
						{
							...matching,
							message: 'secret raw text',
							fields: { headers: 'private' },
						},
						otherHop,
						await makeEvent({ ...own, runId: foreign.runId }),
						await makeEvent({ ...own, orgId: foreign.orgId }),
						await makeEvent({ ...own, requesterId: foreign.requesterId }),
						missingProof,
						modified,
						{ message: 'unstructured secret-looking text' },
					].map((source) => ({ source })),
				},
			},
		}),
	)
	await expect(invoke({ hop_id }, ctx)).resolves.toEqual({
		status: 'ok',
		events: [
			{
				hop_id,
				at: matching['at'],
				status_code: 401,
				lease_rejection: 'lease_ended',
			},
		],
	})
	const fetchOptions = fetchMock.mock.calls[0]?.[1] as RequestInit
	const body = JSON.parse(String(fetchOptions.body))
	expect(body.parameters.filters).toEqual(
		[
			['diagnosticType', hopDiagnosticEventType],
			['diagnosticRunId', own.runId],
			['diagnosticOrgId', own.orgId],
			['diagnosticRequesterId', own.requesterId],
			['hop_id', hop_id],
		].map(([key, value]) => ({ key, value, operation: 'eq', type: 'string' })),
	)
	const list = await invoke({ run_id: own.runId }, ctx)
	expect(list.events.map((event) => event.hop_id)).toEqual([
		hop_id,
		otherHop['hop_id'],
	])
})

test('a Cloudflare failure does not expose the upstream error body', async () => {
	fetchMock.mockResolvedValue(
		Response.json({ errors: [{ message: 'private' }] }, { status: 503 }),
	)
	await expect(invoke({ run_id: own.runId }, fixture())).resolves.toEqual({
		status: 'query_failed',
		events: [],
	})
})
