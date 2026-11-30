import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { mapWithConcurrency } from './concurrency.ts'

export const maxKvDeleteKeys = 100
const kvDeleteConcurrency = 4

type KvDeleteFailure = { key: string; reason: string }

export async function deleteKvKeys(
	kv: Pick<KVNamespace, 'delete'>,
	keys: ReadonlyArray<string>,
) {
	if (keys.length > maxKvDeleteKeys) {
		throw new McpCallerError(
			`Cannot delete more than ${maxKvDeleteKeys} KV keys at once.`,
		)
	}

	const outcomes = await mapWithConcurrency(
		keys,
		kvDeleteConcurrency,
		async (key) => {
			try {
				// KV delete has no abort signal, so the deadline bounds how long we wait.
				await withDeadline(
					{ label: 'KV delete', timeoutMs: outboundTimeoutMs.kv },
					() => kv.delete(key),
				)
				return { key, reason: null }
			} catch (error) {
				return { key, reason: getErrorMessage(error) }
			}
		},
	)
	const deleted: Array<string> = []
	const failed: Array<KvDeleteFailure> = []
	for (const { key, reason } of outcomes) {
		if (reason === null) deleted.push(key)
		else failed.push({ key, reason })
	}
	return { deleted, failed }
}

export function throwOnKvDeleteFailures(
	failed: ReadonlyArray<KvDeleteFailure>,
) {
	if (failed.length === 0) return
	throw new AggregateError(
		failed.map(({ key, reason }) => new Error(`${key}: ${reason}`)),
		`Failed to delete ${failed.length} KV key(s).`,
	)
}

export async function deleteKvKeysByPrefix(input: {
	kv: Pick<KVNamespace, 'list' | 'delete'>
	prefix: string
	afterPageDeleted?: (keys: ReadonlyArray<string>) => void
}) {
	let deleted = 0
	let cursor: string | undefined
	do {
		const page = await input.kv.list({
			prefix: input.prefix,
			cursor,
			limit: maxKvDeleteKeys,
		})
		const keys = page.keys.map((key) => key.name)
		const outOfScope = keys.find((key) => !key.startsWith(input.prefix))
		if (outOfScope) {
			throw new Error(`KV listing returned out-of-scope key: ${outOfScope}`)
		}
		const result = await deleteKvKeys(input.kv, keys)
		input.afterPageDeleted?.(result.deleted)
		throwOnKvDeleteFailures(result.failed)
		deleted += result.deleted.length
		cursor = page.list_complete ? undefined : page.cursor
	} while (cursor)
	return deleted
}
