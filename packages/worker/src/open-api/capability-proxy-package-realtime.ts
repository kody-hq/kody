import { McpCallerError } from '#worker/errors/caller-error.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { LocalExecutePackageBindingError } from '#worker/package-runtime/local-execute-package-binding.ts'
import { runVerifiedPackageRealtimeCall } from '#worker/package-runtime/package-run-realtime.ts'
import { authorizeLocalExecutePackageBinding } from './capability-proxy-package-grants.ts'
import type { ApiInvocationContext } from './context.ts'

export async function runCapabilityProxyPackageRealtime(
	ctx: ApiInvocationContext,
	[args, packageBinding]: ReadonlyArray<unknown>,
) {
	const { env, principal, callerContext } = ctx
	if (principal.kind !== 'execution-context-run') {
		throw new McpCallerError(
			'Package app realtime is unavailable in local execute. Invoke the saved package on Kody cloud or run it as a package automation on an execution context.',
		)
	}
	const request = callerContext.request
	if (
		!request?.actor ||
		principal.deadline <= Date.now() ||
		!principal.automationPackageName
	) {
		throw new McpCallerError(
			'Package app realtime on an execution context requires an active saved-package automation run. Ad hoc execute and standalone imports cannot use it.',
		)
	}
	const unverified = () =>
		new McpCallerError(
			'Package app realtime on an execution context is only available to the verified entry package for that automation, not its dependencies. If the entry package cannot be verified, pin the automation with execution: { context: "cloud" }.',
		)
	let packageId: string
	try {
		packageId = await authorizeLocalExecutePackageBinding({
			env,
			db: env.APP_DB,
			request,
			orgUserId: request.org.id,
			packageBinding,
		})
	} catch (error) {
		if (error instanceof LocalExecutePackageBindingError) throw unverified()
		throw error
	}
	if (!principal.packages?.entries.includes(packageId)) throw unverified()
	const savedPackage = await getSavedPackageById(env.APP_DB, {
		userId: request.org.id,
		packageId,
	})
	if (savedPackage?.name !== principal.automationPackageName) throw unverified()
	return await runVerifiedPackageRealtimeCall({
		env,
		request,
		baseUrl: callerContext.baseUrl,
		savedPackage,
		args,
	})
}
