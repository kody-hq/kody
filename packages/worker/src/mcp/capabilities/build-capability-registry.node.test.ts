import { expect, test } from 'vitest'
import { z } from 'zod'
import { buildCapabilityRegistry } from './build-capability-registry.ts'
import { defineDomain } from './define-domain.ts'
import { defineDomainCapability } from './define-domain-capability.ts'
import { capabilityDomainNames } from './domain-metadata.ts'
import type { CapabilityContext } from './types.ts'

const noopHandler = async (
	_args: Record<string, unknown>,
	_ctx: CapabilityContext,
) => ({})

test('capability domain registration rejects mismatched and duplicate invariants', () => {
	const { packages, coding } = capabilityDomainNames
	const spec = {
		name: 'collision',
		orgPermission: 'none',
		contextRuns: 'deny',
		description: 'Example',
		inputSchema: z.object({}),
		handler: noopHandler,
	} as const
	const capability = defineDomainCapability(packages, spec)
	const domain = {
		name: packages,
		description: 'Packages',
		capabilities: [capability],
	}
	expect(() => defineDomain({ ...domain, name: coding })).toThrow(
		/registered under domain/,
	)
	expect(() =>
		defineDomain({ ...domain, capabilities: [capability, capability] }),
	).toThrow(/Duplicate capability .* in domain/)
	const packagesDomain = defineDomain(domain)
	const codingDomain = defineDomain({
		name: coding,
		description: 'Coding',
		capabilities: [defineDomainCapability(coding, spec)],
	})
	expect(() => buildCapabilityRegistry([packagesDomain, codingDomain])).toThrow(
		/Duplicate capability names/,
	)
	expect(() =>
		buildCapabilityRegistry([packagesDomain, packagesDomain]),
	).toThrow(/Duplicate domain registration/)
})

test('capability specs expose union input fields and shared required fields', () => {
	const resourceLock = defineDomainCapability(capabilityDomainNames.secrets, {
		name: 'resourceLock',
		orgPermission: 'none',
		contextRuns: 'deny',
		description: 'Narrow a resource to a saved package.',
		inputSchema: z.discriminatedUnion('kind', [
			z.object({
				kind: z.literal('secret'),
				name: z.string(),
				package_id: z.string(),
			}),
			z.object({
				kind: z.literal('secret_provider'),
				provider: z.string(),
				ref: z.string(),
				package_id: z.string(),
			}),
		]),
		handler: noopHandler,
	})
	const registry = buildCapabilityRegistry([
		defineDomain({
			name: capabilityDomainNames.secrets,
			description: 'Secrets.',
			capabilities: [resourceLock],
		}),
	])

	expect(registry.capabilitySpecs.resourceLock?.inputFields).toEqual([
		'kind',
		'name',
		'package_id',
		'provider',
		'ref',
	])
	expect(registry.capabilitySpecs.resourceLock?.requiredInputFields).toEqual([
		'kind',
		'package_id',
	])
})
