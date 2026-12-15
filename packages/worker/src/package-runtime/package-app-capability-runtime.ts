import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import { assertPackageAppProdPreviewAccess } from '#mcp/capabilities/package-app-access.ts'
import { readIntegrationRuntimeConfig } from '#mcp/capabilities/integrations/integration-runtime-config.ts'
import { attestedPackageStampFromCaller } from '#worker/credentials/package-stamp.ts'
import {
	runAsSandboxCall,
	runWithCurrentSecretAuthority,
	runWithSecretAuthorityScope,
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
	const grantedPackageIds = new Set(input.packageStorageGrantIds)
	const value = await runAsSandboxCall(
		input.boundPackageId?.trim()
			? null
			: {
					surface: 'app',
					pattern: 'shared_capability',
					loadedPackageIds: [...grantedPackageIds],
				},
		() =>
			runWithSecretAuthorityScope(grantedPackageIds, () =>
				runWithCurrentSecretAuthority(input.boundPackageId, () =>
					capability.handler(input.args, {
						env,
						callerContext: input.callerContext,
					}),
				),
			),
	)
	return { found: true, value }
}
