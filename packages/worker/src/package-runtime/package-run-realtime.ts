import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { packageRealtimeContextError } from '@kody-internal/shared/package-realtime-runtime-source.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { getSecretAuthorityScope } from '#worker/secrets/secret-authority.ts'
import { authorize } from '#worker/authorization/authorize.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'

const filters = {
	topic: z.string().nullish(),
	facet: z.string().nullish(),
}
const realtimeCall = z.discriminatedUnion('operation', [
	z.object({
		operation: z.literal('broadcast'),
		data: z.unknown(),
		...filters,
	}),
	z.object({
		operation: z.literal('emit'),
		sessionId: z.string(),
		data: z.unknown(),
	}),
	z.object({ operation: z.literal('listSessions'), ...filters }),
	z.object({
		operation: z.literal('disconnect'),
		sessionId: z.string(),
		code: z.number().nullish(),
		reason: z.string().nullish(),
	}),
])

export function createPackageRunRealtimeTool(input: {
	env: Env
	callerContext: McpCallerContext
	packageId: string
}) {
	return async (args: unknown) => {
		const request = input.callerContext.request
		const callingPackageId = getSecretAuthorityScope()?.currentPackageId
		if (
			!request ||
			input.callerContext.storageContext?.appId !== input.packageId ||
			callingPackageId !== input.packageId
		) {
			throw new McpCallerError(packageRealtimeContextError)
		}
		return await runVerifiedPackageRealtimeCall({
			env: input.env,
			request,
			baseUrl: input.callerContext.baseUrl,
			savedPackage: await getSavedPackageById(input.env.APP_DB, {
				userId: request.org.id,
				packageId: input.packageId,
			}),
			args,
		})
	}
}

export async function runVerifiedPackageRealtimeCall(input: {
	env: Env
	request: RequestContext
	baseUrl: string
	savedPackage: SavedPackageRecord | null
	args: unknown
}) {
	const parsed = realtimeCall.safeParse(input.args)
	if (!parsed.success) throw new McpCallerError('Invalid realtime arguments.')
	const call = parsed.data
	const { env, request, savedPackage } = input
	if (!savedPackage?.hasApp) {
		throw new McpCallerError(
			'Realtime requires this saved package to declare kody.app.entry.',
		)
	}
	await authorize(
		{ env, request },
		call.operation === 'listSessions' ? 'app:read' : 'app:execute',
		{ type: 'app', id: savedPackage.id, orgId: request.org.id },
	)
	const { packageRealtimeSessionRpc } = await import('./realtime-session.ts')
	const realtime = packageRealtimeSessionRpc({
		env,
		userId: request.org.id,
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
		sourceId: savedPackage.sourceId,
		baseUrl: input.baseUrl,
	})
	return await withDeadline(
		{
			label: `realtime_session.${call.operation}`,
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		async () => {
			switch (call.operation) {
				case 'broadcast':
					return await realtime.broadcast(call)
				case 'emit':
					return await realtime.emit(call.sessionId, call.data)
				case 'listSessions':
					return await realtime.listSessions(call)
				case 'disconnect':
					return await realtime.disconnect(call.sessionId, {
						code: call.code ?? undefined,
						reason: call.reason ?? undefined,
					})
			}
		},
	)
}
