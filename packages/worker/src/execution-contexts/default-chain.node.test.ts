import { expect, test } from 'vitest'
import {
	automationExecutionUsesContext,
	declaredAutomationHandler,
} from './automation-handler.ts'
import {
	automationInternalSpecifier,
	resolveAutomationRouting,
} from './automation-settings.ts'
import { planTargets } from './routing.ts'
import { routePublishBuild } from './route-publish-build.ts'
import { grantSummary, mergeGrant } from './service.ts'
import { ecpDefaultGrant } from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	describeAutomationExecution,
	automationExecutionFromForm,
	automationExecutionFormFrom,
} from '#universal/automation-execution.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'

function fakeDbReturning(row: Record<string, unknown> | null) {
	return {
		prepare: () => ({
			bind: () => ({
				first: async () => row,
			}),
		}),
	} as unknown as D1Database
}

test('automationExecutionUsesContext treats unset as chain routing and bare cloud as cloud pin', () => {
	expect(automationExecutionUsesContext(null)).toBe(true)
	expect(automationExecutionUsesContext({ context: 'cloud' })).toBe(false)
	expect(
		automationExecutionUsesContext({ context: 'cloud', requires: ['lan'] }),
	).toBe(true)
	expect(automationExecutionUsesContext({ context: 'laptop' })).toBe(true)
	expect(automationExecutionUsesContext({ chain: ['laptop'] })).toBe(true)
})

test('non-exported declared job handler gets an internal automation specifier and is runnable', async () => {
	const manifest = {
		exports: { '.': './src/index.ts' },
		kody: {
			jobs: {
				nightly: {
					entry: './src/jobs/nightly.ts',
					schedule: '0 0 * * *',
				},
			},
		},
	} as const
	const declared = declaredAutomationHandler(manifest as never, {
		kind: 'job',
		name: 'nightly',
	})
	expect(declared.found).toBe(true)
	expect(declared.exportKey).toBeNull()
	expect(declared.handlerPath).toBe('./src/jobs/nightly.ts')

	const routed = await resolveAutomationRouting({
		db: fakeDbReturning(null),
		orgId: 'org-1',
		kind: 'job',
		targetId: 'pkg-1:nightly',
		declared: null,
		packageName: '@acme/ops',
		exportKey: declared.exportKey,
		handlerPath: declared.handlerPath,
		name: 'nightly',
	})
	expect(routed).not.toBeNull()
	expect(routed?.setting).toBeNull()
	expect(routed?.internalHandler).toEqual({
		packageName: '@acme/ops',
		kind: 'job',
		name: 'nightly',
		modulePath: './src/jobs/nightly.ts',
		specifier: automationInternalSpecifier('@acme/ops', 'job', 'nightly'),
	})
	expect(routed?.contextCode).toContain(
		routed?.internalHandler?.specifier ?? '',
	)
})

test('explicit { context: "cloud" } returns null from resolveAutomationRouting', async () => {
	const routed = await resolveAutomationRouting({
		db: fakeDbReturning({
			execution_json: JSON.stringify({ context: 'cloud' }),
		}),
		orgId: 'org-1',
		kind: 'job',
		targetId: 'pkg-1:nightly',
		declared: null,
		packageName: '@acme/ops',
		exportKey: './nightly',
		handlerPath: './src/jobs/nightly.ts',
		name: 'nightly',
	})
	expect(routed).toBeNull()
})

test('planTargets adds cloud fallback for unset automations even on a strict stored chain', () => {
	const interactive = planTargets({
		named: null,
		fallback: undefined,
		chain: [{ kind: 'context', id: 'ec_1' }],
		strict: true,
		requires: [],
	})
	expect(interactive).toEqual([{ kind: 'context', id: 'ec_1' }])

	const unsetAutomation = planTargets({
		named: null,
		fallback: undefined,
		chain: [{ kind: 'context', id: 'ec_1' }],
		strict: true,
		requires: [],
		allowCloudFallbackOnStrictChain: true,
	})
	expect(unsetAutomation).toEqual([
		{ kind: 'context', id: 'ec_1' },
		{ kind: 'cloud' },
	])

	const explicitStrictAutomation = planTargets({
		named: null,
		fallback: undefined,
		chain: [{ kind: 'context', id: 'ec_1' }],
		strict: true,
		requires: [],
		allowCloudFallbackOnStrictChain: false,
	})
	expect(explicitStrictAutomation).toEqual([{ kind: 'context', id: 'ec_1' }])
})

test('mergeGrant tracks explicit timeoutMs separately from default grant timeoutMs', () => {
	const untouched = mergeGrant(ecpDefaultGrant, {})
	expect(untouched.limits.timeoutMs).toBe(ecpDefaultGrant.limits.timeoutMs)
	expect(untouched.limits.timeoutMsExplicit).toBeUndefined()

	const explicitDefault = mergeGrant(ecpDefaultGrant, {
		limits: {
			...ecpDefaultGrant.limits,
			timeoutMs: ecpDefaultGrant.limits.timeoutMs,
		},
	})
	expect(explicitDefault.limits.timeoutMsExplicit).toBe(true)

	const updated = mergeGrant(ecpDefaultGrant, {
		limits: { ...ecpDefaultGrant.limits, timeoutMs: 120_000 },
	})
	expect(updated.limits.timeoutMs).toBe(120_000)
	expect(updated.limits.timeoutMsExplicit).toBe(true)

	const concurrencyOnly = mergeGrant(ecpDefaultGrant, {
		limits: { maxConcurrent: 4 },
	})
	expect(concurrencyOnly.limits.maxConcurrent).toBe(4)
	expect(concurrencyOnly.limits.timeoutMs).toBe(
		ecpDefaultGrant.limits.timeoutMs,
	)
	expect(concurrencyOnly.limits.timeoutMsExplicit).toBeUndefined()
	expect(grantSummary(concurrencyOnly).timeoutMsExplicit).toBe(false)
	expect(grantSummary(explicitDefault).timeoutMsExplicit).toBe(true)

	const cleared = mergeGrant(explicitDefault, {
		limits: { timeoutMs: null },
	})
	expect(cleared.limits.timeoutMs).toBe(ecpDefaultGrant.limits.timeoutMs)
	expect(cleared.limits.timeoutMsExplicit).toBeUndefined()
	expect(grantSummary(cleared).timeoutMsExplicit).toBe(false)

	const clearedFromCustom = mergeGrant(updated, {
		limits: { timeoutMs: null },
	})
	expect(clearedFromCustom.limits.timeoutMs).toBe(
		ecpDefaultGrant.limits.timeoutMs,
	)
	expect(clearedFromCustom.limits.timeoutMsExplicit).toBeUndefined()
	expect(grantSummary(clearedFromCustom).timeoutMsExplicit).toBe(false)
})

test('automation execution UI helpers treat null as Follows your chain', () => {
	expect(describeAutomationExecution(null)).toBe('Follows your chain')
	expect(
		describeAutomationExecution(null, undefined, [
			'kents-jaguar',
			'Kody cloud',
		]),
	).toBe('Follows your chain (kents-jaguar, then Kody cloud)')
	expect(describeAutomationExecution({ context: 'cloud' })).toBe('Kody cloud')

	const defaultForm = automationExecutionFormFrom(null, [])
	expect(defaultForm.mode).toBe('default')
	expect(automationExecutionFromForm(defaultForm)).toBeNull()

	const cloudForm = automationExecutionFormFrom({ context: 'cloud' }, [])
	expect(cloudForm.mode).toBe('cloud')
	expect(automationExecutionFromForm(cloudForm)).toEqual({ context: 'cloud' })
})

test('routePublishBuild rejects context-run caller only for named context or non-fallback builds', async () => {
	const contextRunRequest = {
		actor: { userId: 'user-1', username: 'kent' },
		org: { id: 'org-1', slug: 'kent' },
		credential: {
			kind: 'execution-context-run',
			id: 'ec_1',
			scopes: null,
			profileId: null,
			contextRunByOperator: true,
		},
	} as unknown as RequestContext

	const namedContextResult = await routePublishBuild({
		env: {} as Env,
		request: contextRunRequest,
		apiUrl: 'https://kody.codes',
		context: 'my-laptop',
		loadSource: async () =>
			({
				kind: 'git',
				repoUrl: 'https://example.com',
				commit: 'abc',
			}) as never,
		limits: { timeoutMs: 60_000, memoryMb: 512 },
		runDeadlineMs: 70_000,
		fallbackToCloud: true,
	})
	expect(namedContextResult).toEqual({ kind: 'context_run_caller' })

	const noFallbackResult = await routePublishBuild({
		env: {} as Env,
		request: contextRunRequest,
		apiUrl: 'https://kody.codes',
		context: null,
		loadSource: async () =>
			({
				kind: 'git',
				repoUrl: 'https://example.com',
				commit: 'abc',
			}) as never,
		limits: { timeoutMs: 60_000, memoryMb: 512 },
		runDeadlineMs: 70_000,
		fallbackToCloud: false,
	})
	expect(noFallbackResult).toEqual({ kind: 'context_run_caller' })
})
