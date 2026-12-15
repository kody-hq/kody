import {
	assertLivePerson,
	authorizeSurface,
} from '#worker/authorization/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { assertContextRunAllowed } from '#worker/execution-contexts/context-run-policy.ts'
import { assertGuestCapabilityAllowed } from '#worker/guest/guest-policy.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import {
	enforceWalletGuard,
	walletGuardActorUserId,
} from '#worker/wallet-guard/enforce.ts'
import {
	assertCallerCanAccessCapability,
	siteAccessActorTriggerOf,
} from './access-control.ts'
import {
	assertTriggeredRunCanAccessSiteCapability,
	requiresSiteAccess,
} from './triggered-site-access.ts'
import type { CapabilityContext, CapabilityDefinition } from './types.ts'

export type CapabilityAuthorization = Pick<
	CapabilityDefinition,
	| 'name'
	| 'contextRuns'
	| 'allowTriggeredSiteAccess'
	| 'requiredRole'
	| 'requiredPermission'
	| 'featureFlag'
	| 'readOnly'
	| 'orgPermission'
	| 'walletGuard'
> & { requireLivePerson: boolean }

export async function authorizeCapability(
	policy: CapabilityAuthorization,
	args: unknown,
	{ callerContext, env }: CapabilityContext,
) {
	const { request } = callerContext
	assertContextRunAllowed(request, policy.name, policy.contextRuns)
	if (policy.requireLivePerson) assertLivePerson(request, policy.name)
	const siteAccessTrigger = requiresSiteAccess(policy)
		? siteAccessActorTriggerOf(callerContext)
		: null
	if (siteAccessTrigger && policy.allowTriggeredSiteAccess === false) {
		throw new McpCallerError(
			`Capability "${policy.name}" requires direct site access.`,
		)
	}
	await assertCallerCanAccessCapability(callerContext, policy, { env })
	await assertGuestCapabilityAllowed({
		env,
		callerContext,
		capabilityName: policy.name,
		readOnly: policy.readOnly === true,
		args,
	})
	if (siteAccessTrigger) {
		await assertTriggeredRunCanAccessSiteCapability({
			env,
			callerContext,
			capability: policy,
			trigger: siteAccessTrigger,
		})
	}
	await authorizeSurface({ env, request }, policy.orgPermission)
	if (policy.walletGuard && request) {
		const ownerId = request.org.id
		await enforceWalletGuard({
			env,
			ownerId,
			email: entitlementEmailForOwner(callerContext, ownerId),
			actorUserId: walletGuardActorUserId(request),
			guard: policy.walletGuard,
		})
	}
	return siteAccessTrigger
}
