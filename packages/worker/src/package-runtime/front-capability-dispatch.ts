import type { AuthorizedPackageAppCapability } from './package-app-capability-runtime.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { authorizeFrontCapability } from '#mcp/capabilities/front-authorizers.ts'
import { requirePackageAppCapabilityRuntime } from '#worker/runtime-worker-service.ts'
import {
	getBoundSandboxCallIntrinsics,
	getSecretAuthorityScope,
	getUnboundSandboxCall,
} from '#worker/secrets/secret-authority.ts'
import { unwrapPackageAppCapabilityResult } from './package-app-bridge-shared.ts'

export async function dispatchFrontCapability(
	ctx: CapabilityContext,
	invocation: AuthorizedPackageAppCapability,
) {
	await authorizeFrontCapability(invocation.name, invocation.args, ctx)
	const runtime = requirePackageAppCapabilityRuntime(ctx.env)
	return unwrapPackageAppCapabilityResult(
		await runtime.invokePackageAppCapability(invocation),
	)
}

export async function dispatchFrontRegistryCapability(
	name: string,
	args: Record<string, unknown>,
	ctx: CapabilityContext,
) {
	const scope = getSecretAuthorityScope()
	const result = await dispatchFrontCapability(ctx, {
		name,
		args,
		callerContext: ctx.callerContext,
		boundPackageId: scope?.currentPackageId ?? null,
		packageStorageGrantIds: [...(scope?.grantedPackageIds ?? [])],
		prodPreview: false,
		registryScope: {
			hasSecretAuthority: scope !== null,
			unbound: getUnboundSandboxCall(),
			boundIntrinsics: getBoundSandboxCallIntrinsics(),
		},
	})
	if (!result.found) throw new Error(`Capability "${name}" is unavailable.`)
	return result.value
}
