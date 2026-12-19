import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { mcpClientHubDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { McpLargeResultStore } from './large-result-store.ts'
import { prepareMcpResult, mcpResultRetentionMs } from './large-result.ts'

function saveJson(
	store: McpLargeResultStore,
	scope: { serverId: string; packageId: string | null },
	json: string,
	pieceSize = 7,
) {
	return store.save({
		...scope,
		// Odd-sized pieces cross chunk boundaries at every offset.
		pieces: function* () {
			for (let index = 0; index < json.length; index += pieceSize) {
				yield json.slice(index, index + pieceSize)
			}
		},
		bytes: new TextEncoder().encode(json).byteLength,
		chars: json.length,
	})
}

function hub() {
	return env.MCP_CLIENT_HUB.get(
		env.MCP_CLIENT_HUB.idFromName(
			mcpClientHubDurableObjectName(
				ownerIdFromStored(`large-result-${crypto.randomUUID()}`),
			),
		),
	)
}

test('saved results recover exact Unicode JSON across chunk boundaries and stay scoped', async () => {
	const stub = hub()
	const scope = { serverId: 'mail', packageId: 'package-a' }
	let handle = ''
	const json = JSON.stringify({
		// The emoji's surrogate pair straddles the first 16,384-unit chunk.
		body: 'x'.repeat(16374) + '😀日本語'.repeat(10000),
	})
	expect(json.charCodeAt(16383)).toBeGreaterThanOrEqual(0xd800)
	expect(json.charCodeAt(16383)).toBeLessThanOrEqual(0xdbff)
	await runInDurableObject(stub, async (_instance, state) => {
		const store = new McpLargeResultStore(state.storage)
		handle = saveJson(store, scope, json, 16_385).handle
		let recovered = ''
		let offset: number | null = 0
		while (offset !== null) {
			const part = store.read({ ...scope, handle, offset, length: 16383 })
			recovered += part.text
			offset = part.nextOffset
		}
		expect(recovered).toBe(json)
		expect(() =>
			store.read({
				...scope,
				packageId: 'other',
				handle,
				offset: 0,
				length: 10,
			}),
		).toThrow(/unavailable/)
		expect(() =>
			store.read({ ...scope, packageId: null, handle, offset: 0, length: 10 }),
		).toThrow(/unavailable/)
		expect(() =>
			store.read({
				...scope,
				serverId: 'other',
				handle,
				offset: 0,
				length: 10,
			}),
		).toThrow(/unavailable/)
		for (const [offset, length] of [
			[-1, 1],
			[0, 0],
			[0, 16385],
			[0.5, 10],
			[json.length + 1, 10],
		]) {
			expect(() =>
				store.read({ ...scope, handle, offset: offset!, length: length! }),
			).toThrow(/offset|length|Offset/)
		}
		expect(
			store.read({ ...scope, handle, offset: json.length, length: 10 }),
		).toMatchObject({ text: '', nextOffset: null })
	})
	// Actual hub RPC returns bounded slices after re-entering the DO.
	expect(
		await stub.readToolResult({ ...scope, handle, offset: 0, length: 10 }),
	).toMatchObject({ text: json.slice(0, 10) })
	await runInDurableObject(hub(), async (_instance, state) => {
		expect(() =>
			new McpLargeResultStore(state.storage).read({
				...scope,
				handle,
				offset: 0,
				length: 10,
			}),
		).toThrow(/unavailable/)
	})
})

test('retention is bounded, expires on access, and server removal erases saved data', async () => {
	await runInDurableObject(hub(), async (_instance, state) => {
		const store = new McpLargeResultStore(state.storage)
		const scope = { serverId: 'mail', packageId: null }
		const first = saveJson(store, scope, '{}')
		for (let n = 0; n < 4; n++) saveJson(store, scope, '{}')
		expect(() =>
			store.read({ ...scope, handle: first.handle, offset: 0, length: 1 }),
		).toThrow(/unavailable/)
		const expired = saveJson(store, scope, '{}')
		state.storage.sql.exec(
			'UPDATE kody_mcp_results SET expires_at = ? WHERE handle = ?',
			Date.now() - mcpResultRetentionMs,
			expired.handle,
		)
		expect(() =>
			store.read({ ...scope, handle: expired.handle, offset: 0, length: 1 }),
		).toThrow(/expired/)
		const retained = saveJson(store, scope, '{}')
		const rows = () =>
			state.storage.sql
				.exec('SELECT handle FROM kody_mcp_results ORDER BY handle')
				.toArray()
		const before = rows()
		// A size mismatch rolls the whole save back, evictions included.
		expect(() =>
			store.save({ ...scope, pieces: () => ['{}'], bytes: 3, chars: 3 }),
		).toThrow(/changed while/)
		expect(rows()).toEqual(before)
		expect(
			state.storage.sql
				.exec('SELECT COUNT(*) AS n FROM kody_mcp_result_chunks')
				.toArray(),
		).toEqual([{ n: before.length }])
		store.removeServer('mail')
		expect(() =>
			store.read({ ...scope, handle: retained.handle, offset: 0, length: 1 }),
		).toThrow(/unavailable/)
		expect(
			state.storage.sql.exec('SELECT * FROM kody_mcp_result_chunks').toArray(),
		).toEqual([])
	})
})

test('large response preparation happens before real RPC and the original is readable', async () => {
	const stub = hub()
	let handle = ''
	await runInDurableObject(stub, async (_instance, state) => {
		// Text past the 4 MiB downstream guard is saved, not rejected.
		const text = 'start' + 'x'.repeat(5 * 1024 * 1024) + 'end'
		const prepared = prepareMcpResult({
			serverId: 'mail',
			packageId: null,
			result: { content: [{ type: 'text', text }] },
			store: new McpLargeResultStore(state.storage),
		})
		const marker = prepared.structuredContent?._kodyLargeResult as
			| { handle: string }
			| undefined
		expect(marker?.handle).toEqual(expect.any(String))
		handle = marker!.handle
		expect(JSON.stringify(prepared).length).toBeLessThan(20000)
	})
	expect(
		(
			await stub.readToolResult({
				serverId: 'mail',
				packageId: null,
				handle,
				offset: 0,
				length: 16384,
			})
		).text,
	).toContain('start')
})
