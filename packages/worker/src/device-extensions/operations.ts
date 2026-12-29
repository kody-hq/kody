import { toHex } from '@kody-internal/shared/hex.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import type { DoMigrationSql } from '#worker/durable-object-migrations.ts'
import type { OperationReceipt } from '@kody-internal/device-extensions/contract'

export type ExtensionOperation =
	| { kind: 'sign'; fingerprint: string }
	| { kind: 'verify'; fingerprint: string; signature: string }
	| { kind: 'receipt' | 'claim'; id: string }
	| { kind: 'finish'; id: string; state: string }
export type OperationScope = {
	extension: string
	contextId: string
	userId: string
	orgId: string
}

export type OperationResult =
	| { signature: string }
	| { ok: boolean }
	| { receipt: OperationReceipt | null }

export function pruneOperations(sql: DoMigrationSql, now: number) {
	sql.exec(
		'DELETE FROM extension_operations WHERE updated_at < ?',
		now - 7 * 24 * 60 * 60 * 1000,
	)
}

// The signing key stays in this machine's session object. Only an opaque
// fingerprint crosses the RPC boundary. Never store the draft or its digest.
async function sign(
	sql: DoMigrationSql,
	scope: OperationScope,
	fingerprint: string,
) {
	const keyName = 'extension-operation-key'
	let secret = sql
		.exec('SELECT value FROM meta WHERE key = ?', keyName)
		.toArray()[0]?.value
	if (secret === undefined) {
		secret = toHex(crypto.getRandomValues(new Uint8Array(32)))
		sql.exec(
			'INSERT INTO meta (key,value) VALUES (?,?)',
			keyName,
			String(secret),
		)
	}
	if (typeof secret !== 'string' || secret.length !== 64)
		throw new Error('Device operation key is unavailable.')
	const encoder = new TextEncoder()
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	const payload = JSON.stringify([
		scope.orgId,
		scope.userId,
		scope.contextId,
		scope.extension,
		fingerprint,
	])
	return toHex(
		new Uint8Array(
			await crypto.subtle.sign('HMAC', key, encoder.encode(payload)),
		),
	)
}

// Claims and finalization are single SQLite statements. An interrupted
// dispatch leaves a pending receipt, so replay never starts a second command.
export async function applyExtensionOperation(
	sql: DoMigrationSql,
	scope: OperationScope,
	op: ExtensionOperation,
	now = Date.now(),
): Promise<OperationResult> {
	if (op.kind === 'sign' || op.kind === 'verify') {
		const signature = await sign(sql, scope, op.fingerprint)
		return op.kind === 'sign'
			? { signature }
			: { ok: await timingSafeEqualString(signature, op.signature) }
	}
	pruneOperations(sql, now)
	if (op.kind === 'finish') {
		const result = sql.exec(
			"UPDATE extension_operations SET state=?,updated_at=? WHERE extension=? AND operation_id=? AND state='pending' RETURNING operation_id",
			op.state,
			now,
			scope.extension,
			op.id,
		)
		return { ok: result.toArray().length === 1 }
	}
	if (op.kind === 'claim') {
		const result = sql.exec(
			"INSERT INTO extension_operations(extension,operation_id,state,updated_at) VALUES (?,?,'pending',?) ON CONFLICT DO NOTHING RETURNING operation_id",
			scope.extension,
			op.id,
			now,
		)
		if (result.toArray().length === 1) return { receipt: null }
	}
	const row = sql
		.exec(
			'SELECT state,updated_at FROM extension_operations WHERE extension=? AND operation_id=?',
			scope.extension,
			op.id,
		)
		.toArray()[0]
	if (!row) {
		if (op.kind === 'claim')
			throw new Error('Could not confirm the device operation claim.')
		return { receipt: null }
	}
	return {
		receipt: { state: String(row.state), updatedAt: Number(row.updated_at) },
	}
}
