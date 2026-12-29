import { AsyncLocalStorage } from 'node:async_hooks'
import { observeDurableObjectWrites } from '@kody-internal/shared/observe-writes.ts'
import { previewStoragePrefix } from '#worker/package-previews/runtime-identity.ts'
import { recordDurableObjectRowsWritten } from './durable-object-rows.ts'

type NamedObject =
	| 'RunLog'
	| 'UserMeter'
	| 'McpClientHub'
	| 'RepoSessionIndex'
	| 'Mailbox'
	| 'StripePlanRefresh'
	| 'ChatRoom'
	| 'FileStore'
	| 'FileRoom'
	| 'StorageRunner'
	| 'PackageRealtimeSession'

type BoundObject = 'MCP' | 'RepoSession' | 'ExecutionContextSessionV1'

export type WriteAttribution = {
	actorUserId?: string | null
	meterUserId?: string
}

let attribution: AsyncLocalStorage<WriteAttribution> | undefined

export function withWriteAttribution<T>(
	input: WriteAttribution,
	work: () => T,
) {
	attribution ??= new AsyncLocalStorage<WriteAttribution>()
	return attribution.run(input, work)
}

function namedOwner(doClass: NamedObject, name: string) {
	switch (doClass) {
		case 'ChatRoom':
		case 'FileRoom':
		case 'FileStore':
			return name.match(/^(.+):(?:chat:.+|file:.+|files):v1$/)?.[1]
		case 'StorageRunner':
		case 'PackageRealtimeSession': {
			try {
				const parts: unknown = JSON.parse(name)
				if (
					!Array.isArray(parts) ||
					parts.length !== 2 ||
					typeof parts[0] !== 'string' ||
					typeof parts[1] !== 'string'
				)
					return
				if (parts[1].startsWith(previewStoragePrefix)) return
				return parts[0]
			} catch {
				return
			}
		}
		default:
			return name
	}
}

export function meterNamedWrites<State extends DurableObjectState>(
	ctx: State,
	env: Env,
	doClass: NamedObject,
) {
	if (!env.USAGE_EVENTS || env.SENTRY_ENVIRONMENT !== 'production') return ctx
	const orgId = namedOwner(doClass, ctx.id.name ?? '')
	if (!orgId) return ctx
	return observeDurableObjectWrites(ctx, (rowsWritten) => {
		const current = attribution?.getStore()
		const userId =
			(doClass === 'StorageRunner' && current?.meterUserId) || orgId
		recordDurableObjectRowsWritten({
			ctx,
			env,
			doClass,
			userId,
			...(userId !== orgId ? { packageAppOwnerOrgId: orgId } : {}),
			actorUserId: current?.actorUserId,
			rowsWritten,
		})
	})
}

// Session names are opaque. Hold setup writes until the session validates
// its owner, never using a session id or the connecting org as the owner.
// Eviction before the first bind loses that instance's setup count. Applied
// migrations won't run again, so their one-time writes stay unattributed.
// Persisting an unbound counter would add a storage write to every setup.
export function meterSessionWrites<State extends DurableObjectState>(
	ctx: State,
	env: Env,
	doClass: BoundObject,
) {
	let owner: string | undefined
	let person: string | null | undefined
	let setup = 0
	function write(rowsWritten: number) {
		if (!owner) {
			setup += rowsWritten
			return
		}
		recordDurableObjectRowsWritten({
			ctx,
			env,
			doClass,
			userId: owner,
			actorUserId: attribution?.getStore()?.actorUserId ?? person,
			rowsWritten,
		})
	}
	return {
		ctx:
			env.USAGE_EVENTS && env.SENTRY_ENVIRONMENT === 'production'
				? observeDurableObjectWrites(ctx, write)
				: ctx,
		bind(orgId: string, actorUserId?: string | null) {
			owner = orgId
			person = actorUserId
			if (setup && owner) {
				write(setup)
				setup = 0
			}
		},
	}
}
