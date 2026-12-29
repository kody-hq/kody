import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { mcpServerOAuthStoragePrefix } from './hub-transfer.ts'

/**
 * Deletes the `state/<nonce>` rows of sign-in attempts nobody finished.
 *
 * The Agents SDK writes one such row per attempt and deletes it only when
 * that same attempt comes back. It refuses a callback for a row older than
 * 10 minutes, so a row past the retention below can never complete a
 * sign-in: deleting it only changes which "sign in again" answer a very late
 * callback gets.
 *
 * Nothing else is deleted. The SDK already clears its own expired verifier
 * rows, and a row is deleted only when all of these hold:
 *
 * - its key is `/<clientName>/<serverId>/state/<one segment>`,
 * - its value is the SDK's state record for that key and nothing more: exactly
 *   `nonce`, `serverId` and `createdAt`, where `nonce` equals the last key
 *   segment and `serverId` equals the server,
 * - `createdAt` is a number older than the retention.
 *
 * A token, a client registration or a row of an unknown shape fails the
 * second check whatever its key is.
 */

/** Retain state for 24 hours, well past the SDK's 10-minute callback window. */
export const mcpOAuthStateRetentionMs = 24 * 60 * 60 * 1_000
/** Rows per list and per delete. Storage deletes at most 128 keys a call. */
export const mcpOAuthStateSweepPageSize = 128
/** Most rows one hub call reads while a backlog is being cleared. */
export const mcpOAuthStateSweepSliceSize = 1_024
/** Minimum interval between pass starts. A backlog can span multiple slices. */
export const mcpOAuthStateSweepIntervalMs = 60 * 60 * 1_000

function mcpOAuthStateStoragePrefix(serverId: string) {
	return `${mcpServerOAuthStoragePrefix(serverId)}state/`
}

export function isExpiredMcpOAuthStateRow(input: {
	serverId: string
	key: string
	value: unknown
	now: number
}) {
	const prefix = mcpOAuthStateStoragePrefix(input.serverId)
	if (!input.key.startsWith(prefix)) return false
	const nonce = input.key.slice(prefix.length)
	if (nonce.length === 0 || nonce.includes('/')) return false
	const value = input.value
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	const row = value as Record<string, unknown>
	const createdAt = row['createdAt']
	return (
		// Exactly the SDK's three fields: a token always has `access_token`.
		Object.keys(row).length === 3 &&
		row['nonce'] === nonce &&
		row['serverId'] === input.serverId &&
		typeof createdAt === 'number' &&
		Number.isFinite(createdAt) &&
		createdAt < input.now - mcpOAuthStateRetentionMs
	)
}

type SweepStorage = Pick<DurableObjectStorage, 'list' | 'delete'>

export class McpOAuthStateSweeper {
	private queue: Array<{ serverId: string; startAfter?: string }> = []
	private nextPassAt = 0
	private running: Promise<void> | null = null
	private readonly storage: SweepStorage
	private readonly now: () => number

	constructor(storage: SweepStorage, now: () => number = Date.now) {
		this.storage = storage
		this.now = now
	}

	/**
	 * One slice of a pass over the given servers. Overlapping calls share a
	 * slice. Never rejects: cleanup must not fail the hub call that ran it.
	 */
	runSlice(listServerIds: () => Array<string>): Promise<void> {
		this.running ??= this.sweepSlice(listServerIds)
			.catch((error: unknown) =>
				reportHandledError('mcp-oauth-state-sweep', error),
			)
			.finally(() => {
				this.running = null
			})
		return this.running
	}

	private async sweepSlice(listServerIds: () => Array<string>) {
		if (this.queue.length === 0) {
			if (this.now() < this.nextPassAt) return
			this.nextPassAt = this.now() + mcpOAuthStateSweepIntervalMs
			this.queue = listServerIds().map((serverId) => ({ serverId }))
		}
		let budget = mcpOAuthStateSweepSliceSize
		while (budget > 0) {
			// Dequeue first, so a server that fails waits for the next pass.
			const next = this.queue.shift()
			if (!next) return
			budget -= mcpOAuthStateSweepPageSize
			try {
				const startAfter = await this.sweepPage(next.serverId, next.startAfter)
				if (startAfter) {
					this.queue.unshift({ serverId: next.serverId, startAfter })
				}
			} catch (error) {
				reportHandledError('mcp-oauth-state-sweep-server', error)
			}
		}
	}

	/** Returns where to continue, or undefined when the server is done. */
	private async sweepPage(serverId: string, startAfter: string | undefined) {
		const page = await this.storage.list({
			prefix: mcpOAuthStateStoragePrefix(serverId),
			...(startAfter ? { startAfter } : {}),
			limit: mcpOAuthStateSweepPageSize,
		})
		const now = this.now()
		const expired: Array<string> = []
		let lastKey: string | undefined
		for (const [key, value] of page) {
			lastKey = key
			if (isExpiredMcpOAuthStateRow({ serverId, key, value, now })) {
				expired.push(key)
			}
		}
		if (expired.length > 0) await this.storage.delete(expired)
		return page.size === mcpOAuthStateSweepPageSize ? lastKey : undefined
	}
}
