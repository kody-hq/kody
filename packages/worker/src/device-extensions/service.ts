import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { authorize } from '#worker/authorization/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	listContexts,
	loadVisibleContext,
	requireExecutionContextsCaller,
} from '#worker/execution-contexts/service.ts'
import {
	parseCapabilities,
	parseGrant,
} from '#worker/execution-contexts/store.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { extensions } from '@kody-internal/device-extensions'
import { createExtensionHost } from './host.ts'

async function personalCaller(ctx: CapabilityContext) {
	const caller = await requireExecutionContextsCaller(ctx)
	const { request } = caller
	const credential = request.credential
	if (
		!request.actor ||
		request.actor.userId !== ctx.callerContext.user?.userId ||
		request.attribution.kind !== 'user' ||
		request.attribution.userId !== request.actor.userId ||
		credential.profileId ||
		!['session', 'mcp-oauth', 'api-token', 'cli'].includes(credential.kind) ||
		credential.orgId !== caller.orgId ||
		(await loadPersonalOrgIdForPerson(
			ctx.env.APP_DB,
			request.actor.userId,
			request,
		)) !== caller.orgId
	) {
		throw new McpCallerError(
			'Open your personal Kody account and run this from Kody cloud as yourself. Choose the machine in the extension call.',
		)
	}
	return caller
}

export async function listDeviceExtensions(
	ctx: CapabilityContext,
	cursor?: string,
) {
	const caller = await personalCaller(ctx)
	const { contexts, nextCursor } = await listContexts(caller, { cursor })
	return {
		extensions: extensions.map(({ manifest }) => manifest),
		machines: contexts
			.filter(
				(c) =>
					c.isOperator &&
					c.ownerOrg.id === caller.orgId &&
					!c.revokedAt &&
					extensions.some(
						({ manifest }) => manifest.platform === c.capabilities.os,
					),
			)
			.map((c) => ({
				id: c.id,
				name: c.name,
				platform: c.capabilities.os,
				status: c.status,
				paused: !!c.paused,
				commands: c.grantSummary.commands,
				acceptingRuns: c.acceptingRuns,
			})),
		nextCursor,
	}
}

export type ExtensionCall = {
	extension: string
	action: string
	context: string
	input?: Record<string, unknown>
}

export async function callDeviceExtension(
	ctx: CapabilityContext,
	args: ExtensionCall,
) {
	const caller = await personalCaller(ctx)
	const extension = extensions.find((e) => e.manifest.id === args.extension)
	if (!extension || !Object.hasOwn(extension.manifest.actions, args.action))
		throw new McpCallerError(
			'Unknown device extension or action. Check deviceExtensionList.',
		)
	const { row, access } = await loadVisibleContext(caller, args.context)
	if (
		!access.isOperator ||
		!access.usable ||
		!access.canRunCommands ||
		row.revoked_at ||
		row.org_id !== caller.orgId ||
		row.operator_user_id !== caller.userId ||
		parseCapabilities(row).os !== extension.manifest.platform
	) {
		throw new McpCallerError(
			'Choose a compatible machine you operate in your personal account.',
		)
	}
	const machine = {
		type: 'execution_context' as const,
		id: row.id,
		orgId: caller.request.org.id,
	}
	await authorize(caller, 'execution_context:execute', machine)
	await authorize(caller, 'execution_context:command', machine)
	const grant = parseGrant(row)
	if (grant.commands?.enabled !== true) {
		throw new McpCallerError(
			'Turn on host commands on the selected machine before using this extension.',
		)
	}
	const host = createExtensionHost(
		ctx,
		{
			contextId: row.id,
			orgId: caller.orgId,
			userId: caller.userId,
			extension: extension.manifest.id,
		},
		args.action,
		grant.limits.timeoutMs,
	)
	const { actions } = await extension.load()
	const action = Object.hasOwn(actions, args.action)
		? actions[args.action]
		: undefined
	if (!action) throw new McpCallerError('This action is unavailable.')
	return action(host, args.input ?? {})
}
