import { loadBuiltinCapabilityDetail } from '#mcp/capabilities/builtin-domains.ts'
import type { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'

import { topCapabilityInlineCallShapeCount } from './search-constants.ts'
import {
	type SearchMatch,
	compactCapabilityInputTypeDefinition,
} from './search-format.ts'

export async function attachTopCapabilityCallShapes(input: {
	matches: Array<SearchMatch>
	registry: Awaited<ReturnType<typeof getCapabilityRegistryForContext>>
	limit?: number
}): Promise<void> {
	const limit = input.limit ?? topCapabilityInlineCallShapeCount
	const pendingDetailSpecs = input.matches
		.filter(
			(match): match is Extract<SearchMatch, { type: 'capability' }> =>
				match.type === 'capability',
		)
		.slice(0, limit)
		.map((match) => input.registry.capabilitySpecs[match.name])
		.filter(
			(spec): spec is NonNullable<typeof spec> =>
				spec !== undefined &&
				!spec.inputTypeDefinition &&
				spec.source === 'builtin',
		)
	const loadedDetails = new Map<string, string>()
	if (pendingDetailSpecs.length > 0) {
		const resolved = await Promise.all(
			pendingDetailSpecs.map(async (spec) => {
				const detail = await loadBuiltinCapabilityDetail(spec.domain, spec.name)
				return [spec.name, detail?.inputTypeDefinition ?? ''] as const
			}),
		)
		for (const [name, definition] of resolved) {
			if (definition) loadedDetails.set(name, definition)
		}
	}
	let attached = 0
	for (const match of input.matches) {
		if (attached >= limit) break
		if (match.type !== 'capability') continue
		const spec = input.registry.capabilitySpecs[match.name]
		if (!spec) continue
		let inputTypeDefinition =
			spec.inputTypeDefinition || loadedDetails.get(spec.name) || ''
		if (!inputTypeDefinition && spec.source === 'builtin') {
			const detail = await loadBuiltinCapabilityDetail(spec.domain, spec.name)
			inputTypeDefinition = detail?.inputTypeDefinition ?? ''
		}
		if (!inputTypeDefinition) continue
		const compact = compactCapabilityInputTypeDefinition(inputTypeDefinition, {
			requiredInputFields: spec.requiredInputFields,
		})
		match.inputTypeDefinition = compact.definition
		if (compact.truncated) {
			match.inputTypeDefinitionTruncated = true
		}
		attached += 1
	}
}

function sameSynthesizedProvider(
	left: Awaited<
		ReturnType<typeof getCapabilityRegistryForContext>
	>['capabilitySpecs'][string],
	right: Awaited<
		ReturnType<typeof getCapabilityRegistryForContext>
	>['capabilitySpecs'][string],
): boolean {
	if (left.source !== right.source) return false
	if (left.source === 'mcp-server' && left.mcpServer && right.mcpServer) {
		return left.mcpServer.kodyName === right.mcpServer.kodyName
	}
	return false
}

export function countRelatedCapabilityOperations(input: {
	spec: Awaited<
		ReturnType<typeof getCapabilityRegistryForContext>
	>['capabilitySpecs'][string]
	registry: Awaited<ReturnType<typeof getCapabilityRegistryForContext>>
}): number {
	if (input.spec.source !== 'mcp-server') {
		return 0
	}
	return Object.values(input.registry.capabilitySpecs).filter(
		(other) =>
			other.name !== input.spec.name &&
			sameSynthesizedProvider(input.spec, other),
	).length
}
