import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import {
	callerCanAccessCapability,
	resolveCallerFeatureFlags,
} from '#mcp/capabilities/access-control.ts'
import { builtinCapabilityAccess } from '#mcp/capabilities/builtin-capability-access.generated.ts'
import type { PackageAppCapabilityAccess } from '#mcp/capabilities/package-app-access.ts'
import {
	loadEnabledMcpServerRefs,
	loadMcpServerSnapshots,
} from '#mcp/capabilities/mcp-server/sources.ts'
import { mcpServerToolAccess } from '#mcp/capabilities/mcp-server/tool-access.ts'
import {
	mcpServerCapabilityId,
	mcpServerKodyName,
} from '#worker/mcp-client/mcp-domain-id.ts'

async function loadMcpToolAccess(
	env: Env,
	callerContext: McpCallerContext,
	name: string,
): Promise<PackageAppCapabilityAccess | undefined> {
	const ownerId = callerContext.request?.org.id
	const [prefix, serverName, toolName, extra] = name.split(':')
	if (
		!ownerId ||
		prefix !== 'mcp' ||
		!serverName ||
		!toolName ||
		extra !== undefined
	)
		return undefined
	const refs = (
		await loadEnabledMcpServerRefs({ env, userId: ownerId })
	).filter((ref) => mcpServerKodyName(ref) === serverName)
	const snapshots = await loadMcpServerSnapshots({ env, userId: ownerId, refs })
	let match: PackageAppCapabilityAccess | undefined
	for (const [index, ref] of refs.entries()) {
		const snapshot = snapshots[index]
		if (snapshot?.state !== 'ready') continue
		for (const tool of snapshot.tools) {
			if (mcpServerCapabilityId({ ref, toolName: tool.name }) !== name) continue
			if (match) return undefined
			match = mcpServerToolAccess(ref, tool.annotations)
		}
	}
	return match
}

export async function getPackageAppCapabilityAccess(
	env: Env,
	callerContext: McpCallerContext,
	name: string,
): Promise<PackageAppCapabilityAccess | undefined> {
	const capability =
		builtinCapabilityAccess.get(name) ??
		(await loadMcpToolAccess(env, callerContext, name))
	if (!capability) return undefined
	const flags = capability.featureFlag
		? await resolveCallerFeatureFlags(env, callerContext)
		: null
	if (callerCanAccessCapability(callerContext, { name, ...capability }, flags))
		return capability
}
