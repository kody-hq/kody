import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import type { Capability } from '#mcp/capabilities/types.ts'
import { assertPackageAppProdPreviewAccess } from '#mcp/capabilities/package-app-access.ts'
import { readIntegrationRuntimeConfig } from '#mcp/capabilities/integrations/integration-runtime-config.ts'
import { attestedPackageStampFromCaller } from '#worker/credentials/package-stamp.ts'
import {
	runAsSandboxCall,
	runWithCurrentSecretAuthority,
	runWithSecretAuthorityScope,
	type BoundSandboxCallIntrinsics,
	type UnboundSandboxCall,
} from '#worker/secrets/secret-authority.ts'

export async function readPackageAppIntegrationConfig(
	env: Env,
	callerContext: McpCallerContext,
	args: Record<string, unknown>,
) {
	const { capabilityMap } = await getCapabilityRegistryForContext({
		env,
		callerContext,
	})
	const integrationGet = capabilityMap.integrationGet
	if (!integrationGet) {
		throw new Error('Integration config is not available to this app.')
	}
	return await readIntegrationRuntimeConfig({
		env,
		callerContext,
		integrationGet,
		packageStamp: attestedPackageStampFromCaller({
			storageContext: callerContext.storageContext,
		}).packageStamp,
		args,
	})
}

export type AuthorizedPackageAppCapability = {
	callerContext: McpCallerContext
	name: string
	args: Record<string, unknown>
	boundPackageId: string | null
	packageStorageGrantIds: Array<string>
	prodPreview: boolean
	registryScope?: {
		hasSecretAuthority: boolean
		unbound: UnboundSandboxCall | null
		boundIntrinsics: BoundSandboxCallIntrinsics | null
	}
}

export async function invokeAuthorizedPackageAppCapability(
	env: Env,
	input: AuthorizedPackageAppCapability,
): Promise<{ found: false } | { found: true; value: unknown }> {
	const { capabilityMap } = await getCapabilityRegistryForContext({
		env,
		callerContext: input.callerContext,
	})
	const capability = Object.hasOwn(capabilityMap, input.name)
		? capabilityMap[input.name]
		: undefined
	if (!capability) return { found: false }
	if (input.prodPreview) assertPackageAppProdPreviewAccess(capability)
	return await invokePackageAppCapabilityHandler(env, input, capability.handler)
}

export async function invokePackageAppCapabilityHandler(
	env: Env,
	input: AuthorizedPackageAppCapability,
	handler: Capability['handler'],
) {
	const grantedPackageIds = new Set(input.packageStorageGrantIds)
	const invoke = () =>
		runWithCurrentSecretAuthority(input.boundPackageId, () =>
			handler(input.args, {
				env,
				callerContext: input.callerContext,
			}),
		)
	if (input.registryScope) {
		const scope = input.registryScope
		const value = await runAsSandboxCall(
			scope.unbound,
			() =>
				scope.hasSecretAuthority
					? runWithSecretAuthorityScope(grantedPackageIds, invoke)
					: invoke(),
			scope.boundIntrinsics,
		)
		return { found: true as const, value }
	}
	const value = await runAsSandboxCall(
		input.boundPackageId?.trim()
			? null
			: {
					surface: 'app',
					pattern: 'shared_capability',
					loadedPackageIds: [...grantedPackageIds],
				},
		() => runWithSecretAuthorityScope(grantedPackageIds, invoke),
	)
	return { found: true as const, value }
}
