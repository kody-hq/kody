import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { resolveEntitlementLimit } from '#universal/plans.ts'
import {
	getUserEntitlement,
	readStorageBytesFromUserMeter,
} from '#worker/entitlements/service.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

type Totals = {
	prefix: string
	reserved: number
	stored: number
	version: number
	dirty: number
}

/**
 * The room serializes uploads and cleanup. Reserve against the owner's quota
 * before writing R2. Bytes count as stored for billing after the room
 * confirms the chunk, including an existing immutable chunk on retry.
 * An interrupted RPC leaves the local totals dirty. Resend absolute totals
 * on retry or alarm, including after the last object was deleted.
 */
export class ChatMediaMeter {
	private readonly env: Env
	private readonly ownerId: OwnerId
	private readonly storage: DurableObjectStorage
	constructor(
		env: Env,
		storage: DurableObjectStorage,
		ownerId: OwnerId,
		prefix: string,
	) {
		this.env = env
		this.ownerId = ownerId
		this.storage = storage
		storage.sql.exec(`CREATE TABLE IF NOT EXISTS chat_media_usage (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			prefix TEXT NOT NULL,
			reserved INTEGER NOT NULL DEFAULT 0,
			stored INTEGER NOT NULL DEFAULT 0,
			version INTEGER NOT NULL DEFAULT 0,
			dirty INTEGER NOT NULL DEFAULT 0
		)`)
		storage.sql.exec(
			'INSERT OR IGNORE INTO chat_media_usage (id, prefix) VALUES (1, ?)',
			prefix,
		)
		if (this.totals().prefix !== prefix)
			throw new Error('Chat attachment storage owner or room mismatch.')
	}

	private totals() {
		return this.storage.sql
			.exec<Totals>('SELECT * FROM chat_media_usage WHERE id = 1')
			.one()
	}

	private async report(totals: Totals, limit: number) {
		const userId = this.ownerId
		const env = this.env
		const version = totals.version + 1
		this.storage.sql.exec(
			'UPDATE chat_media_usage SET version = ?, dirty = 1 WHERE id = 1',
			version,
		)
		const send = () =>
			withDeadline(
				{
					label: 'meter.chat_storage',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					userMeterRpc({ env, userId }).setStorageAllocation({
						key: totals.prefix,
						bytes: totals.reserved,
						storedBytes: totals.stored,
						version,
						limit,
						updatedAt: new Date().toISOString(),
					}),
			)
		let result = await send()
		if (result.outcome === 'needs_bootstrap') {
			// Deleting an owner may have already purged its UserMeter.
			if (totals.reserved === 0) return
			await readStorageBytesFromUserMeter({
				db: env.APP_DB,
				env,
				userId,
				now: new Date(),
			})
			result = await send()
			if (result.outcome === 'needs_bootstrap')
				throw new Error('Chat storage usage is unavailable.')
		}
		if (!result.reserved) {
			if (!totals.dirty)
				this.storage.sql.exec(
					'UPDATE chat_media_usage SET dirty = 0 WHERE id = 1',
				)
			throw new McpCallerError(
				'This room’s workspace has reached its storage limit. Free up storage before uploading.',
			)
		}
	}

	async reserve(bytes: number, stage: () => void) {
		const entitlement = await getUserEntitlement(this.env.APP_DB, {
			userId: this.ownerId,
			email: null,
		})
		if (entitlement.creditWallet === 'empty') {
			throw new McpCallerError(
				'This room’s workspace needs more credits to upload attachments.',
			)
		}
		const totals = this.totals()
		totals.reserved += bytes
		if (bytes > 0 || totals.dirty) {
			await this.report(
				totals,
				resolveEntitlementLimit(entitlement, 'storage_bytes'),
			)
		}
		this.storage.transactionSync(() => {
			stage()
			this.storage.sql.exec(
				'UPDATE chat_media_usage SET reserved = ?, dirty = 0 WHERE id = 1',
				totals.reserved,
			)
		})
	}

	async recordChange(
		delta: { stored: number; reserved: number },
		commit: () => void,
	) {
		this.storage.transactionSync(() => {
			commit()
			if (delta.stored || delta.reserved) {
				this.storage.sql.exec(
					'UPDATE chat_media_usage SET stored = stored + ?, reserved = reserved + ?, dirty = 1 WHERE id = 1',
					delta.stored,
					delta.reserved,
				)
			}
		})
		await this.sync()
	}

	async sync() {
		const totals = this.totals()
		if (!totals.dirty) return
		// Confirming an existing reservation or releasing storage never needs
		// additional quota, including after a downgrade or wallet exhaustion.
		await this.report(totals, 0)
		this.storage.sql.exec('UPDATE chat_media_usage SET dirty = 0 WHERE id = 1')
	}

	async recordReads(count: number) {
		if (!count) return
		await withDeadline(
			{ label: 'meter.chat_read', timeoutMs: outboundTimeoutMs.durableObject },
			() =>
				userMeterRpc({ env: this.env, userId: this.ownerId }).recordChatRead(
					count,
				),
		)
	}
}
