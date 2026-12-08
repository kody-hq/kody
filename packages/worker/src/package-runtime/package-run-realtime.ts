import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { packageRealtimeContextError } from '@kody-internal/shared/package-realtime-runtime-source.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { getSecretAuthorityScope } from '#mcp/secrets/secret-authority.ts'
import { authorize } from '#worker/authorization/authorize.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'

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
		const parsed = realtimeCall.safeParse(args)
		if (!parsed.success) throw new McpCallerError('Invalid realtime arguments.')
		const call = parsed.data
		const savedPackage = await getSavedPackageById(input.env.APP_DB, {
			userId: request.org.id,
			packageId: input.packageId,
		})
		if (!savedPackage?.hasApp) {
			throw new McpCallerError(
				'Realtime requires this saved package to declare kody.app.entry.',
			)
		}
		await authorize(
			{ env: input.env, request },
			call.operation === 'listSessions' ? 'app:read' : 'app:execute',
			{ type: 'app', id: savedPackage.id, orgId: request.org.id },
		)
		const { packageRealtimeSessionRpc } = await import('./realtime-session.ts')
		const realtime = packageRealtimeSessionRpc({
			env: input.env,
			userId: request.org.id,
			packageId: savedPackage.id,
			kodyId: savedPackage.kodyId,
			sourceId: savedPackage.sourceId,
			baseUrl: input.callerContext.baseUrl,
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
}
