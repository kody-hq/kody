import { expect, test } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { featureFlagMap } from '#worker/test-support/feature-flag-map.ts'
import { getFeatureFlagDefinition } from '#universal/feature-flags/registry.ts'
import { evaluateFlagState } from '#worker/feature-flags/service.ts'
import { filterCapabilityRegistryForCaller } from '#mcp/capabilities/access-control.ts'
import { buildCapabilityRegistry } from '#mcp/capabilities/build-capability-registry.ts'
import { searchCapabilities } from '#mcp/capabilities/capability-search.ts'
import {
	deviceExtensionCallCapability as call,
	deviceExtensionListCapability as list,
} from '#mcp/capabilities/execution-contexts/device-extensions.ts'

const key = 'device-extensions'
const env = {} as Env
const callerContext = createMcpCallerContext({
	baseUrl: 'https://kody.test',
	source: { kind: 'mcp-oauth' },
	user: {
		userId: personIdFromStored('test-person'),
		email: 'test@example.invalid',
		displayName: 'tester',
		roles: ['user'],
	},
})
test('only an override opts a person into the pilot, and global disable wins', () => {
	const flag = getFeatureFlagDefinition(key)
	const input = {
		key,
		defaultEnabled: flag.defaultEnabled,
		defaultAudience: 'everyone' as const,
		rolloutSubject: 14,
		overrideEnabled: null,
		global: null,
		experimentsOptIn: true,
	}
	expect(evaluateFlagState(input).enabled).toBe(false)
	const global = {
		enabled: true,
		audience: 'everyone' as const,
		rolloutPercent: 100,
	}
	expect(evaluateFlagState({ ...input, global }).enabled).toBe(false)
	expect(evaluateFlagState({ ...input, overrideEnabled: true }).enabled).toBe(
		true,
	)
	expect(
		evaluateFlagState({
			...input,
			overrideEnabled: true,
			global: { ...global, enabled: false },
		}).enabled,
	).toBe(false)
})

test('discovery and direct calls both fail closed without a flag, even for a known action', async () => {
	const registry = buildCapabilityRegistry([
		{ name: call.domain, description: 'Machines', capabilities: [call, list] },
	])
	const off = filterCapabilityRegistryForCaller(
		registry,
		callerContext,
		featureFlagMap(),
	)
	expect(Object.keys(off.capabilityMap)).toHaveLength(0)
	for (const capability of [call, list]) {
		expect(capability.featureFlag).toBe(key)
		expect(capability.contextRuns).toBe('deny')
		await expect(
			capability.handler({}, { env, callerContext }),
		).rejects.toThrow(
			/enabled|available|access|flag|permission|denied|requires/i,
		)
	}
	const on = filterCapabilityRegistryForCaller(
		registry,
		callerContext,
		featureFlagMap({ [key]: true }),
	)
	const result = await searchCapabilities({
		env,
		query: 'iMessage',
		limit: 5,
		detail: false,
		specs: on.capabilitySpecs,
	})
	expect(result.matches.map((m) => m.name).sort()).toEqual([
		'deviceExtensionCall',
		'deviceExtensionList',
	])
})
